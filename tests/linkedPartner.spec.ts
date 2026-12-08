import { describe, expect, it } from 'vitest'
import {
  addTrack,
  createDoc,
  findClip,
  insertMediaAt,
  moveClip,
  nudgeClips,
  putAsset,
  secondsToTime as s,
  setClipSpeed,
  stretchClip,
  stretchRange,
  unlinkClips,
  updateTrack,
  validateDoc,
  type AssetRef,
  type Clip,
  type OpResult,
  type TimelineDoc,
} from '@/timeline/model'

const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const asset = (id: string, seconds: number): AssetRef => ({
  id,
  kind: 'video',
  name: `${id}.mp4`,
  duration: s(seconds),
  width: 1280,
  height: 720,
  fps: 30,
  hasAudio: true,
})
let n = 0
const ids = () => `x${++n}`

/**
 * Wie im gemeldeten Fall: Video a (0–10 s) auf V1 mit Ton auf A1. Video b
 * liegt auf einer eigenen neuen Spur V2 ab 10 s; sein Ton landete auf A1
 * direkt hinter dem Ton von a.
 */
function base(): { doc: TimelineDoc; video: string; audio: string } {
  n = 0
  let doc = putAsset(putAsset(createDoc(), asset('a', 10)), asset('b', 10))
  doc = must(insertMediaAt(doc, 'a', 0, { ids }))
  doc = must(addTrack(doc, { id: 'V2', kind: 'video', name: 'V2' }, 0))
  // V1 an der Stelle belegen, damit b auf V2 landet … einfacher: V1 sperren.
  const v1 = doc.tracks.find((t) => t.kind === 'video' && t.id !== 'V2')!.id
  doc = must(updateTrack(doc, v1, { locked: true }))
  doc = must(insertMediaAt(doc, 'b', s(10), { ids }))
  doc = must(updateTrack(doc, v1, { locked: false }))
  const first = (doc.tracks.find((t) => t.id === 'V2')!.clips as Clip[])[0]
  const video = first.id
  const audio = doc.tracks
    .flatMap((t) => t.clips as Clip[])
    .find((c) => c.kind === 'audio' && c.linkGroup === first.linkGroup)!.id
  return { doc, video, audio }
}
const trackOf = (doc: TimelineDoc, id: string) => findClip(doc, id)!.track.id
const audioTracks = (doc: TimelineDoc) => doc.tracks.filter((t) => t.kind === 'audio')

describe('Video auf eigener Spur: der verknüpfte Ton blockiert nicht', () => {
  it('Ausgangslage: beide Töne liegen auf derselben Ton-Spur hintereinander', () => {
    const { doc, video, audio } = base()
    expect(trackOf(doc, video)).toBe('V2')
    expect(audioTracks(doc)).toHaveLength(1)
    expect(findClip(doc, audio)?.clip.start).toBe(s(10))
  })

  it('Zeitlich verschieben nach vorn: Ton wechselt auf eine neue Ton-Spur und wandert mit', () => {
    const { doc, video, audio } = base()
    // Die Auswahl im Editor enthält Bild und Ton zusammen.
    expect(nudgeClips(doc, [video, audio], { by: -s(1) }).ok).toBe(true)
    const r = must(nudgeClips(doc, [video], { by: -s(1) }))
    expect(findClip(r, video)?.clip.start).toBe(s(9))
    expect(findClip(r, audio)?.clip.start).toBe(s(9))
    expect(trackOf(r, video)).toBe('V2')
    expect(audioTracks(r)).toHaveLength(2)
    expect(trackOf(r, audio)).toBe(audioTracks(r)[1].id)
    expect(validateDoc(r)).toEqual([])
    // „Anfang an Abspielkopf“ ebenso.
    const at = must(nudgeClips(doc, [video], { startAt: s(4) }))
    expect(findClip(at, audio)?.clip.start).toBe(s(4))
    expect(validateDoc(at)).toEqual([])
  })

  it('nutzt eine vorhandene freie Ton-Spur statt eine neue anzulegen', () => {
    const { doc, video, audio } = base()
    const spare = must(addTrack(doc, { id: 'A9', kind: 'audio', name: 'A9' }, doc.tracks.length))
    const r = must(nudgeClips(spare, [video], { by: -s(1) }))
    expect(trackOf(r, audio)).toBe('A9')
    expect(audioTracks(r)).toHaveLength(2)
  })

  it('ohne Zusammenstoß bleibt der Ton auf seiner Spur', () => {
    const { doc, video, audio } = base()
    const r = must(nudgeClips(doc, [video], { by: s(1) }))
    expect(trackOf(r, audio)).toBe(trackOf(doc, audio))
    expect(audioTracks(r)).toHaveLength(1)
  })

  it('das Video selbst stößt weiter an Nachbarn seiner eigenen Spur', () => {
    const { doc, video } = base()
    const v1Clip = doc.tracks.find((t) => t.kind === 'video' && t.id !== 'V2')!.clips[0].id
    const onSame = must(moveClip(doc, video, { start: s(10), trackId: trackOf(doc, v1Clip) }))
    const r = nudgeClips(onSame, [video], { by: -s(1) })
    expect(r.ok).toBe(false)
    // Ein Ton ohne Video (hier: Verknüpfung gelöst) bleibt blockiert wie bisher.
    const { doc: d2, audio } = base()
    expect(nudgeClips(must(unlinkClips(d2, [audio])), [audio], { by: -s(1) }).ok).toBe(false)
  })

  it('Ziehen (moveClip) über das andere Video: Ton weicht aus', () => {
    const { doc, video, audio } = base()
    const r = must(moveClip(doc, video, { start: s(5) }))
    expect(findClip(r, video)?.clip.start).toBe(s(5))
    expect(findClip(r, audio)?.clip.start).toBe(s(5))
    expect(trackOf(r, video)).toBe('V2')
    expect(validateDoc(r)).toEqual([])
  })

  it('Dehnen des Anfangs nach vorn: Bereich nicht mehr durch den fremden Ton begrenzt', () => {
    const { doc, video, audio } = base()
    const range = stretchRange(doc, video, 'start')
    expect(range).not.toBeNull()
    expect(range!.min).toBeLessThan(s(10))
    const r = must(stretchClip(doc, video, 'start', s(8)))
    expect(findClip(r, video)?.clip).toMatchObject({ start: s(8), duration: s(12) })
    expect(findClip(r, audio)?.clip).toMatchObject({ start: s(8), duration: s(12) })
    expect(trackOf(r, audio)).not.toBe(trackOf(doc, audio))
    expect(validateDoc(r)).toEqual([])
  })

  it('Tempo langsamer ohne Nachrücken: Ton hinter dem Clip weicht aus', () => {
    // b vor a legen: b 0–10 s auf V2, a ab 10 s; b langsamer würde in den Ton von a laufen.
    n = 0
    let doc = putAsset(putAsset(createDoc(), asset('a', 10)), asset('b', 10))
    doc = must(insertMediaAt(doc, 'a', s(10), { ids }))
    doc = must(addTrack(doc, { id: 'V2', kind: 'video', name: 'V2' }, 0))
    doc = must(insertMediaAt(doc, 'b', 0, { ids }))
    const video = doc.tracks.find((t) => t.id === 'V2')!.clips[0].id
    expect(trackOf(doc, video)).toBe('V2')
    const r = must(setClipSpeed(doc, video, 0.5))
    expect(findClip(r, video)?.clip.duration).toBe(s(20))
    expect(audioTracks(r)).toHaveLength(2)
    expect(validateDoc(r)).toEqual([])
  })
})
