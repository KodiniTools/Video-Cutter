/**
 * Marker: setzen, ändern, Effekte, Clips an Marker binden.
 */
import { isTime } from '../time'
import {
  type Clip,
  MARKER_EFFECTS,
  type Marker,
  type MarkerEffect,
  type MarkerEffectKind,
  type OpResult,
  type Time,
  type TimelineDoc,
} from '../types'
import {
  type ClipLocation,
  createId,
  fail,
  findClip,
  hasId,
  ok,
  shiftClips,
  withClips,
} from './core'

export const MAX_MARKERS = 2000
export const MAX_MARKER_LABEL = 60

const markerLabel = (label: string | undefined): string =>
  (label ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_MARKER_LABEL)

const sortMarkers = (markers: Marker[]): Marker[] =>
  markers.slice().sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))

/**
 * Marker setzen. Liegt an der Stelle schon einer, bleibt das Dokument, wie es
 * ist (kein zweiter Marker auf derselben Zeit).
 */
export function addMarker(
  doc: TimelineDoc,
  marker: { id?: string; at: Time; label?: string; beat?: boolean; scene?: boolean },
): OpResult {
  if (!isTime(marker.at)) return fail('invalid-time')
  if (doc.markers.some((m) => m.at === marker.at)) return ok(doc)
  if (doc.markers.length >= MAX_MARKERS) return fail('too-many')
  const id = marker.id ?? createId()
  if (hasId(doc, id)) return fail('duplicate-id')
  const added: Marker = { id, at: marker.at, label: markerLabel(marker.label) }
  if (marker.beat) added.beat = true
  if (marker.scene) added.scene = true
  const markers = sortMarkers([...doc.markers, added])
  return ok({ ...doc, markers })
}

/** Marker umbenennen oder verschieben; auf einen anderen Marker lässt er sich nicht legen. */
export function updateMarker(
  doc: TimelineDoc,
  markerId: string,
  patch: { at?: Time; label?: string },
): OpResult {
  const before = doc.markers.find((m) => m.id === markerId)
  if (!before) return fail('marker-not-found')
  const at = patch.at ?? before.at
  if (!isTime(at)) return fail('invalid-time')
  if (doc.markers.some((m) => m.id !== markerId && m.at === at)) return fail('overlap')
  const label = patch.label === undefined ? before.label : markerLabel(patch.label)
  if (at === before.at && label === before.label) return ok(doc)
  // Gebundene Clips (samt verknüpften) wandern um denselben Betrag mit.
  let next = doc
  if (at !== before.at) {
    const moved = shiftClips(doc, markerClipIds(doc, markerId), at - before.at)
    if (!moved.ok) return moved
    next = moved.doc
  }
  const markers = sortMarkers(
    next.markers.map((m) => (m.id === markerId ? { ...m, at, label } : m)),
  )
  return ok({ ...next, markers })
}

export const MIN_EFFECT_DURATION = 100_000
export const MAX_EFFECT_DURATION = 60_000_000
export const MIN_EFFECT_INTENSITY = 0.05
export const MIN_STROBE_RATE = 1
export const MAX_STROBE_RATE = 20

/** Vorgaben je Art, wenn ein Effekt neu gewählt wird. */
export const DEFAULT_MARKER_EFFECTS: Record<MarkerEffectKind, MarkerEffect> = {
  flash: { kind: 'flash', color: '#ffffff', intensity: 0.8, duration: 400_000, rate: 8 },
  burst: { kind: 'burst', color: '#ff4400', intensity: 0.6, duration: 600_000, rate: 8 },
  strobe: { kind: 'strobe', color: '#ffffff', intensity: 0.8, duration: 1_000_000, rate: 8 },
  vignette: { kind: 'vignette', color: '#ff0044', intensity: 0.7, duration: 800_000, rate: 8 },
  vintage: { kind: 'vintage', color: '#1a1208', intensity: 0.8, duration: 4_000_000, rate: 8 },
  sepia: { kind: 'sepia', color: '#704214', intensity: 0.85, duration: 4_000_000, rate: 8 },
  bw: { kind: 'bw', color: '#000000', intensity: 1, duration: 4_000_000, rate: 8 },
  grain: { kind: 'grain', color: '#000000', intensity: 0.5, duration: 4_000_000, rate: 8 },
  scratches: { kind: 'scratches', color: '#1a1208', intensity: 0.6, duration: 4_000_000, rate: 8 },
  dust: { kind: 'dust', color: '#1a1208', intensity: 0.6, duration: 4_000_000, rate: 8 },
  flicker: { kind: 'flicker', color: '#000000', intensity: 0.5, duration: 2_000_000, rate: 8 },
  glitch: { kind: 'glitch', color: '#000000', intensity: 0.6, duration: 1_000_000, rate: 8 },
}

/** Effekte, bei denen die Farbe etwas bewirkt (Film-Looks wie Sepia haben eine feste). */
export const EFFECTS_WITH_COLOR: readonly MarkerEffectKind[] = [
  'flash',
  'burst',
  'strobe',
  'vignette',
  'scratches',
  'dust',
]

/** Gültiger Effekt (Grenzen wie auf dem Server)? */
export function isMarkerEffect(e: unknown): e is MarkerEffect {
  if (typeof e !== 'object' || e === null) return false
  const v = e as Record<string, unknown>
  const inRange = (n: unknown, min: number, max: number) =>
    typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
  return (
    (MARKER_EFFECTS as readonly unknown[]).includes(v.kind) &&
    typeof v.color === 'string' &&
    /^#[0-9a-f]{6}$/.test(v.color) &&
    inRange(v.intensity, MIN_EFFECT_INTENSITY, 1) &&
    isTime(v.duration) &&
    inRange(v.duration, MIN_EFFECT_DURATION, MAX_EFFECT_DURATION) &&
    inRange(v.rate, MIN_STROBE_RATE, MAX_STROBE_RATE)
  )
}

/**
 * Drop-Effekt eines Markers setzen, ändern (`patch` mischt in den bisherigen
 * bzw. die Vorgabe der Art) oder entfernen (`null`).
 */
export function setMarkerEffect(
  doc: TimelineDoc,
  markerId: string,
  patch: Partial<MarkerEffect> | null,
): OpResult {
  const marker = doc.markers.find((m) => m.id === markerId)
  if (!marker) return fail('marker-not-found')
  let effect: MarkerEffect | undefined
  if (patch !== null) {
    const kind = patch.kind ?? marker.effect?.kind ?? 'flash'
    // Andere Art: deren Vorgaben, nur ausdrücklich Übergebenes bleibt.
    const base =
      marker.effect && marker.effect.kind === kind ? marker.effect : DEFAULT_MARKER_EFFECTS[kind]
    effect = { ...base, ...patch, kind }
    if (typeof effect.color === 'string') effect.color = effect.color.toLowerCase()
    if (!isMarkerEffect(effect)) return fail('invalid-time')
  }
  if (JSON.stringify(effect) === JSON.stringify(marker.effect)) return ok(doc)
  const markers = doc.markers.map((m) => {
    if (m.id !== markerId) return m
    const next: Marker = { id: m.id, at: m.at, label: m.label }
    if (effect) next.effect = effect
    if (m.beat) next.beat = true
    if (m.scene) next.scene = true
    return next
  })
  return ok({ ...doc, markers })
}

/**
 * Stärke der Effekte mehrerer Marker auf einmal setzen (z. B. aller
 * Takt-Marker). Marker ohne Effekt und solche, die `pick` nicht wählt,
 * bleiben, wie sie sind; die Stärke wird auf 0,05–1 begrenzt.
 */
export function setMarkerEffectsIntensity(
  doc: TimelineDoc,
  intensity: number,
  pick: (m: Marker) => boolean = () => true,
): OpResult {
  if (!Number.isFinite(intensity)) return fail('invalid-time')
  const level = Math.round(Math.min(1, Math.max(MIN_EFFECT_INTENSITY, intensity)) * 1000) / 1000
  let changed = false
  const markers = doc.markers.map((m) => {
    if (!m.effect || !pick(m) || m.effect.intensity === level) return m
    changed = true
    return { ...m, effect: { ...m.effect, intensity: level } }
  })
  return ok(changed ? { ...doc, markers } : doc)
}

/** Mittlere Stärke der Effekte, die `pick` wählt; `null` = keiner hat einen Effekt. */
export function markerEffectsIntensity(
  doc: TimelineDoc,
  pick: (m: Marker) => boolean = () => true,
): number | null {
  const levels = doc.markers.filter((m) => m.effect && pick(m)).map((m) => m.effect!.intensity)
  if (levels.length === 0) return null
  return Math.round((levels.reduce((a, b) => a + b, 0) / levels.length) * 100) / 100
}

/** Marker löschen; seine Clips bleiben liegen und sind danach nicht mehr gebunden. */
export function removeMarker(doc: TimelineDoc, markerId: string): OpResult {
  if (!doc.markers.some((m) => m.id === markerId)) return fail('marker-not-found')
  const unbound = setClipMarker(doc, markerClipIds(doc, markerId), undefined)
  return ok({ ...unbound, markers: unbound.markers.filter((m) => m.id !== markerId) })
}

/**
 * Mehrere Marker auf einmal löschen (alle bzw. die von `pick` gewählten). Ihre
 * Clips bleiben liegen und sind danach nicht mehr gebunden.
 */
export function removeMarkers(
  doc: TimelineDoc,
  pick: (m: Marker) => boolean = () => true,
): OpResult {
  const gone = new Set(doc.markers.filter(pick).map((m) => m.id))
  if (gone.size === 0) return ok(doc)
  const bound = doc.tracks.flatMap((t) =>
    (t.clips as Clip[])
      .filter((c) => c.marker !== undefined && gone.has(c.marker))
      .map((c) => c.id),
  )
  const unbound = setClipMarker(doc, bound, undefined)
  return ok({ ...unbound, markers: unbound.markers.filter((m) => !gone.has(m.id)) })
}

/** IDs der an den Marker gebundenen Clips (Reihenfolge der Spuren). */
export function markerClipIds(doc: TimelineDoc, markerId: string): string[] {
  return doc.tracks
    .flatMap((t) => (t.clips as Clip[]).filter((c) => c.marker === markerId))
    .map((c) => c.id)
}

/** Bindung der Clips setzen (`undefined` = lösen); unbekannte IDs werden übergangen. */
function setClipMarker(doc: TimelineDoc, clipIds: readonly string[], markerId: string | undefined) {
  const ids = new Set(clipIds)
  let next = doc
  doc.tracks.forEach((track, i) => {
    const clips = track.clips as Clip[]
    if (!clips.some((c) => ids.has(c.id) && c.marker !== markerId)) return
    next = withClips(
      next,
      i,
      clips.map((c) => {
        if (!ids.has(c.id) || c.marker === markerId) return c
        const copy = { ...c }
        if (markerId === undefined) delete copy.marker
        else copy.marker = markerId
        return copy
      }),
    )
  })
  return next
}

/**
 * Clips an einen Marker binden. Die Clips rücken als Gruppe so, dass der
 * früheste genau am Marker beginnt (Abstände untereinander bleiben); danach
 * wandern sie mit dem Marker.
 */
export function bindClipsToMarker(
  doc: TimelineDoc,
  markerId: string,
  clipIds: readonly string[],
): OpResult {
  const marker = doc.markers.find((m) => m.id === markerId)
  if (!marker) return fail('marker-not-found')
  const locs = clipIds.map((id) => findClip(doc, id))
  if (locs.length === 0) return ok(doc)
  if (locs.some((l) => l === null)) return fail('clip-not-found')
  const first = Math.min(...locs.map((l) => (l as ClipLocation).clip.start))
  const moved = shiftClips(doc, clipIds, marker.at - first)
  if (!moved.ok) return moved
  return ok(setClipMarker(moved.doc, clipIds, markerId))
}

/** Bindung eines Clips an seinen Marker lösen (der Clip bleibt, wo er ist). */
export function unbindClip(doc: TimelineDoc, clipId: string): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.clip.marker === undefined) return ok(doc)
  return ok(setClipMarker(doc, [clipId], undefined))
}
