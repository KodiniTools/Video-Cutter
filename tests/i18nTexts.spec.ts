import { describe, it, expect } from 'vitest'
import { i18n } from '@/i18n'
import { de as deTexts } from '@/locales/de'
import { en as enTexts } from '@/locales/en'

type Tree = { [key: string]: Tree | string }

/** Alle Texte einer Sprache als flache Liste `[Schlüssel, Text]`. */
function flatten(node: unknown, path = ''): [string, string][] {
  if (typeof node === 'string') return [[path, node]]
  if (!node || typeof node !== 'object') return []
  return Object.entries(node as Tree).flatMap(([key, value]) =>
    flatten(value, path ? `${path}.${key}` : key),
  )
}

const de = flatten(i18n.global.getLocaleMessage('de'))
const en = flatten(i18n.global.getLocaleMessage('en'))

describe('Texte der Oberfläche', () => {
  it('nennen keine Server-Einstellungen oder Entwicklerbefehle', () => {
    const internal = /deploy\.sh|_API_KEY|\.env\b|\bpm2\b|SKIP_API|Backend-\.env/i
    const hits = [...de, ...en].filter(([, text]) => internal.test(text)).map(([key]) => key)
    expect(hits).toEqual([])
  })

  it('sprechen Besucher auf Deutsch in der Sie-Form an', () => {
    const informal = /\b(du|dir|dich|dein|deine|deinen|deinem|deiner|deines|euch|euer|eure)\b/i
    // Befehlsformen der Du-Form am Satzanfang oder nach „und“, „–“, Komma.
    const imperative =
      /(^|[.!?:…–,] |\bund )(lade|lege|prüfe|öffne|kopiere|markiere|versuche|wähle|klicke|ziehe|nutze|speichere|schalte|starte|warte|gib|nimm)\b(?! Sie\b)/i
    const hits = de
      .filter(([, text]) => informal.test(text) || imperative.test(text))
      .map(([key]) => key)
    expect(hits).toEqual([])
  })

  it('haben in beiden Sprachdateien dieselben Schlüssel', () => {
    const keys = (list: [string, string][]) => list.map(([key]) => key).sort()
    const deKeys = keys(flatten(deTexts))
    const enKeys = keys(flatten(enTexts))
    expect(deKeys.filter((key) => !enKeys.includes(key))).toEqual([])
    expect(enKeys.filter((key) => !deKeys.includes(key))).toEqual([])
  })

  it('schreiben „Normalize“ einheitlich', () => {
    const hits = en.filter(([, text]) => /normalis/i.test(text)).map(([key]) => key)
    expect(hits).toEqual([])
  })
})
