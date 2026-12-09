import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TimelineView from '@/components/timeline/TimelineView.vue'
import { i18n } from '@/i18n'
import { addImageAsset, ImageAssetError } from '@/lib/imageAssets'
import { MEDIA_IMAGE_UNSUPPORTED, UPLOAD_ABORTED, type MediaView } from '@/lib/mediaApi'
import { useMediaPoolStore } from '@/stores/mediaPool'
import { useTimelineStore } from '@/stores/timeline'
import { clipGraphic } from '@/timeline/graphics'
import {
  addMarker,
  addTrack,
  createDoc,
  insertClip,
  markerClipIds,
  type Clip,
  type OpResult,
  type OverlayClip,
  type TimelineDoc,
} from '@/timeline/model'

vi.mock('@/lib/imageAssets', async (original) => ({
  ...(await original<typeof import('@/lib/imageAssets')>()),
  addImageAsset: vi.fn(),
}))

const S = 1_000_000
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const text = (id: string, start: number): OverlayClip => ({
  id,
  kind: 'text',
  start,
  duration: 2 * S,
  data: { text: id },
})
/** Eine Ebenen-Spur mit dem Text „alt“ bei 1 s und ein Marker „m“ bei 5 s. */
function base(): TimelineDoc {
  let doc = must(addTrack(createDoc(), { id: 'T1', kind: 'overlay', name: 'T1' }))
  doc = must(insertClip(doc, 'T1', text('alt', S)))
  return must(addMarker(doc, { id: 'm', at: 5 * S, label: 'Drop' }))
}
const clips = (doc: TimelineDoc): Clip[] => doc.tracks.flatMap((t) => t.clips as Clip[])
const graphics = (doc: TimelineDoc): OverlayClip[] =>
  clips(doc).filter((c): c is OverlayClip => c.kind === 'graphic')
const imageOf = (clip: OverlayClip) => clipGraphic(clip.data).image
const photo = (name = 'foto.png') => new File(['x'], name, { type: 'image/png' })

/** Datei im versteckten Dateifeld der Werkzeugleiste wählen. */
async function choose(wrapper: VueWrapper, file: File): Promise<void> {
  const input = wrapper.get('[data-testid=timeline-image-input]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await flushPromises()
}

function setup() {
  const store = useTimelineStore()
  store.load(base())
  const pool = useMediaPoolStore()
  const upload = vi.spyOn(pool, 'addImage')
  const wrapper = mount(TimelineView, { global: { plugins: [i18n] }, attachTo: document.body })
  const input = wrapper.get('[data-testid=timeline-image-input]').element as HTMLInputElement
  const opened = vi.spyOn(input, 'click').mockImplementation(() => undefined)
  const hint = () => wrapper.find('.toolbar .hint')
  return { store, upload, wrapper, opened, hint }
}

const browserImage = vi.mocked(addImageAsset)

describe('Eigenes Bild in der Timeline laden', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    i18n.global.locale.value = 'de'
    browserImage.mockReset()
    document.body.innerHTML = ''
  })

  it('Knopf „+ Bild“ öffnet das Dateifeld; das Bild liegt danach am Abspielkopf', async () => {
    const { store, upload, wrapper, opened } = setup()
    upload.mockResolvedValue({ id: 'img1' } as MediaView)
    store.seek(8 * S)
    await wrapper.get('[data-testid=timeline-add-image]').trigger('click')
    expect(opened).toHaveBeenCalledTimes(1)

    const file = photo()
    await choose(wrapper, file)
    expect(upload).toHaveBeenCalledWith(file, { quietUnsupported: true })
    expect(browserImage).not.toHaveBeenCalled()
    const [clip] = graphics(store.doc)
    expect(imageOf(clip)).toBe('img1')
    expect(clip.start).toBe(8 * S)
    expect(clip.marker).toBeUndefined()
    // Ein Rückgängig-Schritt nimmt das Bild wieder weg.
    store.undo()
    expect(graphics(store.doc)).toEqual([])
  })

  it('sperrt den Knopf, solange das Bild lädt', async () => {
    const { upload, wrapper } = setup()
    let finish: (value: MediaView) => void = () => undefined
    upload.mockReturnValue(new Promise<MediaView>((resolve) => (finish = resolve)))
    const button = wrapper.get('[data-testid=timeline-add-image]')
    await choose(wrapper, photo())
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.text()).toBe(i18n.global.t('graphics.image.loading'))
    // Eine zweite Datei währenddessen wird nicht angenommen.
    await choose(wrapper, photo('zwei.png'))
    expect(upload).toHaveBeenCalledTimes(1)
    finish({ id: 'img1' } as MediaView)
    await flushPromises()
    expect(button.attributes('disabled')).toBeUndefined()
    expect(button.text()).toBe(i18n.global.t('timeline.addImage'))
  })

  it('älteres Backend: das Bild bleibt nur im Browser', async () => {
    const { store, upload, wrapper, hint } = setup()
    upload.mockRejectedValue(new Error(MEDIA_IMAGE_UNSUPPORTED))
    browserImage.mockResolvedValue({ id: 'lokal' } as Awaited<ReturnType<typeof addImageAsset>>)
    const file = photo()
    await choose(wrapper, file)
    expect(browserImage).toHaveBeenCalledWith(file)
    expect(graphics(store.doc).map(imageOf)).toEqual(['lokal'])
    expect(hint().exists()).toBe(false)
  })

  it('Auswahl „Bild“ in der Marker-Zeile legt das Bild am Marker an und bindet es', async () => {
    const { store, upload, wrapper, opened } = setup()
    upload.mockResolvedValue({ id: 'img2' } as MediaView)
    await wrapper.get('[data-marker=m]').trigger('click')
    const select = wrapper.get('[data-testid=timeline-marker-add]')
    ;(select.element as HTMLSelectElement).value = 'image'
    await select.trigger('change')
    expect(opened).toHaveBeenCalledTimes(1)
    expect((select.element as HTMLSelectElement).value).toBe('')

    store.seek(0)
    await choose(wrapper, photo())
    const [clip] = graphics(store.doc)
    expect(imageOf(clip)).toBe('img2')
    expect(clip.start).toBe(5 * S)
    expect(markerClipIds(store.doc, 'm')).toEqual([clip.id])

    // Das nächste Bild über „+ Bild“ gehört wieder an den Abspielkopf.
    upload.mockResolvedValue({ id: 'img3' } as MediaView)
    store.seek(9 * S)
    await choose(wrapper, photo('drei.png'))
    const next = graphics(store.doc).find((c) => imageOf(c) === 'img3')
    expect(next?.start).toBe(9 * S)
    expect(next?.marker).toBeUndefined()
  })

  it('Ersetzen-Modus: das Bild tritt an die Stelle des wartenden Elements', async () => {
    const { store, upload, wrapper } = setup()
    upload.mockResolvedValue({ id: 'img4' } as MediaView)
    store.select(['alt'])
    await flushPromises()
    await wrapper.get('[data-testid=timeline-replace]').trigger('click')
    expect(store.replaceTarget).not.toBeNull()
    await choose(wrapper, photo())
    const [clip] = graphics(store.doc)
    expect(imageOf(clip)).toBe('img4')
    expect(clip.start).toBe(S)
    expect(clips(store.doc).some((c) => c.id === 'alt')).toBe(false)
    expect(store.replaceTarget).toBeNull()
  })

  it('Fehler stehen als Hinweis in der Leiste; ein Abbruch bleibt still', async () => {
    const { store, upload, wrapper, hint } = setup()
    const file = photo('riesig.png')

    upload.mockRejectedValueOnce(new ImageAssetError('type', 'falsch'))
    await choose(wrapper, file)
    expect(hint().text()).toBe(i18n.global.t('graphics.image.errors.type', { name: 'riesig.png' }))

    upload.mockRejectedValueOnce(new Error('Server sagt nein'))
    await choose(wrapper, file)
    expect(hint().text()).toBe('Server sagt nein')

    upload.mockRejectedValueOnce(new Error(UPLOAD_ABORTED))
    await choose(wrapper, file)
    expect(hint().text()).toBe(
      i18n.global.t('graphics.image.errors.decode', { name: 'riesig.png' }),
    )

    expect(graphics(store.doc)).toEqual([])
    // Danach lässt sich wieder ein Bild laden.
    upload.mockResolvedValueOnce({ id: 'img5' } as MediaView)
    await choose(wrapper, file)
    expect(graphics(store.doc).map(imageOf)).toEqual(['img5'])
    expect(hint().exists()).toBe(false)
  })
})
