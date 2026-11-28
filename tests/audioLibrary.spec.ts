import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AudioFolder from '@/components/timeline/AudioFolder.vue'
import ClipInspector from '@/components/timeline/ClipInspector.vue'
import { i18n } from '@/i18n'
import { AUDIO_LIBRARY_UNSUPPORTED, clipOnlyDoc, parseAudioFile } from '@/lib/audioLibraryApi'
import { useTimelineStore } from '@/stores/timeline'
import {
  appendMedia,
  createDoc,
  putAsset,
  type AssetRef,
  type OpResult,
  type TimelineDoc,
} from '@/timeline/model'

const S = 1_000_000
const video: AssetRef = {
  id: 'v',
  kind: 'video',
  name: 'v.mp4',
  duration: 10 * S,
  width: 1280,
  height: 720,
  fps: 25,
  hasAudio: true,
}
const must = (r: OpResult): TimelineDoc => {
  if (!r.ok) throw new Error(r.error)
  return r.doc
}
const setup = () => must(appendMedia(putAsset(createDoc(), video), 'v'))
const audioClipId = (doc: TimelineDoc) => doc.tracks.find((t) => t.kind === 'audio')!.clips[0].id

describe('clipOnlyDoc', () => {
  it('behält nur den Ton-Clip, seine Spur und sein Medium', () => {
    const doc = setup()
    const id = audioClipId(doc)
    const only = clipOnlyDoc(doc, id)!
    expect(only.tracks).toHaveLength(1)
    expect(only.tracks[0].kind).toBe('audio')
    expect(only.tracks[0].clips.map((c) => c.id)).toEqual([id])
    expect(Object.keys(only.assets)).toEqual(['v'])
    expect(only.markers).toEqual([])
    expect(only.settings).toEqual(doc.settings)
  })

  it('liefert null für Video-Clips und Unbekanntes', () => {
    const doc = setup()
    const videoId = doc.tracks.find((t) => t.kind === 'video')!.clips[0].id
    expect(clipOnlyDoc(doc, videoId)).toBeNull()
    expect(clipOnlyDoc(doc, 'nix')).toBeNull()
  })

  it('parseAudioFile verwirft Unbrauchbares', () => {
    expect(parseAudioFile(null)).toBeNull()
    expect(parseAudioFile({ id: 'a', size: -3 })).toEqual({
      id: 'a',
      name: 'Ton',
      createdAt: 0,
      size: 0,
      duration: 0,
    })
  })
})

describe('Ton-Ordner im Editor', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })

  it('Knopf am Ton-Clip schickt nur den Clip und meldet den Namen', async () => {
    const store = useTimelineStore()
    store.doc = setup()
    const id = audioClipId(store.doc)
    store.selection = [id]
    fetchMock.mockResolvedValueOnce(
      json(201, {
        file: { id: 'f1', name: 'v – Ton 0:00–0:10', size: 10, duration: 10, createdAt: 1 },
      }),
    )
    const w = mount(ClipInspector, { global: { plugins: [i18n] } })
    await w.get('[data-testid="clip-save-mp3"]').trigger('click')
    await flushPromises()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/audio-library')
    const body = JSON.parse(String(init.body)) as { clipId: string; doc: TimelineDoc }
    expect(body.clipId).toBe(id)
    expect(body.doc.tracks).toHaveLength(1)
    expect(w.get('[data-testid="clip-save-mp3-status"]').text()).toContain('v – Ton 0:00–0:10.mp3')
  })

  it('meldet ein veraltetes Backend verständlich', async () => {
    fetchMock.mockResolvedValue(json(404, { error: 'Nicht gefunden.' }))
    const w = mount(AudioFolder, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(w.get('[data-testid="audio-folder-error"]').text()).toBe(
      i18n.global.t('timeline.audioFolder.outdated'),
    )
    expect(AUDIO_LIBRARY_UNSUPPORTED).toBeTruthy()
  })

  it('listet Dateien und löscht erst beim zweiten Klick', async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, {
        files: [{ id: 'f1', name: 'Interview', size: 2048, duration: 75, createdAt: 1 }],
        totalBytes: 2048,
        maxBytes: 5 * 1024 ** 3,
      }),
    )
    const w = mount(AudioFolder, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(w.get('[data-testid="audio-folder-count"]').text()).toBe('(1)')
    await w.get('[data-testid="audio-folder-toggle"]').trigger('click')
    const row = w.get('[data-testid="audio-folder-file"]')
    expect(row.text()).toContain('Interview')
    expect(row.get('[data-action="download"]').attributes('href')).toBe(
      '/api/audio-library/f1/file?download=1',
    )
    expect(row.get('[data-action="download"]').attributes('download')).toBe('Interview.mp3')
    fetchMock.mockResolvedValueOnce(json(200, { deleted: true }))
    await row.get('[data-action="delete"]').trigger('click')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await row.get('[data-action="delete"]').trigger('click')
    await flushPromises()
    expect(fetchMock.mock.calls[1]).toEqual(['/api/audio-library/f1', { method: 'DELETE' }])
    expect(w.findAll('[data-testid="audio-folder-file"]')).toHaveLength(0)
  })
})
