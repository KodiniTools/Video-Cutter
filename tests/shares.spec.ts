import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/lib/renderApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/renderApi')>()
  return {
    ...real,
    startRenderJob: () => Promise.resolve({ jobId: 'job-1', lossless: false }),
    fetchGpuEncoder: () => Promise.resolve(null),
    watchRender: () => ({ done: Promise.resolve({ gpu: null }), stop: () => {} }),
    cancelRender: () => Promise.resolve(),
  }
})
vi.mock('@/lib/qualityApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/qualityApi')>()
  return { ...real, measureLoudness: () => Promise.reject(new Error(real.QUALITY_UNSUPPORTED)) }
})

import ExportDialog from '@/components/timeline/ExportDialog.vue'
import SharedVideos from '@/components/timeline/SharedVideos.vue'
import { i18n } from '@/i18n'
import { parseSharedVideo, shareUrl } from '@/lib/sharesApi'
import { useTimelineStore } from '@/stores/timeline'
import { appendMedia, createDoc, putAsset, type AssetRef } from '@/timeline/model'

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345'
const share = {
  id: 's1',
  token: TOKEN,
  name: 'Mein Film.mp4',
  size: 2048,
  duration: 75,
  createdAt: 1,
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

describe('sharesApi', () => {
  it('baut einen vollständigen Link mit Schlüssel und Dateinamen', () => {
    expect(shareUrl(share, 'https://kodinitools.com')).toBe(
      `https://kodinitools.com/api/share/${TOKEN}/Mein%20Film.mp4`,
    )
  })

  it('verwirft Einträge ohne ID oder Schlüssel', () => {
    expect(parseSharedVideo({ id: 's1' })).toBeNull()
    expect(parseSharedVideo({ id: 's1', token: TOKEN })).toMatchObject({ name: 'video.mp4' })
  })
})

describe('Teilen im Editor', () => {
  const fetchMock = vi.fn()
  const writeText = vi.fn(() => Promise.resolve())
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchMock.mockReset()
    writeText.mockClear()
    vi.stubGlobal('fetch', fetchMock)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('Export-Dialog: „Link zum Teilen“ schickt die Job-ID, zeigt und kopiert den Link', async () => {
    const video: AssetRef = {
      id: 'v',
      kind: 'video',
      name: 'v.mp4',
      duration: 5_000_000,
      width: 1280,
      height: 720,
      fps: 25,
      hasAudio: true,
    }
    const added = appendMedia(putAsset(createDoc(), video), 'v')
    if (!added.ok) throw new Error(added.error)
    useTimelineStore().doc = added.doc
    const w = mount(ExportDialog, { global: { plugins: [i18n] }, attachTo: document.body })
    await w.get('[data-testid="export-start"]').trigger('submit')
    await flushPromises()

    fetchMock.mockResolvedValueOnce(json(201, { share }))
    await w.get('[data-testid="export-share-create"]').trigger('click')
    await flushPromises()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/shares')
    expect(JSON.parse(String(init.body))).toEqual({ jobId: 'job-1' })
    const link = (w.get('[data-testid="export-share-link"]').element as HTMLInputElement).value
    expect(link).toBe(`${window.location.origin}/api/share/${TOKEN}/Mein%20Film.mp4`)
    expect(writeText).toHaveBeenCalledWith(link)
    expect(w.find('[data-testid="export-share-create"]').exists()).toBe(false)
    // Herunterladen bleibt möglich.
    expect(w.find('[data-testid="export-download"]').exists()).toBe(true)
    w.unmount()
  })

  it('Liste: Link kopieren, Löschen erst beim zweiten Klick', async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { shares: [share], totalBytes: 2048, maxBytes: 20 * 1024 ** 3 }),
    )
    const w = mount(SharedVideos, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(w.get('[data-testid="shared-videos-count"]').text()).toBe('(1)')
    await w.get('[data-testid="shared-videos-toggle"]').trigger('click')
    const row = w.get('[data-testid="shared-video"]')
    expect(row.text()).toContain('Mein Film.mp4')
    await row.get('[data-action="copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(shareUrl(share))
    fetchMock.mockResolvedValueOnce(json(200, { deleted: true }))
    await row.get('[data-action="delete"]').trigger('click')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await row.get('[data-action="delete"]').trigger('click')
    await flushPromises()
    expect(fetchMock.mock.calls[1]).toEqual(['/api/shares/s1', { method: 'DELETE' }])
    expect(w.findAll('[data-testid="shared-video"]')).toHaveLength(0)
  })

  it('meldet ein veraltetes Backend verständlich', async () => {
    fetchMock.mockResolvedValue(json(404, { error: 'Nicht gefunden.' }))
    const w = mount(SharedVideos, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(w.get('[data-testid="shared-videos-error"]').text()).toBe(
      i18n.global.t('timelineShare.outdated'),
    )
  })
})
