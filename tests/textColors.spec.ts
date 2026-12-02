import { describe, expect, it } from 'vitest'
import {
  charIndex,
  colorPieces,
  parseColorSpans,
  shiftColorSpans,
  withColorSpan,
} from '@/timeline/textColors'

const red = '#ff0000'
const blue = '#0000ff'

describe('textColors', () => {
  it('liest nur gültige Abschnitte, begrenzt, ordnet und fasst zusammen', () => {
    expect(parseColorSpans(undefined, 5)).toEqual([])
    expect(parseColorSpans('x', 5)).toEqual([])
    expect(
      parseColorSpans(
        [
          { from: 3, to: 9, color: '#FF0000' },
          { from: 0, to: 2, color: 'rot' },
          { from: 1, to: 3, color: red },
        ],
        5,
      ),
    ).toEqual([{ from: 1, to: 5, color: red }])
  })

  it('färbt und entfärbt Bereiche, spätere Farbe gewinnt', () => {
    let s = withColorSpan([], 10, 2, 6, red)
    expect(s).toEqual([{ from: 2, to: 6, color: red }])
    s = withColorSpan(s, 10, 4, 8, blue)
    expect(s).toEqual([
      { from: 2, to: 4, color: red },
      { from: 4, to: 8, color: blue },
    ])
    s = withColorSpan(s, 10, 3, 5, null)
    expect(s).toEqual([
      { from: 2, to: 3, color: red },
      { from: 5, to: 8, color: blue },
    ])
  })

  it('zählt Zeichen statt UTF-16-Einheiten', () => {
    expect(charIndex('🔥ab', 2)).toBe(1)
    expect(charIndex('🔥ab', 3)).toBe(2)
    expect(colorPieces('🔥ab', [{ from: 1, to: 2, color: red }])).toEqual([
      { text: '🔥', color: null },
      { text: 'a', color: red },
      { text: 'b', color: null },
    ])
  })

  it('Farben wandern beim Tippen mit', () => {
    const spans = [{ from: 12, to: 24, color: red }]
    const before = 'dok u njima teče rijeka.'
    // Vorne einfügen verschiebt.
    expect(shiftColorSpans(before, 'Und ' + before, spans)).toEqual([
      { from: 16, to: 28, color: red },
    ])
    // Im farbigen Wort weiterschreiben bleibt farbig.
    expect(shiftColorSpans(before, 'dok u njima teče rijekaaa.', spans)).toEqual([
      { from: 12, to: 26, color: red },
    ])
    // Vor dem farbigen Teil tippen bleibt ungefärbt.
    expect(shiftColorSpans('ab', 'aXb', [{ from: 1, to: 2, color: red }])).toEqual([
      { from: 2, to: 3, color: red },
    ])
    // Löschen im farbigen Teil kürzt ihn.
    expect(shiftColorSpans(before, 'dok u njima teče.', spans)).toEqual([
      { from: 12, to: 17, color: red },
    ])
    // Ohne Abschnitte bleibt es leer.
    expect(shiftColorSpans('a', 'ab', [])).toEqual([])
  })
})
