/**
 * Verknüpfte Partner (Ton eines Videos) auf eine freie Spur ausweichen lassen.
 */
import { type Clip, type Time, type TimelineDoc, type Track } from '../types'
import { clipEnd, createId, findClip, overlaps, withClips } from './core'
import { addTrack, isMusicTrack, nextTrackName } from './tracks'

/**
 * Verknüpfte Partner (der Ton eines Videos bzw. das Bild eines Tons) aus dem
 * Weg nehmen: Stößt ein Partner an seiner neuen Stelle `spans` auf einen
 * fremden Clip seiner Spur, wechselt er auf eine andere Spur derselben Art,
 * die dort frei ist, sonst auf eine neue. So blockiert der Ton auf einer
 * gemeinsamen Ton-Spur nicht das Verschieben oder Dehnen eines Videos, das
 * auf seiner eigenen Spur Platz hat. `mainIds` sind die Clips, die der Nutzer
 * selbst bewegt; sie bleiben auf ihrer Spur. Der Partner behält hier seine
 * Zeit, die eigentliche Bewegung macht der Aufrufer danach.
 */
export function freePartners(
  doc: TimelineDoc,
  mainIds: ReadonlySet<string>,
  spans: ReadonlyMap<string, { start: Time; end: Time }>,
): TimelineDoc {
  let next = doc
  for (const [id, span] of spans) {
    if (mainIds.has(id)) continue
    const loc = findClip(next, id)
    if (!loc || loc.track.locked) continue
    const foreign = (t: Track) => (t.clips as Clip[]).filter((c) => !spans.has(c.id))
    if (!overlaps(foreign(loc.track), span.start, span.end)) continue
    const kind = loc.track.kind
    if (kind === 'overlay') continue
    const from = Math.min(span.start, loc.clip.start)
    const to = Math.max(span.end, clipEnd(loc.clip))
    let targetId = next.tracks.find(
      (t) =>
        t.id !== loc.track.id &&
        t.kind === kind &&
        !t.locked &&
        !isMusicTrack(next, t) &&
        !overlaps(t.clips, from, to),
    )?.id
    if (targetId === undefined) {
      targetId = createId()
      const added = addTrack(
        next,
        { id: targetId, kind, name: nextTrackName(next, kind === 'video' ? 'V' : 'A') },
        kind === 'video' ? 0 : next.tracks.length,
      )
      if (!added.ok) continue
      next = added.doc
    }
    const sourceIndex = next.tracks.findIndex((t) => t.id === loc.track.id)
    const targetIndex = next.tracks.findIndex((t) => t.id === targetId)
    const moved = [...(next.tracks[targetIndex].clips as Clip[]), loc.clip]
    next = withClips(
      next,
      sourceIndex,
      (next.tracks[sourceIndex].clips as Clip[]).filter((c) => c.id !== id),
    )
    next = withClips(next, targetIndex, moved)
  }
  return next
}
