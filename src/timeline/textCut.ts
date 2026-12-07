import { timeToSeconds, type AudioClip, type VideoClip } from './model'
import type { SourceRange } from './cutSuggestions'

/**
 * Schneiden über den Text: Das Transkript eines Clips als Wortliste; gestrichene
 * Wörter werden zu Bereichen der Quelle, die aus dem Clip herausgeschnitten
 * werden (über dieselbe Operation wie die Schnittvorschläge).
 */

/** Erkanntes Wort mit Zeiten (s der Quelle). */
export interface TimedWord {
  start: number
  end: number
  text: string
}

/** Wort des Transkripts im Feld; `index` zählt in der Wortliste des Mediums. */
export interface ClipWord extends TimedWord {
  index: number
}

/** Wörter, die ganz im verwendeten Teil der Quelle des Clips liegen. */
export function clipWords(clip: VideoClip | AudioClip, words: readonly TimedWord[]): ClipWord[] {
  const from = timeToSeconds(clip.sourceIn)
  const to = from + timeToSeconds(clip.duration) * clip.speed
  // Kleine Toleranz: Whisper-Zeiten liegen selten genau auf dem Schnitt.
  const eps = 0.05
  return words
    .map((w, index) => ({ ...w, index }))
    .filter((w) => w.start >= from - eps && w.end <= to + eps)
}

/**
 * Bereiche der Quelle für die gestrichenen Wörter. Aufeinanderfolgende
 * gestrichene Wörter werden ein Bereich. Er reicht vom Beginn des ersten bis
 * zum Beginn des nächsten stehenbleibenden Wortes (die Pause danach fällt mit
 * weg, die davor bleibt); nach dem letzten Wort bis zu dessen Ende.
 */
export function removedRanges(
  words: readonly ClipWord[],
  removed: ReadonlySet<number>,
): SourceRange[] {
  const out: SourceRange[] = []
  let i = 0
  while (i < words.length) {
    if (!removed.has(words[i].index)) {
      i++
      continue
    }
    let j = i
    while (j + 1 < words.length && removed.has(words[j + 1].index)) j++
    const start = words[i].start
    const end = j + 1 < words.length ? words[j + 1].start : words[j].end
    if (end > start) out.push({ start, end })
    i = j + 1
  }
  return out
}

/** Gesprochene Zeit (s), die mit den gestrichenen Wörtern wegfällt. */
export function removedSeconds(ranges: readonly SourceRange[]): number {
  return ranges.reduce((sum, r) => sum + (r.end - r.start), 0)
}
