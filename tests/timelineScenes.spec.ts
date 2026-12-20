import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const api = vi.hoisted(() => ({
  result: null as unknown,
  error: null as Error | null,
  calls: [] as string[],
}))
vi.mock('@/lib/scenesApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/scenesApi')>()
  return {
    ...real,
    fetchScenes: (id: string) => {
      api.calls.push(id)
      return api.error ? Promise.reject(api.error) : Promise.resolve(api.result)
    },
  }
})
vi.mock('@/lib/mediaApi', () => ({
  UPLOAD_ABORTED: 'UPLOAD_ABORTED',
  uploadMedia: vi.fn(),
  deleteMedia: vi.fn(() => Promise.resolve()),
}))

import ScenePanel from '@/components/timeline/ScenePanel.vue'
import { i18n } from '@/i18n'
import { parseSceneAnalysis, SCENES_UNSUPPORTED, type SceneAnalysis } from '@/lib/scenesApi'
import { useTimelineStore } from '@/stores/timeline'
import { chapterMarkers } from '@/timeline/markers'
import { buildTimelineProject, parseTimelineProject } from '@/timeline/projectFile'
import {
  addMarker,
  appendMedia,
  createDoc,
  putAsset,
  validateDoc,
  type AssetRef,
  type OpResult,
  type TimelineDoc,
} from '@/timeline/model'
import {
  addSceneMarkers,
  removeSceneMarkers,
  sceneFpsMismatch,
  sceneMarkerCount,
  sceneThreshold,
  sceneTimes,
} from '@/timeline/scenes'

const S = 1_000_000
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const video = (id: string, seconds: number, fps = 30): AssetRef => ({
  id,
  kind: 'video',
  name: `${id}.mp4`,
  duration: seconds * S,
  width: 1280,
  height: 720,
  fps,
  hasAudio: true,
})
/** Wechsel bei 2 s (stark), 2,1 s (Blitz, schwächer), 4 s (mittel), 6 s (schwach). */
const analysis: SceneAnalysis = {
  duration: 8,
  fps: 30,
  cuts: [
    { t: 2, score: 0.8 },
    { t: 2.1, score: 0.5 },
    { t: 4, score: 0.4 },
    { t: 6, score: 0.12 },
  ],
}
const clip = { start: 0, duration: 8 * S, sourceIn: 0, speed: 1 }

describe('sceneThreshold', () => {
  it('Empfindlichkeit 100 % = 0,05, 1 % ≈ 0,94, Standard 70 % = 0,32', () => {
    expect(sceneThreshold(100)).toBe(0.05)
    expect(sceneThreshold(1)).toBe(0.941)
    expect(sceneThreshold(70)).toBe(0.32)
    expect(sceneThreshold(500)).toBe(0.05)
  })
})

describe('sceneTimes', () => {
  it('wählt nach Empfindlichkeit, Blitz direkt danach fällt weg', () => {
    expect(sceneTimes(analysis, clip, 70, 30)).toEqual([2 * S, 4 * S])
    expect(sceneTimes(analysis, clip, 100, 30)).toEqual([2 * S, 4 * S, 6 * S])
    expect(sceneTimes(analysis, clip, 20, 30)).toEqual([2 * S])
  })

  it('rechnet Quell-Anfang, Beginn und Tempo um und legt aufs Bildraster', () => {
    // Clip zeigt die Quelle ab 1 s, beginnt bei 10 s, doppeltes Tempo.
    const c = { start: 10 * S, duration: 3 * S, sourceIn: 1 * S, speed: 2 }
    expect(sceneTimes(analysis, c, 70, 30)).toEqual([10.5 * S, 11.5 * S])
    // 25 Bilder/s im Projekt: 2 s liegen genau auf Bild 50.
    expect(sceneTimes(analysis, clip, 70, 25)).toEqual([2 * S, 4 * S])
  })

  it('nichts auf dem Clip-Anfang und nichts hinter dem Ende', () => {
    expect(sceneTimes(analysis, { ...clip, sourceIn: 2 * S, duration: 1 * S }, 70, 30)).toEqual([])
  })

  it('parseSceneAnalysis verwirft Unbrauchbares', () => {
    expect(
      parseSceneAnalysis({
        duration: 3,
        fps: 30,
        cuts: [{ t: 1, score: 0.5 }, { t: 0.5, score: 0.5 }, { t: 2, score: 3 }, 'x'],
      }),
    ).toEqual({ duration: 3, fps: 30, cuts: [{ t: 1, score: 0.5 }] })
    expect(parseSceneAnalysis(null)).toEqual({ duration: 0, fps: 0, cuts: [] })
  })
})

describe('Szenen-Marker', () => {
  it('setzen, nicht doppelt, keine Kapitel, gespeichert und entfernt', () => {
    let doc = must(addMarker(createDoc(), { at: 1 * S, label: 'Intro' }))
    const r = addSceneMarkers(doc, [1 * S, 2 * S, 4 * S])
    if (!r.ok) throw new Error(r.error)
    expect(r.info).toEqual({ added: 2, dropped: 0 })
    doc = r.doc
    expect(sceneMarkerCount(doc)).toBe(2)
    expect(chapterMarkers(doc.markers).map((m) => m.label)).toEqual(['Intro'])

    const loaded = parseTimelineProject(
      JSON.parse(JSON.stringify(buildTimelineProject(doc, {}))),
    ).doc
    expect(loaded.markers.filter((m) => m.scene)).toHaveLength(2)
    expect(validateDoc(loaded)).toEqual([])

    const removed = removeSceneMarkers(loaded)
    if (!removed.ok) throw new Error(removed.error)
    expect(removed.info.removed).toBe(2)
    expect(removed.doc.markers.map((m) => m.label)).toEqual(['Intro'])
  })

  it('meldet abweichende Bildrate', () => {
    let doc = putAsset(createDoc(), video('v', 8, 25))
    doc = must(appendMedia(doc, 'v'))
    const c = doc.tracks.find((t) => t.kind === 'video')!.clips[0]
    expect(sceneFpsMismatch(doc, c)).toBe(doc.settings.fps === 25 ? null : 25)
  })
})

describe('ScenePanel', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    api.result = analysis
    api.error = null
    api.calls = []
  })

  function setup() {
    const store = useTimelineStore()
    let doc = putAsset(createDoc(), video('v', 8))
    doc = { ...doc, settings: { ...doc.settings, fps: 30 } }
    doc = must(appendMedia(doc, 'v'))
    store.load(doc)
    const vclip = doc.tracks.find((t) => t.kind === 'video')!.clips[0]
    const wrapper = mount(ScenePanel, { global: { plugins: [i18n] } })
    return { store, wrapper, vclip }
  }

  it('ohne markierten Video-Clip unsichtbar', () => {
    const { wrapper } = setup()
    expect(wrapper.find('[data-testid="scene-panel"]').exists()).toBe(false)
  })

  it('findet, springt an, setzt Marker und teilt bildgenau', async () => {
    const { store, wrapper, vclip } = setup()
    store.select([vclip.id])
    await flushPromises()
    await wrapper.find('[data-testid="scene-detect"]').trigger('click')
    await flushPromises()
    expect(api.calls).toEqual(['v'])
    expect(wrapper.find('[data-testid="scene-result"]').text()).toContain('2')

    await wrapper.find('[data-testid="scene-next"]').trigger('click')
    expect(store.playhead).toBe(2 * S)
    expect(wrapper.find('[data-testid="scene-pos"]').text()).toBe('1 / 2')
    await wrapper.find('[data-testid="scene-next"]').trigger('click')
    expect(store.playhead).toBe(4 * S)
    await wrapper.find('[data-testid="scene-prev"]').trigger('click')
    expect(store.playhead).toBe(2 * S)

    await wrapper.find('[data-testid="scene-apply-markers"]').trigger('click')
    expect(store.doc.markers.filter((m) => m.scene).map((m) => m.at)).toEqual([2 * S, 4 * S])

    await wrapper.find('[data-testid="scene-split"]').trigger('click')
    const pieces = store.doc.tracks.find((t) => t.kind === 'video')!.clips
    expect(pieces.map((c) => c.start)).toEqual([0, 2 * S, 4 * S])
    expect(validateDoc(store.doc)).toEqual([])
    // Ein zweites Teilen findet nichts mehr, die Wechsel bleiben sichtbar.
    await wrapper.find('[data-testid="scene-split"]').trigger('click')
    expect(wrapper.find('[data-testid="scene-note"]').text()).toContain('Kein Wechsel')
    expect(wrapper.find('[data-testid="scene-result"]').text()).toContain('2')

    await wrapper.find('[data-testid="scene-remove-markers"]').trigger('click')
    expect(store.doc.markers.filter((m) => m.scene)).toHaveLength(0)
  })

  it('Empfindlichkeit ändert die Anzahl', async () => {
    const { store, wrapper, vclip } = setup()
    store.select([vclip.id])
    await flushPromises()
    await wrapper.find('[data-testid="scene-detect"]').trigger('click')
    await flushPromises()
    const range = wrapper.find('input[type="range"][data-testid="scene-sensitivity"]')
    await range.setValue('100')
    await range.trigger('input')
    expect(wrapper.find('[data-testid="scene-result"]').text()).toContain('3')
  })

  it('altes Backend: verständliche Meldung', async () => {
    api.error = new Error(SCENES_UNSUPPORTED)
    const { store, wrapper, vclip } = setup()
    store.select([vclip.id])
    await flushPromises()
    await wrapper.find('[data-testid="scene-detect"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="scene-error"]').text()).toContain('Server')
  })
})
