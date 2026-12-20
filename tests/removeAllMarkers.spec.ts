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
import {
  addMarker,
  addTrack,
  bindClipsToMarker,
  createDoc,
  findClip,
  insertClip,
  removeMarkers,
  setMarkerEffect,
  validateDoc,
  type OpResult,
  type OverlayClip,
  type TimelineDoc,
} from '@/timeline/model'

const S = 1_000_000
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const text = (id: string, start: number): OverlayClip => ({
  id,
  kind: 'text',
  start,
  duration: S,
  data: { text: id },
})

/** Text „a“ am Takt-Marker „b1“, dazu ein normaler Marker „m“ und ein zweiter Takt-Marker. */
function doc(): TimelineDoc {
  let d = must(addTrack(createDoc(), { id: 'T1', kind: 'overlay', name: 'T1' }))
  d = must(insertClip(d, 'T1', text('a', 0)))
  d = must(addMarker(d, { id: 'm', at: 1 * S, label: 'Intro' }))
  d = must(addMarker(d, { id: 'b1', at: 2 * S, beat: true }))
  d = must(addMarker(d, { id: 'b2', at: 3 * S, beat: true }))
  d = must(setMarkerEffect(d, 'b2', { kind: 'flash' }))
  return must(bindClipsToMarker(d, 'b1', ['a']))
}

describe('Mehrere Marker löschen', () => {
  it('löscht alle Marker, Elemente bleiben liegen und sind nicht mehr gebunden', () => {
    const before = doc()
    expect(findClip(before, 'a')?.clip.marker).toBe('b1')
    const next = must(removeMarkers(before))
    expect(next.markers).toEqual([])
    const a = findClip(next, 'a')!.clip
    expect(a.marker).toBeUndefined()
    expect(a.start).toBe(2 * S)
    expect(validateDoc(next)).toEqual([])
  })

  it('nur gewählte Marker; nichts zu tun = dasselbe Dokument', () => {
    const before = doc()
    const next = must(removeMarkers(before, (m) => m.beat === true))
    expect(next.markers.map((m) => m.id)).toEqual(['m'])
    expect(must(removeMarkers(next, (m) => m.beat === true))).toBe(next)
  })
})

describe('Knopf „Alle Marker löschen“ in der Marker-Zeile', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('löscht alle in einem Schritt, Rückgängig holt sie zurück', async () => {
    const store = useTimelineStore()
    store.load(doc())
    const wrapper = mount(TimelineView, { global: { plugins: [i18n] }, attachTo: document.body })
    const button = wrapper.get('[data-testid="timeline-markers-clear"]')
    expect(button.text()).toContain('(3)')
    await button.trigger('click')
    expect(store.doc.markers).toEqual([])
    expect(wrapper.text()).toContain('3 Marker gelöscht')
    expect(wrapper.find('[data-testid="timeline-markers-clear"]').exists()).toBe(false)
    store.undo()
    expect(store.doc.markers.map((m) => m.id)).toEqual(['m', 'b1', 'b2'])
    expect(findClip(store.doc, 'a')?.clip.marker).toBe('b1')
    wrapper.unmount()
  })
})
