import type { Time, TimelineDoc } from './model'

/**
 * Wort-für-Wort-Untertitel (Karaoke) am Text-Clip. Felder in `clip.data`:
 * - `karaoke` (boolean): eingeschaltet; fehlt = aus.
 * - `karaokeColor` (`#rrggbb`): Farbe des gesprochenen Wortes.
 * - `karaokeMode` (`word` | `fill`): nur das gesprochene Wort leuchtet, oder
 *   Gesprochenes bleibt farbig.
 * - `wordTimes` (µs ab Clip-Anfang, eine Zeit je Wort): aus der Spracherkennung.
 *   Passt sie nicht (mehr) zum Text, verteilt der Server die Wörter gleichmäßig.
 * Den Text zeichnet der Server (server/src/lib/textOverlay.ts `karaokeBody`).
 */

export const KARAOKE_MODES = ['word', 'fill'] as const
export type KaraokeMode = (typeof KARAOKE_MODES)[number]

/** Wie auf dem Server (karaoke.ts `DEFAULT_KARAOKE_COLOR`). */
export const DEFAULT_KARAOKE_COLOR = '#ffd400'

/** Einstellungen, die „Für alle Texte übernehmen“ weitergibt. */
export const KARAOKE_KEYS = ['karaoke', 'karaokeColor', 'karaokeMode'] as const

const HEX = /^#[0-9a-f]{6}$/i

/** Wörter eines Textes (gleiche Regel wie server/src/lib/karaoke.ts `textWords`). */
export function textWords(text: string): string[] {
  return text.match(/\S+/gu) ?? []
}

export interface KaraokeSettings {
  on: boolean
  color: string
  mode: KaraokeMode
}

/** Einstellungen eines Text-Clips (fehlende oder ungültige Felder = Vorgabe). */
export function karaokeOf(data: Record<string, unknown>): KaraokeSettings {
  const color =
    typeof data.karaokeColor === 'string' && HEX.test(data.karaokeColor)
      ? data.karaokeColor
      : DEFAULT_KARAOKE_COLOR
  const mode = (KARAOKE_MODES as readonly unknown[]).includes(data.karaokeMode)
    ? (data.karaokeMode as KaraokeMode)
    : 'word'
  return { on: data.karaoke === true, color, mode }
}

const STORAGE_KEY = 'videoCutter.karaoke'

/** Zuletzt im KI-Assistenten gewählte Einstellung (Standard: aus, Gelb, nur das Wort). */
export function loadKaraokeChoice(): KaraokeSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown
    if (raw && typeof raw === 'object') {
      const d = raw as Record<string, unknown>
      return karaokeOf({ karaoke: d.on, karaokeColor: d.color, karaokeMode: d.mode })
    }
  } catch {
    // Kein Speicher oder kaputter Eintrag: Vorgabe.
  }
  return karaokeOf({})
}

export function saveKaraokeChoice(s: KaraokeSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
  } catch {
    // Ohne Speicher gilt die Wahl nur bis zum Neuladen.
  }
}

/** Passen die gespeicherten Wortzeiten zum Text (je Wort eine Zeit)? */
export function hasWordTimes(data: Record<string, unknown>): boolean {
  const times = data.wordTimes
  const text = typeof data.text === 'string' ? data.text : ''
  return (
    Array.isArray(times) &&
    times.length > 0 &&
    times.length === textWords(text).length &&
    times.every((t) => typeof t === 'number' && Number.isFinite(t))
  )
}

/**
 * Wortzeiten für einen Text-Clip: `starts` in µs der Timeline, umgerechnet auf
 * den Clip-Anfang `clipStart` und in [0, `duration`] gehalten. `undefined`,
 * wenn die Anzahl nicht zu den Wörtern passt.
 */
export function wordTimesFor(
  text: string,
  starts: readonly Time[],
  clipStart: Time,
  duration: Time,
): Time[] | undefined {
  if (starts.length === 0 || starts.length !== textWords(text).length) return undefined
  let last = 0
  return starts.map((t) => (last = Math.max(last, Math.min(duration, Math.max(0, t - clipStart)))))
}

/**
 * Änderungen, die die Karaoke-Einstellungen `from` auf alle anderen Texte
 * übertragen (gesperrte Spuren bleiben). Wortzeiten bleiben je Text.
 */
export function karaokePatches(
  doc: TimelineDoc,
  from: KaraokeSettings,
): { id: string; patch: Record<string, unknown> }[] {
  const out: { id: string; patch: Record<string, unknown> }[] = []
  for (const track of doc.tracks) {
    if (track.kind !== 'overlay' || track.locked) continue
    for (const clip of track.clips) {
      if (clip.kind !== 'text') continue
      const cur = karaokeOf(clip.data)
      if (cur.on === from.on && (!from.on || (cur.color === from.color && cur.mode === from.mode)))
        continue
      out.push({
        id: clip.id,
        patch: from.on
          ? { karaoke: true, karaokeColor: from.color, karaokeMode: from.mode }
          : { karaoke: false },
      })
    }
  }
  return out
}

/**
 * Karaoke-Einstellungen für einen neuen Text bei `at`: die des zeitlich
 * nächsten Textes, wenn der die Hervorhebung nutzt. So bekommt ein von Hand
 * nachgetragener Untertitel dieselbe Hervorhebung wie seine Nachbarn (ohne
 * Wortzeiten verteilt der Server die Wörter gleichmäßig). Sonst leer.
 */
export function inheritedKaraoke(doc: TimelineDoc, at: Time): Record<string, unknown> {
  let best: { data: Record<string, unknown>; distance: number } | null = null
  for (const track of doc.tracks) {
    if (track.kind !== 'overlay') continue
    for (const clip of track.clips) {
      if (clip.kind !== 'text') continue
      const end = clip.start + clip.duration
      const distance = at < clip.start ? clip.start - at : at > end ? at - end : 0
      if (!best || distance < best.distance) best = { data: clip.data, distance }
    }
  }
  if (!best) return {}
  const k = karaokeOf(best.data)
  return k.on ? { karaoke: true, karaokeColor: k.color, karaokeMode: k.mode } : {}
}
