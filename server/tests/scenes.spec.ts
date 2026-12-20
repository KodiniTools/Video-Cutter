import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  buildSceneArgs,
  MIN_SCENE_SCORE,
  parseSceneAnalysis,
  SceneReducer,
  SceneStore,
  type SceneAnalysis,
} from '../src/lib/scenes'

/** Ausgabe von `metadata=print` für Bilder mit gegebenen Zeiten und Werten. */
function printed(frames: [number, number][]): string {
  return frames
    .map(
      ([t, s], i) =>
        `frame:${i}    pts:${i * 512}  pts_time:${t}\nlavfi.scene_score=${s.toFixed(6)}\n`,
    )
    .join('')
}

describe('SceneReducer', () => {
  it('nimmt Werte ab MIN_SCENE_SCORE, Zeit ab dem ersten Bild, erstes Bild nie', () => {
    const r = new SceneReducer()
    const text = printed([
      [0.5, 0.9],
      [0.5 + 1 / 30, 0.01],
      [0.5 + 2 / 30, 0.46],
      [0.5 + 3 / 30, MIN_SCENE_SCORE - 0.001],
      [0.5 + 4 / 30, 0.2],
    ])
    // In ungünstigen Stücken ankommen lassen (Zeile zerschnitten).
    r.push(text.slice(0, 37))
    r.push(text.slice(37, 120))
    r.push(text.slice(120))
    const a = r.finish()
    expect(a.cuts).toEqual([
      { t: 0.066667, score: 0.46 },
      { t: 0.133333, score: 0.2 },
    ])
    expect(a.fps).toBe(30)
    expect(a.duration).toBeCloseTo(5 / 30, 5)
  })

  it('leere Ausgabe = leeres Ergebnis', () => {
    expect(new SceneReducer().finish()).toEqual({ duration: 0, fps: 0, cuts: [] })
  })
})

describe('parseSceneAnalysis', () => {
  it('prüft gespeicherte Ergebnisse', () => {
    const ok = { duration: 4, fps: 30, cuts: [{ t: 2, score: 0.5 }] }
    expect(parseSceneAnalysis(ok)).toEqual(ok)
    expect(parseSceneAnalysis(null)).toBeNull()
    expect(parseSceneAnalysis({ ...ok, cuts: [{ t: -1, score: 0.5 }] })).toBeNull()
    expect(parseSceneAnalysis({ ...ok, cuts: [{ t: 1, score: 2 }] })).toBeNull()
    expect(parseSceneAnalysis({ ...ok, fps: 'x' })).toBeNull()
  })
})

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0

describe.skipIf(!hasFfmpeg)('Szenenwechsel mit FFmpeg', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'scenes-ff-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('findet harte Schnitte auf das Bild genau', async () => {
    const file = path.join(dir, 'cuts.mp4')
    // 2 s Testbild, 2 s Mandelbrot, 2 s Farbbalken bei 30 Bildern/s.
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=30:d=2',
      '-f',
      'lavfi',
      '-i',
      'mandelbrot=s=320x180:r=30',
      '-f',
      'lavfi',
      '-i',
      'smptebars=s=320x180:r=30:d=2',
      '-filter_complex',
      '[1]trim=duration=2,setpts=PTS-STARTPTS[m];[0][m][2]concat=n=3:v=1[v]',
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      file,
    ])
    const args = buildSceneArgs(file)
    const out = execFileSync('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 }).toString()
    const r = new SceneReducer()
    r.push(out)
    const a = r.finish()
    const strong = a.cuts.filter((c) => c.score >= 0.3).map((c) => c.t)
    expect(strong).toEqual([2, 4])
    expect(a.fps).toBe(30)
  })
})

describe('SceneStore', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'scenes-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const ID = '01234567-89ab-cdef-0123-456789abcdef'
  function media(info: Record<string, unknown> = { hasAudio: true }) {
    const used: string[] = []
    return {
      used,
      get: (id: string) => (id === ID ? ({ id, path: '/x/in.mp4', info } as never) : undefined),
      acquire: (ids: string[]) => void used.push(...ids.map((i) => `+${i}`)),
      release: async (ids: string[]) => void used.push(...ids.map((i) => `-${i}`)),
      onRemove: () => {},
    }
  }
  const result: SceneAnalysis = { duration: 6, fps: 30, cuts: [{ t: 2, score: 0.5 }] }

  it('rechnet einmal, teilt gleichzeitige Anfragen und speichert das Ergebnis', async () => {
    const m = media()
    let runs = 0
    const store = new SceneStore(
      (id) => path.join(dir, id),
      m,
      1000,
      async () => {
        runs++
        return result
      },
    )
    const [a, b] = await Promise.all([store.get(ID, 1000), store.get(ID, 1000)])
    expect(a).toEqual(result)
    expect(b).toEqual(result)
    expect(runs).toBe(1)
    expect(m.used).toEqual([`+${ID}`, `-${ID}`])
    const saved = JSON.parse(await readFile(path.join(dir, ID, 'scenes.json'), 'utf8'))
    expect(saved).toMatchObject({ version: 1, ...result })
  })

  it('liest ein gespeichertes Ergebnis, ohne neu zu rechnen', async () => {
    await mkdir(path.join(dir, ID), { recursive: true })
    await writeFile(path.join(dir, ID, 'scenes.json'), JSON.stringify({ version: 1, ...result }))
    const store = new SceneStore(
      (id) => path.join(dir, id),
      media(),
      1000,
      async () => {
        throw new Error('darf nicht rechnen')
      },
    )
    expect(await store.get(ID, 1000)).toEqual(result)
  })

  it('meldet „working“, solange die Auswertung länger dauert', async () => {
    let finish: (v: SceneAnalysis) => void = () => {}
    const store = new SceneStore(
      (id) => path.join(dir, id),
      media(),
      1000,
      () => new Promise<SceneAnalysis>((resolve) => (finish = resolve)),
    )
    expect(await store.get(ID, 5)).toBe('working')
    finish(result)
    expect(await store.get(ID, 1000)).toEqual(result)
  })

  it('unbekanntes Medium = null, Ton oder Foto = leer', async () => {
    const run = async () => result
    expect(await new SceneStore(() => dir, media(), 1000, run).get('nope', 10)).toBeNull()
    const audio = new SceneStore(() => dir, media({ hasVideo: false }), 1000, run)
    expect(await audio.get(ID, 10)).toEqual({ duration: 0, fps: 0, cuts: [] })
    const photo = new SceneStore(() => dir, media({ image: true }), 1000, run)
    expect(await photo.get(ID, 10)).toEqual({ duration: 0, fps: 0, cuts: [] })
  })
})
