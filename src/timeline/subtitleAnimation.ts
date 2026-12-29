import {
  ANIM_SPEEDS,
  animParts,
  animPatch,
  IN_ANIMATIONS,
  OUT_ANIMATIONS,
  type AnimParts,
  type InAnimation,
  type OutAnimation,
} from '@/lib/textOverlay'
import type { TimelineDoc } from './model'

/** „Wie Vorlage“: Animation des Text-Standards bzw. des letzten Textes behalten. */
export const KEEP_ANIMATION = 'keep'

/** Im KI-Assistenten gewählte Animation für neue Untertitel. */
export interface SubtitleAnimation {
  in: InAnimation | typeof KEEP_ANIMATION
  inSpeed: number
  out: OutAnimation | typeof KEEP_ANIMATION
  outSpeed: number
}

export const DEFAULT_SUBTITLE_ANIMATION: Readonly<SubtitleAnimation> = {
  in: KEEP_ANIMATION,
  inSpeed: 1,
  out: KEEP_ANIMATION,
  outSpeed: 1,
}

/** Hat diese Seite eine Bewegung, für die ein Tempo gilt? */
export const hasAnimSpeed = (a: string): boolean => a !== KEEP_ANIMATION && a !== 'none'

const pick = <T extends string>(list: readonly T[], v: unknown): T | typeof KEEP_ANIMATION =>
  (list as readonly unknown[]).includes(v) ? (v as T) : KEEP_ANIMATION
const speed = (v: unknown): number =>
  (ANIM_SPEEDS as readonly unknown[]).includes(v) ? (v as number) : 1

const STORAGE_KEY = 'videoCutter.subtitleAnimation'

/** Zuletzt gewählte Animation (Standard: wie Vorlage). */
export function loadSubtitleAnimation(): SubtitleAnimation {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown
    if (raw && typeof raw === 'object') {
      const d = raw as Record<string, unknown>
      return {
        in: pick(IN_ANIMATIONS, d.in),
        inSpeed: speed(d.inSpeed),
        out: pick(OUT_ANIMATIONS, d.out),
        outSpeed: speed(d.outSpeed),
      }
    }
  } catch {
    // Kein Speicher oder kaputter Eintrag: Vorgabe.
  }
  return { ...DEFAULT_SUBTITLE_ANIMATION }
}

export function saveSubtitleAnimation(choice: SubtitleAnimation): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(choice))
  } catch {
    // Ohne Speicher gilt die Wahl nur bis zum Neuladen.
  }
}

/** Gleiche Darstellung? Das Tempo zählt nur, wenn sich etwas bewegt. */
const same = (a: AnimParts, b: AnimParts): boolean =>
  a.in === b.in &&
  a.out === b.out &&
  (a.in === 'none' || a.inSpeed === b.inSpeed) &&
  (a.out === 'none' || a.outSpeed === b.outSpeed)

/**
 * Felder, die einem Text mit den Daten `data` die gewählte Animation geben.
 * Eine Seite mit „Wie Vorlage“ behält ihre Animation; leer = nichts zu ändern.
 */
export function subtitleAnimationPatch(
  data: Record<string, unknown>,
  choice: SubtitleAnimation,
): Record<string, unknown> {
  const cur = animParts(data)
  const next: AnimParts = { ...cur }
  if (choice.in !== KEEP_ANIMATION) {
    next.in = choice.in
    next.inSpeed = choice.inSpeed
  }
  if (choice.out !== KEEP_ANIMATION) {
    next.out = choice.out
    next.outSpeed = choice.outSpeed
  }
  return same(cur, next) ? {} : animPatch(next)
}

/** Änderungen für alle vorhandenen Texte, die abweichen (gesperrte Spuren bleiben). */
export function subtitleAnimationPatches(
  doc: TimelineDoc,
  choice: SubtitleAnimation,
): { id: string; patch: Record<string, unknown> }[] {
  const out: { id: string; patch: Record<string, unknown> }[] = []
  for (const track of doc.tracks) {
    if (track.kind !== 'overlay' || track.locked) continue
    for (const clip of track.clips) {
      if (clip.kind !== 'text') continue
      const patch = subtitleAnimationPatch(clip.data, choice)
      if (Object.keys(patch).length > 0) out.push({ id: clip.id, patch })
    }
  }
  return out
}
