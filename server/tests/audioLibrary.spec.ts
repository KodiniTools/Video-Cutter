import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import express from 'express'

// Der Ton-Ordner des Servers liegt im Test in einem eigenen Temp-Ordner.
const libDir = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR || '/tmp'}/audio-library-test-${process.pid}`
  process.env.AUDIO_LIBRARY_DIR = dir
  return dir
})

import { config } from '../src/config'
import {
  AudioLibrary,
  AudioLibraryFullError,
  buildClipMp3Args,
  cleanAudioName,
  downloadName,
  parseAudioMeta,
} from '../src/lib/audioLibrary'
import { mediaStore } from '../src/lib/media'
import { probeMedia } from '../src/lib/probe'
import type { DocAudioClip } from '../src/lib/render/doc'
import { audioLibraryRouter } from '../src/routes/audioLibrary'

const s = (seconds: number) => Math.round(seconds * 1_000_000)

describe('AudioLibrary', () => {
  let dir = ''
  let src = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'audio-lib-'))
    src = path.join(dir, 'quelle.bin')
    await writeFile(src, 'mp3-daten')
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  it('speichert MP3 + Metadaten, liest sie nach einem Neustart wieder ein, löscht', async () => {
    const libPath = path.join(dir, 'lib')
    const a = new AudioLibrary(libPath, 1000)
    const f = await a.add(src, 'Interview – Ton 0:12–0:31.mp3', 19)
    expect(f).toMatchObject({ name: 'Interview – Ton 0:12–0:31', size: 9, duration: 19 })
    expect((await readdir(libPath)).sort()).toEqual([`${f.id}.json`, `${f.id}.mp3`].sort())
    await writeFile(path.join(libPath, 'kaputt.json'), '{')

    const b = new AudioLibrary(libPath, 1000)
    await b.init()
    expect(b.list()).toEqual([f])
    expect(b.totalBytes).toBe(9)
    expect(await b.remove(f.id)).toBe(true)
    expect(await b.remove(f.id)).toBe(false)
    expect((await readdir(libPath)).filter((n) => n.startsWith(f.id))).toEqual([])
  })

  it('meldet einen vollen Ordner', async () => {
    const a = new AudioLibrary(path.join(dir, 'voll'), 10)
    await a.add(src, 'eins', 1)
    await expect(a.add(src, 'zwei', 1)).rejects.toBeInstanceOf(AudioLibraryFullError)
  })

  it('bereinigt Namen und Metadaten', () => {
    expect(cleanAudioName('../a/b\u0000c.mp3')).toBe('.. a b c')
    expect(cleanAudioName('   ')).toBe('Ton')
    expect(downloadName('Interview – Ton 0:12–0:31')).toBe('Interview – Ton 0.12–0.31.mp3')
    expect(downloadName('a?b*c')).toBe('a_b_c.mp3')
    expect(parseAudioMeta({ id: 'x' })).toBeNull()
    expect(
      parseAudioMeta({ id: '11111111-1111-4111-8111-111111111111', size: -1, duration: 'x' }),
    ).toMatchObject({ name: 'Ton', size: 0, duration: 0 })
  })
})

describe('buildClipMp3Args', () => {
  const clip = (over: Partial<DocAudioClip> = {}): DocAudioClip => ({
    id: 'a1',
    kind: 'audio',
    asset: 'm',
    start: s(5),
    duration: s(2),
    sourceIn: s(1),
    speed: 1,
    gain: 1,
    fadeIn: null,
    fadeOut: null,
    envelope: null,
    ...over,
  })
  const filterOf = (args: string[]) => args[args.indexOf('-af') + 1]

  it('liest genau den Bereich der Quelle und schreibt MP3', () => {
    const args = buildClipMp3Args(clip(), '/in.mp4', '/out.mp3')
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 2)).toEqual(['-ss', '1.000000'])
    expect(args[args.indexOf('-t') + 1]).toBe('2.500000')
    expect(args).toContain('libmp3lame')
    expect(args.at(-1)).toBe('/out.mp3')
    expect(filterOf(args)).toContain('atrim=duration=2.000000')
    expect(filterOf(args)).not.toContain('volume')
    expect(filterOf(args)).not.toContain('atempo')
  })

  it('übernimmt Tempo, Lautstärke, Blende und Kurve des Clips', () => {
    const args = buildClipMp3Args(
      clip({
        speed: 2,
        gain: 0.5,
        fadeIn: { duration: s(0.5), curve: 'tri' },
        envelope: [
          { at: s(1), gain: 1 },
          { at: s(3), gain: 0 },
        ],
      }),
      '/in.mp4',
      '/out.mp3',
    )
    // Quelle: doppelt so viel Material wie die Länge auf der Timeline.
    expect(args[args.indexOf('-t') + 1]).toBe('4.500000')
    const f = filterOf(args)
    expect(f).toContain('atempo=2')
    expect(f).toContain('volume=0.500000')
    expect(f).toContain('afade=t=in')
    expect(f).toContain("volume='if(")
  })
})

describe('Routen /api/audio-library', () => {
  let server: Server
  let base = ''
  let mediaId = ''
  const source = path.join(config.tmpDir, 'audio-library-test-source.mp4')

  beforeAll(async () => {
    await mkdir(config.tmpDir, { recursive: true })
    execFileSync('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25:duration=4'],
      ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', source],
    ])
    mediaId = (await mediaStore.add(source, 'Interview.mp4', await probeMedia(source))).id
    const app = express()
    app.use('/api', audioLibraryRouter)
    server = app.listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  })

  afterAll(async () => {
    await new Promise((r) => server.close(r))
    await mediaStore.remove(mediaId).catch(() => undefined)
    await rm(source, { force: true })
    await rm(libDir, { recursive: true, force: true })
  })

  const doc = () => ({
    version: 2,
    settings: { width: 160, height: 90, fps: 25, background: '#000000', sampleRate: 48000 },
    assets: { [mediaId]: { id: mediaId, kind: 'video', duration: s(4), name: 'Interview.mp4' } },
    tracks: [
      { id: 'V1', kind: 'video', hidden: false, clips: [] },
      {
        id: 'A1',
        kind: 'audio',
        muted: false,
        volume: 1,
        clips: [
          {
            id: 'ton1',
            kind: 'audio',
            asset: mediaId,
            start: s(3),
            duration: s(1.5),
            sourceIn: s(1),
            speed: 1,
            gain: 1,
          },
        ],
      },
    ],
  })
  const post = (body: unknown) =>
    fetch(`${base}/audio-library`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('lehnt fehlende oder falsche Clips ab', async () => {
    expect((await post({ doc: { version: 1 }, clipId: 'ton1' })).status).toBe(422)
    expect((await post({ doc: doc(), clipId: 'gibt-es-nicht' })).status).toBe(422)
  })

  it('erzeugt eine MP3, listet, spielt, lädt herunter, legt in die Medienliste, löscht', async () => {
    const res = await post({ doc: doc(), clipId: 'ton1' })
    expect(res.status).toBe(201)
    const { file } = (await res.json()) as { file: { id: string; name: string; duration: number } }
    expect(file.name).toBe('Interview – Ton 0:01–0:02')
    expect(file.duration).toBeCloseTo(1.5, 3)
    expect(await readdir(libDir)).toContain(`${file.id}.mp3`)

    const list = (await (await fetch(`${base}/audio-library`)).json()) as {
      files: Array<{ id: string }>
      maxBytes: number
    }
    expect(list.files.map((f) => f.id)).toContain(file.id)
    expect(list.maxBytes).toBe(config.maxAudioLibraryTotalBytes)

    const play = await fetch(`${base}/audio-library/${file.id}/file`)
    expect(play.status).toBe(200)
    expect(play.headers.get('content-type')).toBe('audio/mpeg')
    expect(play.headers.get('content-disposition')).toBeNull()
    expect((await play.arrayBuffer()).byteLength).toBeGreaterThan(1000)
    const dl = await fetch(`${base}/audio-library/${file.id}/file?download=1`)
    expect(dl.headers.get('content-disposition')).toContain('attachment')
    await dl.arrayBuffer()

    const info = await probeMedia(path.join(libDir, `${file.id}.mp3`))
    expect(info.hasAudio).toBe(true)
    expect(info.hasVideo).toBe(false)
    expect(info.duration).toBeGreaterThan(1.4)
    expect(info.duration).toBeLessThan(1.6)

    const media = await fetch(`${base}/audio-library/${file.id}/media`, { method: 'POST' })
    expect(media.status).toBe(201)
    const view = (await media.json()) as { id: string; kind: string; name: string }
    expect(view).toMatchObject({ kind: 'audio' })
    await mediaStore.remove(view.id)

    expect((await fetch(`${base}/audio-library/${file.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await fetch(`${base}/audio-library/${file.id}/file`)).status).toBe(404)
    expect(await readdir(libDir)).not.toContain(`${file.id}.mp3`)
  }, 30_000)
})
