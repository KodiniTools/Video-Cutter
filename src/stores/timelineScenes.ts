import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { fetchScenes, type SceneAnalysis } from '@/lib/scenesApi'
import { splitClipsAtBeats, type BeatResult } from '@/timeline/beats'
import { clipEnd, findClip, type OpError, type Time } from '@/timeline/model'
import {
  addSceneMarkers,
  DEFAULT_SCENE_SENSITIVITY,
  removeSceneMarkers,
  sceneFpsMismatch,
  sceneMarkerCount,
  sceneSourceClip,
  sceneTimes,
} from '@/timeline/scenes'
import { useTimelineStore } from './timeline'

/**
 * Szenenwechsel (neuer Editor): Wechsel im Bild eines Video-Clips erkennen
 * lassen, mit der Empfindlichkeit auswählen und übernehmen – als Szenen-Marker
 * oder als Schnitte im Clip. Nur Bedienzustand; gespeichert wird erst, was
 * übernommen ist.
 */
export const useTimelineScenesStore = defineStore('timelineScenes', () => {
  const timeline = useTimelineStore()

  /** Clip, dessen Szenenwechsel erkannt wurden. */
  const clipId = ref<string | null>(null)
  const analysis = shallowRef<SceneAnalysis | null>(null)
  const loading = ref(false)
  /** Fehlermeldung bzw. `SCENES_UNSUPPORTED`. */
  const error = ref('')
  /** Empfindlichkeit in Prozent; höher = mehr Wechsel. */
  const sensitivity = ref(DEFAULT_SCENE_SENSITIVITY)

  let controller: AbortController | null = null

  const sourceClip = computed(() => sceneSourceClip(timeline.doc, clipId.value))

  /**
   * Wechsel auf der Timeline (leer ohne Ergebnis oder ohne Clip): im Clip und
   * in allen Stücken desselben Videos auf seiner Spur, damit nach dem Teilen
   * nichts verloren geht.
   */
  const times = computed<Time[]>(() => {
    const a = analysis.value
    const c = sourceClip.value
    if (!a || !c || c.kind !== 'video') return []
    const loc = findClip(timeline.doc, c.id)
    const pieces = (loc?.track.clips ?? [c]).filter(
      (x) => x.kind === 'video' && x.asset === c.asset,
    )
    const fps = timeline.doc.settings.fps
    // Ein Wechsel genau an der Naht zweier Stücke (schon geteilt) bleibt
    // sichtbar, damit Springen und Marker auch nach dem Teilen gehen.
    const all = pieces.flatMap((x) => {
      if (x.kind !== 'video') return []
      const joined = pieces.some(
        (p) =>
          p !== x &&
          p.kind === 'video' &&
          clipEnd(p) === x.start &&
          Math.abs(p.sourceIn + (clipEnd(p) - p.start) * p.speed - x.sourceIn) <= 1_000,
      )
      return sceneTimes(a, x, sensitivity.value, fps, joined)
    })
    return [...new Set(all)].sort((p, q) => p - q)
  })

  const sceneMarkers = computed(() => sceneMarkerCount(timeline.doc))

  /** Bildrate des Videos, wenn sie von der des Projekts abweicht. */
  const fpsMismatch = computed(() => sceneFpsMismatch(timeline.doc, sourceClip.value))

  /** Szenenwechsel des Clips erkennen lassen (beim Server, einmal je Medium). */
  async function detect(id: string): Promise<boolean> {
    const clip = sceneSourceClip(timeline.doc, id)
    if (!clip || clip.kind !== 'video') return false
    controller?.abort()
    const ctrl = new AbortController()
    controller = ctrl
    loading.value = true
    error.value = ''
    try {
      const result = await fetchScenes(clip.asset, ctrl.signal)
      if (controller !== ctrl) return false
      clipId.value = id
      analysis.value = result
      return result.cuts.length > 0
    } catch (err) {
      if (controller !== ctrl || ctrl.signal.aborted) return false
      error.value = err instanceof Error ? err.message : String(err)
      return false
    } finally {
      if (controller === ctrl) {
        loading.value = false
        controller = null
      }
    }
  }

  /** Ergebnis verwerfen (nichts auf der Timeline ändert sich). */
  function clear(): void {
    controller?.abort()
    controller = null
    loading.value = false
    clipId.value = null
    analysis.value = null
    error.value = ''
  }

  function run<T>(op: () => BeatResult<T>): { info: T } | { error: OpError } {
    const result = op()
    if (!result.ok) return { error: result.error }
    timeline.apply(() => ({ ok: true, doc: result.doc }))
    return { info: result.info }
  }

  function applyMarkers() {
    return run(() => addSceneMarkers(timeline.doc, times.value))
  }

  function removeMarkers() {
    return run(() => removeSceneMarkers(timeline.doc))
  }

  /** Den Clip (samt verknüpftem Ton) an jedem Wechsel teilen. */
  function splitClip() {
    const c = sourceClip.value
    const loc = c ? findClip(timeline.doc, c.id) : null
    if (!loc) return { error: 'clip-not-found' as OpError }
    return run(() => splitClipsAtBeats(timeline.doc, loc.track.id, times.value))
  }

  return {
    clipId,
    analysis,
    loading,
    error,
    sensitivity,
    sourceClip,
    times,
    sceneMarkers,
    fpsMismatch,
    detect,
    clear,
    applyMarkers,
    removeMarkers,
    splitClip,
  }
})
