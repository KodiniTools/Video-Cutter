import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createDoc, putAsset, secondsToTime as s, type TimelineDoc } from '@/timeline/model'
import { useTimelineStore } from '@/stores/timeline'

function assets(): TimelineDoc {
  let doc = createDoc()
  doc = putAsset(doc, {
    id: 'vid',
    kind: 'video',
    name: 'a.mp4',
    duration: s(4),
    width: 1920,
    height: 1080,
    fps: 25,
    hasAudio: true,
  })
  doc = putAsset(doc, { id: 'lied', kind: 'audio', name: 'l.mp3', duration: s(5), hasAudio: true })
  return doc
}

function store() {
  const st = useTimelineStore()
  for (const a of Object.values(assets().assets)) st.putAsset(a)
  return st
}

/** [Spurname, Asset/Art, Start in s] je Clip, in Spurreihenfolge. */
const layout = (st: ReturnType<typeof useTimelineStore>) =>
  st.doc.tracks.flatMap((t) =>
    t.clips.map((c) => [t.name, 'asset' in c ? c.asset : c.kind, c.start / 1e6]),
  )

const trackId = (st: ReturnType<typeof useTimelineStore>, name: string) =>
  st.doc.tracks.find((t) => t.name === name)!.id

describe('aktive Spur', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('Video landet auf der aktiven Video-Spur, eigener Ton nach der bisherigen Regel', () => {
    const st = store()
    st.insertMediaAtPlayhead('vid')
    st.newTrack('video')
    expect(st.activeTarget).toBe(trackId(st, 'V2'))
    st.seek(s(10))
    expect(st.insertMediaAtPlayhead('vid')).toBe(true)
    expect(layout(st)).toEqual([
      ['V2', 'vid', 10],
      ['V1', 'vid', 0],
      ['A1', 'vid', 0],
      ['A1', 'vid', 10],
    ])
  })

  it('jede Spur kann aktiv werden; ohne aktive Spur gilt die bisherige Regel', () => {
    const st = store()
    st.newTrack('video')
    st.newTrack('video')
    expect(st.doc.tracks.map((t) => t.name)).toEqual(['V2', 'V1'])
    st.setTarget(trackId(st, 'V2'))
    expect(st.activeTarget).toBe(trackId(st, 'V2'))
    expect(st.activeOverlayTarget).toBeNull()
    // Unbekannte Spur wird übergangen, die aktive bleibt.
    st.setTarget('gibt-es-nicht')
    expect(st.activeTarget).toBe(trackId(st, 'V2'))
    st.setTarget(trackId(st, 'V1'))
    st.insertMediaAtPlayhead('vid')
    expect(layout(st)[0]).toEqual(['V1', 'vid', 0])
    // Ohne aktive Spur: erste passende Video-Spur von oben, wie bisher.
    st.setTarget(null)
    st.seek(s(10))
    st.insertMediaAtPlayhead('vid')
    expect(layout(st)[0]).toEqual(['V2', 'vid', 10])
  })

  it('belegte oder gesperrte aktive Spur: bisherige Regel, nichts wird überschrieben', () => {
    const st = store()
    st.insertMediaAtPlayhead('vid')
    st.newTrack('video')
    const v2 = trackId(st, 'V2')
    st.seek(s(1))
    st.insertMediaAtPlayhead('vid') // V2 frei: dorthin
    expect(layout(st)[0]).toEqual(['V2', 'vid', 1])
    st.seek(s(2))
    st.insertMediaAtPlayhead('vid') // V2 bei 2 s belegt
    expect(st.doc.tracks.find((t) => t.id === v2)!.clips).toHaveLength(1)
    st.updateTrack(v2, { locked: true })
    st.seek(s(20))
    st.insertMediaAtPlayhead('vid')
    expect(st.doc.tracks.find((t) => t.id === v2)!.clips).toHaveLength(1)
    expect(st.doc.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips)).toHaveLength(4)
  })

  it('Tondatei kommt auf die aktive Ton-Spur, Video nicht auf eine Ton-Spur', () => {
    const st = store()
    st.newTrack('audio')
    st.newTrack('audio')
    const a2 = trackId(st, 'A2')
    st.setTarget(a2)
    expect(st.insertAudioAt('lied', s(3))).toBe(true)
    expect(st.doc.tracks.find((t) => t.id === a2)!.clips.map((c) => c.start)).toEqual([s(3)])
    // Aktive Spur passt nicht zur Art: Video wie bisher auf V1.
    st.seek(s(0))
    st.insertMediaAtPlayhead('vid')
    expect(st.doc.tracks.find((t) => t.name === 'V1')!.clips).toHaveLength(1)
  })

  it('Einfügen legt die Kopie auf die aktive Spur, Duplizieren bleibt beim Original', () => {
    const st = store()
    st.insertMediaAtPlayhead('vid')
    st.newTrack('video')
    const v2 = trackId(st, 'V2')
    const v1 = st.doc.tracks.find((t) => t.name === 'V1')!.clips[0]
    st.select([v1.id])
    expect(st.copySelection()).toBe(true)
    st.seek(s(1))
    expect(st.pasteAtPlayhead()).toBe(true)
    expect(st.doc.tracks.find((t) => t.id === v2)!.clips.map((c) => c.start)).toEqual([s(1)])

    st.select([v1.id])
    expect(st.duplicateSelection()).toBe(true)
    expect(st.doc.tracks.find((t) => t.name === 'V1')!.clips.map((c) => c.start)).toEqual([0, s(4)])
  })

  it('Texte nutzen eine aktive Ebene wie bisher', () => {
    const st = store()
    st.newTrack('overlay')
    const e1 = trackId(st, 'E1')
    expect(st.activeOverlayTarget).toBe(e1)
    st.addText({ text: 'Hallo' }, s(2))
    expect(st.doc.tracks.find((t) => t.id === e1)!.clips).toHaveLength(1)
  })
})
