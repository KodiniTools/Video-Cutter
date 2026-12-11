/**
 * Grundlagen der Befehle: Projektformat, neues Dokument, Suchen von Clips und
 * gemeinsame Hilfsfunktionen (Prüfen eines Clips, Überlappung, Verschieben).
 */
import { MAX_SPEED, MIN_CLIP_DURATION, MIN_SPEED, isTime } from '../time'
import {
  CLIP_TRANSITIONS,
  type Clip,
  type ClipKind,
  FADE_CURVES,
  type FadeCurve,
  type Marker,
  type OpError,
  type OpResult,
  type OverlayClip,
  TIMELINE_DOC_VERSION,
  type Time,
  type TimelineDoc,
  type TimelineSettings,
  type Track,
  type TrackKind,
} from '../types'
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

export const DEFAULT_SETTINGS: TimelineSettings = {
  width: 1920,
  height: 1080,
  fps: 30,
  background: '#000000',
  sampleRate: 48000,
}

/** Größte Seitenlänge eines Projekts in Pixel (wie auf dem Server). */
export const MAX_PROJECT_SIDE = 3840
export const MIN_PROJECT_SIDE = 16
export const MIN_FPS = 1
export const MAX_FPS = 60

/** Größte Gesamtlautstärke (Faktor, 2 = 200 %), wie auf dem Server. */
export const MAX_MASTER_VOLUME = 2

/** Gesamtlautstärke eines Projekts (fehlt = 1). */
export const masterVolume = (settings: TimelineSettings): number => settings.volume ?? 1

export type SettingsPatch = Partial<
  Pick<TimelineSettings, 'width' | 'height' | 'fps' | 'background' | 'volume'>
>

const validSide = (v: number) =>
  Number.isInteger(v) && v >= MIN_PROJECT_SIDE && v <= MAX_PROJECT_SIDE && v % 2 === 0

/**
 * Projektformat ändern (Größe, Bildrate, Hintergrund). Die Regeln entsprechen
 * der Prüfung auf dem Server: gerade Seitenlängen von 16 bis 3840 Pixel,
 * 1 bis 60 Bilder je Sekunde, Farbe als `#rrggbb`. Clips bleiben unverändert;
 * sie werden beim Rendern in das neue Format eingepasst.
 */
export function updateSettings(doc: TimelineDoc, patch: SettingsPatch): OpResult {
  const next = { ...doc.settings }
  if (patch.width !== undefined) next.width = patch.width
  if (patch.height !== undefined) next.height = patch.height
  if (patch.fps !== undefined) next.fps = patch.fps
  if (patch.background !== undefined) next.background = patch.background.toLowerCase()
  if (patch.volume !== undefined) {
    if (!Number.isFinite(patch.volume) || patch.volume < 0 || patch.volume > MAX_MASTER_VOLUME)
      return fail('invalid-settings')
    // 1 = unverändert: Feld weglassen, so bleiben Dokumente wie bisher.
    const v = Math.round(patch.volume * 1000) / 1000
    if (v === 1) delete next.volume
    else next.volume = v
  }
  if (
    !validSide(next.width) ||
    !validSide(next.height) ||
    !Number.isFinite(next.fps) ||
    next.fps < MIN_FPS ||
    next.fps > MAX_FPS ||
    !/^#[0-9a-f]{6}$/.test(next.background)
  )
    return fail('invalid-settings')
  const keys = new Set([...Object.keys(next), ...Object.keys(doc.settings)]) as Set<
    keyof TimelineSettings
  >
  const same = [...keys].every((k) => next[k] === doc.settings[k])
  // Nichts geändert: kein neuer Stand (und damit kein leerer Rückgängig-Schritt).
  return same ? ok(doc) : ok({ ...doc, settings: next })
}

/** Erzeugt eine neue, eindeutige ID. */
export function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID()
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function createDoc(settings: Partial<TimelineSettings> = {}): TimelineDoc {
  return {
    version: TIMELINE_DOC_VERSION,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    assets: {},
    tracks: [],
    markers: [],
  }
}

export const ok = (doc: TimelineDoc): OpResult => ({ ok: true, doc })
export const fail = (error: OpError): OpResult => ({ ok: false, error })

export function clipEnd(clip: Pick<Clip, 'start' | 'duration'>): Time {
  return clip.start + clip.duration
}

/** Ende des letzten Clips (Länge des Gesamtvideos). */
export function docDuration(doc: TimelineDoc): Time {
  let end = 0
  for (const t of doc.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c))
  return end
}

const TRACK_CLIP_KINDS: Record<TrackKind, readonly ClipKind[]> = {
  video: ['video', 'still'],
  audio: ['audio'],
  overlay: ['text', 'graphic', 'image'],
}

/** Darf ein Clip dieser Art auf eine Spur dieser Art? */
export function trackAccepts(trackKind: TrackKind, clipKind: ClipKind): boolean {
  return TRACK_CLIP_KINDS[trackKind].includes(clipKind)
}

export interface ClipLocation {
  track: Track
  trackIndex: number
  clip: Clip
}

export function findClip(doc: TimelineDoc, clipId: string): ClipLocation | null {
  for (let trackIndex = 0; trackIndex < doc.tracks.length; trackIndex++) {
    const track = doc.tracks[trackIndex]
    const clip = track.clips.find((c) => c.id === clipId)
    if (clip) return { track, trackIndex, clip }
  }
  return null
}

/** Der Clip selbst plus alle Clips derselben Verknüpfungsgruppe. */
export function linkedClips(doc: TimelineDoc, loc: ClipLocation, linked: boolean): ClipLocation[] {
  const group = loc.clip.linkGroup
  if (!linked || !group) return [loc]
  const out: ClipLocation[] = []
  doc.tracks.forEach((track, trackIndex) => {
    for (const clip of track.clips)
      if (clip.linkGroup === group) out.push({ track, trackIndex, clip })
  })
  return out
}

/** IDs des Clips und aller mit ihm verknüpften Clips (leer, wenn es ihn nicht gibt). */
export function linkGroupIds(doc: TimelineDoc, clipId: string): string[] {
  const loc = findClip(doc, clipId)
  return loc ? linkedClips(doc, loc, true).map((m) => m.clip.id) : []
}

export function hasId(doc: TimelineDoc, id: string): boolean {
  return (
    doc.tracks.some((t) => t.id === id || t.clips.some((c) => c.id === id)) ||
    doc.markers.some((m) => m.id === id)
  )
}

export function overlaps(clips: readonly Clip[], start: Time, end: Time): boolean {
  return clips.some((c) => c.start < end && start < clipEnd(c))
}

/**
 * Die gewünschte Spur (z. B. die angeklickte „aktive“ Spur), wenn sie diese
 * Art hat, nicht gesperrt und im Bereich `start`–`end` frei ist; sonst `null`.
 */
export function preferredTrack(
  doc: TimelineDoc,
  trackId: string | null | undefined,
  kind: TrackKind,
  start: Time,
  end: Time,
): string | null {
  if (!trackId) return null
  const track = doc.tracks.find((t) => t.id === trackId)
  return track && track.kind === kind && !track.locked && !overlaps(track.clips, start, end)
    ? track.id
    : null
}

/** Hat der Clip eine begrenzte Quelle (Video/Audio)? Bilder sind beliebig lang. */
export function sourceLimit(doc: TimelineDoc, clip: Clip): Time | null {
  if (clip.kind !== 'video' && clip.kind !== 'audio') return null
  return doc.assets[clip.asset]?.duration ?? null
}

/** Verbrauchte Quell-Länge für eine Timeline-Dauer bei gegebenem Tempo. */
export function sourceSpan(duration: Time, speed: number): Time {
  return Math.round(duration * speed)
}

/** Prüft einen Clip für sich (Zeiten, Tempo, Quelle) – ohne Nachbarn. */
export function checkClip(doc: TimelineDoc, clip: Clip): OpError | null {
  if (!isTime(clip.start) || !isTime(clip.duration)) return 'invalid-time'
  if (clip.duration < MIN_CLIP_DURATION) return 'too-short'
  if (clip.kind === 'video' || clip.kind === 'still' || clip.kind === 'audio') {
    if (!doc.assets[clip.asset]) return 'asset-not-found'
    if (!isTime(clip.sourceIn)) return 'invalid-time'
    if (!(clip.speed >= MIN_SPEED && clip.speed <= MAX_SPEED)) return 'invalid-time'
    const limit = sourceLimit(doc, clip)
    if (limit !== null && clip.sourceIn + sourceSpan(clip.duration, clip.speed) > limit)
      return 'out-of-source'
  } else if (clip.asset !== undefined && !doc.assets[clip.asset]) {
    return 'asset-not-found'
  }
  if (
    (clip.kind === 'video' || clip.kind === 'still') &&
    clip.hold !== undefined &&
    typeof clip.hold !== 'boolean'
  )
    return 'invalid-settings'
  if ((clip.kind === 'video' || clip.kind === 'still') && clip.layout !== undefined) {
    const l = clip.layout
    const unit = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1
    if (!l || (l.free !== undefined && l.free !== true)) return 'invalid-settings'
    const pos = l.free
      ? (v: unknown) => typeof v === 'number' && v >= LAYOUT_POS_MIN && v <= LAYOUT_POS_MAX
      : unit
    if (!pos(l.x) || !pos(l.y) || !unit(l.opacity) || !unit(l.scale)) {
      return 'invalid-settings'
    }
    if (l.scale < MIN_LAYOUT_SCALE) return 'invalid-settings'
    if (l.ease !== undefined && l.ease !== 'smooth') return 'invalid-settings'
    if (l.keys !== undefined) {
      if (!Array.isArray(l.keys) || l.keys.length === 0 || l.keys.length > MAX_LAYOUT_KEYS)
        return 'invalid-settings'
      for (let i = 0; i < l.keys.length; i++) {
        const k = l.keys[i]
        if (!k || !isTime(k.at) || !pos(k.x) || !pos(k.y) || !unit(k.scale))
          return 'invalid-settings'
        if (k.scale < MIN_LAYOUT_SCALE) return 'invalid-settings'
        if (k.opacity !== undefined && !unit(k.opacity)) return 'invalid-settings'
        if (i > 0 && k.at <= l.keys[i - 1].at) return 'invalid-settings'
      }
    }
  }
  if ((clip.kind === 'video' || clip.kind === 'still') && clip.color !== undefined) {
    const c = clip.color
    const part = (v: unknown) => typeof v === 'number' && v >= -1 && v <= 1
    if (!c || !part(c.brightness) || !part(c.contrast) || !part(c.saturation)) {
      return 'invalid-settings'
    }
  }
  if ((clip.kind === 'video' || clip.kind === 'still') && clip.transitionIn !== undefined) {
    const t = clip.transitionIn
    if (
      !(CLIP_TRANSITIONS as readonly string[]).includes(t?.preset) ||
      !isTime(t.duration) ||
      t.duration < MIN_TRANSITION ||
      t.duration > MAX_TRANSITION
    )
      return 'invalid-settings'
  }
  if ((clip.kind === 'video' || clip.kind === 'still') && clip.fadeOut !== undefined) {
    const f = clip.fadeOut
    if (!f || !isTime(f.duration) || f.duration < MIN_TRANSITION || f.duration > MAX_TRANSITION)
      return 'invalid-settings'
  }
  if (clip.kind === 'audio') {
    for (const fade of [clip.fadeIn, clip.fadeOut]) {
      if (fade === undefined) continue
      if (!isTime(fade.duration) || fade.duration <= 0 || !isFadeCurve(fade.curve))
        return 'invalid-settings'
    }
    if (clip.envelope !== undefined) {
      const e = clip.envelope
      if (!Array.isArray(e) || e.length === 0 || e.length > MAX_ENVELOPE_POINTS)
        return 'invalid-settings'
      for (let i = 0; i < e.length; i++) {
        const p = e[i]
        if (!p || !isTime(p.at) || !(p.gain >= 0 && p.gain <= MAX_CLIP_GAIN))
          return 'invalid-settings'
        if (i > 0 && p.at <= e[i - 1].at) return 'invalid-settings'
      }
    }
  }
  return null
}

export function isFadeCurve(v: unknown): v is FadeCurve {
  return typeof v === 'string' && (FADE_CURVES as readonly string[]).includes(v)
}

/**
 * Keyframes und Wortzeiten eines Ebenen-Clips (`data.keys`, `data.wordTimes`,
 * Zeit ab Clip-Anfang) um `delta` verschieben: Beim Kürzen vorn und beim Teilen bleiben sie so an ihrer Stelle
 * auf der Timeline.
 */
export function shiftDataKeys<T extends Clip>(clip: T, delta: Time, words = true): T {
  if (!('data' in clip) || delta === 0) return clip
  const data = { ...clip.data }
  if (Array.isArray(data.keys)) {
    data.keys = (data.keys as unknown[]).map((k) => {
      const at = (k as { at?: unknown } | null)?.at
      return typeof at === 'number' ? { ...(k as object), at: at + delta } : k
    })
  }
  // Wortzeiten (Karaoke) zählen ebenfalls ab Clip-Anfang. Negativ = vor dem
  // Anfang schon gesprochen (bleibt erhalten, falls der Clip wieder länger wird).
  if (words && Array.isArray(data.wordTimes)) {
    data.wordTimes = (data.wordTimes as unknown[]).map((t) =>
      typeof t === 'number' ? t + delta : t,
    )
  }
  if (data.keys === clip.data.keys && data.wordTimes === clip.data.wordTimes) return clip
  return { ...clip, data }
}

/** Wortzeiten (Karaoke) eines Text-Clips, wenn sie zum Text passen (je Wort eine Zeit). */
function validWordTimes(clip: Clip): { words: string[]; times: number[] } | null {
  if (clip.kind !== 'text') return null
  const times = clip.data.wordTimes
  const words = typeof clip.data.text === 'string' ? (clip.data.text.match(/\S+/gu) ?? []) : []
  if (!Array.isArray(times) || times.length === 0 || times.length !== words.length) return null
  if (!times.every((t) => typeof t === 'number' && Number.isFinite(t))) return null
  return { words, times: times as number[] }
}

/**
 * Wortzeiten nach einer Längenänderung. Liegen alle Wörter weiter im
 * sichtbaren Bereich, bleiben sie an ihrer Stelle auf der Timeline. Fiele ein
 * Wort heraus (es würde nie mehr hervorgehoben), verteilen sich die Wörter im
 * gleichen Verhältnis über die neue Dauer: Wer einen Untertitel von Hand an
 * den Gesang anpasst, bestimmt die Zeit über die Länge des Clips.
 */
export function rescaleWordTimes<T extends Clip>(next: T, before: Clip): T {
  if (next.kind !== 'text' || before.kind !== 'text') return next
  const times = before.data.wordTimes
  const now = next.data.wordTimes
  const old = before.duration
  if (!Array.isArray(times) || !Array.isArray(now) || old <= 0) return next
  const inside = (now as unknown[]).every(
    (t) => typeof t !== 'number' || (t >= 0 && t < next.duration),
  )
  if (inside) return next
  const f = next.duration / old
  const wordTimes = (times as unknown[]).map((t) =>
    typeof t === 'number' ? Math.round(Math.min(old, Math.max(0, t)) * f) : t,
  )
  return { ...next, data: { ...next.data, wordTimes } }
}

/**
 * Text-Clip mit Wort-für-Wort-Hervorhebung beim Teilen: Die Wörter, die vor
 * dem Schnitt gesprochen werden, bleiben im ersten Teil, die übrigen kommen
 * in den zweiten, jeweils mit ihren Zeiten. Geht das nicht (keine passenden
 * Zeiten, ein Teil bliebe leer), behalten beide Teile den ganzen Text und die
 * Wörter verteilen sich gleichmäßig (ohne `wordTimes`).
 */
export function splitKaraokeText(left: Clip, right: Clip): [Clip, Clip] {
  if (left.kind !== 'text' || right.kind !== 'text') return [left, right]
  if (!Array.isArray(left.data.wordTimes)) return [left, right]
  const valid = left.data.karaoke === true ? validWordTimes(left) : null
  const cut = left.duration
  const first = valid ? valid.times.filter((t) => t < cut).length : 0
  if (!valid || first === 0 || first === valid.words.length) {
    const strip = (c: OverlayClip): OverlayClip => {
      const data = { ...c.data }
      delete data.wordTimes
      return { ...c, data }
    }
    return [strip(left), strip(right)]
  }
  const part = (c: OverlayClip, from: number, to: number, shift: number): OverlayClip => {
    const data: Record<string, unknown> = {
      ...c.data,
      text: valid.words.slice(from, to).join(' '),
      wordTimes: valid.times.slice(from, to).map((t) => Math.max(0, t - shift)),
    }
    // Farben für Textteile zählen Zeichen des alten Textes und passen nicht mehr.
    delete data.colorSpans
    return { ...c, data }
  }
  return [part(left, 0, first, 0), part(right, first, valid.words.length, cut)]
}

export function byStart(a: Clip, b: Clip): number {
  return a.start - b.start
}

/** Neues Dokument mit ersetzten Clips einer Spur (nach Beginn sortiert). */
export function withClips(doc: TimelineDoc, trackIndex: number, clips: Clip[]): TimelineDoc {
  const tracks = doc.tracks.slice()
  tracks[trackIndex] = { ...tracks[trackIndex], clips: clips.slice().sort(byStart) } as Track
  return { ...doc, tracks }
}

/**
 * Marker beim Nachrücken mitnehmen: Marker ab `from` wandern um `shift` (µs,
 * negativ = nach vorn). Marker im geschlossenen Bereich davor landen an dessen
 * Anfang. Treffen dabei zwei Marker dieselbe Zeit, bleibt der mit Namen, sonst
 * der frühere.
 */
export function shiftMarkers(doc: TimelineDoc, from: Time, shift: Time): TimelineDoc {
  if (shift === 0 || doc.markers.length === 0) return doc
  const floor = Math.max(0, from + shift)
  const moved = doc.markers.map((m) => {
    const at = m.at >= from ? m.at + shift : shift < 0 ? Math.min(m.at, floor) : m.at
    return at === m.at ? m : { ...m, at }
  })
  if (moved.every((m, i) => m === doc.markers[i])) return doc
  const kept: Marker[] = []
  for (const m of moved) {
    const last = kept[kept.length - 1]
    if (!last || last.at !== m.at) kept.push(m)
    else if (!last.label && m.label) kept[kept.length - 1] = m
  }
  return { ...doc, markers: kept }
}

/**
 * Clips (samt verknüpften) gemeinsam um `delta` verschieben, jeder auf seiner
 * Spur. Abgelehnt, wenn eine Spur gesperrt ist, ein Clip vor 0 rutschen oder
 * auf einen nicht mitbewegten Clip stoßen würde.
 */
export function shiftClips(doc: TimelineDoc, clipIds: readonly string[], delta: Time): OpResult {
  if (delta === 0 || clipIds.length === 0) return ok(doc)
  const moving = new Set<string>()
  for (const id of clipIds) {
    const loc = findClip(doc, id)
    if (loc) for (const m of linkedClips(doc, loc, true)) moving.add(m.clip.id)
  }
  let next = doc
  for (let i = 0; i < doc.tracks.length; i++) {
    const track = doc.tracks[i]
    const clips = track.clips as Clip[]
    if (!clips.some((c) => moving.has(c.id))) continue
    if (track.locked) return fail('track-locked')
    const kept = clips.filter((c) => !moving.has(c.id))
    const lane = [...kept]
    for (const c of clips) {
      if (!moving.has(c.id)) continue
      const start = c.start + delta
      if (!isTime(start)) return fail('invalid-time')
      if (overlaps(kept, start, start + c.duration)) return fail('overlap')
      lane.push({ ...c, start })
    }
    next = withClips(next, i, lane)
  }
  return ok(next)
}
