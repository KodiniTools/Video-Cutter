import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const jobs = vi.hoisted(() => ({
  results: {} as Record<string, unknown>,
  fail: '' as string,
}))
vi.mock('@/lib/aiApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/aiApi')>()
  return {
    ...real,
    fetchAiStatus: () => Promise.resolve({ transcribe: true, claude: true, image: true }),
    fetchAiModels: () => Promise.resolve(null),
    runAiJob: (action: string, _body: unknown, parse: (d: unknown) => unknown) => ({
      promise: Promise.resolve().then(() => {
        if (jobs.fail) throw new Error(jobs.fail)
        return parse(jobs.results[action])
      }),
      cancel: () => {},
    }),
  }
})

import AiInspector from '@/components/timeline/AiInspector.vue'
import { i18n } from '@/i18n'
import { useTimelineStore } from '@/stores/timeline'
import type { AssetRef } from '@/timeline/model'

const video: AssetRef = {
  id: 'a',
  kind: 'video',
  name: 'fluss.mp4',
  duration: 43_000_000,
  width: 720,
  height: 1280,
  fps: 25,
  hasAudio: true,
}

/** Ergebnis und Fehler stehen in einem Kasten, der am Rand der Seitenleiste haften bleibt. */
describe('KI-Assistent: Meldung nach „Untertitel erzeugen“', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    jobs.fail = ''
    jobs.results = {
      transcribe: { language: 'hr', words: [], duration: 43 },
      subtitles: { cues: [], truncated: false },
    }
    i18n.global.locale.value = 'de'
    const timeline = useTimelineStore()
    timeline.putAsset(video)
    timeline.appendMedia('a')
  })

  it('ohne Sprache: nennt den Clip und den Ausweg, statt nichts zu zeigen', async () => {
    const w = mount(AiInspector, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(w.find('[data-testid=timeline-ai-status]').exists()).toBe(false)
    await w.get('[data-testid=timeline-ai-subtitles]').trigger('click')
    await flushPromises()
    const status = w.get('[data-testid=timeline-ai-status]')
    expect(status.get('[data-testid=timeline-ai-notice]').text()).toBe(
      i18n.global.t('timeline.ai.noSpeechIn', { name: 'fluss.mp4' }),
    )
  })

  it('Markierung wechselt während des Auftrags: Name bleibt, Knopf bleibt sichtbar', async () => {
    const timeline = useTimelineStore()
    const w = mount(AiInspector, { global: { plugins: [i18n] } })
    await flushPromises()
    await w.get('[data-testid=timeline-ai-subtitles]').trigger('click')
    timeline.selection = []
    await flushPromises()
    expect(w.get('[data-testid=timeline-ai-notice]').text()).toBe(
      i18n.global.t('timeline.ai.noSpeechIn', { name: 'fluss.mp4' }),
    )
    expect(w.find('[data-testid=timeline-ai-subtitles]').exists()).toBe(false)
    expect(w.get('[data-testid=timeline-ai-subtitles-off]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-testid=timeline-ai-pick]').text()).toBe(
      i18n.global.t('timeline.ai.pickClip'),
    )
    // Wieder markieren: Der Knopf ist frei für einen neuen Versuch.
    timeline.selection = timeline.doc.tracks.flatMap((tr) => tr.clips.map((c) => c.id))
    await flushPromises()
    expect(w.get('[data-testid=timeline-ai-subtitles]').attributes('disabled')).toBeUndefined()
  })

  it('Fehler des Servers stehen im selben Kasten', async () => {
    jobs.fail = 'Whisper-Fehler (Code 1).'
    const w = mount(AiInspector, { global: { plugins: [i18n] } })
    await flushPromises()
    await w.get('[data-testid=timeline-ai-subtitles]').trigger('click')
    await flushPromises()
    expect(
      w.get('[data-testid=timeline-ai-status] [data-testid=timeline-ai-error]').text(),
    ).toContain('Whisper-Fehler')
  })
})
