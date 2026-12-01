import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SnapshotFolder from '@/components/timeline/SnapshotFolder.vue'
import { i18n } from '@/i18n'
import { parseSnapshot, snapshotDownloadName } from '@/lib/snapshotsApi'
import { useSnapshotsStore } from '@/stores/snapshots'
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

describe('snapshotsApi', () => {
  it('parseSnapshot verwirft Unbrauchbares', () => {
    expect(parseSnapshot(null)).toBeNull()
    expect(parseSnapshot({ name: 'x' })).toBeNull()
    expect(parseSnapshot({ id: 's', size: -3, width: 1920 })).toEqual({
      id: 's',
      name: 'Standbild',
      createdAt: 0,
      size: 0,
      width: 1920,
      height: 0,
      at: 0,
    })
  })

  it('Dateiname ohne verbotene Zeichen', () => {
    expect(snapshotDownloadName('Standbild 0:12.345')).toBe('Standbild 0.12.345.png')
    expect(snapshotDownloadName('a/b?c')).toBe('a_b_c.png')
  })
})

describe('Standbild-Ordner im Editor', () => {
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
  const snap = {
    id: 's1',
    name: 'Standbild 0:02.000',
    size: 2 * 1024 ** 2,
    width: 1280,
    height: 720,
    at: 2,
    createdAt: 1,
  }

  it('capture schickt Dokument + Abspielkopf und klappt den Ordner auf', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { snapshots: [], totalBytes: 0, maxBytes: 100 }))
    const w = mount(SnapshotFolder, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(w.find('[data-testid="snapshot-folder-item"]').exists()).toBe(false)

    fetchMock.mockResolvedValueOnce(json(201, { snapshot: snap }))
    const doc = setup()
    const result = await useSnapshotsStore().capture(doc, 2 * S)
    expect(result.id).toBe('s1')
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(url).toBe('/api/snapshots')
    const body = JSON.parse(String(init.body)) as { at: number; doc: TimelineDoc }
    expect(body.at).toBe(2 * S)
    expect(body.doc.tracks.length).toBe(doc.tracks.length)
    await flushPromises()
    const row = w.get('[data-testid="snapshot-folder-item"]')
    expect(row.classes()).toContain('fresh')
    expect(row.text()).toContain('1280×720')
    expect(w.get('[data-testid="snapshot-folder-count"]').text()).toBe('(1)')
  })

  it('meldet ein veraltetes Backend verständlich', async () => {
    fetchMock.mockResolvedValue(json(404, { error: 'Nicht gefunden.' }))
    const w = mount(SnapshotFolder, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(w.get('[data-testid="snapshot-folder-error"]').text()).toBe(
      i18n.global.t('timeline.snapshots.outdated'),
    )
  })

  it('listet Bilder, bietet Download und löscht erst beim zweiten Klick', async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { snapshots: [snap], totalBytes: snap.size, maxBytes: 5 * 1024 ** 3 }),
    )
    const w = mount(SnapshotFolder, { global: { plugins: [i18n] } })
    await flushPromises()
    await w.get('[data-testid="snapshot-folder-toggle"]').trigger('click')
    const row = w.get('[data-testid="snapshot-folder-item"]')
    expect(row.get('img').attributes('src')).toBe('/api/snapshots/s1/file')
    expect(row.get('[data-action="download"]').attributes('href')).toBe(
      '/api/snapshots/s1/file?download=1',
    )
    expect(row.get('[data-action="download"]').attributes('download')).toBe(
      'Standbild 0.02.000.png',
    )
    fetchMock.mockResolvedValueOnce(json(200, { deleted: true }))
    await row.get('[data-action="delete"]').trigger('click')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await row.get('[data-action="delete"]').trigger('click')
    await flushPromises()
    expect(fetchMock.mock.calls[1]).toEqual(['/api/snapshots/s1', { method: 'DELETE' }])
    expect(w.findAll('[data-testid="snapshot-folder-item"]')).toHaveLength(0)
  })
})
