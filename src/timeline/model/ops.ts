/**
 * Befehle auf dem Timeline-Dokument. Alle Funktionen sind rein: Sie verändern
 * ihre Eingabe nie, sondern liefern ein neues Dokument oder einen Ablehnungsgrund.
 */
import { isTime, MAX_SPEED, MICROS_PER_SECOND, MIN_CLIP_DURATION, MIN_SPEED } from './time'
import {
  CLIP_TRANSITIONS,
  FADE_CURVES,
  type ClipColor,
  type ClipLayout,
  type LayoutKey,
  type ClipTransitionPreset,
  TIMELINE_DOC_VERSION,
  type AssetId,
  type AssetRef,
  type AudioClip,
  type Clip,
  type ClipCrop,
  type CropKey,
  type ClipFade,
  type ClipKind,
  type FadeCurve,
  MARKER_EFFECTS,
  type Marker,
  type MarkerEffect,
  type MarkerEffectKind,
  type OpError,
  type OpResult,
  type OverlayClip,
  type Time,
  type TimelineDoc,
  type TimelineSettings,
  type Track,
  type TrackKind,
  type VolumePoint,
} from './types'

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

const ok = (doc: TimelineDoc): OpResult => ({ ok: true, doc })
const fail = (error: OpError): OpResult => ({ ok: false, error })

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
function linkedClips(doc: TimelineDoc, loc: ClipLocation, linked: boolean): ClipLocation[] {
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

function hasId(doc: TimelineDoc, id: string): boolean {
  return (
    doc.tracks.some((t) => t.id === id || t.clips.some((c) => c.id === id)) ||
    doc.markers.some((m) => m.id === id)
  )
}

function overlaps(clips: readonly Clip[], start: Time, end: Time): boolean {
  return clips.some((c) => c.start < end && start < clipEnd(c))
}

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
function freePartners(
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

/** Hat der Clip eine begrenzte Quelle (Video/Audio)? Bilder sind beliebig lang. */
function sourceLimit(doc: TimelineDoc, clip: Clip): Time | null {
  if (clip.kind !== 'video' && clip.kind !== 'audio') return null
  return doc.assets[clip.asset]?.duration ?? null
}

/** Verbrauchte Quell-Länge für eine Timeline-Dauer bei gegebenem Tempo. */
function sourceSpan(duration: Time, speed: number): Time {
  return Math.round(duration * speed)
}

/** Prüft einen Clip für sich (Zeiten, Tempo, Quelle) – ohne Nachbarn. */
function checkClip(doc: TimelineDoc, clip: Clip): OpError | null {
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

function isFadeCurve(v: unknown): v is FadeCurve {
  return typeof v === 'string' && (FADE_CURVES as readonly string[]).includes(v)
}

/**
 * Keyframes und Wortzeiten eines Ebenen-Clips (`data.keys`, `data.wordTimes`,
 * Zeit ab Clip-Anfang) um `delta` verschieben: Beim Kürzen vorn und beim Teilen bleiben sie so an ihrer Stelle
 * auf der Timeline.
 */
function shiftDataKeys<T extends Clip>(clip: T, delta: Time, words = true): T {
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
function rescaleWordTimes<T extends Clip>(next: T, before: Clip): T {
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
function splitKaraokeText(left: Clip, right: Clip): [Clip, Clip] {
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

function byStart(a: Clip, b: Clip): number {
  return a.start - b.start
}

/** Neues Dokument mit ersetzten Clips einer Spur (nach Beginn sortiert). */
function withClips(doc: TimelineDoc, trackIndex: number, clips: Clip[]): TimelineDoc {
  const tracks = doc.tracks.slice()
  tracks[trackIndex] = { ...tracks[trackIndex], clips: clips.slice().sort(byStart) } as Track
  return { ...doc, tracks }
}

// --- Medien ----------------------------------------------------------------

/** Medium anmelden bzw. dessen Metadaten aktualisieren. */
export function putAsset(doc: TimelineDoc, asset: AssetRef): TimelineDoc {
  return { ...doc, assets: { ...doc.assets, [asset.id]: asset } }
}

/**
 * Wird das Medium von einem Clip verwendet? Bilder der Medienliste nennen
 * Bild-Clips (Grafiken der Art `image`) in `data.image`.
 */
export function assetInUse(doc: TimelineDoc, assetId: string): boolean {
  return doc.tracks.some((t) =>
    t.clips.some(
      (c) =>
        ('asset' in c && c.asset === assetId) ||
        (c.kind === 'graphic' && c.data.kind === 'image' && c.data.image === assetId),
    ),
  )
}

/** Medium abmelden; abgelehnt, solange ein Clip es verwendet. */
export function removeAsset(doc: TimelineDoc, assetId: string): OpResult {
  if (!doc.assets[assetId]) return fail('asset-not-found')
  if (assetInUse(doc, assetId)) return fail('asset-in-use')
  const assets = { ...doc.assets }
  delete assets[assetId]
  return ok({ ...doc, assets })
}

// --- Spuren ----------------------------------------------------------------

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

// --- Clips -----------------------------------------------------------------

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

/** Größte Lautstärke eines Ton-Clips (2 = doppelt so laut). */
export const MAX_CLIP_GAIN = 2

/**
 * Marker beim Nachrücken mitnehmen: Marker ab `from` wandern um `shift` (µs,
 * negativ = nach vorn). Marker im geschlossenen Bereich davor landen an dessen
 * Anfang. Treffen dabei zwei Marker dieselbe Zeit, bleibt der mit Namen, sonst
 * der frühere.
 */
function shiftMarkers(doc: TimelineDoc, from: Time, shift: Time): TimelineDoc {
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

/** Kleinste Größe eines Clips im Bild (Anteil des Projektformats). */
export const MIN_LAYOUT_SCALE = 0.05

/** Grenzen der Mitte einer freien Lage: Das Bild kann ganz aus dem Format geschoben werden. */
export const LAYOUT_POS_MIN = -0.5
export const LAYOUT_POS_MAX = 1.5

/** Höchstzahl der Keyframes einer Lage. */
export const MAX_LAYOUT_KEYS = 32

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

/** Kürzester und längster Übergang (Gesamtdauer). */
export const MIN_TRANSITION: Time = 100_000
export const MAX_TRANSITION: Time = 10 * MICROS_PER_SECOND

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

/** So viele Punkte kann eine Lautstärke-Kurve höchstens haben. */
export const MAX_ENVELOPE_POINTS = 32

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

// --- Zusammengesetzte Befehle ----------------------------------------------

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
  opts: { ids?: () => string } = {},
): OpResult {
  const asset = doc.assets[assetId]
  if (!asset) return fail('asset-not-found')
  if (asset.kind !== 'audio' || asset.duration === null) return fail('kind-mismatch')
  if (asset.duration < MIN_CLIP_DURATION) return fail('too-short')
  if (!isTime(at)) return fail('invalid-time')
  const ids = opts.ids ?? createId
  const end = at + asset.duration
  let next = doc
  let trackId = doc.tracks.find(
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
 */
export function insertMediaAt(
  doc: TimelineDoc,
  assetId: string,
  at: Time,
  opts: { ids?: () => string } = {},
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

// --- Kopieren und Duplizieren ------------------------------------------------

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
  opts: { ids?: () => string; copied?: (from: string, to: string) => void } = {},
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
    if (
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
  opts: { ids?: () => string; copied?: (from: string, to: string) => void } = {},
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
  opts: { ids?: () => string; copied?: (from: string, to: string) => void } = {},
): OpResult {
  if (!isTime(at)) return fail('invalid-time')
  if (copies.length === 0) return fail('clip-not-found')
  return placeCopies(doc, copies, at - copySpan(copies).start, opts)
}

// --- Ersetzen ---------------------------------------------------------------

/**
 * Clip, der beim Ersetzen von `clipId` tatsächlich getauscht wird: Bei Bild und
 * Ton eines Videos (verknüpft) ist es immer das Bild, auch wenn der Ton
 * angeklickt wurde.
 */
export function replaceAnchor(doc: TimelineDoc, clipId: string): ClipLocation | null {
  const loc = findClip(doc, clipId)
  if (!loc) return null
  if (loc.clip.kind !== 'audio' || !loc.clip.linkGroup) return loc
  const asset = loc.clip.asset
  return (
    linkedClips(doc, loc, true).find(
      (m) => m.clip.kind === 'video' && m.clip.asset === asset && m.clip.start === loc.clip.start,
    ) ?? loc
  )
}

/** Platz ab `start` bis zum nächsten Clip der Spur (ohne die genannten Clips). */
function roomFrom(clips: readonly Clip[], start: Time, without: ReadonlySet<string>): Time {
  let room = Number.POSITIVE_INFINITY
  for (const c of clips)
    if (!without.has(c.id) && c.start >= start) room = Math.min(room, c.start - start)
  return room
}

/**
 * Clip an genau derselben Stelle (gleiche Spur, gleicher Beginn) durch ein
 * anderes Medium der Medienliste ersetzen. Der neue Clip übernimmt KEINE
 * Einstellungen des alten (Tempo, Zuschnitt, Lage, Farbe, Übergänge, Blenden,
 * Lautstärke, Kurve, Verknüpfung, Marker-Bindung …): Er beginnt am Anfang der
 * Quelle und ist so lang wie das neue Medium – höchstens bis zum nächsten Clip
 * der Spur, der nie überschrieben oder verschoben wird.
 * - Video (bzw. Bild eines Videos samt Ton): durch ein Video. Der eigene Ton des
 *   alten Videos geht mit; der des neuen kommt verknüpft auf dessen Ton-Spur,
 *   sonst auf die oberste freie Ton-Spur ohne Musik bzw. eine neue.
 * - Einzelner Ton-Clip: durch eine Tondatei.
 * Anderes lehnt der Befehl mit `kind-mismatch` ab.
 */
export function replaceWithMedia(
  doc: TimelineDoc,
  clipId: string,
  assetId: string,
  opts: { ids?: () => string } = {},
): OpResult {
  const anchor = replaceAnchor(doc, clipId)
  if (!anchor) return fail('clip-not-found')
  const asset = doc.assets[assetId]
  if (!asset) return fail('asset-not-found')
  if (asset.duration === null || asset.kind === 'image') return fail('kind-mismatch')
  const old = anchor.clip
  const onVideo = anchor.track.kind === 'video'
  if (onVideo ? asset.kind !== 'video' : anchor.track.kind !== 'audio' || asset.kind !== 'audio')
    return fail('kind-mismatch')
  if (asset.duration < MIN_CLIP_DURATION) return fail('too-short')

  // Weg kommen der Clip und – bei einem Video – sein eigener Ton.
  const removed = [anchor]
  if (onVideo && old.linkGroup && 'asset' in old)
    for (const m of linkedClips(doc, anchor, true))
      if (m.clip.kind === 'audio' && m.clip.asset === old.asset && m.clip.start === old.start)
        removed.push(m)
  if (removed.some((m) => m.track.locked)) return fail('track-locked')
  const removedIds = new Set(removed.map((m) => m.clip.id))

  const start = old.start
  const duration = Math.min(asset.duration, roomFrom(anchor.track.clips, start, removedIds))
  if (duration < MIN_CLIP_DURATION) return fail('overlap')
  const ids = opts.ids ?? createId

  let next = doc
  doc.tracks.forEach((track, i) => {
    if (track.clips.some((c) => removedIds.has(c.id)))
      next = withClips(next, i, track.clips.filter((c) => !removedIds.has(c.id)) as Clip[])
  })

  const base = { asset: assetId, start, duration, sourceIn: 0, speed: 1 }
  if (!onVideo)
    return insertClip(next, anchor.track.id, { ...base, id: ids(), kind: 'audio', gain: 1 })

  let audioTrackId: string | null = null
  if (asset.hasAudio) {
    const end = start + duration
    const fits = (t: Track) => t.kind === 'audio' && !t.locked && !overlaps(t.clips, start, end)
    const oldAudio = removed.find((m) => m.track.kind === 'audio')
    const own = oldAudio ? next.tracks.find((t) => t.id === oldAudio.track.id) : undefined
    const free = own && fits(own) ? own : next.tracks.find((t) => fits(t) && !isMusicTrack(next, t))
    if (free) audioTrackId = free.id
    else {
      audioTrackId = ids()
      const added = addTrack(
        next,
        { id: audioTrackId, kind: 'audio', name: nextTrackName(next, 'A') },
        next.tracks.length,
      )
      if (!added.ok) return added
      next = added.doc
    }
  }
  const linkGroup = audioTrackId ? ids() : undefined
  const video = insertClip(next, anchor.track.id, {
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
 * Element einer Ebene (Text, Form/Emoji, Bild) an genau derselben Stelle
 * (gleiche Ebene, gleicher Beginn, gleiche Länge) durch ein neues ersetzen.
 * Das neue bringt nur seine eigenen Daten mit (Standard der neuen Art), vom
 * alten bleibt nichts – auch keine Verknüpfung oder Marker-Bindung.
 */
export function replaceWithOverlay(
  doc: TimelineDoc,
  clipId: string,
  replacement: Pick<OverlayClip, 'kind' | 'data'> & { asset?: AssetId },
  opts: { id?: string } = {},
): OpResult {
  const loc = findClip(doc, clipId)
  if (!loc) return fail('clip-not-found')
  if (loc.track.kind !== 'overlay' || !trackAccepts('overlay', replacement.kind))
    return fail('kind-mismatch')
  if (loc.track.locked) return fail('track-locked')
  const clip: OverlayClip = {
    id: opts.id ?? createId(),
    kind: replacement.kind,
    start: loc.clip.start,
    duration: loc.clip.duration,
    data: replacement.data,
    ...(replacement.asset !== undefined ? { asset: replacement.asset } : {}),
  }
  const without = withClips(
    doc,
    loc.trackIndex,
    loc.track.clips.filter((c) => c.id !== clipId) as Clip[],
  )
  return insertClip(without, loc.track.id, clip)
}

// --- Marker -----------------------------------------------------------------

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
  marker: { id?: string; at: Time; label?: string; beat?: boolean },
): OpResult {
  if (!isTime(marker.at)) return fail('invalid-time')
  if (doc.markers.some((m) => m.at === marker.at)) return ok(doc)
  if (doc.markers.length >= MAX_MARKERS) return fail('too-many')
  const id = marker.id ?? createId()
  if (hasId(doc, id)) return fail('duplicate-id')
  const added: Marker = { id, at: marker.at, label: markerLabel(marker.label) }
  if (marker.beat) added.beat = true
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
    return next
  })
  return ok({ ...doc, markers })
}

/** Marker löschen; seine Clips bleiben liegen und sind danach nicht mehr gebunden. */
export function removeMarker(doc: TimelineDoc, markerId: string): OpResult {
  if (!doc.markers.some((m) => m.id === markerId)) return fail('marker-not-found')
  const unbound = setClipMarker(doc, markerClipIds(doc, markerId), undefined)
  return ok({ ...unbound, markers: unbound.markers.filter((m) => m.id !== markerId) })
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
 * Clips (samt verknüpften) gemeinsam um `delta` verschieben, jeder auf seiner
 * Spur. Abgelehnt, wenn eine Spur gesperrt ist, ein Clip vor 0 rutschen oder
 * auf einen nicht mitbewegten Clip stoßen würde.
 */
function shiftClips(doc: TimelineDoc, clipIds: readonly string[], delta: Time): OpResult {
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

// --- Zeitlich verschieben (Knopfleiste) ---------------------------------------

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

// --- Einrasten --------------------------------------------------------------

/** Mögliche Einrastpunkte: 0, Clip-Ränder, Marker und (optional) der Abspielkopf. */
export function snapPoints(
  doc: TimelineDoc,
  opts: { exclude?: readonly string[]; playhead?: Time } = {},
): Time[] {
  // `exclude` nimmt Clips und Marker aus (der gezogene Marker rastet nicht an sich selbst ein).
  const exclude = new Set(opts.exclude ?? [])
  const points = new Set<Time>([0])
  for (const t of doc.tracks)
    for (const c of t.clips) {
      if (exclude.has(c.id)) continue
      points.add(c.start)
      points.add(clipEnd(c))
    }
  for (const m of doc.markers) if (!exclude.has(m.id)) points.add(m.at)
  if (opts.playhead !== undefined && isTime(opts.playhead)) points.add(opts.playhead)
  return [...points].sort((a, b) => a - b)
}

/** Nächstgelegener Einrastpunkt innerhalb der Toleranz, sonst die Zeit selbst. */
export function snapTime(
  time: Time,
  points: readonly Time[],
  tolerance: Time,
): { time: Time; snapped: boolean } {
  let best: Time | null = null
  for (const p of points) {
    const d = Math.abs(p - time)
    if (d <= tolerance && (best === null || d < Math.abs(best - time))) best = p
  }
  return best === null ? { time, snapped: false } : { time: best, snapped: true }
}

// --- Prüfung ----------------------------------------------------------------

export interface DocIssue {
  error: OpError
  /** Betroffene Spur bzw. betroffener Clip. */
  id: string
}

/** Prüft die Regeln des Modells für ein ganzes Dokument (z. B. nach dem Laden). */
export function validateDoc(doc: TimelineDoc): DocIssue[] {
  const issues: DocIssue[] = []
  const seen = new Set<string>()
  const note = (id: string) => {
    if (seen.has(id)) issues.push({ error: 'duplicate-id', id })
    seen.add(id)
  }
  for (const m of doc.markers) {
    note(m.id)
    if (!isTime(m.at)) issues.push({ error: 'invalid-time', id: m.id })
  }
  for (const track of doc.tracks) {
    note(track.id)
    const sorted = (track.clips as Clip[]).slice().sort(byStart)
    sorted.forEach((clip, i) => {
      note(clip.id)
      if (!trackAccepts(track.kind, clip.kind)) issues.push({ error: 'kind-mismatch', id: clip.id })
      const error = checkClip(doc, clip)
      if (error) issues.push({ error, id: clip.id })
      if (i > 0 && clipEnd(sorted[i - 1]) > clip.start)
        issues.push({ error: 'overlap', id: clip.id })
    })
  }
  return issues
}
