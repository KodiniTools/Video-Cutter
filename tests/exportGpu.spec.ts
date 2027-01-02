import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  encoder: null as string | null,
  result: { gpu: null as boolean | null },
  options: [] as Record<string, unknown>[],
}))
vi.mock('@/lib/renderApi', async (original) => ({
  ...(await original<typeof import('@/lib/renderApi')>()),
  fetchGpuEncoder: () => Promise.resolve(api.encoder),
  startRenderJob: (_doc: unknown, options: Record<string, unknown>) => {
    api.options.push(options)
    return Promise.resolve({ jobId: 'job-1', lossless: false })
  },
  watchRender: () => ({ done: Promise.resolve(api.result), stop: () => {} }),
  cancelRender: () => Promise.resolve(),
}))
vi.mock('@/lib/qualityApi', async (original) => {
  const real = await original<typeof import('@/lib/qualityApi')>()
  return { ...real, measureLoudness: () => Promise.reject(new Error(real.QUALITY_UNSUPPORTED)) }
})

import ExportDialog from '@/components/timeline/ExportDialog.vue'
import { i18n } from '@/i18n'
import { useTimelineStore } from '@/stores/timeline'

const open = async () => {
  const w = mount(ExportDialog, { global: { plugins: [i18n] } })
  await flushPromises()
  return w
}
const run = async (w: Awaited<ReturnType<typeof open>>) => {
  await w.get('form').trigger('submit')
  await flushPromises()
}

describe('Export mit der Grafikkarte', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    i18n.global.locale.value = 'de'
    api.encoder = 'h264_nvenc'
    api.result = { gpu: true }
    api.options = []
    const store = useTimelineStore()
    store.putAsset({
      id: 'v',
      kind: 'video',
      name: 'a.mp4',
      duration: 5_000_000,
      width: 1280,
      height: 720,
      fps: 25,
      hasAudio: false,
    })
    store.appendMedia('v')
  })

  it('bietet sie nur an, wenn der Server eine hat', async () => {
    api.encoder = null
    api.result = { gpu: null }
    const w = await open()
    expect(w.find('[data-testid=export-gpu]').exists()).toBe(false)
    await run(w)
    expect(api.options[0]).toMatchObject({ gpu: false })
    expect(w.find('[data-testid=export-gpu-result]').exists()).toBe(false)
  })

  it('ist voreingestellt, merkt sich das Abschalten und nennt das Ergebnis', async () => {
    let w = await open()
    await run(w)
    expect(api.options[0]).toMatchObject({ gpu: true })
    expect(w.get('[data-testid=export-gpu-result]').text()).toBe('Mit der Grafikkarte gerendert.')
    w.unmount()
    w = await open()
    await w.get('[data-testid=export-gpu]').setValue(false)
    w.unmount()
    w = await open()
    expect((w.get('[data-testid=export-gpu]').element as HTMLInputElement).checked).toBe(false)
  })

  it('sagt es, wenn der Prozessor einspringen musste', async () => {
    api.result = { gpu: false }
    const w = await open()
    await run(w)
    expect(w.get('[data-testid=export-gpu-result]').text()).toContain('Der Prozessor hat es')
  })
})

describe('fetchGpuEncoder', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('älterer Server oder keine Verbindung: keine Grafikkarte', async () => {
    const { fetchGpuEncoder } =
      await vi.importActual<typeof import('@/lib/renderApi')>('@/lib/renderApi')
    const reply = (r: () => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(r))
    reply(async () => new Response('{"error":"Nicht gefunden."}', { status: 404 }))
    expect(await fetchGpuEncoder()).toBeNull()
    reply(() => Promise.reject(new Error('offline')))
    expect(await fetchGpuEncoder()).toBeNull()
    reply(async () => new Response('{"encoder":"h264_nvenc"}'))
    expect(await fetchGpuEncoder()).toBe('h264_nvenc')
  })
})
