/**
 * Rechnen für den Positionsrahmen über der Vorschau: Wo liegt das Bild im
 * Rahmen des Players, und wohin führt eine Bewegung mit Maus oder Tastatur?
 * Positionen sind Anteile der Bildbreite/-höhe (0–1, Mittelpunkt des Elements).
 */

import { LAYOUT_POS_MAX, LAYOUT_POS_MIN, type TimelineDoc, type VideoClip } from './model'

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** Bild mit dem Seitenverhältnis `w:h`, eingepasst und zentriert in einen Kasten. */
export function containRect(boxW: number, boxH: number, w: number, h: number): Rect {
  if (!(boxW > 0 && boxH > 0 && w > 0 && h > 0)) return { left: 0, top: 0, width: 0, height: 0 }
  const scale = Math.min(boxW / w, boxH / h)
  const width = w * scale
  const height = h * scale
  return { left: (boxW - width) / 2, top: (boxH - height) / 2, width, height }
}

/** Grenzen einer Position: `[min, max]`, sonst 0–1 (das Element bleibt im Bild). */
export type Range = readonly [number, number]
const UNIT: Range = [0, 1]
/** Grenzen der Mitte eines Video-Clips (frei, bis ganz aus dem Bild). */
export const FREE_RANGE: Range = [LAYOUT_POS_MIN, LAYOUT_POS_MAX]

const within = (v: number, [min, max]: Range) => Math.min(max, Math.max(min, v))
/** Auf Zehntelprozent runden: ruhige Werte im Dokument und in den Reglern. */
const tidy = (v: number, range: Range = UNIT) => Math.round(within(v, range) * 1000) / 1000

/** Faktor der Mausbewegung mit gedrückter Umschalttaste (fein). */
export const FINE_DRAG = 0.2

/**
 * Neue Position nach einer Mausbewegung um `dx`/`dy` Pixel im Bild `rect`.
 * Ungerundet, damit sich viele kleine Schritte genau aufsummieren; gerundet
 * wird erst beim Übernehmen (`tidyPoint`).
 */
export function dragPosition(
  from: Point,
  dx: number,
  dy: number,
  rect: Rect,
  fine = false,
  range: Range = UNIT,
): Point {
  if (!(rect.width > 0 && rect.height > 0)) return from
  const f = fine ? FINE_DRAG : 1
  return {
    x: within(from.x + (dx * f) / rect.width, range),
    y: within(from.y + (dy * f) / rect.height, range),
  }
}

/** Position fürs Dokument: in den Grenzen und auf Zehntelprozent gerundet. */
export function tidyPoint(p: Point, range: Range = UNIT): Point {
  return { x: tidy(p.x, range), y: tidy(p.y, range) }
}

/** Schritt der Pfeiltasten: 0,5 %, mit Umschalttaste 5 %. */
export const NUDGE_STEP = 0.005
export const NUDGE_STEP_BIG = 0.05

/** Neue Position nach einer Pfeiltaste; `null` bei jeder anderen Taste. */
export function nudgePoint(
  from: Point,
  key: string,
  big = false,
  range: Range = UNIT,
): Point | null {
  const step = big ? NUDGE_STEP_BIG : NUDGE_STEP
  const t = (v: number) => tidy(v, range)
  switch (key) {
    case 'ArrowLeft':
      return { x: t(from.x - step), y: t(from.y) }
    case 'ArrowRight':
      return { x: t(from.x + step), y: t(from.y) }
    case 'ArrowUp':
      return { x: t(from.x), y: t(from.y - step) }
    case 'ArrowDown':
      return { x: t(from.x), y: t(from.y + step) }
    default:
      return null
  }
}

/** Lage eines Video-Clips im Bild (Bild-in-Bild), wie im Dokument. */
export interface LayoutLike {
  x: number
  y: number
  scale: number
  /** Frei: Die Mitte gilt, wie sie ist (das Bild darf über den Rand ragen). */
  free?: boolean
}

/** Mitte und Größe eines Kastens als Anteile des Projektformats. */
export interface FrameBox extends Point {
  width: number
  height: number
}

/**
 * Wo das Bild eines verkleinerten Clips wirklich liegt (wie der Server es
 * rendert): Die Quelle `srcW:srcH` wird in den Rahmen `scale` × Projektformat
 * eingepasst und um die Mitte gelegt. Ohne `free` bleibt es dabei ganz im Bild.
 */
export function layoutBox(
  layout: LayoutLike,
  srcW: number,
  srcH: number,
  projW: number,
  projH: number,
): FrameBox {
  const ok = srcW > 0 && srcH > 0 && projW > 0 && projH > 0
  const k = ok ? Math.min((projW * layout.scale) / srcW, (projH * layout.scale) / srcH) : 0
  const width = ok ? Math.min(1, (srcW * k) / projW) : layout.scale
  const height = ok ? Math.min(1, (srcH * k) / projH) : layout.scale
  if (layout.free) return { x: layout.x, y: layout.y, width, height }
  return {
    x: Math.min(1 - width / 2, Math.max(width / 2, layout.x)),
    y: Math.min(1 - height / 2, Math.max(height / 2, layout.y)),
    width,
    height,
  }
}

/** Mitte einer freien Lage in ihre Grenzen holen (auf vier Stellen gerundet). */
export function freePoint(p: Point): Point {
  const clamp = (v: number) => Math.round(within(v, FREE_RANGE) * 10000) / 10000
  return { x: clamp(p.x), y: clamp(p.y) }
}

/** Was {@link withFreeLayout} vom Clip braucht. */
type FramedClip = Pick<VideoClip, 'asset' | 'crop' | 'layout'>

/** Größe der (zugeschnittenen) Quelle eines Clips; 0, wenn unbekannt. */
export function clipSourceSize(clip: FramedClip, doc: Pick<TimelineDoc, 'assets'>) {
  const asset = doc.assets[clip.asset]
  return {
    width: (asset?.width ?? 0) * (clip.crop?.width ?? 1),
    height: (asset?.height ?? 0) * (clip.crop?.height ?? 1),
  }
}

/**
 * Clip mit freier Lage: Eine Lage von früher (ganz im Bild gehalten) wird in
 * die Mitte umgerechnet, an der das Bild wirklich liegt, je Keyframe mit
 * dessen Größe. Das Bild bleibt dabei, wo es ist; Änderungen daran gelten
 * dann frei. Ohne Lage oder schon frei kommt der Clip unverändert zurück.
 */
export function withFreeLayout<T extends FramedClip>(
  clip: T,
  doc: Pick<TimelineDoc, 'assets' | 'settings'>,
): T {
  const layout = clip.layout
  if (!layout || layout.free) return clip
  const { width, height } = doc.settings
  const src = clipSourceSize(clip, doc)
  const center = (l: LayoutLike): Point => {
    const b = layoutBox(
      { x: l.x, y: l.y, scale: l.scale },
      src.width || width,
      src.height || height,
      width,
      height,
    )
    return freePoint({ x: b.x, y: b.y })
  }
  const keys = layout.keys?.map((k) => ({ ...k, ...center(k) }))
  return {
    ...clip,
    layout: { ...layout, ...center(layout), ...(keys ? { keys } : {}), free: true },
  }
}

/**
 * Neue Größe beim Ziehen am Griff: Sie wächst im Verhältnis des Abstands des
 * Zeigers von der Mitte (`from` → `to`, in Pixeln), in den Grenzen `min`–1 und
 * auf ganze Prozent gerundet.
 */
export function resizeScale(scale: number, from: number, to: number, min: number): number {
  if (!(from > 0) || !Number.isFinite(to)) return scale
  const next = Math.min(1, Math.max(min, (scale * to) / from))
  return Math.round(next * 100) / 100
}
