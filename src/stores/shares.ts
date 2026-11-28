import { defineStore } from 'pinia'
import { ref } from 'vue'
import { createShare, deleteShare, listShares, type SharedVideo } from '@/lib/sharesApi'

/**
 * Geteilte Videos auf dem Server. Gemeinsamer Stand für den Knopf im
 * Export-Dialog und die Liste in der Seitenleiste. Fehler werfen die Aktionen
 * weiter; die Komponenten zeigen sie an.
 */
export const useSharesStore = defineStore('shares', () => {
  const shares = ref<SharedVideo[]>([])
  const totalBytes = ref(0)
  const maxBytes = ref(0)
  /** Einmal erfolgreich geladen? */
  const loaded = ref(false)
  const loading = ref(false)

  async function load(): Promise<void> {
    loading.value = true
    try {
      const list = await listShares()
      shares.value = list.shares
      totalBytes.value = list.totalBytes
      maxBytes.value = list.maxBytes
      loaded.value = true
    } finally {
      loading.value = false
    }
  }

  async function create(jobId: string): Promise<SharedVideo> {
    const share = await createShare(jobId)
    shares.value = [share, ...shares.value.filter((s) => s.id !== share.id)]
    totalBytes.value += share.size
    return share
  }

  async function remove(id: string): Promise<void> {
    await deleteShare(id)
    const gone = shares.value.find((s) => s.id === id)
    shares.value = shares.value.filter((s) => s.id !== id)
    if (gone) totalBytes.value = Math.max(0, totalBytes.value - gone.size)
  }

  return { shares, totalBytes, maxBytes, loaded, loading, load, create, remove }
})
