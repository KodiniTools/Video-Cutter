import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/lib/mediaApi', () => ({
  UPLOAD_ABORTED: 'UPLOAD_ABORTED',
  uploadMedia: vi.fn(),
  deleteMedia: vi.fn(() => Promise.resolve()),
}))

import ClipInspector from '@/components/timeline/ClipInspector.vue'
import { i18n } from '@/i18n'
import { useClipDefaultStore } from '@/stores/clipDefault'
import { useTimelineStore } from '@/stores/timeline'
import {
  applyClipDefault,
  clipDefaultFrom,
  clipDefaultPending,
  matchesClipDefault,
  parseClipDefault,
  type ClipDefault,
} from '@/timeline/clipDefault'
import {
  appendMedia,
  createDoc,
  putAsset,
  setClipFadeOut,
  setClipTransition,
  updateTrack,
  validateDoc,
  type AssetRef,
  type AudioClip,
  type OpResult,
  type TimelineDoc,
  type VideoClip,
} from '@/timeline/model'

const S = 1_000_000
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const video = (id: string, seconds: number): AssetRef => ({
  id,
  kind: 'video',
  name: `${id}.mp4`,
  duration: seconds * S,
  width: 1280,
  height: 720,
  fps: 30,
  hasAudio: true,
})
const videos = (d: TimelineDoc) =>
  d.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips as VideoClip[])
const audios = (d: TimelineDoc) =>
  d.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips as AudioClip[])

/** Zwei Videos hintereinander, beide mit eigenem Ton. */
function twoVideos(): TimelineDoc {
  let doc = putAsset(putAsset(createDoc(), video('a', 8)), video('b', 6))
  doc = must(appendMedia(doc, 'a'))
  return must(appendMedia(doc, 'b'))
}

const example: ClipDefault = {
  transition: { preset: 'fade', duration: 2 * S },
  fadeOut: { duration: 3 * S },
}

describe('clipDefault', () => {
  it('liest nur die gewählten Teile aus einem Video', () => {
    let doc = twoVideos()
    const first = videos(doc)[0]
    doc = must(setClipTransition(doc, first.id, { preset: 'fade', duration: 2 * S }))
    doc = must(setClipFadeOut(doc, first.id, { duration: 3 * S }))
    const v = videos(doc)[0]
    expect(clipDefaultFrom(doc, v, ['transition', 'fadeOut'])).toEqual(example)
    expect(clipDefaultFrom(doc, v, ['color'])).toEqual({ color: null })
    expect(clipDefaultFrom(doc, v, [])).toBeNull()
    expect(clipDefaultFrom(doc, v, ['audio'])).toEqual({
      audio: { gain: 1, fadeIn: null, fadeOut: null },
    })
  })

  it('prüft gespeicherte Standards', () => {
    expect(parseClipDefault(example)).toEqual(example)
    expect(parseClipDefault({ transition: null })).toEqual({ transition: null })
    expect(parseClipDefault({})).toBeNull()
    expect(parseClipDefault({ transition: { preset: 'wobble', duration: S } })).toBeNull()
    expect(parseClipDefault({ fadeOut: { duration: -1 } })).toBeNull()
    expect(parseClipDefault({ color: { brightness: 2, contrast: 0, saturation: 0 } })).toBeNull()
    expect(
      parseClipDefault({
        audio: { gain: 0.5, fadeIn: { duration: S, curve: 'tri' }, fadeOut: null },
      }),
    ).toEqual({ audio: { gain: 0.5, fadeIn: { duration: S, curve: 'tri' }, fadeOut: null } })
    expect(parseClipDefault({ audio: { gain: 0.5, fadeIn: null } })).toBeNull()
    expect(parseClipDefault('x')).toBeNull()
  })

  it('wendet den Standard auf alle Videos an, andere Einstellungen bleiben', () => {
    const doc = twoVideos()
    expect(clipDefaultPending(doc, example)).toBe(2)
    const r = applyClipDefault(doc, example)
    expect(r.changed).toBe(2)
    for (const v of videos(r.doc)) {
      expect(v.transitionIn).toEqual({ preset: 'fade', duration: 2 * S })
      expect(v.fadeOut).toEqual({ duration: 3 * S })
      expect(v.color).toBeUndefined()
      expect(matchesClipDefault(r.doc, v, example)).toBe(true)
    }
    expect(validateDoc(r.doc)).toEqual([])
    // Zweites Anwenden ändert nichts.
    const again = applyClipDefault(r.doc, example)
    expect(again.changed).toBe(0)
    expect(again.doc).toBe(r.doc)
  })

  it('„aus“ im Standard entfernt die Einstellung', () => {
    const doc = applyClipDefault(twoVideos(), example).doc
    const off = applyClipDefault(doc, { transition: null })
    expect(off.changed).toBe(2)
    expect(videos(off.doc).every((v) => !v.transitionIn && v.fadeOut)).toBe(true)
  })

  it('setzt Lautstärke und Ton-Blende des eigenen Tons', () => {
    const def: ClipDefault = {
      audio: { gain: 0.5, fadeIn: { duration: 2 * S, curve: 'tri' }, fadeOut: null },
    }
    const r = applyClipDefault(twoVideos(), def)
    expect(r.changed).toBe(2)
    for (const a of audios(r.doc)) {
      expect(a.gain).toBe(0.5)
      expect(a.fadeIn).toEqual({ duration: 2 * S, curve: 'tri' })
      expect(a.fadeOut).toBeUndefined()
    }
  })

  it('nur die angegebenen Clips; gesperrte Spuren bleiben', () => {
    const doc = twoVideos()
    const [first] = videos(doc)
    const only = applyClipDefault(doc, example, new Set([first.id]))
    expect(only.changed).toBe(1)
    expect(videos(only.doc)[1].transitionIn).toBeUndefined()

    const track = doc.tracks.find((t) => t.kind === 'video')!
    const locked = must(updateTrack(doc, track.id, { locked: true }))
    expect(applyClipDefault(locked, example).changed).toBe(0)
  })
})

describe('Video-Standard im Feld „Clip“', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  function setup() {
    const store = useTimelineStore()
    store.load(twoVideos())
    const first = videos(store.doc)[0]
    store.setClipTransition(first.id, { preset: 'fade', duration: 2 * S })
    store.setClipFadeOut(first.id, { duration: 3 * S })
    store.select([first.id])
    const wrapper = mount(ClipInspector, { global: { plugins: [i18n] } })
    return { store, wrapper }
  }

  it('speichert, wendet auf alle an (ein Rückgängig-Schritt) und gilt für neue Videos', async () => {
    const { store, wrapper } = setup()
    expect(wrapper.find('[data-testid="clip-default-status"]').text()).toContain('Kein Standard')
    await wrapper.find('[data-testid="clip-default-save"]').trigger('click')
    const saved = useClipDefaultStore().value
    expect(saved).toEqual(example)
    expect(JSON.parse(localStorage.getItem('videoCutter.clipDefault')!)).toEqual(example)
    expect(videos(store.doc)[1].transitionIn).toEqual({ preset: 'fade', duration: 2 * S })
    expect(videos(store.doc)[1].fadeOut).toEqual({ duration: 3 * S })
    expect(wrapper.find('[data-testid="clip-default-note"]').text()).toContain('1 Video')
    expect(wrapper.find('[data-testid="clip-default-summary"]').text()).toContain('2,0 s')
    expect(wrapper.find('[data-testid="clip-default-status"]').text()).toContain('entspricht')

    store.undo()
    expect(videos(store.doc)[1].transitionIn).toBeUndefined()
    store.redo()

    // Neues Video übernimmt den Standard, im selben Schritt wie das Einfügen.
    store.load(putAsset(store.doc, video('c', 4)))
    expect(store.appendMedia('c')).toBe(true)
    const added = videos(store.doc).at(-1)!
    expect(added.asset).toBe('c')
    expect(added.transitionIn).toEqual({ preset: 'fade', duration: 2 * S })
    store.undo()
    expect(videos(store.doc).some((v) => v.asset === 'c')).toBe(false)
  })

  it('wählbare Teile, Anwenden auf abweichende Videos und Aufheben', async () => {
    const { store, wrapper } = setup()
    await wrapper.find('[data-testid="clip-default-part-fadeOut"]').setValue(false)
    await wrapper.find('[data-testid="clip-default-save"]').trigger('click')
    expect(useClipDefaultStore().value).toEqual({ transition: example.transition })
    expect(videos(store.doc)[1].fadeOut).toBeUndefined()

    // Zweites Video einzeln ändern: weicht ab, „Auf alle anwenden“ holt es zurück.
    const second = videos(store.doc)[1]
    store.setClipTransition(second.id, null)
    await wrapper.vm.$nextTick()
    const apply = wrapper.find('[data-testid="clip-default-apply"]')
    expect(apply.text()).toContain('(1)')
    await apply.trigger('click')
    await wrapper.vm.$nextTick()
    expect(videos(store.doc)[1].transitionIn).toEqual(example.transition)
    expect(wrapper.find('[data-testid="clip-default-apply"]').attributes('disabled')).toBeDefined()

    await wrapper.find('[data-testid="clip-default-clear"]').trigger('click')
    expect(useClipDefaultStore().value).toBeNull()
    expect(localStorage.getItem('videoCutter.clipDefault')).toBeNull()
    expect(videos(store.doc)[1].transitionIn).toEqual(example.transition)
  })

  it('ohne Standard bleiben neue Videos ohne Vorgaben', () => {
    const store = useTimelineStore()
    store.load(putAsset(createDoc(), video('a', 4)))
    expect(store.appendMedia('a')).toBe(true)
    expect(videos(store.doc)[0].transitionIn).toBeUndefined()
  })
})
