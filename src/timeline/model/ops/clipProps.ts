/**
 * Eigenschaften eines Clips: Dehnen, Tempo, Zuschnitt, Farbe, Bild-in-Bild,
 * Übergang, Blenden, Lautstärke und Lautstärke-Kurve.
 */
import { MAX_SPEED, MICROS_PER_SECOND, MIN_CLIP_DURATION, MIN_SPEED, isTime } from '../time'
import {
  CLIP_TRANSITIONS,
  type Clip,
  type ClipColor,
  type ClipCrop,
  type ClipFade,
  type ClipLayout,
  type ClipTransitionPreset,
  type CropKey,
  type FadeCurve,
  type LayoutKey,
  type OpError,
  type OpResult,
  type Time,
  type TimelineDoc,
  type VolumePoint,
} from '../types'
import {
  type ClipLocation,
  byStart,
  checkClip,
  clipEnd,
  fail,
  findClip,
  isFadeCurve,
  linkedClips,
  ok,
  shiftMarkers,
  sourceSpan,
  withClips,
} from './core'
import {
  LAYOUT_POS_MAX,
  LAYOUT_POS_MIN,
  MAX_CLIP_GAIN,
  MAX_ENVELOPE_POINTS,
  MAX_LAYOUT_KEYS,
  MAX_TRANSITION,
  MIN_LAYOUT_SCALE,
  MIN_TRANSITION,
} from './limits'
import { freePartners } from './partners'

/** Mitglieder eines Dehnens: der Clip samt verknüpften Clips (nur Video/Ton). */
function stretchMembers(doc: TimelineDoc, clipId: string): ClipLocation[] | OpError {
  const loc = findClip(doc, clipId)
  if (!loc) return 'clip-not-found'
  const members = linkedClips(doc, loc, true)
  if (members.some((m) => m.clip.kind !== 'video' && m.clip.kind !== 'audio'))
    return 'kind-mismatch'
  if (members.some((m) => m.track.locked)) return 'track-locked'
  return members
}

/**
 * Bereich, in den ein Rand beim Dehnen gezogen werden darf: Tempo bleibt in
 * MIN_SPEED…MAX_SPEED, kein Clip wird kürzer als MIN_CLIP_DURATION, und kein
 * Mitglied (auch der verknüpfte Ton) läuft in einen Nachbarn seiner Spur.
 */
export function stretchRange(
  doc: TimelineDoc,
  clipId: string,
  edge: 'start' | 'end',
): { min: Time; max: Time } | null {
  const members = stretchMembers(doc, clipId)
  if (typeof members === 'string') return null
  const main = members.find((m) => m.clip.id === clipId)?.clip
  if (!main) return null
  let rMin = 0
  let rMax = Infinity
  for (const { track, clip } of members) {
    if (clip.kind !== 'video' && clip.kind !== 'audio') return null
    const span = sourceSpan(clip.duration, clip.speed)
    rMin = Math.max(rMin, Math.max(MIN_CLIP_DURATION, span / MAX_SPEED) / clip.duration)
    rMax = Math.min(rMax, span / MIN_SPEED / clip.duration)
    // Nur die Nachbarn des gezogenen Clips begrenzen: Der verknüpfte Partner
    // weicht beim Dehnen auf eine freie Spur aus (siehe freePartners).
    if (clip.id !== clipId) continue
    const others = track.clips.filter((c) => !members.some((m) => m.clip.id === c.id))
    if (edge === 'end') {
      const next = others.filter((c) => c.start >= clipEnd(clip)).map((c) => c.start)
      if (next.length > 0) rMax = Math.min(rMax, (Math.min(...next) - clip.start) / clip.duration)
    } else {
      const prev = others.filter((c) => clipEnd(c) <= clip.start).map(clipEnd)
      const floor = prev.length > 0 ? Math.max(...prev) : 0
      rMax = Math.min(rMax, (clipEnd(main) - floor) / clip.duration)
    }
  }
  // Kein Partner darf vor 0 beginnen, wenn der Anfang nach vorn gezogen wird.
  if (edge === 'start')
    for (const { clip } of members) rMax = Math.min(rMax, clipEnd(clip) / clip.duration)
  if (rMin > rMax) return null
  const lo = Math.ceil(main.duration * rMin)
  const hi = Math.floor(main.duration * rMax)
  return edge === 'end'
    ? { min: main.start + lo, max: main.start + hi }
    : { min: clipEnd(main) - hi, max: clipEnd(main) - lo }
}

/**
 * Clip dehnen bzw. stauchen: Ein Rand wandert nach `to`, der andere bleibt
 * stehen, und das Tempo passt sich so an, dass derselbe Ausschnitt der Quelle
 * genau die neue Länge füllt (länger = langsamer). Verknüpfte Clips (Ton des
 * Videos) werden im selben Verhältnis gedehnt. Alle anderen Clips und Marker
 * bleiben, wo sie sind; ist kein Platz, wird abgelehnt.
 */
export function stretchClip(
  doc: TimelineDoc,
  clipId: string,
  edge: 'start' | 'end',
  to: Time,
): OpResult {
  if (!isTime(to)) return fail('invalid-time')
  const members = stretchMembers(doc, clipId)
  if (typeof members === 'string') return fail(members)
  const main = members.find((m) => m.clip.id === clipId)?.clip
  if (!main) return fail('clip-not-found')
  const mainDuration = edge === 'end' ? to - main.start : clipEnd(main) - to
  if (mainDuration < MIN_CLIP_DURATION) return fail('too-short')
  if (mainDuration === main.duration) return ok(doc)
  const ratio = mainDuration / main.duration

  const changed = new Map<string, Clip>()
  for (const { clip } of members) {
    if (clip.kind !== 'video' && clip.kind !== 'audio') return fail('kind-mismatch')
    const duration = clip.id === clipId ? mainDuration : Math.round(clip.duration * ratio)
    if (duration < MIN_CLIP_DURATION) return fail('too-short')
    // Gleicher Quell-Ausschnitt in neuer Länge: Tempo = Quelle / Länge.
    const speed = sourceSpan(clip.duration, clip.speed) / duration
    const start = edge === 'end' ? clip.start : clipEnd(clip) - duration
    const next: Clip = { ...clip, start, duration, speed }
    const error = checkClip(doc, next)
    if (error) return fail(error)
    changed.set(clip.id, next)
  }

  // Der verknüpfte Ton weicht auf eine freie Spur aus, statt zu blockieren.
  doc = freePartners(
    doc,
    new Set([clipId]),
    new Map([...changed].map(([id, c]) => [id, { start: c.start, end: clipEnd(c) }])),
  )
  let result = doc
  for (let i = 0; i < doc.tracks.length; i++) {
    const clips = (doc.tracks[i].clips as Clip[]).map((c) => changed.get(c.id) ?? c)
    if (!doc.tracks[i].clips.some((c) => changed.has(c.id))) continue
    const sorted = clips.slice().sort(byStart)
    if (sorted.some((c, k) => k > 0 && clipEnd(sorted[k - 1]) > c.start)) return fail('overlap')
    result = withClips(result, i, clips)
  }
  return ok(result)
}

/**
 * Tempo eines Video- oder Ton-Clips ändern. Der verwendete Bereich der Quelle
 * bleibt gleich, die Länge auf der Timeline ändert sich (schneller = kürzer).
 * Verknüpfte Clips (Bild + Ton) bekommen dasselbe Tempo (abschaltbar).
 *
 * Mit `ripple` rücken alle späteren Clips mit – auf allen nicht gesperrten
 * Spuren um denselben Betrag: nach hinten, wenn der Clip länger wird, nach
 * vorn (so weit frei ist), wenn er kürzer wird. Marker dahinter wandern mit.
 * Ohne `ripple` wird abgelehnt, wenn der längere Clip an seinen Nachbarn stößt.
 */
export function setClipSpeed(
  doc: TimelineDoc,
  clipId: string,
  speed: number,
  opts: { linked?: boolean; ripple?: boolean } = {},
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.clip.kind !== 'video' && loc.clip.kind !== 'audio') return fail('kind-mismatch')
  if (!(speed >= MIN_SPEED && speed <= MAX_SPEED)) return fail('invalid-time')
  const members = linkedClips(doc, loc, opts.linked ?? true)
  if (members.some((m) => m.track.locked)) return fail('track-locked')

  const changed = new Map<string, Clip>()
  let oldEnd = 0
  let newEnd = 0
  for (const { clip } of members) {
    if ((clip.kind !== 'video' && clip.kind !== 'audio') || clip.speed === speed) continue
    // Abrunden: nie mehr Quelle verbrauchen als bisher (Ende der Quelle).
    const duration = Math.floor(sourceSpan(clip.duration, clip.speed) / speed)
    if (duration < MIN_CLIP_DURATION) return fail('too-short')
    const next: Clip = { ...clip, speed, duration }
    const error = checkClip(doc, next)
    if (error) return fail(error)
    changed.set(clip.id, next)
    oldEnd = Math.max(oldEnd, clipEnd(clip))
    newEnd = Math.max(newEnd, clipEnd(next))
  }
  if (changed.size === 0) return ok(doc)

  // Ohne Nachrücken: Der verknüpfte Ton weicht auf eine freie Spur aus, statt zu blockieren.
  if (!opts.ripple)
    doc = freePartners(
      doc,
      new Set([clipId]),
      new Map([...changed].map(([id, c]) => [id, { start: c.start, end: clipEnd(c) }])),
    )
  const lanes = doc.tracks.map((t) => (t.clips as Clip[]).map((c) => changed.get(c.id) ?? c))
  const later = (c: Clip) => !changed.has(c.id) && c.start >= oldEnd
  let shift = opts.ripple ? newEnd - oldEnd : 0
  if (shift < 0) {
    // Nach vorn nur so weit, wie auf jeder Spur frei ist.
    doc.tracks.forEach((track, i) => {
      if (track.locked) return
      let firstLater: Time | null = null
      let earlierEnd = 0
      for (const c of lanes[i]) {
        if (later(c)) firstLater = firstLater === null ? c.start : Math.min(firstLater, c.start)
        else earlierEnd = Math.max(earlierEnd, clipEnd(c))
      }
      if (firstLater !== null) shift = Math.max(shift, earlierEnd - firstLater)
    })
    shift = Math.min(0, shift)
  }

  let result = doc
  for (let i = 0; i < doc.tracks.length; i++) {
    const track = doc.tracks[i]
    const touched = lanes[i].some((c) => changed.has(c.id))
    const ripple = shift !== 0 && !track.locked && lanes[i].some(later)
    if (!touched && !ripple) continue
    const clips = ripple
      ? lanes[i].map((c) => (later(c) ? { ...c, start: c.start + shift } : c))
      : lanes[i]
    const sorted = clips.slice().sort(byStart)
    if (sorted.some((c, k) => k > 0 && clipEnd(sorted[k - 1]) > c.start)) return fail('overlap')
    result = withClips(result, i, clips)
  }
  return ok(shiftMarkers(result, oldEnd, shift))
}

/** Kleinster Zuschnitt: Anteil der Quelle, der mindestens sichtbar bleibt. */
export const MIN_CROP_SIZE = 0.1

/** Zuschnitt in gültige Grenzen bringen; das ganze Bild (oder Ungültiges) ergibt `null`. */
export function normalizeCrop(crop: ClipCrop | null | undefined): ClipCrop | null {
  if (!crop) return null
  const { x, y, width, height } = crop
  if (![x, y, width, height].every((v) => Number.isFinite(v))) return null
  const round = (v: number) => Math.round(v * 10000) / 10000
  const w = round(Math.min(1, Math.max(MIN_CROP_SIZE, width)))
  const h = round(Math.min(1, Math.max(MIN_CROP_SIZE, height)))
  const cx = round(Math.min(1 - w, Math.max(0, x)))
  const cy = round(Math.min(1 - h, Math.max(0, y)))
  const keys = normalizeCropKeys(crop.keys, w, h)
  if (keys) return { x: keys[0].x, y: keys[0].y, width: w, height: h, keys }
  if (cx === 0 && cy === 0 && w === 1 && h === 1) return null
  return { x: cx, y: cy, width: w, height: h }
}

/** So viele Punkte darf ein mitgeführter Ausschnitt höchstens haben (wie der Server). */
export const MAX_CROP_KEYS = 240

/**
 * Punkte eines mitgeführten Ausschnitts der Größe `w`×`h` prüfen: ganze,
 * aufsteigende Zeiten, Lage im Bild. Weniger als zwei brauchbare Punkte oder
 * keine Bewegung ergeben `null` (dann gilt der feste Ausschnitt).
 */
function normalizeCropKeys(keys: readonly CropKey[] | undefined, w: number, h: number) {
  if (!Array.isArray(keys)) return null
  const round = (v: number) => Math.round(v * 10000) / 10000
  const out: CropKey[] = []
  for (const k of keys) {
    if (!k || ![k.at, k.x, k.y].every((v) => Number.isFinite(v))) continue
    const at = Math.max(0, Math.round(k.at))
    if (out.length > 0 && at <= out[out.length - 1].at) continue
    out.push({
      at,
      x: round(Math.min(1 - w, Math.max(0, k.x))),
      y: round(Math.min(1 - h, Math.max(0, k.y))),
    })
    if (out.length === MAX_CROP_KEYS) break
  }
  if (out.length < 2) return null
  if (out.every((k) => k.x === out[0].x && k.y === out[0].y)) return null
  return out
}

/** Farbkorrektur in gültige Grenzen bringen; alles auf 0 (oder Ungültiges) ergibt `null`. */
export function normalizeColor(color: ClipColor | null | undefined): ClipColor | null {
  if (!color) return null
  const { brightness, contrast, saturation } = color
  if (![brightness, contrast, saturation].every((v) => Number.isFinite(v))) return null
  const part = (v: number) => Math.round(Math.min(1, Math.max(-1, v)) * 100) / 100 || 0
  const next = {
    brightness: part(brightness),
    contrast: part(contrast),
    saturation: part(saturation),
  }
  if (next.brightness === 0 && next.contrast === 0 && next.saturation === 0) return null
  return next
}

/**
 * Farbkorrektur eines Video-Clips: Helligkeit, Kontrast und Sättigung, je
 * −1 … 1. `null` oder alles auf 0 hebt sie auf.
 */
export function setClipColor(doc: TimelineDoc, clipId: string, color: ClipColor | null): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'video' && clip.kind !== 'still') return fail('kind-mismatch')
  const next = normalizeColor(color)
  const before = normalizeColor(clip.color)
  if (
    (next === null && before === null) ||
    (next !== null &&
      before !== null &&
      next.brightness === before.brightness &&
      next.contrast === before.contrast &&
      next.saturation === before.saturation)
  ) {
    return ok(doc)
  }
  const changed: Clip = { ...clip }
  if (next) changed.color = next
  else delete changed.color
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/**
 * Lage in gültige Grenzen bringen; volle Größe und Deckkraft ohne Keyframes
 * (oder Ungültiges) ergibt `null`. Keyframes werden sortiert, je Zeit bleibt
 * der letzte, fehlende Deckkraft kommt vom Clip; mit Keyframes trägt die Lage
 * die Werte des ersten.
 */
export function normalizeLayout(layout: ClipLayout | null | undefined): ClipLayout | null {
  if (!layout) return null
  const { x, y, scale, opacity } = layout
  if (![x, y, scale, opacity].every((v) => Number.isFinite(v))) return null
  const round = (v: number) => Math.round(v * 10000) / 10000
  const unit = (v: number) => round(Math.min(1, Math.max(0, v)))
  const free = layout.free === true
  const pos = free
    ? (v: number) => round(Math.min(LAYOUT_POS_MAX, Math.max(LAYOUT_POS_MIN, v)))
    : unit
  const size = (v: number) => round(Math.min(1, Math.max(MIN_LAYOUT_SCALE, v)))
  const o = unit(opacity)
  const byTime = new Map<Time, LayoutKey>()
  for (const k of Array.isArray(layout.keys) ? layout.keys : []) {
    if (!k || !isTime(k.at) || ![k.x, k.y, k.scale].every((v) => Number.isFinite(v))) continue
    byTime.set(k.at, {
      at: k.at,
      x: pos(k.x),
      y: pos(k.y),
      scale: size(k.scale),
      opacity: typeof k.opacity === 'number' && Number.isFinite(k.opacity) ? unit(k.opacity) : o,
    })
  }
  const keys = [...byTime.values()].sort((a, b) => a.at - b.at).slice(0, MAX_LAYOUT_KEYS)
  if (keys.length > 0) {
    const first = keys[0]
    return {
      x: first.x,
      y: first.y,
      scale: first.scale,
      opacity: first.opacity ?? o,
      keys,
      ...(layout.ease === 'smooth' ? { ease: 'smooth' as const } : {}),
      ...(free ? { free: true as const } : {}),
    }
  }
  const s = size(scale)
  const px = pos(x)
  const py = pos(y)
  // Volle Größe, mittig und deckend ist dasselbe wie keine Lage. Früher ließ
  // sich ein Clip in voller Größe nicht verschieben: Ohne `free` zählt die Mitte dort nicht.
  if (s === 1 && o === 1 && (!free || (px === 0.5 && py === 0.5))) return null
  return { x: px, y: py, scale: s, opacity: o, ...(free ? { free: true as const } : {}) }
}

/**
 * Lage eines Video-Clips im Bild (Bild-in-Bild): Größe, Mitte und Deckkraft.
 * `null` oder volle Größe mit voller Deckkraft hebt sie auf.
 */
export function setClipLayout(
  doc: TimelineDoc,
  clipId: string,
  layout: ClipLayout | null,
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'video' && clip.kind !== 'still') return fail('kind-mismatch')
  const next = normalizeLayout(layout)
  const before = normalizeLayout(clip.layout)
  // Normalisiert haben beide dieselbe Feldfolge: Textvergleich genügt.
  if (JSON.stringify(next) === JSON.stringify(before)) return ok(doc)
  const changed: Clip = { ...clip }
  if (next) changed.layout = next
  else delete changed.layout
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/**
 * Zuschnitt eines Video-Clips (Anteile der Quelle). `null` oder das ganze Bild
 * hebt ihn auf. Das zugeschnittene Bild wird wie jedes Video ins Projektformat
 * eingepasst.
 */
export function setClipCrop(doc: TimelineDoc, clipId: string, crop: ClipCrop | null): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'video' && clip.kind !== 'still') return fail('kind-mismatch')
  const next = normalizeCrop(crop)
  const before = normalizeCrop(clip.crop)
  if (
    (next === null && before === null) ||
    (next !== null &&
      before !== null &&
      next.x === before.x &&
      next.y === before.y &&
      next.width === before.width &&
      next.height === before.height &&
      JSON.stringify(next.keys ?? null) === JSON.stringify(before.keys ?? null))
  ) {
    return ok(doc)
  }
  const changed: Clip = { ...clip }
  if (next) changed.crop = next
  else delete changed.crop
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/**
 * Übergang am Anfang eines Video-Clips setzen; `null` hebt ihn auf. Die Dauer
 * wird auf den erlaubten Bereich begrenzt; ohne `duration` bleibt die
 * bisherige (sonst 1 s).
 */
export function setClipTransition(
  doc: TimelineDoc,
  clipId: string,
  transition: { preset: ClipTransitionPreset; duration?: Time } | null,
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'video' && clip.kind !== 'still') return fail('kind-mismatch')
  const before = clip.transitionIn
  const changed: Clip = { ...clip }
  if (transition === null) {
    if (!before) return ok(doc)
    delete changed.transitionIn
  } else {
    if (!(CLIP_TRANSITIONS as readonly string[]).includes(transition.preset))
      return fail('invalid-settings')
    const wanted = transition.duration ?? before?.duration ?? MICROS_PER_SECOND
    if (!Number.isFinite(wanted)) return fail('invalid-time')
    const duration = Math.min(MAX_TRANSITION, Math.max(MIN_TRANSITION, Math.round(wanted)))
    if (before && before.preset === transition.preset && before.duration === duration)
      return ok(doc)
    changed.transitionIn = { preset: transition.preset, duration }
  }
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/**
 * Bild am Ende eines Video-Clips ausblenden; `null` hebt es auf. Die Dauer
 * wird auf den erlaubten Bereich begrenzt; ohne `duration` bleibt die
 * bisherige (sonst 1 s).
 */
export function setClipFadeOut(
  doc: TimelineDoc,
  clipId: string,
  fade: { duration?: Time } | null,
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'video' && clip.kind !== 'still') return fail('kind-mismatch')
  const before = clip.fadeOut
  const changed: Clip = { ...clip }
  if (fade === null) {
    if (!before) return ok(doc)
    delete changed.fadeOut
  } else {
    const wanted = fade.duration ?? before?.duration ?? MICROS_PER_SECOND
    if (!Number.isFinite(wanted)) return fail('invalid-time')
    const duration = Math.min(MAX_TRANSITION, Math.max(MIN_TRANSITION, Math.round(wanted)))
    if (before && before.duration === duration) return ok(doc)
    changed.fadeOut = { duration }
  }
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/**
 * Letztes Bild eines Video-Clips halten, bis der nächste Clip derselben Spur
 * beginnt: Die Lücke dazwischen zeigt dann ein Standbild statt des Hintergrunds.
 */
export function setClipHold(doc: TimelineDoc, clipId: string, hold: boolean): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'video' && clip.kind !== 'still') return fail('kind-mismatch')
  if ((clip.hold === true) === hold) return ok(doc)
  const changed: Clip = { ...clip }
  if (hold) changed.hold = true
  else delete changed.hold
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/** Längste Ton-Blende, die sich einstellen lässt. */
export const MAX_CLIP_FADE: Time = 10 * MICROS_PER_SECOND

/**
 * Ton eines Clips am Anfang (`in`) oder Ende (`out`) ein- bzw. ausblenden.
 * Dauer 0 oder `null` hebt die Blende auf. Beide Blenden zusammen sind
 * höchstens so lang wie der Clip; ohne `curve` bleibt die bisherige Kurve
 * (sonst linear).
 */
export function setClipFade(
  doc: TimelineDoc,
  clipId: string,
  side: 'in' | 'out',
  fade: { duration: Time; curve?: FadeCurve } | null,
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'audio') return fail('kind-mismatch')
  const key = side === 'in' ? 'fadeIn' : 'fadeOut'
  const before = clip[key]
  const other = (side === 'in' ? clip.fadeOut : clip.fadeIn)?.duration ?? 0
  let next: ClipFade | undefined
  if (fade) {
    if (!Number.isFinite(fade.duration)) return fail('invalid-settings')
    if (fade.curve !== undefined && !isFadeCurve(fade.curve)) return fail('invalid-settings')
    const room = Math.max(0, Math.min(MAX_CLIP_FADE, clip.duration - other))
    const duration = Math.round(Math.min(room, Math.max(0, fade.duration)))
    if (duration > 0) next = { duration, curve: fade.curve ?? before?.curve ?? 'tri' }
  }
  if (next?.duration === before?.duration && next?.curve === before?.curve) return ok(doc)
  const changed: Clip = { ...clip }
  if (next) changed[key] = next
  else delete changed[key]
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/** Lautstärke eines Ton-Clips (0 = stumm, 1 = unverändert, höchstens `MAX_CLIP_GAIN`). */
export function setClipGain(doc: TimelineDoc, clipId: string, gain: number): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'audio') return fail('kind-mismatch')
  if (!Number.isFinite(gain)) return fail('invalid-settings')
  const next = Math.min(MAX_CLIP_GAIN, Math.max(0, gain))
  if (next === clip.gain) return ok(doc)
  const clips = loc.track.clips.map((c) => (c.id === clipId ? { ...clip, gain: next } : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}

/**
 * Punkte einer Lautstärke-Kurve bereinigen: sortiert, Werte begrenzt und auf
 * ganze Prozent gerundet, je Zeit nur ein Punkt (der letzte gewinnt).
 * `null`, wenn kein gültiger Punkt übrig bleibt.
 */
export function normalizeEnvelope(
  points: readonly VolumePoint[] | null | undefined,
): VolumePoint[] | null {
  if (!points) return null
  const byTime = new Map<Time, number>()
  for (const p of points) {
    if (!p || !Number.isFinite(p.at) || !Number.isFinite(p.gain)) continue
    const at = Math.max(0, Math.round(p.at))
    byTime.set(at, Math.round(Math.min(MAX_CLIP_GAIN, Math.max(0, p.gain)) * 100) / 100)
  }
  const out = [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([at, gain]) => ({ at, gain }))
  return out.length > 0 ? out.slice(0, MAX_ENVELOPE_POINTS) : null
}

/** Lautstärke-Kurve eines Ton-Clips setzen; `null` oder keine Punkte hebt sie auf. */
export function setClipEnvelope(
  doc: TimelineDoc,
  clipId: string,
  points: readonly VolumePoint[] | null,
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.locked) return fail('track-locked')
  const clip = loc.clip
  if (clip.kind !== 'audio') return fail('kind-mismatch')
  if (points && points.length > MAX_ENVELOPE_POINTS) return fail('too-many')
  const next = normalizeEnvelope(points)
  const before = clip.envelope ?? null
  if (JSON.stringify(next) === JSON.stringify(before)) return ok(doc)
  const changed: Clip = { ...clip }
  if (next) changed.envelope = next
  else delete changed.envelope
  const clips = loc.track.clips.map((c) => (c.id === clipId ? changed : c))
  return ok(withClips(doc, loc.trackIndex, clips as Clip[]))
}
