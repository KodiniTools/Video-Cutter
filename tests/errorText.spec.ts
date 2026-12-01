import { describe, it, expect, afterEach } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ERROR_PATTERNS_EN, ERROR_TEXT_EN, localizeError, translateError } from '@/lib/errorText'
import { fallbackErrorMessage, rateLimitMessage } from '@/lib/httpError'
import { i18n } from '@/i18n'

function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return filesIn(path)
    return /\.(ts|vue)$/.test(name) ? [path] : []
  })
}

/** Deutsche Meldungen aus dem Quelltext: Platzhalter `${…}` werden durch `7` ersetzt. */
function messagesIn(dir: string, pattern: RegExp): string[] {
  const found = new Set<string>()
  for (const file of filesIn(dir)) {
    const source = readFileSync(file, 'utf8')
    for (const m of source.matchAll(pattern)) {
      const text = m[2].replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '7').replace(/\\"/g, '"')
      if (/[a-zäöü]{3}/.test(text) && text.includes(' ')) found.add(text)
    }
  }
  return [...found]
}

const SERVER_ERRORS =
  /(?:error:\s*|ValidationError\(\s*|super\(\s*|new Error\(\s*|message\s*=\s*)(['`"])((?:\\.|(?!\1).)*)\1/gs
const WRAPPED = /localizeError\(\s*(?:[\w.?]+\s*(?:\?\?|\|\|)\s*)?(['`"])((?:\\.|(?!\1).)*)\1/gs

afterEach(() => {
  i18n.global.locale.value = 'de'
})

describe('errorText', () => {
  it('lässt deutsche und unbekannte Meldungen unverändert', () => {
    expect(translateError('Projekt nicht gefunden.', 'de')).toBe('Projekt nicht gefunden.')
    expect(translateError('AI_CANCELLED', 'en')).toBe('AI_CANCELLED')
    expect(translateError('', 'en')).toBe('')
  })

  it('übersetzt feste Meldungen und solche mit Werten', () => {
    expect(translateError('Projekt nicht gefunden.', 'en')).toBe('Project not found.')
    expect(translateError('Text 3 ist zu lang (max. 500 Zeichen).', 'en')).toBe(
      'Text 3 is too long (max. 500 characters).',
    )
    expect(translateError('FFmpeg-Fehler (Code 1). Invalid data found', 'en')).toBe(
      'The video could not be processed (code 1).',
    )
  })

  it('übersetzt die Ersatzmeldungen des Browsers', () => {
    for (const text of [
      rateLimitMessage(null),
      rateLimitMessage(1),
      rateLimitMessage(30),
      rateLimitMessage(60),
      rateLimitMessage(600),
      fallbackErrorMessage(500),
    ]) {
      expect(translateError(text, 'en'), text).not.toBe(text)
    }
    expect(translateError(rateLimitMessage(120), 'en')).toContain('in 2 min')
  })

  it('folgt der Sprache der Oberfläche', () => {
    expect(localizeError('Die Timeline ist leer.')).toBe('Die Timeline ist leer.')
    i18n.global.locale.value = 'en'
    expect(localizeError('Die Timeline ist leer.')).toBe('The timeline is empty.')
  })

  it('kennt jede Fehlermeldung des Servers', () => {
    const messages = messagesIn(join(process.cwd(), 'server/src'), SERVER_ERRORS)
    expect(messages.length).toBeGreaterThan(150)
    const missing = messages.filter((m) => translateError(m, 'en') === m)
    expect(missing).toEqual([])
  })

  it('kennt jede Meldung, die der Browser-Code übersetzen lässt', () => {
    const messages = messagesIn(join(process.cwd(), 'src'), WRAPPED)
    expect(messages.length).toBeGreaterThan(20)
    const missing = messages.filter((m) => translateError(m, 'en') === m)
    expect(missing).toEqual([])
  })

  it('enthält keine deutschen Reste und keine Server-Einstellungen', () => {
    const texts = [...Object.values(ERROR_TEXT_EN), ...ERROR_PATTERNS_EN.map(([, text]) => text)]
    for (const text of texts) {
      expect(text, text).not.toMatch(/[äöüß]|API[-_ ]?KEY|\.env|deploy\.sh|pm2/i)
    }
  })
})
