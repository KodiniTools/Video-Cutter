import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildRenderArgs, compileTimeline, cropKeysIn, treeExpr } from '../src/lib/render/compile'
import { MAX_CROP_KEYS, parseTimelineDoc, type RenderDoc } from '../src/lib/render/doc'

const s = (seconds: number) => Math.round(seconds * 1_000_000)

/** Hochformat-Projekt mit einem Clip; `crop` und weitere Felder nach Wahl. */
function rawDoc(crop: unknown, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    settings: { width: 320, height: 360, fps: 25, background: '#00ff00', sampleRate: 48000 },
    assets: { a: { id: 'a', kind: 'video', duration: s(4) } },
    tracks: [
      {
        id: 'V1',
        kind: 'video',
        hidden: false,
        clips: [
          {
            id: 'v1',
            kind: 'video',
            asset: 'a',
            start: 0,
            duration: s(2),
            sourceIn: 0,
            speed: 1,
            crop,
            ...over,
          },
        ],
      },
    ],
  }
}

function parsed(raw: unknown): RenderDoc {
  const r = parseTimelineDoc(raw)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.doc
}

const HALF = { x: 0, y: 0, width: 0.5, height: 1 }
const PAN = [
  { at: 0, x: 0, y: 0 },
  { at: s(2), x: 0.5, y: 0 },
]
const sources = { a: { path: '/m/a.mp4', hasAudio: false } }
const filter = (raw: unknown, range?: { start: number; end: number }) =>
  compileTimeline(parsed(raw), { sources, ...(range ? { range } : {}) }).filter

describe('mitgeführter Zuschnitt: Prüfung', () => {
  it('nimmt aufsteigende Punkte an und lässt Fremdes weg', () => {
    const doc = parsed(rawDoc({ ...HALF, keys: PAN.map((k) => ({ ...k, extra: 1 })) }))
    expect(doc.tracks[0].clips[0]).toMatchObject({ crop: { ...HALF, keys: PAN } })
    expect(parsed(rawDoc(HALF)).tracks[0].clips[0].crop).toEqual(HALF)
  })

  it.each([
    ['ein Punkt', [PAN[0]]],
    ['keine Liste', 'x'],
    ['nicht aufsteigend', [PAN[1], PAN[0]]],
    ['gleiche Zeit', [PAN[0], { ...PAN[0] }]],
    ['über den Rand', [PAN[0], { at: s(1), x: 0.6, y: 0 }]],
    ['nach unten ohne Platz', [PAN[0], { at: s(1), x: 0, y: 0.1 }]],
    ['Zeit keine ganze Zahl', [PAN[0], { at: 1.5, x: 0, y: 0 }]],
    [
      'zu viele',
      Array.from({ length: MAX_CROP_KEYS + 1 }, (_, i) => ({ at: i * 1000, x: 0, y: 0 })),
    ],
  ])('lehnt ab: %s', (_name, keys) => {
    const r = parseTimelineDoc(rawDoc({ ...HALF, keys }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0].path).toBe('tracks[0].clips[0].crop.keys')
  })
})

describe('mitgeführter Zuschnitt: Filter', () => {
  it('rechnet die Lage je Bild in Quellzeit; die feste Achse bleibt eine Zahl', () => {
    const f = filter(rawDoc({ ...HALF, keys: PAN }))
    expect(f).toContain(
      "crop=trunc(iw*0.5/2)*2:trunc(ih*1/2)*2:'iw*(0+(0.25)*(clip((0+t*1),0,2)-0))':trunc(ih*0/2)*2,scale=320:360",
    )
  })

  it('Abschnitt der Vorschau und Tempo verschieben die Zeit', () => {
    const f = filter(rawDoc({ ...HALF, keys: PAN }, { speed: 2, sourceIn: s(1), duration: s(1) }), {
      start: s(0.4),
      end: s(1),
    })
    // Erstes Bild des Abschnitts: Quellzeit 1 + 0,4 · 2.
    expect(f).toContain('clip((1.8+t*2),0,2)')
  })

  it('viele Punkte: ausgewogen verschachtelt statt als lange Kette', () => {
    const pts = Array.from({ length: 65 }, (_, i) => ({ at: i, value: (i % 2) / 2 }))
    const expr = treeExpr(pts, 'T')
    let depth = 0
    let deepest = 0
    for (const ch of expr) {
      if (ch === '(') deepest = Math.max(deepest, ++depth)
      else if (ch === ')') depth--
    }
    expect(depth).toBe(0)
    expect(deepest).toBeLessThan(12)
    expect(treeExpr([pts[0]], 'T')).toBe('0')
    expect(treeExpr([], 'T')).toBe('0')
  })

  it('ohne Bewegung im Clip bleibt es beim einfachen Zuschnitt an der Lage dort', () => {
    const keys = [...PAN, { at: s(3), x: 0.5, y: 0 }, { at: s(4), x: 0.2, y: 0 }]
    const f = filter(rawDoc({ ...HALF, keys }, { sourceIn: s(2), duration: s(1) }))
    expect(f).toContain('crop=trunc(iw*0.5/2)*2:trunc(ih*1/2)*2:trunc(iw*0.5/2)*2:trunc(ih*0/2)*2')
    expect(f).not.toContain("'iw*(")
  })

  it('cropKeysIn: nur die Punkte des Stücks, je einer davor und danach', () => {
    const keys = [0, 1, 2, 3, 4, 5].map((n) => ({ at: s(n), x: n / 10, y: 0 }))
    expect(cropKeysIn(keys, s(2.5), s(3.5)).map((k) => k.at)).toEqual([s(2), s(3), s(4)])
    expect(cropKeysIn(keys, s(2), s(3)).map((k) => k.at)).toEqual([s(2), s(3)])
    expect(cropKeysIn(keys, s(7), s(9)).map((k) => k.at)).toEqual([s(5)])
    expect(cropKeysIn(keys, 0, s(9))).toHaveLength(6)
  })
})

describe('mitgeführter Zuschnitt mit echtem FFmpeg', () => {
  let dir = ''
  let real: Record<string, { path: string; hasAudio: boolean }> = {}
  const pixelAt = (file: string, n: number, x: number, y: number) => {
    const raw = execFileSync('ffmpeg', [
      ...['-v', 'error', '-i', file, '-frames:v', '1'],
      ...['-vf', `select=eq(n\\,${n}),crop=8:8:${x}:${y},scale=1:1`],
      ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    ])
    return [raw[0], raw[1], raw[2]]
  }
  const near = (rgb: number[], want: number[], tol = 45) =>
    rgb.every((v, i) => Math.abs(v - want[i]) <= tol)
  const render = (doc: RenderDoc, name: string, range?: { start: number; end: number }) => {
    const out = path.join(dir, name)
    const c = compileTimeline(doc, { sources: real, ...(range ? { range } : {}) })
    execFileSync('ffmpeg', buildRenderArgs(c, { output: out, preset: 'ultrafast', crf: 16 }), {
      stdio: 'ignore',
    })
    return out
  }
  const RED = [255, 0, 0]
  const BLUE = [0, 0, 255]

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'vc-cropkeys-'))
    // Links rot, rechts blau.
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x360:r=25:d=4'],
      ...['-f', 'lavfi', '-i', 'color=c=blue:s=320x360:r=25:d=4'],
      ...['-filter_complex', 'hstack', '-c:v', 'libx264', '-preset', 'ultrafast'],
      ...['-pix_fmt', 'yuv420p', path.join(dir, 'a.mp4')],
    ])
    real = { a: { path: path.join(dir, 'a.mp4'), hasAudio: false } }
  })
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('der Ausschnitt wandert von der linken zur rechten Hälfte', () => {
    const out = render(parsed(rawDoc({ ...HALF, keys: PAN })), 'pan.mp4')
    expect(near(pixelAt(out, 0, 150, 176), RED)).toBe(true)
    expect(near(pixelAt(out, 0, 300, 176), RED)).toBe(true)
    // Mitte der Fahrt: links noch rot, rechts schon blau.
    expect(near(pixelAt(out, 25, 40, 176), RED)).toBe(true)
    expect(near(pixelAt(out, 25, 270, 176), BLUE)).toBe(true)
    expect(near(pixelAt(out, 49, 20, 176), BLUE)).toBe(true)
  })

  it('die größte erlaubte Zahl von Punkten rendert', () => {
    const keys = Array.from({ length: MAX_CROP_KEYS }, (_, i) => ({
      at: i * 8000,
      x: i % 2 ? 0.5 : 0,
      y: 0,
    }))
    keys[keys.length - 1].x = 0.5
    const out = render(parsed(rawDoc({ ...HALF, keys })), 'many.mp4')
    expect(near(pixelAt(out, 0, 150, 176), RED)).toBe(true)
    expect(near(pixelAt(out, 49, 150, 176), BLUE)).toBe(true)
  })

  it('ein Abschnitt der Vorschau zeigt dieselbe Lage wie der ganze Film', () => {
    const doc = parsed(rawDoc({ ...HALF, keys: PAN }))
    const out = render(doc, 'part.mp4', { start: s(1), end: s(2) })
    expect(near(pixelAt(out, 0, 40, 176), RED)).toBe(true)
    expect(near(pixelAt(out, 0, 270, 176), BLUE)).toBe(true)
    expect(near(pixelAt(out, 24, 20, 176), BLUE)).toBe(true)
  })
})
