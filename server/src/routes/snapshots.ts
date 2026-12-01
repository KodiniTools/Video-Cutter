import express, { Router, type NextFunction, type Request, type Response } from 'express'
import { randomUUID } from 'node:crypto'
import { copyFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'
import { customFontsEnv } from '../lib/customFonts'
import { runFfmpeg } from '../lib/ffmpeg'
import { mediaStore, mediaView, StorageFullError } from '../lib/media'
import { ownerOf } from '../lib/owner'
import { compileTimeline, fpsRational } from '../lib/render/compile'
import {
  MICROS_PER_SECOND,
  docDuration,
  parseTimelineDoc,
  type RenderDoc,
  type Time,
} from '../lib/render/doc'
import { graphicStore, resolveDocGraphics } from '../lib/render/graphics'
import {
  SnapshotsFullError,
  buildSnapshotArgs,
  cleanSnapshotName,
  isSnapshotId,
  snapshotDownloadName,
  snapshotLibrary,
  type Snapshot,
} from '../lib/snapshots'
import { probeImage, displayName } from './media'
import { resolvePreviewSources } from './preview'

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res, next).catch(next)

/** Höchstens so viele Standbilder werden gleichzeitig erzeugt. */
export const MAX_PARALLEL_SNAPSHOTS = 2
/** Ein einzelnes Bild braucht nicht lange; hängt FFmpeg, nach dieser Zeit abbrechen. */
const SNAPSHOT_TIMEOUT_MS = 120_000
let running = 0

function view(f: Snapshot): Snapshot {
  return {
    id: f.id,
    name: f.name,
    createdAt: f.createdAt,
    size: f.size,
    width: f.width,
    height: f.height,
    at: f.at,
  }
}

/** „m:ss.mmm“ für Namen wie „Projekt – Standbild 0:12.345“. */
export function snapshotClock(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const m = Math.floor(ms / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  return `${m}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`
}

/**
 * Abschnitt genau eines Bildes am Zeitpunkt `at` (µs): das Bild, das dort zu
 * sehen ist (wie im Player: das Bild, in dessen Zeitraum `at` fällt). Hinter
 * dem Ende gilt das letzte Bild. `null`, wenn die Timeline leer ist.
 */
export function snapshotRange(doc: RenderDoc, at: Time): { start: Time; end: Time } | null {
  const rate = fpsRational(doc.settings.fps)
  const perFrame = (rate.den * MICROS_PER_SECOND) / rate.num
  const frames = Math.round(docDuration(doc) / perFrame)
  if (!(frames > 0)) return null
  const index = Math.min(frames - 1, Math.max(0, Math.floor(at / perFrame + 1e-6)))
  const timeOf = (f: number) => Math.round(f * perFrame)
  return { start: timeOf(index), end: timeOf(index + 1) }
}

export const snapshotsRouter = Router()

/**
 * Standbild-Ordner (dauerhaft auf dem Server):
 * - GET    /api/snapshots                    -> { snapshots, totalBytes, maxBytes }
 * - POST   /api/snapshots { doc, at, name? } -> 201 { snapshot }
 *          Rendert das Bild der Timeline am Zeitpunkt `at` (µs) in voller
 *          Projektgröße aus den Originalen (wie der Export) als PNG.
 * - GET    /api/snapshots/:id/file[?download=1] -> PNG (ansehen/herunterladen)
 * - POST   /api/snapshots/:id/media          -> 201 MediaView (Bild in die Medienliste)
 * - DELETE /api/snapshots/:id
 */
snapshotsRouter.get(
  '/snapshots',
  asyncHandler(async (req, res) => {
    await snapshotLibrary.init()
    res.json({
      snapshots: snapshotLibrary.list(ownerOf(req)).map(view),
      totalBytes: snapshotLibrary.totalBytes,
      maxBytes: snapshotLibrary.maxBytes,
    })
  }),
)

snapshotsRouter.post(
  '/snapshots',
  express.json({ limit: '2mb' }),
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as { doc?: unknown; at?: unknown; name?: unknown }
    const parsed = parseTimelineDoc(body.doc)
    if (!parsed.ok) {
      res.status(422).json({ error: 'Ungültiges Timeline-Dokument.', details: parsed.errors })
      return
    }
    const doc = parsed.doc
    const at = typeof body.at === 'number' && Number.isFinite(body.at) ? body.at : 0
    const range = snapshotRange(doc, at)
    if (!range) {
      res.status(422).json({ error: 'Die Timeline ist leer.' })
      return
    }
    // Wie der Export: aus den Originalen, nie aus den kleinen Vorschau-Kopien.
    const sources = await resolvePreviewSources(doc, {
      get: (id) => mediaStore.get(id),
      proxy: async () => null,
    })
    const { graphics, missing } = resolveDocGraphics(doc, (g) => graphicStore.get(g))
    if (missing.length > 0) {
      // Der Editor lädt die Bilder erneut hoch und versucht es noch einmal.
      res.status(409).json({
        error: 'Eine Grafik liegt nicht mehr auf dem Server. Bitte erneut versuchen.',
        missingGraphics: missing,
      })
      return
    }
    if (running >= MAX_PARALLEL_SNAPSHOTS) {
      res.setHeader('Retry-After', '5')
      res.status(429).json({ error: 'Server ausgelastet. Bitte gleich erneut versuchen.' })
      return
    }
    const compiled = compileTimeline(doc, { sources, graphics, range })
    const seconds = range.start / MICROS_PER_SECOND
    const fallback = `Standbild ${snapshotClock(seconds)}`
    const name = cleanSnapshotName(
      typeof body.name === 'string' && body.name.trim() ? body.name : fallback,
    )

    const id = randomUUID()
    const out = path.join(config.tmpDir, `${id}-snapshot.png`)
    const assPath = compiled.ass === undefined ? null : path.join(config.tmpDir, `${id}-snap.ass`)
    const refs = Object.keys(sources)
    running++
    mediaStore.acquire(refs)
    try {
      if (assPath) await writeFile(assPath, compiled.ass ?? '', 'utf8')
      const args = buildSnapshotArgs(
        compiled,
        out,
        assPath ? { assPath, fontsDir: config.fontsDir } : undefined,
      )
      await runFfmpeg(
        args,
        compiled.duration,
        () => {},
        assPath ? customFontsEnv() : undefined,
        SNAPSHOT_TIMEOUT_MS,
      ).promise
      const snap = await snapshotLibrary.add(
        out,
        { name, width: compiled.width, height: compiled.height, at: seconds },
        ownerOf(req),
      )
      res.status(201).json({ snapshot: view(snap) })
    } catch (err) {
      if (err instanceof SnapshotsFullError) {
        res.status(507).json({ error: err.message })
        return
      }
      throw err
    } finally {
      running--
      await mediaStore.release(refs)
      await rm(out, { force: true }).catch(() => {})
      if (assPath) await rm(assPath, { force: true }).catch(() => {})
    }
  }),
)

snapshotsRouter.get(
  '/snapshots/:id/file',
  asyncHandler(async (req, res) => {
    await snapshotLibrary.init()
    const id = req.params.id
    const snap = isSnapshotId(id) ? snapshotLibrary.get(id, ownerOf(req)) : undefined
    if (!snap) {
      res.status(404).json({ error: 'Bild nicht im Standbild-Ordner.' })
      return
    }
    res.setHeader('Content-Type', 'image/png')
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable')
    if (req.query.download === '1') res.attachment(snapshotDownloadName(snap.name))
    // Der Standardordner liegt unter ~/.video-cutter (Punkt-Ordner).
    res.sendFile(snapshotLibrary.filePath(snap.id), { dotfiles: 'allow' }, (err) => {
      if (err && !res.headersSent) res.status(404).end()
    })
  }),
)

snapshotsRouter.post(
  '/snapshots/:id/media',
  asyncHandler(async (req, res) => {
    await snapshotLibrary.init()
    const id = req.params.id
    const snap = isSnapshotId(id) ? snapshotLibrary.get(id, ownerOf(req)) : undefined
    if (!snap) {
      res.status(404).json({ error: 'Bild nicht im Standbild-Ordner.' })
      return
    }
    // Eigene Kopie: Der Ordner räumt seine Dateien selbst auf.
    const tmp = path.join(config.tmpDir, `${randomUUID()}-snapshot.png`)
    let stored = false
    try {
      await copyFile(snapshotLibrary.filePath(snap.id), tmp)
      const info = await probeImage(tmp, snap.size)
      const item = await mediaStore.add(tmp, displayName(`${snap.name}.png`), info, snap.size)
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

snapshotsRouter.delete(
  '/snapshots/:id',
  asyncHandler(async (req, res) => {
    const id = req.params.id
    const ok = isSnapshotId(id) && (await snapshotLibrary.remove(id, ownerOf(req)))
    res.status(ok ? 200 : 404).json({ deleted: ok })
  }),
)
