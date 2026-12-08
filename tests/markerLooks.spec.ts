import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { i18n } from '@/i18n'
import MarkerEffect from '@/components/timeline/MarkerEffect.vue'
import { useTimelineStore } from '@/stores/timeline'
import {
  addMarker,
  createDoc,
  isMarkerEffect,
  MARKER_EFFECTS,
  secondsToTime as s,
  setMarkerEffect,
  type OpResult,
  type TimelineDoc,
} from '@/timeline/model'

const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}

describe('Film-Looks am Marker', () => {
  it('Vintage, Sepia & Co. sind gültig und dürfen bis 60 s dauern', () => {
    const doc = must(addMarker(createDoc(), { id: 'm', at: s(1) }))
    for (const kind of [
      'vintage',
      'sepia',
      'bw',
      'grain',
      'scratches',
      'dust',
      'flicker',
      'glitch',
    ] as const) {
      expect(MARKER_EFFECTS).toContain(kind)
      const next = must(setMarkerEffect(doc, 'm', { kind, duration: s(60) }))
      expect(next.markers[0].effect).toMatchObject({ kind, duration: s(60) })
      expect(isMarkerEffect(next.markers[0].effect)).toBe(true)
    }
    expect(setMarkerEffect(doc, 'm', { kind: 'sepia', duration: s(61) }).ok).toBe(false)
  })

  beforeEach(() => setActivePinia(createPinia()))

  it('Auswahl in zwei Gruppen, Farbe nur bei Arten mit Farbe', async () => {
    const store = useTimelineStore()
    store.doc = must(addMarker(createDoc(), { id: 'm', at: s(1) }))
    const w = mount(MarkerEffect, {
      props: { marker: store.doc.markers[0] },
      global: { plugins: [i18n] },
    })
    expect(w.findAll('optgroup')).toHaveLength(2)
    await w.find('[data-testid="marker-effect-kind"]').setValue('sepia')
    await w.setProps({ marker: store.doc.markers[0] })
    await nextTick()
    expect(store.doc.markers[0].effect?.kind).toBe('sepia')
    expect(w.find('[data-testid="marker-effect-color"]').exists()).toBe(false)
    await w.find('[data-testid="marker-effect-kind"]').setValue('scratches')
    await w.setProps({ marker: store.doc.markers[0] })
    expect(w.find('[data-testid="marker-effect-color"]').exists()).toBe(true)
  })
})
