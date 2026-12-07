/**
 * Wort-für-Wort-Untertitel (Karaoke): Zeiten, zu denen die Wörter eines
 * Textes gesprochen werden. Ein „Wort“ ist eine Folge von Zeichen ohne
 * Leerraum (Leerzeichen und Umbrüche trennen). Gleiche Regel im Browser:
 * src/timeline/karaoke.ts `textWords`.
 */

/** Darstellung: nur das gesprochene Wort leuchtet, oder Gesprochenes bleibt farbig. */
export const KARAOKE_MODES = ['word', 'fill'] as const
export type KaraokeMode = (typeof KARAOKE_MODES)[number]

/** Hervorhebungsfarbe, wenn keine angegeben ist (Gelb wie bei Reels/TikTok). */
export const DEFAULT_KARAOKE_COLOR = '#ffd400'

/** Wörter eines Textes in Reihenfolge. */
export function textWords(text: string): string[] {
  return text.match(/\S+/gu) ?? []
}

/**
 * Wort-Index je Zeichen (Codepunkte wie `Array.from`), −1 für Leerraum.
 * Zählt genauso wie `textWords`.
 */
export function wordIndexOfChars(chars: readonly string[]): number[] {
  let word = -1
  let inWord = false
  return chars.map((ch) => {
    if (/\s/u.test(ch)) {
      inWord = false
      return -1
    }
    if (!inWord) {
      word++
      inWord = true
    }
    return word
  })
}

/**
 * Beginn jedes Wortes (s ab Beginn des Textes). Passen die übergebenen Zeiten
 * zum Text (gleich viele Wörter), gelten sie, auf [0, `duration`] begrenzt und
 * nie rückwärts. Sonst (eigener Text, Text geändert, übersetzt) werden die
 * Wörter nach ihrer Länge gleichmäßig über die Einblendung verteilt.
 */
export function wordStarts(text: string, times: unknown, duration: number): number[] {
  const words = textWords(text)
  if (words.length === 0) return []
  const dur = Number.isFinite(duration) && duration > 0 ? duration : 0
  if (
    Array.isArray(times) &&
    times.length === words.length &&
    times.every((t) => typeof t === 'number' && Number.isFinite(t))
  ) {
    let last = 0
    return (times as number[]).map((t) => (last = Math.max(last, Math.min(dur, Math.max(0, t)))))
  }
  return evenStarts(words, dur)
}

/** Wörter nach Zeichenzahl über `duration` verteilt (das erste beginnt bei 0). */
export function evenStarts(words: readonly string[], duration: number): number[] {
  const weights = words.map((w) => Array.from(w).length + 1)
  const total = weights.reduce((a, b) => a + b, 0)
  let sum = 0
  return weights.map((w) => {
    const at = (sum / total) * duration
    sum += w
    return Math.round(at * 1000) / 1000
  })
}

/** Erkanntes Wort mit Zeiten (s), wie von Whisper. */
export interface TimedWord {
  start: number
  end: number
  text: string
}

/**
 * Beginn (s, Zeit der Quelle) jedes Wortes von `display` – dem Text eines
 * Untertitels, den Claude aus den erkannten Wörtern `spoken` gebildet hat.
 * Gleich viele Wörter: eins zu eins. Sonst (Satzzeichen getrennt, korrigiert,
 * übersetzt) über die Lage im Text: Ein Wort, das bei 40 % der Zeichen
 * beginnt, beginnt dort, wo 40 % der erkannten Zeichen gesprochen sind.
 */
export function alignWordStarts(display: string, spoken: readonly TimedWord[]): number[] {
  const words = textWords(display)
  if (words.length === 0 || spoken.length === 0) return []
  if (words.length === spoken.length) return monotonic(spoken.map((w) => w.start))
  const lens = spoken.map((w) => Math.max(1, Array.from(w.text.trim()).length))
  const spokenTotal = lens.reduce((a, b) => a + b, 0)
  const dlens = words.map((w) => Array.from(w).length)
  const displayTotal = dlens.reduce((a, b) => a + b, 0)
  const out: number[] = []
  let before = 0
  for (const len of dlens) {
    const pos = (before / displayTotal) * spokenTotal
    before += len
    let acc = 0
    let j = 0
    while (j < spoken.length - 1 && acc + lens[j] <= pos) acc += lens[j++]
    const w = spoken[j]
    const f = Math.min(1, Math.max(0, (pos - acc) / lens[j]))
    out.push(w.start + f * Math.max(0, w.end - w.start))
  }
  return monotonic(out)
}

function monotonic(list: number[]): number[] {
  let last = -Infinity
  return list.map((t) => {
    last = Math.max(last, t)
    return Math.round(last * 1000) / 1000
  })
}
