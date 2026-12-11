/**
 * Zusammengesetzte Befehle: Bereiche herausschneiden, wiederholen, Medien auf
 * die Timeline legen.
 */
import { MIN_CLIP_DURATION, isTime } from '../time'
import {
  type AssetRef,
  type AudioClip,
  type Clip,
  type OpResult,
  type Time,
  type TimelineDoc,
  type Track,
} from '../types'
import { insertClip, removeClip, splitClip } from './clips'
import { clipEnd, createId, fail, findClip, ok, overlaps, preferredTrack, withClips } from './core'
import { addTrack, isMusicTrack, nextTrackName } from './tracks'

/**
 * Bereiche (Zeiten auf der Timeline) aus einem Clip herausschneiden und die
 * Lücken schließen: Der Clip wird an den Rändern geteilt, das Stück dazwischen
 * samt verknüpften Clips gelöscht, und alles Spätere rückt nach. Bereiche
 * außerhalb des Clips werden beschnitten, überlappende zusammengefasst und zu
 * kurze übergangen. Wie viel nachrückt, begrenzt `removeClip` (ripple).
 */
export function cutClipRanges(
  doc: TimelineDoc,
  clipId: string,
  ranges: readonly { start: Time; end: Time }[],
  opts: { ids?: () => string } = {},
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const from = loc.clip.start
  const to = clipEnd(loc.clip)
  // Beschneiden, sortieren, zusammenfassen.
  const merged: { start: Time; end: Time }[] = []
  const sorted = ranges
    .filter((r) => isTime(r.start) && isTime(r.end))
    .map((r) => ({ start: Math.max(from, r.start), end: Math.min(to, r.end) }))
    .filter((r) => r.end - r.start >= MIN_CLIP_DURATION)
    .sort((a, b) => a.start - b.start)
  for (const r of sorted) {
    const last = merged[merged.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else merged.push({ ...r })
  }
  // Reste, die kürzer als ein Clip sein darf, gehören mit zum Schnitt.
  for (const r of merged) {
    if (r.start - from < MIN_CLIP_DURATION) r.start = from
    if (to - r.end < MIN_CLIP_DURATION) r.end = to
  }

  let next = doc
  // Von hinten nach vorn: Der vordere Teil behält die ID des Clips.
  for (const r of merged.reverse()) {
    const current = findClip(next, clipId)
    if (!current) break
    let target = clipId
    if (r.end < clipEnd(current.clip)) {
      const split = splitClip(next, clipId, r.end, opts)
      if (!split.ok) return split
      next = split.doc
    }
    if (r.start > current.clip.start) {
      const split = splitClip(next, clipId, r.start, opts)
      if (!split.ok) return split
      next = split.doc
      const middle = next.tracks[current.trackIndex].clips.find((c) => c.start === r.start)
      if (!middle) return fail('clip-not-found')
      target = middle.id
    }
    const removed = removeClip(next, target, { ripple: true })
    if (!removed.ok) return removed
    next = removed.doc
  }
  return ok(next)
}

/** So oft legt `repeatClip` einen Clip höchstens hintereinander. */
export const MAX_CLIP_REPEATS = 200

/**
 * Bis wohin `repeatClip` einen Ton-Clip wiederholen würde: bis zum Ende der
 * übrigen Spuren, höchstens bis zum nächsten Clip derselben Spur. `null`,
 * wenn es nichts zu füllen gibt oder der Clip sich nicht eignet (kein Ton,
 * mit einem Bild verknüpft, gesperrte Spur).
 */
export function repeatLimit(doc: TimelineDoc, clipId: string): Time | null {
  const loc = findClip(doc, clipId)
  if (!loc || loc.track.locked) return null
  const clip = loc.clip
  if (clip.kind !== 'audio' || clip.linkGroup) return null
  const end = clipEnd(clip)
  let limit = 0
  doc.tracks.forEach((t, i) => {
    if (i !== loc.trackIndex) limit = Math.max(limit, trackEnd(t))
  })
  for (const c of loc.track.clips) if (c.start >= end) limit = Math.min(limit, c.start)
  return limit - end >= MIN_CLIP_DURATION ? limit : null
}

/**
 * Ton-Clip (Musik) in Schleife legen: Kopien direkt dahinter, bis das Ende der
 * übrigen Spuren erreicht ist (`repeatLimit`); die letzte Kopie wird passend
 * gekürzt. Die Ausblendung wandert ans Ende der letzten Kopie, die
 * Einblendung bleibt am ersten Clip. Lautstärke, Tempo und Ausschnitt gelten
 * für alle Kopien.
 */
export function repeatClip(
  doc: TimelineDoc,
  clipId: string,
  opts: { ids?: () => string } = {},
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'audio' || clip.linkGroup) return fail('kind-mismatch')
  const limit = repeatLimit(doc, clipId)
  if (limit === null) return fail('too-short')
  const ids = opts.ids ?? createId
  const copies: AudioClip[] = []
  let at = clipEnd(clip)
  while (limit - at >= MIN_CLIP_DURATION && copies.length < MAX_CLIP_REPEATS) {
    const copy: AudioClip = {
      ...clip,
      id: ids(),
      start: at,
      duration: Math.min(clip.duration, limit - at),
    }
    delete copy.fadeIn
    delete copy.fadeOut
    copies.push(copy)
    at += copy.duration
  }
  if (copies.length === 0) return fail('too-short')
  const first: AudioClip = { ...clip }
  if (clip.fadeOut) {
    delete first.fadeOut
    const last = copies[copies.length - 1]
    last.fadeOut = { ...clip.fadeOut, duration: Math.min(clip.fadeOut.duration, last.duration) }
  }
  const clips = [...loc.track.clips.map((c) => (c.id === clipId ? first : c)), ...copies].sort(
    (a, b) => a.start - b.start,
  )
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

function trackEnd(track: Track): Time {
  let end = 0
  for (const c of track.clips) end = Math.max(end, clipEnd(c))
  return end
}

/**
 * Tondatei auf die Timeline legen: hinter die letzte Tondatei der obersten
 * freien Musik-Spur. Gibt es noch keine, entsteht unten eine neue Ton-Spur
 * und die Tondatei beginnt bei 0, läuft also unter den Videos mit.
 */
function appendAudioFile(doc: TimelineDoc, asset: AssetRef, ids: () => string): OpResult {
  const duration = asset.duration ?? 0
  let next = doc
  let track = doc.tracks.find((t) => !t.locked && isMusicTrack(doc, t))
  if (!track) {
    const id = ids()
    const added = addTrack(
      next,
      { id, kind: 'audio', name: nextTrackName(next, 'A') },
      next.tracks.length,
    )
    if (!added.ok) return added
    next = added.doc
    track = next.tracks.find((t) => t.id === id)
    if (!track) return fail('track-not-found')
  }
  return insertClip(next, track.id, {
    id: ids(),
    kind: 'audio',
    asset: asset.id,
    start: trackEnd(track),
    duration,
    sourceIn: 0,
    speed: 1,
    gain: 1,
  })
}

/**
 * Tondatei (z. B. Sprachaufnahme) an einer festen Stelle einfügen. Sie kommt
 * auf die oberste nicht gesperrte Ton-Spur, die leer ist oder nur Tondateien
 * trägt, nicht automatisch abgesenkt wird und an der Stelle frei ist; sonst
 * entsteht unten eine neue Ton-Spur. So bleibt die Aufnahme neben der Musik
 * hörbar und steuert deren Absenken.
 */
export function insertAudioAt(
  doc: TimelineDoc,
  assetId: string,
  at: Time,
  opts: { ids?: () => string; prefer?: string | null } = {},
): OpResult {
  const asset = doc.assets[assetId]
  if (!asset) return fail('asset-not-found')
  if (asset.kind !== 'audio' || asset.duration === null) return fail('kind-mismatch')
  if (asset.duration < MIN_CLIP_DURATION) return fail('too-short')
  if (!isTime(at)) return fail('invalid-time')
  const ids = opts.ids ?? createId
  const end = at + asset.duration
  let next = doc
  // Gewählte („aktive“) Ton-Spur zuerst, wenn sie an der Stelle frei ist.
  let trackId =
    preferredTrack(doc, opts.prefer, 'audio', at, end) ??
    doc.tracks.find(
      (t) =>
        t.kind === 'audio' &&
        !t.locked &&
        t.duck === undefined &&
        (t.clips.length === 0 || isMusicTrack(doc, t)) &&
        !overlaps(t.clips, at, end),
    )?.id
  if (trackId === undefined) {
    trackId = ids()
    const added = addTrack(
      next,
      { id: trackId, kind: 'audio', name: nextTrackName(next, 'A') },
      next.tracks.length,
    )
    if (!added.ok) return added
    next = added.doc
  }
  return insertClip(next, trackId, {
    id: ids(),
    kind: 'audio',
    asset: asset.id,
    start: at,
    duration: asset.duration,
    sourceIn: 0,
    speed: 1,
    gain: 1,
  })
}

/**
 * Medium aus der Medienliste auf die Timeline legen. Video: Bild ans Ende der
 * obersten freien Video-Spur, Ton (falls vorhanden) verknüpft auf die oberste
 * freie Ton-Spur, die keine Musik-Spur ist. Fehlende oder gesperrte Spuren
 * werden neu angelegt. Liegt noch kein Bild auf der Timeline, übernimmt das
 * Projekt Größe und Bildrate des Videos. Tondatei: siehe `appendAudioFile`.
 */
export function appendMedia(
  doc: TimelineDoc,
  assetId: string,
  opts: { ids?: () => string } = {},
): OpResult {
  const asset = doc.assets[assetId]
  if (!asset) return fail('asset-not-found')
  if (asset.kind === 'image' || asset.duration === null) return fail('kind-mismatch')
  if (asset.duration < MIN_CLIP_DURATION) return fail('too-short')
  const ids = opts.ids ?? createId
  if (asset.kind === 'audio') return appendAudioFile(doc, asset, ids)
  let next = adoptFormat(doc, asset)

  /** Oberste freie Spur dieser Art; sonst eine neue. `null` = Anlegen abgelehnt. */
  const useTrack = (kind: 'video' | 'audio', prefix: string): string | null => {
    // Musik-Spuren bleiben frei: Sonst landete das Video hinter der Musik.
    const free = next.tracks.find((t) => t.kind === kind && !t.locked && !isMusicTrack(next, t))
    if (free) return free.id
    const id = ids()
    // Bild-Spuren oben, Ton-Spuren unten einsortieren.
    const index = kind === 'video' ? 0 : next.tracks.length
    const added = addTrack(next, { id, kind, name: nextTrackName(next, prefix) }, index)
    if (!added.ok) return null
    next = added.doc
    return id
  }

  const videoTrackId = useTrack('video', 'V')
  const audioTrackId = asset.hasAudio ? useTrack('audio', 'A') : null
  if (videoTrackId === null || (asset.hasAudio && audioTrackId === null))
    return fail('duplicate-id')

  // Bild und Ton beginnen gemeinsam hinter dem letzten Clip beider Spuren.
  const used = next.tracks.filter((t) => t.id === videoTrackId || t.id === audioTrackId)
  const start = Math.max(0, ...used.map(trackEnd))
  const linkGroup = audioTrackId ? ids() : undefined
  const base = { asset: assetId, start, duration: asset.duration, sourceIn: 0, speed: 1 }
  const video = insertClip(next, videoTrackId, {
    ...base,
    id: ids(),
    kind: 'video',
    ...(linkGroup ? { linkGroup } : {}),
  })
  if (!video.ok || !audioTrackId) return video
  return insertClip(video.doc, audioTrackId, {
    ...base,
    id: ids(),
    kind: 'audio',
    gain: 1,
    linkGroup,
  })
}

/**
 * Liegt noch kein Bild auf der Timeline, übernimmt das Projekt Größe und
 * Bildrate des Videos. Musik, die schon liegt, zählt nicht.
 */
function adoptFormat(doc: TimelineDoc, asset: AssetRef): TimelineDoc {
  const empty = !doc.tracks.some((t) => t.kind !== 'audio' && t.clips.length > 0)
  if (!empty || !asset.width || !asset.height) return doc
  return {
    ...doc,
    settings: {
      ...doc.settings,
      width: asset.width,
      height: asset.height,
      fps: asset.fps && asset.fps > 0 ? asset.fps : doc.settings.fps,
    },
  }
}

/**
 * Medium aus der Medienliste genau an einer Stelle (dem Abspielkopf) einfügen,
 * jede Art in ihre Spur:
 * - Video: Bild auf die oberste nicht gesperrte Video-Spur, die an der Stelle
 *   frei ist; Ton (falls vorhanden) verknüpft und gleichzeitig auf die oberste
 *   freie Ton-Spur, die keine Musik-Spur ist.
 * - Tondatei: auf die oberste nicht gesperrte Musik-Spur, die an der Stelle
 *   frei ist.
 * Ist keine passende Spur frei, entsteht eine neue (Bild oben, Ton unten).
 * Vorhandene Clips werden also nie überschrieben oder verschoben.
 * `prefer`: gewünschte („aktive“) Spur; passt ihre Art (Video-Spur für das
 * Bild, Ton-Spur für eine Tondatei) und ist sie frei, kommt der Clip dorthin.
 */
export function insertMediaAt(
  doc: TimelineDoc,
  assetId: string,
  at: Time,
  opts: { ids?: () => string; prefer?: string | null } = {},
): OpResult {
  const asset = doc.assets[assetId]
  if (!asset) return fail('asset-not-found')
  if (asset.kind === 'image' || asset.duration === null) return fail('kind-mismatch')
  if (asset.duration < MIN_CLIP_DURATION) return fail('too-short')
  if (!isTime(at)) return fail('invalid-time')
  const ids = opts.ids ?? createId
  const end = at + asset.duration
  let next = asset.kind === 'audio' ? doc : adoptFormat(doc, asset)

  /** Oberste passende, an der Stelle freie Spur; sonst eine neue. `null` = Anlegen abgelehnt. */
  const useTrack = (kind: 'video' | 'audio', music: boolean, prefix: string): string | null => {
    // Der Ton eines Videos folgt nicht der gewählten Spur: Die ist fürs Bild.
    const chosen =
      kind === 'video' || asset.kind === 'audio'
        ? preferredTrack(next, opts.prefer, kind, at, end)
        : null
    if (chosen) return chosen
    const free = next.tracks.find(
      (t) =>
        t.kind === kind &&
        !t.locked &&
        (kind === 'video' || isMusicTrack(next, t) === music) &&
        !overlaps(t.clips, at, end),
    )
    if (free) return free.id
    const id = ids()
    const index = kind === 'video' ? 0 : next.tracks.length
    const added = addTrack(next, { id, kind, name: nextTrackName(next, prefix) }, index)
    if (!added.ok) return null
    next = added.doc
    return id
  }

  const base = { asset: assetId, start: at, duration: asset.duration, sourceIn: 0, speed: 1 }
  if (asset.kind === 'audio') {
    const trackId = useTrack('audio', true, 'A')
    if (trackId === null) return fail('duplicate-id')
    return insertClip(next, trackId, { ...base, id: ids(), kind: 'audio', gain: 1 })
  }

  const videoTrackId = useTrack('video', false, 'V')
  const audioTrackId = asset.hasAudio ? useTrack('audio', false, 'A') : null
  if (videoTrackId === null || (asset.hasAudio && audioTrackId === null))
    return fail('duplicate-id')
  const linkGroup = audioTrackId ? ids() : undefined
  const video = insertClip(next, videoTrackId, {
    ...base,
    id: ids(),
    kind: 'video',
    ...(linkGroup ? { linkGroup } : {}),
  })
  if (!video.ok || !audioTrackId) return video
  return insertClip(video.doc, audioTrackId, {
    ...base,
    id: ids(),
    kind: 'audio',
    gain: 1,
    linkGroup,
  })
}
