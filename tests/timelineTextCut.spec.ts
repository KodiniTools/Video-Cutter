import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const jobs = vi.hoisted(() => ({
  calls: [] as { action: string; body: Record<string, unknown> }[],
  results: {} as Record<string, unknown>,
}))
vi.mock('@/lib/aiApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/aiApi')>()
  return {
    ...real,
    fetchAiStatus: () => Promise.resolve({ transcribe: true, claude: false, image: false }),
    runAiJob: (action: string, body: Record<string, unknown>, parse: (d: unknown) => unknown) => {
      jobs.calls.push({ action, body })
      return {
        promise: Promise.resolve().then(() => parse(jobs.results[action])),
        cancel: () => {},
      }
    },
  }
})

import { AI_UNSUPPORTED, parseTranscript } from '@/lib/aiApi'
import { useTimelineStore } from '@/stores/timeline'
import { useTimelineAiStore } from '@/stores/timelineAi'
import type { AssetRef, AudioClip, Clip, TimelineDoc } from '@/timeline/model'
import { clipWords, removedRanges, removedSeconds } from '@/timeline/textCut'

const S = 1_000_000
const asset: AssetRef = {
  id: 'a',
  kind: 'video',
  name: 'a.mp4',
  duration: 10 * S,
  width: 1280,
  height: 720,
  fps: 25,
  hasAudio: true,
}
// Wort i spricht von i bis i+0,8 s.
const items = ['null', 'eins', 'zwei', 'drei', 'vier', 'fünf'].map((text, i) => ({
  start: i,
  end: i + 0.8,
  text,
}))
const lane = (doc: TimelineDoc, kind: string): Clip[] =>
  doc.tracks.filter((t) => t.kind === kind).flatMap((t) => t.clips as Clip[])

describe('textCut', () => {
  const clip: AudioClip = {
    id: 'c',
    kind: 'audio',
    asset: 'a',
    start: 0,
    duration: 3 * S,
    sourceIn: 1 * S,
    speed: 1,
    gain: 1,
  }

  it('zeigt nur Wörter im verwendeten Teil der Quelle', () => {
    expect(clipWords(clip, items).map((w) => [w.index, w.text])).toEqual([
      [1, 'eins'],
      [2, 'zwei'],
      [3, 'drei'],
    ])
    // 2×: 1–7 s der Quelle.
    expect(clipWords({ ...clip, speed: 2 }, items).map((w) => w.index)).toEqual([1, 2, 3, 4, 5])
  })

  it('fasst gestrichene Nachbarn zusammen, bis zum Beginn des nächsten Wortes', () => {
    const words = clipWords({ ...clip, sourceIn: 0, duration: 6 * S }, items)
    expect(removedRanges(words, new Set([1, 2, 4]))).toEqual([
      { start: 1, end: 3 },
      { start: 4, end: 5 },
    ])
    // Letztes Wort: bis zu seinem Ende.
    expect(removedRanges(words, new Set([5]))).toEqual([{ start: 5, end: 5.8 }])
    expect(removedRanges(words, new Set())).toEqual([])
    expect(
      removedSeconds([
        { start: 1, end: 3 },
        { start: 4, end: 5 },
      ]),
    ).toBe(3)
  })

  it('liest die Wörter aus der Antwort des Servers', () => {
    const t = parseTranscript({
      language: 'de',
      words: 2,
      text: 'a b',
      items: [...items, { x: 1 }],
    })
    expect(t.items).toHaveLength(6)
    expect(parseTranscript({ language: 'de', words: 0, text: '' }).items).toBeUndefined()
  })
})

describe('Schneiden über den Text (Store)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    jobs.calls.length = 0
    jobs.results = { transcribe: { language: 'de', words: 6, text: 'x', items } }
  })
  const setup = () => {
    const store = useTimelineStore()
    store.putAsset(asset)
    store.appendMedia('a')
    return { store, ai: useTimelineAiStore(), video: lane(store.doc, 'video')[0] }
  }

  it('öffnet das Transkript, streicht Wörter und schneidet in einem Schritt', async () => {
    const { store, ai, video } = setup()
    expect(await ai.openTranscript(video.id, 'de')).toBe(6)
    expect(jobs.calls.map((c) => c.action)).toEqual(['transcribe'])
    ai.setWordsRemoved([1, 2], true)
    ai.setWordsRemoved([4], true)
    ai.setWordsRemoved([4], false)
    expect(ai.transcriptRanges).toEqual([{ start: 1, end: 3 }])
    // Beim Abspielen wird die Stelle übersprungen.
    expect(ai.skipRanges).toEqual([{ start: 1 * S, end: 3 * S }])
    expect(ai.applyTextCuts()).toEqual({ cut: 1, dropped: 0 })
    expect(ai.transcriptEdit).toBeNull()
    // Bild und Ton: 0–1 s und der Rest (3–10 s) rücken zusammen.
    for (const kind of ['video', 'audio']) {
      expect(lane(store.doc, kind).map((c) => [c.start / S, c.duration / S])).toEqual([
        [0, 1],
        [1, 7],
      ])
    }
    store.undo()
    expect(lane(store.doc, 'video')).toHaveLength(1)
    // Erneut öffnen: keine neue Erkennung.
    await ai.openTranscript(video.id, 'de')
    expect(jobs.calls).toHaveLength(1)
    ai.restoreAllWords()
    expect(ai.applyTextCuts()).toEqual({ cut: 0, dropped: 0 })
  })

  it('meldet einen älteren Server ohne Wortzeiten', async () => {
    const { ai, video } = setup()
    jobs.results = { transcribe: { language: 'de', words: 6, text: 'x' } }
    await expect(ai.openTranscript(video.id, 'de')).rejects.toThrow(AI_UNSUPPORTED)
    expect(ai.transcriptEdit).toBeNull()
    expect(ai.running).toBe(false)
  })
})
