/**
 * Grenzwerte für Clip-Eigenschaften (wie auf dem Server).
 */
import { MICROS_PER_SECOND } from '../time'
import { type Time } from '../types'

/** Größte Lautstärke eines Ton-Clips (2 = doppelt so laut). */
export const MAX_CLIP_GAIN = 2

/** Kleinste Größe eines Clips im Bild (Anteil des Projektformats). */
export const MIN_LAYOUT_SCALE = 0.05

/** Grenzen der Mitte einer freien Lage: Das Bild kann ganz aus dem Format geschoben werden. */
export const LAYOUT_POS_MIN = -0.5
export const LAYOUT_POS_MAX = 1.5

/** Höchstzahl der Keyframes einer Lage. */
export const MAX_LAYOUT_KEYS = 32

/** Kürzester und längster Übergang (Gesamtdauer). */
export const MIN_TRANSITION: Time = 100_000
export const MAX_TRANSITION: Time = 10 * MICROS_PER_SECOND

/** So viele Punkte kann eine Lautstärke-Kurve höchstens haben. */
export const MAX_ENVELOPE_POINTS = 32
