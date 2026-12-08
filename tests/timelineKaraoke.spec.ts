import { describe, expect, it } from 'vitest'
import {
  createDoc,
  insertOverlayClips,
  splitClip,
  trimClip,
  updateTrack,
  type AudioClip,
  type OpResult,
  type OverlayClip,
  type TimelineDoc,
} from '@/timeline/model'
import {
  DEFAULT_KARAOKE_COLOR,
  hasWordTimes,
  inheritedKaraoke,
  karaokeOf,
  karaokePatches,
  loadKaraokeChoice,
  saveKaraokeChoice,
  textWords,
  wordTimesFor,
} from '@/timeline/karaoke'
import { cuesToClips, subtitleStyle, SUBTITLE_STYLE } from '@/timeline/subtitles'
import { parseSubtitles } from '@/lib/aiApi'

const S = 1_000_000
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const text = (id: string, start: number, duration: number, data: Record<string, unknown>) =>
  ({
    id,
    kind: 'text',
    start: start * S,
    duration: duration * S,
    data: { ...SUBTITLE_STYLE, ...data },
  }) as OverlayClip
const texts = (doc: TimelineDoc) =>
  doc.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as OverlayClip[]) : []))

describe('Karaoke: Hilfsfunktionen', () => {
  it('zählt Wörter wie der Server und liest Einstellungen mit Vorgaben', () => {
    expect(textWords(' Hallo  du\nda ')).toEqual(['Hallo', 'du', 'da'])
    expect(karaokeOf({})).toEqual({ on: false, color: DEFAULT_KARAOKE_COLOR, mode: 'word' })
    expect(karaokeOf({ karaoke: true, karaokeColor: '#00ff00', karaokeMode: 'fill' })).toEqual({
      on: true,
      color: '#00ff00',
      mode: 'fill',
    })
    expect(karaokeOf({ karaokeColor: 'rot', karaokeMode: 'x' }).mode).toBe('word')
  })

  it('merkt sich die Wahl des KI-Assistenten (Standard: aus, Gelb)', () => {
    localStorage.clear()
    expect(loadKaraokeChoice()).toEqual({ on: false, color: DEFAULT_KARAOKE_COLOR, mode: 'word' })
    saveKaraokeChoice({ on: true, color: '#00ff00', mode: 'fill' })
    expect(loadKaraokeChoice()).toEqual({ on: true, color: '#00ff00', mode: 'fill' })
    localStorage.setItem('videoCutter.karaoke', '{kaputt')
    expect(loadKaraokeChoice().on).toBe(false)
  })

  it('Wortzeiten passen nur bei gleicher Wortzahl', () => {
    expect(hasWordTimes({ text: 'a b', wordTimes: [0, S] })).toBe(true)
    expect(hasWordTimes({ text: 'a b c', wordTimes: [0, S] })).toBe(false)
    expect(hasWordTimes({ text: 'a b' })).toBe(false)
    expect(wordTimesFor('a b', [5 * S, 4 * S], 4.5 * S, 2 * S)).toEqual([0.5 * S, 0.5 * S])
    expect(wordTimesFor('a b', [5 * S], 4 * S, S)).toBeUndefined()
  })

  it('übernimmt Wortzeiten aus der Antwort des Servers (fehlen bei alten Servern)', () => {
    const r = parseSubtitles({
      cues: [
        { start: 1, end: 2, text: 'a b', words: [1, 1.5] },
        { start: 2, end: 3, text: 'c' },
      ],
    })
    expect(r.cues[0].words).toEqual([1, 1.5])
    expect(r.cues[1].words).toBeUndefined()
  })
})

describe('Karaoke: Untertitel und Bearbeiten', () => {
  const audio: AudioClip = {
    id: 'a',
    kind: 'audio',
    asset: 'a',
    start: 4 * S,
    duration: 4 * S,
    sourceIn: 2 * S,
    speed: 1,
    gain: 1,
  }

  it('cuesToClips legt Wortzeiten ab Clip-Anfang ab, nur wenn sie passen', () => {
    let n = 0
    const out = cuesToClips(
      audio,
      [
        { start: 3, end: 4, text: 'eins zwei', words: [3, 3.5] },
        { start: 4, end: 5, text: 'drei vier', words: [4] },
        { start: 5, end: 6, text: 'fünf' },
      ],
      25,
      SUBTITLE_STYLE,
      () => `t${++n}`,
    )
    // Quelle 3 s = Timeline 5 s (Clip ab 4 s, Quelle ab 2 s).
    expect(out[0].data.wordTimes).toEqual([0, 0.5 * S])
    expect(out[1].data.wordTimes).toBeUndefined()
    expect(out[2].data.wordTimes).toBeUndefined()
  })

  it('Verlängern und Kürzen ohne Verlust lassen die Wortzeiten an ihrer Stelle', () => {
    let doc = must(
      insertOverlayClips(
        createDoc(),
        [text('t', 1, 3, { text: 'a b c', wordTimes: [0.5 * S, S, 2 * S] })],
        'T1',
      ),
    )
    doc = must(trimClip(doc, 't', 'end', 5 * S))
    expect(texts(doc)[0].data.wordTimes).toEqual([0.5 * S, S, 2 * S])
    doc = must(trimClip(doc, 't', 'start', 1.25 * S))
    expect(texts(doc)[0].data.wordTimes).toEqual([0.25 * S, 0.75 * S, 1.75 * S])
  })

  it('Kürzen verteilt die Wörter neu, wenn sonst eines nicht mehr leuchten würde', () => {
    let doc = must(
      insertOverlayClips(
        createDoc(),
        [text('t', 0, 4, { text: 'a b c', wordTimes: [0, S, 3 * S] })],
        'T1',
      ),
    )
    // Ende auf 2 s: Das dritte Wort (3 s) fiele heraus.
    doc = must(trimClip(doc, 't', 'end', 2 * S))
    expect(texts(doc)[0].data.wordTimes).toEqual([0, 0.5 * S, 1.5 * S])
    // Anfang auf 1 s: Das erste Wort läge vor dem Anfang.
    doc = must(trimClip(doc, 't', 'start', S))
    expect(texts(doc)[0].data.wordTimes).toEqual([0, 0.25 * S, 0.75 * S])
  })

  it('Teilen verteilt die Wörter eines Karaoke-Textes auf beide Teile', () => {
    let doc = must(
      insertOverlayClips(
        createDoc(),
        [
          text('t', 1, 3, {
            text: 'a b  c',
            karaoke: true,
            karaokeColor: '#00ff00',
            wordTimes: [0, S, 2 * S],
            colorSpans: [{ from: 0, to: 1, color: '#ff0000' }],
          }),
        ],
        'T1',
      ),
    )
    doc = must(splitClip(doc, 't', 2.5 * S, { ids: () => 'r' }))
    const left = texts(doc).find((c) => c.id === 't')
    const right = texts(doc).find((c) => c.id === 'r')
    expect(left?.data).toMatchObject({ text: 'a b', karaoke: true, wordTimes: [0, S] })
    expect(right?.data).toMatchObject({
      text: 'c',
      karaoke: true,
      karaokeColor: '#00ff00',
      wordTimes: [0.5 * S],
    })
    expect(left?.data.colorSpans).toBeUndefined()
    expect(right?.duration).toBe(1.5 * S)
  })

  it('Teilen ohne passende Wortzeiten lässt den Text ganz und verteilt gleichmäßig', () => {
    // Zeiten passen nicht zum Text (Text wurde geändert).
    let doc = must(
      insertOverlayClips(
        createDoc(),
        [text('t', 0, 3, { text: 'a b c d', karaoke: true, wordTimes: [0, S, 2 * S] })],
        'T1',
      ),
    )
    doc = must(splitClip(doc, 't', 2 * S, { ids: () => 'r' }))
    for (const c of texts(doc)) {
      expect(c.data.text).toBe('a b c d')
      expect(c.data.karaoke).toBe(true)
      expect(c.data.wordTimes).toBeUndefined()
    }
    // Alle Wörter vor dem Schnitt: ein Teil bliebe leer.
    let two = must(
      insertOverlayClips(
        createDoc(),
        [text('u', 0, 3, { text: 'a b', karaoke: true, wordTimes: [0, S] })],
        'T1',
      ),
    )
    two = must(splitClip(two, 'u', 2 * S, { ids: () => 'r' }))
    expect(texts(two).map((c) => c.data.wordTimes)).toEqual([undefined, undefined])
    expect(texts(two).map((c) => c.data.text)).toEqual(['a b', 'a b'])
  })

  it('subtitleStyle übernimmt die Hervorhebung des letzten Textes', () => {
    const doc = must(
      insertOverlayClips(
        createDoc(),
        [text('t', 0, 1, { text: 'x', karaoke: true, karaokeColor: '#00ff00', wordTimes: [0] })],
        'T1',
      ),
    )
    const style = subtitleStyle(doc)
    expect(style).toMatchObject({ karaoke: true, karaokeColor: '#00ff00' })
    expect(style.wordTimes).toBeUndefined()
  })

  it('„Für alle Texte übernehmen“ ändert nur abweichende Texte auf freien Spuren', () => {
    let doc = must(
      insertOverlayClips(
        createDoc(),
        [
          text('a', 0, 1, { text: 'a', karaoke: true, karaokeColor: '#00ff00' }),
          text('b', 1, 1, { text: 'b' }),
          text('c', 2, 1, {
            text: 'c',
            karaoke: true,
            karaokeColor: '#00ff00',
            karaokeMode: 'word',
          }),
        ],
        'T1',
      ),
    )
    const on = karaokeOf(texts(doc)[0].data)
    expect(karaokePatches(doc, on)).toEqual([
      { id: 'b', patch: { karaoke: true, karaokeColor: '#00ff00', karaokeMode: 'word' } },
    ])
    expect(karaokePatches(doc, { ...on, on: false }).map((p) => p.patch)).toEqual([
      { karaoke: false },
      { karaoke: false },
    ])
    const track = doc.tracks.find((t) => t.kind === 'overlay')!
    doc = must(updateTrack(doc, track.id, { locked: true }))
    expect(karaokePatches(doc, on)).toEqual([])
  })

  it('ein neuer Text übernimmt die Hervorhebung des zeitlich nächsten Textes', () => {
    const doc = must(
      insertOverlayClips(
        createDoc(),
        [
          text('a', 0, 1, {
            text: 'a',
            karaoke: true,
            karaokeColor: '#00ff00',
            karaokeMode: 'fill',
          }),
          text('b', 5, 1, { text: 'b' }),
        ],
        'T1',
      ),
    )
    const s = (sec: number) => sec * 1_000_000
    expect(inheritedKaraoke(doc, s(1.5))).toEqual({
      karaoke: true,
      karaokeColor: '#00ff00',
      karaokeMode: 'fill',
    })
    // Näher am Text ohne Hervorhebung: nichts übernehmen.
    expect(inheritedKaraoke(doc, s(4.5))).toEqual({})
    expect(inheritedKaraoke(createDoc(), 0)).toEqual({})
  })
})
