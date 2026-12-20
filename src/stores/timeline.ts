import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { neighbourMarker } from '@/timeline/markers'
import { inheritedKaraoke } from '@/timeline/karaoke'
import { applyClipDefault } from '@/timeline/clipDefault'
import { useClipDefaultStore } from './clipDefault'
import {
  addMarker as addMarkerOp,
  bindClipsToMarker as bindClipsToMarkerOp,
  markerClipIds,
  unbindClip as unbindClipOp,
  addTrack as addTrackOp,
  appendMedia as appendMediaOp,
  insertAudioAt as insertAudioAtOp,
  insertMediaAt as insertMediaAtOp,
  replaceAnchor,
  replaceWithMedia as replaceWithMediaOp,
  replaceWithOverlay as replaceWithOverlayOp,
  assetInUse,
  createDoc,
  clipEnd,
  docDuration,
  findClip,
  createId,
  cutClipRanges as cutClipRangesOp,
  repeatClip as repeatClipOp,
  insertClip as insertClipOp,
  insertOverlayClip,
  insertOverlayClips,
  isTime,
  linkClips as linkClipsOp,
  linkGroupIds,
  moveClip as moveClipOp,
  moveTrack as moveTrackOp,
  nudgeClips as nudgeClipsOp,
  nextTrackName,
  putAsset as putAssetOp,
  removeAsset as removeAssetOp,
  removeClip as removeClipOp,
  collectCopies,
  duplicateClips as duplicateClipsOp,
  pasteClips as pasteClipsOp,
  type ClipCopy,
  removeMarker as removeMarkerOp,
  removeMarkers as removeMarkersOp,
  setMarkerEffect as setMarkerEffectOp,
  setMarkerEffectsIntensity as setMarkerEffectsIntensityOp,
  removeEmptyTracks as removeEmptyTracksOp,
  removeTrack as removeTrackOp,
  setClipColor as setClipColorOp,
  setClipCrop as setClipCropOp,
  setClipEnvelope as setClipEnvelopeOp,
  setClipLayout as setClipLayoutOp,
  setClipFade as setClipFadeOp,
  setClipHold as setClipHoldOp,
  setClipTransition as setClipTransitionOp,
  setClipFadeOut as setClipFadeOutOp,
  setClipGain as setClipGainOp,
  setClipSpeed as setClipSpeedOp,
  snapPoints,
  snapTime,
  snapToFrame,
  frameIndex,
  frameTime,
  splitClip as splitClipOp,
  stretchClip as stretchClipOp,
  stretchRange,
  trimClip as trimClipOp,
  trimRange,
  unlinkClips as unlinkClipsOp,
  updateClipData as updateClipDataOp,
  updateMarker as updateMarkerOp,
  updateSettings as updateSettingsOp,
  updateTrack as updateTrackOp,
  validateDoc,
  type AssetRef,
  type Clip,
  type ClipColor,
  type ClipCrop,
  type ClipLayout,
  type ClipTransitionPreset,
  type DocIssue,
  type FadeCurve,
  type MoveTarget,
  type NudgeTarget,
  type NewTrack,
  type OpError,
  type OpResult,
  type OverlayClip,
  type SettingsPatch,
  type Marker,
  type MarkerEffect,
  type Time,
  type TimelineDoc,
  type TrackKind,
  type TrackPatch,
  type VolumePoint,
} from '@/timeline/model'

/** So viele Schritte merkt sich der Verlauf höchstens. */
export const MAX_TIMELINE_HISTORY = 200

/** Kleinster/größter Zoom in Pixel je Sekunde. */
export const MIN_ZOOM = 2
export const MAX_ZOOM = 2000
const DEFAULT_ZOOM = 100

/**
 * Zustand des Timeline-Editors: das Dokument als einzige Quelle der Wahrheit,
 * dazu Auswahl, Abspielkopf, Zoom und der Rückgängig-Verlauf.
 *
 * Das Dokument wird nur über Befehle des Modells geändert (`apply`). Da diese
 * nie in ihre Eingabe schreiben, genügt es, für Rückgängig/Wiederholen die
 * früheren Dokumente aufzuheben – unveränderte Teile werden geteilt.
 */
export const useTimelineStore = defineStore('timeline', () => {
  const doc = shallowRef<TimelineDoc>(createDoc())
  const past = shallowRef<TimelineDoc[]>([])
  const future = shallowRef<TimelineDoc[]>([])

  const playhead = ref<Time>(0)
  /** IDs der markierten Clips. */
  const selection = ref<string[]>([])
  /**
   * Zählt Klicks auf einen Clip in der Timeline, auch auf einen schon
   * markierten. Die Seitenleiste zeigt dann das passende Feld.
   */
  const selectionReveal = ref(0)
  /** Zoom in Pixel je Sekunde. */
  const zoom = ref(DEFAULT_ZOOM)
  const snapping = ref(true)
  /** Läuft die Vorschau? Der Vorschau-Player folgt diesem Wert. */
  const playing = ref(false)
  /** Clip, dessen Bildausschnitt gerade in der Vorschau gewählt wird (`null` = keiner). */
  const cropEditing = ref<string | null>(null)
  /**
   * Aktive Spur (angeklickt oder 🎯): Neue Clips passender Art kommen dorthin,
   * Texte/Formen/Bilder auf eine Ebenen-Spur, Videos auf eine Video-Spur,
   * Tondateien auf eine Ton-Spur (`null` = automatisch die oberste freie).
   * Nur Bedienzustand, wird nicht gespeichert.
   */
  const overlayTarget = ref<string | null>(null)
  /** Grund, warum der letzte Befehl abgelehnt wurde (`null` = angenommen). */
  const lastError = ref<OpError | null>(null)

  /**
   * Zusätzliche Einrastpunkte, z. B. das Takt-Raster der Musik. Nur
   * Bedienzustand, wird nicht gespeichert.
   */
  const snapGuides = shallowRef<readonly Time[]>([])

  function setSnapGuides(times: readonly Time[]): void {
    snapGuides.value = times
  }

  /** Einrastpunkte des Dokuments plus Abspielkopf und `snapGuides`. */
  function snapPointsWithGuides(opts: { exclude?: readonly string[] }): Time[] {
    const points = snapPoints(doc.value, { exclude: opts.exclude, playhead: playhead.value })
    if (snapGuides.value.length === 0) return points
    return [...new Set([...points, ...snapGuides.value])].sort((a, b) => a - b)
  }

  /** Läuft gerade eine Geste (Ziehen)? Dann zählt alles bis `endGesture` als ein Schritt. */
  let gestureStart: TimelineDoc | null = null

  const duration = computed(() => docDuration(doc.value))
  const canUndo = computed(() => past.value.length > 0)
  const canRedo = computed(() => future.value.length > 0)
  const selectedClips = computed(() =>
    selection.value.flatMap((id) => {
      const loc = findClip(doc.value, id)
      return loc ? [loc.clip] : []
    }),
  )

  // Ausschnitt-Wahl endet, sobald ihr Video-Clip nicht mehr markiert ist (oder fehlt).
  watch(selectedClips, (clips) => {
    const id = cropEditing.value
    if (id && !clips.some((c) => c.id === id && c.kind === 'video')) cropEditing.value = null
  })

  /** Auswahl auf Clips beschränken, die es (noch) gibt. */
  function pruneSelection(): void {
    const kept = selection.value.filter((id) => findClip(doc.value, id) !== null)
    if (kept.length !== selection.value.length) selection.value = kept
  }

  /**
   * Früheren Stand wiederherstellen. Angemeldete Medien gehören nicht zum
   * Verlauf: Was inzwischen hochgeladen wurde, bleibt bekannt.
   */
  function restore(target: TimelineDoc): void {
    doc.value = { ...target, assets: { ...target.assets, ...doc.value.assets } }
    pruneSelection()
  }

  function pushPast(previous: TimelineDoc): void {
    const next = [...past.value, previous]
    past.value = next.length > MAX_TIMELINE_HISTORY ? next.slice(-MAX_TIMELINE_HISTORY) : next
    future.value = []
  }

  /**
   * Befehl ausführen. Liefert `true`, wenn er angenommen wurde; sonst bleibt
   * alles unverändert und `lastError` nennt den Grund.
   */
  function apply(op: (current: TimelineDoc) => OpResult): boolean {
    const result = op(doc.value)
    if (!result.ok) {
      lastError.value = result.error
      return false
    }
    lastError.value = null
    if (result.doc === doc.value) return true
    if (gestureStart === null) pushPast(doc.value)
    doc.value = result.doc
    pruneSelection()
    return true
  }

  /** Beginn einer Geste (z. B. Zeiger gedrückt): Folgebefehle bilden einen Schritt. */
  function beginGesture(): void {
    if (gestureStart === null) gestureStart = doc.value
  }

  /** Ende der Geste: Hat sich etwas geändert, entsteht genau ein Verlaufsschritt. */
  function endGesture(): void {
    const start = gestureStart
    gestureStart = null
    if (start !== null && start !== doc.value) pushPast(start)
  }

  /** Geste abbrechen (z. B. Esc): Stand vom Beginn der Geste wiederherstellen. */
  function cancelGesture(): void {
    const start = gestureStart
    gestureStart = null
    if (start !== null && start !== doc.value) restore(start)
  }

  function undo(): boolean {
    endGesture()
    const previous = past.value[past.value.length - 1]
    if (!previous) return false
    past.value = past.value.slice(0, -1)
    future.value = [...future.value, doc.value]
    restore(previous)
    lastError.value = null
    return true
  }

  function redo(): boolean {
    endGesture()
    const next = future.value[future.value.length - 1]
    if (!next) return false
    future.value = future.value.slice(0, -1)
    past.value = [...past.value, doc.value]
    restore(next)
    lastError.value = null
    return true
  }

  /**
   * Dokument laden (z. B. Projekt öffnen). Verletzt es die Regeln des Modells,
   * wird nichts geladen und die Verstöße werden zurückgegeben. Der Verlauf
   * beginnt neu.
   */
  function load(next: TimelineDoc): DocIssue[] {
    const issues = validateDoc(next)
    if (issues.length > 0) return issues
    gestureStart = null
    doc.value = next
    past.value = []
    future.value = []
    selection.value = []
    playhead.value = 0
    lastError.value = null
    overlayTarget.value = null
    return []
  }

  /** Leeres Dokument, Verlauf und Auswahl zurückgesetzt. */
  function reset(): void {
    playing.value = false
    load(createDoc())
  }

  // --- Befehle -------------------------------------------------------------

  /** Medium anmelden/aktualisieren – bewusst kein Verlaufsschritt. */
  function putAsset(asset: AssetRef): void {
    const before = doc.value
    doc.value = putAssetOp(before, asset)
    // Eine laufende Geste soll das nicht als Änderung werten.
    if (gestureStart === before) gestureStart = doc.value
  }

  /**
   * Medium abmelden – wie das Anmelden kein Verlaufsschritt. Abgelehnt, solange
   * ein Clip es verwendet. Kommt es nur noch in früheren Ständen vor, wird der
   * Verlauf geleert: „Rückgängig“ dürfte sonst Clips ohne Medium zurückholen.
   */
  function removeAsset(assetId: string): boolean {
    endGesture()
    const result = removeAssetOp(doc.value, assetId)
    if (!result.ok) {
      lastError.value = result.error
      return false
    }
    lastError.value = null
    const strip = (d: TimelineDoc): TimelineDoc => {
      if (!d.assets[assetId]) return d
      const assets = { ...d.assets }
      delete assets[assetId]
      return { ...d, assets }
    }
    if ([...past.value, ...future.value].some((d) => assetInUse(d, assetId))) {
      past.value = []
      future.value = []
    } else {
      // Sonst käme das Medium beim Rückgängigmachen aus einem alten Stand zurück.
      past.value = past.value.map(strip)
      future.value = future.value.map(strip)
    }
    doc.value = result.doc
    return true
  }

  const addTrack = (track: NewTrack, index?: number) => apply((d) => addTrackOp(d, track, index))
  const removeTrack = (trackId: string) => apply((d) => removeTrackOp(d, trackId))
  /** Alle leeren, nicht gesperrten Spuren entfernen (ein Rückgängig-Schritt). */
  const removeEmptyTracks = () => apply(removeEmptyTracksOp)
  const updateTrack = (trackId: string, patch: TrackPatch) =>
    apply((d) => updateTrackOp(d, trackId, patch))
  const moveTrack = (trackId: string, index: number) => apply((d) => moveTrackOp(d, trackId, index))

  /**
   * Leere Spur anlegen: Bild-Spuren oben (Vordergrund), Ton-Spuren unten. Eine
   * neue Ebenen-Spur wird zugleich Ziel für neue Texte, Formen und Bilder.
   */
  function newTrack(kind: TrackKind): boolean {
    const prefix = kind === 'video' ? 'V' : kind === 'audio' ? 'A' : 'E'
    const id = createId()
    const done = apply((d) =>
      addTrackOp(
        d,
        { id, kind, name: nextTrackName(d, prefix) },
        kind === 'audio' ? d.tracks.length : 0,
      ),
    )
    // Eine neue Spur wird gleich aktiv: Das Nächste, was passt, kommt dorthin.
    if (done) overlayTarget.value = id
    return done
  }

  /** Aktive Spur setzen (`null` = automatisch), gleich welcher Art. */
  function setTarget(trackId: string | null): void {
    if (trackId === null || doc.value.tracks.some((t) => t.id === trackId))
      overlayTarget.value = trackId
  }

  /** Ziel-Ebene setzen (`null` = automatisch); andere Spurarten werden übergangen. */
  function setOverlayTarget(trackId: string | null): void {
    if (trackId === null) {
      overlayTarget.value = null
      return
    }
    const track = doc.value.tracks.find((t) => t.id === trackId)
    if (track?.kind === 'overlay') overlayTarget.value = trackId
  }

  /** Gültige aktive Spur (existiert noch) oder `null`. */
  const activeTarget = computed(() => {
    const id = overlayTarget.value
    if (id === null) return null
    return doc.value.tracks.some((t) => t.id === id) ? id : null
  })

  /** Aktive Spur, wenn sie eine Ebenen-Spur ist (Ziel für Texte, Formen, Bilder), sonst `null`. */
  const activeOverlayTarget = computed(() => {
    const id = activeTarget.value
    if (id === null) return null
    return doc.value.tracks.some((t) => t.id === id && t.kind === 'overlay') ? id : null
  })

  const insertClip = (trackId: string, clip: Clip) => apply((d) => insertClipOp(d, trackId, clip))
  const moveClip = (clipId: string, to: MoveTarget, opts?: { linked?: boolean }) =>
    apply((d) => moveClipOp(d, clipId, to, opts))
  const trimClip = (clipId: string, edge: 'start' | 'end', to: Time) =>
    apply((d) => trimClipOp(d, clipId, edge, to))
  const splitClip = (clipId: string, at: Time, opts?: { linked?: boolean }) =>
    apply((d) => splitClipOp(d, clipId, at, opts))
  /** Bereiche aus einem Clip herausschneiden und die Lücken schließen (ein Verlaufsschritt). */
  const cutClipRanges = (clipId: string, ranges: readonly { start: Time; end: Time }[]) =>
    apply((d) => cutClipRangesOp(d, clipId, ranges))
  const removeClip = (clipId: string, opts?: { ripple?: boolean; linked?: boolean }) =>
    apply((d) => removeClipOp(d, clipId, opts))

  /**
   * Text am Abspielkopf anlegen (auf einer Ebenen-Spur, bei Bedarf entsteht
   * eine) und markieren. Liefert die ID des neuen Clips oder `null`.
   */
  function addText(data: Record<string, unknown>, duration: Time): string | null {
    // Nutzen die Texte ringsum die Wort-für-Wort-Hervorhebung, gilt sie auch hier.
    const karaoke = inheritedKaraoke(doc.value, playhead.value)
    return addOverlay('text', { ...karaoke, ...data }, duration, 'T')
  }

  /** Form, Symbol oder Emoji am Abspielkopf anlegen und markieren (wie `addText`). */
  function addGraphic(data: Record<string, unknown>, duration: Time): string | null {
    return addOverlay('graphic', data, duration, 'G')
  }

  function addOverlay(
    kind: 'text' | 'graphic',
    data: Record<string, unknown>,
    duration: Time,
    prefix: string,
  ): string | null {
    const id = createId()
    const target = activeOverlayTarget.value
    const done = apply((d) => {
      const clip: OverlayClip = { id, kind, start: playhead.value, duration, data }
      // Gewählte Ziel-Ebene zuerst; ist sie gesperrt oder an der Stelle belegt,
      // gilt die bisherige Regel (oberste freie Ebene, sonst eine neue).
      if (target !== null) {
        const placed = insertClipOp(d, target, clip)
        if (placed.ok) return placed
      }
      return insertOverlayClip(d, clip, nextTrackName(d, prefix))
    })
    if (!done) return null
    select([id])
    return id
  }

  /**
   * Mehrere Clips (z. B. Untertitel) gemeinsam auf eine Ebenen-Spur legen:
   * ein Verlaufsschritt.
   */
  const addOverlayClips = (clips: readonly OverlayClip[], prefix = 'T') =>
    apply((d) => insertOverlayClips(d, clips, nextTrackName(d, prefix)))

  /**
   * Darstellungsdaten mehrerer Clips in einem Verlaufsschritt ändern (z. B.
   * übersetzte Texte). Clips, die es nicht mehr gibt, werden übergangen.
   */
  const updateClipsData = (patches: readonly { id: string; patch: Record<string, unknown> }[]) =>
    apply((d) => {
      let next = d
      for (const { id, patch } of patches) {
        const r = updateClipDataOp(next, id, patch)
        if (r.ok) next = r.doc
        else if (r.error !== 'clip-not-found') return r
      }
      return { ok: true, doc: next }
    })

  /** Darstellungsdaten eines Clips auf einer Ebenen-Spur ändern (z. B. Text). */
  const updateClipData = (clipId: string, patch: Record<string, unknown>) =>
    apply((d) => updateClipDataOp(d, clipId, patch))

  /** Tempo eines Video-/Ton-Clips (samt verknüpftem Clip); `ripple` rückt Späteres mit. */
  const setClipSpeed = (clipId: string, speed: number, opts?: { ripple?: boolean }) =>
    apply((d) => setClipSpeedOp(d, clipId, speed, opts))

  /** Zuschnitt eines Video-Clips (`null` = ganzes Bild). */
  const setClipLayout = (clipId: string, layout: ClipLayout | null) =>
    apply((d) => setClipLayoutOp(d, clipId, layout))
  const setClipColor = (clipId: string, color: ClipColor | null) =>
    apply((d) => setClipColorOp(d, clipId, color))
  const setClipCrop = (clipId: string, crop: ClipCrop | null) =>
    apply((d) => setClipCropOp(d, clipId, crop))

  /** Letztes Bild eines Video-Clips bis zum nächsten Clip der Spur halten. */
  const repeatClip = (clipId: string) => apply((d) => repeatClipOp(d, clipId))
  const setClipHold = (clipId: string, hold: boolean) =>
    apply((d) => setClipHoldOp(d, clipId, hold))

  /** Übergang am Anfang eines Video-Clips; `null` hebt ihn auf. */
  const setClipTransition = (
    clipId: string,
    transition: { preset: ClipTransitionPreset; duration?: Time } | null,
  ) => apply((d) => setClipTransitionOp(d, clipId, transition))
  const setClipFadeOut = (clipId: string, fade: { duration?: Time } | null) =>
    apply((d) => setClipFadeOutOp(d, clipId, fade))

  /** Ton eines Clips ein- (`in`) bzw. ausblenden (`out`); Dauer 0 oder `null` = aus. */
  const setClipFade = (
    clipId: string,
    side: 'in' | 'out',
    fade: { duration: Time; curve?: FadeCurve } | null,
  ) => apply((d) => setClipFadeOp(d, clipId, side, fade))

  /** Lautstärke eines Ton-Clips. */
  const setClipEnvelope = (clipId: string, points: readonly VolumePoint[] | null) =>
    apply((d) => setClipEnvelopeOp(d, clipId, points))
  const setClipGain = (clipId: string, gain: number) => apply((d) => setClipGainOp(d, clipId, gain))

  /**
   * Neu eingefügte Videos bekommen den gespeicherten Video-Standard (im selben
   * Verlaufsschritt wie das Einfügen).
   */
  function withClipDefault(before: TimelineDoc, result: OpResult): OpResult {
    const def = useClipDefaultStore().value
    if (!result.ok || !def) return result
    const old = new Set(before.tracks.flatMap((t) => t.clips.map((c) => c.id)))
    const added = new Set(
      result.doc.tracks.flatMap((t) => t.clips.map((c) => c.id)).filter((id) => !old.has(id)),
    )
    return { ok: true, doc: applyClipDefault(result.doc, def, added).doc }
  }

  /**
   * Video aus der Medienliste ans Ende der Timeline legen (ein Verlaufsschritt)
   * und die neuen Clips markieren.
   */
  function appendMedia(assetId: string): boolean {
    const before = new Set(doc.value.tracks.flatMap((t) => t.clips.map((c) => c.id)))
    if (!apply((d) => withClipDefault(d, appendMediaOp(d, assetId)))) return false
    selection.value = doc.value.tracks
      .flatMap((t) => t.clips.map((c) => c.id))
      .filter((id) => !before.has(id))
    return true
  }

  /**
   * Tondatei (Sprachaufnahme) an einer Stelle einfügen (ein Verlaufsschritt)
   * und den neuen Clip markieren.
   */
  function insertAudioAt(assetId: string, at: Time): boolean {
    const before = new Set(doc.value.tracks.flatMap((t) => t.clips.map((c) => c.id)))
    const prefer = activeTarget.value
    if (!apply((d) => insertAudioAtOp(d, assetId, at, { prefer }))) return false
    selection.value = doc.value.tracks
      .flatMap((t) => t.clips.map((c) => c.id))
      .filter((id) => !before.has(id))
    return true
  }

  /**
   * Medium aus der Medienliste genau am Abspielkopf einfügen, jede Art in ihre
   * Spur (ein Verlaufsschritt); belegte Spuren weichen auf freie bzw. neue aus.
   * Die neuen Clips werden markiert, und der Abspielkopf rückt an ihr Ende –
   * so liegen mehrere nacheinander eingefügte Videos lückenlos hintereinander.
   */
  function insertMediaAtPlayhead(assetId: string): boolean {
    const at = playhead.value
    const before = new Set(doc.value.tracks.flatMap((t) => t.clips.map((c) => c.id)))
    const prefer = activeTarget.value
    if (!apply((d) => withClipDefault(d, insertMediaAtOp(d, assetId, at, { prefer })))) return false
    const added = doc.value.tracks.flatMap((t): Clip[] => t.clips).filter((c) => !before.has(c.id))
    selection.value = added.map((c) => c.id)
    // Auf das erste Bild ab dem Ende (nicht davor), sonst überlappte das
    // nächste eingefügte Medium den Clip um Bruchteile eines Bildes.
    const end = Math.max(at, ...added.map(clipEnd))
    const fps = doc.value.settings.fps
    const framed = snapToFrame(end, fps)
    seek(framed < end ? frameTime(frameIndex(end, fps) + 1, fps) : framed)
    return true
  }

  /**
   * Bild der Medienliste als Bild-Clip am Abspielkopf einfügen (Ebene wie bei
   * „+ Bild“). Wie bei Videos springt der Abspielkopf danach ans Ende des Clips.
   */
  function insertImageAtPlayhead(data: Record<string, unknown>, duration: Time): boolean {
    const at = playhead.value
    if (addGraphic(data, duration) === null) return false
    const end = at + duration
    const fps = doc.value.settings.fps
    const framed = snapToFrame(end, fps)
    seek(framed < end ? frameTime(frameIndex(end, fps) + 1, fps) : framed)
    return true
  }

  // --- Ersetzen -------------------------------------------------------------

  /**
   * Clip, den „Ersetzen“ gerade tauschen würde: genau ein markierter Clip bzw.
   * Bild und Ton eines Videos (dann das Bild). Sonst `null`.
   */
  const replaceCandidate = computed((): string | null => {
    const ids = selection.value
    if (ids.length === 0) return null
    const group = linkGroupIds(doc.value, ids[0])
    if (ids.some((id) => !group.includes(id))) return null
    // Mehrere verknüpfte Clips: nur Bild + eigener Ton eines Videos zählen als eins.
    const anchor = replaceAnchor(
      doc.value,
      ids.find((id) => findClip(doc.value, id)?.clip.kind === 'video') ?? ids[0],
    )
    if (!anchor) return null
    if (ids.length > 1 && anchor.clip.kind !== 'video') return null
    return anchor.clip.id
  })

  /**
   * Clip, der im Ersetzen-Modus auf sein neues Element wartet. Solange er
   * gesetzt ist, ersetzt „+ Timeline“, „+ Text“, „+ Form / Emoji“ und „+ Bild“
   * ihn, statt etwas einzufügen.
   */
  const replaceTarget = ref<string | null>(null)
  /** Warum das letzte Ersetzen abgelehnt wurde (Hinweis im Ersetzen-Banner). */
  const replaceError = ref<OpError | null>(null)

  function startReplace(): boolean {
    const id = replaceCandidate.value
    if (id === null) return false
    replaceTarget.value = id
    replaceError.value = null
    return true
  }

  function cancelReplace(): void {
    replaceTarget.value = null
    replaceError.value = null
  }

  /** Art des wartenden Clips: `video`, `audio` oder `overlay` (Spur-Art). */
  const replaceTargetKind = computed((): TrackKind | null => {
    const id = replaceTarget.value
    return id === null ? null : (findClip(doc.value, id)?.track.kind ?? null)
  })

  function finishReplace(op: (d: TimelineDoc, target: string) => OpResult): boolean {
    const target = replaceTarget.value
    if (target === null) return false
    const before = new Set(doc.value.tracks.flatMap((t) => t.clips.map((c) => c.id)))
    if (!apply((d) => op(d, target))) {
      replaceError.value = lastError.value
      return false
    }
    selection.value = doc.value.tracks
      .flatMap((t) => t.clips.map((c) => c.id))
      .filter((id) => !before.has(id))
    cancelReplace()
    return true
  }

  /** Wartenden Clip durch ein Medium der Medienliste ersetzen (ein Verlaufsschritt). */
  const replaceWithMedia = (assetId: string) =>
    finishReplace((d, target) => replaceWithMediaOp(d, target, assetId))

  /** Wartendes Ebenen-Element durch ein neues (Text, Form/Emoji, Bild) ersetzen. */
  const replaceWithOverlay = (kind: OverlayClip['kind'], data: Record<string, unknown>) =>
    finishReplace((d, target) => replaceWithOverlayOp(d, target, { kind, data }))

  // Verschwindet der wartende Clip (Rückgängig, Löschen), endet der Modus.
  watch(doc, (d) => {
    if (replaceTarget.value !== null && !findClip(d, replaceTarget.value)) cancelReplace()
  })

  // --- Ziehen mit der Maus ---------------------------------------------------

  /** Einrast-Toleranz in Zeit (aus Pixeln über den Zoom). */
  function snapTolerance(tolerancePx = 8): Time {
    return Math.round((tolerancePx / zoom.value) * 1_000_000)
  }

  /**
   * Clip beim Ziehen auf `start` legen (optional auf eine andere Spur).
   * Anfang oder Ende rasten an Clip-Rändern, Markern und dem Abspielkopf ein,
   * sonst gilt das Bildraster. Verknüpfte Clips wandern mit. Ist die Stelle
   * belegt, bleibt der Clip, wo er zuletzt lag (`false`).
   */
  function dragClipTo(clipId: string, start: Time, trackId?: string): boolean {
    const loc = findClip(doc.value, clipId)
    if (!loc || !Number.isFinite(start)) return false
    const members = linkGroupIds(doc.value, clipId)
    // Kein Mitglied der Gruppe darf vor 0 rutschen.
    let earliest = loc.clip.start
    for (const id of members) earliest = Math.min(earliest, findClip(doc.value, id)!.clip.start)
    const floor = loc.clip.start - earliest
    let target = Math.max(floor, Math.round(start))
    let snapped = false
    if (snapping.value) {
      const points = snapPointsWithGuides({ exclude: members })
      const tolerance = snapTolerance()
      const head = snapTime(target, points, tolerance)
      const tail = snapTime(target + loc.clip.duration, points, tolerance)
      const tailStart = tail.time - loc.clip.duration
      const useTail =
        tail.snapped &&
        tailStart >= floor &&
        (!head.snapped || Math.abs(tailStart - target) < Math.abs(head.time - target))
      if (useTail) {
        target = tailStart
        snapped = true
      } else if (head.snapped && head.time >= floor) {
        target = head.time
        snapped = true
      }
    }
    if (!snapped) target = Math.max(floor, snapToFrame(target, doc.value.settings.fps))
    if (trackId !== undefined && trackId !== loc.track.id) {
      const moved = moveClipOp(doc.value, clipId, { start: target, trackId })
      if (moved.ok) return apply(() => moved)
    }
    return apply((d) => moveClipOp(d, clipId, { start: target }))
  }

  /**
   * Rand eines Clips beim Ziehen auf `time` legen: eingerastet wie beim
   * Verschieben und auf das Mögliche begrenzt (Nachbarn, Quelle, Mindestlänge).
   */
  function dragTrimTo(clipId: string, edge: 'start' | 'end', time: Time): boolean {
    const range = trimRange(doc.value, clipId, edge)
    if (!range || !Number.isFinite(time)) return false
    let target = Math.round(time)
    let snapped = false
    if (snapping.value) {
      const points = snapPointsWithGuides({ exclude: [clipId] })
      const hit = snapTime(target, points, snapTolerance())
      if (hit.snapped && hit.time >= range.min && hit.time <= range.max) {
        target = hit.time
        snapped = true
      }
    }
    if (!snapped) target = snapToFrame(Math.max(0, target), doc.value.settings.fps)
    target = Math.min(range.max, Math.max(range.min, target))
    return apply((d) => trimClipOp(d, clipId, edge, target))
  }

  /** Clips, die „Teilen“ am Abspielkopf trifft (siehe `splitAtPlayhead`). */
  const splitTargets = computed(() => {
    const at = playhead.value
    const under = doc.value.tracks.flatMap((t) =>
      t.clips
        .filter((c) => c.start < at && at < c.start + c.duration)
        .map((c) => ({ id: c.id, locked: t.locked })),
    )
    const chosen = under.filter((c) => selection.value.includes(c.id))
    return (chosen.length > 0 ? chosen : under.filter((c) => !c.locked)).map((c) => c.id)
  })

  /**
   * Rand eines Video-/Ton-Clips ziehen und dabei das Tempo anpassen (Dehnen):
   * der andere Rand und alle übrigen Clips bleiben stehen. Rastet wie das
   * Trimmen an Clip-Rändern ein (z. B. am Anfang des nächsten Videos).
   */
  function dragStretchTo(clipId: string, edge: 'start' | 'end', time: Time): boolean {
    const range = stretchRange(doc.value, clipId, edge)
    if (!range || !Number.isFinite(time)) {
      if (!range) lastError.value = 'invalid-time'
      return false
    }
    const ids = linkGroupIds(doc.value, clipId)
    let target = Math.round(time)
    let snapped = false
    if (snapping.value) {
      const points = snapPointsWithGuides({ exclude: ids })
      const hit = snapTime(target, points, snapTolerance())
      if (hit.snapped && hit.time >= range.min && hit.time <= range.max) {
        target = hit.time
        snapped = true
      }
    }
    if (!snapped) target = snapToFrame(Math.max(0, target), doc.value.settings.fps)
    target = Math.min(range.max, Math.max(range.min, target))
    return apply((d) => stretchClipOp(d, clipId, edge, target))
  }

  /**
   * Am Abspielkopf teilen (ein Verlaufsschritt): die markierten Clips unter dem
   * Abspielkopf; liegt keiner davon dort, alle Clips unter dem Abspielkopf auf
   * nicht gesperrten Spuren.
   */
  function splitAtPlayhead(): boolean {
    const at = playhead.value
    const targets = splitTargets.value
    return apply((current) => {
      let next = current
      let split = false
      for (const id of targets) {
        const loc = findClip(next, id)
        // Verknüpfte Clips wurden evtl. schon mitgeteilt und enden jetzt am Abspielkopf.
        if (!loc || !(loc.clip.start < at && at < loc.clip.start + loc.clip.duration)) continue
        const result = splitClipOp(next, id, at)
        if (!result.ok) return result
        next = result.doc
        split = true
      }
      return split ? { ok: true, doc: next } : { ok: false, error: 'invalid-time' }
    })
  }

  /** Alle markierten Clips löschen (ein Verlaufsschritt). */
  // --- Kopieren, Einfügen, Duplizieren ---------------------------------------

  /** Kopierte Clips (samt verknüpftem Ton) für „Einfügen“; nur im Speicher, nicht im Projekt. */
  const clipboard = ref<ClipCopy[]>([])
  const canPaste = computed(() => clipboard.value.length > 0)

  /** Markierte Clips kopieren (samt verknüpften). Ändert das Dokument nicht. */
  function copySelection(): boolean {
    lastError.value = null
    if (selection.value.length === 0) return false
    const copies = collectCopies(doc.value, selection.value)
    if (typeof copies === 'string') {
      lastError.value = copies
      return false
    }
    // Eine eigene Momentaufnahme: Spätere Änderungen am Original wirken nicht nach.
    clipboard.value = structuredClone(copies)
    return copies.length > 0
  }

  /** Die neuen Clips markieren, die `run` angelegt hat (ein Verlaufsschritt). */
  function placeAndSelect(
    run: (d: TimelineDoc, copied: (from: string, to: string) => void) => OpResult,
  ): boolean {
    let created: string[] = []
    const done = apply((d) => {
      created = []
      return run(d, (_from, to) => created.push(to))
    })
    if (done) select(created)
    return done
  }

  /**
   * Markierte Clips duplizieren: Die Kopien folgen direkt dahinter (alle
   * Einstellungen übernommen) und sind danach markiert.
   */
  function duplicateSelection(): boolean {
    if (selection.value.length === 0) return false
    const ids = selection.value.slice()
    return placeAndSelect((d, copied) => duplicateClipsOp(d, ids, { copied }))
  }

  /** Kopierte Clips am Abspielkopf einfügen; die neuen sind danach markiert. */
  function pasteAtPlayhead(): boolean {
    if (clipboard.value.length === 0) return false
    const copies = clipboard.value
    const at = playhead.value
    const prefer = activeTarget.value
    return placeAndSelect((d, copied) => pasteClipsOp(d, copies, at, { copied, prefer }))
  }

  function removeSelection(opts: { ripple?: boolean } = {}): boolean {
    if (selection.value.length === 0) return false
    return apply((current) => {
      let next = current
      for (const id of selection.value) {
        // Verknüpfte Clips sind evtl. schon mitgelöscht.
        if (!findClip(next, id)) continue
        const result = removeClipOp(next, id, opts)
        if (!result.ok) return result
        next = result.doc
      }
      return { ok: true, doc: next }
    })
  }

  /**
   * Markierte Clips (samt verknüpften, mit `wholeTracks` samt allen Clips ihrer
   * Spuren) zeitlich verschieben: um einen Betrag oder mit Anfang/Ende an eine
   * Zeit. Ein Verlaufsschritt; ohne Wirkung (z. B. schon bei 0) keiner.
   */
  function nudgeSelection(
    target: NudgeTarget,
    opts: { wholeTracks?: boolean; trimNeighbours?: boolean } = {},
  ): boolean {
    if (selection.value.length === 0) return false
    return apply((d) => nudgeClipsOp(d, selection.value, target, opts))
  }

  // --- Ansicht -------------------------------------------------------------

  function select(ids: readonly string[]): void {
    selection.value = [...new Set(ids)].filter((id) => findClip(doc.value, id) !== null)
  }

  /** Clip zur Auswahl hinzufügen bzw. daraus entfernen (Strg/Shift-Klick). */
  function toggleSelected(id: string): void {
    select(
      selection.value.includes(id)
        ? selection.value.filter((s) => s !== id)
        : [...selection.value, id],
    )
  }

  /**
   * Clip samt verknüpften Clips markieren (Bild und Ton eines Videos gehören
   * zusammen). `toggle`: zur Auswahl hinzufügen bzw. daraus entfernen.
   */
  function selectClip(id: string, toggle = false): void {
    const group = linkGroupIds(doc.value, id)
    if (!toggle) return select(group)
    const drop = new Set(group)
    select(
      selection.value.includes(id)
        ? selection.value.filter((s) => !drop.has(s))
        : [...selection.value, ...group],
    )
  }

  /** Ist in der Auswahl etwas verknüpft (z. B. Bild und Ton eines Videos)? */
  const canUnlink = computed(() => selectedClips.value.some((c) => !!c.linkGroup))
  /** Mindestens zwei markierte Clips, die noch nicht alle zusammengehören. */
  const canLink = computed(() => {
    const clips = selectedClips.value
    if (clips.length < 2) return false
    const group = clips[0].linkGroup
    return !group || clips.some((c) => c.linkGroup !== group)
  })

  /**
   * Verknüpfung der markierten Clips lösen: Bild und Ton lassen sich danach
   * einzeln markieren, verschieben, kürzen und löschen. Die Auswahl wird
   * aufgehoben.
   */
  function unlinkSelection(): boolean {
    if (!apply((d) => unlinkClipsOp(d, selection.value))) return false
    // Auswahl aufheben: Sonst träfe „Löschen“ weiter Bild und Ton zusammen.
    select([])
    return true
  }
  /** Markierte Clips (wieder) verknüpfen: Sie wandern künftig gemeinsam. */
  const linkSelection = () => apply((d) => linkClipsOp(d, selection.value))

  /** Ein Clip wurde in der Timeline angeklickt (siehe `selectionReveal`). */
  function revealSelection(): void {
    selectionReveal.value++
  }

  function selectAll(): void {
    select(doc.value.tracks.flatMap((t) => t.clips.map((c) => c.id)))
  }

  /** Abspielkopf setzen: nie negativ, auf das Bildraster des Projekts gelegt. */
  function seek(time: Time): void {
    const t = Number.isFinite(time) ? Math.max(0, Math.round(time)) : 0
    playhead.value = snapToFrame(t, doc.value.settings.fps)
  }

  // --- Marker ---------------------------------------------------------------

  /** Marker am Abspielkopf setzen; gibt den Marker an dieser Stelle zurück. */
  function addMarkerAtPlayhead(label = ''): string | null {
    const at = playhead.value
    if (!apply((d) => addMarkerOp(d, { at, label }))) return null
    return doc.value.markers.find((m) => m.at === at)?.id ?? null
  }
  const updateMarker = (markerId: string, patch: { at?: Time; label?: string }) =>
    apply((d) => updateMarkerOp(d, markerId, patch))
  const removeMarker = (markerId: string) => apply((d) => removeMarkerOp(d, markerId))
  /** Alle (bzw. die von `pick` gewählten) Marker löschen – ein Verlaufsschritt. */
  const removeMarkers = (pick?: (m: Marker) => boolean) => apply((d) => removeMarkersOp(d, pick))

  /** Marker beim Ziehen versetzen: aufs Bildraster, dann einrasten (wenn an). */
  function dragMarkerTo(markerId: string, time: Time): boolean {
    if (!Number.isFinite(time)) return false
    const framed = snapToFrame(Math.max(0, Math.round(time)), doc.value.settings.fps)
    // Gebundene Clips wandern mit: an ihren Rändern einzurasten ergäbe keinen Halt.
    const exclude = [
      markerId,
      ...markerClipIds(doc.value, markerId).flatMap((id) => linkGroupIds(doc.value, id)),
    ]
    return updateMarker(markerId, { at: snap(framed, { exclude }) })
  }

  /** Markierte Clips an den Marker binden (sie rücken an den Marker). */
  const bindSelectionToMarker = (markerId: string) =>
    apply((d) => bindClipsToMarkerOp(d, markerId, selection.value))
  const unbindClip = (clipId: string) => apply((d) => unbindClipOp(d, clipId))
  const setMarkerEffect = (markerId: string, patch: Partial<MarkerEffect> | null) =>
    apply((d) => setMarkerEffectOp(d, markerId, patch))
  /** Stärke der Effekte aller (bzw. der von `pick` gewählten) Marker. */
  const setMarkerEffectsIntensity = (intensity: number, pick?: (m: Marker) => boolean) =>
    apply((d) => setMarkerEffectsIntensityOp(d, intensity, pick))

  /**
   * Element am Marker anlegen: Abspielkopf auf den Marker, `add` legt den Clip
   * dort an und markiert ihn, danach wird er gebunden – ein Verlaufsschritt.
   */
  function addAtMarker(markerId: string, add: () => boolean): boolean {
    const marker = doc.value.markers.find((m) => m.id === markerId)
    if (!marker) {
      lastError.value = 'marker-not-found'
      return false
    }
    seek(marker.at)
    beginGesture()
    if (!add() || !bindSelectionToMarker(markerId)) {
      const error = lastError.value
      cancelGesture()
      lastError.value = error
      return false
    }
    endGesture()
    return true
  }

  /** Zum nächsten (`dir` 1) oder vorherigen (`dir` −1) Marker springen. */
  function jumpToMarker(dir: -1 | 1): string | null {
    const marker = neighbourMarker(doc.value.markers, playhead.value, dir)
    if (!marker) return null
    seek(marker.at)
    return marker.id
  }

  /** Projektformat ändern (rückgängig machbar); der Abspielkopf bleibt auf dem Bildraster. */
  function updateSettings(patch: SettingsPatch): boolean {
    const done = apply((d) => updateSettingsOp(d, patch))
    if (done) seek(playhead.value)
    return done
  }

  /** Vorschau starten bzw. anhalten (ohne Clips gibt es nichts abzuspielen). */
  function togglePlay(): void {
    playing.value = !playing.value && duration.value > 0
  }

  function setZoom(pxPerSecond: number): void {
    if (!Number.isFinite(pxPerSecond)) return
    zoom.value = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pxPerSecond))
  }

  /**
   * Zeit einrasten lassen (Clip-Ränder, Marker, Abspielkopf), wenn das
   * Einrasten an ist. `tolerancePx` wird über den Zoom in Zeit umgerechnet.
   */
  function snap(
    time: Time,
    opts: { exclude?: readonly string[]; tolerancePx?: number } = {},
  ): Time {
    if (!snapping.value || !isTime(time)) return time
    const tolerance = Math.round(((opts.tolerancePx ?? 8) / zoom.value) * 1_000_000)
    const points = snapPointsWithGuides({ exclude: opts.exclude })
    return snapTime(time, points, tolerance).time
  }

  return {
    doc,
    playhead,
    selection,
    selectionReveal,
    zoom,
    snapping,
    playing,
    cropEditing,
    lastError,
    duration,
    canUndo,
    canRedo,
    selectedClips,
    apply,
    beginGesture,
    endGesture,
    cancelGesture,
    undo,
    redo,
    load,
    reset,
    putAsset,
    removeAsset,
    addTrack,
    removeTrack,
    removeEmptyTracks,
    updateTrack,
    moveTrack,
    newTrack,
    overlayTarget,
    activeOverlayTarget,
    setOverlayTarget,
    activeTarget,
    setTarget,
    insertClip,
    moveClip,
    trimClip,
    splitClip,
    removeClip,
    appendMedia,
    insertAudioAt,
    insertMediaAtPlayhead,
    insertImageAtPlayhead,
    replaceCandidate,
    replaceTarget,
    replaceTargetKind,
    replaceError,
    startReplace,
    cancelReplace,
    replaceWithMedia,
    replaceWithOverlay,
    splitTargets,
    splitAtPlayhead,
    dragClipTo,
    dragTrimTo,
    dragStretchTo,
    removeSelection,
    canPaste,
    copySelection,
    duplicateSelection,
    pasteAtPlayhead,
    nudgeSelection,
    select,
    toggleSelected,
    selectClip,
    selectAll,
    revealSelection,
    seek,
    togglePlay,
    addText,
    addGraphic,
    canUnlink,
    canLink,
    unlinkSelection,
    linkSelection,
    updateClipData,
    updateClipsData,
    addOverlayClips,
    setClipSpeed,
    setClipGain,
    setClipEnvelope,
    setClipFade,
    setClipColor,
    setClipCrop,
    setClipLayout,
    setClipTransition,
    setClipFadeOut,
    cutClipRanges,
    repeatClip,
    setClipHold,
    updateSettings,
    setZoom,
    snap,
    addMarkerAtPlayhead,
    updateMarker,
    removeMarker,
    removeMarkers,
    dragMarkerTo,
    bindSelectionToMarker,
    unbindClip,
    setMarkerEffect,
    setMarkerEffectsIntensity,
    addAtMarker,
    jumpToMarker,
    snapGuides,
    setSnapGuides,
  }
})
