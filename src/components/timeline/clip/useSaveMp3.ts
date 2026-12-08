import { computed, reactive, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { AUDIO_LIBRARY_UNSUPPORTED } from '@/lib/audioLibraryApi'
import { useAudioLibraryStore } from '@/stores/audioLibrary'
import { useTimelineStore } from '@/stores/timeline'
import type { AudioClip } from '@/timeline/model'

/**
 * Ton-Clip als MP3 in den Ton-Ordner legen. Die Meldung gehört zu dem Clip,
 * für den gespeichert wurde, und bleibt erhalten, solange das Feld „Clip“ lebt.
 */
export function useSaveMp3(audio: Ref<AudioClip | null>, commit: () => void) {
  const { t } = useI18n()
  const store = useTimelineStore()
  const audioLib = useAudioLibraryStore()
  const note = ref<{ clip: string; text: string; error: boolean } | null>(null)

  async function save(): Promise<void> {
    commit()
    const clip = audio.value
    if (!clip || audioLib.savingClip) return
    note.value = null
    try {
      const file = await audioLib.saveClip(store.doc, clip.id)
      note.value = {
        clip: clip.id,
        text: t('timeline.clipInspector.mp3Saved', { name: file.name }),
        error: false,
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      note.value = {
        clip: clip.id,
        text:
          msg === AUDIO_LIBRARY_UNSUPPORTED
            ? t('timeline.audioFolder.outdated')
            : msg || t('timeline.audioFolder.failed'),
        error: true,
      }
    }
  }

  return reactive({
    /** Irgendein Clip wird gerade gespeichert: Knopf gesperrt. */
    busy: computed(() => audioLib.savingClip !== null),
    /** Genau dieser Clip wird gerade gespeichert. */
    saving: computed(() => audio.value !== null && audioLib.savingClip === audio.value.id),
    /** Meldung zum markierten Clip, sonst `null`. */
    status: computed(() => (note.value && note.value.clip === audio.value?.id ? note.value : null)),
    save,
  })
}

export type SaveMp3 = ReturnType<typeof useSaveMp3>
