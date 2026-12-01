import { defineStore } from 'pinia'
import { ref } from 'vue'
import { MissingGraphicsError } from '@/lib/graphicsApi'
import type { MediaView } from '@/lib/mediaApi'
import {
  createSnapshot,
  deleteSnapshot,
  listSnapshots,
  snapshotToMedia,
  type Snapshot,
} from '@/lib/snapshotsApi'
import { graphicImages } from '@/timeline/graphics'
import type { Time, TimelineDoc } from '@/timeline/model'

/**
 * Standbild-Ordner auf dem Server (PNG-Screenshots der Timeline). Gemeinsamer
 * Stand für den Knopf unter der Vorschau und die Ordner-Ansicht in der
 * Seitenleiste. Fehler werfen die Aktionen weiter; die Komponenten zeigen sie an.
 */
export const useSnapshotsStore = defineStore('snapshots', () => {
  const snapshots = ref<Snapshot[]>([])
  const totalBytes = ref(0)
  const maxBytes = ref(0)
  /** Einmal erfolgreich geladen? */
  const loaded = ref(false)
  const loading = ref(false)
  /** Wird gerade ein Standbild erzeugt? */
  const capturing = ref(false)
  /** Zuletzt erzeugtes Standbild (die Ordner-Ansicht klappt dafür auf). */
  const lastAdded = ref<string | null>(null)

  async function load(): Promise<void> {
    loading.value = true
    try {
      const list = await listSnapshots()
      snapshots.value = list.snapshots
      totalBytes.value = list.totalBytes
      maxBytes.value = list.maxBytes
      loaded.value = true
    } finally {
      loading.value = false
    }
  }

  /**
   * Bild der Timeline am Zeitpunkt `at` auf dem Server speichern. Formen,
   * Emojis und Bilder zeichnet der Browser: vorab hochladen; hat der Server
   * eines nicht mehr, einmal neu hochladen und wiederholen (wie beim Export).
   */
  async function capture(doc: TimelineDoc, at: Time): Promise<Snapshot> {
    if (capturing.value) throw new Error('busy')
    capturing.value = true
    try {
      const run = async () => createSnapshot(await graphicImages.prepare(doc), at)
      const snap = await run().catch((e: unknown) => {
        if (!(e instanceof MissingGraphicsError)) throw e
        graphicImages.forget(e.ids)
        return run()
      })
      snapshots.value = [snap, ...snapshots.value.filter((s) => s.id !== snap.id)]
      totalBytes.value += snap.size
      lastAdded.value = snap.id
      return snap
    } finally {
      capturing.value = false
    }
  }

  async function remove(id: string): Promise<void> {
    await deleteSnapshot(id)
    const gone = snapshots.value.find((s) => s.id === id)
    snapshots.value = snapshots.value.filter((s) => s.id !== id)
    if (gone) totalBytes.value = Math.max(0, totalBytes.value - gone.size)
    if (lastAdded.value === id) lastAdded.value = null
  }

  function toMedia(id: string): Promise<MediaView> {
    return snapshotToMedia(id)
  }

  return {
    snapshots,
    totalBytes,
    maxBytes,
    loaded,
    loading,
    capturing,
    lastAdded,
    load,
    capture,
    remove,
    toMedia,
  }
})
