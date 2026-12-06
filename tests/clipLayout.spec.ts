import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ClipInspector from '@/components/timeline/ClipInspector.vue'
import { i18n } from '@/i18n'
import { useTimelineStore } from '@/stores/timeline'
import { checkLossless } from '@/timeline/lossless'
import {
  appendMedia,
  createDoc,
  MIN_LAYOUT_SCALE,
  normalizeLayout,
  putAsset,
  setClipLayout,
  splitClip,
  updateTrack,
  validateDoc,
  type AssetRef,
  type OpResult,
  type TimelineDoc,
  type VideoClip,
} from '@/timeline/model'

const S = 1_000_000
const asset = (id: string): AssetRef => ({
  id,
  kind: 'video',
  name: `${id}.mp4`,
  duration: 10 * S,
  width: 1280,
  height: 720,
  fps: 25,
  hasAudio: false,
})
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const error = (r: OpResult) => (r.ok ? null : r.error)
const videos = (doc: TimelineDoc): VideoClip[] =>
  (doc.tracks.find((t) => t.kind === 'video')?.clips ?? []) as VideoClip[]
const oneClip = (): TimelineDoc => must(appendMedia(putAsset(createDoc(), asset('a')), 'a'))

describe('setClipLayout', () => {
  it('setzt Größe, Lage und Deckkraft in gültigen Grenzen', () => {
    const doc = oneClip()
    const id = videos(doc)[0].id
    const next = must(setClipLayout(doc, id, { x: 1.4, y: -1, scale: 0.001, opacity: 0.5 }))
    expect(videos(next)[0].layout).toEqual({ x: 1, y: 0, scale: MIN_LAYOUT_SCALE, opacity: 0.5 })
    expect(validateDoc(next)).toEqual([])
    // Unverändert: dasselbe Dokument (kein Rückgängig-Schritt).
    expect(must(setClipLayout(next, id, { x: 1, y: 0, scale: 0.05, opacity: 0.5 }))).toBe(next)
  })

  it('volle Größe und Deckkraft (oder null) hebt die Lage auf', () => {
    const doc = oneClip()
    const id = videos(doc)[0].id
    const small = must(setClipLayout(doc, id, { x: 0.2, y: 0.2, scale: 0.4, opacity: 1 }))
    const full = must(setClipLayout(small, id, { x: 0.2, y: 0.2, scale: 1, opacity: 1 }))
    expect(videos(full)[0]).not.toHaveProperty('layout')
    expect(videos(must(setClipLayout(small, id, null)))[0]).not.toHaveProperty('layout')
    expect(must(setClipLayout(doc, id, null))).toBe(doc)
    expect(normalizeLayout({ x: NaN, y: 0, scale: 0.5, opacity: 1 })).toBeNull()
    // Nur durchscheinend, volle Größe: bleibt.
    expect(normalizeLayout({ x: 0.5, y: 0.5, scale: 1, opacity: 0.3 })?.opacity).toBe(0.3)
  })

  it('bleibt beim Teilen an beiden Teilen; lehnt Unpassendes ab', () => {
    const doc = oneClip()
    const id = videos(doc)[0].id
    const small = must(setClipLayout(doc, id, { x: 0.2, y: 0.2, scale: 0.4, opacity: 1 }))
    const parts = videos(must(splitClip(small, id, 4 * S)))
    expect(parts.map((c) => c.layout?.scale)).toEqual([0.4, 0.4])
    expect(error(setClipLayout(doc, 'nix', null))).toBe('clip-not-found')
    const locked = must(updateTrack(doc, doc.tracks[0].id, { locked: true }))
    expect(error(setClipLayout(locked, id, null))).toBe('track-locked')
    // Ungültige Werte im Dokument fallen bei der Prüfung auf.
    const broken = structuredClone(small)
    ;(broken.tracks[0].clips[0] as VideoClip).layout = { x: 0.5, y: 0.5, scale: 3, opacity: 1 }
    expect(validateDoc(broken).length).toBeGreaterThan(0)
  })

  it('schließt den verlustfreien Export aus', () => {
    const doc = oneClip()
    const small = must(
      setClipLayout(doc, videos(doc)[0].id, { x: 0.5, y: 0.5, scale: 0.5, opacity: 1 }),
    )
    expect(checkLossless(small, () => undefined)).toMatchObject({ ok: false, reason: 'layout' })
  })
})

describe('freie Lage', () => {
  it('erlaubt die Mitte von −50 bis 150 % und volle Größe außerhalb der Mitte', () => {
    const doc = oneClip()
    const id = videos(doc)[0].id
    const moved = must(
      setClipLayout(doc, id, { x: -0.8, y: 1.2, scale: 1, opacity: 1, free: true }),
    )
    expect(videos(moved)[0].layout).toEqual({ x: -0.5, y: 1.2, scale: 1, opacity: 1, free: true })
    expect(validateDoc(moved)).toEqual([])
    // Mittig in voller Größe ist dasselbe wie keine Lage.
    const centered = { x: 0.5, y: 0.5, scale: 1, opacity: 1, free: true as const }
    expect(videos(must(setClipLayout(moved, id, centered)))[0]).not.toHaveProperty('layout')
    // Ohne `free` bleibt es beim alten Verhalten.
    expect(normalizeLayout({ x: -0.2, y: 0.5, scale: 0.5, opacity: 1 })?.x).toBe(0)
    expect(normalizeLayout({ x: 0.2, y: 0.5, scale: 1, opacity: 1 })).toBeNull()
  })

  it('die Prüfung kennt die Grenzen', () => {
    const doc = oneClip()
    const broken = structuredClone(doc)
    const clip = broken.tracks[0].clips[0] as VideoClip
    clip.layout = { x: -0.2, y: 0.5, scale: 0.5, opacity: 1 }
    expect(validateDoc(broken).length).toBeGreaterThan(0)
    clip.layout = { x: -0.2, y: 0.5, scale: 0.5, opacity: 1, free: true }
    expect(validateDoc(broken)).toEqual([])
    clip.layout = { x: -0.6, y: 0.5, scale: 0.5, opacity: 1, free: true }
    expect(validateDoc(broken).length).toBeGreaterThan(0)
  })
})

describe('Bild-in-Bild im Feld „Clip“', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('Regler, Ecken und Zurücksetzen; Ziehen ist ein Rückgängig-Schritt', async () => {
    const store = useTimelineStore()
    store.load(oneClip())
    const id = videos(store.doc)[0].id
    store.select([id])
    const wrapper = mount(ClipInspector, { global: { plugins: [i18n] } })
    const clip = () => videos(store.doc)[0]
    const drag = async (field: string, values: number[]) => {
      const input = wrapper.get(`[data-testid=clip-layout-${field}]`)
      for (const v of values) {
        ;(input.element as HTMLInputElement).value = String(v)
        await input.trigger('input')
      }
      await input.trigger('change')
    }
    // Volle Größe: nichts zurückzusetzen, aber verschiebbar (−50 … 150 %).
    const x = wrapper.get('[data-testid=clip-layout-x]')
    expect(x.attributes('disabled')).toBeUndefined()
    expect(x.attributes('min')).toBe('-50')
    expect(x.attributes('max')).toBe('150')
    expect(wrapper.find('[data-testid=clip-layout-reset]').exists()).toBe(false)

    // In voller Größe nach links und nach unten schieben.
    await drag('x', [40, 20])
    await drag('y', [70])
    expect(clip().layout).toEqual({ x: 0.2, y: 0.7, scale: 1, opacity: 1, free: true })
    await drag('x', [-50])
    expect(clip().layout).toMatchObject({ x: -0.5 })
    store.undo()
    expect(clip().layout).toMatchObject({ x: 0.2 })
    await wrapper.get('[data-testid=clip-layout-reset]').trigger('click')
    expect(clip()).not.toHaveProperty('layout')

    await drag('scale', [80, 60, 40])
    expect(clip().layout).toEqual({ x: 0.5, y: 0.5, scale: 0.4, opacity: 1, free: true })
    store.undo()
    expect(clip()).not.toHaveProperty('layout')
    store.redo()

    await drag('x', [80])
    await drag('opacity', [70])
    expect(clip().layout).toEqual({ x: 0.8, y: 0.5, scale: 0.4, opacity: 0.7, free: true })

    await wrapper.get('[data-testid=clip-layout-bottomRight]').trigger('click')
    expect(clip().layout).toEqual({ x: 0.77, y: 0.77, scale: 0.4, opacity: 0.7, free: true })
    await wrapper.get('[data-testid=clip-layout-reset]').trigger('click')
    expect(clip()).not.toHaveProperty('layout')

    // Ecke aus voller Größe: auf ein Drittel verkleinert.
    await wrapper.get('[data-testid=clip-layout-topLeft]').trigger('click')
    expect(clip().layout).toEqual({ x: 0.195, y: 0.195, scale: 0.33, opacity: 1, free: true })
  })

  it('Ecke bei einem Hochkant-Video: Abstand vom Bild, nicht vom Rahmen', async () => {
    const store = useTimelineStore()
    const tall: AssetRef = { ...asset('t'), width: 720, height: 1280 }
    store.load(must(appendMedia(putAsset(createDoc(), tall), 't')))
    const id = videos(store.doc)[0].id
    store.select([id])
    const wrapper = mount(ClipInspector, { global: { plugins: [i18n] } })
    await wrapper.get('[data-testid=clip-layout-topLeft]').trigger('click')
    const { width, height } = store.doc.settings
    // Bild im Rahmen ein Drittel × Projektformat, eingepasst.
    const k = Math.min((width * 0.33) / 720, (height * 0.33) / 1280)
    const w = (720 * k) / width
    expect(videos(store.doc)[0].layout?.x).toBeCloseTo(0.03 + w / 2, 4)
    expect(videos(store.doc)[0].layout?.y).toBeCloseTo(0.03 + (1280 * k) / height / 2, 4)
  })

  it('eine Lage von früher wird beim Ändern umgerechnet, das Bild springt nicht', async () => {
    const store = useTimelineStore()
    // Früher: Mitte (1, 0) hielt das Bild in der Ecke oben rechts (ganz im Format).
    const base = oneClip()
    const old = must(
      setClipLayout(base, videos(base)[0].id, { x: 1, y: 0, scale: 0.4, opacity: 1 }),
    )
    store.load(old)
    const id = videos(store.doc)[0].id
    store.select([id])
    const wrapper = mount(ClipInspector, { global: { plugins: [i18n] } })
    // Die Regler zeigen die Mitte, an der das Bild wirklich liegt.
    expect((wrapper.get('[data-testid=clip-layout-x]').element as HTMLInputElement).value).toBe(
      '80',
    )
    const input = wrapper.get('[data-testid=clip-layout-opacity]')
    ;(input.element as HTMLInputElement).value = '50'
    await input.trigger('input')
    await input.trigger('change')
    expect(videos(store.doc)[0].layout).toEqual({
      x: 0.8,
      y: 0.2,
      scale: 0.4,
      opacity: 0.5,
      free: true,
    })
  })
})
