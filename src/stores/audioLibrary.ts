import { defineStore } from 'pinia'
import { ref } from 'vue'
import {
  audioFileToMedia,
  deleteAudioFile,
  listAudioFiles,
  saveClipAsMp3,
  type AudioFile,
} from '@/lib/audioLibraryApi'
import type { MediaView } from '@/lib/mediaApi'
import type { TimelineDoc } from '@/timeline/model'

/**
 * Ton-Ordner auf dem Server (MP3s aus Ton-Clips). Gemeinsamer Stand für den
 * Knopf im Clip-Feld und die Ordner-Ansicht in der Seitenleiste.
 * Fehler werfen die Aktionen weiter; die Komponenten zeigen sie an.
 */
export const useAudioLibraryStore = defineStore('audioLibrary', () => {
  const files = ref<AudioFile[]>([])
  const totalBytes = ref(0)
  const maxBytes = ref(0)
  /** Einmal erfolgreich geladen? */
  const loaded = ref(false)
  const loading = ref(false)
  /** Clip, dessen MP3 gerade erzeugt wird. */
  const savingClip = ref<string | null>(null)

  async function load(): Promise<void> {
    loading.value = true
    try {
      const list = await listAudioFiles()
      files.value = list.files
      totalBytes.value = list.totalBytes
      maxBytes.value = list.maxBytes
      loaded.value = true
    } finally {
      loading.value = false
    }
  }

  async function saveClip(doc: TimelineDoc, clipId: string): Promise<AudioFile> {
    if (savingClip.value) throw new Error('busy')
    savingClip.value = clipId
    try {
      const file = await saveClipAsMp3(doc, clipId)
      files.value = [file, ...files.value.filter((f) => f.id !== file.id)]
      totalBytes.value += file.size
      return file
    } finally {
      savingClip.value = null
    }
  }

  async function remove(id: string): Promise<void> {
    await deleteAudioFile(id)
    const gone = files.value.find((f) => f.id === id)
    files.value = files.value.filter((f) => f.id !== id)
    if (gone) totalBytes.value = Math.max(0, totalBytes.value - gone.size)
  }

  function toMedia(id: string): Promise<MediaView> {
    return audioFileToMedia(id)
  }

  return {
    files,
    totalBytes,
    maxBytes,
    loaded,
    loading,
    savingClip,
    load,
    saveClip,
    remove,
    toMedia,
  }
})
