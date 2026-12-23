import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { writeFileSync } from 'node:fs'
import { parseFfmpegMajor } from '../src/lib/ffmpeg'
import {
  buildRenderArgs,
  compileTimeline,
  FILTER_SCRIPT_MIN,
  filterScriptOption,
  filterText,
  needsFilterScript,
} from '../src/lib/render/compile'
import { parseTimelineDoc, type RenderDoc } from '../src/lib/render/doc'
import {
  effectEnvelope,
  markerEffectFilters,
  markerEffectLayers,
  ENABLE_GROUP_TERMS,
  MAX_ENABLE_TERMS,
  mergeEnables,
  sumExpr,
  noise3,
} from '../src/lib/render/effects'

const s = (seconds: number) => Math.round(seconds * 1_000_000)

function rawDoc(markers: unknown[]): Record<string, unknown> {
  return {
    version: 2,
    settings: { width: 640, height: 360, fps: 25, background: '#000000', sampleRate: 48000 },
    assets: { a: { id: 'a', kind: 'video', duration: s(4) } },
    tracks: [
      {
        id: 'V1',
        kind: 'video',
        hidden: false,
        clips: [
          { id: 'v1', kind: 'video', asset: 'a', start: 0, duration: s(4), sourceIn: 0, speed: 1 },
        ],
      },
    ],
    markers,
  }
}
function parsed(raw: unknown): RenderDoc {
  const r = parseTimelineDoc(raw)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.doc
}
const effect = (over: Record<string, unknown> = {}) => ({
  kind: 'flash',
  color: '#FFFFFF',
  intensity: 1,
  duration: s(0.4),
  ...over,
})
const sources = { a: { path: '/m/a.mp4', hasAudio: false } }

describe('Drop-Effekte: Prüfung und Filter', () => {
  it('liest gültige Effekte, Ungültiges fällt still weg', () => {
    const doc = parsed(
      rawDoc([
        { id: 'm1', at: s(1), label: 'Drop', effect: effect() },
        { id: 'm2', at: s(2), label: '', effect: effect({ kind: 'laser' }) },
        { id: 'm3', at: s(2.5), label: '', effect: effect({ intensity: 2 }) },
        { id: 'm4', at: s(3), label: '', effect: effect({ kind: 'strobe', rate: 50 }) },
        { id: 'm5', at: s(3.5), label: 'ohne' },
      ]),
    )
    expect(doc.effects).toEqual([
      { at: s(1), kind: 'flash', color: '#ffffff', intensity: 1, duration: s(0.4), rate: 8 },
    ])
    // Kapitel bleiben unberührt.
    expect(doc.markers.map((m) => m.label)).toEqual(['Drop', '', '', '', 'ohne'])
  })

  it('Hüllkurven: Blitz klingt ab, Farbblitz steigt erst, Vignette pulsiert', () => {
    expect(effectEnvelope('flash', 0)).toBe(1)
    expect(effectEnvelope('flash', 1)).toBe(0)
    expect(effectEnvelope('burst', 0.2)).toBeCloseTo(1)
    expect(effectEnvelope('burst', 0)).toBe(0)
    expect(effectEnvelope('vignette', 0.5)).toBeCloseTo(1)
  })

  it('baut Stufen nur im Abschnitt, Stroboskop als ein Filter', () => {
    const doc = parsed(
      rawDoc([
        { id: 'm1', at: s(1), label: '', effect: effect() },
        { id: 'm2', at: s(3), label: '', effect: effect({ kind: 'strobe', rate: 10 }) },
      ]),
    )
    const all = markerEffectFilters(doc.effects ?? [], {
      t0: 0,
      t1: 4,
      frameSec: 0.04,
      width: 640,
      height: 360,
    })
    expect(all.filter((f) => f.includes('0xffffff')).length).toBe(all.length)
    expect(all.some((f) => f.includes('mod(t-3,0.1),0.05)'))).toBe(true)
    // 0,4 s bei 25 Bildern/s = 10 Stufen (die letzte fast durchsichtig).
    expect(all.length).toBeGreaterThanOrEqual(9)
    const late = markerEffectFilters(doc.effects ?? [], {
      t0: 2,
      t1: 4,
      frameSec: 0.04,
      width: 640,
      height: 360,
    })
    expect(late).toHaveLength(1)
    const c = compileTimeline(doc, { sources })
    expect(c.filter).toContain('[vprefx]setpts=PTS+0.000000/TB,drawbox=')
    expect(compileTimeline(parsed(rawDoc([])), { sources }).filter).not.toContain('drawbox')
  })

  it('Vignette zeichnet Ringe vom Rand nach innen', () => {
    const doc = parsed(
      rawDoc([
        { id: 'm', at: 0, label: '', effect: effect({ kind: 'vignette', color: '#ff0044' }) },
      ]),
    )
    const f = markerEffectFilters(doc.effects ?? [], {
      t0: 0,
      t1: 4,
      frameSec: 0.04,
      width: 640,
      height: 360,
    })
    expect(f.some((x) => x.startsWith('drawbox=x=0:y=0:w=iw-0:h=ih-0:t=14:color=0xff0044@'))).toBe(
      true,
    )
    expect(f.some((x) => x.startsWith('drawbox=x=56:y=56:'))).toBe(true)
  })
})

describe('Drop-Effekte mit echtem FFmpeg', () => {
  let dir = ''
  let real: Record<string, { path: string; hasAudio: boolean }> = {}
  /** Mittlerer Farbwert (RGB) eines Bildes; `n` = Bildnummer. */
  const pixel = (file: string, n: number, x = 320, y = 180) => {
    const raw = execFileSync('ffmpeg', [
      ...['-v', 'error', '-i', file],
      ...['-vf', `select=eq(n\\,${n}),crop=8:8:${x}:${y},scale=1:1`, '-frames:v', '1'],
      ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    ])
    return [raw[0], raw[1], raw[2]]
  }
  const render = (doc: RenderDoc, name: string, range?: { start: number; end: number }) => {
    const out = path.join(dir, name)
    const c = compileTimeline(doc, { sources: real, ...(range ? { range } : {}) })
    execFileSync('ffmpeg', buildRenderArgs(c, { output: out, preset: 'ultrafast', crf: 16 }), {
      stdio: 'ignore',
    })
    return out
  }

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'vc-fx-'))
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x202020:s=640x360:r=25:d=4'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
      path.join(dir, 'a.mp4'),
    ])
    real = { a: { path: path.join(dir, 'a.mp4'), hasAudio: false } }
  })
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('Blitz macht das Bild am Marker hell und klingt ab', () => {
    const doc = parsed(rawDoc([{ id: 'm', at: s(1), label: '', effect: effect() }]))
    const out = render(doc, 'flash.mp4')
    expect(pixel(out, 10)[0]).toBeLessThan(50) // vorher
    expect(pixel(out, 25)[0]).toBeGreaterThan(200) // am Marker
    expect(pixel(out, 32)[0]).toBeLessThan(pixel(out, 27)[0]) // klingt ab
    expect(pixel(out, 40)[0]).toBeLessThan(50) // vorbei
  })

  it('Farbblitz färbt, Vignette nur den Rand; Abschnitt ab Mitte des Effekts', () => {
    const doc = parsed(
      rawDoc([
        { id: 'm', at: s(1), label: '', effect: effect({ kind: 'burst', color: '#ff0000' }) },
        {
          id: 'n',
          at: s(2),
          label: '',
          effect: effect({ kind: 'vignette', color: '#00ff00', duration: s(1) }),
        },
      ]),
    )
    const out = render(doc, 'fx.mp4')
    const red = pixel(out, 27)
    expect(red[0] - red[2]).toBeGreaterThan(80)
    const edge = pixel(out, 62, 0, 0)
    const centre = pixel(out, 62)
    expect(edge[1] - edge[0]).toBeGreaterThan(80)
    expect(Math.abs(centre[1] - centre[0])).toBeLessThan(15)
    // Vorschau-Abschnitt ab 2,48 s: Effekt läuft mit Timeline-Zeit weiter.
    const part = render(doc, 'part.mp4', { start: s(2.48), end: s(3) })
    const e2 = pixel(part, 0, 0, 0)
    expect(e2[1] - e2[0]).toBeGreaterThan(80)
  })
  it('Blitz an jedem von 18 Schlägen, Filtergraph aus der Datei', () => {
    const markers = Array.from({ length: 18 }, (_, i) => ({
      id: `m${i}`,
      at: s(0.2 * (i + 1)),
      label: '',
      beat: true,
      effect: effect({ duration: s(0.1) }),
    }))
    const doc = parsed(rawDoc(markers))
    const c = compileTimeline(doc, { sources: real })
    const out = path.join(dir, 'many.mp4')
    const enc = { output: out, preset: 'ultrafast', crf: 16 }
    const script = path.join(dir, 'many-filter.txt')
    writeFileSync(script, filterText(c, enc), 'utf8')
    const major = parseFfmpegMajor(String(execFileSync('ffmpeg', ['-version'])))
    execFileSync(
      'ffmpeg',
      buildRenderArgs(c, {
        ...enc,
        filterScript: { path: script, option: filterScriptOption(major) },
      }),
      { stdio: 'ignore' },
    )
    expect(pixel(out, 4)[0]).toBeLessThan(50) // vor dem ersten Schlag
    // Schläge alle 5 Bilder ab Bild 5: hell am Schlag, dunkel davor.
    for (const n of [5, 10, 45, 90]) expect(pixel(out, n)[0]).toBeGreaterThan(150)
    for (const n of [9, 14, 49, 94]) expect(pixel(out, n)[0]).toBeLessThan(50)
  }, 120_000)

  it('Stroboskop wechselt hell und dunkel', () => {
    const doc = parsed(
      rawDoc([
        {
          id: 'm',
          at: s(1),
          label: '',
          effect: effect({ kind: 'strobe', rate: 5, duration: s(1) }),
        },
      ]),
    )
    const out = render(doc, 'strobe.mp4')
    // 5 Blitze je s bei 25 Bildern/s: 2–3 Bilder hell, dann dunkel.
    expect(pixel(out, 26)[0]).toBeGreaterThan(200)
    expect(pixel(out, 29)[0]).toBeLessThan(50)
    expect(pixel(out, 31)[0]).toBeGreaterThan(200)
    expect(pixel(out, 55)[0]).toBeLessThan(50)
  })

  /** Anteil heller Bildpunkte (Luma > 150) in Bild `n`. */
  const brightShare = (file: string, n: number) => {
    const raw = execFileSync('ffmpeg', [
      ...['-v', 'error', '-i', file],
      ...['-vf', `select=eq(n\\,${n}),format=gray`, '-frames:v', '1'],
      ...['-f', 'rawvideo', 'pipe:1'],
    ])
    let bright = 0
    for (const v of raw) if (v > 150) bright++
    return bright / raw.length
  }

  it('Film-Looks: Sepia tönt, Kratzer und Staub nur im Fenster, auch im Abschnitt', () => {
    const doc = parsed(
      rawDoc([
        { id: 'm', at: s(0.4), label: '', effect: effect({ kind: 'sepia', duration: s(1) }) },
        {
          id: 'n',
          at: s(2),
          label: '',
          effect: effect({ kind: 'scratches', color: '#ffffff', duration: s(1) }),
        },
        {
          id: 'o',
          at: s(3.2),
          label: '',
          effect: effect({ kind: 'dust', color: '#ffffff', duration: s(0.8) }),
        },
      ]),
    )
    const out = render(doc, 'looks.mp4')
    const before = pixel(out, 2)
    expect(Math.abs(before[0] - before[2])).toBeLessThan(4)
    const tinted = pixel(out, 20)
    expect(tinted[0] - tinted[2]).toBeGreaterThan(8)
    expect(brightShare(out, 40)).toBe(0)
    expect(brightShare(out, 60)).toBeGreaterThan(0.002) // Kratzer
    expect(brightShare(out, 90)).toBeGreaterThan(0.0005) // Staub
    // Vorschau-Abschnitt mitten im Kratzer-Effekt.
    const part = render(doc, 'looks-part.mp4', { start: s(2.4), end: s(2.8) })
    expect(brightShare(part, 3)).toBeGreaterThan(0.002)
  })

  it('Vintage, Schwarzweiß, Korn, Flackern und Glitch laufen durch', () => {
    const kinds = ['vintage', 'bw', 'grain', 'flicker', 'glitch']
    const doc = parsed(
      rawDoc(
        kinds.map((kind, i) => ({
          id: kind,
          at: s(0.2 + i * 0.75),
          label: '',
          effect: effect({ kind, duration: s(0.7), color: '#1a1208' }),
        })),
      ),
    )
    expect(doc.effects?.map((e) => e.kind)).toEqual(kinds)
    const out = render(doc, 'looks2.mp4')
    // Vintage (0,2–0,9 s) tönt warm, Schwarzweiß (0,95–1,65 s) bleibt neutral.
    const warm = pixel(out, 12)
    expect(warm[0] - warm[2]).toBeGreaterThan(5)
    const grey = pixel(out, 32)
    expect(Math.abs(grey[0] - grey[2])).toBeLessThan(4)
  })
})

describe('Effekte an hunderten Takt-Markern', () => {
  /** Blitz an jedem Schlag: 743 Schläge in 315 s wie in einem ganzen Lied. */
  const beats = (n: number, len: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `m${i}`,
      at: s(Math.round(((i + 0.5) * len * 25) / n) / 25),
      label: '',
      beat: true,
      effect: effect({ duration: s(0.2) }),
    }))

  it('mergeEnables fasst gleiche Filter zusammen und lässt einzelne unverändert', () => {
    expect(mergeEnables(["a=1:enable='x'", 'null', "b=2:enable='y'", "a=1:enable='z'"])).toEqual([
      "a=1:enable='x+z'",
      'null',
      "b=2:enable='y'",
    ])
    const many = Array.from({ length: MAX_ENABLE_TERMS + 1 }, (_, i) => `a=1:enable='t${i}'`)
    const merged = mergeEnables(many)
    expect(merged).toHaveLength(2)
    expect(merged[1]).toBe(`a=1:enable='t${MAX_ENABLE_TERMS}'`)
  })

  it('gruppiert lange enable-Summen in Klammern (FFmpeg 8 lehnt flache Ketten ab 100 ab)', () => {
    expect(sumExpr(['a', 'b'])).toBe('a+b')
    const terms = Array.from({ length: ENABLE_GROUP_TERMS * 2 + 1 }, (_, i) => `t${i}`)
    const expr = sumExpr(terms)
    expect(expr.startsWith('(t0+')).toBe(true)
    expect(expr.split('(')).toHaveLength(4)
    expect(expr.replace(/[()]/g, '')).toBe(terms.join('+'))
  })

  it('braucht für 743 Blitze nur wenige Filter statt tausender', () => {
    const doc = parsed(rawDoc(beats(743, 315)))
    expect(doc.effects).toHaveLength(743)
    const fx = markerEffectFilters(doc.effects ?? [], {
      t0: 0,
      t1: 315,
      frameSec: 0.04,
      width: 1280,
      height: 720,
    })
    // 5 Stufen je Blitz, je Stufe 743 Zeitfenster in Gruppen zu MAX_ENABLE_TERMS.
    // (die letzte, fast durchsichtige Stufe fällt weg).
    expect(fx.length).toBe(4 * Math.ceil(743 / MAX_ENABLE_TERMS))
    expect(fx.join(',').match(/gte\(t,/g)).toHaveLength(4 * 743)
  })

  it('wählt den Schalter für die Filter-Datei nach der FFmpeg-Version', () => {
    expect(parseFfmpegMajor('ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023')).toBe(6)
    expect(parseFfmpegMajor('ffmpeg version n7.1 Copyright')).toBe(7)
    expect(parseFfmpegMajor('ffmpeg version N-112345-gabcdef')).toBeNull()
    expect(filterScriptOption(6)).toBe('-filter_complex_script')
    expect(filterScriptOption(null)).toBe('-filter_complex_script')
    expect(filterScriptOption(7)).toBe('-/filter_complex')
    expect(needsFilterScript('x'.repeat(FILTER_SCRIPT_MIN - 1))).toBe(false)
    expect(needsFilterScript('x'.repeat(FILTER_SCRIPT_MIN))).toBe(true)
  })

  it('liest einen langen Filtergraph aus der Datei statt als Argument', () => {
    const c = compileTimeline(parsed(rawDoc(beats(40, 4))), { sources })
    const enc = { output: '/o.mp4', preset: 'ultrafast', crf: 20 }
    const inline = buildRenderArgs(c, enc)
    expect(inline[inline.indexOf('-filter_complex') + 1]).toBe(filterText(c, enc))
    const viaFile = buildRenderArgs(c, {
      ...enc,
      filterScript: { path: '/tmp/f.txt', option: '-filter_complex_script' },
    })
    expect(viaFile).not.toContain('-filter_complex')
    expect(viaFile[viaFile.indexOf('-filter_complex_script') + 1]).toBe('/tmp/f.txt')
    expect(viaFile.filter((a) => a !== '-filter_complex_script' && a !== '/tmp/f.txt')).toEqual(
      inline.filter((a) => a !== '-filter_complex' && a !== filterText(c, enc)),
    )
  })
})

describe('Film-Looks: Filtergraph', () => {
  const look = (kind: string, seconds: number) => ({
    at: s(1),
    kind: kind as never,
    color: '#1a1208',
    intensity: 1,
    duration: s(seconds),
    rate: 8,
  })
  const opts = { t0: 0, t1: 120, frameSec: 0.04, width: 1920, height: 1080 }

  it('bleibt bei 60 s Vintage und Glitch kurz (Argumentlänge)', () => {
    const fx = markerEffectFilters([look('vintage', 60), look('glitch', 60)], opts)
    const layers = markerEffectLayers([look('vintage', 60)], opts)
    const total = fx.join(',').length + layers.flatMap((l) => l.chains).join(';').length
    expect(layers).toHaveLength(2) // Kratzer + Staub
    expect(total).toBeLessThan(40_000)
  })

  it('Ebenen nur im Abschnitt, Zufall fest je Effekt', () => {
    expect(markerEffectLayers([look('dust', 1)], { ...opts, t0: 3, t1: 4 })).toEqual([])
    const [l] = markerEffectLayers([look('scratches', 4)], { ...opts, t0: 2, t1: 3 })
    expect([l.from, l.to]).toEqual([2, 3])
    expect(noise3(7, 3, 1)).toBe(noise3(7, 3, 1))
    expect(noise3(7, 3, 1)).not.toBe(noise3(7, 4, 1))
  })
})
