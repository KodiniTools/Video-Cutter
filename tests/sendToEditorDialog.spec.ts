import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@/i18n'
import SendToEditorDialog from '@/components/SendToEditorDialog.vue'
import { useMediaPoolStore } from '@/stores/mediaPool'
import { useTimelineProjectStore } from '@/stores/timelineProjects'
import type { ProjectSummary } from '@/lib/projectApi'

const summary = (id: string, name: string, kind: 'timeline' | 'classic'): ProjectSummary => ({
  id,
  kind,
  name,
  createdAt: 1,
  updatedAt: 2,
  videoCount: 1,
  size: 10,
})

const file = new File(['x'], 'urlaub_cut.mp4', { type: 'video/mp4' })

function setup(list: ProjectSummary[]) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const projects = useTimelineProjectStore()
  const pool = useMediaPoolStore()
  const refresh = vi.spyOn(projects, 'refresh').mockImplementation(async () => {
    projects.projects = list
  })
  const open = vi
    .spyOn(projects, 'open')
    .mockResolvedValue({ missing: 0, converted: false, skipped: [], name: 'x' })
  const add = vi.spyOn(pool, 'add').mockImplementation(() => {})
  const wrapper = mount(SendToEditorDialog, {
    props: { file: null as File | null },
    global: { plugins: [pinia, i18n] },
  })
  return { wrapper, projects, refresh, open, add }
}

describe('SendToEditorDialog', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'de'
  })

  it('ohne Datei geschlossen; mit Datei offen und zeigt nur Projekte des neuen Editors', async () => {
    const { wrapper, refresh } = setup([
      summary('p1', 'Reise', 'timeline'),
      summary('p2', 'Alt', 'classic'),
    ])
    expect(wrapper.find('dialog').attributes('open')).toBeUndefined()
    expect(refresh).not.toHaveBeenCalled()
    await wrapper.setProps({ file })
    await flushPromises()
    expect(wrapper.find('dialog').attributes('open')).toBeDefined()
    expect(wrapper.text()).toContain('urlaub_cut.mp4')
    const targets = wrapper.findAll('.target')
    expect(targets).toHaveLength(2)
    expect(targets[0].text()).toContain('Aktuelles Projekt im neuen Editor')
    expect(targets[1].text()).toContain('Reise')
    expect(wrapper.text()).not.toContain('Alt')
  })

  it('aktuelles Projekt: legt das Video in die Medienliste, ohne ein Projekt zu öffnen', async () => {
    const { wrapper, open, add } = setup([summary('p1', 'Reise', 'timeline')])
    await wrapper.setProps({ file })
    await flushPromises()
    await wrapper.get('[data-testid=send-to-editor-confirm]').trigger('click')
    await flushPromises()
    expect(open).not.toHaveBeenCalled()
    expect(add).toHaveBeenCalledWith([file])
    expect(wrapper.emitted('sent')).toHaveLength(1)
  })

  it('gespeichertes Projekt: erst öffnen, dann das Video dazulegen', async () => {
    const { wrapper, open, add } = setup([summary('p1', 'Reise', 'timeline')])
    await wrapper.setProps({ file })
    await flushPromises()
    await wrapper.get('[data-project=p1] input').setValue(true)
    await wrapper.get('[data-testid=send-to-editor-confirm]').trigger('click')
    await flushPromises()
    expect(open).toHaveBeenCalledWith('p1')
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(add.mock.invocationCallOrder[0])
    expect(add).toHaveBeenCalledWith([file])
    expect(wrapper.emitted('sent')).toHaveLength(1)
  })

  it('Öffnen schlägt fehl: Meldung, nichts gesendet, Dialog bleibt', async () => {
    const { wrapper, open, add } = setup([summary('p1', 'Reise', 'timeline')])
    open.mockRejectedValueOnce(new Error('TIMELINE_PROJECT_INVALID'))
    await wrapper.setProps({ file })
    await flushPromises()
    await wrapper.get('[data-project=p1] input').setValue(true)
    await wrapper.get('[data-testid=send-to-editor-confirm]').trigger('click')
    await flushPromises()
    expect(add).not.toHaveBeenCalled()
    expect(wrapper.emitted('sent')).toBeUndefined()
    expect(wrapper.find('.error').exists()).toBe(true)
  })

  it('das geöffnete Projekt steht oben und nicht doppelt in der Liste', async () => {
    const { wrapper, projects } = setup([
      summary('p1', 'Reise', 'timeline'),
      summary('p3', 'Feier', 'timeline'),
    ])
    projects.current = { id: 'p1', name: 'Reise', savedAt: 2 }
    await wrapper.setProps({ file })
    await flushPromises()
    const targets = wrapper.findAll('.target')
    expect(targets).toHaveLength(2)
    expect(targets[0].text()).toContain('Geöffnetes Projekt: Reise')
    expect(targets[1].text()).toContain('Feier')
  })
})
