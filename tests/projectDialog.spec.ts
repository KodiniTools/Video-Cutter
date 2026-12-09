import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ProjectDialog from '@/components/timeline/ProjectDialog.vue'
import { i18n } from '@/i18n'
import { PROJECTS_UNSUPPORTED, type ProjectSummary } from '@/lib/projectApi'
import { useTimelineStore } from '@/stores/timeline'
import {
  TIMELINE_PROJECT_UPLOADS_PENDING,
  useTimelineProjectStore,
  type TimelineOpenResult,
} from '@/stores/timelineProjects'
import { appendMedia, createDoc, putAsset, type AssetRef } from '@/timeline/model'

const t = i18n.global.t
const summary = (id: string, name: string, kind: ProjectSummary['kind'] = 'timeline') =>
  ({
    id,
    kind,
    name,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    videoCount: 2,
    size: 5 * 1024 ** 2,
  }) satisfies ProjectSummary
const LIST = [summary('p1', 'Urlaub'), summary('p2', 'Altes Projekt', 'classic')]
const opened = (extra: Partial<TimelineOpenResult> = {}): TimelineOpenResult => ({
  missing: 0,
  converted: false,
  skipped: [],
  name: 'Urlaub',
  ...extra,
})
const video: AssetRef = {
  id: 'a',
  kind: 'video',
  name: 'strand.final.mp4',
  duration: 10_000_000,
  width: 1280,
  height: 720,
  fps: 25,
  hasAudio: false,
}

/** Die Timeline bekommt ein Video: Damit gibt es ungesicherte Änderungen. */
function fillTimeline(): void {
  const r = appendMedia(putAsset(createDoc(), video), 'a')
  if (!r.ok) throw new Error(r.error)
  useTimelineStore().load(r.doc)
}

async function setup(options: { list?: ProjectSummary[]; filled?: boolean } = {}) {
  if (options.filled) fillTimeline()
  const store = useTimelineProjectStore()
  const list = options.list ?? LIST
  const refresh = vi.spyOn(store, 'refresh').mockImplementation(async () => {
    store.projects = list
    store.loaded = true
  })
  const save = vi.spyOn(store, 'save')
  const open = vi.spyOn(store, 'open')
  const remove = vi.spyOn(store, 'remove').mockResolvedValue()
  const rename = vi.spyOn(store, 'rename')
  const startNew = vi.spyOn(store, 'startNew').mockImplementation(() => undefined)
  const wrapper = mount(ProjectDialog, { global: { plugins: [i18n] }, attachTo: document.body })
  await flushPromises()
  const get = (testid: string) => wrapper.get(`[data-testid=${testid}]`)
  const has = (testid: string) => wrapper.find(`[data-testid=${testid}]`).exists()
  const rows = () => wrapper.findAll('[data-testid=project-row]')
  const nameField = () => get('project-name').element as HTMLInputElement
  return {
    store,
    wrapper,
    refresh,
    save,
    open,
    remove,
    rename,
    startNew,
    get,
    has,
    rows,
    nameField,
  }
}

describe('Dialog „Projekt“ im neuen Editor', () => {
  let showModal: ReturnType<typeof vi.fn>
  let closeDialog: ReturnType<typeof vi.fn>

  beforeEach(() => {
    setActivePinia(createPinia())
    i18n.global.locale.value = 'de'
    document.body.innerHTML = ''
    // jsdom kennt die Dialog-Methoden nicht überall.
    showModal = vi.fn()
    closeDialog = vi.fn()
    HTMLDialogElement.prototype.showModal = showModal as unknown as () => void
    HTMLDialogElement.prototype.close = closeDialog as unknown as () => void
  })

  it('öffnet sich als Dialog, lädt die Liste und zeigt die Projekte', async () => {
    const { refresh, rows, has } = await setup()
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(rows().map((r) => r.get('.row-name').text())).toEqual([
      'Urlaub',
      `Altes Projekt ${t('timelineProjects.classic')}`,
    ])
    expect(rows()[0].text()).toContain('5.0 MB')
    // Projekte der bisherigen App lassen sich öffnen, aber hier nicht löschen.
    expect(rows()[0].find('[data-testid=project-delete]').exists()).toBe(true)
    expect(rows()[1].find('[data-testid=project-delete]').exists()).toBe(false)
    expect(has('project-error')).toBe(false)
  })

  it('ohne Projekte steht ein Hinweis; ein Ladefehler wird gemeldet', async () => {
    const empty = await setup({ list: [] })
    expect(empty.has('project-list')).toBe(false)
    expect(empty.wrapper.text()).toContain(t('projects.none'))
    expect(empty.has('project-empty-hint')).toBe(true)

    setActivePinia(createPinia())
    const store = useTimelineProjectStore()
    vi.spyOn(store, 'refresh').mockRejectedValue(new Error(PROJECTS_UNSUPPORTED))
    const wrapper = mount(ProjectDialog, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(wrapper.get('[data-testid=project-error]').text()).toBe(t('timelineProjects.outdated'))
  })

  it('schlägt als Namen das erste Video ohne Endung vor und speichert darunter', async () => {
    const { save, get, nameField, has } = await setup({ filled: true })
    expect(nameField().value).toBe('strand.final')
    expect(has('project-save-as')).toBe(false)
    save.mockResolvedValue(summary('neu', 'Strand'))

    await get('project-name').setValue('  Strand  ')
    await submitForm(get('project-save'))
    expect(save).toHaveBeenCalledWith('Strand', false)
    expect(nameField().value).toBe('Strand')
    expect(get('project-notice').text()).toBe(t('projects.saved', { name: 'Strand' }))
  })

  it('ohne Namen ist Speichern gesperrt; Fehler stehen verständlich im Dialog', async () => {
    const { save, get, has } = await setup({ filled: true })
    await get('project-name').setValue('   ')
    expect(get('project-save').attributes('disabled')).toBeDefined()

    await get('project-name').setValue('Strand')
    save.mockRejectedValueOnce(new Error(TIMELINE_PROJECT_UPLOADS_PENDING))
    await submitForm(get('project-save'))
    expect(get('project-error').text()).toBe(t('projects.uploadsPending'))
    expect(has('project-notice')).toBe(false)

    save.mockRejectedValueOnce(new Error('Speicher voll'))
    await submitForm(get('project-save'))
    expect(get('project-error').text()).toBe('Speicher voll')
  })

  it('geöffnetes Projekt: „Speichern“ und „Als neues Projekt“', async () => {
    const { store, save, get } = await setup({ filled: true })
    store.current = { id: 'p1', name: 'Urlaub', savedAt: 1_700_000_000_000 }
    await flushPromises()
    expect((get('project-name').element as HTMLInputElement).value).toBe('Urlaub')
    expect(get('project-save').text()).toBe(t('projects.save'))
    expect(get('project-current').text()).toContain(t('timelineProjects.unsaved'))
    save.mockResolvedValue(summary('p9', 'Urlaub 2'))
    await get('project-name').setValue('Urlaub 2')
    await get('project-save-as').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('Urlaub 2', true)
  })

  it('öffnet ohne ungesicherte Änderungen sofort, sonst erst nach Bestätigung', async () => {
    const clean = await setup()
    clean.open.mockResolvedValue(opened())
    await clean.rows()[0].get('[data-testid=project-open]').trigger('click')
    await flushPromises()
    expect(clean.open).toHaveBeenCalledWith('p1')
    expect(clean.get('project-notice').text()).toBe(t('projects.opened', { name: 'Urlaub' }))

    setActivePinia(createPinia())
    const dirty = await setup({ filled: true })
    dirty.open.mockResolvedValue(opened({ missing: 2 }))
    await dirty.rows()[0].get('[data-testid=project-open]').trigger('click')
    await flushPromises()
    expect(dirty.open).not.toHaveBeenCalled()
    expect(dirty.rows()[0].text()).toContain(t('projects.confirmOpen'))
    await dirty.rows()[0].get('[data-testid=project-confirm]').trigger('click')
    await flushPromises()
    expect(dirty.open).toHaveBeenCalledWith('p1')
    expect(dirty.get('project-notice').text()).toBe(t('projects.openedMissing', { n: 2 }))
  })

  it('Projekt der bisherigen App: Hinweis auf die Umwandlung und das Ausgelassene', async () => {
    const { open, rows, get, nameField } = await setup()
    open.mockResolvedValue(
      opened({ name: 'Altes Projekt', converted: true, skipped: ['music', 'crop'] }),
    )
    await rows()[1].get('[data-testid=project-open]').trigger('click')
    await flushPromises()
    expect(nameField().value).toBe('Altes Projekt')
    const notice = get('project-notice').text()
    expect(notice).toContain(t('timelineProjects.converted'))
    expect(notice).toContain(
      t('timelineProjects.notConverted', {
        list: `${t('timelineProjects.skipped.music')}, ${t('timelineProjects.skipped.crop')}`,
      }),
    )
    expect(t('timelineProjects.skipped.music')).not.toContain('timelineProjects')
  })

  it('löscht erst nach Bestätigung; Abbrechen lässt das Projekt stehen', async () => {
    const { remove, rows } = await setup()
    await rows()[0].get('[data-testid=project-delete]').trigger('click')
    expect(rows()[0].text()).toContain(t('projects.confirmDelete'))
    await rows()[0].get('.confirm .ghost').trigger('click')
    expect(remove).not.toHaveBeenCalled()
    expect(rows()[0].find('[data-testid=project-confirm]').exists()).toBe(false)

    await rows()[0].get('[data-testid=project-delete]').trigger('click')
    await rows()[0].get('[data-testid=project-confirm]').trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('p1')
  })

  it('benennt in der Liste um; gleicher Name ändert nichts', async () => {
    const { rename, rows, get, has } = await setup()
    await rows()[0].get('[data-testid=project-rename]').trigger('click')
    await flushPromises()
    const input = () => get('project-rename-input')
    expect((input().element as HTMLInputElement).value).toBe('Urlaub')
    expect(document.activeElement).toBe(input().element)

    await get('project-rename-form').trigger('submit')
    expect(rename).not.toHaveBeenCalled()
    expect(has('project-rename-form')).toBe(false)

    await rows()[0].get('[data-testid=project-rename]').trigger('click')
    await input().setValue('   ')
    expect(get('project-rename-save').attributes('disabled')).toBeDefined()
    rename.mockResolvedValue(summary('p1', 'Sommer'))
    await input().setValue(' Sommer ')
    await get('project-rename-form').trigger('submit')
    await flushPromises()
    expect(rename).toHaveBeenCalledWith('p1', 'Sommer')
    expect(get('project-notice').text()).toBe(t('timelineProjects.renamed', { name: 'Sommer' }))
    expect(has('project-rename-form')).toBe(false)
  })

  it('Umbenennen auf einem älteren Backend hat eine eigene Meldung', async () => {
    const { rename, rows, get } = await setup()
    rename.mockRejectedValue(new Error(PROJECTS_UNSUPPORTED))
    await rows()[0].get('[data-testid=project-rename]').trigger('click')
    await get('project-rename-input').setValue('Sommer')
    await get('project-rename-form').trigger('submit')
    await flushPromises()
    expect(get('project-error').text()).toBe(t('timelineProjects.renameOutdated'))
    // Das Feld bleibt offen, damit der Name nicht verloren geht.
    expect((get('project-rename-input').element as HTMLInputElement).value).toBe('Sommer')
  })

  it('„Neues Projekt“ fragt bei ungesicherten Änderungen nach und leert den Namen', async () => {
    const { startNew, get, has, nameField } = await setup({ filled: true })
    await get('project-new').trigger('click')
    expect(startNew).not.toHaveBeenCalled()
    await get('project-confirm').trigger('click')
    expect(startNew).toHaveBeenCalledTimes(1)
    expect(nameField().value).toBe('')
    expect(has('project-confirm')).toBe(false)

    setActivePinia(createPinia())
    const empty = await setup()
    // Leere Timeline ohne geöffnetes Projekt: nichts zu verwerfen.
    expect(empty.get('project-new').attributes('disabled')).toBeDefined()
  })

  it('automatisches Speichern: Schalter, Pause bei unvollständigem Projekt, Fehler', async () => {
    const { store, get, has } = await setup({ filled: true })
    const setAutosave = vi.spyOn(store, 'setAutosave')
    expect((get('project-autosave').element as HTMLInputElement).checked).toBe(true)
    expect(has('project-autosave-paused')).toBe(false)
    store.incomplete = true
    store.autosaveState = 'error'
    store.autosaveError = TIMELINE_PROJECT_UPLOADS_PENDING
    await flushPromises()
    expect(has('project-autosave-paused')).toBe(true)
    expect(get('project-autosave-error').text()).toBe(
      t('timelineProjects.autosaveFailed', { error: t('projects.uploadsPending') }),
    )
    await get('project-autosave').setValue(false)
    expect(setAutosave).toHaveBeenCalledWith(false)
  })

  it('während eines Vorgangs sind die Knöpfe gesperrt; ✕ schließt den Dialog', async () => {
    const { store, wrapper, get, rows } = await setup({ filled: true })
    store.busy = 'open'
    store.progress = { key: 'timelineProjects.progress.opening' }
    await flushPromises()
    expect(get('project-save').attributes('disabled')).toBeDefined()
    expect(get('project-name').attributes('disabled')).toBeDefined()
    expect(rows()[0].get('[data-testid=project-open]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[role=status]').text()).toBe(t('timelineProjects.progress.opening'))

    await wrapper.get('header button').trigger('click')
    expect(closeDialog).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

/** Formular über seinen Knopf abschicken (jsdom löst das beim Klick nicht aus). */
async function submitForm(button: ReturnType<ReturnType<typeof mount>['get']>): Promise<void> {
  const form = (button.element as HTMLElement).closest('form')
  if (!form) throw new Error('Knopf ohne Formular')
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
  await flushPromises()
}
