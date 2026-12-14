/**
 * Hellgold-Buttons (Werte wie Kodinitools-Home #568 / Alarmtool #119):
 * Token-Werte je Theme, WCAG-Kontraste, Einbindung und Nutzung in den Komponenten.
 */
import { describe, expect, it } from 'vitest'
import { contrastRatio, parseBlock, readRelative } from './helpers/tokenTestUtils'

const base = import.meta.url
const css = readRelative(base, '../src/design-system/gold-buttons.css')
const styleCss = readRelative(base, '../src/style.css')
const dark = parseBlock(css, ':root', 'gold-buttons.css')
const light = parseBlock(css, ":root[data-theme='light']", 'gold-buttons.css')

const INK = '#2a1a04'
const stops = (b: Record<string, string>, kind: '' | 'hover-' | 'active-'): string[] =>
  [1, 2, 3].map((n) => b[`--btn-gold-${kind}${n}`] ?? '')

describe('Token-Werte', () => {
  it('Dunkel: Hellgold-Stufen, Schrift #2a1a04 ohne Kontur', () => {
    expect(stops(dark, '')).toEqual(['#f1deba', '#e3c798', '#d3ab6f'])
    expect(stops(dark, 'hover-')).toEqual(['#e6cca0', '#d8b37a', '#cc9e5c'])
    expect(dark['--btn-gold-text']).toBe(INK)
    expect(dark['--btn-gold-contour']).toBe('none')
  })

  it('Hell: Hellgold-Stufen, weiße Schrift mit 1-px-Kontur, Rahmen #7a5218', () => {
    expect(stops(light, '')).toEqual(['#f7e8c9', '#ecd6ae', '#dcba85'])
    expect(stops(light, 'hover-')).toEqual(['#efdcb6', '#e0c290', '#d2a96b'])
    expect(light['--btn-gold-text']).toBe('#ffffff')
    expect(light['--btn-gold-ink']).toBe(INK)
    expect(light['--btn-gold-border']).toBe('#7a5218')
    expect(light['--btn-gold-contour']?.match(/var\(--btn-gold-ink\)/g)).toHaveLength(8)
  })

  it('deklariert die Verläufe (mit var()) in beiden Theme-Blöcken', () => {
    for (const block of [dark, light])
      for (const name of ['--btn-gold-bg', '--btn-gold-bg-hover', '--btn-gold-bg-active'])
        expect(block[name]).toMatch(/^linear-gradient\(/)
  })
})

describe('Kontrast (WCAG 2.2)', () => {
  it('Dunkel: Schrift auf allen Goldstufen ≥ 4,5:1 (Ruhe ≥ 7:1)', () => {
    for (const bg of stops(dark, '')) expect(contrastRatio(INK, bg)).toBeGreaterThanOrEqual(7)
    for (const bg of [...stops(dark, 'hover-'), ...stops(dark, 'active-')])
      expect(contrastRatio(INK, bg)).toBeGreaterThanOrEqual(4.5)
  })

  it('Hell: Kontur gegen Gold ≥ 4,5:1, Weiß gegen Kontur ≥ 7:1', () => {
    for (const bg of [...stops(light, ''), ...stops(light, 'hover-'), ...stops(light, 'active-')])
      expect(contrastRatio(INK, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', INK)).toBeGreaterThanOrEqual(16.8)
  })

  it('Hell: Rahmen hebt die Fläche von der Seite ab (≥ 3:1, WCAG 1.4.11)', () => {
    expect(contrastRatio('#7a5218', '#f6f5f1')).toBeGreaterThanOrEqual(6.3)
    expect(contrastRatio('#7a5218', '#ffffff')).toBeGreaterThanOrEqual(6.3)
    // Feldfläche --ds-surface-2 (z. B. Werkzeugleisten)
    expect(contrastRatio('#7a5218', '#f0eee8')).toBeGreaterThanOrEqual(3)
  })

  it('Fokusring ≥ 3:1 gegen die Seite', () => {
    expect(contrastRatio(light['--btn-gold-focus'] ?? '', '#f6f5f1')).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(dark['--btn-gold-focus'] ?? '', '#0a1324')).toBeGreaterThanOrEqual(3)
  })
})

describe('Einbindung und Nutzung', () => {
  it('wird in style.css direkt nach den Tokens importiert', () => {
    expect(styleCss).toContain(
      "@import './design-system/tokens-v2.css';\n@import './design-system/gold-buttons.css';",
    )
  })

  it('Klasse hat Hover, Gedrückt, Fokus, Deaktiviert, forced-colors und 44 px Mindesthöhe', () => {
    for (const part of [
      '#app .kt-btn-gold:hover',
      '#app .kt-btn-gold:active',
      '#app .kt-btn-gold:focus-visible',
      '#app .kt-btn-gold:disabled',
      '@media (forced-colors: active)',
      'min-height: 44px',
    ])
      expect(css).toContain(part)
  })

  it.each([
    'components/AiPanel.vue',
    'components/GraphicPanel.vue',
    'components/MergePreviewDialog.vue',
    'components/ProjectPanel.vue',
    'components/SendToEditorDialog.vue',
    'components/SpeedPanel.vue',
    'components/StillAiImage.vue',
    'components/StillClipPanel.vue',
    'components/TextPanel.vue',
    'components/VideoTrimmer.vue',
    'components/timeline/ExportDialog.vue',
    'components/timeline/ProjectDialog.vue',
  ])('%s: jeder gefüllte .btn.primary trägt kt-btn-gold', (file) => {
    const source = readRelative(base, `../src/${file}`)
    const template = source.slice(0, source.indexOf('<style'))
    const primaries = [...template.matchAll(/class="(btn[^"]*\bprimary\b[^"]*)"/g)]
    expect(primaries.length).toBeGreaterThan(0)
    for (const [, cls] of primaries) expect(cls).toContain('kt-btn-gold')
    // Alte flache Akzentfläche ist entfernt
    expect(source).not.toMatch(/\.btn\.primary \{[^}]*background: var\(--ds-accent\)/)
  })
})
