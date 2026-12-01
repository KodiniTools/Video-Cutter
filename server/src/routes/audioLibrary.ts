import express, { Router, type NextFunction, type Request, type Response } from 'express'
import { randomUUID } from 'node:crypto'
import { copyFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'
import {
  AudioLibraryFullError,
  audioLibrary,
  buildClipMp3Args,
  cleanAudioName,
  downloadName,
  findAudioClip,
  isAudioFileId,
  type AudioFile,
} from '../lib/audioLibrary'
import { runFfmpeg } from '../lib/ffmpeg'
import { ownerOf } from '../lib/owner'
import { mediaStore, mediaView, StorageFullError } from '../lib/media'
import { probeMedia } from '../lib/probe'
import { MICROS_PER_SECOND, parseTimelineDoc } from '../lib/render/doc'

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res, next).catch(next)

/** Höchstens so viele MP3s werden gleichzeitig erzeugt. */
export const MAX_PARALLEL_MP3 = 2
let running = 0

function view(f: AudioFile): AudioFile {
  return { id: f.id, name: f.name, createdAt: f.createdAt, size: f.size, duration: f.duration }
}

/** „m:ss“ für Namen wie „Interview – Ton 0:12–0:31“. */
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export const audioLibraryRouter = Router()

/**
 * Ton-Ordner (dauerhaft auf dem Server):
 * - GET    /api/audio-library               -> { files, totalBytes, maxBytes }
 * - POST   /api/audio-library { doc, clipId, name? } -> 201 { file }
 *          Erzeugt aus dem Ton-Clip `clipId` des Timeline-Dokuments eine MP3.
 * - GET    /api/audio-library/:id/file[?download=1] -> MP3 (abspielen/herunterladen)
 * - POST   /api/audio-library/:id/media     -> 201 MediaView (zurück in die Medienliste)
 * - DELETE /api/audio-library/:id
 */
audioLibraryRouter.get(
  '/audio-library',
  asyncHandler(async (req, res) => {
    await audioLibrary.init()
    res.json({
      files: audioLibrary.list(ownerOf(req)).map(view),
      totalBytes: audioLibrary.totalBytes,
      maxBytes: audioLibrary.maxBytes,
    })
  }),
)

audioLibraryRouter.post(
  '/audio-library',
  express.json({ limit: '2mb' }),
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as { doc?: unknown; clipId?: unknown; name?: unknown }
    const parsed = parseTimelineDoc(body.doc)
    if (!parsed.ok) {
      res.status(422).json({ error: 'Ungültiges Timeline-Dokument.', details: parsed.errors })
      return
    }
    const clip = typeof body.clipId === 'string' ? findAudioClip(parsed.doc, body.clipId) : null
    if (!clip) {
      res.status(422).json({ error: 'Kein Ton-Clip markiert.' })
      return
    }
    const item = mediaStore.get(clip.asset)
    if (!item) {
      res.status(404).json({ error: 'Die Datei des Clips liegt nicht mehr auf dem Server.' })
      return
    }
    if (!item.info.hasAudio) {
      res.status(422).json({ error: 'Dieser Clip hat keinen Ton.' })
      return
    }
    const duration = clip.duration / MICROS_PER_SECOND
    if (duration > config.maxDurationSec) {
      res
        .status(422)
        .json({ error: `Der Clip überschreitet das Limit von ${config.maxDurationSec}s.` })
      return
    }
    if (running >= MAX_PARALLEL_MP3) {
      res.setHeader('Retry-After', '10')
      res.status(429).json({ error: 'Server ausgelastet. Bitte gleich erneut versuchen.' })
      return
    }

    const from = clip.sourceIn / MICROS_PER_SECOND
    const to = from + duration * clip.speed
    const fallback = `${item.name.replace(/\.[^.]+$/, '')} – Ton ${clock(from)}–${clock(to)}`
    const name = cleanAudioName(
      typeof body.name === 'string' && body.name.trim() ? body.name : fallback,
    )

    const out = path.join(config.tmpDir, `${randomUUID()}-clip.mp3`)
    running++
    mediaStore.acquire([item.id])
    try {
      await runFfmpeg(buildClipMp3Args(clip, item.path, out), duration, () => {}).promise
      const file = await audioLibrary.add(out, name, duration, ownerOf(req))
      res.status(201).json({ file: view(file) })
    } catch (err) {
      if (err instanceof AudioLibraryFullError) {
        res.status(507).json({ error: err.message })
        return
      }
      throw err
    } finally {
      running--
      await mediaStore.release([item.id])
      await rm(out, { force: true }).catch(() => {})
    }
  }),
)

audioLibraryRouter.get(
  '/audio-library/:id/file',
  asyncHandler(async (req, res) => {
    await audioLibrary.init()
    const id = req.params.id
    const file = isAudioFileId(id) ? audioLibrary.get(id, ownerOf(req)) : undefined
    if (!file) {
      res.status(404).json({ error: 'Datei nicht im Ton-Ordner.' })
      return
    }
    res.setHeader('Content-Type', 'audio/mpeg')
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable')
    if (req.query.download === '1') res.attachment(downloadName(file.name))
    // Der Standardordner liegt unter ~/.video-cutter (Punkt-Ordner).
    res.sendFile(audioLibrary.filePath(file.id), { dotfiles: 'allow' }, (err) => {
      if (err && !res.headersSent) res.status(404).end()
    })
  }),
)

audioLibraryRouter.post(
  '/audio-library/:id/media',
  asyncHandler(async (req, res) => {
    await audioLibrary.init()
    const id = req.params.id
    const file = isAudioFileId(id) ? audioLibrary.get(id, ownerOf(req)) : undefined
    if (!file) {
      res.status(404).json({ error: 'Datei nicht im Ton-Ordner.' })
      return
    }
    // Eigene Kopie: Die Bibliothek räumt ihre Dateien selbst auf.
    const tmp = path.join(config.tmpDir, `${randomUUID()}-audio-library.mp3`)
    let stored = false
    try {
      await copyFile(audioLibrary.filePath(file.id), tmp)
      const info = await probeMedia(tmp)
      const item = await mediaStore.add(tmp, `${file.name}.mp3`, info)
      stored = true
      res.status(201).json(mediaView(item))
    } catch (err) {
      if (err instanceof StorageFullError) {
        res.status(err.statusCode).json({ error: err.message })
        return
      }
      throw err
    } finally {
      if (!stored) await rm(tmp, { force: true }).catch(() => {})
    }
  }),
)

audioLibraryRouter.delete(
  '/audio-library/:id',
  asyncHandler(async (req, res) => {
    const id = req.params.id
    const ok = isAudioFileId(id) && (await audioLibrary.remove(id, ownerOf(req)))
    res.status(ok ? 200 : 404).json({ deleted: ok })
  }),
)
