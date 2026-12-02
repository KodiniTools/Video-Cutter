import type { CropRect } from '@/stores/videoEditor'

/**
 * Seitenverhältnis-Vorgaben für den Bildausschnitt (alter Editor).
 * `free` = freies Rechteck (bisheriges Verhalten).
 */
export type CropAspectId = 'free' | '16:9' | '9:16' | '1:1' | '4:5' | '2:3' | '4:3' | '3:4' | '21:9'

export interface CropAspectPreset {
  id: CropAspectId
  /** Breite:Höhe in Pixeln; `0` bei „Frei“. */
  w: number
  h: number
}

export const CROP_ASPECT_PRESETS: readonly CropAspectPreset[] = [
  { id: 'free', w: 0, h: 0 },
  { id: '16:9', w: 16, h: 9 },
  { id: '9:16', w: 9, h: 16 },
  { id: '1:1', w: 1, h: 1 },
  { id: '4:5', w: 4, h: 5 },
  { id: '2:3', w: 2, h: 3 },
  { id: '4:3', w: 4, h: 3 },
  { id: '3:4', w: 3, h: 4 },
  { id: '21:9', w: 21, h: 9 },
]

export function isCropAspectId(v: unknown): v is CropAspectId {
  return CROP_ASPECT_PRESETS.some((p) => p.id === v)
}

/**
 * Rechnet ein Pixel-Seitenverhältnis in das Verhältnis der Crop-ANTEILE um.
 * Der Crop speichert Breite/Höhe als Anteil der Videobreite bzw. -höhe; ein
 * 16:9-Ausschnitt eines 9:16-Videos hat also ganz andere Anteile als 16/9.
 *
 * @returns `widthFraction / heightFraction` oder `null` (frei bzw. Auflösung unbekannt).
 */
export function cropFractionRatio(
  id: CropAspectId,
  videoWidth: number,
  videoHeight: number,
): number | null {
  const preset = CROP_ASPECT_PRESETS.find((p) => p.id === id)
  if (!preset || preset.w <= 0 || preset.h <= 0) return null
  if (!(videoWidth > 0 && videoHeight > 0)) return null
  return (preset.w / preset.h) * (videoHeight / videoWidth)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

/** Kleinste Breite (Anteil), bei der Breite UND Höhe die Mindestgröße einhalten. */
function minWidth(ratio: number, min: number): number {
  return Math.max(min, min * ratio)
}

/**
 * Größtmöglicher Ausschnitt mit dem Verhältnis `ratio` (Anteile), zentriert
 * auf die Mitte des bisherigen Ausschnitts (oder des Bildes), vollständig im Bild.
 */
export function fitCropToRatio(current: CropRect | null, ratio: number): CropRect {
  const width = Math.min(1, ratio)
  const height = Math.min(1, 1 / ratio)
  const cx = current ? current.x + current.width / 2 : 0.5
  const cy = current ? current.y + current.height / 2 : 0.5
  return {
    x: clamp(cx - width / 2, 0, 1 - width),
    y: clamp(cy - height / 2, 0, 1 - height),
    width,
    height,
  }
}

export type CropHandle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

/**
 * Größenänderung mit gesperrtem Seitenverhältnis.
 *
 * - Ecken: die gegenüberliegende Ecke bleibt fest; die Achse mit der
 *   stärkeren relativen Bewegung bestimmt die Größe.
 * - Kanten: die gegenüberliegende Kante bleibt fest, die andere Achse wächst
 *   symmetrisch um die Mitte.
 *
 * Das Ergebnis bleibt immer im Bild [0,1] und hält die Mindestgröße ein.
 *
 * @param s     Rechteck beim Start des Ziehens (Anteile).
 * @param dx/dy Zeigerbewegung seit Start in Anteilen der Bildbreite/-höhe.
 * @param ratio Verhältnis widthFraction/heightFraction (> 0).
 * @param min   Mindestanteil je Kante.
 */
export function resizeCropLocked(
  s: CropRect,
  handle: CropHandle,
  dx: number,
  dy: number,
  ratio: number,
  min: number,
): CropRect {
  const hasE = handle.includes('e')
  const hasW = handle.includes('w')
  const hasN = handle.includes('n')
  const hasS = handle.includes('s')
  const horizontal = hasE || hasW
  const vertical = hasN || hasS

  const sx = hasE ? 1 : -1
  const sy = hasS ? 1 : -1
  const cx = s.x + s.width / 2
  const cy = s.y + s.height / 2

  // Gewünschte Breite aus der Zeigerbewegung.
  const wCand = s.width + sx * dx
  const hCand = s.height + sy * dy
  let w: number
  if (horizontal && vertical) {
    const relW = Math.abs(wCand - s.width) / (s.width || 1)
    const relH = Math.abs(hCand - s.height) / (s.height || 1)
    w = relW >= relH ? wCand : hCand * ratio
  } else if (horizontal) {
    w = wCand
  } else {
    w = hCand * ratio
  }

  // Verfügbarer Platz ab dem festen Anker (bzw. symmetrisch um die Mitte).
  const anchorX = hasE ? s.x : s.x + s.width
  const anchorY = hasS ? s.y : s.y + s.height
  const availW = horizontal ? (hasE ? 1 - anchorX : anchorX) : 2 * Math.min(cx, 1 - cx)
  const availH = vertical ? (hasS ? 1 - anchorY : anchorY) : 2 * Math.min(cy, 1 - cy)
  const wMax = Math.min(availW, availH * ratio)
  const wMin = Math.min(minWidth(ratio, min), wMax)
  w = clamp(w, wMin, wMax)
  const h = w / ratio

  const x = horizontal ? (hasE ? anchorX : anchorX - w) : cx - w / 2
  const y = vertical ? (hasS ? anchorY : anchorY - h) : cy - h / 2
  return {
    x: clamp(x, 0, 1 - w),
    y: clamp(y, 0, 1 - h),
    width: w,
    height: h,
  }
}
