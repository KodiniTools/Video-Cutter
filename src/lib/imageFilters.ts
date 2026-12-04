/**
 * Bildbearbeitung für eigene Bilder: Farben, Filter-Vorlagen, Weichzeichnen,
 * Schärfen und Vignette – gerechnet auf den Pixeln (RGBA, nicht
 * vormultipliziert, wie `ImageData`).
 *
 * Bewusst ohne `ctx.filter`: Das gibt es nicht in jedem Browser, und so
 * hängt das Ergebnis nicht vom Browser ab. Vorschau und Export sehen
 * dasselbe, weil der Server nur das hier gezeichnete PNG bekommt.
 */

/** Filter-Vorlagen. `none` = keine. */
export const IMAGE_FILTERS = [
  'none',
  'grayscale',
  'sepia',
  'vintage',
  'noir',
  'vivid',
  'fade',
  'cool',
  'warm',
  'invert',
] as const
export type ImageFilter = (typeof IMAGE_FILTERS)[number]

export function isImageFilter(v: unknown): v is ImageFilter {
  return (IMAGE_FILTERS as readonly unknown[]).includes(v)
}

/** Einstellungen der Bildbearbeitung (alle neutral = Bild unverändert). */
export interface ImageAdjust {
  /** −1 … 1 (0 = unverändert). */
  brightness: number
  contrast: number
  saturation: number
  /** Wärme: + gelblich, − bläulich. */
  warmth: number
  /** Farbton drehen in Grad, −180 … 180. */
  hue: number
  filter: ImageFilter
  /** Stärke der Filter-Vorlage 0 … 1. */
  filterAmount: number
  /** 0 … 1 (Radius siehe `BLUR_MAX`). */
  blur: number
  /** 0 … 1. */
  sharpen: number
  /** Abdunkeln der Ränder 0 … 1. */
  vignette: number
}

export const NEUTRAL_ADJUST: ImageAdjust = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  hue: 0,
  filter: 'none',
  filterAmount: 1,
  blur: 0,
  sharpen: 0,
  vignette: 0,
}

/** Größter Weichzeichner-Radius als Anteil der Videohöhe (bei `blur` = 1). */
export const BLUR_MAX = 0.025
/** Radius der Unschärfemaske beim Schärfen (Anteil der Videohöhe, mind. 1 px). */
export const SHARPEN_RADIUS = 0.0015

const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0

/** Werte in gültige Grenzen; Unbekanntes wird neutral. */
export function clampAdjust(a: Partial<ImageAdjust>): ImageAdjust {
  const n = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d
  return {
    brightness: n(a.brightness, -1, 1, 0),
    contrast: n(a.contrast, -1, 1, 0),
    saturation: n(a.saturation, -1, 1, 0),
    warmth: n(a.warmth, -1, 1, 0),
    hue: n(a.hue, -180, 180, 0),
    filter: isImageFilter(a.filter) ? a.filter : 'none',
    filterAmount: n(a.filterAmount, 0, 1, 1),
    blur: n(a.blur, 0, 1, 0),
    sharpen: n(a.sharpen, 0, 1, 0),
    vignette: n(a.vignette, 0, 1, 0),
  }
}

/** Färbt die Farben um (Vorlage, Regler)? */
export function hasColorChange(a: ImageAdjust): boolean {
  return (
    (a.filter !== 'none' && a.filterAmount > 0) ||
    a.brightness !== 0 ||
    a.contrast !== 0 ||
    a.saturation !== 0 ||
    a.warmth !== 0 ||
    a.hue !== 0
  )
}

/** Ändert die Bearbeitung überhaupt etwas am Bild? */
export function hasAdjust(a: ImageAdjust): boolean {
  return hasColorChange(a) || a.blur > 0 || a.sharpen > 0 || a.vignette > 0
}

// --- Farben --------------------------------------------------------------------

type Rgb = [number, number, number]

const LR = 0.2126
const LG = 0.7152
const LB = 0.0722
const luma = (r: number, g: number, b: number) => LR * r + LG * g + LB * b

function saturate([r, g, b]: Rgb, f: number): Rgb {
  const l = luma(r, g, b)
  return [l + (r - l) * f, l + (g - l) * f, l + (b - l) * f]
}
function contrastRgb([r, g, b]: Rgb, f: number): Rgb {
  return [(r - 128) * f + 128, (g - 128) * f + 128, (b - 128) * f + 128]
}
function sepiaRgb([r, g, b]: Rgb): Rgb {
  return [
    0.393 * r + 0.769 * g + 0.189 * b,
    0.349 * r + 0.686 * g + 0.168 * b,
    0.272 * r + 0.534 * g + 0.131 * b,
  ]
}

/** Vorlage voll angewandt. */
function presetRgb(filter: ImageFilter, c: Rgb): Rgb {
  switch (filter) {
    case 'none':
      return c
    case 'grayscale': {
      const l = luma(c[0], c[1], c[2])
      return [l, l, l]
    }
    case 'sepia':
      return sepiaRgb(c)
    case 'vintage': {
      // Halb Sepia, weicher Kontrast, angehobene Schatten, leicht warm.
      const s = sepiaRgb(c)
      const m: Rgb = [(c[0] + s[0]) / 2, (c[1] + s[1]) / 2, (c[2] + s[2]) / 2]
      const k = contrastRgb(m, 0.85)
      return [k[0] * 0.9 + 30, k[1] * 0.88 + 22, k[2] * 0.8 + 18]
    }
    case 'noir': {
      const l = (luma(c[0], c[1], c[2]) - 128) * 1.45 + 128
      return [l, l, l]
    }
    case 'vivid':
      return contrastRgb(saturate(c, 1.55), 1.12)
    case 'fade': {
      const s = saturate(c, 0.7)
      return [s[0] * 0.82 + 34, s[1] * 0.82 + 34, s[2] * 0.82 + 38]
    }
    case 'cool':
      return [c[0] * 0.9, c[1] * 0.98 + 4, c[2] * 1.08 + 14]
    case 'warm':
      return [c[0] * 1.08 + 14, c[1] * 1.0 + 4, c[2] * 0.86]
    case 'invert':
      return [255 - c[0], 255 - c[1], 255 - c[2]]
    default: {
      const never: never = filter
      throw new Error(`Unbekannter Filter: ${String(never)}`)
    }
  }
}

/** Matrix zum Drehen des Farbtons (wie CSS `hue-rotate`). */
function hueMatrix(deg: number): number[] {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r)
  const s = Math.sin(r)
  return [
    0.213 + c * 0.787 - s * 0.213,
    0.715 - c * 0.715 - s * 0.715,
    0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143,
    0.715 + c * 0.285 + s * 0.14,
    0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787,
    0.715 - c * 0.715 + s * 0.715,
    0.072 + c * 0.928 + s * 0.072,
  ]
}

/**
 * Farbe eines Pixels (0 … 255 je Kanal). Reihenfolge: Vorlage (mit Stärke),
 * dann Helligkeit, Kontrast, Sättigung, Wärme, Farbton – so lässt sich z. B.
 * ein Schwarzweißbild noch warm tönen.
 */
export function adjustColor(rgb: Rgb, a: ImageAdjust, hue: number[] | null = null): Rgb {
  let c: Rgb = rgb
  if (a.filter !== 'none' && a.filterAmount > 0) {
    const p = presetRgb(a.filter, c)
    const k = a.filterAmount
    c = [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k, c[2] + (p[2] - c[2]) * k]
  }
  if (a.brightness !== 0) {
    const f = 1 + a.brightness
    c = [c[0] * f, c[1] * f, c[2] * f]
  }
  if (a.contrast !== 0) c = contrastRgb(c, a.contrast > 0 ? 1 + a.contrast * 2 : 1 + a.contrast)
  if (a.saturation !== 0) c = saturate(c, 1 + a.saturation)
  if (a.warmth !== 0) {
    const w = a.warmth * 32
    c = [c[0] + w, c[1] + w * 0.15, c[2] - w]
  }
  if (a.hue !== 0) {
    const m = hue ?? hueMatrix(a.hue)
    c = [
      m[0] * c[0] + m[1] * c[1] + m[2] * c[2],
      m[3] * c[0] + m[4] * c[1] + m[5] * c[2],
      m[6] * c[0] + m[7] * c[1] + m[8] * c[2],
    ]
  }
  return c
}

/** Farben aller Pixel umrechnen (Alpha bleibt). */
export function applyColors(data: Uint8ClampedArray, a: ImageAdjust): void {
  if (!hasColorChange(a)) return
  const hue = a.hue !== 0 ? hueMatrix(a.hue) : null
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    const c = adjustColor([data[i], data[i + 1], data[i + 2]], a, hue)
    data[i] = c[0]
    data[i + 1] = c[1]
    data[i + 2] = c[2]
  }
}

// --- Weichzeichnen, Schärfen, Vignette ------------------------------------------

/**
 * Ein Durchgang Kastenunschärfe in einer Richtung, Ränder werden
 * fortgesetzt (der Bildrand bleibt so scharf begrenzt).
 */
function boxPass(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  r: number,
  horizontal: boolean,
): void {
  const len = horizontal ? w : h
  const lines = horizontal ? h : w
  const step = horizontal ? 4 : 4 * w
  const span = 2 * r + 1
  for (let line = 0; line < lines; line++) {
    const base = horizontal ? line * w * 4 : line * 4
    for (let ch = 0; ch < 4; ch++) {
      const at = (i: number) => src[base + Math.min(len - 1, Math.max(0, i)) * step + ch]
      let sum = 0
      for (let i = -r; i <= r; i++) sum += at(i)
      for (let i = 0; i < len; i++) {
        dst[base + i * step + ch] = sum / span
        sum += at(i + r + 1) - at(i - r)
      }
    }
  }
}

/** Gaußähnliche Unschärfe (3 × Kasten) auf vormultiplizierten Werten. */
function blurred(data: Uint8ClampedArray, w: number, h: number, radius: number): Float32Array {
  const a = new Float32Array(data.length)
  for (let i = 0; i < data.length; i += 4) {
    const al = data[i + 3] / 255
    a[i] = data[i] * al
    a[i + 1] = data[i + 1] * al
    a[i + 2] = data[i + 2] * al
    a[i + 3] = data[i + 3]
  }
  const b = new Float32Array(data.length)
  // Drei Kästen mit Radius r ≈ Gauß mit sigma ≈ radius.
  const r = Math.max(1, Math.round(radius / Math.sqrt(3)))
  for (let k = 0; k < 3; k++) {
    boxPass(a, b, w, h, r, true)
    boxPass(b, a, w, h, r, false)
  }
  return a
}

/** Ergebnis von `blurred` zurück in nicht vormultiplizierte Pixel. */
function writeUnpremultiplied(src: Float32Array, data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const al = src[i + 3]
    const f = al > 0 ? 255 / al : 0
    data[i] = src[i] * f
    data[i + 1] = src[i + 1] * f
    data[i + 2] = src[i + 2] * f
    data[i + 3] = al
  }
}

/** Weichzeichnen mit Radius in Pixeln. */
export function applyBlur(data: Uint8ClampedArray, w: number, h: number, radius: number): void {
  if (!(radius >= 0.5) || w < 1 || h < 1) return
  writeUnpremultiplied(blurred(data, w, h, radius), data)
}

/** Schärfen (Unschärfemaske): Stärke 0 … 1, Radius in Pixeln. */
export function applySharpen(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  amount: number,
  radius: number,
): void {
  if (!(amount > 0) || w < 1 || h < 1) return
  const soft = blurred(data, w, h, Math.max(1, radius))
  const k = amount * 1.6
  for (let i = 0; i < data.length; i += 4) {
    const al = data[i + 3]
    if (al === 0) continue
    const f = 255 / Math.max(1, soft[i + 3])
    for (let ch = 0; ch < 3; ch++) {
      const v = data[i + ch]
      data[i + ch] = v + (v - soft[i + ch] * f) * k
    }
  }
}

/** Ränder abdunkeln (elliptisch, zur Mitte weich auslaufend). */
export function applyVignette(data: Uint8ClampedArray, w: number, h: number, amount: number): void {
  if (!(amount > 0) || w < 1 || h < 1) return
  const cx = w / 2
  const cy = h / 2
  const inner = 0.45
  const outer = 1.25
  for (let y = 0; y < h; y++) {
    const dy = (y + 0.5 - cy) / cy
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / cx
      const d = Math.sqrt(dx * dx + dy * dy)
      if (d <= inner) continue
      const u = Math.min(1, (d - inner) / (outer - inner))
      const f = 1 - amount * 0.85 * u * u * (3 - 2 * u)
      const i = (y * w + x) * 4
      data[i] *= f
      data[i + 1] *= f
      data[i + 2] *= f
    }
  }
}

/**
 * Alles auf ein Bild anwenden. `H` = Videohöhe in Pixeln, für die gezeichnet
 * wird (Radien sind Anteile davon, damit Vorschau und Export gleich wirken).
 */
export function applyAdjust(
  img: { data: Uint8ClampedArray; width: number; height: number },
  a: ImageAdjust,
  H: number,
): void {
  const { data, width: w, height: h } = img
  applyColors(data, a)
  if (a.blur > 0) applyBlur(data, w, h, a.blur * BLUR_MAX * H)
  if (a.sharpen > 0) applySharpen(data, w, h, a.sharpen, Math.max(1, SHARPEN_RADIUS * H))
  if (a.vignette > 0) applyVignette(data, w, h, a.vignette)
}
