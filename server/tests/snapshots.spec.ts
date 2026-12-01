import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import express from 'express'

// Der Standbild-Ordner des Servers liegt im Test in einem eigenen Temp-Ordner.
const libDir = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR || '/tmp'}/snapshots-test-${process.pid}`
  process.env.SNAPSHOTS_DIR = dir
  return dir
})

import { config } from '../src/config'
import { mediaStore } from '../src/lib/media'
import { probeMedia } from '../src/lib/probe'
import type { RenderDoc } from '../src/lib/render/doc'
import {
  SnapshotLibrary,
  SnapshotsFullError,
  cleanSnapshotName,
  parseSnapshotMeta,
  snapshotDownloadName,
} from '../src/lib/snapshots'
import { snapshotClock, snapshotRange, snapshotsRouter } from '../src/routes/snapshots'

const s = (seconds: number) => Math.round(seconds * 1_000_000)

describe('SnapshotLibrary', () => {
  let dir = ''
  let src = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'snapshots-lib-'))
    src = path.join(dir, 'quelle.bin')
    await writeFile(src, 'png-daten')
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  it('speichert PNG + Metadaten, liest sie nach einem Neustart wieder ein, löscht', async () => {
    const libPath = path.join(dir, 'lib')
    const a = new SnapshotLibrary(libPath, 1000)
    const f = await a.add(src, {
      name: 'Standbild 0:12.345.png',
      width: 1920,
      height: 1080,
      at: 12.345,
    })
    expect(f).toMatchObject({ name: 'Standbild 0:12.345', size: 9, width: 1920, at: 12.345 })
    expect((await readdir(libPath)).sort()).toEqual([`${f.id}.json`, `${f.id}.png`].sort())
    await writeFile(path.join(libPath, 'kaputt.json'), '{')

    const b = new SnapshotLibrary(libPath, 1000)
    await b.init()
    expect(b.list()).toEqual([f])
    expect(await b.remove(f.id)).toBe(true)
    expect(await b.remove(f.id)).toBe(false)
    expect((await readdir(libPath)).filter((n) => n.startsWith(f.id))).toEqual([])
  })

  it('meldet einen vollen Ordner und trennt Besitzer', async () => {
    const a = new SnapshotLibrary(path.join(dir, 'voll'), 10)
    const mine = await a.add(src, { name: 'eins', width: 1, height: 1, at: 0 }, 'a'.repeat(32))
    await expect(a.add(src, { name: 'zwei', width: 1, height: 1, at: 0 })).rejects.toBeInstanceOf(
      SnapshotsFullError,
    )
    expect(a.list('b'.repeat(32))).toEqual([])
    expect(a.get(mine.id, 'b'.repeat(32))).toBeUndefined()
    expect(await a.remove(mine.id, 'b'.repeat(32))).toBe(false)
  })

  it('bereinigt Namen und Metadaten', () => {
    expect(cleanSnapshotName('../a/b\u0000c.png')).toBe('.. a b c')
    expect(cleanSnapshotName('  ')).toBe('Standbild')
    expect(snapshotDownloadName('Standbild 0:12.345')).toBe('Standbild 0.12.345.png')
    expect(parseSnapshotMeta({ id: 'x' })).toBeNull()
    expect(
      parseSnapshotMeta({ id: '11111111-1111-4111-8111-111111111111', size: -1, width: 'x' }),
    ).toMatchObject({ name: 'Standbild', size: 0, width: 0 })
    expect(snapshotClock(72.5)).toBe('1:12.500')
  })
})

describe('snapshotRange', () => {
  const doc = (fps: number, end: number) =>
    ({
      settings: { width: 16, height: 9, fps, background: '#000000', sampleRate: 48000 },
      tracks: [
        {
          id: 'V1',
          kind: 'video',
          hidden: false,
          clips: [
            { id: 'c', kind: 'video', asset: 'm', start: 0, duration: end, sourceIn: 0, speed: 1 },
          ],
        },
      ],
      markers: [],
      assets: {},
    }) as unknown as RenderDoc

  it('nimmt das Bild, in dessen Zeitraum der Zeitpunkt fällt', () => {
    expect(snapshotRange(doc(25, s(2)), s(1.03))).toEqual({ start: s(1), end: s(1.04) })
    expect(snapshotRange(doc(25, s(2)), s(1.04))).toEqual({ start: s(1.04), end: s(1.08) })
    expect(snapshotRange(doc(25, s(2)), -5)).toEqual({ start: 0, end: s(0.04) })
  })

  it('hinter dem Ende gilt das letzte Bild, leere Timeline = null', () => {
    expect(snapshotRange(doc(25, s(2)), s(9))).toEqual({ start: s(1.96), end: s(2) })
    expect(snapshotRange(doc(25, 0), 0)).toBeNull()
  })
})

describe('Routen /api/snapshots', () => {
  let server: Server
  let base = ''
  let mediaId = ''
  const source = path.join(config.tmpDir, 'snapshots-test-source.mp4')

  beforeAll(async () => {
    await mkdir(config.tmpDir, { recursive: true })
    // Erste zwei Sekunden rot, danach blau.
    execFileSync('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', 'color=c=red:size=320x180:rate=25:duration=2'],
      ...['-f', 'lavfi', '-i', 'color=c=blue:size=320x180:rate=25:duration=2'],
      ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4'],
      ...['-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source],
    ])
    mediaId = (await mediaStore.add(source, 'Film.mp4', await probeMedia(source))).id
    const app = express()
    app.use('/api', snapshotsRouter)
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
    settings: { width: 640, height: 360, fps: 25, background: '#000000', sampleRate: 48000 },
    assets: { [mediaId]: { id: mediaId, kind: 'video', duration: s(4), name: 'Film.mp4' } },
    tracks: [
      {
        id: 'V1',
        kind: 'video',
        hidden: false,
        clips: [
          {
            id: 'v',
            kind: 'video',
            asset: mediaId,
            start: 0,
            duration: s(4),
            sourceIn: 0,
            speed: 1,
          },
        ],
      },
      {
        id: 'A1',
        kind: 'audio',
        muted: false,
        volume: 1,
        clips: [
          {
            id: 'a',
            kind: 'audio',
            asset: mediaId,
            start: 0,
            duration: s(4),
            sourceIn: 0,
            speed: 1,
            gain: 1,
          },
        ],
      },
    ],
  })
  const post = (body: unknown) =>
    fetch(`${base}/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  /** Mittleres Pixel des PNGs als [r, g, b]. */
  const centerPixel = (file: string): number[] => {
    const raw = execFileSync('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-i', file],
      ...['-vf', 'crop=1:1:iw/2:ih/2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    ])
    return [...raw.subarray(0, 3)]
  }

  it('lehnt ungültige oder leere Timelines ab', async () => {
    expect((await post({ doc: { version: 1 }, at: 0 })).status).toBe(422)
    expect((await post({ doc: { ...doc(), tracks: [] }, at: 0 })).status).toBe(422)
  })

  it('erzeugt das Bild am Zeitpunkt in Projektgröße, listet, lädt, legt in die Medienliste, löscht', async () => {
    const red = await post({ doc: doc(), at: s(1) })
    expect(red.status).toBe(201)
    const { snapshot } = (await red.json()) as {
      snapshot: { id: string; name: string; width: number; height: number; at: number }
    }
    expect(snapshot).toMatchObject({ name: 'Standbild 0:01.000', width: 640, height: 360, at: 1 })
    const file = path.join(libDir, `${snapshot.id}.png`)
    const info = await probeMedia(file)
    expect([info.width, info.height]).toEqual([640, 360])
    const [r, g, b] = centerPixel(file)
    expect(r).toBeGreaterThan(230)
    expect(g).toBeLessThan(25)
    expect(b).toBeLessThan(25)

    const blue = await post({ doc: doc(), at: s(3), name: 'Blau' })
    const blueSnap = ((await blue.json()) as { snapshot: { id: string; name: string } }).snapshot
    expect(blueSnap.name).toBe('Blau')
    const [r2, , b2] = centerPixel(path.join(libDir, `${blueSnap.id}.png`))
    expect(r2).toBeLessThan(25)
    expect(b2).toBeGreaterThan(230)

    const list = (await (await fetch(`${base}/snapshots`)).json()) as {
      snapshots: Array<{ id: string }>
      maxBytes: number
    }
    expect(list.snapshots.map((f) => f.id)).toEqual([blueSnap.id, snapshot.id])
    expect(list.maxBytes).toBe(config.maxSnapshotsTotalBytes)

    const show = await fetch(`${base}/snapshots/${snapshot.id}/file`)
    expect(show.status).toBe(200)
    expect(show.headers.get('content-type')).toBe('image/png')
    expect(show.headers.get('content-disposition')).toBeNull()
    await show.arrayBuffer()
    const dl = await fetch(`${base}/snapshots/${snapshot.id}/file?download=1`)
    expect(dl.headers.get('content-disposition')).toContain('attachment')
    await dl.arrayBuffer()

    const media = await fetch(`${base}/snapshots/${snapshot.id}/media`, { method: 'POST' })
    expect(media.status).toBe(201)
    const view = (await media.json()) as { id: string; kind: string; width: number }
    expect(view).toMatchObject({ kind: 'image', width: 640 })
    await mediaStore.remove(view.id)

    for (const id of [snapshot.id, blueSnap.id])
      expect((await fetch(`${base}/snapshots/${id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await fetch(`${base}/snapshots/${snapshot.id}/file`)).status).toBe(404)
    expect(await readdir(libDir)).not.toContain(`${snapshot.id}.png`)
  }, 30_000)
})
