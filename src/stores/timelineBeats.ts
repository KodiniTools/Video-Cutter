import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { fetchBeats, type BeatAnalysis } from '@/lib/beatsApi'
import {
  addBeatMarkers,
  beatGridTimes,
  beatElementIds,
  beatMarkerCount,
  beatSourceClip,
  placeAtBeatMarkers,
  removeBeatElements,
  type BeatPick,
  fitClipsToBeats,
  removeBeatMarkers,
  splitClipsAtBeats,
  type BeatGrid,
  type BeatResult,
} from '@/timeline/beats'
import { findClip, type MarkerEffectKind, type OpError, type Time } from '@/timeline/model'
import { useTimelineStore } from './timeline'

/**
 * Schnitt im Takt (neuer Editor): Takt eines Ton- oder Video-Clips erkennen
 * lassen, das Raster auf der Timeline zeigen (prüfen, einrasten) und auf
 * Wunsch übernehmen. Nur Bedienzustand – gespeichert wird erst, was
 * übernommen ist (Marker, Schnitte).
 */
export const useTimelineBeatsStore = defineStore('timelineBeats', () => {
  const timeline = useTimelineStore()

  /** Clip, dessen Takt erkannt wurde (Quelle des Rasters). */
  const clipId = ref<string | null>(null)
  const analysis = shallowRef<BeatAnalysis | null>(null)
  const loading = ref(false)
  /** Fehlermeldung bzw. `BEATS_UNSUPPORTED`. */
  const error = ref('')
  const grid = ref<BeatGrid>('beat')
  const shift = ref(0)
  /** Verschiebung des Rasters in Millisekunden. */
  const offsetMs = ref(0)
  /** Raster auf der Timeline zeigen und daran einrasten. */
  const showGrid = ref(true)

  let controller: AbortController | null = null

  const sourceClip = computed(() => beatSourceClip(timeline.doc, clipId.value))

  /** Rasterpunkte auf der Timeline (leer ohne Ergebnis oder ohne Clip). */
  const times = computed<Time[]>(() => {
    const a = analysis.value
    const c = sourceClip.value
    if (!a || !c || (c.kind !== 'audio' && c.kind !== 'video')) return []
    return beatGridTimes(
      a,
      c,
      { grid: grid.value, shift: shift.value, offset: Math.round(offsetMs.value * 1000) },
      timeline.doc.settings.fps,
    )
  })

  /** Was die Timeline zeichnet (bei ausgeschaltetem Raster nichts). */
  const visibleTimes = computed(() => (showGrid.value ? times.value : []))

  watch(visibleTimes, (t) => timeline.setSnapGuides(t), { immediate: true })

  const beatMarkers = computed(() => beatMarkerCount(timeline.doc))
  /** Anzahl der an Takt-Marker gebundenen Clips. */
  const beatElements = computed(() => beatElementIds(timeline.doc).length)

  /** Takt des Clips erkennen lassen (beim Server, ein Abruf je Medium). */
  async function detect(id: string): Promise<boolean> {
    const clip = beatSourceClip(timeline.doc, id)
    if (!clip || (clip.kind !== 'audio' && clip.kind !== 'video')) return false
    controller?.abort()
    const ctrl = new AbortController()
    controller = ctrl
    loading.value = true
    error.value = ''
    try {
      const result = await fetchBeats(clip.asset, ctrl.signal)
      if (controller !== ctrl) return false
      clipId.value = id
      analysis.value = result
      shift.value = 0
      return result.beats.length > 0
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

  /** Raster verwerfen (nichts auf der Timeline ändert sich). */
  function clear(): void {
    controller?.abort()
    controller = null
    loading.value = false
    clipId.value = null
    analysis.value = null
    error.value = ''
  }

  /** Einen reinen Befehl als einen Verlaufsschritt anwenden; Ergebnis bzw. Fehler. */
  function run<T>(op: () => BeatResult<T>): { info: T } | { error: OpError } {
    const result = op()
    if (!result.ok) return { error: result.error }
    timeline.apply(() => ({ ok: true, doc: result.doc }))
    return { info: result.info }
  }

  function applyMarkers(effect: MarkerEffectKind | null, intensity?: number) {
    return run(() => addBeatMarkers(timeline.doc, times.value, { effect, intensity }))
  }

  function removeMarkers() {
    return run(() => removeBeatMarkers(timeline.doc))
  }

  /**
   * Zuletzt verwendete Vorlage (Clip-IDs). Sie gilt weiter, wenn danach
   * nichts markiert ist – z. B. nach Klick auf einen Marker oder ins Leere –,
   * damit sich dasselbe Element erneut setzen lässt.
   */
  const lastTemplate = ref<string[]>([])

  /** Vorlage: markierte Clips, sonst die zuletzt verwendeten, soweit noch vorhanden. */
  const templateIds = computed(() => {
    if (timeline.selection.length > 0) return timeline.selection
    return lastTemplate.value.filter((id) => findClip(timeline.doc, id) !== null)
  })
  /** Die Vorlage stammt aus dem Gedächtnis, nicht aus der Markierung. */
  const templateRemembered = computed(
    () => timeline.selection.length === 0 && templateIds.value.length > 0,
  )

  /** Vorlage an die gewählten Takt-Marker setzen. */
  function placeElements(pick: BeatPick, shorten: boolean) {
    const ids = [...templateIds.value]
    const r = run(() => placeAtBeatMarkers(timeline.doc, ids, pick, { shorten }))
    if ('info' in r) lastTemplate.value = ids
    return r
  }

  function removeElements() {
    return run(() => removeBeatElements(timeline.doc))
  }

  function fitClips(trackId: string) {
    return run(() => fitClipsToBeats(timeline.doc, trackId, times.value))
  }

  function splitClips(trackId: string) {
    return run(() => splitClipsAtBeats(timeline.doc, trackId, times.value))
  }

  return {
    clipId,
    analysis,
    loading,
    error,
    grid,
    shift,
    offsetMs,
    showGrid,
    sourceClip,
    times,
    visibleTimes,
    beatMarkers,
    beatElements,
    detect,
    clear,
    applyMarkers,
    removeMarkers,
    templateIds,
    templateRemembered,
    placeElements,
    removeElements,
    fitClips,
    splitClips,
  }
})
