import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { i18n } from '@/i18n'

// Crawler ohne JavaScript (z. B. Bings SEO-Prüfung) lesen nur index.html:
// genau eine H1, passend zum deutschen App-Titel, und ein kurzer Titel.
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8')

describe('index.html (Rohtext)', () => {
  it('enthält genau eine H1 im App-Container, gleich dem deutschen App-Titel', () => {
    const h1s = [...html.matchAll(/<h1>([^<]*)<\/h1>/g)].map((m) => m[1])
    expect(h1s).toEqual([i18n.global.t('app.title', {}, { locale: 'de' })])
    expect(html).toContain('<div id="app"><h1>')
  })

  it('Titel hat höchstens 65 Zeichen (escaped)', () => {
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? ''
    expect(title.replace(/&/g, '&amp;').length).toBeLessThanOrEqual(65)
  })
})
