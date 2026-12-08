import { onBeforeUnmount } from 'vue'
import { useTimelineStore } from '@/stores/timeline'

/**
 * Ein Zug an einem Regler im Feld „Clip“: vom ersten `begin` bis `commit`
 * ein einziger Rückgängig-Schritt. Alle Abschnitte des Feldes teilen sich
 * denselben Zug, deshalb legt ihn das Feld an und reicht ihn weiter.
 */
export interface ClipGesture {
  /** Vor einer Änderung durch einen Regler; mehrfaches Aufrufen schadet nicht. */
  begin(): void
  /** Schließt den laufenden Zug ab (ohne laufenden Zug: nichts). */
  commit(): void
}

export function useClipGesture(): ClipGesture {
  const store = useTimelineStore()
  let editing = false
  function commit(): void {
    if (!editing) return
    editing = false
    store.endGesture()
  }
  onBeforeUnmount(commit)
  return {
    begin() {
      if (editing) return
      store.beginGesture()
      editing = true
    },
    commit,
  }
}
