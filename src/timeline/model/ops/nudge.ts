/**
 * Zeitlich verschieben über die Knopfleiste.
 */
import { isTime } from '../time'
import { type Clip, type OpResult, type Time, type TimelineDoc } from '../types'
import { trimClip } from './clips'
import { type ClipLocation, clipEnd, fail, findClip, linkedClips, ok, shiftClips } from './core'
import { freePartners } from './partners'

/** Wohin markierte Clips rücken: um einen Betrag, mit dem Anfang oder dem Ende an eine Zeit. */
export type NudgeTarget = { by: Time } | { startAt: Time } | { endAt: Time }

/** Was beim Verschieben mitwandert, mit gemeinsamem Anfang und Ende. */
export interface NudgeSpan {
  ids: string[]
  start: Time
  end: Time
}

/**
 * Clips, die beim Verschieben von `clipIds` gemeinsam wandern: die Clips
 * selbst samt verknüpften (Bild und Ton), mit `wholeTracks` zusätzlich alle
 * Clips ihrer Spuren. `null`, wenn keiner der Clips existiert.
 */
export function nudgeSpan(
  doc: TimelineDoc,
  clipIds: readonly string[],
  opts: { wholeTracks?: boolean } = {},
): NudgeSpan | null {
  const seeds = clipIds.flatMap((id) => {
    const loc = findClip(doc, id)
    return loc ? [loc] : []
  })
  if (seeds.length === 0) return null
  const roots = opts.wholeTracks
    ? [...new Set(seeds.map((l) => l.trackIndex))].flatMap((i) =>
        doc.tracks[i].clips.map((clip) => findClip(doc, clip.id) as ClipLocation),
      )
    : seeds
  const moving = new Map<string, Clip>()
  for (const loc of roots)
    for (const m of linkedClips(doc, loc, true)) moving.set(m.clip.id, m.clip)
  const clips = [...moving.values()]
  return {
    ids: clips.map((c) => c.id),
    start: Math.min(...clips.map((c) => c.start)),
    end: Math.max(...clips.map(clipEnd)),
  }
}

/**
 * Markierte Clips gemeinsam zeitlich verschieben (Abstände bleiben). `by`
 * wird an 0 begrenzt: Wer schon am Anfang liegt, bleibt dort. Bei `startAt`
 * und `endAt` wird abgelehnt (`invalid-time`), wenn ein Clip vor 0 beginnen
 * müsste. Stößt ein Clip bei `by` auf einen nicht mitbewegten, rückt alles nur
 * bis an ihn heran; ist gar kein Platz (oder bei `startAt`/`endAt`), bleibt
 * alles, wie es ist (`overlap`). Mit `trimNeighbours` werden Nachbarn, die im
 * Weg liegen, stattdessen gekürzt (verknüpfte Clips der Nachbarn bleiben). Keyframes und Lautstärke-Kurven hängen am Clip und wandern mit;
 * Marker-Bindungen bleiben bestehen (wie beim Ziehen).
 */
export function nudgeClips(
  doc: TimelineDoc,
  clipIds: readonly string[],
  target: NudgeTarget,
  opts: { wholeTracks?: boolean; trimNeighbours?: boolean } = {},
): OpResult {
  const span = nudgeSpan(doc, clipIds, opts)
  if (!span) return fail('clip-not-found')
  let delta: number
  if ('by' in target) {
    if (!Number.isFinite(target.by)) return fail('invalid-time')
    delta = Math.max(-span.start, Math.round(target.by))
  } else {
    const at = 'startAt' in target ? target.startAt : target.endAt
    if (!isTime(at)) return fail('invalid-time')
    delta = at - ('startAt' in target ? span.start : span.end)
    if (span.start + delta < 0) return fail('invalid-time')
  }
  let moved = shiftClips(doc, span.ids, delta)
  if (moved.ok || moved.error !== 'overlap') return moved
  // Der verknüpfte Ton weicht auf eine freie Spur aus, statt zu blockieren.
  // Als Partner gilt der Ton eines mitbewegten Videos (die Auswahl enthält
  // meist beide); alles andere bleibt auf seiner Spur.
  const movingClips = span.ids.flatMap((id) => findClip(doc, id)?.clip ?? [])
  const videoGroups = new Set(
    movingClips.flatMap((c) => (c.kind === 'video' && c.linkGroup ? [c.linkGroup] : [])),
  )
  const mains = new Set(
    movingClips
      .filter((c) => !(c.kind === 'audio' && c.linkGroup && videoGroups.has(c.linkGroup)))
      .map((c) => c.id),
  )
  const spans = new Map<string, { start: Time; end: Time }>()
  for (const id of span.ids) {
    const clip = findClip(doc, id)?.clip
    if (clip) spans.set(id, { start: clip.start + delta, end: clipEnd(clip) + delta })
  }
  const freed = freePartners(doc, mains, spans)
  if (freed !== doc) {
    doc = freed
    moved = shiftClips(doc, span.ids, delta)
    if (moved.ok || moved.error !== 'overlap') return moved
  }
  if (opts.trimNeighbours) {
    const trimmed = trimNeighbours(doc, span.ids, delta)
    return trimmed.ok ? shiftClips(trimmed.doc, span.ids, delta) : fail('overlap')
  }
  if (!('by' in target)) return moved
  // Ein Nachbar liegt im Weg: so weit rücken, wie Platz ist (bis an ihn heran).
  const room = freeRoom(doc, span.ids, delta > 0 ? 1 : -1)
  const partial = Math.sign(delta) * Math.min(Math.abs(delta), room)
  return partial === 0 ? moved : shiftClips(doc, span.ids, partial)
}

/**
 * Nachbarn kürzen, die den um `delta` verschobenen Clips im Weg wären: der
 * Nachbar dahinter beginnt später, der davor endet früher. Abgelehnt, wenn
 * ein Nachbar dabei verschwände oder ein Clip mitten in einem anderen landete.
 */
function trimNeighbours(doc: TimelineDoc, ids: readonly string[], delta: Time): OpResult {
  const moving = new Set(ids)
  let next = doc
  for (const track of doc.tracks) {
    for (const c of track.clips) {
      if (!moving.has(c.id)) continue
      const start = c.start + delta
      const end = clipEnd(c) + delta
      for (const k of track.clips) {
        if (moving.has(k.id) || !(k.start < end && start < clipEnd(k))) continue
        let result: OpResult
        if (delta > 0 && k.start >= clipEnd(c)) result = trimClip(next, k.id, 'start', end)
        else if (delta < 0 && clipEnd(k) <= c.start) result = trimClip(next, k.id, 'end', start)
        else return fail('overlap')
        if (!result.ok) return result
        next = result.doc
      }
    }
  }
  return ok(next)
}

/** Freier Platz (µs) bis zum nächsten nicht mitbewegten Clip in Richtung `dir`. */
function freeRoom(doc: TimelineDoc, ids: readonly string[], dir: -1 | 1): Time {
  const moving = new Set(ids)
  let room = Infinity
  for (const track of doc.tracks) {
    const kept = track.clips.filter((c) => !moving.has(c.id))
    for (const c of track.clips) {
      if (!moving.has(c.id)) continue
      for (const k of kept) {
        if (dir > 0 && k.start >= clipEnd(c)) room = Math.min(room, k.start - clipEnd(c))
        if (dir < 0 && clipEnd(k) <= c.start) room = Math.min(room, c.start - clipEnd(k))
      }
      if (dir < 0) room = Math.min(room, c.start)
    }
  }
  return Number.isFinite(room) ? Math.max(0, room) : 0
}
