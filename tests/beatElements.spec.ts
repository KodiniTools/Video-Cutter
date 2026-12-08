import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

vi.mock('@/lib/mediaApi', () => ({
  UPLOAD_ABORTED: 'UPLOAD_ABORTED',
  uploadMedia: vi.fn(),
  deleteMedia: vi.fn(() => Promise.resolve()),
}))

import BeatPanel from '@/components/timeline/BeatPanel.vue'
import { i18n } from '@/i18n'
import { useTimelineStore } from '@/stores/timeline'
import {
  addBeatMarkers,
  beatElementIds,
  pickBeatMarkers,
  placeAtBeatMarkers,
  removeBeatElements,
} from '@/timeline/beats'
import {
  addMarker,
  addTrack,
  createDoc,
  findClip,
  insertClip,
  markerClipIds,
  secondsToTime as s,
  updateMarker,
  validateDoc,
  type Clip,
  type OpResult,
  type OverlayClip,
  type TimelineDoc,
} from '@/timeline/model'

const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const text = (id: string, start: number, duration = s(1)): OverlayClip => ({
  id,
  kind: 'text',
  start,
  duration,
  data: { text: id, color: '#ff0000' },
})
let n = 0
const ids = () => `id${++n}`

/** Ebenen-Spur T1 mit Vorlage „tpl“ bei 0 s; 6 Takt-Marker bei 2, 4, … 12 s; ein normaler Marker bei 3 s. */
function base(duration = s(1)): TimelineDoc {
  let doc = createDoc()
  doc = must(addTrack(doc, { id: 'T1', kind: 'overlay', name: 'T1' }))
  doc = must(insertClip(doc, 'T1', text('tpl', 0, duration)))
  for (let i = 1; i <= 6; i++) doc = must(addMarker(doc, { id: `b${i}`, at: s(2 * i), beat: true }))
  return must(addMarker(doc, { id: 'chapter', at: s(3), label: 'Kapitel' }))
}
const all = { from: 1, to: 6, every: 1 }
const placed = (doc: TimelineDoc): Clip[] =>
  doc.tracks.flatMap((t) => t.clips as Clip[]).filter((c) => c.id !== 'tpl')

beforeEach(() => {
  n = 0
})

describe('Elemente an Takt-Markern: Befehle', () => {
  it('wählt Marker nach Von/Bis/jeder n-te, normale Marker zählen nicht', () => {
    const doc = base()
    expect(pickBeatMarkers(doc, all).map((m) => m.id)).toEqual(['b1', 'b2', 'b3', 'b4', 'b5', 'b6'])
    expect(pickBeatMarkers(doc, { from: 2, to: 6, every: 2 }).map((m) => m.id)).toEqual([
      'b2',
      'b4',
      'b6',
    ])
    expect(pickBeatMarkers(doc, { from: 0, to: 99, every: 0 })).toHaveLength(6)
    expect(pickBeatMarkers(doc, { from: 5, to: 2, every: 1 })).toHaveLength(0)
  })

  it('setzt Kopien mit allen Einstellungen an jeden Marker und bindet sie', () => {
    const r = placeAtBeatMarkers(base(), ['tpl'], all, { ids })
    if (!r.ok) throw new Error(r.error)
    expect(r.info).toEqual({ placed: 6, skipped: 0, shortened: 0 })
    const copies = placed(r.doc)
    expect(copies.map((c) => c.start)).toEqual([2, 4, 6, 8, 10, 12].map(s))
    expect(copies.every((c) => c.kind === 'text' && c.data.color === '#ff0000')).toBe(true)
    expect(markerClipIds(r.doc, 'b3')).toHaveLength(1)
    // Alles auf der Spur der Vorlage, die Vorlage bleibt unverändert und ungebunden.
    expect(r.doc.tracks).toHaveLength(1)
    expect(findClip(r.doc, 'tpl')?.clip.marker).toBeUndefined()
    expect(validateDoc(r.doc)).toEqual([])
  })

  it('ein ganzes Lied: 743 Takt-Marker mit Effekt und an jedem ein Element', () => {
    // 5:15 min bei 141,5 BPM wie im gemeldeten Fall (früher war bei 200 Markern Schluss).
    const times = Array.from({ length: 743 }, (_, i) => Math.round(((i + 1) * s(315)) / 744))
    let doc = must(addTrack(createDoc(), { id: 'T1', kind: 'overlay', name: 'T1' }))
    doc = must(insertClip(doc, 'T1', text('tpl', 0, s(0.2))))
    const started = performance.now()
    const marked = addBeatMarkers(doc, times, { effect: 'flash', ids })
    if (!marked.ok) throw new Error(marked.error)
    expect(marked.info).toEqual({ added: 743, dropped: 0 })
    expect(marked.doc.markers.every((m) => m.beat && m.effect?.kind === 'flash')).toBe(true)
    const r = placeAtBeatMarkers(marked.doc, ['tpl'], { from: 1, to: 743, every: 1 }, { ids })
    if (!r.ok) throw new Error(r.error)
    expect(r.info).toEqual({ placed: 743, skipped: 0, shortened: 0 })
    expect(r.doc.tracks).toHaveLength(1)
    expect(validateDoc(r.doc)).toEqual([])
    expect(performance.now() - started).toBeLessThan(5000)
  })

  it('gesetzte Elemente wandern mit ihrem Marker', () => {
    const r = placeAtBeatMarkers(base(), ['tpl'], all, { ids })
    if (!r.ok) throw new Error(r.error)
    const id = markerClipIds(r.doc, 'b2')[0]
    const moved = must(updateMarker(r.doc, 'b2', { at: s(5) }))
    expect(findClip(moved, id)?.clip.start).toBe(s(5))
  })

  it('kürzt bis zum nächsten gewählten Marker, ohne Kürzen weicht es auf neue Spuren aus', () => {
    const short = placeAtBeatMarkers(base(s(3)), ['tpl'], all, { shorten: true, ids })
    if (!short.ok) throw new Error(short.error)
    expect(short.info.shortened).toBe(5)
    expect(placed(short.doc).map((c) => c.duration)).toEqual([2, 2, 2, 2, 2, 3].map(s))
    // Nur die erste Kopie (2 s) stößt an die Vorlage (0–3 s) und kommt auf eine eigene Spur.
    expect(short.doc.tracks).toHaveLength(2)
    expect(short.doc.tracks[0].clips).toHaveLength(1)

    const long = placeAtBeatMarkers(base(s(3)), ['tpl'], all, { shorten: false, ids })
    if (!long.ok) throw new Error(long.error)
    expect(placed(long.doc).every((c) => c.duration === s(3))).toBe(true)
    // Vorlage (0–3 s) und Kopie bei 2 s überlappen: zweite Ebenen-Spur darüber.
    expect(long.doc.tracks).toHaveLength(2)
    expect(long.doc.tracks[1].id).toBe('T1')
    expect(validateDoc(long.doc)).toEqual([])
  })

  it('jeder 2. Marker: Kürzen richtet sich nach dem nächsten gewählten', () => {
    const r = placeAtBeatMarkers(
      base(s(10)),
      ['tpl'],
      { from: 1, to: 6, every: 2 },
      {
        shorten: true,
        ids,
      },
    )
    if (!r.ok) throw new Error(r.error)
    expect(placed(r.doc).map((c) => [c.start, c.duration])).toEqual([
      [s(2), s(4)],
      [s(6), s(4)],
      [s(10), s(10)],
    ])
  })

  it('überspringt den Marker, an dem die Vorlage liegt', () => {
    let doc = base()
    doc = must(addMarker(doc, { id: 'b0', at: 0, beat: true }))
    const r = placeAtBeatMarkers(doc, ['tpl'], { from: 1, to: 7, every: 1 }, { ids })
    if (!r.ok) throw new Error(r.error)
    expect(r.info).toMatchObject({ placed: 6, skipped: 1 })
  })

  it('löscht alle Elemente an Takt-Markern samt dabei leer gewordener Spuren', () => {
    const r = placeAtBeatMarkers(base(s(3)), ['tpl'], all, { shorten: false, ids })
    if (!r.ok) throw new Error(r.error)
    expect(beatElementIds(r.doc)).toHaveLength(6)
    const del = removeBeatElements(r.doc)
    if (!del.ok) throw new Error(del.error)
    expect(del.info.removed).toBe(6)
    expect(del.doc.tracks.map((t) => t.id)).toEqual(['T1'])
    expect(del.doc.tracks[0].clips.map((c) => c.id)).toEqual(['tpl'])
    expect(del.doc.markers).toHaveLength(7)
  })

  it('gesperrte Spur: Kopien auf eine neue Spur, Löschen wird abgelehnt', () => {
    let doc = base()
    doc = { ...doc, tracks: doc.tracks.map((t) => ({ ...t, locked: true })) }
    const r = placeAtBeatMarkers(doc, ['tpl'], all, { ids })
    if (!r.ok) throw new Error(r.error)
    expect(r.doc.tracks).toHaveLength(2)
    const locked = {
      ...r.doc,
      tracks: r.doc.tracks.map((t) => ({ ...t, locked: true })),
    }
    const del = removeBeatElements(locked)
    expect(del.ok ? null : del.error).toBe('track-locked')
  })

  it('unbekannte Vorlage wird abgelehnt', () => {
    const r = placeAtBeatMarkers(base(), ['nope'], all)
    expect(r.ok ? null : r.error).toBe('clip-not-found')
  })
})

describe('Elemente an Takt-Markern: Feld im Takt-Panel', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('erscheint bei Takt-Markern, setzt markierte Vorlage an die Marker (ein Rückgängig-Schritt)', async () => {
    const store = useTimelineStore()
    store.doc = base()
    const w = mount(BeatPanel, { global: { plugins: [i18n] } })
    await nextTick()
    expect(w.find('[data-testid="beat-elements"]').exists()).toBe(true)
    expect(w.find('[data-testid="beat-el-pick"]').exists()).toBe(true)
    expect(w.find('[data-testid="beat-el-apply"]').attributes('disabled')).toBeDefined()

    store.select(['tpl'])
    await nextTick()
    expect(w.find('[data-testid="beat-el-template"]').text()).toContain('tpl')
    // Jeden 2. Marker.
    const every = w.find('[data-testid="beat-el-every"]')
    ;(every.element as HTMLInputElement).value = '2'
    await every.trigger('input')
    expect(w.find('[data-testid="beat-el-apply"]').text()).toContain('3')
    await w.find('[data-testid="beat-el-apply"]').trigger('click')
    expect(beatElementIds(store.doc)).toHaveLength(3)
    expect(w.find('[data-testid="beat-el-note"]').text()).toContain('3')

    await w.find('[data-testid="beat-el-remove"]').trigger('click')
    expect(beatElementIds(store.doc)).toHaveLength(0)

    // Ohne Markierung (Klick auf Marker oder ins Leere) gilt die zuletzt verwendete Vorlage weiter.
    store.select([])
    await nextTick()
    expect(w.find('[data-testid="beat-el-template"]').text()).toContain('zuletzt verwendet')
    expect(w.find('[data-testid="beat-el-apply"]').attributes('disabled')).toBeUndefined()
    await w.find('[data-testid="beat-el-apply"]').trigger('click')
    expect(beatElementIds(store.doc)).toHaveLength(3)
    await w.find('[data-testid="beat-el-remove"]').trigger('click')
    store.undo()
    expect(beatElementIds(store.doc)).toHaveLength(3)
    store.undo()
    expect(beatElementIds(store.doc)).toHaveLength(0)
    // Vorlage gelöscht: nichts mehr gemerkt, Knopf gesperrt.
    store.doc = { ...store.doc, tracks: store.doc.tracks.map((t) => ({ ...t, clips: [] })) }
    await nextTick()
    expect(w.find('[data-testid="beat-el-pick"]').exists()).toBe(true)
    expect(w.find('[data-testid="beat-el-apply"]').attributes('disabled')).toBeDefined()
  })
})
