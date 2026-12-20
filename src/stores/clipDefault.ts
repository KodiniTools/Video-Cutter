import { defineStore } from 'pinia'
import { ref } from 'vue'
import { parseClipDefault, type ClipDefault } from '@/timeline/clipDefault'

const STORAGE_KEY = 'videoCutter.clipDefault'

function readStorage(): ClipDefault | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? parseClipDefault(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

/**
 * Video-Standard: gespeicherte Einstellungen eines Video-Clips, die neue
 * Videos übernehmen. Bleibt in diesem Browser erhalten, bis der Nutzer ihn
 * aufhebt (wie der Text-Standard).
 */
export const useClipDefaultStore = defineStore('clipDefault', () => {
  const value = ref<ClipDefault | null>(readStorage())

  /** Standard speichern; `false` = unbrauchbar (z. B. kein Teil gewählt). */
  function save(def: ClipDefault | null): boolean {
    const parsed = parseClipDefault(def)
    if (!parsed) return false
    value.value = parsed
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed))
    } catch {
      // Gesperrter Speicher: Standard gilt nur für diese Sitzung.
    }
    return true
  }

  function clear(): void {
    value.value = null
    try {
      localStorage.removeItem(STORAGE_KEY)
    } catch {
      // nichts zu tun
    }
  }

  return { value, save, clear }
})
