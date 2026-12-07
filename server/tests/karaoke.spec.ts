import { describe, it, expect } from 'vitest'
import {
  alignWordStarts,
  evenStarts,
  textWords,
  wordIndexOfChars,
  wordStarts,
} from '../src/lib/karaoke'
import {
  buildAss,
  buildAssEvents,
  parseTextOverlays,
  type TextOverlay,
} from '../src/lib/textOverlay'
import { ValidationError } from '../src/lib/validate'

const base = {
  text: 'Eins zwei\ndrei',
  start: 1,
  end: 4,
  x: 0.5,
  y: 0.9,
  font: 'roboto',
  size: 0.06,
  color: '#ffffff',
  style: 'outline',
  accent: '#000000',
  animation: 'none',
}

const one = (o: Record<string, unknown>): TextOverlay =>
  parseTextOverlays([{ ...base, ...o }], 10)[0]
/** Text der (ersten) Dialogue-Zeile hinter dem ersten Block. */
const body = (o: TextOverlay, i = 0) => {
  const line = buildAssEvents(o, 1000, 1000)[i]
  return line.slice(line.indexOf('}') + 1)
}

describe('Karaoke: Wörter und Zeiten', () => {
  it('zählt Wörter über Leerzeichen und Umbrüche', () => {
    expect(textWords(' Eins  zwei\ndrei ')).toEqual(['Eins', 'zwei', 'drei'])
    expect(wordIndexOfChars(Array.from('ab c\nd'))).toEqual([0, 0, -1, 1, -1, 2])
  })

  it('übernimmt passende Zeiten (begrenzt, nie rückwärts), sonst gleichmäßig', () => {
    expect(wordStarts('a b c', [0.5, 0.2, 9], 3)).toEqual([0.5, 0.5, 3])
    expect(wordStarts('a b c', [0.5], 3)).toEqual(evenStarts(['a', 'b', 'c'], 3))
    expect(wordStarts('a b', 'x', 2)).toEqual([0, 1])
    expect(wordStarts('   ', [1], 2)).toEqual([])
  })

  it('verteilt angezeigte Wörter nach Lage im erkannten Text', () => {
    const spoken = [
      { start: 1, end: 2, text: 'aaaa' },
      { start: 3, end: 4, text: 'bbbb' },
    ]
    expect(alignWordStarts('x y', spoken)).toEqual([1, 3])
    expect(alignWordStarts('aa aa bbbb', spoken)).toEqual([1, 1.5, 3])
    expect(alignWordStarts('', spoken)).toEqual([])
  })
})

describe('Karaoke: Text-Einblendung', () => {
  it('ist ohne Schalter aus und ändert die ASS-Datei dann nicht', () => {
    const plain = one({})
    expect(plain.karaoke).toBeUndefined()
    expect(one({ karaoke: false, wordTimes: [0, 1, 2] }).karaoke).toBeUndefined()
    expect(buildAss([plain], 1000, 1000)).toBe(
      buildAss([one({ karaokeColor: '#ff0000' })], 1000, 1000),
    )
  })

  it('liest Farbe, Art und Wortzeiten; prüft Eingaben', () => {
    expect(one({ karaoke: true, wordTimes: [0, 1, 2] }).karaoke).toEqual({
      color: '#ffd400',
      mode: 'word',
      starts: [0, 1, 2],
    })
    const k = one({ karaoke: true, karaokeColor: '#00ff00', karaokeMode: 'fill' }).karaoke
    expect(k?.mode).toBe('fill')
    expect(k?.starts).toHaveLength(3)
    expect(() => one({ karaoke: true, karaokeColor: 'gelb' })).toThrow(ValidationError)
    expect(() => one({ karaoke: true, karaokeMode: 'blink' })).toThrow(ValidationError)
  })

  it('Art word: jedes Wort leuchtet bis zum nächsten auf', () => {
    const o = one({ karaoke: true, karaokeColor: '#00ff00', wordTimes: [0, 1, 2] })
    // ASS-Farben &HBBGGRR&: Grün &H00FF00&, Weiß &HFFFFFF&
    expect(body(o)).toBe(
      '{\\c&H00FF00&\\t(1000,1001,\\c&HFFFFFF&)}E' +
        'ins ' +
        '{\\c&HFFFFFF&\\t(1000,1001,\\c&H00FF00&)\\t(2000,2001,\\c&HFFFFFF&)}z' +
        'wei\\N' +
        '{\\c&HFFFFFF&\\t(2000,2001,\\c&H00FF00&)}drei',
    )
  })

  it('Art fill: Gesprochenes bleibt farbig', () => {
    const o = one({
      karaoke: true,
      karaokeColor: '#00ff00',
      karaokeMode: 'fill',
      wordTimes: [0, 1, 2],
    })
    expect(body(o)).toContain('{\\c&HFFFFFF&\\t(1000,1001,\\c&H00FF00&)}z')
    expect(body(o)).not.toContain('\\t(2000,2001,\\c&HFFFFFF&)')
  })

  it('mit Keyframes: spätere Zeilen beginnen im passenden Zustand', () => {
    const o = {
      ...one({ karaoke: true, karaokeColor: '#00ff00', wordTimes: [0, 1, 2] }),
      motion: {
        keys: [
          { at: 0, x: 0.2, y: 0.5, scale: 1 },
          { at: 1.5, x: 0.8, y: 0.5, scale: 1 },
        ],
        smooth: false,
      },
    }
    // Zweite Zeile ab 1,5 s: „Eins“ vorbei, „zwei“ leuchtet, „drei“ ab 0,5 s.
    expect(body(o, 1)).toBe(
      '{\\c&HFFFFFF&}Eins ' +
        '{\\c&H00FF00&\\t(500,501,\\c&HFFFFFF&)}zwei\\N' +
        '{\\c&HFFFFFF&\\t(500,501,\\c&H00FF00&)}drei',
    )
  })

  it('eigene Farben bleiben die Grundfarbe ihrer Wörter', () => {
    const o = one({
      karaoke: true,
      karaokeColor: '#00ff00',
      wordTimes: [0, 1, 2],
      colorSpans: [{ from: 5, to: 9, color: '#ff0000' }],
    })
    expect(body(o)).toContain(
      '{\\c&H0000FF&\\t(1000,1001,\\c&H00FF00&)\\t(2000,2001,\\c&H0000FF&)}z',
    )
  })
})
