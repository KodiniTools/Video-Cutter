/**
 * Kopieren, Einfügen und Duplizieren von Clips.
 */
import { isTime } from '../time'
import {
  type Clip,
  type OpError,
  type OpResult,
  type Time,
  type TimelineDoc,
  type TrackKind,
} from '../types'
import { insertClip } from './clips'
import {
  clipEnd,
  createId,
  fail,
  findClip,
  linkedClips,
  ok,
  overlaps,
  preferredTrack,
} from './core'
import { addTrack, nextTrackName } from './tracks'

export interface CopyOptions {
  ids?: () => string
  /** Meldet je Vorlage die ID der Kopie. */
  copied?: (from: string, to: string) => void
  /**
   * Gewünschte („aktive“) Spur: Die erste Gruppe von Kopien gleicher Art kommt
   * dorthin, wenn sie dort frei ist und die Spur nicht gesperrt ist.
   */
  prefer?: string | null
}

/** Ein kopierter Clip und die Spur, auf der er lag. */
export interface ClipCopy {
  clip: Clip
  trackId: string
  trackKind: TrackKind
}

/**
 * Die genannten Clips samt allen mit ihnen verknüpften (Bild und Ton eines
 * Videos) als Kopiervorlage, nach Spur-Reihenfolge und Beginn.
 */
export function collectCopies(doc: TimelineDoc, clipIds: readonly string[]): ClipCopy[] | OpError {
  const ids = new Set<string>()
  for (const id of clipIds) {
    const loc = findClip(doc, id)
    if (!loc) return 'clip-not-found'
    for (const m of linkedClips(doc, loc, true)) ids.add(m.clip.id)
  }
  const out: ClipCopy[] = []
  for (const track of doc.tracks)
    for (const clip of track.clips)
      if (ids.has(clip.id)) out.push({ clip, trackId: track.id, trackKind: track.kind })
  return out
}

/** Beginn und Ende eines Blocks von Clips. */
function copySpan(copies: readonly ClipCopy[]): { start: Time; end: Time } {
  let start = Infinity
  let end = 0
  for (const { clip } of copies) {
    start = Math.min(start, clip.start)
    end = Math.max(end, clipEnd(clip))
  }
  return { start, end }
}

/**
 * Kopien von Clips einfügen, jede um `offset` gegenüber der Vorlage versetzt.
 * Alle Einstellungen werden übernommen; die Kopien bekommen neue IDs, eine
 * eigene Verknüpfung (Bild bleibt mit seinem Ton verbunden) und keine Bindung
 * an einen Marker. Jede Kopie kommt auf ihre alte Spur, wenn die dort frei und
 * nicht gesperrt ist; sonst legen alle Kopien dieser Spur auf eine neue Spur
 * gleicher Art (Bild und Ebenen direkt darüber, Ton direkt darunter). Nichts
 * wird überschrieben oder verschoben. `copied` meldet je Vorlage die neue ID.
 */
export function placeCopies(
  doc: TimelineDoc,
  copies: readonly ClipCopy[],
  offset: Time,
  opts: CopyOptions = {},
): OpResult {
  if (copies.length === 0) return fail('clip-not-found')
  if (!Number.isFinite(offset) || Math.round(offset) !== offset) return fail('invalid-time')
  const ids = opts.ids ?? createId
  const groups = new Map<string, string>()
  const prefix: Record<TrackKind, string> = { video: 'V', audio: 'A', overlay: 'E' }
  const bySource = new Map<string, ClipCopy[]>()
  for (const c of copies) {
    const list = bySource.get(c.trackId) ?? []
    list.push(c)
    bySource.set(c.trackId, list)
  }
  let next = doc
  let preferUsed = false
  for (const [sourceId, list] of bySource) {
    const moved = list.map(({ clip }) => {
      const copy = { ...clip, id: ids(), start: clip.start + offset } as Clip
      delete copy.marker
      if (clip.linkGroup) {
        const group = groups.get(clip.linkGroup) ?? ids()
        groups.set(clip.linkGroup, group)
        copy.linkGroup = group
      }
      opts.copied?.(clip.id, copy.id)
      return copy
    })
    if (moved.some((c) => c.start < 0)) return fail('invalid-time')
    const kind = list[0].trackKind
    const sourceIndex = next.tracks.findIndex((t) => t.id === sourceId)
    const source = sourceIndex >= 0 ? next.tracks[sourceIndex] : undefined
    let targetId: string
    const chosen = preferUsed
      ? null
      : moved.every((c) => preferredTrack(next, opts.prefer, kind, c.start, clipEnd(c)) !== null)
        ? (opts.prefer ?? null)
        : null
    if (chosen) {
      preferUsed = true
      targetId = chosen
    } else if (
      source &&
      source.kind === kind &&
      !source.locked &&
      moved.every((c) => !overlaps(source.clips, c.start, clipEnd(c)))
    ) {
      targetId = source.id
    } else {
      targetId = ids()
      const index =
        sourceIndex >= 0
          ? kind === 'audio'
            ? sourceIndex + 1
            : sourceIndex
          : kind === 'audio'
            ? next.tracks.length
            : 0
      const added = addTrack(
        next,
        { id: targetId, kind, name: nextTrackName(next, prefix[kind]) },
        index,
      )
      if (!added.ok) return added
      next = added.doc
    }
    for (const clip of moved) {
      const r = insertClip(next, targetId, clip)
      if (!r.ok) return r
      next = r.doc
    }
  }
  return ok(next)
}

/**
 * Clips duplizieren: Die Kopien (samt verknüpftem Ton) folgen als Block direkt
 * hinter dem letzten der genannten Clips, siehe {@link placeCopies}.
 */
export function duplicateClips(
  doc: TimelineDoc,
  clipIds: readonly string[],
  opts: CopyOptions = {},
): OpResult {
  const copies = collectCopies(doc, clipIds)
  if (typeof copies === 'string') return fail(copies)
  if (copies.length === 0) return fail('clip-not-found')
  const { start, end } = copySpan(copies)
  return placeCopies(doc, copies, end - start, opts)
}

/**
 * Kopierte Clips am Zeitpunkt `at` einfügen: Der Block beginnt dort, die Clips
 * behalten ihren Abstand zueinander, siehe {@link placeCopies}.
 */
export function pasteClips(
  doc: TimelineDoc,
  copies: readonly ClipCopy[],
  at: Time,
  opts: CopyOptions = {},
): OpResult {
  if (!isTime(at)) return fail('invalid-time')
  if (copies.length === 0) return fail('clip-not-found')
  return placeCopies(doc, copies, at - copySpan(copies).start, opts)
}
