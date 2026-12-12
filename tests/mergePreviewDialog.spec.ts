import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { i18n } from '@/i18n'
import MergePreviewDialog, { type MergePreviewClip } from '@/components/MergePreviewDialog.vue'

function mountDialog(props: {
  src: string | null
  mergeDisabled?: boolean
  kind?: 'merge' | 'cut'
  clips?: MergePreviewClip[]
}) {
  return mount(MergePreviewDialog, { props, global: { plugins: [i18n] } })
}

// jsdom kennt kein Abspielen.
vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})

describe('MergePreviewDialog', () => {
  it('ohne src geschlossen und ohne Video', () => {
    const w = mountDialog({ src: null })
    expect(w.find('dialog').attributes('open')).toBeUndefined()
    expect(w.find('video').exists()).toBe(false)
  })

  it('mit src offen, spielt die Vorschau und meldet Schließen/Zusammenfügen', async () => {
    const w = mountDialog({ src: 'blob:vorschau' })
    expect(w.find('dialog').attributes('open')).toBeDefined()
    expect(w.find('video').attributes('src')).toBe('blob:vorschau')
    const [close, merge] = w.findAll('.actions button')
    await close.trigger('click')
    await merge.trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
    expect(w.emitted('merge')).toHaveLength(1)
  })

  it('Zusammenfügen lässt sich sperren; src = null schließt wieder', async () => {
    const w = mountDialog({ src: 'blob:x', mergeDisabled: true })
    expect(w.find('.actions .primary').attributes('disabled')).toBeDefined()
    await w.setProps({ src: null })
    expect(w.find('dialog').attributes('open')).toBeUndefined()
  })

  it('zeigt je Clip den verwendeten Bereich und markiert gekürzte Clips', () => {
    i18n.global.locale.value = 'de'
    const w = mountDialog({
      src: 'blob:x',
      clips: [
        { name: 'Bild-Clip_5s.mp4', start: 0, end: 5, trimmed: false },
        { name: 'video.mp4', start: 6, end: 14.72, trimmed: true },
      ],
    })
    const rows = w.findAll('.clip')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('00:00.000 – 00:05.000')
    expect(rows[0].find('.clip-tag').exists()).toBe(false)
    expect(rows[1].text()).toContain('00:06.000 – 00:14.720')
    expect(rows[1].text()).toContain('00:08.720')
    expect(rows[1].find('.clip-tag').text()).toBe('gekürzt')
  })

  it('Schnitt-Vorschau: eigene Texte und Knopf „Jetzt schneiden“', async () => {
    i18n.global.locale.value = 'de'
    const w = mountDialog({ src: 'blob:x', kind: 'cut' })
    expect(w.find('.title').text()).toBe('Vorschau des geschnittenen Videos')
    expect(w.find('.actions .primary').text()).toBe('Jetzt schneiden')
    expect(w.find('.hint').text()).toContain('Ausschnitt korrigieren')
    await w.find('.actions .primary').trigger('click')
    expect(w.emitted('merge')).toHaveLength(1)
    // Standard bleibt das Zusammenfügen.
    expect(mountDialog({ src: 'blob:x' }).find('.actions .primary').text()).toBe(
      'Jetzt zusammenfügen',
    )
  })

  it('ohne Clips keine Liste', () => {
    expect(mountDialog({ src: 'blob:x' }).find('.clips').exists()).toBe(false)
  })
})
