/**
 * Eigene Farbe für Teile eines Textes (Timeline-Editor, Feld `colorSpans` in
 * den Daten eines Text-Clips). Ein Abschnitt reicht von `from` bis vor `to`;
 * gezählt wird in Zeichen (Unicode-Codepunkte, wie `Array.from(text)`), damit
 * Emojis und Akzente auf Browser und Server gleich zählen. Zeilenumbrüche
 * zählen als ein Zeichen. Zeichen ohne Abschnitt haben die Textfarbe.
 *
 * Der Server liest dasselbe Format (server/src/lib/textOverlay.ts).
 */
export interface ColorSpan {
  from: number
  to: number
  /** `#rrggbb` */
  color: string
}

/** Mehr Abschnitte nimmt der Server nicht an. */
export const MAX_COLOR_SPANS = 100

const HEX = /^#[0-9a-f]{6}$/i

/** Anzahl Zeichen (Codepunkte). */
export const charCount = (text: string): number => Array.from(text).length

/** Position in UTF-16-Einheiten (z. B. `selectionStart`) -> Zeichen-Position. */
export function charIndex(text: string, utf16: number): number {
  return charCount(text.slice(0, Math.max(0, Math.min(text.length, utf16))))
}

/** Farbe je Zeichen (`null` = Textfarbe); spätere Abschnitte gewinnen. */
function paint(length: number, spans: readonly ColorSpan[]): (string | null)[] {
  const colors: (string | null)[] = new Array(length).fill(null)
  for (const s of spans) {
    for (let i = Math.max(0, s.from); i < Math.min(length, s.to); i++) colors[i] = s.color
  }
  return colors
}

/** Farben je Zeichen -> geordnete, lückenhafte Abschnitte (gleiche Nachbarn zusammengefasst). */
function compress(colors: readonly (string | null)[]): ColorSpan[] {
  const out: ColorSpan[] = []
  for (let i = 0; i < colors.length; i++) {
    const c = colors[i]
    if (c === null) continue
    const last = out[out.length - 1]
    if (last && last.to === i && last.color === c) last.to = i + 1
    else out.push({ from: i, to: i + 1, color: c })
  }
  return out
}

/**
 * Liest die Abschnitte aus den Clip-Daten: Unbrauchbare Einträge fallen weg,
 * alles wird auf die Textlänge begrenzt, geordnet und zusammengefasst.
 */
export function parseColorSpans(raw: unknown, length: number): ColorSpan[] {
  if (!Array.isArray(raw) || length <= 0) return []
  const valid = raw.filter(
    (s): s is ColorSpan =>
      !!s &&
      typeof s === 'object' &&
      Number.isInteger((s as ColorSpan).from) &&
      Number.isInteger((s as ColorSpan).to) &&
      typeof (s as ColorSpan).color === 'string' &&
      HEX.test((s as ColorSpan).color),
  )
  return compress(
    paint(
      length,
      valid.map((s) => ({ ...s, color: s.color.toLowerCase() })),
    ),
  )
}

/**
 * Färbt die Zeichen `from` bis vor `to` (Zeichen-Positionen) in `color`;
 * `null` gibt ihnen wieder die Textfarbe.
 */
export function withColorSpan(
  spans: readonly ColorSpan[],
  length: number,
  from: number,
  to: number,
  color: string | null,
): ColorSpan[] {
  const colors = paint(length, spans)
  const c = color === null ? null : color.toLowerCase()
  for (let i = Math.max(0, from); i < Math.min(length, to); i++) colors[i] = c
  return compress(colors)
}

/**
 * Hält die Farben nach einer Textänderung an ihren Zeichen: Gleiche Zeichen
 * am Anfang und am Ende bleiben stehen (verschoben), Neues dazwischen bekommt
 * eine Farbe der Umgebung (Weiterschreiben in einem farbigen Wort bleibt farbig).
 */
export function shiftColorSpans(
  before: string,
  after: string,
  spans: readonly ColorSpan[],
): ColorSpan[] {
  if (spans.length === 0) return []
  const a = Array.from(before)
  const b = Array.from(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++
  const old = paint(a.length, spans)
  const inserted = b.length - head - tail
  // Farbe des Zeichens vor der Einfügung – aber nur innerhalb desselben Abschnitts.
  // Wie in Textprogrammen: Überschriebenes behält die Farbe seines ersten
  // Zeichens, Eingefügtes die des Zeichens davor (am Anfang: des Zeichens danach).
  const replaced = head < a.length - tail
  const fill = replaced
    ? old[head]
    : head > 0
      ? old[head - 1]
      : tail > 0
        ? old[a.length - tail]
        : null
  const colors = [
    ...old.slice(0, head),
    ...new Array<string | null>(inserted).fill(fill),
    ...old.slice(a.length - tail),
  ]
  return compress(colors)
}

/** Text in Stücke gleicher Farbe zerlegt (für die Anzeige im Browser). */
export function colorPieces(
  text: string,
  spans: readonly ColorSpan[],
): { text: string; color: string | null }[] {
  const chars = Array.from(text)
  const colors = paint(chars.length, spans)
  const out: { text: string; color: string | null }[] = []
  chars.forEach((ch, i) => {
    const last = out[out.length - 1]
    if (last && last.color === colors[i]) last.text += ch
    else out.push({ text: ch, color: colors[i] })
  })
  return out
}
