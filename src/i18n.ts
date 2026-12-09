import { createI18n } from 'vue-i18n'
import { mergeMessages, site } from '@/content/site'
import { de } from '@/locales/de'
import { en } from '@/locales/en'

/** Eingebaute Texte je Sprache; die Texte selbst stehen in `src/locales/`. */
const messages = { de, en } as const

export const i18n = createI18n({
  legacy: false,
  locale: 'de',
  fallbackLocale: 'en',
  // Designer-Texte (src/content/site.json) über die eingebauten Standards legen.
  messages: mergeMessages(messages, site.texts),
})

export type AppLocale = 'de' | 'en'
