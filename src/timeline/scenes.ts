/**
 * Szenenwechsel: Kandidaten des Servers (`GET /api/media/:id/scenes`) nach
 * Empfindlichkeit auswählen, auf die Timeline umrechnen und als Marker setzen
 * bzw. dort teilen. Reines TypeScript ohne Vue.
 *
 * Die Zeit eines Kandidaten ist der Anfang des ersten Bildes der neuen Szene
 * in der Quelle. Über Beginn, Quell-Anfang und Tempo des Clips wird sie auf die
 * Timeline umgerechnet und aufs Bildraster des Projekts gelegt. Stimmen
 * Bildrate des Videos und des Projekts überein (Tempo 1×), liegt der Schnitt
 * genau zwischen zwei Bildern.
 */
import type { SceneAnalysis } from '@/lib/scenesApi'
import {
  addMarker,
  clipEnd,
  findClip,
  isTime,
  MAX_MARKERS,
  removeMarker,
  snapToFrame,
  type Clip,
  type Time,
  type TimelineDoc,
} from './model'
import type { BeatResult } from './beats'

/** Empfindlichkeit in Prozent (1–100); höher = mehr Wechsel. */
export const MIN_SCENE_SENSITIVITY = 1
export const MAX_SCENE_SENSITIVITY = 100
export const DEFAULT_SCENE_SENSITIVITY = 70

/**
 * Kleinster Abstand zweier Wechsel in der Quelle (µs). Ein einzelnes
 * Blitzbild ergäbe sonst zwei Wechsel direkt hintereinander; es bleibt der
 * stärkere.
 */
export const MIN_SCENE_GAP: Time = 200_000

/** Schwelle (0,05–0,95) zur Empfindlichkeit: 100 % = 0,05, 1 % = knapp 0,95. */
export function sceneThreshold(sensitivity: number): number {
  const s = Math.max(MIN_SCENE_SENSITIVITY, Math.min(MAX_SCENE_SENSITIVITY, sensitivity))
  return Math.round((0.05 + ((100 - s) / 100) * 0.9) * 1000) / 1000
}

/** Der Teil eines Clips, der für die Umrechnung zählt. */
export type SceneSourceClip = Pick<Clip, 'start' | 'duration'> & { sourceIn: Time; speed: number }

/**
 * Szenenwechsel als Zeiten auf der Timeline: innerhalb des Clips (nicht auf
 * seinem Anfang), aufsteigend, aufs Bildraster gelegt (`fps`), ohne doppelte.
 */
export function sceneTimes(
  analysis: SceneAnalysis,
  clip: SceneSourceClip,
  sensitivity: number,
  fps = 0,
  includeStart = false,
): Time[] {
  if (!(clip.speed > 0)) return []
  const threshold = sceneThreshold(sensitivity)
  const picked: { at: Time; score: number }[] = []
  for (const c of analysis.cuts) {
    if (c.score < threshold) continue
    const at = Math.round(c.t * 1_000_000)
    const last = picked[picked.length - 1]
    if (last && at - last.at < MIN_SCENE_GAP) {
      if (c.score > last.score) picked[picked.length - 1] = { at, score: c.score }
      continue
    }
    picked.push({ at, score: c.score })
  }
  const end = clipEnd(clip)
  const out: Time[] = []
  for (const { at } of picked) {
    let t = clip.start + Math.round((at - clip.sourceIn) / clip.speed)
    if (fps > 0) t = snapToFrame(t, fps)
    if (t < clip.start || (t === clip.start && !includeStart) || t >= end || !isTime(t)) continue
    if (out.length === 0 || t > out[out.length - 1]) out.push(t)
  }
  return out
}

/** Video-Clip, dessen Bild sich untersuchen lässt, sonst `null`. */
export function sceneSourceClip(doc: TimelineDoc, clipId: string | null): Clip | null {
  if (!clipId) return null
  const loc = findClip(doc, clipId)
  if (!loc || loc.clip.kind !== 'video') return null
  return doc.assets[loc.clip.asset]?.kind === 'video' ? loc.clip : null
}

/**
 * Szenen-Marker setzen (ohne Namen, zählen nicht als Kapitel). Wo schon ein
 * Marker liegt, kommt keiner dazu; was über `MAX_MARKERS` hinausginge, zählt
 * `dropped`.
 */
export function addSceneMarkers(
  doc: TimelineDoc,
  times: readonly Time[],
  opts: { ids?: () => string } = {},
): BeatResult<{ added: number; dropped: number }> {
  let next = doc
  let added = 0
  let dropped = 0
  for (const at of times) {
    if (next.markers.some((m) => m.at === at)) continue
    if (next.markers.length >= MAX_MARKERS) {
      dropped++
      continue
    }
    const r = addMarker(next, { at, scene: true, id: opts.ids?.() })
    if (!r.ok) return r
    next = r.doc
    added++
  }
  return { ok: true, doc: next, info: { added, dropped } }
}

/** Anzahl der Szenen-Marker. */
export function sceneMarkerCount(doc: TimelineDoc): number {
  return doc.markers.filter((m) => m.scene).length
}

/** Alle Szenen-Marker entfernen (gebundene Clips bleiben liegen). */
export function removeSceneMarkers(doc: TimelineDoc): BeatResult<{ removed: number }> {
  let next = doc
  let removed = 0
  for (const m of doc.markers) {
    if (!m.scene) continue
    const r = removeMarker(next, m.id)
    if (!r.ok) return r
    next = r.doc
    removed++
  }
  return { ok: true, doc: next, info: { removed } }
}

/**
 * Weicht die Bildrate des Videos von der des Projekts ab, können Szenen-
 * Marker um bis zu ein Bild neben dem Wechsel liegen.
 */
export function sceneFpsMismatch(doc: TimelineDoc, clip: Clip | null): number | null {
  if (!clip || clip.kind !== 'video') return null
  const fps = doc.assets[clip.asset]?.fps
  if (!fps || !(fps > 0)) return null
  return Math.abs(fps - doc.settings.fps) > 0.01 ? fps : null
}
