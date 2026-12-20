import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/lib/mediaApi', () => ({
  UPLOAD_ABORTED: 'UPLOAD_ABORTED',
  uploadMedia: vi.fn(),
  deleteMedia: vi.fn(() => Promise.resolve()),
}))

import TimelineView from '@/components/timeline/TimelineView.vue'
import { i18n } from '@/i18n'
import { useTimelineStore } from '@/stores/timeline'
import { addBeatMarkers } from '@/timeline/beats'
import {
  addMarker,
  createDoc,
  markerEffectsIntensity,
  setMarkerEffect,
  setMarkerEffectsIntensity,
  type OpResult,
  type TimelineDoc,
} from '@/timeline/model'

const S = 1_000_000
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}

/** Drei Marker: zwei mit Effekt (einer davon Takt-Marker), einer ohne. */
function threeMarkers(): TimelineDoc {
  let doc = must(addMarker(createDoc(), { at: 1 * S, id: 'a' }))
  doc = must(addMarker(doc, { at: 2 * S, id: 'b', beat: true }))
  doc = must(addMarker(doc, { at: 3 * S, id: 'c' }))
  doc = must(setMarkerEffect(doc, 'a', { kind: 'flash' }))
  return must(setMarkerEffect(doc, 'b', { kind: 'sepia' }))
}

describe('Stärke mehrerer Marker-Effekte', () => {
  it('setzt die Stärke aller Effekte, Marker ohne Effekt bleiben', () => {
    const doc = threeMarkers()
    expect(markerEffectsIntensity(doc)).toBe(0.83)
    const next = must(setMarkerEffectsIntensity(doc, 0.4))
    expect(next.markers.map((m) => m.effect?.intensity)).toEqual([0.4, 0.4, undefined])
    expect(next.markers[1].beat).toBe(true)
    expect(next.markers[1].effect?.kind).toBe('sepia')
    // Unverändert: dasselbe Dokument.
    expect(must(setMarkerEffectsIntensity(next, 0.4))).toBe(next)
  })

  it('nur gewählte Marker, Grenzen 5–100 %', () => {
    const doc = threeMarkers()
    const beats = must(setMarkerEffectsIntensity(doc, 0.01, (m) => m.beat === true))
    expect(beats.markers.map((m) => m.effect?.intensity)).toEqual([0.8, 0.05, undefined])
    expect(must(setMarkerEffectsIntensity(doc, 7)).markers[0].effect?.intensity).toBe(1)
    expect(setMarkerEffectsIntensity(doc, Number.NaN).ok).toBe(false)
    expect(markerEffectsIntensity(createDoc())).toBeNull()
  })

  it('Takt-Marker mit eigener Stärke setzen', () => {
    const r = addBeatMarkers(createDoc(), [S, 2 * S], { effect: 'strobe', intensity: 0.25 })
    if (!r.ok) throw new Error(r.error)
    expect(r.doc.markers.map((m) => m.effect?.intensity)).toEqual([0.25, 0.25])
  })
})

describe('Regler „Stärke aller Effekte“ in der Marker-Zeile', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('erscheint ab zwei Effekten und ändert alle in einem Schritt', async () => {
    const store = useTimelineStore()
    store.load(threeMarkers())
    const wrapper = mount(TimelineView, { global: { plugins: [i18n] }, attachTo: document.body })
    const all = wrapper.get('[data-testid="marker-effects-all"]')
    expect(all.text()).toContain('2 Marker')
    const range = all.get('input[type="range"]')
    // Ziehen: nur input-Ereignisse, erst `change` schließt den Zug.
    for (const v of ['0.3', '0.2']) {
      ;(range.element as HTMLInputElement).value = v
      await range.trigger('input')
    }
    await range.trigger('change')
    expect(store.doc.markers.map((m) => m.effect?.intensity)).toEqual([0.2, 0.2, undefined])
    store.undo()
    expect(store.doc.markers.map((m) => m.effect?.intensity)).toEqual([0.8, 0.85, undefined])

    store.load(must(setMarkerEffect(threeMarkers(), 'b', null)))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="marker-effects-all"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
