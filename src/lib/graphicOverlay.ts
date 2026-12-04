/**
 * Grafik-Einblendungen (Formen, Linien/Pfeile, Symbole, Emojis).
 *
 * Jede Grafik wird hier im Browser per Canvas als Bild gezeichnet. Dasselbe
 * Bild dient als Vorschau und wird beim Einbrennen als PNG an den Server
 * geschickt (POST /api/text, Feld `graphics`), der es per FFmpeg-`overlay`
 * an dieselbe Stelle legt – Vorschau und Ergebnis sind daher identisch.
 * Maße sind Anteile der Bildhöhe (ein Kreis bleibt rund), die Position ist
 * der Mittelpunkt als Anteil von Breite/Höhe. Animations-Zeiten wie bei Texten.
 */

import {
  animSpeedOf,
  fadeMs,
  moveMs,
  SLIDE_OFFSET,
  slideVector,
  ZOOM_FROM,
  type OutAnimation,
} from './textOverlay'
import { getImageAsset, hasImageAsset } from './imageAssets'
import {
  applyAdjust,
  clampAdjust,
  hasAdjust,
  NEUTRAL_ADJUST,
  type ImageAdjust,
} from './imageFilters'

export const GRAPHIC_KINDS = [
  'rect',
  'ellipse',
  'bubble',
  'line',
  'arrow',
  'symbol',
  'emoji',
  'image',
] as const
export type GraphicKind = (typeof GRAPHIC_KINDS)[number]

export const GRAPHIC_ANIMATIONS = [
  'none',
  'fade',
  'fadeIn',
  'fadeOut',
  'slide',
  'slideTop',
  'slideLeft',
  'slideRight',
  'zoom',
  'pop',
] as const
export type GraphicAnimation = (typeof GRAPHIC_ANIMATIONS)[number]

/**
 * Dauer-Animationen, solange die Grafik sichtbar ist (Zeit ab ihrem Start).
 * Konstanten identisch mit dem Server (server/src/lib/graphicOverlay.ts).
 */
export const GRAPHIC_LOOPS = ['none', 'pulse', 'wobble', 'spin', 'float', 'blink'] as const
export type GraphicLoop = (typeof GRAPHIC_LOOPS)[number]
/** Pulsieren: Größe 1 … 1+Amplitude, Periode in s. */
export const PULSE_PERIOD = 1
export const PULSE_AMOUNT = 0.12
/** Wackeln: ±Grad, Periode in s. */
export const WOBBLE_PERIOD = 0.8
export const WOBBLE_DEG = 10
/** Drehen: eine Umdrehung (im Uhrzeigersinn) je Periode in s. */
export const SPIN_PERIOD = 3
/** Schweben: Auf und Ab um ±Anteil der Bildhöhe, Periode in s. */
export const FLOAT_PERIOD = 2
export const FLOAT_AMOUNT = 0.015
/** Blinken: sichtbar im ersten Anteil jeder Periode. */
export const BLINK_PERIOD = 1
export const BLINK_ON = 0.6
/** Aufploppen: Größe 0,4 -> 1,12 -> 1 (wie bei Texten). */
export const POP_FROM = 0.4
export const POP_PEAK = 1.12

/**
 * Vektor-Symbole im 24er-Raster. `stroke` = als dicke Linie gezeichnet
 * (Häkchen, Kreuz, Plus), sonst gefüllt.
 */
export const GRAPHIC_SYMBOLS = {
  check: { path: 'M4.5 12.5l5 5L19.5 7', stroke: true },
  cross: { path: 'M6 6l12 12M18 6L6 18', stroke: true },
  plus: { path: 'M12 4.5v15M4.5 12h15', stroke: true },
  star: {
    path: 'M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z',
    stroke: false,
  },
  heart: {
    path: 'M12 21s-9-6.3-9-12.2C3 5.6 5.4 3.5 8.2 3.5c1.8 0 3.1 1 3.8 2.3.7-1.3 2-2.3 3.8-2.3 2.8 0 5.2 2.1 5.2 5.3C21 14.7 12 21 12 21z',
    stroke: false,
  },
  cursor: { path: 'M5 2.5v17l4.3-4.1 2.9 6.3 2.9-1.3-2.9-6.2H18z', stroke: false },
  exclamation: {
    path: 'M9.8 2.5h4.4l-.8 12.5h-2.8zM12 16.8a2.3 2.3 0 110 4.6 2.3 2.3 0 010-4.6z',
    stroke: false,
  },
  bigArrow: { path: 'M2.5 9h10.5V4l8.5 8-8.5 8v-5H2.5z', stroke: false },
} as const
export type GraphicSymbol = keyof typeof GRAPHIC_SYMBOLS
export const SYMBOL_NAMES = Object.keys(GRAPHIC_SYMBOLS) as GraphicSymbol[]

/** Strichstärke der Linien-Symbole im 24er-Raster. */
const SYMBOL_LINE = 3.2

/** Schnellauswahl für Tutorials; beliebige weitere per Eingabefeld. */
export const EMOJI_PRESETS = [
  '👉',
  '👈',
  '👆',
  '👇',
  '✅',
  '❌',
  '⚠️',
  '💡',
  '⭐',
  '🔥',
  '🎉',
  '👍',
  '👎',
  '❤️',
  '😀',
  '😂',
  '😮',
  '🤔',
  '🚀',
  '📌',
  '🔔',
  '⏱️',
  '🖱️',
  '💬',
] as const

/** Systemschriften für farbige Emojis (Vorschau und PNG nutzen dieselbe). */
export const EMOJI_FONT_STACK =
  '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif'

/** Datenmodell einer Grafik (ohne lokale ID). Die Bildbearbeitung (`ImageAdjust`) gilt nur für Bilder. */
export interface GraphicData extends ImageAdjust {
  kind: GraphicKind
  symbol: GraphicSymbol
  emoji: string
  start: number
  end: number
  /** Mittelpunkt, Anteil der Bildbreite/-höhe [0,1]. */
  x: number
  y: number
  /** Breite (bzw. Länge/Größe) als Anteil der Bildhöhe. */
  w: number
  /** Höhe als Anteil der Bildhöhe (nur Rechteck, Kreis/Ellipse, Sprechblase). */
  h: number
  /** Drehung im Uhrzeigersinn in Grad. */
  rotation: number
  /** Kontur-/Linienfarbe `#rrggbb`. */
  stroke: string
  /** Kontur-/Linienstärke als Anteil der Bildhöhe (0 = keine Kontur). */
  strokeWidth: number
  /** Füllfarbe `#rrggbb` (bei Symbolen die Symbolfarbe). */
  fill: string
  /** Deckkraft der Füllung 0..1 (0 = keine Füllung). */
  fillOpacity: number
  /** Eckenrundung des Rechtecks, Anteil der kürzeren Seite [0, 0.5]. */
  radius: number
  animation: GraphicAnimation
  /** Dauer-Animation, solange die Grafik sichtbar ist. */
  loop: GraphicLoop
  /** Tempo von Ein-/Ausblenden und Dauer-Animation (Faktor, fehlt = 1). */
  animSpeed?: number
  /** Eigene Animation zum Ausblenden (Timeline-Editor); fehlt = wie bisher über `animation`. */
  animOut?: OutAnimation
  /** Tempo des Ausblendens (nur mit `animOut`). */
  animOutSpeed?: number
  /** Nur Bilder: ID des hochgeladenen Bildes (siehe imageAssets). */
  image: string
  /** Nur Bilder: Deckkraft des ganzen Bildes 0..1. */
  opacity: number
  /** Nur Bilder: Zuschnitt je Seite als Anteil des Originals [0, MAX_CROP]. */
  cropL: number
  cropT: number
  cropR: number
  cropB: number
  /** Nur Bilder: waagerecht spiegeln. */
  flipX: boolean
  /** Nur Bilder: senkrecht spiegeln. */
  flipY: boolean
  /** Nur Bilder: weicher Schatten. */
  shadow: boolean
  /** Nur Bilder: Schattenfarbe `#rrggbb` (Leuchten = helle Farbe ohne Versatz). */
  shadowColor: string
  /** Nur Bilder: Deckkraft des Schattens 0..1. */
  shadowOpacity: number
  /** Nur Bilder: Weichheit des Schattens, Anteil der Bildhöhe [0, MAX_SHADOW_BLUR]. */
  shadowBlur: number
  /** Nur Bilder: Versatz des Schattens, Anteil der Bildhöhe (+ = rechts/unten). */
  shadowX: number
  shadowY: number
  /** Nur Bilder: Umriss entlang der Form (auch freigestellter Logos), Anteil der Bildhöhe. */
  outlineWidth: number
  /** Nur Bilder: Farbe des Umrisses `#rrggbb`. */
  outlineColor: string
  /**
   * Nur Bilder: Seitenverhältnis frei (gestreckt). Dann gilt `h` als Höhe,
   * sonst folgt die Höhe aus dem Seitenverhältnis des Bildes.
   */
  stretch: boolean
}

/** Zusätzliche Startwerte beim Hinzufügen. */
export type GraphicAddExtra = Partial<
  Pick<GraphicData, 'symbol' | 'emoji' | 'image' | 'w' | 'cropL' | 'cropT' | 'cropR' | 'cropB'>
>

export interface GraphicOverlay extends GraphicData {
  id: number
}

export const MAX_GRAPHICS = 50
export const MIN_GRAPHIC_SIZE = 0.02
export const MAX_GRAPHIC_W = 2
export const MAX_GRAPHIC_H = 1
export const MAX_STROKE = 0.05
/** Linien brauchen eine sichtbare Stärke. */
export const MIN_LINE_STROKE = 0.002
export const MIN_GRAPHIC_DURATION = 0.2
export const MAX_EMOJI_LENGTH = 16
/** Höchstens so viel darf je Seite abgeschnitten werden (Rest >= 10 %). */
export const MAX_CROP = 0.45
export const MIN_IMAGE_OPACITY = 0.05
/** Schatten der Bilder: Weichheit und Versatz nach unten (Anteil der Bildhöhe). */
export const IMAGE_SHADOW_BLUR = 0.025
export const IMAGE_SHADOW_OFFSET = 0.008
export const IMAGE_SHADOW_OPACITY = 0.55
export const MAX_SHADOW_BLUR = 0.1
export const MAX_SHADOW_OFFSET = 0.05
export const MAX_OUTLINE = 0.03

/** Hat diese Art eine eigene Höhe (sonst quadratisch bzw. Linie)? */
export function hasHeight(kind: GraphicKind): boolean {
  // Bilder: Höhe folgt aus dem Seitenverhältnis (nach Zuschnitt).
  return kind === 'rect' || kind === 'ellipse' || kind === 'bubble'
}
/** Kann diese Art gefüllt werden? */
export function hasFill(kind: GraphicKind): boolean {
  return hasHeight(kind) || kind === 'symbol'
}
/** Hat diese Art einstellbare Farben/Kontur? */
export function hasColors(kind: GraphicKind): boolean {
  return kind !== 'emoji'
}

/** Standardwerte je Art (Position/Zeit setzt der Store). */
export function defaultGraphic(kind: GraphicKind): Omit<GraphicData, 'start' | 'end' | 'x' | 'y'> {
  const base = {
    kind,
    symbol: 'check' as GraphicSymbol,
    emoji: '👉',
    w: 0.3,
    h: 0.3,
    rotation: 0,
    stroke: '#ff3b30',
    strokeWidth: 0.008,
    fill: '#ffcc00',
    fillOpacity: 0,
    radius: 0.12,
    animation: 'fade' as GraphicAnimation,
    loop: 'none' as GraphicLoop,
    image: '',
    opacity: 1,
    cropL: 0,
    cropT: 0,
    cropR: 0,
    cropB: 0,
    flipX: false,
    flipY: false,
    shadow: false,
    shadowColor: '#000000',
    shadowOpacity: IMAGE_SHADOW_OPACITY,
    shadowBlur: IMAGE_SHADOW_BLUR,
    shadowX: 0,
    shadowY: IMAGE_SHADOW_OFFSET,
    outlineWidth: 0,
    outlineColor: '#ffffff',
    stretch: false,
    ...NEUTRAL_ADJUST,
  }
  switch (kind) {
    case 'rect':
      return { ...base, w: 0.45, h: 0.25 }
    case 'ellipse':
      return base
    case 'bubble':
      return {
        ...base,
        w: 0.5,
        h: 0.24,
        stroke: '#1f2937',
        strokeWidth: 0.005,
        fill: '#ffffff',
        fillOpacity: 1,
      }
    case 'line':
    case 'arrow':
      return { ...base, w: 0.35, strokeWidth: 0.012 }
    case 'symbol':
      return {
        ...base,
        w: 0.16,
        fill: '#34c759',
        fillOpacity: 1,
        stroke: '#ffffff',
        strokeWidth: 0.006,
      }
    case 'emoji':
      return { ...base, w: 0.16 }
    case 'image':
      return { ...base, w: 0.5, stroke: '#ffffff', strokeWidth: 0, radius: 0 }
    default: {
      const never: never = kind
      throw new Error(`Unbekannte Grafik: ${String(never)}`)
    }
  }
}

/** Werte in gültige Bereiche bringen (Store + vor dem Senden). */
export function clampGraphic<T extends GraphicData>(g: T): T {
  const c = (v: number, lo: number, hi: number) =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo
  const isLine = g.kind === 'line' || g.kind === 'arrow'
  let rot = Number.isFinite(g.rotation) ? g.rotation % 360 : 0
  if (rot > 180) rot -= 360
  if (rot <= -180) rot += 360
  return {
    ...g,
    x: c(g.x, 0, 1),
    y: c(g.y, 0, 1),
    w: c(g.w, MIN_GRAPHIC_SIZE, MAX_GRAPHIC_W),
    h: c(g.h, MIN_GRAPHIC_SIZE, MAX_GRAPHIC_H),
    rotation: rot,
    strokeWidth: c(g.strokeWidth, isLine ? MIN_LINE_STROKE : 0, MAX_STROKE),
    fillOpacity: c(g.fillOpacity, 0, 1),
    radius: c(g.radius, 0, 0.5),
    // Unbekannte Werte (z. B. aus gespeicherten Projekten) -> Standard.
    animation: (GRAPHIC_ANIMATIONS as readonly string[]).includes(g.animation)
      ? g.animation
      : 'fade',
    loop: (GRAPHIC_LOOPS as readonly string[]).includes(g.loop) ? g.loop : 'none',
    animSpeed: animSpeedOf(g),
    start: Math.max(0, Number.isFinite(g.start) ? g.start : 0),
    emoji: Array.from(g.emoji).slice(0, MAX_EMOJI_LENGTH).join(''),
    image: typeof g.image === 'string' ? g.image : '',
    opacity: Number.isFinite(g.opacity) ? c(g.opacity, MIN_IMAGE_OPACITY, 1) : 1,
    cropL: Number.isFinite(g.cropL) ? c(g.cropL, 0, MAX_CROP) : 0,
    cropT: Number.isFinite(g.cropT) ? c(g.cropT, 0, MAX_CROP) : 0,
    cropR: Number.isFinite(g.cropR) ? c(g.cropR, 0, MAX_CROP) : 0,
    cropB: Number.isFinite(g.cropB) ? c(g.cropB, 0, MAX_CROP) : 0,
    flipX: g.flipX === true,
    flipY: g.flipY === true,
    shadow: g.shadow === true,
    shadowColor: isHexColor(g.shadowColor) ? g.shadowColor : '#000000',
    shadowOpacity: Number.isFinite(g.shadowOpacity)
      ? c(g.shadowOpacity, 0, 1)
      : IMAGE_SHADOW_OPACITY,
    shadowBlur: Number.isFinite(g.shadowBlur)
      ? c(g.shadowBlur, 0, MAX_SHADOW_BLUR)
      : IMAGE_SHADOW_BLUR,
    shadowX: Number.isFinite(g.shadowX) ? c(g.shadowX, -MAX_SHADOW_OFFSET, MAX_SHADOW_OFFSET) : 0,
    shadowY: Number.isFinite(g.shadowY)
      ? c(g.shadowY, -MAX_SHADOW_OFFSET, MAX_SHADOW_OFFSET)
      : IMAGE_SHADOW_OFFSET,
    outlineWidth: Number.isFinite(g.outlineWidth) ? c(g.outlineWidth, 0, MAX_OUTLINE) : 0,
    outlineColor: isHexColor(g.outlineColor) ? g.outlineColor : '#ffffff',
    stretch: g.kind === 'image' && g.stretch === true,
    ...clampAdjust(g),
  }
}

const isHexColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)

/** Einstellungen der Bildbearbeitung einer Grafik (bei Nicht-Bildern immer neutral). */
export function imageAdjustOf(g: GraphicData): ImageAdjust {
  return g.kind === 'image' ? clampAdjust(g) : { ...NEUTRAL_ADJUST }
}

/** Umriss in px (nur Bilder). */
export function outlinePx(g: GraphicData, H: number): number {
  return g.kind === 'image' && g.outlineWidth > 0 ? g.outlineWidth * H : 0
}

/** Ist die Grafik gültig (Zeitbereich im Video, Emoji vorhanden)? */
export function isValidGraphic(g: GraphicData, duration: number): boolean {
  const end = duration > 0 ? Math.min(g.end, duration) : g.end
  if (g.kind === 'emoji' && !g.emoji.trim()) return false
  if (g.kind === 'image' && !hasImageAsset(g.image)) return false
  return end - Math.max(0, g.start) >= MIN_GRAPHIC_DURATION
}

// --- Geometrie ----------------------------------------------------------------

/** Lokale Ausdehnung um den Mittelpunkt (px, vor der Drehung). */
export interface Extent {
  left: number
  right: number
  top: number
  bottom: number
}

/** Pfeilspitze: Länge/halbe Breite relativ zur Linienstärke. */
export function arrowHead(sw: number): { len: number; half: number } {
  return { len: sw * 3.2, half: sw * 2.2 }
}

/**
 * Bild nach Zuschnitt: Ausschnitt im Original (px) und Zielgröße (px) für
 * Bildhöhe `H`. Ohne geladenes Bild: quadratischer Platzhalter.
 */
export function imageGeometry(
  g: GraphicData,
  H: number,
): { sx: number; sy: number; sw: number; sh: number; dw: number; dh: number } {
  const a = getImageAsset(g.image)
  const iw = a?.width ?? 1
  const ih = a?.height ?? 1
  const sx = g.cropL * iw
  const sy = g.cropT * ih
  const sw = Math.max(1e-6, iw * (1 - g.cropL - g.cropR))
  const sh = Math.max(1e-6, ih * (1 - g.cropT - g.cropB))
  const dw = g.w * H
  return { sx, sy, sw, sh, dw, dh: g.stretch ? g.h * H : (dw * sh) / sw }
}

/** Höhe des (zugeschnittenen) Bildes als Anteil der Bildhöhe – zur Anzeige. */
export function imageHeight(g: GraphicData): number {
  const { dw, dh } = imageGeometry(g, 1)
  return dw > 0 ? dh : 0
}

/** Sprechblasen-Zipfel relativ zur Körperhöhe. */
export const BUBBLE_TAIL = 0.35

/**
 * Ausdehnung einer Grafik (ohne Emoji – dessen Maße kommen aus der Schrift).
 * `H` = Bildhöhe in px.
 */
export function shapeExtent(g: GraphicData, H: number): Extent {
  const sw = g.strokeWidth * H
  const w = g.w * H
  const h = g.h * H
  const box = (hx: number, hy: number): Extent => ({ left: -hx, right: hx, top: -hy, bottom: hy })
  switch (g.kind) {
    case 'rect':
    case 'ellipse':
      return box(w / 2 + sw / 2, h / 2 + sw / 2)
    case 'bubble':
      return { ...box(w / 2 + sw, h / 2 + sw), bottom: h / 2 + h * BUBBLE_TAIL + sw * 2 }
    case 'line':
      return box(w / 2 + sw / 2, sw / 2)
    case 'arrow':
      return box(w / 2 + sw / 2, Math.max(sw / 2, arrowHead(sw).half))
    case 'symbol':
      // Kontur ragt bis zu `sw` über das 24er-Raster hinaus (+ Linien-Symbole).
      return box(w / 2 + sw + (SYMBOL_LINE / 48) * w, w / 2 + sw + (SYMBOL_LINE / 48) * w)
    case 'emoji':
      return box(w / 2, w / 2)
    case 'image': {
      // Rahmen liegt außen um das Bild (verdeckt nichts davon), der Umriss
      // außen um Bild und Rahmen.
      const { dw, dh } = imageGeometry(g, H)
      const o = Math.ceil(outlinePx(g, H))
      return box(dw / 2 + sw + o, dh / 2 + sw + o)
    }
    default: {
      const never: never = g.kind
      throw new Error(`Unbekannte Grafik: ${String(never)}`)
    }
  }
}

/** Zusätzlicher Rand (px) je Seite für den Bild-Schatten. */
export function shadowPad(g: GraphicData, H: number): number {
  if (g.kind !== 'image' || !g.shadow) return 0
  const blur = Number.isFinite(g.shadowBlur) ? g.shadowBlur : IMAGE_SHADOW_BLUR
  const dx = Number.isFinite(g.shadowX) ? Math.abs(g.shadowX) : 0
  const dy = Number.isFinite(g.shadowY) ? Math.abs(g.shadowY) : IMAGE_SHADOW_OFFSET
  return Math.ceil((blur * 1.5 + Math.max(dx, dy)) * H)
}

/**
 * Bildgröße (px) für eine um `deg` gedrehte Ausdehnung, symmetrisch um den
 * Mittelpunkt (damit der Bildmittelpunkt = Position bleibt). +2 px Rand für
 * Kantenglättung.
 */
export function canvasSize(e: Extent, deg: number): { width: number; height: number } {
  const hx = Math.max(-e.left, e.right)
  const hy = Math.max(-e.top, e.bottom)
  const r = (deg * Math.PI) / 180
  const c = Math.abs(Math.cos(r))
  const s = Math.abs(Math.sin(r))
  const rx = c * hx + s * hy
  const ry = s * hx + c * hy
  // -1e-6: Rundungsrest von cos(90°) soll kein Extra-Pixel ergeben.
  return { width: 2 * Math.ceil(rx - 1e-6) + 4, height: 2 * Math.ceil(ry - 1e-6) + 4 }
}

// --- Zeichnen (Canvas) --------------------------------------------------------

function roundedRectPath(
  ctx: CanvasRenderingContext2D | Path2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/** Sprechblase: abgerundeter Körper mit Zipfel unten links, ein Umriss. */
function bubblePath(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const x = -w / 2
  const y = -h / 2
  const r = Math.min(w, h) * 0.3
  const tailX1 = x + w * 0.22
  const tailX2 = x + w * 0.4
  const tipX = x + w * 0.16
  const tipY = h / 2 + h * BUBBLE_TAIL
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.lineTo(tailX2, y + h)
  ctx.lineTo(tipX, tipY)
  ctx.lineTo(tailX1, y + h)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function fillAndStroke(ctx: CanvasRenderingContext2D, g: GraphicData, sw: number): void {
  if (g.fillOpacity > 0) {
    ctx.globalAlpha = g.fillOpacity
    ctx.fillStyle = g.fill
    ctx.fill()
    ctx.globalAlpha = 1
  }
  if (sw > 0) {
    ctx.lineWidth = sw
    ctx.strokeStyle = g.stroke
    ctx.lineJoin = 'round'
    ctx.stroke()
  }
}

function drawSymbol(ctx: CanvasRenderingContext2D, g: GraphicData, H: number): void {
  const def = GRAPHIC_SYMBOLS[g.symbol] ?? GRAPHIC_SYMBOLS.check
  const size = g.w * H
  const k = size / 24
  const outline = (g.strokeWidth * H) / k // in Raster-Einheiten
  const path = new Path2D(def.path)
  ctx.save()
  ctx.scale(k, k)
  ctx.translate(-12, -12)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  if (def.stroke) {
    if (outline > 0) {
      ctx.strokeStyle = g.stroke
      ctx.lineWidth = SYMBOL_LINE + outline * 2
      ctx.stroke(path)
    }
    ctx.globalAlpha = Math.max(g.fillOpacity, 0)
    ctx.strokeStyle = g.fill
    ctx.lineWidth = SYMBOL_LINE
    ctx.stroke(path)
  } else {
    if (outline > 0) {
      ctx.strokeStyle = g.stroke
      ctx.lineWidth = outline * 2
      ctx.stroke(path)
    }
    ctx.globalAlpha = Math.max(g.fillOpacity, 0)
    ctx.fillStyle = g.fill
    ctx.fill(path)
  }
  ctx.restore()
}

function drawLine(ctx: CanvasRenderingContext2D, g: GraphicData, H: number): void {
  const sw = g.strokeWidth * H
  const half = (g.w * H) / 2
  ctx.strokeStyle = g.stroke
  ctx.fillStyle = g.stroke
  ctx.lineWidth = sw
  ctx.lineCap = 'round'
  ctx.beginPath()
  if (g.kind === 'arrow') {
    const head = arrowHead(sw)
    const len = Math.min(head.len, half * 2 * 0.6)
    const hw = (head.half * len) / head.len
    ctx.moveTo(-half + sw / 2, 0)
    ctx.lineTo(half - len * 0.8, 0)
    ctx.stroke()
    ctx.beginPath()
    ctx.lineJoin = 'round'
    ctx.moveTo(half, 0)
    ctx.lineTo(half - len, -hw)
    ctx.lineTo(half - len, hw)
    ctx.closePath()
    ctx.fill()
  } else {
    ctx.moveTo(-half + sw / 2, 0)
    ctx.lineTo(half - sw / 2, 0)
    ctx.stroke()
  }
}

/**
 * Zugeschnittenes Bild in Zielgröße mit Bildbearbeitung (Farben, Filter,
 * Weichzeichnen, Schärfen, Vignette). Gerechnet in der Zielgröße, damit
 * Radien in Vorschau und Export gleich wirken.
 */
function adjustedImage(
  source: CanvasImageSource,
  geo: { sx: number; sy: number; sw: number; sh: number; dw: number; dh: number },
  adjust: ImageAdjust,
  H: number,
): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(geo.dw))
  c.height = Math.max(1, Math.round(geo.dh))
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas nicht verfügbar.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, geo.sx, geo.sy, geo.sw, geo.sh, 0, 0, c.width, c.height)
  const img = ctx.getImageData(0, 0, c.width, c.height)
  applyAdjust(img, adjust, H)
  ctx.putImageData(img, 0, 0)
  return c
}

/**
 * Umriss entlang der Form (Alphakanal): Das Bild wird ringsum versetzt als
 * Silhouette in der Umrissfarbe gezeichnet, darüber das Bild selbst.
 */
function withOutline(img: HTMLCanvasElement, width: number, color: string): HTMLCanvasElement {
  const o = Math.ceil(width)
  const c = document.createElement('canvas')
  c.width = img.width + 2 * o
  c.height = img.height + 2 * o
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas nicht verfügbar.')
  // Ringe bei voller und halber Breite, Schritte höchstens ~1,5 px am Rand.
  const rings = width > 3 ? [width, width / 2] : [width]
  for (const r of rings) {
    const n = Math.min(72, Math.max(12, Math.ceil((2 * Math.PI * r) / 1.5)))
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2
      ctx.drawImage(img, o + Math.cos(a) * r, o + Math.sin(a) * r)
    }
  }
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.globalCompositeOperation = 'source-over'
  ctx.drawImage(img, o, o)
  return c
}

/** `#rrggbb` + Deckkraft als `rgba(…)`. */
function rgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}

/**
 * Bild ungedreht auf ein eigenes Canvas: Rahmen (außen, abgerundet) + Bild
 * mit Zuschnitt, Eckenrundung und Spiegelung. Transparenz bleibt erhalten.
 */
function composeImage(g: GraphicData, H: number): HTMLCanvasElement {
  const { sx, sy, sw, sh, dw, dh } = imageGeometry(g, H)
  const bw = g.strokeWidth * H
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(dw + 2 * bw))
  c.height = Math.max(1, Math.ceil(dh + 2 * bw))
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas nicht verfügbar.')
  ctx.translate(c.width / 2, c.height / 2)
  const r = g.radius * Math.min(dw, dh)
  if (bw > 0) {
    // Ring zwischen äußerem und innerem Rechteck (bei transparenten PNGs
    // scheint so keine Rahmenfarbe durch das Bild).
    ctx.beginPath()
    roundedRectPath(ctx, -dw / 2 - bw, -dh / 2 - bw, dw + 2 * bw, dh + 2 * bw, r > 0 ? r + bw : 0)
    roundedRectPath(ctx, -dw / 2, -dh / 2, dw, dh, r)
    ctx.fillStyle = g.stroke
    ctx.fill('evenodd')
  }
  ctx.save()
  if (r > 0) {
    ctx.beginPath()
    roundedRectPath(ctx, -dw / 2, -dh / 2, dw, dh, r)
    ctx.clip()
  }
  if (g.flipX || g.flipY) ctx.scale(g.flipX ? -1 : 1, g.flipY ? -1 : 1)
  const asset = getImageAsset(g.image)
  const adjust = imageAdjustOf(g)
  if (asset && hasAdjust(adjust)) {
    ctx.drawImage(
      adjustedImage(asset.source, { sx, sy, sw, sh, dw, dh }, adjust, H),
      -dw / 2,
      -dh / 2,
      dw,
      dh,
    )
  } else if (asset) {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(asset.source, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh)
  } else {
    ctx.fillStyle = 'rgba(128,128,128,0.6)'
    ctx.fillRect(-dw / 2, -dh / 2, dw, dh)
  }
  ctx.restore()
  return c
}

/** Emoji-Maße aus der Schrift: Ausdehnung um die optische Mitte. */
function emojiMetrics(
  ctx: CanvasRenderingContext2D,
  g: GraphicData,
  H: number,
): { extent: Extent; dx: number; dy: number; font: string } {
  const px = g.w * H
  const font = `${px}px ${EMOJI_FONT_STACK}`
  ctx.font = font
  const m = ctx.measureText(g.emoji)
  const l = m.actualBoundingBoxLeft || 0
  const r = m.actualBoundingBoxRight || px
  const a = m.actualBoundingBoxAscent || px * 0.8
  const d = m.actualBoundingBoxDescent || px * 0.2
  const hx = (l + r) / 2
  const hy = (a + d) / 2
  // Zeichenstartpunkt so, dass die Glyphen-Mitte im Ursprung liegt.
  return {
    extent: { left: -hx, right: hx, top: -hy, bottom: hy },
    dx: -(r - l) / 2,
    dy: (a - d) / 2,
    font,
  }
}

/**
 * Zeichnet eine Grafik für eine Bildhöhe `H` (px) auf ein neues Canvas.
 * Das Canvas ist um die Position zentriert: linke obere Ecke im Video =
 * (x·W − width/2, y·H − height/2), genau wie auf dem Server.
 */
export function renderGraphic(g: GraphicData, H: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const ctx0 = canvas.getContext('2d')
  if (!ctx0) throw new Error('Canvas nicht verfügbar.')
  const emoji = g.kind === 'emoji' ? emojiMetrics(ctx0, g, H) : null
  const extent = emoji ? emoji.extent : shapeExtent(g, H)
  const size = canvasSize(extent, g.rotation)
  // Schatten wird nicht mitgedreht -> gleicher Rand ringsum (bleibt zentriert).
  const pad = shadowPad(g, H)
  size.width += 2 * pad
  size.height += 2 * pad
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')!
  ctx.translate(size.width / 2, size.height / 2)
  ctx.rotate((g.rotation * Math.PI) / 180)
  const sw = g.strokeWidth * H
  switch (g.kind) {
    case 'rect': {
      const w = g.w * H
      const h = g.h * H
      ctx.beginPath()
      roundedRectPath(ctx, -w / 2, -h / 2, w, h, g.radius * Math.min(w, h))
      fillAndStroke(ctx, g, sw)
      break
    }
    case 'ellipse':
      ctx.beginPath()
      ctx.ellipse(0, 0, (g.w * H) / 2, (g.h * H) / 2, 0, 0, Math.PI * 2)
      fillAndStroke(ctx, g, sw)
      break
    case 'bubble':
      bubblePath(ctx, g.w * H, g.h * H)
      fillAndStroke(ctx, g, sw)
      break
    case 'line':
    case 'arrow':
      drawLine(ctx, g, H)
      break
    case 'symbol':
      drawSymbol(ctx, g, H)
      break
    case 'emoji':
      ctx.font = emoji!.font
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.fillText(g.emoji, emoji!.dx, emoji!.dy)
      break
    case 'image': {
      const outline = outlinePx(g, H)
      const plain = composeImage(g, H)
      const img = outline > 0 ? withOutline(plain, outline, g.outlineColor) : plain
      ctx.globalAlpha = g.opacity
      if (g.shadow) {
        // Schatten folgt dem Alphakanal (auch bei freigestellten Logos). Er
        // wird nicht mitgedreht: Licht von oben bleibt oben.
        ctx.shadowColor = rgba(g.shadowColor, g.shadowOpacity)
        ctx.shadowBlur = g.shadowBlur * H
        ctx.shadowOffsetX = g.shadowX * H
        ctx.shadowOffsetY = g.shadowY * H
      }
      ctx.drawImage(img, -img.width / 2, -img.height / 2)
      break
    }
    default: {
      const never: never = g.kind
      throw new Error(`Unbekannte Grafik: ${String(never)}`)
    }
  }
  return canvas
}

/** Alles, was das Aussehen (das Bild) bestimmt – Schlüssel für den Bild-Cache. */
export function lookKey(g: GraphicData, H: number): string {
  return [
    H,
    g.kind,
    g.symbol,
    g.emoji,
    g.w,
    g.h,
    g.rotation,
    g.stroke,
    g.strokeWidth,
    g.fill,
    g.fillOpacity,
    g.radius,
    g.image,
    g.opacity,
    g.cropL,
    g.cropT,
    g.cropR,
    g.cropB,
    g.flipX,
    g.shadow,
    g.stretch,
    // Neuere Bildwerte nur, wenn nicht neutral: ältere Schlüssel bleiben gleich.
    ...(g.kind === 'image' && imageLookKey(g) !== '' ? [imageLookKey(g)] : []),
  ].join('|')
}

/**
 * Ebenenreihenfolge: Bilder ganz unten (Formen/Pfeile markieren darauf),
 * sonst Reihenfolge der Liste. Texte liegen auf dem Server immer obenauf.
 * Vorschau und Einbrennen nutzen dieselbe Reihenfolge.
 */
export function stackOrder<T extends Pick<GraphicData, 'kind'>>(list: readonly T[]): T[] {
  return [...list.filter((g) => g.kind === 'image'), ...list.filter((g) => g.kind !== 'image')]
}

// --- Animation (Vorschau, identisch mit den FFmpeg-Filtern des Servers) ------

export interface GraphicFrame {
  visible: boolean
  opacity: number
  /** Waagerechter Versatz als Anteil der Bild**höhe** (gleicher Weg wie `dy`). */
  dx: number
  /** Vertikaler Versatz als Anteil der Bildhöhe (in px gerundet wie der Server). */
  dy: number
  /** Größenfaktor um den Mittelpunkt (Aufploppen/Pulsieren), 1 = unverändert. */
  scale: number
  /** Zusätzliche Drehung im Uhrzeigersinn in Grad (Wackeln/Drehen). */
  angle: number
}

/** Ruhende Ansicht (angehalten): keine Animation. */
export const STILL_FRAME: Readonly<Omit<GraphicFrame, 'visible'>> = {
  opacity: 1,
  dx: 0,
  dy: 0,
  scale: 1,
  angle: 0,
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * clamp01(t)

/** Hat die Grafik eine Dauer-Animation oder Aufploppen (braucht neues Backend)? */
export function hasMotion(g: Pick<GraphicData, 'animation' | 'loop'>): boolean {
  return g.animation === 'pop' || (g.loop ?? 'none') !== 'none'
}

/**
 * Darstellung zur Zeit `t` – dieselben Formeln wie die FFmpeg-Filter des
 * Servers (fade/overlay-y/scale/rotate/enable).
 */
export function graphicFrame(g: GraphicData, t: number): GraphicFrame {
  if (!(t >= g.start && t < g.end)) {
    return { visible: false, opacity: 0, dx: 0, dy: 0, scale: 1, angle: 0 }
  }
  const dur = g.end - g.start
  const u = t - g.start
  const ms = u * 1000
  const left = (g.end - t) * 1000
  const sp = animSpeedOf(g)
  const f = fadeMs(dur, sp)
  const m = moveMs(dur, sp)
  const fadeOut = f > 0 ? clamp01(left / f) : 1
  const frame: GraphicFrame = { visible: true, opacity: 1, dx: 0, dy: 0, scale: 1, angle: 0 }
  switch (g.animation) {
    case 'none':
      break
    case 'fade':
      frame.opacity = Math.min(f > 0 ? clamp01(ms / f) : 1, fadeOut)
      break
    case 'fadeIn':
      frame.opacity = f > 0 ? clamp01(ms / f) : 1
      break
    case 'fadeOut':
      frame.opacity = fadeOut
      break
    case 'slide':
    case 'slideTop':
    case 'slideLeft':
    case 'slideRight': {
      const [vx, vy] = slideVector(g.animation)
      const rest = SLIDE_OFFSET * (m > 0 ? Math.max(0, 1 - ms / m) : 0)
      frame.opacity = Math.min(m > 0 ? clamp01(ms / m) : 1, fadeOut)
      frame.dx = vx * rest
      frame.dy = vy * rest
      break
    }
    case 'zoom': {
      const inMs = Math.round(m / 2)
      frame.opacity = Math.min(inMs > 0 ? clamp01(ms / inMs) : 1, fadeOut)
      if (m > 0) frame.scale = lerp(ZOOM_FROM, 1, ms / m)
      break
    }
    case 'pop': {
      const inMs = Math.round(m / 2)
      frame.opacity = Math.min(inMs > 0 ? clamp01(ms / inMs) : 1, fadeOut)
      if (m > 0) {
        const a = Math.round(m * 0.6)
        frame.scale =
          ms < a
            ? lerp(POP_FROM, POP_PEAK, a > 0 ? ms / a : 1)
            : lerp(POP_PEAK, 1, m > a ? (ms - a) / (m - a) : 1)
      }
      break
    }
    default: {
      const never: never = g.animation
      throw new Error(`Unbekannte Animation: ${String(never)}`)
    }
  }
  const loop: GraphicLoop = g.loop ?? 'none'
  switch (loop) {
    case 'none':
      break
    case 'pulse':
      frame.scale *=
        1 + (PULSE_AMOUNT / 2) * (1 - Math.cos((2 * Math.PI * u) / (PULSE_PERIOD / sp)))
      break
    case 'wobble':
      frame.angle = WOBBLE_DEG * Math.sin((2 * Math.PI * u) / (WOBBLE_PERIOD / sp))
      break
    case 'spin':
      frame.angle = ((360 * u) / (SPIN_PERIOD / sp)) % 360
      break
    case 'float':
      frame.dy -= FLOAT_AMOUNT * Math.sin((2 * Math.PI * u) / (FLOAT_PERIOD / sp))
      break
    case 'blink':
      if (u % (BLINK_PERIOD / sp) >= (BLINK_PERIOD * BLINK_ON) / sp) frame.opacity = 0
      break
    default: {
      const never: never = loop
      throw new Error(`Unbekannte Dauer-Animation: ${String(never)}`)
    }
  }
  return frame
}

// --- Server ---------------------------------------------------------------------

/** Datenformat für den Server (POST /api/text, Feld `graphics`). */
export interface ServerGraphic {
  png: string
  x: number
  y: number
  start: number
  end: number
  animation: GraphicAnimation
  loop: GraphicLoop
  /** Nur gesendet, wenn ≠ 1 (sonst Anfrage wie bisher). */
  animSpeed?: number
}

/** Größtes PNG, das der Server annimmt (Bytes, dekodiert; wie server MAX_GRAPHIC_BYTES). */
export const MAX_SERVER_GRAPHIC_BYTES = 16 * 1024 * 1024

/** Dekodierte PNG-Größe (Bytes) aus der Data-URL. */
export function serverGraphicBytes(g: Pick<ServerGraphic, 'png'>): number {
  const i = g.png.indexOf(',')
  const b64 = i >= 0 ? g.png.slice(i + 1) : g.png
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.floor((b64.length * 3) / 4) - pad
}

/** Zeichnet die Grafik für die Videohöhe `H` und verpackt sie für den Server. */
export function toServerGraphic(g: GraphicOverlay, H: number): ServerGraphic {
  const r = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d
  const c = clampGraphic(g)
  return {
    png: renderGraphic(c, H).toDataURL('image/png'),
    x: r(c.x),
    y: r(c.y),
    start: r(c.start, 3),
    end: r(c.end, 3),
    animation: c.animation,
    loop: c.loop,
    ...(animSpeedOf(c) !== 1 ? { animSpeed: animSpeedOf(c) } : {}),
  }
}

/** Schlüsselteil der neueren Bildwerte; leer, solange alles neutral ist. */
function imageLookKey(g: GraphicData): string {
  const a = imageAdjustOf(g)
  const parts: (string | number | boolean)[] = []
  if (hasAdjust(a)) {
    parts.push(a.brightness, a.contrast, a.saturation, a.warmth, a.hue, a.filter, a.filterAmount)
    parts.push(a.blur, a.sharpen, a.vignette)
  }
  if (g.flipY) parts.push('fy')
  if (g.shadow) parts.push(g.shadowColor, g.shadowOpacity, g.shadowBlur, g.shadowX, g.shadowY)
  if (g.outlineWidth > 0) parts.push(g.outlineWidth, g.outlineColor)
  return parts.join(',')
}
