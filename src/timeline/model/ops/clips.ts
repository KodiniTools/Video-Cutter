/**
 * Clips: einfügen, verknüpfen, verschieben, trimmen, teilen, entfernen.
 */
import { MIN_CLIP_DURATION, isTime } from '../time'
import {
  type Clip,
  type OpResult,
  type OverlayClip,
  type Time,
  type TimelineDoc,
  type Track,
} from '../types'
import {
  checkClip,
  clipEnd,
  createId,
  fail,
  findClip,
  hasId,
  linkedClips,
  ok,
  overlaps,
  rescaleWordTimes,
  shiftDataKeys,
  shiftMarkers,
  sourceLimit,
  sourceSpan,
  splitKaraokeText,
  trackAccepts,
  withClips,
} from './core'
import { freePartners } from './partners'
import { addTrack } from './tracks'

/** Clip auf eine Spur legen. Abgelehnt bei Überlappung, falscher Spur-Art oder ungültigen Zeiten. */
export function insertClip(doc: TimelineDoc, trackId: string, clip: Clip): OpResult {
  const trackIndex = doc.tracks.findIndex((t) => t.id === trackId)
  if (trackIndex < 0) return fail('track-not-found')
  const track = doc.tracks[trackIndex]
  if (track.locked) return fail('track-locked')
  if (!trackAccepts(track.kind, clip.kind)) return fail('kind-mismatch')
  if (hasId(doc, clip.id)) return fail('duplicate-id')
  const error = checkClip(doc, clip)
  if (error) return fail(error)
  if (overlaps(track.clips, clip.start, clipEnd(clip))) return fail('overlap')
  return ok(withClips(doc, trackIndex, [...track.clips, clip]))
}

/**
 * Darstellungsdaten eines Clips auf einer Ebenen-Spur ändern (Text, später
 * Grafik/Bild). Felder mit `undefined` bleiben, wie sie sind.
 */
export function updateClipData(
  doc: TimelineDoc,
  clipId: string,
  patch: Record<string, unknown>,
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (!('data' in clip)) return fail('kind-mismatch')
  const data = { ...clip.data }
  let changed = false
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || data[key] === value) continue
    data[key] = value
    changed = true
  }
  if (!changed) return ok(doc)
  const clips = loc.track.clips.map((c) => (c.id === clipId ? { ...clip, data } : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/** Setzt bzw. löscht die Verknüpfungsgruppe der genannten Clips (nur geänderte Spuren neu). */
function withLinkGroup(doc: TimelineDoc, ids: ReadonlySet<string>, group?: string): TimelineDoc {
  let changed = false
  const tracks = doc.tracks.map((track) => {
    if (!track.clips.some((c) => ids.has(c.id) && c.linkGroup !== group)) return track
    changed = true
    const clips = track.clips.map((c) => {
      if (!ids.has(c.id) || c.linkGroup === group) return c
      const next = { ...c }
      if (group === undefined) delete next.linkGroup
      else next.linkGroup = group
      return next
    })
    return { ...track, clips } as Track
  })
  return changed ? { ...doc, tracks } : doc
}

/**
 * Verknüpfung lösen: Die genannten Clips und alles, was mit ihnen verknüpft
 * ist, werden eigenständig (z. B. Ton getrennt vom Bild verschieben, kürzen
 * oder löschen). Ohne Verknüpfung bleibt das Dokument unverändert.
 */
export function unlinkClips(doc: TimelineDoc, clipIds: readonly string[]): OpResult {
  const ids = new Set<string>()
  for (const id of clipIds) {
    const loc = findClip(doc, id)
    if (!loc) return fail('clip-not-found')
    if (loc.clip.linkGroup) for (const m of linkedClips(doc, loc, true)) ids.add(m.clip.id)
  }
  return ok(withLinkGroup(doc, ids))
}

/**
 * Clips verknüpfen: Die genannten Clips (samt ihren bisherigen Gruppen) bilden
 * eine neue Gruppe und wandern künftig gemeinsam. Braucht mindestens zwei.
 */
export function linkClips(
  doc: TimelineDoc,
  clipIds: readonly string[],
  group: string = createId(),
): OpResult {
  const ids = new Set<string>()
  for (const id of clipIds) {
    const loc = findClip(doc, id)
    if (!loc) return fail('clip-not-found')
    for (const m of linkedClips(doc, loc, true)) ids.add(m.clip.id)
  }
  if (ids.size < 2) return ok(doc)
  return ok(withLinkGroup(doc, ids, group))
}

/**
 * Clip auf eine Ebenen-Spur legen: auf die oberste entsperrte Ebenen-Spur, die
 * an der Stelle frei ist – sonst entsteht ganz oben eine neue (`trackName`).
 */
export function insertOverlayClip(
  doc: TimelineDoc,
  clip: OverlayClip,
  trackName: string,
  trackId: string = createId(),
): OpResult {
  const free = doc.tracks.find(
    (t) => t.kind === 'overlay' && !t.locked && !overlaps(t.clips, clip.start, clipEnd(clip)),
  )
  if (free) return insertClip(doc, free.id, clip)
  const added = addTrack(doc, { kind: 'overlay', name: trackName, id: trackId }, 0)
  return added.ok ? insertClip(added.doc, trackId, clip) : added
}

/**
 * Mehrere Clips gemeinsam auf EINE Ebenen-Spur legen (z. B. Untertitel): auf
 * die oberste entsperrte, die für alle frei ist – sonst entsteht ganz oben
 * eine neue. Die Clips dürfen sich untereinander nicht überschneiden.
 */
export function insertOverlayClips(
  doc: TimelineDoc,
  clips: readonly OverlayClip[],
  trackName: string,
  trackId: string = createId(),
): OpResult {
  if (clips.length === 0) return ok(doc)
  const free = doc.tracks.find(
    (t) =>
      t.kind === 'overlay' &&
      !t.locked &&
      clips.every((c) => !overlaps(t.clips, c.start, clipEnd(c))),
  )
  let next = doc
  let target = free?.id
  if (target === undefined) {
    const added = addTrack(doc, { kind: 'overlay', name: trackName, id: trackId }, 0)
    if (!added.ok) return added
    next = added.doc
    target = trackId
  }
  for (const clip of clips) {
    const r = insertClip(next, target, clip)
    if (!r.ok) return r
    next = r.doc
  }
  return ok(next)
}

export interface MoveTarget {
  start: Time
  /** Zielspur; fehlt = Spur bleibt. Gilt nur für den bewegten Clip, nicht für verknüpfte. */
  trackId?: string
}

/**
 * Clip verschieben. Verknüpfte Clips wandern um denselben Zeitversatz mit
 * (abschaltbar mit `linked: false`).
 */
export function moveClip(
  doc: TimelineDoc,
  clipId: string,
  to: MoveTarget,
  opts: { linked?: boolean } = {},
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (!isTime(to.start)) return fail('invalid-time')
  let targetIndex = loc.trackIndex
  if (to.trackId !== undefined) {
    targetIndex = doc.tracks.findIndex((t) => t.id === to.trackId)
    if (targetIndex < 0) return fail('track-not-found')
  }
  const target = doc.tracks[targetIndex]
  if (target.locked) return fail('track-locked')
  if (!trackAccepts(target.kind, loc.clip.kind)) return fail('kind-mismatch')

  const delta = to.start - loc.clip.start
  let members = linkedClips(doc, loc, opts.linked ?? true)
  const movingIds = new Set(members.map((m) => m.clip.id))
  if (members.some((m) => m.track.locked)) return fail('track-locked')
  if (members.length > 1) {
    // Der verknüpfte Ton weicht auf eine freie Spur aus, statt zu blockieren.
    const spans = new Map(
      members.map((m) => [
        m.clip.id,
        { start: m.clip.start + delta, end: clipEnd(m.clip) + delta },
      ]),
    )
    const freed = freePartners(doc, new Set([clipId]), spans)
    if (freed !== doc) {
      doc = freed
      const again = findClip(doc, clipId)
      if (!again) return fail('clip-not-found')
      members = linkedClips(doc, again, true)
      targetIndex =
        to.trackId === undefined
          ? again.trackIndex
          : doc.tracks.findIndex((t) => t.id === to.trackId)
    }
  }

  // Erst alle bewegten Clips herausnehmen, dann an der neuen Stelle einsetzen.
  const lanes = doc.tracks.map((t) => t.clips.filter((c) => !movingIds.has(c.id)) as Clip[])
  for (const m of members) {
    const start = m.clip.start + delta
    if (!isTime(start)) return fail('invalid-time')
    const lane = lanes[m.clip.id === clipId ? targetIndex : m.trackIndex]
    if (overlaps(lane, start, start + m.clip.duration)) return fail('overlap')
    lane.push({ ...m.clip, start })
  }
  const touched = new Set([targetIndex, ...members.map((m) => m.trackIndex)])
  let next = doc
  for (const i of touched) next = withClips(next, i, lanes[i])
  return ok(next)
}

/**
 * Rand eines Clips ziehen. `start`: Beginn verschieben (Ende bleibt), bei
 * Video/Audio rückt der Quell-Beginn mit. `end`: Ende verschieben.
 * Verknüpfte Clips bleiben unberührt (ermöglicht versetzte Bild-/Ton-Schnitte).
 */
export function trimClip(
  doc: TimelineDoc,
  clipId: string,
  edge: 'start' | 'end',
  to: Time,
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  if (!isTime(to)) return fail('invalid-time')
  const clip = loc.clip
  let next: Clip
  if (edge === 'start') {
    const duration = clipEnd(clip) - to
    if (duration < MIN_CLIP_DURATION) return fail('too-short')
    next = shiftDataKeys({ ...clip, start: to, duration }, clip.start - to)
    if (next.kind === 'video' || next.kind === 'audio') {
      const sourceIn = next.sourceIn + Math.round((to - clip.start) * next.speed)
      if (sourceIn < 0) return fail('out-of-source')
      next = { ...next, sourceIn }
    }
  } else {
    const duration = to - clip.start
    if (duration < MIN_CLIP_DURATION) return fail('too-short')
    next = { ...clip, duration }
  }
  next = rescaleWordTimes(next, clip)
  const error = checkClip(doc, next)
  if (error) return fail(error)
  const others = loc.track.clips.filter((c) => c.id !== clipId)
  if (overlaps(others, next.start, clipEnd(next))) return fail('overlap')
  return ok(withClips(doc, loc.trackIndex, [...others, next]))
}

/**
 * Erlaubter Bereich für einen Rand beim Trimmen: begrenzt durch die Nachbarn
 * auf der Spur, die Mindestlänge und (bei Video/Ton) die Länge der Quelle.
 * `null`, wenn es den Clip nicht gibt.
 */
export function trimRange(
  doc: TimelineDoc,
  clipId: string,
  edge: 'start' | 'end',
): { min: Time; max: Time } | null {
  const loc = findClip(doc, clipId)
  if (!loc) return null
  const clip = loc.clip
  const end = clipEnd(clip)
  const others = loc.track.clips.filter((c) => c.id !== clipId)
  const media = clip.kind === 'video' || clip.kind === 'audio' ? clip : null
  if (edge === 'start') {
    let min = 0
    for (const c of others) if (clipEnd(c) <= clip.start) min = Math.max(min, clipEnd(c))
    // Weiter nach links als bis zum Anfang der Quelle geht es nicht.
    if (media) min = Math.max(min, clip.start - Math.floor(media.sourceIn / media.speed))
    return { min, max: Math.max(min, end - MIN_CLIP_DURATION) }
  }
  let max = Number.MAX_SAFE_INTEGER
  for (const c of others) if (c.start >= end) max = Math.min(max, c.start)
  const limit = sourceLimit(doc, clip)
  if (media && limit !== null)
    max = Math.min(max, clip.start + Math.floor((limit - media.sourceIn) / media.speed))
  const min = clip.start + MIN_CLIP_DURATION
  return { min, max: Math.max(min, max) }
}

/**
 * Clip an der Zeit `at` teilen. Verknüpfte Clips, die `at` ebenfalls
 * überdecken, werden mitgeteilt; ihre rechten Hälften bilden eine neue Gruppe.
 */
export function splitClip(
  doc: TimelineDoc,
  clipId: string,
  at: Time,
  opts: { linked?: boolean; ids?: () => string } = {},
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (!isTime(at)) return fail('invalid-time')
  const spans = (c: Clip) => c.start < at && at < clipEnd(c)
  if (!spans(loc.clip)) return fail('invalid-time')
  const members = linkedClips(doc, loc, opts.linked ?? true).filter((m) => spans(m.clip))
  if (members.some((m) => m.track.locked)) return fail('track-locked')
  if (
    members.some(
      (m) => at - m.clip.start < MIN_CLIP_DURATION || clipEnd(m.clip) - at < MIN_CLIP_DURATION,
    )
  )
    return fail('too-short')

  const ids = opts.ids ?? createId
  const rightGroup = members.length > 1 ? ids() : undefined
  let next = doc
  for (const m of members) {
    let left = { ...m.clip, duration: at - m.clip.start } as Clip
    let right = { ...m.clip, id: ids(), start: at, duration: clipEnd(m.clip) - at } as Clip
    ;[left, right] = splitKaraokeText(left, right)
    if (right.kind === 'video' || right.kind === 'audio')
      right = { ...right, sourceIn: right.sourceIn + sourceSpan(left.duration, right.speed) }
    right = shiftDataKeys(right, -left.duration, false)
    // Die Einblendung bleibt am Anfang, die Ausblendung am Ende.
    if (left.kind === 'audio' || left.kind === 'video' || left.kind === 'still') delete left.fadeOut
    if (right.kind === 'audio') delete right.fadeIn
    // Der Übergang gehört zum Anfang und bleibt am ersten Teil.
    if (right.kind === 'video' || right.kind === 'still') delete right.transitionIn
    // Das Standbild folgt auf das Ende und bleibt am letzten Teil.
    if (left.kind === 'video' || left.kind === 'still') delete left.hold
    if (rightGroup) right.linkGroup = rightGroup
    else delete right.linkGroup
    if (hasId(next, right.id)) return fail('duplicate-id')
    const lane = next.tracks[m.trackIndex].clips.filter((c) => c.id !== m.clip.id)
    next = withClips(next, m.trackIndex, [...lane, left, right])
  }
  return ok(next)
}

/**
 * Clip löschen (samt verknüpften Clips, abschaltbar). Mit `ripple` rücken alle
 * späteren Clips nach vorn – auf allen nicht gesperrten Spuren um denselben
 * Betrag, damit Bild und Ton zusammenbleiben. Der Betrag ist die Länge des
 * gelöschten Bereichs, höchstens aber so viel, wie auf jeder Spur frei ist.
 * Marker dahinter wandern mit, Marker im gelöschten Bereich rücken an dessen
 * Anfang.
 */
export function removeClip(
  doc: TimelineDoc,
  clipId: string,
  opts: { ripple?: boolean; linked?: boolean } = {},
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  const members = linkedClips(doc, loc, opts.linked ?? true)
  if (members.some((m) => m.track.locked)) return fail('track-locked')
  const removedIds = new Set(members.map((m) => m.clip.id))
  const lanes = doc.tracks.map((t) => t.clips.filter((c) => !removedIds.has(c.id)) as Clip[])

  let shift = 0
  let rangeEnd = 0
  if (opts.ripple) {
    const rangeStart = Math.min(...members.map((m) => m.clip.start))
    rangeEnd = Math.max(...members.map((m) => clipEnd(m.clip)))
    shift = rangeEnd - rangeStart
    doc.tracks.forEach((track, i) => {
      if (track.locked) return
      let firstLater: Time | null = null
      let earlierEnd = 0
      for (const c of lanes[i]) {
        if (c.start >= rangeEnd)
          firstLater = firstLater === null ? c.start : Math.min(firstLater, c.start)
        else earlierEnd = Math.max(earlierEnd, clipEnd(c))
      }
      if (firstLater !== null) shift = Math.min(shift, firstLater - earlierEnd)
    })
    shift = Math.max(0, shift)
  }

  let next = doc
  doc.tracks.forEach((track, i) => {
    const touched = lanes[i].length !== track.clips.length
    const ripple = shift > 0 && !track.locked && lanes[i].some((c) => c.start >= rangeEnd)
    if (!touched && !ripple) return
    const clips = ripple
      ? lanes[i].map((c) => (c.start >= rangeEnd ? { ...c, start: c.start - shift } : c))
      : lanes[i]
    next = withClips(next, i, clips)
  })
  return ok(shiftMarkers(next, rangeEnd, -shift))
}
