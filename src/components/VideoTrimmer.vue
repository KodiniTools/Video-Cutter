<script setup lang="ts">
import { ref, shallowRef, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from './timeline/RangeSpinner.vue'
import { storeToRefs } from 'pinia'
import { DEFAULT_MUSIC_VOLUME, useVideoEditorStore } from '@/stores/videoEditor'
import {
  useLibraryStore,
  itemLength,
  itemSpan,
  isItemTrimmed,
  MAX_MERGE_ITEMS,
} from '@/stores/library'
import { formatSpeedFactor, speedFactor } from '@/lib/clipSpeed'
import { useHistoryStore } from '@/stores/history'
import {
  useServerCut,
  CUT_CANCELLED,
  CROP_UNSUPPORTED,
  APPEND_UNSUPPORTED,
  FORMAT_UNSUPPORTED,
  MUSIC_UNSUPPORTED,
  AUDIO_FADE_UNSUPPORTED,
  MEDIA_UNSUPPORTED,
  TEXT_UNSUPPORTED,
  GRAPHICS_UNSUPPORTED,
  GRAPHIC_MOTION_UNSUPPORTED,
  ANIM_SPEED_UNSUPPORTED,
  ANIMATIONS_UNSUPPORTED,
  PREVIEW_UNSUPPORTED,
  SPEED_UNSUPPORTED,
  MUTE_UNSUPPORTED,
  type MediaCutRequest,
} from '@/composables/useServerCut'
import { useTextOverlayStore } from '@/stores/textOverlays'
import { useGraphicOverlayStore } from '@/stores/graphicOverlays'
import { isValidOverlay, toServerOverlay } from '@/lib/textOverlay'
import {
  isValidGraphic,
  stackOrder,
  toServerGraphic,
  MAX_SERVER_GRAPHIC_BYTES,
  serverGraphicBytes,
  type GraphicAddExtra,
  type GraphicKind,
} from '@/lib/graphicOverlay'
import {
  useAnimationPref,
  DEFAULT_DURATION as DEFAULT_ANIM_DURATION,
  MIN_DURATION,
  MAX_DURATION,
} from '@/composables/useAnimationPref'
import {
  formatClockDuration,
  formatTimeMs,
  formatNudge,
  parseTimeInput,
  toMs,
} from '@/lib/timeFormat'
import { saveFile, isAppleMobile, hasSavePicker } from '@/lib/download'
import { readVideoDuration } from '@/lib/videoMeta'
import { frameIndex, frameSeekTime, snapToFrame, stepFrames } from '@/lib/frameTime'
import FrameSpinner from './FrameSpinner.vue'
import Timeline from './Timeline.vue'
import DropdownMenu from './DropdownMenu.vue'
import CropOverlay from './CropOverlay.vue'
import { CROP_ASPECT_PRESETS, type CropAspectId } from '@/lib/cropAspect'
import LibraryList from './LibraryList.vue'
import StillClipPanel from './StillClipPanel.vue'
import TextOverlayLayer from './TextOverlayLayer.vue'
import TextPanel from './TextPanel.vue'
import GraphicOverlayLayer from './GraphicOverlayLayer.vue'
import GraphicPanel from './GraphicPanel.vue'
import AiPanel from './AiPanel.vue'
import AudioFadePanel from './AudioFadePanel.vue'
import SpeedPanel from './SpeedPanel.vue'
import ProjectPanel from './ProjectPanel.vue'
import MergePreviewDialog, { type MergePreviewClip } from './MergePreviewDialog.vue'
import SendToEditorDialog from '@/components/SendToEditorDialog.vue'
import { useAudioFadeStore } from '@/stores/audioFade'
import { useAiStore } from '@/stores/ai'
import { useSiteNavOffset } from '@/composables/useSiteNavOffset'
import { useSelectionPreview } from '@/composables/useSelectionPreview'
import { useListRangePlayback, type ListRange } from '@/composables/useListRangePlayback'

const emit = defineEmits<{
  /** Ein Video wurde an den neuen Editor gesendet: dorthin wechseln. */
  openTimeline: []
}>()

const { t, locale } = useI18n()
const store = useVideoEditorStore()
const {
  objectUrl,
  fileName,
  duration,
  startTime,
  endTime,
  currentTime,
  mode,
  operation,
  segments,
  crop,
  hasCrop,
  cropAspect,
  cropAspectRatio,
  cropPixelSize,
  outputAspect,
  outputFill,
  music,
  hasMusic,
  hasVideo,
  canExport,
  canAddSegment,
  effectiveSegments,
  selectionDuration,
  error,
} = storeToRefs(store)

// Video-Bibliothek: markiertes Video = Arbeitsvideo im Editor.
const library = useLibraryStore()
const { items, selected, mergeItems, canMerge, normalizeAudio } = storeToRefs(library)

// Rückgängig/Wiederholen für alle Bearbeitungen (je Video ein Verlauf).
const history = useHistoryStore()
const { canUndo, canRedo } = storeToRefs(history)

// Ton ein-/ausblenden: wirkt nur bei Videos mit Ton.
const audioFade = useAudioFadeStore()
/** Blende für „Schneiden" (nur wenn das markierte Video Ton hat). */
const fadeForCut = computed(() =>
  selected.value?.hasAudio && !selected.value.muted ? audioFade.input : undefined,
)

const {
  isProcessing,
  progress,
  phase,
  uploadedBytes,
  totalBytes,
  bytesPerSec,
  cutMedia,
  previewMerge,
  mutedCopy,
  burnText,
  cancel: serverCancel,
} = useServerCut()

// Text-Einblendungen des markierten Videos.
const texts = useTextOverlayStore()
// Formen, Linien, Symbole, Emojis des markierten Videos.
const graphics = useGraphicOverlayStore()
// KI-Assistent (Transkript, Schnittvorschläge je Video).
const ai = useAiStore()
watch(
  () => selected.value?.id ?? null,
  (id) => {
    texts.setItem(id)
    graphics.setItem(id)
  },
  { immediate: true },
)

const textsValid = computed(() => texts.overlays.every((o) => isValidOverlay(o, duration.value)))
const graphicsValid = computed(() =>
  graphics.overlays.every((g) => isValidGraphic(g, duration.value)),
)

const { animation, duration: animDuration, transitionName, animations } = useAnimationPref()

const busy = computed(() => isProcessing.value)
const statusLabel = computed(() =>
  phase.value === 'upload' ? t('status.uploading') : t('status.processing'),
)

// Beschriftungen für die Menü-Buttons oben am Canvas.
const operationLabel = computed(() =>
  operation.value === 'keep' ? t('operation.keep') : t('operation.remove'),
)

// Auswahl im Menü treffen und das Menü schließen.
function pickOperation(op: 'keep' | 'remove', close: () => void): void {
  store.setOperation(op)
  close()
}
function pickMode(m: 'copy' | 'reencode', close: () => void): void {
  store.setMode(m)
  close()
}

// --- Ausgabeformat ------------------------------------------------------------
const ASPECT_OPTIONS = [
  { value: 'auto', label: 'format.auto', hint: 'format.autoHint' },
  { value: '16:9', label: 'format.landscape', hint: 'format.landscapeHint' },
  { value: '9:16', label: 'format.portrait', hint: 'format.portraitHint' },
  { value: '1:1', label: 'format.square', hint: 'format.squareHint' },
] as const
const FILL_OPTIONS = [
  { value: 'pad', label: 'format.pad', hint: 'format.padHint' },
  { value: 'blur', label: 'format.blur', hint: 'format.blurHint' },
  { value: 'crop', label: 'format.crop', hint: 'format.cropHint' },
] as const
/** Anderes Seitenverhältnis gewählt? (erzwingt Re-Encode.) */
const hasOutputFormat = computed(() => outputAspect.value !== 'auto')
const formatLabel = computed(() => (hasOutputFormat.value ? outputAspect.value : t('format.auto')))
function pickAspect(a: (typeof ASPECT_OPTIONS)[number]['value'], close: () => void): void {
  store.setOutputAspect(a)
  // Bei „Original" gibt es keine Füllung zu wählen -> Menü schließen.
  if (a === 'auto') close()
}
function pickFill(f: (typeof FILL_OPTIONS)[number]['value'], close: () => void): void {
  store.setOutputFill(f)
  close()
}
// Beim Entfernen, bei aktivem Zuschnitt ODER angehängten Videos wird immer neu
// kodiert -> Modus ist dann fest & deaktiviert (Decode+Encode nötig).
const modeDisabled = computed(
  () =>
    operation.value === 'remove' ||
    hasCrop.value ||
    hasOutputFormat.value ||
    hasMusic.value ||
    fadeForCut.value !== undefined,
)
const modeLabel = computed(() =>
  modeDisabled.value
    ? t('mode.accurate')
    : mode.value === 'copy'
      ? t('mode.fast')
      : t('mode.accurate'),
)

// --- Bildausschnitt (Crop) ------------------------------------------------
function onCropUpdate(rect: { x: number; y: number; width: number; height: number }): void {
  store.setCrop(rect)
}
function onToggleCrop(): void {
  store.toggleCrop()
}
/** Seitenverhältnis-Vorgaben brauchen die Videoauflösung (Pixel → Anteile). */
const cropAspectReady = computed(() => cropPixelSize.value !== null)
function aspectLabel(id: CropAspectId): string {
  return id === 'free' ? t('crop.aspects.free') : id
}
function aspectTitle(id: CropAspectId): string {
  if (id === 'free') return t('crop.aspects.free_hint')
  return t(`crop.aspects.r${id.replace(':', 'x')}`)
}
const cropSizeLabel = computed(() => {
  if (!crop.value) return ''
  const pct = `${Math.round(crop.value.width * 100)}% × ${Math.round(crop.value.height * 100)}%`
  return cropPixelSize.value
    ? `${cropPixelSize.value.width}×${cropPixelSize.value.height}px (${pct})`
    : pct
})

function formatMB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)
}
/** Menschlich lesbare Dateigröße (KB / MB / GB). */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(0)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}
const fileSizeLabel = computed(() => (store.file ? formatBytes(store.file.size) : ''))
function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '–'
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return m > 0 ? `${m}:${String(s).padStart(2, '0')} min` : `${s} s`
}

// Detailzeile beim Upload: "45 / 380 MB · 1,8 MB/s · noch ~3:12 min".
const uploadDetail = computed(() => {
  if (phase.value !== 'upload' || totalBytes.value <= 0) return ''
  const parts = [`${formatMB(uploadedBytes.value)} / ${formatMB(totalBytes.value)} MB`]
  if (bytesPerSec.value > 0) {
    parts.push(`${(bytesPerSec.value / (1024 * 1024)).toFixed(1)} MB/s`)
    const remainingBytes = Math.max(0, totalBytes.value - uploadedBytes.value)
    parts.push(`${t('status.remaining')} ~${formatEta(remainingBytes / bytesPerSec.value)}`)
  }
  return parts.join(' · ')
})

/**
 * Dauer der gewählten Musikdatei (nur Anzeige, aus den Metadaten im Browser).
 * 0 = unbekannt/noch nicht gelesen. Reagiert auf jede neue Datei (Wählen,
 * Projekt öffnen, Rückgängig); veraltete Antworten werden verworfen.
 */
const musicDuration = ref(0)
watch(
  () => music.value?.file ?? null,
  async (file) => {
    musicDuration.value = 0
    if (!file) return
    const d = await readVideoDuration(file)
    if (music.value?.file === file) musicDuration.value = d
  },
  { immediate: true },
)

// --- Videos anhängen (Zusammenfügen) -----------------------------------------
/** Musikdatei wählen (Audio oder Video mit Tonspur). */
function onMusicInput(e: Event): void {
  const target = e.target as HTMLInputElement
  const f = target.files?.[0]
  target.value = '' // erneutes Auswählen derselben Datei erlauben
  if (!f) return
  if (!f.type.startsWith('audio/') && !f.type.startsWith('video/')) {
    store.setError(t('music.notAudio'))
    return
  }
  store.setMusicFile(f)
}

/**
 * Nimmt Videos in die Bibliothek auf (Upload auf den Server läuft im
 * Hintergrund). Ist noch nichts markiert, öffnet sich das erste im Editor.
 */
function addVideos(files: File[]): void {
  if (!files.length) return
  const videos = files.filter((f) => f.type.startsWith('video/'))
  if (videos.length < files.length) store.setError(t('errors.notVideo'))
  const added = library.addFiles(videos)
  // Dauer lokal vorab lesen (Anzeige), der Server liefert sie nach dem Upload.
  for (const it of added) {
    void readVideoDuration(it.file).then((d) => library.setDuration(it.id, d))
  }
}

const videoEl = ref<HTMLVideoElement | null>(null)
const isDragOver = ref(false)

function onInputChange(e: Event): void {
  const target = e.target as HTMLInputElement
  addVideos(Array.from(target.files ?? []))
  target.value = '' // erneutes Auswählen derselben Datei erlauben
}

function onDrop(e: DragEvent): void {
  isDragOver.value = false
  addVideos(Array.from(e.dataTransfer?.files ?? []))
}

// Markiertes Video in den Editor laden (neue Auswahl oder ersetzt durch ein
// Schnitt-Ergebnis). Keins mehr übrig -> zurück zur Upload-Ansicht.
watch(
  () => selected.value?.file ?? null,
  (f) => {
    if (!f) {
      if (store.file) store.reset()
      return
    }
    if (f !== store.file) store.setFile(f)
  },
  { immediate: true },
)

// Beim In-place-Wechsel (Ergebnis wird zum neuen Arbeitsvideo) muss die Dauer
// neu gelesen werden. Ein fragmentiertes MP4 (client-seitiger Remux) meldet
// anfangs `Infinity` – dann bis ans Ende springen, damit der Browser die echte
// Dauer ermittelt (kommt danach per `durationchange`).
let seekingForDuration = false

function readDuration(): void {
  const el = videoEl.value
  if (!el) return
  const d = el.duration
  if (Number.isFinite(d) && d > 0) {
    if (seekingForDuration) {
      seekingForDuration = false
      el.currentTime = 0
    }
    store.setDuration(d)
  } else if (d === Infinity && !seekingForDuration) {
    seekingForDuration = true
    try {
      el.currentTime = 1e101
    } catch {
      seekingForDuration = false
    }
  }
}

function onLoadedMetadata(): void {
  readDuration()
  const el = videoEl.value
  if (el) store.setVideoDimensions(el.videoWidth, el.videoHeight)
  // Gekürzter Clip: gleich das erste verwendete Bild zeigen (Abspielen ab Von).
  listRangePlayback.showStart()
}

function onDurationChange(): void {
  readDuration()
}

function onTimeUpdate(): void {
  if (seekingForDuration) return // Erzwungenes Spulen nicht als Position werten.
  store.setCurrentTime(videoEl.value?.currentTime ?? 0)
}

// Quelle gewechselt (neues Video ODER Schnitt-Ergebnis) -> Element sicher neu
// laden, damit loadedmetadata/durationchange erneut feuern und die Dauer stimmt.
// Ohne URL (letztes Video gelöscht) bleibt der Player eingehängt (nur
// versteckt): Vorschau stoppen und den Player leeren. Erst nach dem DOM-Update
// ist das src-Attribut entfernt – ein load() davor würde die bereits
// freigegebene Blob-URL erneut anfordern (ERR_FILE_NOT_FOUND).
watch(objectUrl, (url) => {
  seekingForDuration = false
  const el = videoEl.value
  if (!el) return
  if (!url) {
    preview.stop()
    el.pause()
    nextTick(() => {
      if (el.isConnected && !el.hasAttribute('src')) el.load()
    })
    return
  }
  nextTick(() => {
    if (el.isConnected) el.load()
  })
})

function seekTo(sec: number): void {
  if (videoEl.value) videoEl.value.currentTime = sec
  store.setCurrentTime(sec)
}

// --- Cursor bildgenau (für Text-Einblendungen, siehe lib/frameTime) ---------
/** Bildrate des Arbeitsvideos laut Server; 0 = unbekannt (dann 10-ms-Schritte). */
const fps = computed(() => selected.value?.fps ?? 0)
/** Anfang des gerade sichtbaren Bildes – so wird der Cursor angezeigt. */
const cursorFrameTime = computed(() => snapToFrame(currentTime.value, fps.value))

/** Video anhalten und ein Bild zeigen (Spinner, Von/Bis-Eingabe der Texte). */
function scrubTo(sec: number): void {
  const el = videoEl.value
  if (el && !el.paused) el.pause()
  seekTo(sec)
}

// --- Auswahl-Vorschau: nur Anfang–Ende abspielen, Regler aktualisieren live ---
const preview = useSelectionPreview({
  video: videoEl,
  start: startTime,
  end: endTime,
  fps,
  seek: seekTo,
})
const previewActive = preview.active
const previewLoop = preview.loop

// --- Von/Bis aus der Liste: Markierung + Abspielen nur dieses Bereichs --------
/** Fürs Zusammenfügen verwendeter Bereich des Clips im Editor (`null` = ungekürzt). */
const listRange = computed<ListRange | null>(() => {
  const it = selected.value
  if (!it) return null
  // Vom nächsten Clip abgeschnitten -> nur bis dorthin (e.used = Zeit im
  // Gesamtvideo, im Clip also mal Geschwindigkeit).
  const e = it.include ? library.timelineById.get(it.id) : undefined
  const cutByNext = e !== undefined && itemSpan(it) - e.used > 1e-3
  if (!isItemTrimmed(it) && !cutByNext) return null
  return {
    from: it.start,
    to: cutByNext ? it.start + e.used * speedFactor(it.speed) : (it.end ?? Infinity),
  }
})

// --- Tempo aus der Liste: Editor-Player spielt so schnell wie im Gesamtvideo --
/** Stufe des markierten Clips (nur, wenn er zusammengefügt wird). */
const listSpeedStep = computed(() => (selected.value?.include ? (selected.value.speed ?? 0) : 0))
/**
 * Karte „Tempo" (eigenständig, ganzes Video): gewählte, noch nicht
 * angewendete Stufe. Gilt nur für das markierte Video; Wechsel setzt zurück.
 */
const videoSpeedStep = ref(0)
/** Video, dessen Tempo gerade angewendet wurde (Hinweis „Herunterladen"). */
const speedDoneId = ref<number | null>(null)
watch(
  () => selected.value?.id ?? null,
  () => {
    videoSpeedStep.value = 0
    speedDoneId.value = null
  },
)
watch(videoSpeedStep, (s) => {
  if (s !== 0) speedDoneId.value = null
})
/** Player-Tempo: Vorschau der Karte „Tempo" hat Vorrang vor dem Listen-Tempo. */
const editorSpeedStep = computed(() =>
  videoSpeedStep.value !== 0 ? videoSpeedStep.value : listSpeedStep.value,
)
const editorSpeedText = computed(() =>
  videoSpeedStep.value === 0 && listSpeedStep.value !== 0
    ? formatSpeedFactor(listSpeedStep.value, locale.value)
    : '',
)
watch(
  [videoEl, editorSpeedStep],
  ([el, step]) => {
    if (!el) return
    const f = speedFactor(step)
    // defaultPlaybackRate bleibt auch nach einem Wechsel der Datei erhalten.
    el.defaultPlaybackRate = f
    el.playbackRate = f
  },
  { immediate: true },
)
// --- Stumm aus der Liste: Editor-Player spielt das Video ohne Ton -----------
const selectedMuted = computed(() => selected.value?.muted === true)
watch(
  [videoEl, selectedMuted],
  ([el, m], old) => {
    if (!el) return
    // Stumm erzwingen; beim Ausschalten wieder Ton (eigenes Stummschalten im
    // Player bleibt sonst unberührt).
    if (m) el.muted = true
    else if (old?.[1] === true) el.muted = false
  },
  { immediate: true },
)
/** Dasselbe für die Zeitleiste (Ende auf die Dauer begrenzt). */
const listRangeBand = computed(() => {
  const r = listRange.value
  if (!r || !(duration.value > 0)) return null
  return { start: r.from, end: Math.min(r.to, duration.value) }
})
const listRangePlayback = useListRangePlayback({
  video: videoEl,
  range: listRange,
  fps,
  seek: seekTo,
  suspended: () => previewActive.value || seekingForDuration,
})

function stepCursor(dir: 1 | -1): void {
  scrubTo(frameSeekTime(stepFrames(currentTime.value, dir, fps.value, duration.value), fps.value))
}

// Start/Ende des (neuen) Ausschnitts auf die aktuelle Wiedergabeposition
// setzen. markStart/markEnd ziehen die Gegenseite bei Bedarf mit, damit sich
// ein Ausschnitt an beliebiger Stelle aufziehen lässt.
function setStartHere(): void {
  store.markStart(currentTime.value)
}

function setEndHere(): void {
  store.markEnd(currentTime.value)
}

// --- Numerische Zeiteingabe für Start/Ende (ms-genau, wie im Audio-Cutter) --
// Textfeld "[hh:]mm:ss.mmm" + ms-Zahlenfeld mit Spinner + Nudge-Buttons.
// Auf Commit setzen sie Start/Ende im Store (Slider + Vorschau folgen).
const startInput = ref('')
const endInput = ref('')
// Felder mit den Store-Werten synchron halten (auch bei Slider-Ziehen).
watch(startTime, (v) => (startInput.value = formatTimeMs(v)), { immediate: true })
watch(endTime, (v) => (endInput.value = formatTimeMs(v)), { immediate: true })

function applyStart(sec: number): void {
  store.setStart(sec)
  seekTo(startTime.value) // geclampten Wert übernehmen
  preview.rangeEdited('start')
}
function applyEnd(sec: number): void {
  store.setEnd(sec)
  seekTo(endTime.value)
  preview.rangeEdited('end')
}

function commitStart(): void {
  const sec = parseTimeInput(startInput.value)
  if (sec !== null) applyStart(sec)
  startInput.value = formatTimeMs(startTime.value) // normalisieren/zurücksetzen
}
function commitEnd(): void {
  const sec = parseTimeInput(endInput.value)
  if (sec !== null) applyEnd(sec)
  endInput.value = formatTimeMs(endTime.value)
}

/** Ganzzahlige ms für die nativen Spinner (input type=number). */
const startMs = computed({
  get: () => toMs(startTime.value),
  set: (v: number | string) => {
    const ms = Number(v)
    if (Number.isFinite(ms)) applyStart(ms / 1000)
  },
})
const endMs = computed({
  get: () => toMs(endTime.value),
  set: (v: number | string) => {
    const ms = Number(v)
    if (Number.isFinite(ms)) applyEnd(ms / 1000)
  },
})
const maxMs = computed(() => toMs(duration.value))

/** Schrittweite der ▲▼-Spinner an den Zeitfeldern (ms). */
const SPINNER_MS = 10
/** Feinjustierung in Millisekunden (±1 / ±10 / ±100 ms / ±1 s). */
const nudges = [-1000, -100, -10, -1, 1, 10, 100, 1000] as const
function nudgeStart(deltaMs: number): void {
  applyStart(startTime.value + deltaMs / 1000)
}
function nudgeEnd(deltaMs: number): void {
  applyEnd(endTime.value + deltaMs / 1000)
}
function fmtNudge(d: number): string {
  return formatNudge(d, t('time.ms'), t('time.s'))
}

// Gedrückt-halten der Spinner: sofort ein Schritt, nach kurzer Verzögerung
// wiederholt – die Vorschau springt bei jedem Schritt mit (Frames scrubben).
let holdDelay: ReturnType<typeof setTimeout> | null = null
let holdTimer: ReturnType<typeof setInterval> | null = null
function holdStart(step: () => void): void {
  holdStop()
  step() // sofortiger erster Schritt
  holdDelay = setTimeout(() => {
    holdTimer = setInterval(step, 70)
  }, 300)
}
function holdStop(): void {
  if (holdDelay) {
    clearTimeout(holdDelay)
    holdDelay = null
  }
  if (holdTimer) {
    clearInterval(holdTimer)
    holdTimer = null
  }
}

/** Auswahl auf die volle Länge zurücksetzen -> neu wählbar. */
function resetSelection(): void {
  store.setEnd(duration.value)
  store.setStart(0)
}
/** Auswahl ist nicht bereits die volle Länge? (Reset dann sinnvoll) */
const canReset = computed(() => startTime.value > 0 || endTime.value < duration.value)

/** Live-Werte: "mm:ss.mmm · 1234 ms" (wie die Statuszeile des Audio-Cutters). */
function msLabel(sec: number): string {
  return `${formatTimeMs(sec)} · ${toMs(sec)} ms`
}
const remainingTime = computed(() => Math.max(0, duration.value - currentTime.value))

/** Laufender Vorgang (für die Fortschrittsanzeige am passenden Button). */
const activeJob = ref<'cut' | 'merge' | 'preview' | 'text' | 'speed' | 'download' | null>(null)
/** Zuletzt erzeugtes Ergebnis (für den Hinweis „Fertig"). */
const lastResultId = ref<number | null>(null)

/** Markiertes Video liegt auf dem Server und hat einen gültigen Ausschnitt. */
const canCut = computed(
  () => canExport.value && selected.value?.status === 'ready' && !!selected.value.mediaId,
)
/** Mehr markierte Videos, als der Server zusammenfügen kann. */
const tooManyToMerge = computed(() => mergeItems.value.length > MAX_MERGE_ITEMS)

function showJobError(e: unknown): void {
  // Nutzer-Abbruch nicht als Fehler anzeigen.
  const msg = e instanceof Error ? e.message : String(e)
  if (msg === CUT_CANCELLED) return
  const known: Record<string, string> = {
    [CROP_UNSUPPORTED]: 'errors.cropUnsupported',
    [APPEND_UNSUPPORTED]: 'errors.appendUnsupported',
    [FORMAT_UNSUPPORTED]: 'errors.formatUnsupported',
    [MUSIC_UNSUPPORTED]: 'errors.musicUnsupported',
    [AUDIO_FADE_UNSUPPORTED]: 'errors.audioFadeUnsupported',
    [MEDIA_UNSUPPORTED]: 'errors.mediaUnsupported',
    [TEXT_UNSUPPORTED]: 'errors.textUnsupported',
    [GRAPHICS_UNSUPPORTED]: 'errors.graphicsUnsupported',
    [GRAPHIC_MOTION_UNSUPPORTED]: 'errors.graphicMotionUnsupported',
    [ANIM_SPEED_UNSUPPORTED]: 'errors.animSpeedUnsupported',
    [ANIMATIONS_UNSUPPORTED]: 'errors.animationsUnsupported',
    [PREVIEW_UNSUPPORTED]: 'errors.previewUnsupported',
    [SPEED_UNSUPPORTED]: 'errors.speedUnsupported',
    [MUTE_UNSUPPORTED]: 'errors.muteUnsupported',
  }
  store.setError(known[msg] ? t(known[msg]) : msg)
}

/** Ergebnis-Datei mit dem vom Server vergebenen Namen. */
function resultFile(blob: Blob, name: string): File {
  return new File([blob], name, { type: blob.type || 'video/mp4' })
}

/**
 * Auftrag fürs Schneiden des markierten Videos. Wird von „Vorschau" und
 * „Schneiden" gleich verwendet, damit die Vorschau zeigt, was danach entsteht.
 */
function buildCutRequest(): MediaCutRequest | null {
  const item = selected.value
  if (!item?.mediaId) return null
  // Stumm: Originalton fällt weg (Musik bleibt, falls gewählt).
  const mute = item.muted && item.hasAudio
  return {
    mediaId: item.mediaId,
    segments: effectiveSegments.value.map((s) => ({
      start: s.start,
      duration: Math.max(0, s.end - s.start),
    })),
    mode: mode.value,
    operation: operation.value,
    total: duration.value,
    transition: { preset: animation.value, duration: animDuration.value },
    crop: crop.value ?? undefined,
    output: { aspect: outputAspect.value, fill: outputFill.value },
    music: music.value ?? undefined,
    audioFade: fadeForCut.value,
    mute: mute || undefined,
  }
}

/** „Schneiden": nur das markierte Video; das Ergebnis ersetzt es in der Liste. */
async function onExport(): Promise<void> {
  const item = selected.value
  const req = buildCutRequest()
  if (!item || !req || !canCut.value || busy.value) return
  closeMergePreview()
  store.setError('')
  activeJob.value = 'cut'
  const mute = item.muted && item.hasAudio
  const withMusic = music.value !== null
  try {
    const { media, blob } = await cutMedia(req)
    // Name vom Server: „…_cut.<ext>" (Container passend zum Modus).
    // Alte Fassung behalten: Schneiden lässt sich rückgängig machen.
    library.replaceWithResult(item.id, media, resultFile(blob, media.name), { keepOld: true })
    // Stumm + Musik: Der Ton des Ergebnisses ist jetzt nur noch die Musik –
    // sie soll hörbar bleiben (ohne Musik hat das Ergebnis gar keine Tonspur).
    if (mute && withMusic) library.setMuted(item.id, false)
    store.clearMusic() // ist jetzt Teil des Ergebnisses
    lastResultId.value = item.id
  } catch (e) {
    showJobError(e)
  } finally {
    activeJob.value = null
  }
}

/** Markiertes Video ist fertig hochgeladen (Karte „Tempo"). */
const canChangeSpeed = computed(
  () => selected.value?.status === 'ready' && !!selected.value.mediaId && videoLength.value > 0,
)
/** Länge des markierten Videos (Server, sonst Player). */
const videoLength = computed(() => selected.value?.duration || duration.value || 0)

/**
 * „Tempo anwenden": das ganze markierte Video im gewählten Tempo neu
 * erzeugen (eigenständig, ohne Schneiden/Zusammenfügen). Das Ergebnis ersetzt
 * es in der Liste (rückgängig machbar), danach „Herunterladen".
 */
async function onApplySpeed(): Promise<void> {
  const item = selected.value
  const step = videoSpeedStep.value
  if (!item?.mediaId || !canChangeSpeed.value || busy.value || step === 0) return
  store.setError('')
  activeJob.value = 'speed'
  try {
    const { media, blob } = await cutMedia({
      mediaId: item.mediaId,
      segments: [{ start: 0, duration: videoLength.value }],
      mode: 'reencode',
      operation: 'keep',
      speed: speedFactor(step),
    })
    library.replaceWithResult(item.id, media, resultFile(blob, media.name), { keepOld: true })
    videoSpeedStep.value = 0
    speedDoneId.value = item.id
    lastResultId.value = item.id
  } catch (e) {
    showJobError(e)
  } finally {
    activeJob.value = null
  }
}

/**
 * „Zusammenfügen": alle vorgemerkten Videos in Listenreihenfolge (jeweils
 * Von/Bis), mit Übergängen, Musik, Lautstärke-Angleichung und Ausgabeformat.
 * Das Ergebnis kommt als neues Video in die Liste und wird markiert.
 */
/**
 * Auftrag fürs Zusammenfügen aus Liste + Einstellungen. Wird von „Vorschau"
 * und „Zusammenfügen" gleich verwendet, damit die Vorschau genau das zeigt,
 * was danach entsteht. `null`, wenn das erste Video (noch) nicht auf dem Server liegt.
 */
function buildMergeRequest(): MediaCutRequest | null {
  const list = mergeItems.value
  const [first, ...rest] = list
  const tl = library.timeline
  if (!first?.mediaId || !tl) return null
  // Von/Bis im Gesamtvideo -> je Clip verwendete Länge und Standbild in der Lücke danach.
  const [e0, ...restEntries] = tl.entries
  const holdOf = (h: number) => (h > 1e-3 ? h : undefined)
  return {
    mediaId: first.mediaId,
    segments: [
      {
        start: first.start,
        duration: Math.min(itemLength(first), e0.used * speedFactor(first.speed)),
      },
    ],
    mainHold: holdOf(e0.hold),
    mainSpeed: first.speed !== 0 ? speedFactor(first.speed) : undefined,
    mute: first.muted && first.hasAudio ? true : undefined,
    mode: 'reencode',
    operation: 'keep',
    transition: { preset: animation.value, duration: animDuration.value },
    appends: rest.map((it, i) => {
      const e = restEntries[i]
      // Gekürzt (Ende gesetzt oder vom nächsten Clip abgeschnitten)? Sonst bis zum Dateiende.
      const f = speedFactor(it.speed)
      const cut = it.end !== null || itemSpan(it) - e.used > 1e-3
      return {
        mediaId: it.mediaId ?? undefined,
        start: it.start,
        // e.used = Länge im Gesamtvideo; der Server will Quellmaterial (mal Tempo).
        duration: cut ? Math.min(itemLength(it), e.used * f) : undefined,
        hold: holdOf(e.hold),
        position: 'after' as const,
        speed: f !== 1 ? f : undefined,
        mute: it.muted && it.hasAudio ? true : undefined,
      }
    }),
    normalizeAudio: normalizeAudio.value,
    output: { aspect: outputAspect.value, fill: outputFill.value },
    music: music.value ?? undefined,
    seams: library.seamPresets,
    // Blende nur, wenn überhaupt Ton entsteht (Clip mit Ton oder Musik).
    audioFade:
      list.some((it) => it.hasAudio && !it.muted) || music.value ? audioFade.input : undefined,
  }
}

async function onMerge(): Promise<void> {
  if (!canMerge.value || busy.value) return
  const first = mergeItems.value[0]
  const req = buildMergeRequest()
  if (!first || !req) return
  closeMergePreview()
  store.setError('')
  activeJob.value = 'merge'
  try {
    const { media, blob } = await cutMedia(req)
    const base = first.name.replace(/\.[^.]+$/, '').replace(/_(cut|merged)$/, '') || 'video'
    const ext = media.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'mp4'
    const added = library.addResult(media, resultFile(blob, `${base}_merged.${ext}`))
    store.clearMusic()
    lastResultId.value = added.id
  } catch (e) {
    showJobError(e)
  } finally {
    activeJob.value = null
  }
}

/** Objekt-URL der zuletzt erzeugten Vorschau (Dialog offen, solange gesetzt). */
const mergePreviewUrl = ref<string | null>(null)
/** Was die offene Vorschau zeigt: Zusammenfügen oder Schnitt eines einzelnen Videos. */
const previewKind = ref<'merge' | 'cut'>('merge')
/** Clips der zuletzt erzeugten Vorschau mit dem jeweils verwendeten Bereich (Von/Bis). */
const mergePreviewClips = ref<MergePreviewClip[]>([])

function closeMergePreview(): void {
  if (mergePreviewUrl.value) URL.revokeObjectURL(mergePreviewUrl.value)
  mergePreviewUrl.value = null
}

/**
 * „Vorschau": dieselben Einstellungen wie „Zusammenfügen", aber klein und
 * schnell kodiert. Nichts landet in der Liste; Musik bleibt gewählt.
 */
async function onMergePreview(): Promise<void> {
  if (busy.value) return
  if (!canMerge.value) {
    await onCutPreview()
    return
  }
  const req = buildMergeRequest()
  if (!req) return
  // Stand der Liste zum Zeitpunkt des Auftrags (genau das zeigt die Vorschau).
  const entries = library.timeline?.entries ?? []
  const clips: MergePreviewClip[] = mergeItems.value.map((it, i) => ({
    name: it.name,
    start: entries[i]?.start ?? 0,
    end: entries[i]?.end ?? 0,
    trimmed: isItemTrimmed(it) || itemSpan(it) - (entries[i]?.used ?? 0) > 1e-3,
    hold: entries[i]?.hold ?? 0,
    speed: it.speed !== 0 ? formatSpeedFactor(it.speed, locale.value) : undefined,
    muted: it.muted,
  }))
  closeMergePreview()
  store.setError('')
  activeJob.value = 'preview'
  try {
    const blob = await previewMerge(req)
    previewKind.value = 'merge'
    mergePreviewClips.value = clips
    mergePreviewUrl.value = URL.createObjectURL(blob)
  } catch (e) {
    showJobError(e)
  } finally {
    activeJob.value = null
  }
}

/**
 * Vorschau des Schnitts eines einzelnen Videos (Ausschnitte, Übergänge,
 * Bildausschnitt, Format, Musik): klein und schnell kodiert, nichts wird
 * gespeichert. So lässt sich der Ausschnitt vor dem Schneiden prüfen und korrigieren.
 */
async function onCutPreview(): Promise<void> {
  if (!canCut.value || busy.value) return
  const req = buildCutRequest()
  if (!req) return
  closeMergePreview()
  store.setError('')
  activeJob.value = 'preview'
  try {
    // Vorschau rechnet immer bildgenau neu (auch bei „Schnell").
    const blob = await previewMerge({ ...req, mode: 'reencode' })
    previewKind.value = 'cut'
    mergePreviewClips.value = []
    mergePreviewUrl.value = URL.createObjectURL(blob)
  } catch (e) {
    showJobError(e)
  } finally {
    activeJob.value = null
  }
}

/** Neuer Text an der aktuellen Stelle (Video wird dafür angehalten). */
function onAddText(): void {
  const el = videoEl.value
  if (el && !el.paused) el.pause()
  const at = el?.currentTime ?? currentTime.value
  graphics.select(null)
  // Von/Bis auf Bildanfänge legen (Text erscheint genau ab dem sichtbaren Bild).
  const o = texts.add(snapToFrame(at, fps.value), duration.value, t('text.defaultText'))
  if (o) texts.update(o.id, { end: snapToFrame(o.end, fps.value) })
}

/** Neue Form/Linie/Symbol/Emoji an der aktuellen Stelle (Video wird angehalten). */
function onAddGraphic(kind: GraphicKind, extra: GraphicAddExtra): void {
  const el = videoEl.value
  if (el && !el.paused) el.pause()
  const at = el?.currentTime ?? currentTime.value
  texts.select(null)
  // Von/Bis auf Bildanfänge legen (wie bei Texten).
  const g = graphics.add(kind, snapToFrame(at, fps.value), duration.value, extra)
  if (g) graphics.update(g.id, { end: snapToFrame(g.end, fps.value) })
}

/** Auswahl im Video: immer nur ein Element (Text ODER Grafik) markiert. */
function onSelectText(id: number): void {
  graphics.select(null)
  texts.select(id)
}
function onSelectGraphic(id: number): void {
  texts.select(null)
  graphics.select(id)
}

/**
 * „Einbrennen": alle Texte und Grafiken ins markierte Video; Ergebnis ersetzt
 * es. Grafiken werden für die echte Videohöhe gezeichnet (wie die Vorschau).
 */
async function onBurnText(): Promise<void> {
  const item = selected.value
  const list = texts.overlays
  const shapes = graphics.overlays
  if (!item?.mediaId || item.status !== 'ready' || busy.value) return
  if (!list.length && !shapes.length) return
  store.setError('')
  activeJob.value = 'text'
  try {
    const frameH = item.height || videoEl.value?.videoHeight || 0
    if (shapes.length && !(frameH > 0)) throw new Error(t('errors.graphicsUnsupported'))
    // Bilder unten, Formen darüber (wie in der Vorschau), Texte ganz oben.
    const serverGraphics = stackOrder(shapes).map((g) => toServerGraphic(g, frameH))
    if (serverGraphics.some((g) => serverGraphicBytes(g) > MAX_SERVER_GRAPHIC_BYTES)) {
      throw new Error(t('errors.imageTooLarge'))
    }
    const { media, blob } = await burnText(item.mediaId, list.map(toServerOverlay), serverGraphics)
    // Alte Fassung behalten: Einbrennen lässt sich rückgängig machen.
    library.replaceWithResult(item.id, media, resultFile(blob, media.name), { keepOld: true })
    // Texte und Grafiken sind jetzt Teil des Bildes.
    texts.clearItem(item.id)
    graphics.clearItem(item.id)
    lastResultId.value = item.id
  } catch (e) {
    showJobError(e)
  } finally {
    activeJob.value = null
  }
}

/** Video aus der Liste entfernen und sofort vom Server löschen. */
async function onRemoveItem(id: number): Promise<void> {
  if (lastResultId.value === id) lastResultId.value = null
  texts.clearItem(id)
  graphics.clearItem(id)
  ai.clearItem(id)
  try {
    await library.remove(id)
  } catch {
    store.setError(t('library.deleteFailed'))
  }
}

function onCancel(): void {
  serverCancel()
}

/** Markiertes Video löschen (auch vom Server); der Nachbar wird markiert. */
function onDeleteVideo(): void {
  if (busy.value) {
    serverCancel() // laufenden Job stoppen
  }
  const id = selected.value?.id
  if (id !== undefined) void onRemoveItem(id)
}

// --- Undo/Redo -----------------------------------------------------------
function afterHistory(changed: string[]): void {
  // Andere Fassung (Schnitt/Einbrennen rückgängig) -> kein „Fertig"-Hinweis mehr.
  if (changed.includes('version')) lastResultId.value = null
}
function onUndo(): void {
  if (canUndo.value && !busy.value) afterHistory(history.undo())
}
function onRedo(): void {
  if (canRedo.value && !busy.value) afterHistory(history.redo())
}

/** Felder mit eigener Texteingabe behalten ihr natives Strg+Z. */
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'password', 'tel', 'number'])
function isTextEntry(el: HTMLElement | null): boolean {
  if (!el) return false
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true
  if (el.tagName !== 'INPUT') return false
  return TEXT_INPUT_TYPES.has((el as HTMLInputElement).type)
}

// Tastatur: Strg/Cmd+Z = rückgängig, Strg/Cmd+Shift+Z bzw. Strg+Y = wieder.
// Regler, Kontrollkästchen, Auswahllisten und Knöpfe lösen den Editor-Verlauf
// aus; nur echte Texteingaben behalten ihr eigenes Rückgängig.
function onKeydown(e: KeyboardEvent): void {
  if (!hasVideo.value || busy.value || mergePreviewUrl.value) return
  const meta = e.ctrlKey || e.metaKey
  if (!meta || e.altKey) return
  const key = e.key.toLowerCase()
  if (key !== 'z' && key !== 'y') return
  if (isTextEntry(e.target as HTMLElement | null)) return
  e.preventDefault()
  if (key === 'z' && !e.shiftKey) onUndo()
  else onRedo()
}

// Ziehen / Gedrückthalten (Timeline, Texte, Formen, Zuschnitt, Spinner,
// Regler) = ein Verlaufsschritt, auch wenn es zwischendurch pausiert.
let gestureActive = false
function onPointerDownCapture(): void {
  if (gestureActive) return
  gestureActive = true
  history.beginGesture()
}
function onPointerEnd(): void {
  if (!gestureActive) return
  gestureActive = false
  history.endGesture()
}

// --- Animations-Menü -----------------------------------------------------
const currentAnimLabel = computed(
  () => animations.find((a) => a.id === animation.value)?.labelKey ?? 'anim.fade',
)
function pickAnimation(id: (typeof animations)[number]['id'], close: () => void): void {
  animation.value = id
  close()
}

// Höhe der fixierten Website-Navigation -> --site-nav-offset (Sticky-Editor).
useSiteNavOffset()

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('pointerdown', onPointerDownCapture, true)
  window.addEventListener('pointerup', onPointerEnd, true)
  window.addEventListener('pointercancel', onPointerEnd, true)
  window.addEventListener('blur', onPointerEnd)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointerdown', onPointerDownCapture, true)
  window.removeEventListener('pointerup', onPointerEnd, true)
  window.removeEventListener('pointercancel', onPointerEnd, true)
  window.removeEventListener('blur', onPointerEnd)
  onPointerEnd()
  holdStop()
  closeMergePreview()
  store.reset()
})

const appleMobile = isAppleMobile()

/** Ergebnis des letzten Vorgangs ist markiert? (Hinweis „Fertig") */
const showResult = computed(
  () => lastResultId.value !== null && selected.value?.id === lastResultId.value,
)

/**
 * Zuletzt erzeugte stumme Fassung (Quelle = Datei des Videos). Ein zweiter
 * Klick lädt sie ohne erneuten Server-Lauf herunter (iOS braucht dafür eine
 * frische Nutzergeste).
 */
let mutedDownload: { source: File; blob: Blob } | null = null
/** Hinweis „Stumme Fassung bereit" (nur iOS, Video-ID). */
const mutedReadyId = ref<number | null>(null)
watch(
  () => selected.value?.file ?? null,
  () => (mutedReadyId.value = null),
)

/** Stumm geschaltetes Video mit Ton: Herunterladen braucht den Server. */
const downloadNeedsServer = computed(
  () => !!selected.value && selected.value.muted && selected.value.hasAudio,
)
const canDownload = computed(
  () =>
    !!selected.value &&
    (!downloadNeedsServer.value || (selected.value.status === 'ready' && !!selected.value.mediaId)),
)

/** Video, das gerade an den neuen Editor gesendet wird (Dialog offen, solange gesetzt). */
const sendFile = shallowRef<File | null>(null)
/** „An neuen Editor senden": Ziel-Projekt wählen, dann wechselt die Ansicht dorthin. */
function onSendToEditor(): void {
  const item = selected.value
  if (!item || item.status !== 'ready' || busy.value) return
  videoEl.value?.pause()
  sendFile.value = item.file
}
function onSentToEditor(): void {
  sendFile.value = null
  emit('openTimeline')
}

/** Lädt das markierte Video herunter (z. B. das Schnitt-Ergebnis); stumm = ohne Ton. */
async function downloadResult(): Promise<void> {
  const item = selected.value
  if (!item || busy.value) return
  store.setError('')
  try {
    let blob: Blob = item.file
    if (item.muted && item.hasAudio) {
      if (mutedDownload?.source === item.file) {
        blob = mutedDownload.blob
      } else {
        if (!item.mediaId) return
        activeJob.value = 'download'
        try {
          blob = await mutedCopy(item.mediaId, item.duration || duration.value)
        } finally {
          activeJob.value = null
        }
        mutedDownload = { source: item.file, blob }
        // iOS-Teilen und „Speichern unter"-Dialog öffnen sich nur direkt aus
        // einem Klick -> nach dem Warten auf den Server erneut klicken lassen.
        if (appleMobile || hasSavePicker()) {
          mutedReadyId.value = item.id
          return
        }
      }
    }
    mutedReadyId.value = null
    // Einheitlicher, robuster Pfad (iOS-Teilen / Anker / neuer Tab).
    await saveFile({ blob, name: item.name })
  } catch (err) {
    showJobError(err)
  }
}
</script>

<template>
  <section class="trimmer">
    <!-- Editor: von Anfang an sichtbar; Videos kommen über „Videos hochladen"
         oder die Ablagefläche im Player hinzu. Ohne Video sind die
         videobezogenen Bereiche gesperrt (inert). -->
    <div class="editor">
      <div class="filebar">
        <span class="fileinfo">
          <span v-if="hasVideo" class="filename" :title="fileName">{{ fileName }}</span>
          <span v-else class="filename">{{ t('drop.noVideo') }}</span>
          <span v-if="fileSizeLabel" class="filesize">{{ fileSizeLabel }}</span>
        </span>
        <div class="filebar-actions">
          <div class="history">
            <button
              class="btn tiny"
              type="button"
              :disabled="!canUndo || busy"
              :title="`${t('actions.undo')} (Ctrl+Z)`"
              :aria-label="t('actions.undo')"
              @click="onUndo"
            >
              ↶
            </button>
            <button
              class="btn tiny"
              type="button"
              :disabled="!canRedo || busy"
              :title="`${t('actions.redo')} (Ctrl+Y / Ctrl+Shift+Z)`"
              :aria-label="t('actions.redo')"
              @click="onRedo"
            >
              ↷
            </button>
          </div>
          <label class="btn ghost">
            <input type="file" accept="video/*" multiple class="sr-only" @change="onInputChange" />
            {{ t('library.add') }}
          </label>
          <button
            class="btn ghost danger"
            type="button"
            :disabled="!selected"
            @click="onDeleteVideo"
          >
            🗑 {{ t('actions.removeVideo') }}
          </button>
        </div>
      </div>

      <div class="editor-grid">
        <!-- LINKS: Meine Videos -->
        <div class="panel panel-left">
          <!-- Projekte: Bearbeitungsstand speichern / öffnen -->
          <ProjectPanel :disabled="busy" />

          <!-- Meine Videos: auf dem Server gespeichert; markiertes Video = Editor -->
          <section class="card segments library">
            <div class="card-head">
              <h3 class="panel-title">{{ t('library.title') }}</h3>
              <span v-if="items.length" class="count">{{ items.length }}</span>
            </div>

            <label class="btn block add">
              <input
                type="file"
                accept="video/*"
                multiple
                class="sr-only"
                @change="onInputChange"
              />
              {{ t('library.add') }}
            </label>
            <StillClipPanel :disabled="busy" />

            <LibraryList :disabled="busy" @remove="onRemoveItem" />

            <label v-if="mergeItems.length > 1" class="check-row">
              <input
                type="checkbox"
                :checked="normalizeAudio"
                :disabled="busy"
                @change="library.setNormalizeAudio(($event.target as HTMLInputElement).checked)"
              />
              <span>
                {{ t('append.normalize') }}
                <small>{{ t('append.normalizeHint') }}</small>
              </span>
            </label>

            <p v-if="tooManyToMerge" class="segments-hint warn" role="status">
              {{ t('library.mergeLimit', { max: MAX_MERGE_ITEMS }) }}
            </p>
            <p class="segments-hint">{{ t('library.hint') }}</p>
          </section>
        </div>

        <!-- MITTE: Canvas (Werkzeugleiste + Video + Timeline + Ergebnis) -->
        <div class="canvas">
          <!-- Werkzeugleiste: Aktion & Modus als Menüs, Export separat -->
          <div class="canvas-toolbar">
            <div class="toolbar-menus">
              <DropdownMenu :label="operationLabel" :title="t('operation.legend')">
                <template #default="{ close }">
                  <button
                    class="menu-option"
                    :class="{ active: operation === 'keep' }"
                    type="button"
                    role="menuitemradio"
                    :aria-checked="operation === 'keep'"
                    @click="pickOperation('keep', close)"
                  >
                    <span class="menu-check">{{ operation === 'keep' ? '✓' : '' }}</span>
                    <span class="menu-text">
                      <b>{{ t('operation.keep') }}</b>
                      <small>{{ t('operation.keepHint') }}</small>
                    </span>
                  </button>
                  <button
                    class="menu-option"
                    :class="{ active: operation === 'remove' }"
                    type="button"
                    role="menuitemradio"
                    :aria-checked="operation === 'remove'"
                    @click="pickOperation('remove', close)"
                  >
                    <span class="menu-check">{{ operation === 'remove' ? '✓' : '' }}</span>
                    <span class="menu-text">
                      <b>{{ t('operation.remove') }}</b>
                      <small>{{ t('operation.removeHint') }}</small>
                    </span>
                  </button>
                </template>
              </DropdownMenu>

              <DropdownMenu :label="modeLabel" :title="t('mode.legend')" :disabled="modeDisabled">
                <template #default="{ close }">
                  <button
                    class="menu-option"
                    :class="{ active: mode === 'copy' }"
                    type="button"
                    role="menuitemradio"
                    :aria-checked="mode === 'copy'"
                    @click="pickMode('copy', close)"
                  >
                    <span class="menu-check">{{ mode === 'copy' ? '✓' : '' }}</span>
                    <span class="menu-text">
                      <b>{{ t('mode.fast') }}</b>
                      <small>{{ t('mode.fastHint') }}</small>
                    </span>
                  </button>
                  <button
                    class="menu-option"
                    :class="{ active: mode === 'reencode' }"
                    type="button"
                    role="menuitemradio"
                    :aria-checked="mode === 'reencode'"
                    @click="pickMode('reencode', close)"
                  >
                    <span class="menu-check">{{ mode === 'reencode' ? '✓' : '' }}</span>
                    <span class="menu-text">
                      <b>{{ t('mode.accurate') }}</b>
                      <small>{{ t('mode.accurateHint') }}</small>
                    </span>
                  </button>
                </template>
              </DropdownMenu>

              <DropdownMenu :label="formatLabel" :title="t('format.legend')">
                <template #default="{ close }">
                  <button
                    v-for="opt in ASPECT_OPTIONS"
                    :key="opt.value"
                    class="menu-option"
                    :class="{ active: outputAspect === opt.value }"
                    type="button"
                    role="menuitemradio"
                    :aria-checked="outputAspect === opt.value"
                    @click="pickAspect(opt.value, close)"
                  >
                    <span class="menu-check">{{ outputAspect === opt.value ? '✓' : '' }}</span>
                    <span class="menu-text">
                      <b>{{ t(opt.label) }}</b>
                      <small>{{ t(opt.hint) }}</small>
                    </span>
                  </button>
                  <template v-if="hasOutputFormat">
                    <div class="menu-heading">{{ t('format.fill') }}</div>
                    <button
                      v-for="opt in FILL_OPTIONS"
                      :key="opt.value"
                      class="menu-option"
                      :class="{ active: outputFill === opt.value }"
                      type="button"
                      role="menuitemradio"
                      :aria-checked="outputFill === opt.value"
                      @click="pickFill(opt.value, close)"
                    >
                      <span class="menu-check">{{ outputFill === opt.value ? '✓' : '' }}</span>
                      <span class="menu-text">
                        <b>{{ t(opt.label) }}</b>
                        <small>{{ t(opt.hint) }}</small>
                      </span>
                    </button>
                  </template>
                </template>
              </DropdownMenu>

              <button
                class="btn crop-toggle"
                type="button"
                :disabled="!hasVideo"
                :class="{ active: hasCrop }"
                :aria-pressed="hasCrop"
                @click="onToggleCrop"
              >
                {{ hasCrop ? t('crop.on') : t('crop.toggle') }}
              </button>
            </div>

            <div class="action-buttons">
              <button
                class="btn primary export"
                type="button"
                :disabled="!canCut || busy"
                :title="t('actions.cutHint')"
                @click="onExport"
              >
                <template v-if="activeJob === 'cut'">{{ statusLabel }} {{ progress }}%</template>
                <template v-else>{{ t('actions.cut') }}</template>
              </button>
              <button
                class="btn primary merge-preview"
                type="button"
                :disabled="!(canMerge || canCut) || busy"
                :title="t(canMerge ? 'actions.mergePreviewHint' : 'actions.cutPreviewHint')"
                @click="onMergePreview"
              >
                <template v-if="activeJob === 'preview'"
                  >{{ statusLabel }} {{ progress }}%</template
                >
                <template v-else>{{ t('actions.mergePreview') }}</template>
              </button>
              <button
                class="btn primary merge"
                type="button"
                :disabled="!canMerge || busy"
                :title="t('actions.mergeHint')"
                @click="onMerge"
              >
                <template v-if="activeJob === 'merge'">{{ statusLabel }} {{ progress }}%</template>
                <template v-else>
                  {{ t('actions.merge') }}
                  <span v-if="mergeItems.length > 1">({{ mergeItems.length }})</span>
                </template>
              </button>
              <button
                class="btn primary"
                type="button"
                :disabled="!canDownload || busy"
                :title="downloadNeedsServer ? t('actions.downloadMutedHint') : undefined"
                @click="downloadResult"
              >
                <template v-if="activeJob === 'download'"
                  >{{ statusLabel }} {{ progress }}%</template
                >
                <template v-else>{{ t('actions.download') }}</template>
              </button>
              <button
                class="btn"
                type="button"
                data-testid="send-to-editor"
                :disabled="selected?.status !== 'ready' || busy"
                :title="t('sendToEditor.buttonHint')"
                @click="onSendToEditor"
              >
                {{ t('sendToEditor.button') }}
              </button>
            </div>
          </div>

          <p v-if="operation === 'remove'" class="reencode-note">{{ t('operation.removeNote') }}</p>

          <div v-if="hasCrop" class="crop-bar">
            <span class="crop-size"
              >{{ t('crop.selection') }}: <b>{{ cropSizeLabel }}</b></span
            >
            <span class="crop-hint">{{
              cropAspectRatio ? t('crop.aspectLockedHint') : t('crop.hint')
            }}</span>
            <button class="btn tiny ghost" type="button" @click="store.clearCrop()">
              {{ t('crop.reset') }}
            </button>
            <div class="crop-aspects" role="radiogroup" :aria-label="t('crop.aspect')">
              <span class="crop-aspects-label">{{ t('crop.aspect') }}</span>
              <button
                v-for="p in CROP_ASPECT_PRESETS"
                :key="p.id"
                class="btn tiny crop-aspect"
                :class="{ active: cropAspect === p.id }"
                type="button"
                role="radio"
                :aria-checked="cropAspect === p.id"
                :title="aspectTitle(p.id)"
                :disabled="busy || (p.id !== 'free' && !cropAspectReady)"
                @click="store.setCropAspect(p.id)"
              >
                <span
                  v-if="p.w"
                  class="crop-aspect-icon"
                  aria-hidden="true"
                  :style="{
                    width: `${p.w >= p.h ? 14 : Math.round((14 * p.w) / p.h)}px`,
                    height: `${p.h >= p.w ? 14 : Math.round((14 * p.h) / p.w)}px`,
                  }"
                ></span>
                {{ aspectLabel(p.id) }}
              </button>
            </div>
          </div>

          <div v-if="busy" class="progress" role="progressbar" :aria-valuenow="progress">
            <div class="bar" :style="{ width: `${progress}%` }"></div>
          </div>
          <p v-if="uploadDetail" class="upload-detail">{{ uploadDetail }}</p>
          <button v-if="busy" class="btn ghost cancel" type="button" @click="onCancel">
            {{ t('actions.cancel') }}
          </button>
          <p v-if="mutedReadyId !== null && mutedReadyId === selected?.id" class="reencode-note">
            {{ t('actions.downloadMutedReady') }}
          </p>
          <p v-if="error" class="error" role="alert">{{ error }}</p>

          <div class="video-wrap">
            <!-- Leerzustand: Ablagefläche statt Player -->
            <label
              v-if="!hasVideo"
              class="dropzone player-empty"
              :class="{ over: isDragOver }"
              @dragover.prevent="isDragOver = true"
              @dragleave.prevent="isDragOver = false"
              @drop.prevent="onDrop"
            >
              <input
                type="file"
                accept="video/*"
                multiple
                class="sr-only"
                @change="onInputChange"
              />
              <span class="dz-icon" aria-hidden="true">▶</span>
              <span class="dz-title" data-slot="drop.title">{{ t('drop.title') }}</span>
              <span class="dz-hint" data-slot="drop.hint">{{ t('drop.hint') }}</span>
            </label>
            <video
              v-show="hasVideo"
              ref="videoEl"
              class="player"
              :src="objectUrl || undefined"
              controls
              preload="metadata"
              @loadedmetadata="onLoadedMetadata"
              @durationchange="onDurationChange"
              @timeupdate="onTimeUpdate"
            ></video>
            <GraphicOverlayLayer
              v-if="graphics.overlays.length"
              :overlays="graphics.overlays"
              :selected-id="graphics.selectedId"
              :target="videoEl"
              :frame-height="selected?.height ?? 0"
              :disabled="busy"
              @select="onSelectGraphic"
              @move="(id, pos) => graphics.update(id, pos)"
            />
            <TextOverlayLayer
              v-if="texts.overlays.length"
              :overlays="texts.overlays"
              :selected-id="texts.selectedId"
              :target="videoEl"
              :disabled="busy"
              @select="onSelectText"
              @move="(id, pos) => texts.update(id, pos)"
            />
            <CropOverlay
              v-if="crop"
              :model-value="crop"
              :disabled="busy"
              :target="videoEl"
              :aspect="cropAspectRatio"
              @update:model-value="onCropUpdate"
            />
          </div>

          <!-- Live-Werte: Gesamtdauer · Auswahl · Cursor · Restdauer -->
          <div class="live-row" :class="{ idle: !hasVideo }" :inert="!hasVideo">
            <div class="live-cell">
              <span class="live-label">{{ t('live.total') }}</span>
              <span class="live-value strong">{{ msLabel(duration) }}</span>
            </div>
            <div class="live-cell center">
              <span class="live-label">{{ t('live.selection') }}</span>
              <span class="live-value">{{ msLabel(selectionDuration) }}</span>
            </div>
            <div class="live-cell center">
              <span class="live-label">{{ t('live.cursor') }}</span>
              <span class="live-value">{{ msLabel(cursorFrameTime) }}</span>
            </div>
            <div class="live-cell right">
              <span class="live-label">{{ t('live.remaining') }}</span>
              <span class="live-value strong">{{ msLabel(remainingTime) }}</span>
            </div>
          </div>

          <!-- Cursor: aktuelle Wiedergabeposition als Anfang/Ende übernehmen -->
          <div class="cursor-row" :class="{ idle: !hasVideo }" :inert="!hasVideo">
            <span class="cursor-at">
              {{ t('player.cursorAt') }} <b>{{ formatTimeMs(cursorFrameTime) }}</b>
              <small v-if="fps > 0" class="cursor-frame">
                {{ t('player.frame', { n: frameIndex(currentTime, fps) }) }}
              </small>
            </span>
            <FrameSpinner
              :up-label="fps > 0 ? t('player.stepUp') : t('player.stepUpMs')"
              :down-label="fps > 0 ? t('player.stepDown') : t('player.stepDownMs')"
              :disabled="!objectUrl"
              @step="stepCursor"
            />
            <button class="btn tiny" type="button" @click="setStartHere">
              {{ t('player.setStart') }}
            </button>
            <button class="btn tiny" type="button" @click="setEndHere">
              {{ t('player.setEnd') }}
            </button>
          </div>

          <Timeline
            :class="{ idle: !hasVideo }"
            :inert="!hasVideo"
            :duration="duration"
            :start="startTime"
            :end="endTime"
            :current="currentTime"
            :used="listRangeBand"
            @update:start="store.setStart"
            @update:end="store.setEnd"
            @seek="seekTo"
            @grab="preview.holdForEdit()"
            @release="preview.rangeEdited"
          />

          <p v-if="listRangeBand" class="list-range-hint">
            <span class="list-range-swatch" aria-hidden="true"></span>
            {{
              t('listRange.hint', {
                from: formatTimeMs(listRangeBand.start),
                to: formatTimeMs(listRangeBand.end),
              })
            }}
          </p>
          <p v-if="editorSpeedText" class="list-range-hint">
            {{ t('listRange.speed', { factor: editorSpeedText }) }}
          </p>

          <!-- Vorschau nur des ausgewählten Bereichs (im Player oben, mit Overlays) -->
          <div class="preview-row" :class="{ idle: !hasVideo }" :inert="!hasVideo">
            <button
              class="btn tiny preview-play"
              :class="{ active: previewActive }"
              type="button"
              :disabled="!objectUrl || busy || !(endTime > startTime)"
              :aria-pressed="previewActive"
              @click="preview.toggle()"
            >
              {{ previewActive ? t('preview.stop') : t('preview.play') }}
            </button>
            <label class="check-row preview-loop">
              <input v-model="previewLoop" type="checkbox" />
              {{ t('preview.loop') }}
            </label>
          </div>

          <!-- Ergebnis-Status: das Ergebnis läuft im selben Player oben,
               kein zweites Vorschaufenster. Nur Hinweis + Download-Hinweis. -->
          <p v-if="showResult && !busy" class="result-status">
            {{ t('result.ready') }} {{ selected?.name }}
          </p>
          <p v-if="showResult && appleMobile && !busy" class="result-hint">
            {{ t('result.iosHint') }}
          </p>
        </div>

        <!-- RECHTS: Auswahl, Ausschnitte & Hintergrundmusik -->
        <div class="panel panel-right" :class="{ idle: !hasVideo }" :inert="!hasVideo">
          <!-- Auswahl: numerisch eingeben; Slider reagiert automatisch -->
          <section class="card">
            <h3 class="panel-title">{{ t('labels.selection') }}</h3>
            <div class="marks">
              <div class="time-card">
                <label class="time-label" for="start-text">{{ t('labels.start') }}</label>
                <div class="time-main">
                  <input
                    id="start-text"
                    v-model="startInput"
                    class="time-input start"
                    type="text"
                    inputmode="decimal"
                    :placeholder="t('time.placeholder')"
                    :aria-label="t('labels.start')"
                    @change="commitStart"
                    @keydown.enter.prevent="commitStart"
                  />
                  <div class="spinner" role="group">
                    <button
                      class="spin"
                      type="button"
                      :title="t('time.spinUp')"
                      :aria-label="`${t('labels.start')}: ${t('time.spinUp')}`"
                      @pointerdown.prevent="holdStart(() => nudgeStart(SPINNER_MS))"
                      @pointerup="holdStop"
                      @pointerleave="holdStop"
                      @pointercancel="holdStop"
                      @keydown.enter.prevent="nudgeStart(SPINNER_MS)"
                      @keydown.space.prevent="nudgeStart(SPINNER_MS)"
                    >
                      ▲
                    </button>
                    <button
                      class="spin"
                      type="button"
                      :title="t('time.spinDown')"
                      :aria-label="`${t('labels.start')}: ${t('time.spinDown')}`"
                      @pointerdown.prevent="holdStart(() => nudgeStart(-SPINNER_MS))"
                      @pointerup="holdStop"
                      @pointerleave="holdStop"
                      @pointercancel="holdStop"
                      @keydown.enter.prevent="nudgeStart(-SPINNER_MS)"
                      @keydown.space.prevent="nudgeStart(-SPINNER_MS)"
                    >
                      ▼
                    </button>
                  </div>
                  <button
                    class="btn tiny"
                    type="button"
                    :title="t('actions.toPlayhead')"
                    :aria-label="t('actions.toPlayhead')"
                    @click="setStartHere"
                  >
                    ⏱
                  </button>
                </div>
                <div class="ms-field">
                  <input
                    v-model.number="startMs"
                    class="time-input ms start"
                    type="number"
                    :min="0"
                    :max="maxMs"
                    step="1"
                    :aria-label="`${t('labels.start')} (ms)`"
                  />
                  <span class="ms-unit">{{ t('time.ms') }}</span>
                </div>
                <div class="nudges">
                  <button
                    v-for="d in nudges"
                    :key="`s${d}`"
                    class="btn tiny nudge"
                    :class="d < 0 ? 'neg' : 'pos'"
                    type="button"
                    @click="nudgeStart(d)"
                  >
                    {{ fmtNudge(d) }}
                  </button>
                </div>
              </div>

              <div class="time-card">
                <label class="time-label" for="end-text">{{ t('labels.end') }}</label>
                <div class="time-main">
                  <input
                    id="end-text"
                    v-model="endInput"
                    class="time-input end"
                    type="text"
                    inputmode="decimal"
                    :placeholder="t('time.placeholder')"
                    :aria-label="t('labels.end')"
                    @change="commitEnd"
                    @keydown.enter.prevent="commitEnd"
                  />
                  <div class="spinner" role="group">
                    <button
                      class="spin"
                      type="button"
                      :title="t('time.spinUp')"
                      :aria-label="`${t('labels.end')}: ${t('time.spinUp')}`"
                      @pointerdown.prevent="holdStart(() => nudgeEnd(SPINNER_MS))"
                      @pointerup="holdStop"
                      @pointerleave="holdStop"
                      @pointercancel="holdStop"
                      @keydown.enter.prevent="nudgeEnd(SPINNER_MS)"
                      @keydown.space.prevent="nudgeEnd(SPINNER_MS)"
                    >
                      ▲
                    </button>
                    <button
                      class="spin"
                      type="button"
                      :title="t('time.spinDown')"
                      :aria-label="`${t('labels.end')}: ${t('time.spinDown')}`"
                      @pointerdown.prevent="holdStart(() => nudgeEnd(-SPINNER_MS))"
                      @pointerup="holdStop"
                      @pointerleave="holdStop"
                      @pointercancel="holdStop"
                      @keydown.enter.prevent="nudgeEnd(-SPINNER_MS)"
                      @keydown.space.prevent="nudgeEnd(-SPINNER_MS)"
                    >
                      ▼
                    </button>
                  </div>
                  <button
                    class="btn tiny"
                    type="button"
                    :title="t('actions.toPlayhead')"
                    :aria-label="t('actions.toPlayhead')"
                    @click="setEndHere"
                  >
                    ⏱
                  </button>
                </div>
                <div class="ms-field">
                  <input
                    v-model.number="endMs"
                    class="time-input ms end"
                    type="number"
                    :min="0"
                    :max="maxMs"
                    step="1"
                    :aria-label="`${t('labels.end')} (ms)`"
                  />
                  <span class="ms-unit">{{ t('time.ms') }}</span>
                </div>
                <div class="nudges">
                  <button
                    v-for="d in nudges"
                    :key="`e${d}`"
                    class="btn tiny nudge"
                    :class="d < 0 ? 'neg' : 'pos'"
                    type="button"
                    @click="nudgeEnd(d)"
                  >
                    {{ fmtNudge(d) }}
                  </button>
                </div>
              </div>

              <div class="sel">
                <span>
                  {{ t('labels.selection') }}: <b>{{ formatTimeMs(selectionDuration) }}</b>
                  <span class="sel-total"> / {{ formatTimeMs(duration) }}</span>
                </span>
                <span v-if="canAddSegment" class="sel-valid">{{ t('time.valid') }}</span>
                <span v-else-if="hasVideo" class="sel-invalid">{{ t('time.invalid') }}</span>
                <button
                  class="btn tiny ghost"
                  type="button"
                  :disabled="!canReset"
                  :title="t('time.reset')"
                  @click="resetSelection"
                >
                  ↺ {{ t('time.reset') }}
                </button>
              </div>
            </div>
          </section>

          <!-- Ausschnitt-Liste: aktuelle Auswahl festhalten, mehrere möglich -->
          <section class="card segments">
            <div class="card-head">
              <h3 class="panel-title">{{ t('segments.title') }}</h3>
              <span v-if="segments.length" class="count">{{ segments.length }}</span>
            </div>

            <button
              class="btn block add"
              type="button"
              :disabled="!canAddSegment"
              @click="store.addSegment()"
            >
              {{ t('segments.add') }}
            </button>

            <div class="field-row">
              <span class="field-label">{{ t('anim.menu') }}</span>
              <DropdownMenu :label="t(currentAnimLabel)">
                <template #default="{ close }">
                  <button
                    v-for="a in animations"
                    :key="a.id"
                    class="menu-option"
                    :class="{ active: animation === a.id }"
                    type="button"
                    role="menuitemradio"
                    :aria-checked="animation === a.id"
                    @click="pickAnimation(a.id, close)"
                  >
                    <span class="menu-check">{{ animation === a.id ? '✓' : '' }}</span>
                    <span class="menu-text">
                      <b>{{ t(a.labelKey) }}</b>
                    </span>
                  </button>
                </template>
              </DropdownMenu>
            </div>

            <!-- Übergangsdauer (nur relevant, wenn ein Übergang gewählt ist) -->
            <div class="field-col" :class="{ disabled: animation === 'none' }">
              <div class="field-row">
                <label for="anim-duration" class="field-label">{{ t('anim.duration') }}</label>
                <span class="field-value">{{ animDuration }} s</span>
              </div>
              <RangeSpinner
                id="anim-duration"
                :reset="DEFAULT_ANIM_DURATION"
                class="range"
                :min="MIN_DURATION"
                :max="MAX_DURATION"
                step="1"
                :disabled="animation === 'none'"
                :aria-label="t('anim.duration')"
                :value="animDuration"
                @input="animDuration = Number(($event.target as HTMLInputElement).value)"
              />
              <p class="field-hint">{{ t('anim.durationHint') }}</p>
            </div>

            <TransitionGroup tag="ul" :name="transitionName" class="segments-list">
              <li v-for="(seg, i) in segments" :key="`${seg.start}-${seg.end}`" class="segment-row">
                <span class="segment-index">{{ i + 1 }}</span>
                <span class="segment-time">
                  {{ formatTimeMs(seg.start) }} – {{ formatTimeMs(seg.end) }}
                  <small>({{ formatTimeMs(Math.max(0, seg.end - seg.start)) }})</small>
                </span>
                <button
                  class="btn tiny remove"
                  type="button"
                  :aria-label="t('segments.remove')"
                  :title="t('segments.remove')"
                  @click="store.removeSegment(i)"
                >
                  ✕
                </button>
              </li>
            </TransitionGroup>
            <p v-if="!segments.length" class="segments-empty">{{ t('segments.empty') }}</p>

            <p class="segments-hint">{{ t('segments.hint') }}</p>
          </section>

          <!-- Tempo des ganzen Videos (eigenständig) -->
          <SpeedPanel
            v-model:step="videoSpeedStep"
            :duration="videoLength"
            :can-apply="canChangeSpeed"
            :busy="busy"
            :applying="activeJob === 'speed'"
            :progress-label="`${statusLabel} ${progress}%`"
            :done="speedDoneId !== null && speedDoneId === selected?.id"
            @apply="onApplySpeed"
          />

          <!-- KI: Sprache erkennen, Untertitel, Schnittvorschläge -->
          <AiPanel
            :item-id="selected?.id ?? null"
            :media-id="selected?.mediaId ?? null"
            :ready="selected?.status === 'ready'"
            :has-audio="selected?.hasAudio ?? false"
            :busy="busy"
            @seek="seekTo"
          />

          <!-- Text / Untertitel einblenden -->
          <TextPanel
            :duration="duration"
            :current-time="currentTime"
            :busy="busy"
            :burning="activeJob === 'text'"
            :progress-label="`${statusLabel} ${progress}%`"
            :can-burn="selected?.status === 'ready' && !!selected?.mediaId"
            :graphic-count="graphics.overlays.length"
            :graphics-invalid="!graphicsValid"
            :fps="fps"
            @add="onAddText"
            @seek="seekTo"
            @scrub="scrubTo"
            @burn="onBurnText"
          />

          <!-- Formen, Linien, Symbole, Emojis einblenden -->
          <GraphicPanel
            :duration="duration"
            :current-time="currentTime"
            :busy="busy"
            :burning="activeJob === 'text'"
            :progress-label="`${statusLabel} ${progress}%`"
            :can-burn="selected?.status === 'ready' && !!selected?.mediaId"
            :text-count="texts.overlays.length"
            :texts-valid="textsValid"
            :fps="fps"
            @add="onAddGraphic"
            @seek="seekTo"
            @scrub="scrubTo"
            @burn="onBurnText"
          />

          <!-- Ton am Anfang/Ende ein- und ausblenden -->
          <AudioFadePanel :busy="busy" :has-audio="selected ? selected.hasAudio : null" />

          <!-- Hintergrundmusik über das gesamte Ergebnis -->
          <section class="card segments music">
            <div class="card-head">
              <h3 class="panel-title">{{ t('music.title') }}</h3>
            </div>

            <label class="btn block add" :class="{ disabled: busy }">
              <input
                type="file"
                accept="audio/*,video/*"
                class="sr-only"
                :disabled="busy"
                @change="onMusicInput"
              />
              {{ music ? t('music.replace') : t('music.add') }}
            </label>

            <template v-if="music">
              <div class="segment-row">
                <span class="segment-time music-name" :title="music.file.name">
                  ♪ {{ music.file.name }}
                </span>
                <span
                  v-if="musicDuration > 0"
                  class="music-duration"
                  data-test="music-duration"
                  :title="t('music.duration')"
                >
                  {{ formatClockDuration(musicDuration) }}
                </span>
                <button
                  class="btn tiny remove"
                  type="button"
                  :disabled="busy"
                  :aria-label="t('music.remove')"
                  :title="t('music.remove')"
                  @click="store.clearMusic()"
                >
                  ✕
                </button>
              </div>

              <div class="field-col">
                <div class="field-row">
                  <label for="music-volume" class="field-label">{{ t('music.volume') }}</label>
                  <span class="field-value">{{ Math.round(music.volume * 100) }} %</span>
                </div>
                <RangeSpinner
                  id="music-volume"
                  :reset="Math.round(DEFAULT_MUSIC_VOLUME * 100)"
                  class="range"
                  min="0"
                  max="100"
                  step="5"
                  :value="Math.round(music.volume * 100)"
                  :disabled="busy"
                  @input="
                    store.updateMusic({
                      volume: Number(($event.target as HTMLInputElement).value) / 100,
                    })
                  "
                />
              </div>

              <div class="field-col">
                <div class="field-row">
                  <label for="music-original" class="field-label">{{ t('music.original') }}</label>
                  <span class="field-value">{{ Math.round(music.originalVolume * 100) }} %</span>
                </div>
                <RangeSpinner
                  id="music-original"
                  :reset="100"
                  class="range"
                  min="0"
                  max="100"
                  step="5"
                  :value="Math.round(music.originalVolume * 100)"
                  :disabled="busy"
                  @input="
                    store.updateMusic({
                      originalVolume: Number(($event.target as HTMLInputElement).value) / 100,
                    })
                  "
                />
              </div>

              <label class="check-row">
                <input
                  type="checkbox"
                  :checked="music.fade"
                  :disabled="busy"
                  @change="store.updateMusic({ fade: ($event.target as HTMLInputElement).checked })"
                />
                <span>{{ t('music.fade') }}</span>
              </label>
              <label class="check-row">
                <input
                  type="checkbox"
                  :checked="music.loop"
                  :disabled="busy"
                  @change="store.updateMusic({ loop: ($event.target as HTMLInputElement).checked })"
                />
                <span>{{ t('music.loop') }}</span>
              </label>
            </template>
            <p v-else class="segments-empty">{{ t('music.empty') }}</p>

            <p class="segments-hint">{{ t('music.hint') }}</p>
          </section>
        </div>
      </div>
    </div>

    <MergePreviewDialog
      :src="mergePreviewUrl"
      :clips="mergePreviewClips"
      :kind="previewKind"
      :merge-disabled="(previewKind === 'cut' ? !canCut : !canMerge) || busy"
      @close="closeMergePreview"
      @merge="previewKind === 'cut' ? onExport() : onMerge()"
    />
    <SendToEditorDialog :file="sendFile" @close="sendFile = null" @sent="onSentToEditor" />
  </section>
</template>

<style scoped>
.trimmer {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* Dropzone */
.dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  max-width: 680px;
  margin: 0 auto;
  padding: 56px 24px;
  border: 2px dashed var(--ds-border-strong);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-surface-2);
  cursor: pointer;
  text-align: center;
  transition:
    border-color var(--ds-duration) var(--ds-ease),
    background var(--ds-duration) var(--ds-ease);
}
/* Ablagefläche an Stelle des Players (noch kein Video) */
.dropzone.player-empty {
  max-width: none;
  min-height: 280px;
  line-height: var(--ds-leading, 1.5);
}
/* Ohne Video gesperrte Bereiche (zusätzlich `inert`) */
.idle {
  opacity: 0.5;
}
.dropzone.over {
  border-color: var(--ds-accent);
  background: var(--ds-accent-soft);
}
.dz-icon {
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--ds-accent);
  color: var(--ds-on-accent);
  font-size: var(--ds-text-xl);
}
.dz-title {
  font-weight: var(--ds-weight-semibold);
  font-size: var(--ds-text-lg);
}
.dz-hint {
  color: var(--ds-text-2);
  font-size: var(--ds-text-md);
}

/* Editor */
.editor {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* 3-Spalten-Layout: links „Meine Videos", Mitte der Canvas mit Werkzeugleiste,
   rechts Auswahl/Ausschnitte/Musik. Mittelbreit: rechte Sidebar unter den
   Canvas. Schmal: gestapelt, Canvas zuerst. */
.editor-grid {
  display: grid;
  gap: 16px;
  grid-template-columns: 1fr;
  grid-template-areas:
    'canvas'
    'left'
    'right';
}
.panel-left {
  grid-area: left;
}
.panel-right {
  grid-area: right;
}
.canvas {
  grid-area: canvas;
}
.panel,
.canvas {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
@media (min-width: 900px) {
  .editor-grid {
    grid-template-columns: minmax(240px, 300px) minmax(0, 1fr);
    grid-template-areas:
      'left canvas'
      'left right';
    align-items: start;
  }
}
@media (min-width: 1100px) {
  .editor-grid {
    grid-template-columns: minmax(220px, 270px) minmax(0, 1fr) minmax(220px, 270px);
    grid-template-areas: 'left canvas right';
  }
}
/* Breit und hoch genug: Der Editor (Mitte) bleibt beim Scrollen der Seitenleisten
   stehen – direkt unter der fixierten Website-Navigation (--site-nav-offset, siehe
   useSiteNavOffset). Das Video wird so begrenzt, dass der ganze Editor in das
   Fenster passt. */
@media (min-width: 1100px) and (min-height: 640px) {
  .canvas {
    position: sticky;
    top: calc(var(--site-nav-offset, 0px) + 12px);
    /* Menüs der Werkzeugleiste über den Seitenleisten halten. */
    z-index: 2;
  }
  .player {
    max-height: max(180px, min(52vh, calc(100dvh - var(--site-nav-offset, 0px) - 340px)));
  }
}

/* Werkzeugleiste oben am Canvas */
.canvas-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.toolbar-menus {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.canvas-toolbar .export {
  margin-left: auto;
  align-self: stretch;
  padding: 10px 20px;
}

/* Optionen im Menü (Aktion/Modus) */
.menu-heading {
  padding: 8px 10px 4px;
  border-top: 1px solid var(--ds-border);
  margin-top: 4px;
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ds-text-2);
}
.menu-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 9px 8px;
  border: none;
  border-radius: var(--ds-radius-md);
  background: transparent;
  color: var(--ds-text);
  text-align: left;
  cursor: pointer;
}
.menu-option:hover {
  background: var(--ds-accent-soft);
}
.menu-option.active {
  background: var(--ds-accent-soft);
}
.menu-option:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.menu-check {
  width: 14px;
  flex: none;
  color: var(--ds-text);
  font-weight: var(--ds-weight-bold);
}
.menu-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.menu-text small {
  color: var(--ds-text-2);
  font-size: var(--ds-text-xs);
}

/* Karten-Container in den Panels */
.card {
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  padding: 12px;
  background: var(--ds-surface-1);
}
.panel-title {
  margin: 0 0 10px;
  font-size: var(--ds-text-sm);
  color: var(--ds-text-2);
}

.filebar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.fileinfo {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.filename {
  font-size: var(--ds-text-md);
  color: var(--ds-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.filesize {
  flex: none;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
  font-variant-numeric: tabular-nums;
  padding: 2px 7px;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-full);
}
.filebar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.history {
  display: flex;
  gap: 4px;
}
.history .btn.tiny {
  font-size: var(--ds-text-lg);
  line-height: 1;
  padding: 6px 10px;
}

.video-wrap {
  position: relative;
  /* Video ist ein Replaced Element mit Default-`display:inline` -> ohne
     `block` bliebe ein paar Pixel „Whitespace-below“, wodurch der Crop-
     Overlay (absolut, inset:0) nicht exakt auf dem sichtbaren Bild läge. */
  display: block;
  line-height: 0;
}
.player {
  display: block;
  width: 100%;
  max-height: 52vh;
  border-radius: var(--ds-radius-md);
  background: #000;
}

.crop-toggle.active {
  border-color: var(--ds-accent);
  color: var(--ds-text);
  background: var(--ds-accent-soft);
}
.crop-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
}
.crop-size {
  font-variant-numeric: tabular-nums;
}
.crop-size b {
  color: var(--ds-text);
}
.crop-hint {
  flex: 1;
  min-width: 160px;
}
.crop-aspects {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  width: 100%;
}
.crop-aspects-label {
  margin-right: 2px;
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ds-text-3);
}
.btn.tiny.crop-aspect {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--ds-text-xs);
  font-variant-numeric: tabular-nums;
}
.btn.tiny.crop-aspect.active {
  border-color: var(--ds-accent);
  color: var(--ds-text);
  background: var(--ds-accent-soft);
}
.crop-aspect-icon {
  flex: none;
  border: 1.5px solid currentColor;
  border-radius: 2px;
  opacity: 0.75;
}

.marks {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
/* Eine Zeitkarte (Start bzw. Ende): Textfeld, ms-Feld, Nudges */
.time-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
}
.time-label {
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ds-text-2);
}
.time-main {
  display: flex;
  align-items: center;
  gap: 6px;
}
.time-input {
  flex: 1;
  min-width: 0;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid var(--ds-border-strong);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  font-size: var(--ds-text-lg);
  font-weight: var(--ds-weight-bold);
  font-family: var(--ds-font-mono);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.time-input.ms {
  flex: none;
  width: 110px;
  font-size: var(--ds-text-md);
  text-align: right;
}
.time-input:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
  border-color: var(--ds-accent);
}
/* ▲▼-Spinner am Zeitfeld (schrittweises Setzen der Position) */
.spinner {
  display: flex;
  flex-direction: column;
  flex: none;
}
.spin {
  width: 26px;
  height: 17px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1px solid var(--ds-border-strong);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  cursor: pointer;
  font-size: 9px;
  line-height: 1;
}
.spin:first-child {
  border-radius: var(--ds-radius-sm) var(--ds-radius-sm) 0 0;
  border-bottom: none;
}
.spin:last-child {
  border-radius: 0 0 var(--ds-radius-sm) var(--ds-radius-sm);
}
.spin:hover {
  border-color: var(--ds-accent);
  color: var(--ds-text);
}
.spin:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.ms-field {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ms-unit {
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
}
.nudges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.btn.tiny.nudge {
  padding: 4px 6px;
  font-size: 11px;
  font-family: var(--ds-font-mono);
  font-variant-numeric: tabular-nums;
}
/* Rückwärts leicht rot, vorwärts leicht grün getönt. Die Schrift bleibt
   --ds-text (Kontrast ≥ 9:1 auf beiden Tönungen, hell wie dunkel). */
.btn.tiny.nudge.neg {
  background: color-mix(in srgb, var(--ds-danger) 16%, var(--ds-surface-2));
  border-color: color-mix(in srgb, var(--ds-danger) 45%, var(--ds-border-strong));
}
.btn.tiny.nudge.pos {
  background: color-mix(in srgb, var(--ds-success) 16%, var(--ds-surface-2));
  border-color: color-mix(in srgb, var(--ds-success) 45%, var(--ds-border-strong));
}
.btn.tiny.nudge.neg:hover {
  border-color: var(--ds-danger);
}
.btn.tiny.nudge.pos:hover {
  border-color: var(--ds-success);
}
.sel {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--ds-text-sm);
  color: var(--ds-text-2);
  font-variant-numeric: tabular-nums;
  padding-top: 2px;
}
.sel b {
  color: var(--ds-text);
  font-family: var(--ds-font-mono);
}
.sel-total {
  color: var(--ds-text-2);
}
.sel-valid {
  color: var(--ds-success);
  font-weight: var(--ds-weight-semibold);
}
.sel-invalid {
  color: var(--ds-danger);
  font-weight: var(--ds-weight-semibold);
}
.sel .btn {
  margin-left: auto;
}
.btn.tiny {
  padding: 6px 9px;
  font-size: var(--ds-text-md);
  line-height: 1;
}

/* Hinweis zum Bereich aus der Liste (Farbe wie die Leiste in der Timeline) */
.list-range-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin: 8px 0 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
  font-variant-numeric: tabular-nums;
}
.list-range-swatch {
  flex: none;
  width: 18px;
  height: 4px;
  border-radius: var(--ds-radius-full);
  background: var(--ds-success);
}

/* Auswahl-Vorschau unter der Timeline */
.preview-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-top: 10px;
}
.btn.tiny.preview-play {
  min-width: 13em;
}
.btn.tiny.preview-play.active {
  background: var(--ds-accent);
  border-color: var(--ds-accent);
  color: var(--ds-on-accent);
}
.preview-loop {
  align-items: center;
  font-size: var(--ds-text-sm);
}
.preview-loop input {
  margin-top: 0;
}

/* Live-Zeile unter dem Player */
.live-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  font-family: var(--ds-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--ds-text-xs);
  font-weight: var(--ds-weight-bold);
}
.live-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.live-cell.center {
  text-align: center;
}
.live-cell.right {
  text-align: right;
}
.live-label {
  font-family: inherit;
  font-size: 10px;
  font-weight: var(--ds-weight-semibold);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ds-text-2);
}
.live-value {
  color: var(--ds-text-2);
  white-space: nowrap;
}
.live-value.strong {
  color: var(--ds-text);
}
@media (max-width: 640px) {
  .live-row {
    flex-wrap: wrap;
  }
  .live-cell {
    flex: 1 1 45%;
  }
}

/* Cursor-Zeile: Position als Anfang/Ende übernehmen */
.cursor-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 8px;
  font-size: var(--ds-text-sm);
  color: var(--ds-text-2);
}
.cursor-at b {
  color: var(--ds-text);
  font-family: var(--ds-font-mono);
  font-variant-numeric: tabular-nums;
}
.cursor-frame {
  margin-left: 4px;
  font-size: var(--ds-text-xs);
  font-variant-numeric: tabular-nums;
}

/* Ausschnitt-Liste */
.segments {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.card-head .panel-title {
  margin: 0;
}
.count {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--ds-radius-full);
  background: var(--ds-accent);
  color: var(--ds-on-accent);
  font-size: var(--ds-text-xs);
  font-weight: var(--ds-weight-semibold);
  font-variant-numeric: tabular-nums;
}
/* Volle-Breite-Button (z. B. Ausschnitt hinzufügen) */
.btn.block {
  width: 100%;
  text-align: center;
  border-color: var(--ds-accent);
  color: var(--ds-text);
  font-weight: var(--ds-weight-semibold);
}
.btn.block:hover:not(:disabled) {
  background: var(--ds-accent-soft);
}
/* Beschriftete Steuerzeile (Label links, Bedienelement rechts) */
.field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.field-label {
  font-size: var(--ds-text-sm);
  color: var(--ds-text-2);
}
.field-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field-col.disabled {
  opacity: 0.5;
}
.field-value {
  font-size: var(--ds-text-sm);
  font-weight: var(--ds-weight-semibold);
  font-variant-numeric: tabular-nums;
}
.field-hint {
  margin: 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
}
.range {
  width: 100%;
  accent-color: var(--ds-accent);
  cursor: pointer;
}
.range:disabled {
  cursor: not-allowed;
}
.segments-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  position: relative;
}
.segment-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
}
.segment-index {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--ds-accent);
  color: var(--ds-on-accent);
  font-size: var(--ds-text-xs);
  font-weight: var(--ds-weight-semibold);
  flex: none;
}
.segment-time {
  flex: 1;
  font-size: var(--ds-text-md);
  font-variant-numeric: tabular-nums;
}
.segment-time small {
  color: var(--ds-text-2);
}
.btn.tiny.remove {
  padding: 4px 8px;
  line-height: 1;
}
.btn.block.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
label.btn.block {
  display: block;
}
.segment-row.main {
  border-style: dashed;
}
.check-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--ds-text-md);
  cursor: pointer;
}
.check-row input {
  margin-top: 3px;
  accent-color: var(--ds-accent);
}
.music-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.music-duration {
  flex: none;
  font-size: var(--ds-text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--ds-text-2);
}
.check-row small {
  display: block;
  color: var(--ds-text-2);
  font-size: var(--ds-text-xs);
}
.segments-empty {
  margin: 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
}

/* Übergänge der Listenzeilen – Stil je nach Menüauswahl (anim-*).
   Gemeinsames Timing + Layout, danach der Effekt pro Preset. */
.anim-fade-enter-active,
.anim-fade-leave-active,
.anim-slide-enter-active,
.anim-slide-leave-active,
.anim-scale-enter-active,
.anim-scale-leave-active,
.anim-flip-enter-active,
.anim-flip-leave-active {
  transition:
    opacity 0.28s ease,
    transform 0.28s ease;
}
/* Entfernte Zeile aus dem Fluss nehmen, damit die übrigen sanft nachrücken. */
.anim-fade-leave-active,
.anim-slide-leave-active,
.anim-scale-leave-active,
.anim-flip-leave-active {
  position: absolute;
  left: 0;
  right: 0;
}
.anim-fade-move,
.anim-slide-move,
.anim-scale-move,
.anim-flip-move {
  transition: transform 0.28s ease;
}
/* Effekte je Preset */
.anim-fade-enter-from,
.anim-fade-leave-to {
  opacity: 0;
}
.anim-slide-enter-from,
.anim-slide-leave-to {
  opacity: 0;
  transform: translateX(-18px);
}
.anim-scale-enter-from,
.anim-scale-leave-to {
  opacity: 0;
  transform: scale(0.9);
}
.anim-flip-enter-from,
.anim-flip-leave-to {
  opacity: 0;
  transform: perspective(400px) rotateX(-80deg);
}

.segments-hint {
  margin: 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
}
.segments-hint.warn {
  color: var(--ds-danger);
}
/* Datei-Auswahl als Button (Leiste oben). */
label.btn {
  display: inline-flex;
  align-items: center;
}

/* Buttons */
.btn {
  appearance: none;
  border: 1px solid var(--ds-border-strong);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  padding: 9px 14px;
  border-radius: var(--ds-radius-md);
  font-size: var(--ds-text-md);
  cursor: pointer;
  transition:
    background var(--ds-duration) var(--ds-ease),
    border-color var(--ds-duration) var(--ds-ease),
    opacity var(--ds-duration) var(--ds-ease);
}
.btn:hover {
  border-color: var(--ds-accent);
}
.btn.ghost {
  background: transparent;
}
.btn.ghost.danger {
  color: var(--ds-danger);
}
.btn.ghost.danger:hover {
  border-color: var(--ds-danger);
  background: color-mix(in srgb, var(--ds-danger) 10%, transparent);
}
.btn.primary {
  background: var(--ds-accent);
  border-color: var(--ds-accent);
  color: var(--ds-on-accent);
  font-weight: var(--ds-weight-semibold);
}
.btn.primary:hover:not(:disabled) {
  background: var(--ds-accent-hover);
  border-color: var(--ds-accent-hover);
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.export {
  align-self: stretch;
  padding: 12px;
}
a.btn {
  text-decoration: none;
  text-align: center;
  display: inline-block;
}

/* Progress */
.progress {
  height: 8px;
  border-radius: var(--ds-radius-sm);
  background: var(--ds-surface-3);
  overflow: hidden;
}
.bar {
  height: 100%;
  background: var(--ds-accent);
  transition: width 0.2s;
}

.error {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--ds-radius-md);
  background: color-mix(in srgb, var(--ds-danger) 10%, transparent);
  color: var(--ds-danger);
  font-size: var(--ds-text-md);
}

.reencode-note {
  margin: -4px 0 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
}

/* Auf schmalen Displays Export-Button in der Werkzeugleiste voll breit. */
@media (max-width: 600px) {
  .toolbar-menus {
    width: 100%;
  }
  .toolbar-menus .dropdown {
    flex: 1;
  }
  .canvas-toolbar .export {
    width: 100%;
    margin-left: 0;
  }
}

.upload-detail {
  margin: -4px 0 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.cancel {
  align-self: center;
}

.result {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.result-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.result-actions .btn {
  flex: 1 1 auto;
}
.result-actions .btn.primary {
  flex: 2 1 240px;
}
.result-title {
  font-weight: var(--ds-weight-semibold);
  margin: 0;
}
.action-buttons {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.result-status {
  margin: 8px 0 0;
  font-size: var(--ds-text-sm);
  font-weight: var(--ds-weight-semibold);
}
.result-hint {
  margin: 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-text-2);
}

@media (prefers-reduced-motion: reduce) {
  .bar {
    transition: none;
  }
  .anim-fade-enter-active,
  .anim-fade-leave-active,
  .anim-fade-move,
  .anim-slide-enter-active,
  .anim-slide-leave-active,
  .anim-slide-move,
  .anim-scale-enter-active,
  .anim-scale-leave-active,
  .anim-scale-move,
  .anim-flip-enter-active,
  .anim-flip-leave-active,
  .anim-flip-move {
    transition: none;
  }
}
</style>
