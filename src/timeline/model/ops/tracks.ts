/**
 * Spuren: anlegen, entfernen, verschieben, ändern.
 */
import { type OpResult, type TimelineDoc, type Track, type TrackKind } from '../types'
import { createId, fail, hasId, ok } from './core'

export interface NewTrack {
  id?: string
  kind: TrackKind
  name: string
}

/** Spur anlegen; `index` 0 = ganz oben. Ohne Angabe wird sie oben eingefügt. */
export function addTrack(doc: TimelineDoc, track: NewTrack, index = 0): OpResult {
  const id = track.id ?? createId()
  if (hasId(doc, id)) return fail('duplicate-id')
  const base = { id, name: track.name, locked: false }
  let created: Track
  switch (track.kind) {
    case 'video':
      created = { ...base, kind: 'video', hidden: false, clips: [] }
      break
    case 'audio':
      created = { ...base, kind: 'audio', muted: false, solo: false, volume: 1, clips: [] }
      break
    case 'overlay':
      created = { ...base, kind: 'overlay', hidden: false, clips: [] }
      break
  }
  const at = Math.min(Math.max(0, Math.trunc(index)), doc.tracks.length)
  const tracks = doc.tracks.slice()
  tracks.splice(at, 0, created)
  return ok({ ...doc, tracks })
}

/** Spur samt Clips entfernen (gesperrte Spuren bleiben). */
export function removeTrack(doc: TimelineDoc, trackId: string): OpResult {
  const track = doc.tracks.find((t) => t.id === trackId)
  if (!track) return fail('track-not-found')
  if (track.locked) return fail('track-locked')
  return ok({ ...doc, tracks: doc.tracks.filter((t) => t.id !== trackId) })
}

/** Spuren ohne Clips, die sich entfernen lassen (gesperrte bleiben). */
export function emptyTrackIds(doc: TimelineDoc): string[] {
  return doc.tracks.filter((t) => t.clips.length === 0 && !t.locked).map((t) => t.id)
}

/** Alle leeren, nicht gesperrten Spuren in einem Schritt entfernen. */
export function removeEmptyTracks(doc: TimelineDoc): OpResult {
  const empty = new Set(emptyTrackIds(doc))
  if (empty.size === 0) return ok(doc)
  return ok({ ...doc, tracks: doc.tracks.filter((t) => !empty.has(t.id)) })
}

/** Spur an eine andere Stelle der Reihenfolge setzen (`index` 0 = ganz oben). */
export function moveTrack(doc: TimelineDoc, trackId: string, index: number): OpResult {
  const from = doc.tracks.findIndex((t) => t.id === trackId)
  if (from < 0) return fail('track-not-found')
  if (!Number.isFinite(index)) return fail('invalid-time')
  const to = Math.min(Math.max(0, Math.trunc(index)), doc.tracks.length - 1)
  if (to === from) return ok(doc)
  const tracks = doc.tracks.slice()
  const [track] = tracks.splice(from, 1)
  tracks.splice(to, 0, track)
  return ok({ ...doc, tracks })
}

export interface TrackPatch {
  name?: string
  locked?: boolean
  hidden?: boolean
  muted?: boolean
  solo?: boolean
  volume?: number
  /** Automatisches Absenken einer Ton-Spur (0 … 1); 0 oder `null` schaltet es aus. */
  duck?: number | null
}

/** Voreinstellung fürs automatische Absenken: die Spur wird um 70 % leiser. */
export const DEFAULT_DUCK = 0.7

/** Gültige Stärke des Absenkens (auf 0,05 gerundet) oder `undefined` für „aus“. */
export function normalizeDuck(duck: number | null | undefined): number | undefined {
  if (duck === null || duck === undefined || !Number.isFinite(duck)) return undefined
  const value = Math.round(Math.min(1, Math.max(0, duck)) * 20) / 20
  return value > 0 ? value : undefined
}

/** Spur-Eigenschaften ändern; Felder, die die Spur-Art nicht kennt, werden ignoriert. */
export function updateTrack(doc: TimelineDoc, trackId: string, patch: TrackPatch): OpResult {
  const index = doc.tracks.findIndex((t) => t.id === trackId)
  if (index < 0) return fail('track-not-found')
  const track = doc.tracks[index]
  const next: Record<string, unknown> = { ...track }
  let changed = false
  if (patch.duck !== undefined && track.kind === 'audio') {
    const duck = normalizeDuck(patch.duck)
    if (duck !== track.duck) {
      if (duck === undefined) delete next.duck
      else next.duck = duck
      changed = true
    }
  }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'duck' || value === undefined || !(key in track)) continue
    if ((track as unknown as Record<string, unknown>)[key] === value) continue
    next[key] = value
    changed = true
  }
  // Nichts geändert: kein neuer Stand (und damit kein leerer Rückgängig-Schritt).
  if (!changed) return ok(doc)
  const tracks = doc.tracks.slice()
  tracks[index] = next as unknown as Track
  return ok({ ...doc, tracks })
}

/** Nächster freier Name wie „V2“ für eine neue Spur. */
export function nextTrackName(doc: TimelineDoc, prefix: string): string {
  const names = new Set(doc.tracks.map((t) => t.name))
  let n = 1
  while (names.has(`${prefix}${n}`)) n++
  return `${prefix}${n}`
}

/** Ton-Spur, auf der nur Tondateien (Musik, Sprachaufnahmen) liegen. */
export function isMusicTrack(doc: TimelineDoc, track: Track): boolean {
  return (
    track.kind === 'audio' &&
    track.clips.length > 0 &&
    track.clips.every((c) => doc.assets[c.asset]?.kind === 'audio')
  )
}
