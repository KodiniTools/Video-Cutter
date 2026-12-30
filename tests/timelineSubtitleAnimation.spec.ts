import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/lib/aiApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/aiApi')>()
  const results: Record<string, unknown> = {
    transcribe: { language: 'de', words: 2, text: 'Hallo Welt' },
    subtitles: {
      cues: [
        { start: 0, end: 2, text: 'Hallo' },
        { start: 2, end: 5, text: 'Welt' },
      ],
      truncated: false,
    },
  }
  return {
    ...real,
    fetchAiStatus: () => Promise.resolve({ transcribe: true, claude: true, image: true }),
    fetchAiModels: () => Promise.resolve(null),
    runAiJob: (action: string, _body: unknown, parse: (d: unknown) => unknown) => ({
      promise: Promise.resolve().then(() => parse(results[action])),
      cancel: () => {},
    }),
  }
})

import AiInspector from '@/components/timeline/AiInspector.vue'
import { i18n } from '@/i18n'
import { useTextDefaultStore } from '@/stores/textDefault'
import { useTimelineStore } from '@/stores/timeline'
import {
  createDoc,
  insertOverlayClips,
  updateTrack,
  type AssetRef,
  type OverlayClip,
  type TimelineDoc,
} from '@/timeline/model'
import {
  DEFAULT_SUBTITLE_ANIMATION,
  loadSubtitleAnimation,
  saveSubtitleAnimation,
  subtitleAnimationPatch,
  subtitleAnimationPatches,
} from '@/timeline/subtitleAnimation'
import { SUBTITLE_STYLE } from '@/timeline/subtitles'

const S = 1_000_000
const text = (id: string, start: number, data: Record<string, unknown> = {}): OverlayClip => ({
  id,
  kind: 'text',
  start: start * S,
  duration: S,
  data: { ...SUBTITLE_STYLE, text: id, ...data },
})
const textData = (doc: TimelineDoc) =>
  doc.tracks.flatMap((t) => (t.kind === 'overlay' ? t.clips.map((c) => c.data) : []))

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  i18n.global.locale.value = 'de'
})

describe('Animation für Untertitel', () => {
  it('„Wie Vorlage“ ändert nichts, sonst gilt die Wahl je Seite', () => {
    const old = { animation: 'fade', animSpeed: 2 }
    expect(subtitleAnimationPatch(old, DEFAULT_SUBTITLE_ANIMATION)).toEqual({})
    // Nur Einblenden gewählt: Das bisherige Ausblenden (alte Schreibweise) bleibt.
    expect(
      subtitleAnimationPatch(old, { ...DEFAULT_SUBTITLE_ANIMATION, in: 'pop', inSpeed: 0.5 }),
    ).toEqual({ animation: 'pop', animSpeed: 0.5, animOut: 'fade', animOutSpeed: 2 })
    expect(
      subtitleAnimationPatch(old, { in: 'none', inSpeed: 1, out: 'none', outSpeed: 1 }),
    ).toMatchObject({ animation: 'none', animOut: 'none' })
  })

  it('merkt sich die Wahl und verwirft Unbrauchbares', () => {
    expect(loadSubtitleAnimation()).toEqual(DEFAULT_SUBTITLE_ANIMATION)
    const choice = { in: 'zoom', inSpeed: 2, out: 'slide', outSpeed: 0.5 } as const
    saveSubtitleAnimation(choice)
    expect(loadSubtitleAnimation()).toEqual(choice)
    localStorage.setItem(
      'videoCutter.subtitleAnimation',
      JSON.stringify({ in: 'x', inSpeed: 9, out: 'pop', outSpeed: '1' }),
    )
    expect(loadSubtitleAnimation()).toEqual({ in: 'keep', inSpeed: 1, out: 'pop', outSpeed: 1 })
    localStorage.setItem('videoCutter.subtitleAnimation', '{kaputt')
    expect(loadSubtitleAnimation()).toEqual(DEFAULT_SUBTITLE_ANIMATION)
  })

  it('ändert vorhandene Texte nur, wo sie abweichen; gesperrte Spuren bleiben', () => {
    const add = (doc: TimelineDoc, clips: OverlayClip[], name: string) => {
      const r = insertOverlayClips(doc, clips, name)
      if (!r.ok) throw new Error(r.error)
      return r.doc
    }
    let doc = add(createDoc(), [text('zu', 0)], 'T1')
    const locked = updateTrack(doc, doc.tracks[0].id, { locked: true })
    if (!locked.ok) throw new Error(locked.error)
    doc = add(
      locked.doc,
      [text('a', 0), text('b', 2, { animation: 'pop', animOut: 'none', animSpeed: 1 })],
      'T2',
    )
    const choice = { in: 'pop', inSpeed: 1, out: 'none', outSpeed: 3 } as const
    expect(subtitleAnimationPatches(doc, choice).map((p) => p.id)).toEqual(['a'])
    expect(subtitleAnimationPatches(doc, DEFAULT_SUBTITLE_ANIMATION)).toEqual([])
  })
})

describe('KI-Assistent: Textanimation wählen', () => {
  const video: AssetRef = {
    id: 'a',
    kind: 'video',
    name: 'fluss.mp4',
    duration: 10 * S,
    width: 1280,
    height: 720,
    fps: 25,
    hasAudio: true,
  }
  const open = async () => {
    const store = useTimelineStore()
    store.putAsset(video)
    store.appendMedia('a')
    const w = mount(AiInspector, { global: { plugins: [i18n] } })
    await flushPromises()
    const at = (id: string) => w.get(`[data-testid=timeline-ai-${id}]`)
    const make = async () => {
      await at('subtitles').trigger('click')
      await flushPromises()
    }
    return { store, w, at, make }
  }

  it('gibt neuen Untertiteln die gewählte Animation, auch vor dem Text-Standard', async () => {
    const { store, w, at, make } = await open()
    useTextDefaultStore().save({ ...SUBTITLE_STYLE, animation: 'slide' })
    expect(w.find('[data-testid=timeline-ai-anim-in-speed]').exists()).toBe(false)
    await at('anim-in').setValue('typewriter')
    await at('anim-in-speed').setValue('2')
    await at('anim-out').setValue('zoom')
    await at('karaoke').setValue(true)
    expect(w.find('[data-testid=timeline-ai-karaoke-typewriter]').exists()).toBe(true)
    await make()
    expect(textData(store.doc)).toHaveLength(2)
    for (const d of textData(store.doc))
      expect(d).toMatchObject({
        animation: 'typewriter',
        animSpeed: 2,
        animOut: 'zoom',
        animOutSpeed: 1,
      })
    expect(loadSubtitleAnimation()).toMatchObject({ in: 'typewriter', inSpeed: 2, out: 'zoom' })
  })

  it('ohne Wahl bleibt alles wie bisher; danach auf vorhandene Texte anwendbar', async () => {
    const { store, w, at, make } = await open()
    await make()
    expect(textData(store.doc)[0]).toMatchObject({ animation: 'none', animSpeed: 1 })
    expect(textData(store.doc)[0].animOut).toBeUndefined()
    expect(w.find('[data-testid=timeline-ai-anim-apply]').exists()).toBe(false)
    store.selection = store.doc.tracks.flatMap((t) =>
      t.kind === 'overlay' ? [] : t.clips.map((c) => c.id),
    )
    await at('anim-in').setValue('pop')
    expect(at('anim-apply').text()).toContain('(2)')
    await at('anim-apply').trigger('click')
    expect(textData(store.doc).map((d) => d.animation)).toEqual(['pop', 'pop'])
    expect(w.find('[data-testid=timeline-ai-anim-apply]').exists()).toBe(false)
    store.undo()
    expect(textData(store.doc).map((d) => d.animation)).toEqual(['none', 'none'])
    await at('anim-reset').trigger('click')
    expect(loadSubtitleAnimation()).toEqual(DEFAULT_SUBTITLE_ANIMATION)
  })
})
