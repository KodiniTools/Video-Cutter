import { computed, onBeforeUnmount, reactive, ref, type Ref } from 'vue'
import { FACES_UNSUPPORTED, fetchFaces } from '@/lib/facesApi'
import { useTimelineStore } from '@/stores/timeline'
import { findClip, type VideoClip } from '@/timeline/model'
import { reframeCrop, reframeWindow } from '@/timeline/reframe'

/**
 * Gesicht mitführen: Der Ausschnitt eines Video-Clips folgt automatisch einem
 * Gesicht und füllt das Projektformat. Der Lauf gehört zum Feld „Clip“ und
 * läuft weiter, wenn zwischendurch ein anderer Clip markiert wird.
 */
export function useFaceFollow(video: Ref<VideoClip | null>, commit: () => void) {
  const store = useTimelineStore()
  const busy = ref(false)
  /** Meldung nach dem letzten Versuch (Schlüssel + Werte) samt Clip, zu dem sie gehört. */
  const note = ref<{
    clipId: string
    key: string
    values?: Record<string, number>
    error?: boolean
  } | null>(null)
  let abortRun: AbortController | null = null

  async function run(): Promise<void> {
    commit()
    const v = video.value
    const asset = v ? store.doc.assets[v.asset] : undefined
    if (!v || !asset || busy.value) return
    const clipId = v.id
    abortRun?.abort()
    const abort = (abortRun = new AbortController())
    busy.value = true
    note.value = { clipId, key: 'followWorking' }
    try {
      const track = await fetchFaces(v.asset, abort.signal)
      // Der Clip kann inzwischen geschnitten oder verschoben worden sein: neu lesen.
      const now = findClip(store.doc, clipId)?.clip
      if (!now || now.kind !== 'video') {
        note.value = null
        return
      }
      const result = reframeCrop(
        track,
        now,
        { width: asset.width ?? 0, height: asset.height ?? 0 },
        store.doc.settings,
      )
      if (result.kind !== 'ok') {
        const key = { fits: 'followFits', 'no-faces': 'followNone', 'no-size': 'followNone' }
        note.value = { clipId, key: key[result.kind], error: result.kind !== 'fits' }
        return
      }
      if (store.cropEditing === clipId) store.cropEditing = null
      store.setClipCrop(clipId, result.crop)
      const share = result.total > 0 ? Math.round((result.seen / result.total) * 100) : 0
      note.value = {
        clipId,
        key: result.crop.keys ? (share < 60 ? 'followDoneWeak' : 'followDone') : 'followStill',
        values: { share },
      }
    } catch (err) {
      if (abort.signal.aborted) return
      const message = err instanceof Error ? err.message : ''
      note.value =
        message === FACES_UNSUPPORTED
          ? { clipId, key: 'followOutdated', error: true }
          : { clipId, key: 'followFailed', error: true }
      if (message !== FACES_UNSUPPORTED) console.error('Gesicht mitführen fehlgeschlagen:', err)
    } finally {
      if (abortRun === abort) {
        abortRun = null
        busy.value = false
      }
    }
  }
  onBeforeUnmount(() => abortRun?.abort())

  return reactive({
    /** Kann der Clip das Projektformat durch einen Ausschnitt füllen (Format weicht ab)? */
    can: computed(() => {
      const v = video.value
      const asset = v ? store.doc.assets[v.asset] : undefined
      if (!asset?.width || !asset.height) return false
      return (
        reframeWindow({ width: asset.width, height: asset.height }, store.doc.settings) !== null
      )
    }),
    /** Folgt der Ausschnitt schon einem Gesicht? Dann so viele Punkte hat die Fahrt. */
    keys: computed(() => video.value?.crop?.keys?.length ?? 0),
    busy,
    /** Meldung zum markierten Clip, sonst `null`. */
    status: computed(() =>
      note.value && note.value.clipId === video.value?.id ? note.value : null,
    ),
    run,
  })
}

export type FaceFollow = ReturnType<typeof useFaceFollow>
