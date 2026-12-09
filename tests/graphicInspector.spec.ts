import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import GraphicInspector from '@/components/timeline/GraphicInspector.vue'
import { i18n } from '@/i18n'
import { MAX_EMOJI_LENGTH, type GraphicSymbol } from '@/lib/graphicOverlay'
import { getImageAsset, hasImageAsset, type ImageAsset } from '@/lib/imageAssets'
import { NEUTRAL_ADJUST } from '@/lib/imageFilters'
import { animParts } from '@/lib/textOverlay'
import { useTimelineStore } from '@/stores/timeline'
import {
  clipGraphic,
  fitImageData,
  loopSpeedOf,
  newGraphicData,
  newImageData,
  type TimelineGraphicKind,
} from '@/timeline/graphics'
import { findClip, type OverlayClip } from '@/timeline/model'

vi.mock('@/lib/imageAssets', async (original) => ({
  ...(await original<typeof import('@/lib/imageAssets')>()),
  getImageAsset: vi.fn(),
  hasImageAsset: vi.fn(),
}))

const S = 1_000_000
const hasImage = vi.mocked(hasImageAsset)
const imageAsset = vi.mocked(getImageAsset)

/** Legt eine Grafik an, markiert sie und öffnet das Feld. */
function setup(data: Record<string, unknown>) {
  const store = useTimelineStore()
  const id = store.addGraphic(data, 4 * S)
  if (!id) throw new Error('Grafik nicht angelegt')
  store.select([id])
  const wrapper = mount(GraphicInspector, { global: { plugins: [i18n] } })
  const clip = (): OverlayClip => {
    const found = findClip(store.doc, id)?.clip
    if (found?.kind !== 'graphic') throw new Error('Clip fehlt')
    return found
  }
  const g = () => clipGraphic(clip().data)
  const has = (testid: string) => wrapper.find(`[data-testid=${testid}]`).exists()
  return { store, id, wrapper, clip, g, has }
}
const shape = (kind: TimelineGraphicKind, extra: { symbol?: GraphicSymbol; emoji?: string } = {}) =>
  setup({ ...newGraphicData(kind), ...extra })

/** Regler ziehen: mehrere Werte, dann loslassen. */
async function drag(wrapper: VueWrapper, testid: string, values: number[]): Promise<void> {
  const input = wrapper.get(`[data-testid=${testid}]`)
  for (const v of values) {
    ;(input.element as HTMLInputElement).value = String(v)
    await input.trigger('input')
  }
  await input.trigger('change')
}
async function choose(wrapper: VueWrapper, testid: string, value: string | number): Promise<void> {
  const select = wrapper.get(`[data-testid=${testid}]`)
  ;(select.element as HTMLSelectElement).value = String(value)
  await select.trigger('change')
}

describe('Feld „Form / Symbol / Emoji / Bild“', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    i18n.global.locale.value = 'de'
    hasImage.mockReset().mockReturnValue(false)
    imageAsset.mockReset().mockReturnValue(undefined)
  })

  it('erscheint nur, wenn genau eine Grafik markiert ist', async () => {
    const { store, id, wrapper, has } = shape('rect')
    expect(has('graphic-inspector')).toBe(true)
    expect(wrapper.get('h3').text()).toContain(i18n.global.t('graphics.kinds.rect'))

    store.seek(6 * S)
    const second = store.addGraphic(newGraphicData('ellipse'), 2 * S)
    store.select([id, second as string])
    await flushPromises()
    expect(has('graphic-inspector')).toBe(false)

    store.select([])
    await flushPromises()
    expect(has('graphic-inspector')).toBe(false)

    const text = store.addText({ text: 'Hallo' }, 2 * S)
    store.select([text as string])
    await flushPromises()
    expect(has('graphic-inspector')).toBe(false)
  })

  it('zeigt je Art nur die passenden Felder', () => {
    const fields = (kind: TimelineGraphicKind, extra = {}) => {
      setActivePinia(createPinia())
      const { has } = shape(kind, extra)
      return {
        height: has('graphic-h'),
        stroke: has('graphic-stroke'),
        fill: has('graphic-fill'),
        radius: has('graphic-radius'),
        symbol: has('graphic-symbol'),
        emoji: has('graphic-emoji'),
        image: has('graphic-fit'),
      }
    }
    const none = { symbol: false, emoji: false, image: false }
    expect(fields('rect')).toEqual({
      height: true,
      stroke: true,
      fill: true,
      radius: true,
      ...none,
    })
    expect(fields('ellipse')).toEqual({
      height: true,
      stroke: true,
      fill: true,
      radius: false,
      ...none,
    })
    expect(fields('line')).toEqual({
      height: false,
      stroke: true,
      fill: false,
      radius: false,
      ...none,
    })
    expect(fields('symbol', { symbol: 'star' })).toEqual({
      height: false,
      stroke: true,
      fill: true,
      radius: false,
      ...none,
      symbol: true,
    })
    expect(fields('emoji', { emoji: '🔥' })).toEqual({
      height: false,
      stroke: false,
      fill: false,
      radius: false,
      ...none,
      emoji: true,
    })
  })

  it('Regler ziehen ist ein Rückgängig-Schritt, eine Auswahl ein eigener', async () => {
    const { store, wrapper, g } = shape('rect')
    const before = g()
    await drag(wrapper, 'graphic-w', [0.3, 0.4, 0.5])
    expect(g().w).toBe(0.5)
    await drag(wrapper, 'graphic-rotation', [45])
    expect(g().rotation).toBe(45)
    const fill = wrapper.get('[data-testid=graphic-fill]')
    ;(fill.element as HTMLInputElement).value = '#ff0000'
    await fill.trigger('change')
    expect(g().fill).toBe('#ff0000')

    store.undo()
    expect(g().fill).toBe(before.fill)
    expect(g().rotation).toBe(45)
    store.undo()
    expect(g().rotation).toBe(before.rotation)
    expect(g().w).toBe(0.5)
    store.undo()
    expect(g().w).toBe(before.w)
  })

  it('eine Auswahl mitten im Ziehen schließt den Zug vorher ab', async () => {
    const { store, wrapper, g } = shape('rect')
    const before = g()
    const width = wrapper.get('[data-testid=graphic-w]')
    ;(width.element as HTMLInputElement).value = '0.5'
    await width.trigger('input')
    await choose(wrapper, 'graphic-loop', 'pulse')
    expect(g()).toMatchObject({ w: 0.5, loop: 'pulse' })
    store.undo()
    expect(g()).toMatchObject({ w: 0.5, loop: before.loop })
    store.undo()
    expect(g().w).toBe(before.w)
  })

  it('Symbol wählen und Emoji eingeben (höchstens 16 Zeichen)', async () => {
    const symbol = shape('symbol', { symbol: 'star' })
    await choose(symbol.wrapper, 'graphic-symbol', 'heart')
    expect(symbol.g().symbol).toBe('heart')

    setActivePinia(createPinia())
    const emoji = shape('emoji', { emoji: '🔥' })
    const input = emoji.wrapper.get('[data-testid=graphic-emoji]')
    ;(input.element as HTMLInputElement).value = '🎉'.repeat(MAX_EMOJI_LENGTH + 4)
    await input.trigger('input')
    await input.trigger('change')
    expect(emoji.g().emoji).toBe('🎉'.repeat(MAX_EMOJI_LENGTH))
    expect((input.element as HTMLInputElement).value).toBe('🎉'.repeat(MAX_EMOJI_LENGTH))
    // Vorgaben setzen das Emoji mit einem Klick.
    const preset = emoji.wrapper.get('.emojis button')
    await preset.trigger('click')
    expect(emoji.g().emoji).toBe(preset.text())
    expect(preset.attributes('aria-pressed')).toBe('true')
  })

  it('Ein- und Ausblenden sind getrennt; das Tempo ohne Animation ist gesperrt', async () => {
    const { wrapper, clip } = shape('rect')
    const disabled = (testid: string) =>
      wrapper.get(`[data-testid=${testid}]`).attributes('disabled') !== undefined
    await choose(wrapper, 'graphic-animation', 'none')
    await choose(wrapper, 'graphic-anim-out', 'none')
    expect(disabled('graphic-anim-speed')).toBe(true)
    expect(disabled('graphic-anim-out-speed')).toBe(true)
    expect(disabled('graphic-loop-speed')).toBe(true)

    await choose(wrapper, 'graphic-animation', 'pop')
    expect(animParts(clip().data)).toMatchObject({ in: 'pop', out: 'none' })
    expect(disabled('graphic-anim-speed')).toBe(false)
    expect(disabled('graphic-anim-out-speed')).toBe(true)

    await choose(wrapper, 'graphic-anim-out', 'fade')
    await choose(wrapper, 'graphic-anim-out-speed', 2)
    expect(animParts(clip().data)).toMatchObject({ in: 'pop', out: 'fade', outSpeed: 2 })
  })

  it('das Tempo der Dauer-Animation ändert sich nicht mit dem Tempo des Einblendens', async () => {
    const { wrapper, clip } = shape('rect')
    await choose(wrapper, 'graphic-animation', 'pop')
    await choose(wrapper, 'graphic-loop', 'pulse')
    // Ohne eigenes Tempo gilt bisher das des Einblendens (1×) …
    expect(loopSpeedOf(clip().data)).toBe(1)
    await choose(wrapper, 'graphic-anim-speed', 2)
    expect(animParts(clip().data).inSpeed).toBe(2)
    // … und bleibt beim Ändern des Einblendens stehen.
    expect(loopSpeedOf(clip().data)).toBe(1)
    await choose(wrapper, 'graphic-loop-speed', 0.5)
    expect(loopSpeedOf(clip().data)).toBe(0.5)
    expect(animParts(clip().data).inSpeed).toBe(2)
  })

  it('Mitte verschieben bleibt im Bild (0 … 100 %)', async () => {
    const { wrapper, g } = shape('rect')
    await drag(wrapper, 'graphic-x', [0.25])
    await drag(wrapper, 'graphic-y', [1.4])
    expect(g()).toMatchObject({ x: 0.25, y: 1 })
  })

  describe('Bild', () => {
    const asset = { id: 'img', name: 'foto.png', width: 2000, height: 1000 } as ImageAsset
    const image = (extra: Record<string, unknown> = {}) =>
      setup({ ...newImageData('img'), ...extra })

    it('fehlt das Bild im Browser: Warnung, Anpassen und Filter sind gesperrt', () => {
      const { wrapper } = image()
      expect(wrapper.get('[role=alert]').text()).toBe(i18n.global.t('timeline.imageMissing'))
      expect(wrapper.get('[data-testid=graphic-fit-cover]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid=graphic-filter]').attributes('disabled')).toBeDefined()
    })

    it('„Anpassen“ rechnet mit Bildgröße und Projektformat', async () => {
      hasImage.mockReturnValue(true)
      imageAsset.mockReturnValue(asset)
      const { store, wrapper, clip, has } = image()
      expect(wrapper.find('[role=alert]').exists()).toBe(false)
      expect(has('graphic-h')).toBe(false)

      await wrapper.get('[data-testid=graphic-fit-cover]').trigger('click')
      expect(clip().data).toMatchObject(fitImageData('cover', store.doc.settings, asset))
      await wrapper.get('[data-testid=graphic-fit-stretch]').trigger('click')
      expect(clip().data).toMatchObject(fitImageData('stretch', store.doc.settings, asset))
      // Gestreckt: die Höhe ist jetzt frei einstellbar.
      expect(has('graphic-h')).toBe(true)
      expect(wrapper.get('[data-testid=graphic-fit-stretch]').classes()).toContain('active')
      store.undo()
      expect(clip().data).toMatchObject(fitImageData('cover', store.doc.settings, asset))
    })

    it('Zuschnitt, Spiegeln und Bildbearbeitung samt Zurücksetzen', async () => {
      hasImage.mockReturnValue(true)
      const { wrapper, g, has } = image()
      await drag(wrapper, 'graphic-cropL', [0.1, 0.2])
      await drag(wrapper, 'graphic-cropT', [0.3])
      expect(g()).toMatchObject({ cropL: 0.2, cropT: 0.3 })
      await wrapper.get('.crop button.plain').trigger('click')
      expect(g()).toMatchObject({ cropL: 0, cropR: 0, cropT: 0, cropB: 0 })
      expect(wrapper.find('.crop button.plain').exists()).toBe(false)

      await wrapper.get('[data-testid=graphic-flip]').setValue(true)
      expect(g().flipX).toBe(true)

      const adjust = wrapper.get('[data-testid=graphic-adjust]')
      expect(adjust.attributes('open')).toBeUndefined()
      expect(has('graphic-filter-amount')).toBe(false)
      await choose(wrapper, 'graphic-filter', 'sepia')
      await drag(wrapper, 'graphic-filter-amount', [0.6])
      await drag(wrapper, 'graphic-brightness', [0.25])
      expect(g()).toMatchObject({ filter: 'sepia', filterAmount: 0.6, brightness: 0.25 })
      expect(adjust.attributes('open')).toBeDefined()
      await wrapper.get('[data-testid=graphic-adjust-reset]').trigger('click')
      expect(g()).toMatchObject(NEUTRAL_ADJUST)
      expect(has('graphic-adjust-reset')).toBe(false)
    })

    it('Schatten: Vorgaben „Schatten“ und „Leuchten“', async () => {
      hasImage.mockReturnValue(true)
      const { wrapper, g, has } = image()
      expect(has('graphic-shadow-preset')).toBe(false)
      await wrapper.get('[data-testid=graphic-shadow]').setValue(true)
      expect(g().shadow).toBe(true)
      await wrapper.get('[data-testid=graphic-glow-preset]').trigger('click')
      expect(g()).toMatchObject({ shadowColor: '#ffffff', shadowX: 0, shadowY: 0 })
      await wrapper.get('[data-testid=graphic-shadow-preset]').trigger('click')
      expect(g().shadowColor).toBe('#000000')
      await drag(wrapper, 'graphic-shadowX', [0.02])
      expect(g().shadowX).toBe(0.02)
      await wrapper.get('[data-testid=graphic-shadow]').setValue(false)
      expect(has('graphic-shadow-preset')).toBe(false)
    })
  })
})
