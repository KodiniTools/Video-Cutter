import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ClipInspector from '@/components/timeline/ClipInspector.vue'
import { i18n } from '@/i18n'
import { FACES_UNSUPPORTED, fetchFaces, type FaceTrack } from '@/lib/facesApi'
import { useTimelineStore } from '@/stores/timeline'
import {
  appendMedia,
  createDoc,
  putAsset,
  type AssetRef,
  type OpResult,
  type TimelineDoc,
  type VideoClip,
} from '@/timeline/model'

vi.mock('@/lib/facesApi', async (original) => ({
  ...(await original<typeof import('@/lib/facesApi')>()),
  fetchFaces: vi.fn(),
}))

const S = 1_000_000
const asset = (id: string): AssetRef => ({
  id,
  kind: 'video',
  name: `${id}.mp4`,
  duration: 10 * S,
  width: 1920,
  height: 1080,
  fps: 25,
  hasAudio: false,
})
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const videos = (doc: TimelineDoc): VideoClip[] =>
  (doc.tracks.find((t) => t.kind === 'video')?.clips ?? []) as VideoClip[]

/** Zwei Querformat-Clips hintereinander; das Projekt ist hochkant oder quer. */
function project(portrait: boolean): TimelineDoc {
  const withAssets = putAsset(putAsset(createDoc(), asset('a')), asset('b'))
  const doc = must(appendMedia(must(appendMedia(withAssets, 'a')), 'b'))
  // Das erste Video gibt dem leeren Projekt sein Format: danach erst umstellen.
  const size = portrait ? { width: 1080, height: 1920 } : { width: 1280, height: 720 }
  return { ...doc, settings: { ...doc.settings, ...size } }
}

/** Gesicht im Halbsekunden-Raster; `x(t)` gibt die Mitte. */
function track(seconds: number, x: (t: number) => number): FaceTrack {
  const faces = []
  for (let i = 0; i <= seconds * 2; i++) faces.push({ t: i / 2, x: x(i / 2), y: 0.4, size: 0.3 })
  return { step: 0.5, duration: seconds, faces }
}

const faces = vi.mocked(fetchFaces)

function setup(portrait = true) {
  const store = useTimelineStore()
  store.load(project(portrait))
  store.select([videos(store.doc)[0].id])
  const wrapper = mount(ClipInspector, { global: { plugins: [i18n] } })
  const button = () => wrapper.find('[data-testid=clip-crop-follow]')
  const status = () => wrapper.find('[data-testid=clip-crop-follow-status]')
  return { store, wrapper, button, status }
}

describe('Gesicht mitführen im Feld „Clip“', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    i18n.global.locale.value = 'de'
    faces.mockReset()
  })

  it('zeigt den Knopf nur, wenn der Clip das Projektformat nicht schon füllt', () => {
    expect(setup(true).button().exists()).toBe(true)
    setActivePinia(createPinia())
    expect(setup(false).button().exists()).toBe(false)
  })

  it('bewegtes Gesicht: Ausschnitt mit Punkten, ein Rückgängig-Schritt, Meldung', async () => {
    let finish: (value: FaceTrack) => void = () => undefined
    faces.mockReturnValue(new Promise<FaceTrack>((resolve) => (finish = resolve)))
    const { store, wrapper, button, status } = setup()
    await button().trigger('click')
    // Solange der Server rechnet, ist der Knopf gesperrt.
    expect(button().attributes('disabled')).toBeDefined()
    expect(button().text()).toBe(i18n.global.t('timeline.clipInspector.followWorking'))
    finish(track(10, (t) => 0.2 + 0.06 * t))
    await flushPromises()

    expect(faces).toHaveBeenCalledWith('a', expect.any(AbortSignal))
    const crop = videos(store.doc)[0].crop
    expect(crop?.height).toBe(1)
    expect(crop?.width).toBeCloseTo(0.3164, 3)
    expect(crop?.keys?.length).toBeGreaterThan(1)
    expect(videos(store.doc)[1].crop).toBeUndefined()
    expect(status().attributes('role')).toBe('status')
    expect(status().text()).toBe(i18n.global.t('timeline.clipInspector.followDone', { share: 100 }))
    expect(wrapper.get('[data-testid=clip-crop-follow-on]').text()).toContain(
      String(crop?.keys?.length),
    )
    expect(button().attributes('disabled')).toBeUndefined()
    expect(button().text()).toBe(i18n.global.t('timeline.clipInspector.followAgain'))

    store.undo()
    expect(videos(store.doc)[0].crop).toBeUndefined()
  })

  it('beendet dabei die Wahl des Ausschnitts in der Vorschau', async () => {
    faces.mockResolvedValue(track(10, () => 0.7))
    const { store, wrapper, button } = setup()
    await wrapper.get('[data-testid=clip-crop-pick]').trigger('click')
    expect(store.cropEditing).toBe(videos(store.doc)[0].id)
    await button().trigger('click')
    await flushPromises()
    expect(store.cropEditing).toBeNull()
    // Ruhiges Gesicht: fester Ausschnitt ohne Punkte.
    expect(videos(store.doc)[0].crop?.keys).toBeUndefined()
    expect(wrapper.get('[data-testid=clip-crop-follow-status]').text()).toBe(
      i18n.global.t('timeline.clipInspector.followStill', { share: 100 }),
    )
  })

  it('kein Gesicht gefunden: Fehlermeldung, Clip bleibt unverändert', async () => {
    faces.mockResolvedValue({ step: 0.5, duration: 10, faces: [] })
    const { store, button, status } = setup()
    await button().trigger('click')
    await flushPromises()
    expect(videos(store.doc)[0].crop).toBeUndefined()
    expect(status().attributes('role')).toBe('alert')
    expect(status().text()).toBe(i18n.global.t('timeline.clipInspector.followNone'))
    expect(store.canUndo).toBe(false)
  })

  it('veraltetes Backend und andere Fehler haben eigene Meldungen', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { button, status } = setup()

    faces.mockRejectedValueOnce(new Error(FACES_UNSUPPORTED))
    await button().trigger('click')
    await flushPromises()
    expect(status().text()).toBe(i18n.global.t('timeline.clipInspector.followOutdated'))
    expect(log).not.toHaveBeenCalled()

    faces.mockRejectedValueOnce(new Error('kaputt'))
    await button().trigger('click')
    await flushPromises()
    expect(status().attributes('role')).toBe('alert')
    expect(status().text()).toBe(i18n.global.t('timeline.clipInspector.followFailed'))
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

  it('die Meldung gehört zum Clip; der Lauf wirkt auch nach einem Wechsel der Markierung', async () => {
    let finish: (value: FaceTrack) => void = () => undefined
    faces.mockReturnValue(new Promise<FaceTrack>((resolve) => (finish = resolve)))
    const { store, button, status } = setup()
    const [first, second] = videos(store.doc).map((c) => c.id)
    await button().trigger('click')

    // Während der Server rechnet, wird der zweite Clip markiert.
    store.select([second])
    await flushPromises()
    finish(track(10, (t) => 0.2 + 0.06 * t))
    await flushPromises()

    expect(videos(store.doc)[0].crop?.keys?.length).toBeGreaterThan(1)
    expect(videos(store.doc)[1].crop).toBeUndefined()
    expect(status().exists()).toBe(false)
    store.select([first])
    await flushPromises()
    expect(status().text()).toBe(i18n.global.t('timeline.clipInspector.followDone', { share: 100 }))
  })
})
