import { MICROS_PER_SECOND, type DocMarkerEffect } from './doc'

/**
 * Drop-Effekte an Markern (nach Muster des Beat-Drops im Visualizer):
 * Blitz, Farbblitz, Stroboskop und Vignetten-Puls, dazu Film-Looks (Vintage,
 * Sepia, Schwarzweiß, Filmkorn, Kratzer, Staub, Flackern, Glitch, siehe
 * {@link lookFilters}). Alles wird mit `drawbox`
 * über das fertige Bild gelegt; der Verlauf (Abklingen, Pulsieren) entsteht
 * aus kurzen Stufen, je Stufe ein `drawbox` mit eigener Deckkraft, das nur in
 * seinem Zeitfenster aktiv ist. Das ist billig (außerhalb des Fensters tut der
 * Filter nichts) und braucht keine Ausdrücke je Pixel.
 *
 * Die Zeiten sind die der ganzen Timeline (`t`); der Aufrufer verschiebt das
 * Bild dafür auf diese Zeiten, damit Effekte über Abschnittsgrenzen der
 * Vorschau hinweg nahtlos weiterlaufen.
 */

/** Höchstens so viele Stufen je Effekt (darüber sieht man keinen Unterschied). */
export const MAX_EFFECT_STEPS = 24
/** Ringe des Vignetten-Pulses (außen kräftig, nach innen schwächer). */
export const VIGNETTE_RINGS = 8
/** Breite des Vignetten-Rands als Anteil der kürzeren Bildseite. */
const VIGNETTE_DEPTH = 0.3

const num = (v: number): string => String(Number(v.toFixed(6)))

/** Hüllkurve je Art über dem Anteil `u` (0…1) der Effektdauer. */
export function effectEnvelope(kind: DocMarkerEffect['kind'], u: number): number {
  switch (kind) {
    case 'flash':
      return (1 - u) ** 2
    case 'burst':
      return u < 0.2 ? u / 0.2 : (1 - u) / 0.8
    case 'vignette':
      return Math.sin(Math.PI * u)
    default:
      return 1
  }
}

/** Film-Look-Arten: wirken gleichmäßig über die ganze Dauer. */
const LOOK_KINDS = new Set<DocMarkerEffect['kind']>([
  'vintage',
  'sepia',
  'bw',
  'grain',
  'scratches',
  'dust',
  'flicker',
  'glitch',
])

/** Höchstens so viele Glitch-Sprünge je Effekt und Abschnitt (Länge des Filtergraphen). */
export const MAX_GLITCH_STEPS = 240

/** Zufallszahl 0…1, fest je (Effekt-Zeit, Zeitfenster, Index): Vorschau und Export gleich. */
export function noise3(seed: number, slot: number, j: number): number {
  let h = (seed ^ Math.imul(slot + 1, 0x9e3779b1) ^ Math.imul(j + 1, 0x85ebca77)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000
}

/** Sepia-Matrix (Zeilen R, G, B), mit `level` zur Einheitsmatrix gemischt. */
const SEPIA = [
  [0.393, 0.769, 0.189],
  [0.349, 0.686, 0.168],
  [0.272, 0.534, 0.131],
]

interface LookOpts {
  t0: number
  t1: number
  width: number
  height: number
}

/**
 * Filter eines Film-Looks im Fenster `[a, b)` (Sekunden), die direkt in der
 * Kette laufen: Farbe (Sepia, Schwarzweiß), Korn, Flackern, dunkler Rand und
 * Glitch. Kratzer und Staub kommen als eigene Ebenen, siehe
 * {@link markerEffectLayers}.
 */
export function lookFilters(e: DocMarkerEffect, a: number, b: number, opts: LookOpts): string[] {
  const out: string[] = []
  const i = e.intensity
  const enable = `:enable='gte(t,${num(a)})*lt(t,${num(b)})'`
  const short = Math.min(opts.width, opts.height)

  const sepia = (level: number) => {
    const n = ['r', 'g', 'b']
    const parts = SEPIA.flatMap((row, r) =>
      row.map((v, c) => `${n[r]}${n[c]}=${num((r === c ? 1 - level : 0) + v * level)}`),
    )
    out.push(`colorchannelmixer=${parts.join(':')}${enable}`)
  }
  const grain = (level: number) =>
    out.push(`noise=alls=${Math.round(6 + 44 * level)}:allf=t+u${enable}`)
  const flicker = (level: number) =>
    out.push(`eq=brightness='${num(0.12 * level)}*sin(t*31)*sin(t*7.3)':eval=frame${enable}`)

  switch (e.kind) {
    case 'sepia':
      sepia(i)
      break
    case 'bw':
      out.push(`hue=s=${num(1 - i)}${enable}`)
      break
    case 'grain':
      grain(i)
      break
    case 'flicker':
      flicker(i)
      break
    case 'glitch': {
      // Kurze Sprünge (je 1/8 s), Lage und Stärke fest aus noise3.
      const slot = 1 / 8
      const seed = Math.round(e.at / 1000) | 0
      const lo = Math.max(a, opts.t0)
      const hi = Math.min(b, opts.t1)
      const first = Math.max(0, Math.floor((lo - a) / slot))
      const last = Math.ceil((hi - a) / slot)
      let steps = 0
      for (let k = first; k < last && steps < MAX_GLITCH_STEPS; k++) {
        if (noise3(seed, k, 0) > 0.35 + 0.45 * i) continue
        const from = a + k * slot
        const to = Math.min(b, from + slot)
        if (to <= lo || from >= hi) continue
        const shift = Math.max(2, Math.round(short * 0.04 * i * (0.3 + noise3(seed, k, 1))))
        const dir = noise3(seed, k, 2) < 0.5 ? -1 : 1
        out.push(
          `rgbashift=rh=${dir * shift}:bh=${-dir * shift}:enable='gte(t,${num(from)})*lt(t,${num(to)})'`,
        )
        steps++
      }
      break
    }
    case 'vintage': {
      sepia(Math.min(1, i * 0.9))
      grain(i * 0.6)
      flicker(i * 0.6)
      // Dunkler Rand wie bei alten Projektoren (fest, ohne Puls).
      const ring = Math.max(1, Math.round((short * VIGNETTE_DEPTH) / VIGNETTE_RINGS))
      for (let j = 0; j < VIGNETTE_RINGS; j++) {
        const alpha = i * 0.6 * (1 - j / VIGNETTE_RINGS) ** 2
        if (alpha < 0.01) continue
        const inset = j * ring
        out.push(
          `drawbox=x=${inset}:y=${inset}:w=iw-${2 * inset}:h=ih-${2 * inset}:t=${ring}` +
            `:color=black@${num(alpha)}${enable}`,
        )
      }
      break
    }
  }
  return out
}

/** Bilder je Sekunde der Kratzer-/Staub-Ebenen (alte Filme wechseln sie ruckelig). */
export const LOOK_LAYER_FPS = 12

/** Gerade Maße (die Farbquelle ist yuv420p), mindestens 2. */
const even = (v: number) => Math.max(2, 2 * Math.round(v / 2))

/**
 * Schwelle, über der ein Anteil `share` der Rauschwerte liegt. Das Rauschen
 * (alls=100 auf Grau 128) ist gleichverteilt etwa 71…185 (gemessen mit FFmpeg 6.1).
 */
const threshold = (share: number) => Math.round(185 - 114 * Math.min(1, Math.max(0, share)))

/** Eine Ebene (Kratzer oder Staub): Quellketten und das Fenster, in dem sie liegt. */
export interface LookLayer {
  /** Ketten ohne Eingang; die letzte endet in `[label]` (RGBA mit Alpha). */
  chains: string[]
  label: string
  from: number
  to: number
}

/**
 * Kratzer und Staub als eigene Ebenen: Ein Rauschbild wird per Schwelle
 * ausgedünnt (wenige helle Punkte), vergrößert (Staub: Flecken, Kratzer: von
 * oben bis unten durchgehende Linien) und dient als Alpha einer Farbfläche.
 * So bleibt der Filtergraph kurz, egal wie lang der Effekt dauert. Nur der
 * Teil im Abschnitt `[t0, t1)` wird erzeugt.
 */
export function markerEffectLayers(
  effects: readonly DocMarkerEffect[],
  opts: LookOpts,
  prefix = 'fxl',
): LookLayer[] {
  const out: LookLayer[] = []
  const W = opts.width
  const H = opts.height
  for (const e of effects) {
    if (e.kind !== 'scratches' && e.kind !== 'dust' && e.kind !== 'vintage') continue
    const a = e.at / MICROS_PER_SECOND
    const b = a + e.duration / MICROS_PER_SECOND
    const from = Math.max(a, opts.t0)
    const to = Math.min(b, opts.t1)
    if (to <= from) continue
    const dur = num(to - from)
    const seed = (Math.round(e.at / 1000) % 100000) + 1
    const color = e.kind === 'vintage' ? '0x1a1208' : `0x${e.color.slice(1)}`
    const level = e.intensity
    const parts: { kind: 'scratches' | 'dust'; level: number }[] =
      e.kind === 'vintage'
        ? [
            { kind: 'scratches', level },
            { kind: 'dust', level: level * 0.8 },
          ]
        : [{ kind: e.kind, level }]
    for (const part of parts) {
      const id = `${prefix}${out.length}`
      const s0 = seed + 2 * out.length
      const noise = (w: number, h: number, salt: number) =>
        `color=c=gray:s=${w}x${h}:r=${LOOK_LAYER_FPS}:d=${dur},` +
        `noise=alls=100:allf=t+u:all_seed=${s0 + salt},format=gray`
      const alpha = Math.round(255 * Math.min(1, 0.45 + 0.45 * part.level))
      const chains: string[] = []
      if (part.kind === 'scratches') {
        // Eine Zeile Rauschen, je 2 px eine Spalte; über die ganze Höhe gestreckt.
        const gw = even(W / 2)
        const share = Math.min(1, (2 + 4 * part.level) / gw)
        chains.push(
          `${noise(gw, 2, 0)},crop=iw:1:0:0,` +
            `lut=c0='if(gt(val,${threshold(share)}),${alpha},0)',` +
            `scale=${W}:${H}:flags=neighbor,setpts=PTS+${num(from)}/TB[${id}m]`,
        )
      } else {
        // Flecken: Zellen, in denen zwei unabhängige Rauschbilder zugleich hoch sind
        // (so werden auch sehr wenige Flecken möglich).
        const cell = Math.max(2, Math.round(Math.min(W, H) / 120))
        const gw = even(W / cell)
        const gh = even(H / cell)
        const share = Math.min(1, (8 + 40 * part.level) / (gw * gh))
        const tr = threshold(Math.sqrt(share))
        chains.push(
          `${noise(gw, gh, 0)}[${id}a]`,
          `${noise(gw, gh, 1)}[${id}b]`,
          `[${id}a][${id}b]blend=all_expr='if(gt(A,${tr})*gt(B,${tr}),${alpha},0)',` +
            `scale=${W}:${H}:flags=neighbor,setpts=PTS+${num(from)}/TB[${id}m]`,
        )
      }
      chains.push(
        `color=c=${color}:s=${W}x${H}:r=${LOOK_LAYER_FPS}:d=${dur},format=rgba,` +
          `setpts=PTS+${num(from)}/TB[${id}c]`,
        `[${id}c][${id}m]alphamerge[${id}]`,
      )
      out.push({ chains, label: id, from, to })
    }
  }
  return out
}

/**
 * Filter (durch Komma zu verketten) für alle Effekte, die den Abschnitt
 * `[t0, t1)` (Sekunden) berühren. `frameSec` ist die Dauer eines Bildes; mehr
 * Stufen als Bilder bringen nichts.
 */
export function markerEffectFilters(
  effects: readonly DocMarkerEffect[],
  opts: { t0: number; t1: number; frameSec: number; width: number; height: number },
): string[] {
  const out: string[] = []
  for (const e of effects) {
    const a = e.at / MICROS_PER_SECOND
    const d = e.duration / MICROS_PER_SECOND
    const b = a + d
    if (b <= opts.t0 || a >= opts.t1) continue
    const color = `0x${e.color.slice(1)}`
    if (LOOK_KINDS.has(e.kind)) {
      out.push(...lookFilters(e, a, b, opts))
      continue
    }
    if (e.kind === 'strobe') {
      const period = 1 / e.rate
      out.push(
        `drawbox=x=0:y=0:w=iw:h=ih:t=fill:color=${color}@${num(e.intensity)}` +
          `:enable='gte(t,${num(a)})*lt(t,${num(b)})*lt(mod(t-${num(a)},${num(period)}),${num(period / 2)})'`,
      )
      continue
    }
    const steps = Math.max(1, Math.min(MAX_EFFECT_STEPS, Math.ceil(d / opts.frameSec)))
    const ring = Math.max(
      1,
      Math.round((Math.min(opts.width, opts.height) * VIGNETTE_DEPTH) / VIGNETTE_RINGS),
    )
    for (let k = 0; k < steps; k++) {
      const from = a + (d * k) / steps
      const to = a + (d * (k + 1)) / steps
      if (to <= opts.t0 || from >= opts.t1) continue
      const level = e.intensity * effectEnvelope(e.kind, (k + 0.5) / steps)
      const enable = `:enable='gte(t,${num(from)})*lt(t,${num(to)})'`
      if (e.kind !== 'vignette') {
        if (level >= 0.01)
          out.push(`drawbox=x=0:y=0:w=iw:h=ih:t=fill:color=${color}@${num(level)}${enable}`)
        continue
      }
      for (let j = 0; j < VIGNETTE_RINGS; j++) {
        const alpha = level * (1 - j / VIGNETTE_RINGS) ** 2
        if (alpha < 0.01) continue
        const inset = j * ring
        out.push(
          `drawbox=x=${inset}:y=${inset}:w=iw-${2 * inset}:h=ih-${2 * inset}:t=${ring}` +
            `:color=${color}@${num(alpha)}${enable}`,
        )
      }
    }
  }
  return mergeEnables(out)
}

/** Höchstens so viele Zeitfenster je zusammengefasstem Filter (Länge des Ausdrucks). */
export const MAX_ENABLE_TERMS = 150

/** Höchstens so viele Summanden in einer Klammer des enable-Ausdrucks. */
export const ENABLE_GROUP_TERMS = 50

/**
 * Summe der Zeitfenster, in Klammern zu je `ENABLE_GROUP_TERMS` gruppiert:
 * FFmpeg 8 lehnt eine flache Kette ab etwa 100 Summanden ab (gemessen mit
 * 8.1: 99 geht, 100 nicht; 6.1 nimmt auch 300), gruppiert geht es.
 */
export function sumExpr(terms: readonly string[]): string {
  if (terms.length <= ENABLE_GROUP_TERMS) return terms.join('+')
  const groups: string[] = []
  for (let i = 0; i < terms.length; i += ENABLE_GROUP_TERMS)
    groups.push(`(${terms.slice(i, i + ENABLE_GROUP_TERMS).join('+')})`)
  return groups.join('+')
}

/**
 * Fasst gleiche Filter mit verschiedenen Zeitfenstern zu einem zusammen
 * (`enable='a+b+…'`). Mit Effekten an hunderten Takt-Markern stünden sonst
 * tausende Filter hintereinander, und jeder kostet je Bild Zeit, auch wenn
 * er gerade nichts tut (gemessen: 743 Blitze machten den Export 5× langsamer).
 * Die Reihenfolge richtet sich nach dem ersten Vorkommen; ein einzelner
 * Filter bleibt unverändert.
 */
export function mergeEnables(filters: readonly string[]): string[] {
  const groups = new Map<string, string[]>()
  const order: Array<{ head: string } | { plain: string }> = []
  for (const f of filters) {
    const m = /^(.*):enable='([^']*)'$/.exec(f)
    if (!m) {
      order.push({ plain: f })
      continue
    }
    const terms = groups.get(m[1])
    if (terms) terms.push(m[2])
    else {
      groups.set(m[1], [m[2]])
      order.push({ head: m[1] })
    }
  }
  const out: string[] = []
  for (const o of order) {
    if ('plain' in o) {
      out.push(o.plain)
      continue
    }
    const terms = groups.get(o.head) ?? []
    for (let i = 0; i < terms.length; i += MAX_ENABLE_TERMS)
      out.push(`${o.head}:enable='${sumExpr(terms.slice(i, i + MAX_ENABLE_TERMS))}'`)
  }
  return out
}
