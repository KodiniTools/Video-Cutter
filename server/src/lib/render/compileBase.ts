import {
  MICROS_PER_SECOND,
  clipEnd,
  docDuration,
  type DocAudioClip,
  type DocColor,
  type DocGraphicKey,
  type DocCropKey,
  type DocVideoClip,
  type DocVolumePoint,
  type RenderDoc,
  type Time,
} from './doc'

/** Quelle eines Mediums auf der Platte (vom Aufrufer aus dem MediaStore aufgelöst). */
export interface RenderSource {
  path: string
  hasAudio: boolean
}

/** Hochgeladene Grafik (PNG) auf der Platte, mit ihren Pixelmaßen. */
export interface RenderGraphic {
  path: string
  width: number
  height: number
}

export interface CompileOptions {
  /** Dateien je Asset-ID. Fehlt eine benötigte Quelle, wirft der Compiler. */
  sources: Record<string, RenderSource>
  /**
   * Bilder je Grafik-ID. Grafiken, deren Bild fehlt, werden ausgelassen (der
   * Aufrufer meldet das dem Editor, der das Bild dann erneut hochlädt).
   */
  graphics?: Record<string, RenderGraphic>
  /** Abschnitt der Timeline; Standard: 0 bis zum Ende des letzten Clips. */
  range?: { start: Time; end: Time }
  /** Ausgabegröße (z. B. kleiner für die Vorschau); Standard: Projektgröße. */
  size?: { width: number; height: number }
  /**
   * Lautstärke des fertigen Tons angleichen (EBU R128, -16 LUFS). Nur für den
   * Export des Ganzen sinnvoll: Abschnittsweise angewandt würde jeder Abschnitt
   * für sich geregelt.
   */
  normalizeAudio?: boolean
}

/** Platzhalter im Filter; `buildRenderArgs` setzt die echten Pfade ein. */
export const ASS_PLACEHOLDER = '@@ASS@@'
export const FONTS_PLACEHOLDER = '@@FONTS@@'

export interface CompiledTimeline {
  /** Eingaben (`-ss … -i …`) in der Reihenfolge der Filter-Eingänge. */
  inputs: string[]
  /** Inhalt für `-filter_complex`; Ausgänge heißen `[vout]` und `[aout]`. */
  filter: string
  /**
   * Inhalt der Untertitel-Datei (ASS) für die Texte dieses Stücks, falls es
   * welche gibt. Der Filter verweist darauf über Platzhalter; wer rendert,
   * schreibt die Datei und nennt `buildRenderArgs` ihren Pfad.
   */
  ass?: string
  /** Länge des Ergebnisses in Bildern und Sekunden. */
  frames: number
  duration: number
  width: number
  height: number
  /** Bildrate als FFmpeg-Bruch, z. B. `30` oder `30000/1001`. */
  fps: string
  sampleRate: number
}

export class CompileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CompileError'
  }
}

export interface Rational {
  num: number
  den: number
}

/** Bildrate als Bruch; NTSC-Raten (29,97 usw.) werden exakt als n·1000/1001 erkannt. */
export function fpsRational(fps: number): Rational {
  if (Number.isInteger(fps)) return { num: fps, den: 1 }
  const ntsc = Math.round((fps * 1001) / 1000)
  if (Math.abs((ntsc * 1000) / 1001 - fps) < 0.005) return { num: ntsc * 1000, den: 1001 }
  return { num: Math.round(fps * 1000), den: 1000 }
}

/** Sekunden für FFmpeg: feste Nachkommastellen, keine Exponentialschreibweise. */
export function sec(value: number): string {
  return value.toFixed(6)
}

export function num(value: number): string {
  return Number(value.toFixed(6)).toString()
}

/**
 * Farbkorrektur als `eq`-Filter. Die Werte −1 … 1 des Editors werden auf
 * brauchbare Bereiche gelegt: Helligkeit ±0,4, Kontrast 0,4–1,6, Sättigung 0–2.
 */
export function colorFilter(c: DocColor): string {
  return (
    `eq=brightness=${num(c.brightness * 0.4)}` +
    `:contrast=${num(1 + c.contrast * 0.6)}` +
    `:saturation=${num(1 + c.saturation)}`
  )
}

/** Ein Stück einer Spur im Abschnitt: Clip oder Lücke, Länge in Bildern. */
export type Piece<C> = {
  frames: number
  clip: C | null
  /** Versatz in den Clip hinein (µs). */ offset: Time
}

/**
 * Zerlegt eine Spur im Bereich [f0, f1) in Clips und Lücken auf dem Bildraster.
 * Liefert `null`, wenn kein Clip der Spur in den Bereich fällt.
 */
export function pieces<C extends { start: Time; duration: Time }>(
  clips: readonly C[],
  frameOf: (t: Time) => number,
  timeOf: (frame: number) => Time,
  f0: number,
  f1: number,
): Piece<C>[] | null {
  const out: Piece<C>[] = []
  let cursor = f0
  let any = false
  for (const clip of clips) {
    const a = Math.min(f1, Math.max(cursor, frameOf(clip.start)))
    const b = Math.min(f1, Math.max(a, frameOf(clipEnd(clip))))
    if (b <= a) continue
    if (a > cursor) out.push({ frames: a - cursor, clip: null, offset: 0 })
    out.push({ frames: b - a, clip, offset: Math.max(0, timeOf(a) - clip.start) })
    cursor = b
    any = true
  }
  if (!any) return null
  if (cursor < f1) out.push({ frames: f1 - cursor, clip: null, offset: 0 })
  return out
}

/** Kürzeste Blende, die noch gerendert wird. */
export const MIN_FADE: Time = 20_000

/**
 * `volume` mit der Lautstärke-Kurve eines Ton-Clips. Der Filter sitzt vor dem
 * Tempo, dort läuft `t` in Quellzeit ab `from` (Sekunden in der Quelle).
 * Zwischen den Punkten linear, davor und dahinter der erste bzw. letzte Wert.
 */
export function envelopeFilter(points: readonly DocVolumePoint[], from: number): string[] {
  if (points.length === 0) return []
  const at = (p: DocVolumePoint) => num(p.at / MICROS_PER_SECOND)
  const T = `(t+${num(from)})`
  let expr = num(points[points.length - 1].gain)
  for (let i = points.length - 2; i >= 0; i--) {
    const a = points[i]
    const b = points[i + 1]
    const slope = num((b.gain - a.gain) / ((b.at - a.at) / MICROS_PER_SECOND))
    expr = `if(lt(${T},${at(b)}),${num(a.gain)}+(${slope})*(${T}-${at(a)}),${expr})`
  }
  expr = `if(lt(${T},${at(points[0])}),${num(points[0].gain)},${expr})`
  return [`volume='${expr}':eval=frame`]
}

/**
 * Ausdruck für einen Wert, der sich zwischen Stützpunkten gleichmäßig ändert;
 * davor und dahinter gilt der erste bzw. letzte Wert. `T` ist der Ausdruck für
 * die Zeit in Sekunden, `points` sind nach Zeit aufsteigend. Mit `smooth`
 * läuft jeder Abschnitt sanft an und bremst ab (3f² − 2f³).
 */
export function piecewiseExpr(
  points: ReadonlyArray<{ at: number; value: number }>,
  T: string,
  smooth = false,
): string {
  if (points.length === 0) return '0'
  let expr = num(points[points.length - 1].value)
  for (let i = points.length - 2; i >= 0; i--) {
    const a = points[i]
    const b = points[i + 1]
    if (a.value === b.value) {
      expr = `if(lt(${T},${num(b.at)}),${num(a.value)},${expr})`
      continue
    }
    let part: string
    if (smooth) {
      const f = `((${T}-${num(a.at)})/${num(b.at - a.at)})`
      part = `${num(a.value)}+(${num(b.value - a.value)})*${f}*${f}*(3-2*${f})`
    } else {
      const slope = num((b.value - a.value) / (b.at - a.at))
      part = `${num(a.value)}+(${slope})*(${T}-${num(a.at)})`
    }
    expr = `if(lt(${T},${num(b.at)}),${part},${expr})`
  }
  return `if(lt(${T},${num(points[0].at)}),${num(points[0].value)},${expr})`
}

/**
 * Wie `piecewiseExpr` (gerade Stücke, außen gehalten), aber als ausgewogener
 * Baum statt als Kette: FFmpeg lehnt Ausdrücke ab, die etwa hundertfach
 * verschachtelt sind, und ein mitgeführter Ausschnitt hat oft mehr Punkte.
 */
export function treeExpr(points: ReadonlyArray<{ at: number; value: number }>, T: string): string {
  if (points.length === 0) return '0'
  if (points.length === 1) return num(points[0].value)
  const first = points[0].at
  const last = points[points.length - 1].at
  const C = `clip(${T},${num(first)},${num(last)})`
  const build = (lo: number, hi: number): string => {
    if (hi - lo === 1) {
      const a = points[lo]
      const b = points[hi]
      if (a.value === b.value) return num(a.value)
      const slope = num((b.value - a.value) / (b.at - a.at))
      return `${num(a.value)}+(${slope})*(${C}-${num(a.at)})`
    }
    const mid = (lo + hi) >> 1
    return `if(lt(${T},${num(points[mid].at)}),${build(lo, mid)},${build(mid, hi)})`
  }
  return build(0, points.length - 1)
}

/**
 * Punkte eines mitgeführten Ausschnitts, die für die Quellzeit `from`–`to`
 * nötig sind: alle dazwischen und je einer davor und danach. So bleibt der
 * Ausdruck kurz, wenn ein langer Clip in viele Stücke geschnitten wurde.
 */
export function cropKeysIn(keys: readonly DocCropKey[], from: Time, to: Time): DocCropKey[] {
  let first = 0
  while (first + 1 < keys.length && keys[first + 1].at <= from) first++
  let last = keys.length - 1
  while (last - 1 >= first && keys[last - 1].at >= to) last--
  const part = keys.slice(first, last + 1)
  // Bewegt sich in dem Stück nichts, genügt die Lage am Anfang.
  if (part.every((k) => k.x === part[0].x && k.y === part[0].y)) return part.slice(0, 1)
  return part
}

/**
 * Bewegung einer Grafik aus ihren Keyframes: Ausdrücke in `t` (Zeit der
 * Timeline) für Mitte und Größe. `start` ist der Clip-Anfang in Sekunden.
 * Bleibt die Größe überall 1, entfällt das Skalieren je Bild.
 */
export function graphicMotion(
  keys: readonly DocGraphicKey[],
  start: number,
  smooth: boolean,
): { x: string; y: string; scale?: string } {
  const T = `(t-${num(start)})`
  const curve = (pick: (k: DocGraphicKey) => number) =>
    keys.every((k) => pick(k) === pick(keys[0]))
      ? num(pick(keys[0]))
      : piecewiseExpr(
          keys.map((k) => ({ at: k.at / MICROS_PER_SECOND, value: pick(k) })),
          T,
          smooth,
        )
  return {
    x: curve((k) => k.x),
    y: curve((k) => k.y),
    ...(keys.some((k) => k.scale !== 1) ? { scale: curve((k) => k.scale) } : {}),
  }
}

/** Vorlauf des Steuersignals beim automatischen Absenken (Sekunden). */
export const DUCK_PRIME_SEC = 0.3
/** Kompressor fürs Absenken: spricht ab etwa −34 dB an, lässt über 0,6 s los. */
export const DUCK_COMPRESSOR = 'threshold=0.02:ratio=20:attack=20:release=600'

/**
 * `afade` für das Stück eines Ton-Clips, das bei `offset` (Zeit im Clip)
 * beginnt und `length` lang ist. Die Zeitstempel werden dafür auf die Zeit im
 * Clip gesetzt, damit eine Blende über Abschnittsgrenzen der Vorschau hinweg
 * genauso klingt wie im Export. Überschneiden sich beide Blenden, werden sie
 * anteilig gekürzt.
 */
export function clipFadeFilters(clip: DocAudioClip, offset: Time, length: Time): string[] {
  let fin = Math.min(clip.fadeIn?.duration ?? 0, clip.duration)
  let fout = Math.min(clip.fadeOut?.duration ?? 0, clip.duration)
  if (fin + fout > clip.duration) {
    const scale = clip.duration / (fin + fout)
    fin = Math.floor(fin * scale)
    fout = Math.floor(fout * scale)
  }
  const s = (t: Time) => (t / MICROS_PER_SECOND).toFixed(6)
  const fx: string[] = []
  if (clip.fadeIn && fin >= MIN_FADE && offset < fin) {
    fx.push(`afade=t=in:st=0:d=${s(fin)}:curve=${clip.fadeIn.curve}`)
  }
  const outStart = clip.duration - fout
  if (clip.fadeOut && fout >= MIN_FADE && offset + length > outStart) {
    fx.push(`afade=t=out:st=${s(outStart)}:d=${s(fout)}:curve=${clip.fadeOut.curve}`)
  }
  if (fx.length === 0) return []
  return [`asetpts=PTS+${s(offset)}/TB`, ...fx, 'asetpts=PTS-STARTPTS']
}

/**
 * Gemeinsamer Zustand eines Compiler-Laufs: Bildraster und Abschnitt, Größe
 * und Farben sowie die wachsenden Listen der FFmpeg-Eingaben und Filterketten.
 * Die Teile des Compilers (Bild, Ebenen, Effekte, Ton) schreiben nacheinander
 * hinein; Eingangs- und Marken-Nummern zählen über alle Teile fort.
 */
export interface CompileContext {
  doc: RenderDoc
  opts: CompileOptions
  rate: Rational
  /** Bildrate als FFmpeg-Wert (`30` oder `30000/1001`). */
  fps: string
  frameOf: (t: Time) => number
  timeOf: (frame: number) => Time
  secondsOf: (frames: number) => number
  /** Erstes und (ausschließlich) letztes Bild des Abschnitts auf der Timeline. */
  f0: number
  f1: number
  frames: number
  /** Länge des Abschnitts in Sekunden. */
  duration: number
  /** Anfang und Ende des Abschnitts in Sekunden der ganzen Timeline. */
  t0: number
  t1: number
  width: number
  height: number
  size: string
  background: string
  /** Abtastrate des Projekts. */
  sr: number
  inputs: string[]
  chains: string[]
  /** Neue, eindeutige Marke im Filtergraphen. */
  label: (prefix: string) => string
  source: (assetId: string) => RenderSource
  /** FFmpeg-Eingabe anhängen; liefert ihren Index. */
  pushInput: (args: readonly string[]) => number
  /** Eingabe für ein Stück eines Clips; liefert den Index des Eingangs. */
  addInput: (clip: DocVideoClip | DocAudioClip, piece: Piece<unknown>, av: 'v' | 'a') => number
}

/** Legt den Zustand für `doc` bzw. den Abschnitt `opts.range` an. */
export function createCompileContext(doc: RenderDoc, opts: CompileOptions): CompileContext {
  const { settings } = doc
  const rate = fpsRational(settings.fps)
  const fps = rate.den === 1 ? String(rate.num) : `${rate.num}/${rate.den}`
  const frameOf = (t: Time): number => Math.round((t * rate.num) / (rate.den * MICROS_PER_SECOND))
  const timeOf = (frame: number): Time =>
    Math.round((frame * rate.den * MICROS_PER_SECOND) / rate.num)
  const secondsOf = (frames: number): number => (frames * rate.den) / rate.num

  const range = opts.range ?? { start: 0, end: docDuration(doc) }
  const f0 = frameOf(Math.max(0, range.start))
  const f1 = frameOf(range.end)
  const frames = f1 - f0
  if (!(frames > 0)) throw new CompileError('Der Abschnitt ist leer.')
  const duration = secondsOf(frames)

  const width = opts.size?.width ?? settings.width
  const height = opts.size?.height ?? settings.height
  const size = `${width}x${height}`
  const background = `0x${settings.background.slice(1)}`
  const sr = settings.sampleRate

  const inputs: string[] = []
  const chains: string[] = []
  let inputCount = 0
  const pushInput = (args: readonly string[]): number => {
    inputs.push(...args)
    return inputCount++
  }
  let labelCount = 0
  const label = (prefix: string): string => `${prefix}${labelCount++}`

  const source = (assetId: string): RenderSource => {
    const src = opts.sources[assetId]
    if (!src) throw new CompileError(`Quelle für Medium ${assetId} fehlt.`)
    return src
  }

  const addInput = (
    clip: DocVideoClip | DocAudioClip,
    piece: Piece<unknown>,
    av: 'v' | 'a',
  ): number => {
    const src = source(clip.asset)
    const span = secondsOf(piece.frames) * clip.speed
    if (clip.kind === 'still') {
      return pushInput(['-loop', '1', '-framerate', fps, '-t', sec(span), '-i', src.path])
    } else {
      const from = (clip.sourceIn + Math.round(piece.offset * clip.speed)) / MICROS_PER_SECOND
      // Etwas Reserve hinter dem Ende: Die genaue Länge schneidet der Filter.
      return pushInput([
        av === 'v' ? '-an' : '-vn',
        '-ss',
        sec(from),
        '-t',
        sec(span + 0.5),
        '-i',
        src.path,
      ])
    }
  }

  return {
    doc,
    opts,
    rate,
    fps,
    frameOf,
    timeOf,
    secondsOf,
    f0,
    f1,
    frames,
    duration,
    t0: secondsOf(f0),
    t1: secondsOf(f1),
    width,
    height,
    size,
    background,
    sr,
    inputs,
    chains,
    label,
    source,
    pushInput,
    addInput,
  }
}
