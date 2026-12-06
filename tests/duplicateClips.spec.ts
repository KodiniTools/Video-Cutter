import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { i18n } from '@/i18n'
import TimelineView from '@/components/timeline/TimelineView.vue'
import { useTimelineStore } from '@/stores/timeline'
import {
  addMarker,
  appendMedia,
  bindClipsToMarker,
  collectCopies,
  createDoc,
  duplicateClips,
  findClip,
  insertOverlayClip,
  pasteClips,
  putAsset,
  secondsToTime as s,
  setClipLayout,
  updateTrack,
  validateDoc,
  type AssetRef,
  type Clip,
  type ClipCopy,
  type OpResult,
  type OverlayClip,
  type TimelineDoc,
  type VideoClip,
} from '@/timeline/model'

vi.mock('@/lib/mediaApi', () => ({
  UPLOAD_ABORTED: 'UPLOAD_ABORTED',
  uploadMedia: vi.fn(),
  deleteMedia: vi.fn(() => Promise.resolve()),
}))

const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const error = (r: OpResult) => (r.ok ? null : r.error)

const video: AssetRef = {
  id: 'v',
  kind: 'video',
  name: 'v.mp4',
  duration: s(4),
  width: 1280,
  height: 720,
  fps: 25,
  hasAudio: true,
}

const text = (id: string, start: number, duration: number): OverlayClip => ({
  id,
  kind: 'text',
  start,
  duration,
  data: { text: 'Hallo', x: 0.3, y: 0.7 },
})

/** Ein Video mit Ton (0–4 s) und ein Text (1–3 s). */
function base(): TimelineDoc {
  let doc = must(appendMedia(putAsset(createDoc(), video), 'v'))
  doc = must(insertOverlayClip(doc, text('t', s(1), s(2)), 'E1'))
  return doc
}
const all = (doc: TimelineDoc): Clip[] => doc.tracks.flatMap((t): Clip[] => t.clips)
const trackOf = (doc: TimelineDoc, id: string) => findClip(doc, id)?.track

describe('Duplizieren', () => {
  it('Video samt Ton direkt dahinter, mit allen Einstellungen und neuer Verknüpfung', () => {
    let doc = base()
    const v = all(doc).find((c) => c.kind === 'video') as VideoClip
    doc = must(setClipLayout(doc, v.id, { x: 0.2, y: 0.7, scale: 1, opacity: 1, free: true }))
    const map = new Map<string, string>()
    const next = must(duplicateClips(doc, [v.id], { copied: (a, b) => map.set(a, b) }))
    expect(map.size).toBe(2)
    const copy = findClip(next, map.get(v.id)!)?.clip as VideoClip
    expect(copy.start).toBe(s(4))
    expect(copy.layout).toEqual({ x: 0.2, y: 0.7, scale: 1, opacity: 1, free: true })
    expect(trackOf(next, copy.id)?.id).toBe(trackOf(next, v.id)?.id)
    const audio = all(doc).find((c) => c.kind === 'audio')!
    const audioCopy = findClip(next, map.get(audio.id)!)!.clip
    expect(audioCopy.start).toBe(s(4))
    expect(audioCopy.linkGroup).toBe(copy.linkGroup)
    expect(copy.linkGroup).toBeDefined()
    expect(copy.linkGroup).not.toBe(v.linkGroup)
    expect(next.tracks).toHaveLength(doc.tracks.length)
    expect(validateDoc(next)).toEqual([])
  })

  it('Text, Form und Bild: Kopie direkt dahinter mit gleichen Daten', () => {
    const doc = base()
    const map = new Map<string, string>()
    const next = must(duplicateClips(doc, ['t'], { copied: (a, b) => map.set(a, b) }))
    const copy = findClip(next, map.get('t')!)!.clip as OverlayClip
    expect(copy).toMatchObject({
      kind: 'text',
      start: s(3),
      duration: s(2),
      data: text('t', 0, 0).data,
    })
    expect(trackOf(next, copy.id)?.id).toBe(trackOf(next, 't')?.id)
  })

  it('belegt: die Kopie kommt auf eine neue Spur gleicher Art, nichts wird verschoben', () => {
    let doc = base()
    doc = must(insertOverlayClip(doc, text('u', s(3), s(1)), 'E1'))
    const map = new Map<string, string>()
    const next = must(duplicateClips(doc, ['t'], { copied: (a, b) => map.set(a, b) }))
    const target = trackOf(next, map.get('t')!)!
    expect(target.kind).toBe('overlay')
    expect(target.id).not.toBe(trackOf(next, 't')!.id)
    // Direkt über der alten Spur.
    expect(next.tracks.indexOf(target)).toBe(next.tracks.indexOf(trackOf(next, 't')!) - 1)
    expect(findClip(next, 'u')!.clip.start).toBe(s(3))
  })

  it('mehrere Clips als Block hinter den letzten; Marker-Bindung fällt weg', () => {
    let doc = must(addMarker(base(), { id: 'm', at: s(1) }))
    doc = must(bindClipsToMarker(doc, 'm', ['t']))
    const v = all(doc).find((c) => c.kind === 'video')!
    const map = new Map<string, string>()
    const next = must(duplicateClips(doc, [v.id, 't'], { copied: (a, b) => map.set(a, b) }))
    expect(map.size).toBe(3)
    // Block 0–4 s: Kopien beginnen 4 s später.
    expect(findClip(next, map.get(v.id)!)!.clip.start).toBe(s(4))
    const t2 = findClip(next, map.get('t')!)!.clip
    expect(t2.start).toBe(s(5))
    expect(t2.marker).toBeUndefined()
    expect(findClip(next, 't')!.clip.marker).toBe('m')
  })

  it('lehnt Unbekanntes und gesperrte Ziele ohne Ausweg ab', () => {
    const doc = base()
    expect(error(duplicateClips(doc, ['nix']))).toBe('clip-not-found')
    expect(error(duplicateClips(doc, []))).toBe('clip-not-found')
    // Gesperrte Spur: Die Kopie kommt auf eine neue Spur.
    const locked = must(updateTrack(doc, trackOf(doc, 't')!.id, { locked: true }))
    const map = new Map<string, string>()
    const next = must(duplicateClips(locked, ['t'], { copied: (a, b) => map.set(a, b) }))
    expect(trackOf(next, map.get('t')!)!.locked).toBe(false)
  })
})

describe('Kopieren und Einfügen', () => {
  it('fügt am Zeitpunkt ein, Abstände bleiben, auch nach Löschen der Spur', () => {
    const doc = base()
    const v = all(doc).find((c) => c.kind === 'video')!
    const copies = collectCopies(doc, [v.id, 't']) as ClipCopy[]
    expect(copies).toHaveLength(3)
    const map = new Map<string, string>()
    const next = must(pasteClips(doc, copies, s(10), { copied: (a, b) => map.set(a, b) }))
    expect(findClip(next, map.get(v.id)!)!.clip.start).toBe(s(10))
    expect(findClip(next, map.get('t')!)!.clip.start).toBe(s(11))
    // Spur der Vorlage gibt es nicht mehr: neue Spur.
    const gone = { ...doc, tracks: doc.tracks.filter((t) => t.kind !== 'overlay') }
    const pasted = must(
      pasteClips(
        gone,
        copies.filter((c) => c.trackKind === 'overlay'),
        s(1),
      ),
    )
    expect(pasted.tracks.filter((t) => t.kind === 'overlay')).toHaveLength(1)
    expect(error(pasteClips(doc, copies, -1))).toBe('invalid-time')
  })
})

describe('Timeline: Knöpfe und Tasten', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('Duplizieren, Kopieren, Einfügen; die Kopien sind markiert, je ein Rückgängig-Schritt', async () => {
    const store = useTimelineStore()
    store.load(base())
    const wrapper = mount(TimelineView, { global: { plugins: [i18n] }, attachTo: document.body })
    await nextTick()
    const dup = wrapper.get('[data-testid=timeline-duplicate]')
    expect(dup.attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid=timeline-paste]').attributes('disabled')).toBeDefined()

    store.select(['t'])
    await nextTick()
    await dup.trigger('click')
    const copyId = store.selection[0]
    expect(copyId).not.toBe('t')
    expect(findClip(store.doc, copyId)!.clip.start).toBe(s(3))
    store.undo()
    expect(findClip(store.doc, copyId)).toBeNull()

    // Strg+D auf der Timeline.
    store.select(['t'])
    await wrapper.get('[data-testid=timeline]').trigger('keydown', { key: 'd', ctrlKey: true })
    expect(all(store.doc).filter((c) => c.kind === 'text')).toHaveLength(2)
    store.undo()

    // Kopieren, Abspielkopf versetzen, Einfügen.
    store.select(['t'])
    await wrapper.get('[data-testid=timeline]').trigger('keydown', { key: 'c', ctrlKey: true })
    await nextTick()
    expect(wrapper.get('[data-testid=timeline-paste]').attributes('disabled')).toBeUndefined()
    store.seek(s(6))
    await wrapper.get('[data-testid=timeline-paste]').trigger('click')
    const pasted = findClip(store.doc, store.selection[0])!.clip
    expect(pasted.start).toBe(s(6))
    expect(pasted.kind).toBe('text')
    await wrapper.get('[data-testid=timeline]').trigger('keydown', { key: 'v', ctrlKey: true })
    expect(all(store.doc).filter((c) => c.kind === 'text')).toHaveLength(3)
    wrapper.unmount()
  })
})
