import {
  CLIP_TRANSITIONS,
  findClip,
  FADE_CURVES,
  MAX_CLIP_FADE,
  MAX_CLIP_GAIN,
  MAX_TRANSITION,
  MIN_TRANSITION,
  setClipColor,
  setClipFade,
  setClipFadeOut,
  setClipGain,
  setClipTransition,
  type AudioClip,
  type ClipColor,
  type ClipFade,
  type ClipFadeOut,
  type ClipTransition,
  type ClipTransitionPreset,
  type FadeCurve,
  type OpResult,
  type TimelineDoc,
  type VideoClip,
} from './model'

/**
 * Video-Standard des neuen Editors: ausgewählte Einstellungen eines Video-Clips
 * (Übergang am Anfang, Ausblenden am Ende, Farbe, Ton), die der Nutzer als
 * Vorlage für alle Videos gespeichert hat. Jeder Teil ist wahlweise dabei; ein
 * fehlender Teil (`undefined`) lässt die Clips in diesem Punkt unberührt.
 * `null` bei einem gewählten Teil heißt „aus“ (z. B. kein Übergang).
 */
export interface ClipDefault {
  transition?: ClipTransition | null
  fadeOut?: ClipFadeOut | null
  color?: ClipColor | null
  /** Eigener Ton des Videos (verknüpfter Ton-Clip): Lautstärke und Blenden. */
  audio?: ClipDefaultAudio
}

export interface ClipDefaultAudio {
  gain: number
  fadeIn: ClipFade | null
  fadeOut: ClipFade | null
}

export const CLIP_DEFAULT_PARTS = ['transition', 'fadeOut', 'color', 'audio'] as const
export type ClipDefaultPart = (typeof CLIP_DEFAULT_PARTS)[number]

const isVideo = (c: { kind: string }): c is VideoClip => c.kind === 'video' || c.kind === 'still'

/** Ton-Clip, der zum Video gehört (gleiche Verknüpfung), sonst `null`. */
export function linkedAudio(doc: TimelineDoc, video: VideoClip): AudioClip | null {
  if (!video.linkGroup) return null
  for (const track of doc.tracks) {
    for (const c of track.clips) {
      if (c.kind === 'audio' && c.linkGroup === video.linkGroup) return c
    }
  }
  return null
}

/** Die gewählten Teile eines Video-Clips als Standard; `null` = nichts gewählt. */
export function clipDefaultFrom(
  doc: TimelineDoc,
  video: VideoClip,
  parts: readonly ClipDefaultPart[],
): ClipDefault | null {
  const def: ClipDefault = {}
  if (parts.includes('transition')) {
    def.transition = video.transitionIn ? { ...video.transitionIn } : null
  }
  if (parts.includes('fadeOut')) def.fadeOut = video.fadeOut ? { ...video.fadeOut } : null
  if (parts.includes('color')) def.color = video.color ? { ...video.color } : null
  if (parts.includes('audio')) {
    const audio = linkedAudio(doc, video)
    if (audio) {
      def.audio = {
        gain: audio.gain,
        fadeIn: audio.fadeIn ? { ...audio.fadeIn } : null,
        fadeOut: audio.fadeOut ? { ...audio.fadeOut } : null,
      }
    }
  }
  return Object.keys(def).length > 0 ? def : null
}

/** Teile, die der Standard enthält (in fester Reihenfolge). */
export function clipDefaultParts(def: ClipDefault): ClipDefaultPart[] {
  return CLIP_DEFAULT_PARTS.filter((p) => def[p] !== undefined)
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
const isDuration = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const isUnitSigned = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1

function parseTransition(v: unknown): ClipTransition | null | undefined {
  if (v === null) return null
  if (!isObj(v)) return undefined
  if (!(CLIP_TRANSITIONS as readonly unknown[]).includes(v.preset)) return undefined
  if (!isDuration(v.duration, MIN_TRANSITION, MAX_TRANSITION)) return undefined
  return { preset: v.preset as ClipTransitionPreset, duration: v.duration }
}

function parseFadeOut(v: unknown): ClipFadeOut | null | undefined {
  if (v === null) return null
  if (!isObj(v) || !isDuration(v.duration, MIN_TRANSITION, MAX_TRANSITION)) return undefined
  return { duration: v.duration }
}

function parseColor(v: unknown): ClipColor | null | undefined {
  if (v === null) return null
  if (!isObj(v)) return undefined
  const { brightness, contrast, saturation } = v
  if (!isUnitSigned(brightness) || !isUnitSigned(contrast) || !isUnitSigned(saturation))
    return undefined
  return { brightness, contrast, saturation }
}

function parseFade(v: unknown): ClipFade | null | undefined {
  if (v === null) return null
  if (!isObj(v) || !isDuration(v.duration, 1, MAX_CLIP_FADE)) return undefined
  if (!(FADE_CURVES as readonly unknown[]).includes(v.curve)) return undefined
  return { duration: v.duration, curve: v.curve as FadeCurve }
}

function parseAudio(v: unknown): ClipDefaultAudio | undefined {
  if (!isObj(v)) return undefined
  const { gain } = v
  if (typeof gain !== 'number' || !(gain >= 0 && gain <= MAX_CLIP_GAIN)) return undefined
  const fadeIn = parseFade(v.fadeIn)
  const fadeOut = parseFade(v.fadeOut)
  if (fadeIn === undefined || fadeOut === undefined) return undefined
  return { gain, fadeIn, fadeOut }
}

/**
 * Liest einen gespeicherten Standard. Ist ein enthaltener Teil unbrauchbar,
 * gibt es keinen Standard (`null`) – lieber keiner als ein halber.
 */
export function parseClipDefault(raw: unknown): ClipDefault | null {
  if (!isObj(raw)) return null
  const def: ClipDefault = {}
  if ('transition' in raw) {
    const v = parseTransition(raw.transition)
    if (v === undefined) return null
    def.transition = v
  }
  if ('fadeOut' in raw) {
    const v = parseFadeOut(raw.fadeOut)
    if (v === undefined) return null
    def.fadeOut = v
  }
  if ('color' in raw) {
    const v = parseColor(raw.color)
    if (v === undefined) return null
    def.color = v
  }
  if ('audio' in raw) {
    const v = parseAudio(raw.audio)
    if (!v) return null
    def.audio = v
  }
  return Object.keys(def).length > 0 ? def : null
}

/**
 * Standard auf einen Video-Clip (samt eigenem Ton, falls dessen Spur nicht
 * gesperrt ist) anwenden. Ändert sich nichts, kommt dasselbe Dokument zurück.
 */
function applyToClip(doc: TimelineDoc, video: VideoClip, def: ClipDefault): TimelineDoc {
  let next = doc
  const step = (r: OpResult): void => {
    if (r.ok) next = r.doc
  }
  const id = video.id
  if (def.transition !== undefined) step(setClipTransition(next, id, def.transition))
  if (def.fadeOut !== undefined) step(setClipFadeOut(next, id, def.fadeOut))
  if (def.color !== undefined) step(setClipColor(next, id, def.color))
  const audio = def.audio ? linkedAudio(next, video) : null
  const audioLoc = audio ? findClip(next, audio.id) : null
  if (def.audio && audio && audioLoc && !audioLoc.track.locked) {
    const a = def.audio
    step(setClipGain(next, audio.id, a.gain))
    // Erst beide Blenden entfernen, damit die neuen nicht an der alten Gegenseite gekürzt werden.
    step(setClipFade(next, audio.id, 'in', null))
    step(setClipFade(next, audio.id, 'out', null))
    step(setClipFade(next, audio.id, 'in', a.fadeIn))
    step(setClipFade(next, audio.id, 'out', a.fadeOut))
  }
  return sameClips(doc, next, [id, audio?.id]) ? doc : next
}

function sameClips(a: TimelineDoc, b: TimelineDoc, ids: (string | undefined)[]): boolean {
  if (a === b) return true
  const pick = (d: TimelineDoc) =>
    ids.filter((x): x is string => !!x).map((id) => JSON.stringify(findClip(d, id)?.clip))
  return pick(a).join('|') === pick(b).join('|')
}

/**
 * Standard auf alle Video-Clips anwenden (oder nur auf `ids`). Clips auf
 * gesperrten Spuren bleiben, wie sie sind. `changed` zählt die geänderten
 * Video-Clips (ein Video samt eigenem Ton zählt einmal).
 */
export function applyClipDefault(
  doc: TimelineDoc,
  def: ClipDefault,
  ids?: ReadonlySet<string>,
): { doc: TimelineDoc; changed: number } {
  let next = doc
  let changed = 0
  for (const track of doc.tracks) {
    if (track.kind !== 'video' || track.locked) continue
    for (const clip of track.clips) {
      if (!isVideo(clip) || (ids && !ids.has(clip.id))) continue
      const r = applyToClip(next, clip, def)
      if (r !== next) {
        next = r
        changed++
      }
    }
  }
  return { doc: next, changed }
}

/** Anzahl der Video-Clips, die vom Standard abweichen. */
export function clipDefaultPending(doc: TimelineDoc, def: ClipDefault): number {
  return applyClipDefault(doc, def).changed
}

/** Entspricht der Video-Clip dem Standard? */
export function matchesClipDefault(doc: TimelineDoc, video: VideoClip, def: ClipDefault): boolean {
  return applyClipDefault(doc, def, new Set([video.id])).changed === 0
}
