import type { FaceTrack } from '@/lib/facesApi'
import {
  MAX_CROP_KEYS,
  MICROS_PER_SECOND,
  MIN_CROP_SIZE,
  normalizeCrop,
  type ClipCrop,
  type CropKey,
  type Time,
} from './model'

/**
 * „Gesicht mitführen“: Aus den erkannten Gesichtern eines Videos entsteht ein
 * Bildausschnitt im Seitenverhältnis des Projekts, der dem Gesicht folgt wie
 * eine ruhige Kamera. Der Ausschnitt bleibt stehen, solange das Gesicht in
 * seiner Mitte bleibt, und fährt erst nach, wenn es sich deutlich entfernt.
 * Das Ergebnis sind Punkte am Zuschnitt des Clips (`crop.keys`); Länge und
 * Schnitt des Videos ändern sich nicht.
 */

/** Seitenverhältnisse, die sich um weniger unterscheiden, gelten als gleich. */
const SAME_ASPECT = 0.01
/** Ruhezone: So weit (Anteil des Ausschnitts) darf das Gesicht aus der Mitte wandern. */
export const REFRAME_DEAD_ZONE = 0.12
/** So weit (Anteil des Ausschnitts) darf die gespeicherte Fahrt von der berechneten abweichen. */
const REFRAME_TOLERANCE = 0.005
/** Das Gesicht liegt im Ausschnitt etwas über der Mitte (Anteil von oben). */
const FACE_FROM_TOP = 0.4
/** Springt das Ziel weiter als diesen Anteil des Ausschnitts, wird geschnitten statt gefahren. */
const JUMP = 0.6
/** Dauer eines harten Wechsels (s), etwa ein Bild. */
const CUT_SEC = 0.04

export type ReframeResult =
  | {
      kind: 'ok'
      crop: ClipCrop
      /** Untersuchte Bilder im Clip und wie viele davon ein Gesicht zeigen. */
      total: number
      seen: number
    }
  /** Das Video hat schon das Format des Projekts. */
  | { kind: 'fits' }
  | { kind: 'no-faces' }
  /** Größe von Video oder Projekt unbekannt. */
  | { kind: 'no-size' }

interface Size {
  width: number
  height: number
}

/** Größe des Ausschnitts (Anteile der Quelle), der das Projektformat füllt; `null` = passt schon. */
export function reframeWindow(
  source: Size,
  project: Size,
): { width: number; height: number } | null {
  const a = project.width / project.height
  const s = source.width / source.height
  if (!(a > 0 && s > 0) || !Number.isFinite(a) || !Number.isFinite(s)) return null
  if (Math.abs(a / s - 1) < SAME_ASPECT) return null
  const round = (v: number) => Math.round(Math.max(MIN_CROP_SIZE, Math.min(1, v)) * 10000) / 10000
  return a < s ? { width: round(a / s), height: 1 } : { width: 1, height: round(s / a) }
}

interface Point {
  x: number
  y: number
}

const median3 = (a: number, b: number, c: number) =>
  Math.max(Math.min(a, b), Math.min(Math.max(a, b), c))

/**
 * Kamerafahrt als Punkte in Quellzeit. `targets` sind die gewünschten Ecken
 * des Ausschnitts im festen Zeitraster (`step` Sekunden ab `t0`), Lücken
 * (kein Gesicht) schon gefüllt. `eps` = erlaubte Abweichung beim Ausdünnen.
 */
function cameraKeys(
  targets: readonly Point[],
  t0: number,
  step: number,
  win: Size,
  dead: number,
  eps: number,
): CropKey[] {
  // 1. Ruhezone: Die Kamera bleibt, bis das Ziel sie deutlich verlässt.
  const held: Point[] = []
  let pos = targets[0]
  for (const tg of targets) {
    if (Math.abs(tg.x - pos.x) > dead * win.width || Math.abs(tg.y - pos.y) > dead * win.height)
      pos = tg
    held.push(pos)
  }
  // 2. Harte Wechsel (Schnitt, andere Person) trennen die Fahrt in Stücke.
  const cut = (i: number) =>
    i > 0 &&
    (Math.abs(held[i].x - held[i - 1].x) > JUMP * win.width ||
      Math.abs(held[i].y - held[i - 1].y) > JUMP * win.height)
  // 3. Zweimal über drei Rasterpunkte glätten (sanft anfahren und abbremsen),
  //    nicht über einen harten Wechsel hinweg.
  const smooth = (pts: readonly Point[]) =>
    pts.map((p, i) => {
      const prev = cut(i) || i === 0 ? p : pts[i - 1]
      const next = i + 1 >= pts.length || cut(i + 1) ? p : pts[i + 1]
      return { x: (prev.x + p.x + next.x) / 3, y: (prev.y + p.y + next.y) / 3 }
    })
  const path = smooth(smooth(held))
  // 4. Punkte setzen; was auf der Geraden zwischen den Nachbarn liegt, entfällt.
  const at = (sec: number): Time => Math.max(0, Math.round(sec * MICROS_PER_SECOND))
  const keys: CropKey[] = []
  const push = (time: Time, p: Point) => {
    if (keys.length > 0 && time <= keys[keys.length - 1].at) return
    keys.push({ at: time, x: p.x, y: p.y })
  }
  path.forEach((p, i) => {
    const time = t0 + i * step
    if (cut(i)) push(at(time - CUT_SEC), path[i - 1])
    push(at(time), p)
  })
  // Ein Punkt entfällt nur, wenn alle seit dem letzten behaltenen Punkt
  // ausgelassenen nah genug an der Geraden zum nächsten liegen.
  const out: CropKey[] = []
  let kept = 0
  for (let i = 0; i < keys.length; i++) {
    const a = keys[kept]
    const c = keys[i + 1]
    if (i > 0 && c) {
      let onLine = true
      for (let j = kept + 1; j <= i && onLine; j++) {
        const b = keys[j]
        const f = (b.at - a.at) / (c.at - a.at)
        onLine =
          Math.abs(a.x + (c.x - a.x) * f - b.x) <= eps * win.width &&
          Math.abs(a.y + (c.y - a.y) * f - b.y) <= eps * win.height
      }
      if (onLine) continue
    }
    out.push(keys[i])
    kept = i
  }
  // Außerhalb der Punkte wird die Lage gehalten: gleiche Punkte am Rand entfallen.
  const same = (a: CropKey, b: CropKey) => a.x === b.x && a.y === b.y
  while (out.length > 2 && same(out[out.length - 1], out[out.length - 2])) out.pop()
  while (out.length > 2 && same(out[0], out[1])) out.shift()
  return out
}

/**
 * Zuschnitt, der dem Gesicht folgt, für den Teil der Quelle, den der Clip
 * zeigt. Ohne nötige Bewegung entsteht ein fester Ausschnitt.
 */
export function reframeCrop(
  track: FaceTrack,
  clip: { sourceIn: Time; duration: Time; speed: number },
  source: Size,
  project: Size,
): ReframeResult {
  if (!(source.width > 0 && source.height > 0 && project.width > 0 && project.height > 0))
    return { kind: 'no-size' }
  const win = reframeWindow(source, project)
  if (!win) return { kind: 'fits' }
  const step = track.step > 0 ? track.step : 0.5
  const from = clip.sourceIn / MICROS_PER_SECOND
  const to = from + (clip.duration * clip.speed) / MICROS_PER_SECOND
  // Raster mit je einem Punkt Rand, damit die Fahrt am Clip-Rand stimmt.
  const first = Math.max(0, Math.floor(from / step) - 1)
  const last = Math.max(first, Math.ceil(to / step) + 1)
  const slots: (Point | null)[] = Array.from({ length: last - first + 1 }, () => null)
  let seen = 0
  let total = 0
  for (const f of track.faces) {
    const i = Math.round(f.t / step) - first
    if (i < 0 || i >= slots.length) continue
    slots[i] = { x: f.x, y: f.y }
  }
  for (let i = 0; i < slots.length; i++) {
    const time = (first + i) * step
    if (time < from - 1e-6 || time > to + 1e-6) continue
    total++
    if (slots[i]) seen++
  }
  if (slots.every((p) => p === null) || seen === 0) return { kind: 'no-faces' }
  // Einzelne Ausreißer der Erkennung glätten (Median aus drei Nachbarn).
  const faces = slots.map((p, i) => {
    const a = slots[i - 1]
    const c = slots[i + 1]
    return p && a && c ? { x: median3(a.x, p.x, c.x), y: median3(a.y, p.y, c.y) } : p
  })
  // Lücken: letzte bekannte Lage halten; vor dem ersten Gesicht gilt dessen Lage.
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))
  const target = (p: Point): Point => ({
    x: clamp(p.x - win.width / 2, 1 - win.width),
    y: clamp(p.y - win.height * FACE_FROM_TOP, 1 - win.height),
  })
  let lastKnown = target(faces.find((p) => p !== null) as Point)
  const targets = faces.map((p) => (p ? (lastKnown = target(p)) : lastKnown))

  // Zu viele Punkte (lange, unruhige Aufnahme): erst die Fahrten gröber
  // nachzeichnen, dann die Ruhezone weiten, bis die Zahl reicht.
  let keys: CropKey[] = []
  let dead = REFRAME_DEAD_ZONE
  let eps = REFRAME_TOLERANCE
  for (let tries = 0; tries < 24; tries++) {
    keys = cameraKeys(targets, first * step, step, win, dead, eps)
    if (keys.length <= MAX_CROP_KEYS) break
    if (eps < 0.08) eps *= 1.6
    else dead *= 1.25
  }
  const crop = normalizeCrop({ ...keys[0], ...win, keys: keys.slice(0, MAX_CROP_KEYS) })
  if (!crop) return { kind: 'fits' }
  return { kind: 'ok', crop, total, seen }
}
