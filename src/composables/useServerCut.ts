import { localizeError } from '@/lib/errorText'
import { ref } from 'vue'
import type { TrimMode } from '@/lib/ffmpegCommand'
import type { CutOperation, CropRect } from '@/stores/videoEditor'
import { API_BASE } from '@/lib/apiBase'
import { fallbackErrorMessage, retryAfterOf } from '@/lib/httpError'
import { fetchMediaFile, fetchMediaInfo, MEDIA_UNSUPPORTED, type MediaView } from '@/lib/mediaApi'
import { animSpeedOf, needsAnimations2, type TextOverlayData } from '@/lib/textOverlay'
import { hasMotion, type ServerGraphic } from '@/lib/graphicOverlay'
import type { AudioFadeInput } from '@/lib/audioFade'

/** Fehler-Kennung für einen vom Nutzer abgebrochenen Vorgang. */
export const CUT_CANCELLED = 'CUT_CANCELLED'
/**
 * Fehler-Kennung: Ein Bildausschnitt wurde angefordert, aber das Backend hat
 * ihn nicht bestätigt (veralteter Server ohne Crop-Unterstützung). Der Job
 * wird dann abgebrochen, statt stillschweigend ungeschnitten zu liefern.
 */
export const CROP_UNSUPPORTED = 'CROP_UNSUPPORTED'

/**
 * Fehler-Kennung: Videos sollten angehängt werden, aber das Backend hat das
 * Zusammenfügen nicht bestätigt (veralteter Server).
 */
export const APPEND_UNSUPPORTED = 'APPEND_UNSUPPORTED'

/**
 * Fehler-Kennung: Ein anderes Seitenverhältnis wurde angefordert, aber das
 * Backend hat es nicht bestätigt (veralteter Server).
 */
export const FORMAT_UNSUPPORTED = 'FORMAT_UNSUPPORTED'

/** Fehler-Kennung: Hintergrundmusik verlangt, aber vom Backend nicht bestätigt. */
export const MUSIC_UNSUPPORTED = 'MUSIC_UNSUPPORTED'

/** Fehler-Kennung: Ton ein-/ausblenden verlangt, aber vom Backend nicht bestätigt. */
export const AUDIO_FADE_UNSUPPORTED = 'AUDIO_FADE_UNSUPPORTED'

/** Fehler-Kennung: Tempo eines einzelnen Videos verlangt, aber vom Backend nicht bestätigt. */
export const SPEED_UNSUPPORTED = 'SPEED_UNSUPPORTED'
/** Stumm schalten verlangt, vom (veralteten) Backend aber nicht bestätigt. */
export const MUTE_UNSUPPORTED = 'MUTE_UNSUPPORTED'

/** Fehler-Kennung: Vorschau des Zusammenfügens verlangt, aber vom Backend nicht bestätigt. */
export const PREVIEW_UNSUPPORTED = 'PREVIEW_UNSUPPORTED'

/** Fehler-Kennung: Text einbrennen verlangt, aber das Backend kennt es nicht (veraltet). */
export const TEXT_UNSUPPORTED = 'TEXT_UNSUPPORTED'
/** Fehler-Kennung: Backend kann noch keine Grafiken (Formen/Emojis) einbrennen. */
export const GRAPHICS_UNSUPPORTED = 'GRAPHICS_UNSUPPORTED'
/** Backend kennt „Aufploppen“/Dauer-Animationen von Grafiken noch nicht. */
export const GRAPHIC_MOTION_UNSUPPORTED = 'GRAPHIC_MOTION_UNSUPPORTED'
/** Backend kennt das Tempo von Animationen (Texte/Grafiken) noch nicht. */
export const ANIM_SPEED_UNSUPPORTED = 'ANIM_SPEED_UNSUPPORTED'
/** Backend kennt die erweiterten Animationen (neue Arten, Tempo unter 0,25×) noch nicht. */
export const ANIMATIONS_UNSUPPORTED = 'ANIMATIONS_UNSUPPORTED'

/** Antwort von POST /api/cut. `crop`/`append` fehlen bei alten Backends. */
export interface JobStartResponse {
  jobId: string
  crop?: boolean
  /** Anzahl der vom Server übernommenen angehängten Videos. */
  append?: number
  /** Hat der Server Kürzung/Position der angehängten Videos übernommen? */
  appendTrim?: boolean
  /** Kennt der Server Einfügestellen zwischen den Ausschnitten (`slot`)? */
  appendSlots?: boolean
  /** Hat der Server die Lautstärke-Angleichung übernommen? */
  normalizeAudio?: boolean
  /** Kennt der Server Seitenverhältnis/Füllmodus (`outputAspect`/`outputFill`)? */
  outputFormat?: boolean
  /** Hat der Server die Hintergrundmusik übernommen? */
  music?: boolean
  /** Hat der Server die Übergänge je Nahtstelle übernommen? */
  seamTransitions?: boolean
  /** Hat der Server das Ein-/Ausblenden des Tons übernommen? */
  audioFade?: boolean
  /** Wird das Ergebnis in der Video-Bibliothek gespeichert? */
  storeResult?: boolean
  /** Wird eine kleine Vorschau statt des endgültigen Ergebnisses erzeugt? */
  preview?: boolean
  /** Kennt der Server Standbilder am Clip-Ende (`hold`/`mainHold`)? */
  mergeHold?: boolean
  /** Kennt der Server die Geschwindigkeit je Clip (`speed`/`mainSpeed`)? */
  clipSpeed?: boolean
  /** Hat der Server das Tempo eines einzelnen Videos (`speed`) übernommen? */
  videoSpeed?: boolean
  /** Hat der Server „stumm" (`mute` bzw. `appendMeta[].mute`) übernommen? */
  mute?: boolean
}

/**
 * Liest die Antwort des Job-Starts. Wirft bei fehlender jobId.
 * Exportiert, damit die Auswertung ohne XHR testbar ist.
 */
export function parseJobStart(text: string): JobStartResponse {
  type Raw = {
    jobId?: unknown
    crop?: unknown
    append?: unknown
    appendTrim?: unknown
    appendSlots?: unknown
    normalizeAudio?: unknown
    outputFormat?: unknown
    music?: unknown
    seamTransitions?: unknown
    audioFade?: unknown
    storeResult?: unknown
    preview?: unknown
    mergeHold?: unknown
    clipSpeed?: unknown
    videoSpeed?: unknown
    mute?: unknown
  }
  let data: Raw
  try {
    data = JSON.parse(text) as Raw
  } catch {
    throw new Error(localizeError('Ungültige Serverantwort.'))
  }
  if (typeof data.jobId !== 'string' || !data.jobId) {
    throw new Error(localizeError('Ungültige Serverantwort (keine jobId).'))
  }
  const append = typeof data.append === 'number' && data.append > 0 ? data.append : 0
  return {
    jobId: data.jobId,
    crop: data.crop === true,
    append,
    appendTrim: data.appendTrim === true,
    appendSlots: data.appendSlots === true,
    normalizeAudio: data.normalizeAudio === true,
    outputFormat: data.outputFormat === true,
    music: data.music === true,
    seamTransitions: data.seamTransitions === true,
    audioFade: data.audioFade === true,
    storeResult: data.storeResult === true,
    preview: data.preview === true,
    mergeHold: data.mergeHold === true,
    clipSpeed: data.clipSpeed === true,
    videoSpeed: data.videoSpeed === true,
    mute: data.mute === true,
  }
}

interface JobEvent {
  state: 'processing' | 'done' | 'error'
  progress: number
  error: string | null
  /** Bibliotheks-ID des Ergebnisses (nur mit `storeResult`). */
  mediaId?: string
}

/** Aktuelle Phase für die UI: Upload der Datei oder serverseitige Verarbeitung. */
export type CutPhase = 'idle' | 'upload' | 'process'

// Singleton-Zustand, damit die UI den Fortschritt beobachten kann.
const isProcessing = ref(false)
const progress = ref(0)
const phase = ref<CutPhase>('idle')
// Upload-Statistik (nur während phase === 'upload' aussagekräftig).
const uploadedBytes = ref(0)
const totalBytes = ref(0)
const bytesPerSec = ref(0)

// Handles auf den aktuell laufenden Vorgang (für "Abbrechen").
let currentXhr: XMLHttpRequest | null = null
let currentSource: EventSource | null = null
let currentJobId: string | null = null
let rejectActive: ((reason: Error) => void) | null = null

async function readError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string }
    return data.error ?? fallbackErrorMessage(res.status, retryAfterOf(res))
  } catch {
    return fallbackErrorMessage(res.status, retryAfterOf(res))
  }
}

/**
 * Lädt die Datei per XHR hoch (im Gegensatz zu fetch liefert XHR echten
 * Upload-Fortschritt) und legt den Job an. Gibt die Job-Antwort zurück.
 */
function uploadForJob(
  form: FormData,
  onProgress: (loaded: number, total: number) => void,
): Promise<JobStartResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    currentXhr = xhr
    rejectActive = reject
    const cleanup = () => {
      if (currentXhr === xhr) currentXhr = null
      if (rejectActive === reject) rejectActive = null
    }
    xhr.open('POST', `${API_BASE}/api/cut`)

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded, e.total)
    }

    xhr.onload = () => {
      cleanup()
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(parseJobStart(xhr.responseText))
        } catch (err) {
          reject(err instanceof Error ? err : new Error(localizeError('Ungültige Serverantwort.')))
        }
      } else {
        let msg = fallbackErrorMessage(xhr.status, xhr.getResponseHeader?.('Retry-After'))
        try {
          const data = JSON.parse(xhr.responseText) as { error?: string }
          if (data.error) msg = data.error
        } catch {
          /* Rohantwort ohne JSON – Standardmeldung behalten. */
        }
        reject(new Error(localizeError(msg)))
      }
    }

    xhr.onerror = () => {
      cleanup()
      reject(new Error(localizeError('Upload fehlgeschlagen (Netzwerkfehler).')))
    }
    // Abbruch wird zentral über cancel() abgewickelt (rejectActive).
    xhr.onabort = () => cleanup()

    xhr.send(form)
  })
}

/**
 * Wartet via SSE bis der Job fertig ist; aktualisiert `progress`. Liefert die
 * Bibliotheks-ID des Ergebnisses, falls der Server es gespeichert hat.
 */
function waitForJob(jobId: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const source = new EventSource(`${API_BASE}/api/cut/${jobId}/events`)
    currentSource = source
    rejectActive = reject
    let settled = false
    const cleanup = () => {
      if (currentSource === source) currentSource = null
      if (rejectActive === reject) rejectActive = null
    }

    source.onmessage = (ev) => {
      let data: JobEvent
      try {
        data = JSON.parse(ev.data) as JobEvent
      } catch {
        return // Heartbeat/Kommentarzeilen ignorieren
      }
      progress.value = data.progress
      if (data.state === 'done') {
        settled = true
        cleanup()
        source.close()
        resolve(typeof data.mediaId === 'string' && data.mediaId ? data.mediaId : undefined)
      } else if (data.state === 'error') {
        settled = true
        cleanup()
        source.close()
        reject(new Error(localizeError(data.error ?? 'Serverseitiger Schnitt fehlgeschlagen.')))
      }
    }

    source.onerror = () => {
      if (settled) return
      settled = true
      cleanup()
      source.close()
      reject(new Error(localizeError('Verbindung zum Server unterbrochen.')))
    }
  })
}

/** Bricht den laufenden Upload/Job ab (Nutzer-Aktion). */
function cancel(): void {
  const rej = rejectActive
  rejectActive = null
  if (currentXhr) {
    currentXhr.abort()
    currentXhr = null
  }
  if (currentSource) {
    currentSource.close()
    currentSource = null
  }
  // Serverseitigen Job beenden (laufenden ffmpeg-Prozess stoppen).
  if (currentJobId) {
    fetch(`${API_BASE}/api/cut/${currentJobId}`, { method: 'DELETE' }).catch(() => {})
  }
  rej?.(new Error(CUT_CANCELLED))
}

/** Ein Ausschnitt für den Server: Start + Länge in Sekunden. */
export interface CutSegment {
  start: number
  duration: number
}

/** Übergang zwischen den zusammengefügten Ausschnitten. */
export interface CutTransition {
  preset: string
  duration: number
}

/**
 * Ein angehängtes Video mit optionaler Kürzung und Position – entweder als
 * Datei (`file`, wird hochgeladen) ODER als Bibliotheks-ID (`mediaId`).
 */
export interface AppendInput {
  file?: File
  mediaId?: string
  /** Startpunkt im angehängten Video (Sekunden), Standard 0. */
  start?: number
  /** Verwendete Länge (Sekunden); fehlt = bis zum Ende. */
  duration?: number
  /** 'before' = vor den Ausschnitten, 'after' (Standard) = dahinter. */
  position?: 'before' | 'after'
  /** Nur bei 'after': hinter dem n-ten Teil des Hauptvideos einfügen (1-basiert). */
  slot?: number
  /** Letztes Bild danach so lange stehen lassen (Sekunden, mit Stille). */
  hold?: number
  /** Wiedergabegeschwindigkeit (Faktor, 1 = normal); `duration` ist Quellmaterial. */
  speed?: number
  /** Ton dieses Clips stumm (Server setzt Stille ein). */
  mute?: boolean
}

/** Gewünschtes Ausgabeformat. */
export interface CutOutputFormat {
  aspect: 'auto' | '16:9' | '9:16' | '1:1'
  fill: 'pad' | 'blur' | 'crop'
}

/** Hintergrundmusik für den Server. */
export interface MusicInput {
  file: File
  volume: number
  originalVolume: number
  fade: boolean
  loop: boolean
}

/** Weicht ein angehängtes Video von „vollständig, danach" ab? */
function needsAppendTrim(a: AppendInput): boolean {
  return (a.start ?? 0) > 0 || a.duration !== undefined || a.position === 'before'
}

/** Alle Parameter eines Server-Jobs (intern). */
interface JobRequest {
  /** Hauptvideo: Datei (Upload) oder Bibliotheks-ID. */
  source: File | { mediaId: string }
  segments: CutSegment[]
  mode: TrimMode
  operation: CutOperation
  total: number
  transition?: CutTransition
  crop?: CropRect
  appends: AppendInput[]
  normalizeAudio: boolean
  output?: CutOutputFormat
  music?: MusicInput
  seams?: (string | null)[]
  /** Ton am Anfang/Ende des Ergebnisses ein-/ausblenden. */
  audioFade?: AudioFadeInput
  /** Ergebnis in der Bibliothek speichern (statt zum Download bereitzuhalten). */
  storeResult?: boolean
  /** Nur eine kleine, schnell kodierte Vorschau erzeugen (zum Download bereitgehalten). */
  preview?: boolean
  /** Standbild (Sekunden) am Ende des Hauptvideos beim Zusammenfügen. */
  mainHold?: number
  /** Geschwindigkeit des Hauptvideos beim Zusammenfügen (Faktor, 1 = normal). */
  mainSpeed?: number
  /** Tempo eines einzelnen Videos ändern (Faktor, 1 = normal; ohne Anhänge). */
  speed?: number
  /** Originalton des Hauptvideos stumm (ohne Anhänge: Ergebnis ohne Tonspur). */
  mute?: boolean
}

/** Bricht einen gestarteten Job ab (DELETE) und wirft die gegebene Fehler-Kennung. */
async function abortJob(jobId: string, code: string): Promise<never> {
  currentJobId = null
  await fetch(`${API_BASE}/api/cut/${jobId}`, { method: 'DELETE' }).catch(() => {})
  throw new Error(code)
}

/**
 * Lädt hoch bzw. referenziert die Bibliothek, legt den Job an, prüft die
 * Bestätigungen des Backends und wartet bis zum Ende (SSE).
 */
async function startAndWait(req: JobRequest): Promise<{ jobId: string; mediaId?: string }> {
  const { segments, mode, operation, total, transition, crop, appends, normalizeAudio } = req
  const { output, music, seams, audioFade } = req
  const form = new FormData()
  // Textfelder vor den Dateien, damit der Server sie beim Upload schon kennt.
  if (!(req.source instanceof File)) form.append('mediaId', req.source.mediaId)
  if (req.storeResult) form.append('storeResult', '1')
  if (req.preview) form.append('preview', '1')
  const wantsHold =
    appends.length > 0 && ((req.mainHold ?? 0) > 0 || appends.some((a) => (a.hold ?? 0) > 0))
  if (appends.length > 0 && (req.mainHold ?? 0) > 0) {
    form.append('mainHold', String(Number((req.mainHold as number).toFixed(3))))
  }
  const hasSpeed = (f: number | undefined) => f !== undefined && Math.abs(f - 1) > 1e-6
  const wantsSpeed =
    appends.length > 0 && (hasSpeed(req.mainSpeed) || appends.some((a) => hasSpeed(a.speed)))
  if (appends.length > 0 && hasSpeed(req.mainSpeed)) {
    form.append('mainSpeed', String(Number((req.mainSpeed as number).toFixed(6))))
  }
  const wantsVideoSpeed = appends.length === 0 && hasSpeed(req.speed)
  if (wantsVideoSpeed) form.append('speed', String(Number((req.speed as number).toFixed(6))))
  const wantsMute = req.mute === true || appends.some((a) => a.mute === true)
  if (req.mute) form.append('mute', '1')
  form.append('segments', JSON.stringify(segments))
  form.append('mode', mode)
  form.append('operation', operation)
  if (operation === 'remove') form.append('total', String(total))
  if (transition && transition.preset !== 'none') {
    form.append('transitionPreset', transition.preset)
    form.append('transitionDuration', String(transition.duration))
  }
  const wantsSeams = appends.length > 0 && seams !== undefined && seams.some((p) => p !== null)
  if (wantsSeams) {
    form.append('seamTransitions', JSON.stringify(seams))
    // Dauer auch dann mitschicken, wenn global „keine" Animation gewählt ist.
    if (!form.has('transitionDuration') && transition) {
      form.append('transitionDuration', String(transition.duration))
    }
  }
  if (crop) form.append('crop', JSON.stringify(crop))
  const wantsFormat = output !== undefined && output.aspect !== 'auto'
  if (wantsFormat) {
    form.append('outputAspect', output.aspect)
    form.append('outputFill', output.fill)
  }
  if (music) {
    form.append('musicVolume', String(music.volume))
    form.append('musicOriginalVolume', String(music.originalVolume))
    form.append('musicFade', music.fade ? '1' : '0')
    form.append('musicLoop', music.loop ? '1' : '0')
  }
  if (audioFade) {
    form.append('audioFadeIn', String(audioFade.inDuration))
    form.append('audioFadeInCurve', audioFade.inCurve)
    form.append('audioFadeOut', String(audioFade.outDuration))
    form.append('audioFadeOutCurve', audioFade.outCurve)
  }
  if (appends.length) {
    form.append(
      'appendMeta',
      JSON.stringify(
        appends.map((a) => ({
          start: a.start ?? 0,
          ...(a.duration !== undefined ? { duration: a.duration } : {}),
          position: a.position ?? 'after',
          ...(a.slot !== undefined && a.position !== 'before' ? { slot: a.slot } : {}),
          ...(a.hold && a.hold > 0 ? { hold: Number(a.hold.toFixed(3)) } : {}),
          ...(hasSpeed(a.speed) ? { speed: Number((a.speed as number).toFixed(6)) } : {}),
          ...(a.mute ? { mute: true } : {}),
        })),
      ),
    )
    if (normalizeAudio) form.append('normalizeAudio', '1')
    // Bibliotheks-IDs und Datei-Uploads lassen sich nicht mischen (Server).
    const ids = appends.map((a) => a.mediaId)
    if (ids.every((id): id is string => typeof id === 'string' && id.length > 0)) {
      form.append('appendMediaIds', JSON.stringify(ids))
    } else {
      for (const a of appends) {
        if (!a.file) throw new Error(localizeError('Angehängtes Video ohne Datei.'))
        form.append('append', a.file)
      }
    }
  }
  if (req.source instanceof File) form.append('video', req.source)
  if (music) form.append('music', music.file)

  // Geglättete Upload-Geschwindigkeit aus den Fortschritts-Deltas.
  let lastTime = 0
  let lastLoaded = 0
  const started = await uploadForJob(form, (loaded, tot) => {
    progress.value = tot > 0 ? Math.round((loaded / tot) * 100) : 0
    uploadedBytes.value = loaded
    totalBytes.value = tot
    const now = performance.now()
    if (lastTime && now - lastTime > 300) {
      const inst = ((loaded - lastLoaded) / (now - lastTime)) * 1000 // Bytes/s
      bytesPerSec.value = bytesPerSec.value ? bytesPerSec.value * 0.7 + inst * 0.3 : inst
      lastTime = now
      lastLoaded = loaded
    } else if (!lastTime) {
      lastTime = now
      lastLoaded = loaded
    }
  })
  const jobId = started.jobId
  currentJobId = jobId

  // Zuschnitt angefordert, aber vom Backend nicht bestätigt: Der Server ist
  // veraltet und würde das volle Bild liefern. Job abbrechen (kein unnötiger
  // Encode) und klar melden, statt ein falsches Ergebnis anzuzeigen.
  if (crop && !started.crop) await abortJob(jobId, CROP_UNSUPPORTED)

  // Angehängte Videos nicht (vollständig) übernommen -> veralteter Server.
  // … oder Kürzung/Position verlangt, aber nicht bestätigt (würde sonst
  // stillschweigend vollständig und hinten angehängt).
  if (
    appends.length &&
    (started.append !== appends.length ||
      (appends.some(needsAppendTrim) && !started.appendTrim) ||
      // Einfügestelle zwischen Ausschnitten bzw. Lautstärke-Angleichung nicht bestätigt.
      (appends.some((a) => a.slot !== undefined && a.position !== 'before') &&
        !started.appendSlots) ||
      (normalizeAudio && !started.normalizeAudio) ||
      (wantsSeams && !started.seamTransitions))
  ) {
    await abortJob(jobId, APPEND_UNSUPPORTED)
  }

  // Standbild in einer Lücke verlangt, aber nicht bestätigt -> veralteter Server
  // (würde die Lücke stillschweigend weglassen).
  if (wantsHold && !started.mergeHold) await abortJob(jobId, APPEND_UNSUPPORTED)

  // Geschwindigkeit verlangt, aber nicht bestätigt -> veralteter Server
  // (würde den Clip stillschweigend in normaler Geschwindigkeit liefern).
  if (wantsSpeed && !started.clipSpeed) await abortJob(jobId, APPEND_UNSUPPORTED)

  // Tempo eines einzelnen Videos verlangt, aber nicht bestätigt -> veralteter
  // Server (würde sonst eine unveränderte Kopie liefern).
  if (wantsVideoSpeed && !started.videoSpeed) await abortJob(jobId, SPEED_UNSUPPORTED)

  // Stumm verlangt, aber nicht bestätigt -> veralteter Server (würde den Ton
  // stillschweigend behalten).
  if (wantsMute && !started.mute) await abortJob(jobId, MUTE_UNSUPPORTED)

  // Anderes Seitenverhältnis verlangt, aber nicht bestätigt -> veralteter Server.
  if (wantsFormat && !started.outputFormat) await abortJob(jobId, FORMAT_UNSUPPORTED)

  // Musik verlangt, aber nicht bestätigt -> veralteter Server.
  if (music && !started.music) await abortJob(jobId, MUSIC_UNSUPPORTED)

  // Ton-Blende verlangt, aber nicht bestätigt -> veralteter Server.
  if (audioFade && !started.audioFade) await abortJob(jobId, AUDIO_FADE_UNSUPPORTED)

  // Speichern in der Bibliothek verlangt, aber nicht bestätigt -> veralteter Server.
  if (req.storeResult && !started.storeResult) await abortJob(jobId, MEDIA_UNSUPPORTED)

  // Vorschau verlangt, aber nicht bestätigt -> veralteter Server (würde sonst
  // in voller Qualität rechnen).
  if (req.preview && !started.preview) await abortJob(jobId, PREVIEW_UNSUPPORTED)

  // Upload fertig -> serverseitige Verarbeitung (Fortschritt via SSE).
  phase.value = 'process'
  progress.value = 0
  const mediaId = await waitForJob(jobId)
  return { jobId, mediaId }
}

/** Setzt den gemeinsamen Fortschritts-Zustand für die Dauer eines Vorgangs. */
async function withProcessing<T>(fn: () => Promise<T>): Promise<T> {
  isProcessing.value = true
  phase.value = 'upload'
  progress.value = 0
  uploadedBytes.value = 0
  totalBytes.value = 0
  bytesPerSec.value = 0
  currentJobId = null
  try {
    return await fn()
  } finally {
    isProcessing.value = false
    phase.value = 'idle'
    currentJobId = null
  }
}

/**
 * Schneidet ein Video serverseitig (Datei-Upload je Vorgang).
 * @param segments   Ein oder mehrere Ausschnitte ({ start, duration }).
 * @param operation  'keep' behält die Ausschnitte, 'remove' entfernt sie.
 * @param total      Gesamtdauer des Videos (nur für 'remove' nötig).
 * @param transition Optionaler Übergang beim Zusammenfügen mehrerer Ausschnitte.
 * @param crop       Optionaler Bildausschnitt (Anteile 0–1); erzwingt Re-Encode.
 * @param appends    Weitere Videos (optional gekürzt), die vor, zwischen oder hinter die
 *                   Ausschnitte gesetzt werden (Reihenfolge = Liste); erzwingt Re-Encode.
 * @param normalizeAudio Lautstärke aller Clips angleichen (nur mit angehängten Videos).
 * @param output     Seitenverhältnis + Füllmodus; 'auto' = wie das Hauptvideo.
 * @param music      Optionale Hintergrundmusik über das gesamte Ergebnis.
 * @param seams      Übergang je Nahtstelle in Gesamtreihenfolge (`null` = global);
 *                   nur mit angehängten Videos.
 */
async function cut(
  file: File,
  segments: CutSegment[],
  mode: TrimMode,
  operation: CutOperation = 'keep',
  total = 0,
  transition?: CutTransition,
  crop?: CropRect,
  appends: AppendInput[] = [],
  normalizeAudio = false,
  output?: CutOutputFormat,
  music?: MusicInput,
  seams?: (string | null)[],
): Promise<Blob> {
  return withProcessing(async () => {
    const { jobId } = await startAndWait({
      source: file,
      segments,
      mode,
      operation,
      total,
      transition,
      crop,
      appends,
      normalizeAudio,
      output,
      music,
      seams,
    })
    const download = await fetch(`${API_BASE}/api/cut/${jobId}/download`)
    if (!download.ok) throw new Error(localizeError(await readError(download)))
    currentJobId = null
    return await download.blob()
  })
}

/** Auftrag für ein Video aus der Bibliothek (Ergebnis wird dort gespeichert). */
export interface MediaCutRequest {
  /** Bibliotheks-ID des Hauptvideos. */
  mediaId: string
  segments: CutSegment[]
  mode: TrimMode
  operation?: CutOperation
  total?: number
  transition?: CutTransition
  crop?: CropRect
  /** Angehängte Videos – hier per `mediaId`. */
  appends?: AppendInput[]
  normalizeAudio?: boolean
  output?: CutOutputFormat
  music?: MusicInput
  seams?: (string | null)[]
  /** Ton am Anfang/Ende ein-/ausblenden (nur bei Videos mit Ton übergeben). */
  audioFade?: AudioFadeInput
  /** Standbild (Sekunden) am Ende des Hauptvideos (Lücke vor dem nächsten Clip). */
  mainHold?: number
  /** Geschwindigkeit des Hauptvideos (Faktor, 1 = normal); Segmente in Quellzeit. */
  mainSpeed?: number
  /** Tempo des Videos selbst ändern (eigenständig, ohne Anhänge; Faktor). */
  speed?: number
  /** Originalton des Hauptvideos stumm. */
  mute?: boolean
}

/** Ergebnis: neues Bibliotheks-Video + Datei (für Vorschau und Download). */
export interface MediaCutResult {
  media: MediaView
  blob: Blob
}

/**
 * Schneidet/fügt Videos aus der Bibliothek zusammen, ohne sie erneut
 * hochzuladen. Das Ergebnis wird als neues Bibliotheks-Video gespeichert.
 */
async function cutMedia(req: MediaCutRequest): Promise<MediaCutResult> {
  return withProcessing(async () => {
    const { mediaId } = await startAndWait({
      source: { mediaId: req.mediaId },
      segments: req.segments,
      mode: req.mode,
      operation: req.operation ?? 'keep',
      total: req.total ?? 0,
      transition: req.transition,
      crop: req.crop,
      appends: req.appends ?? [],
      normalizeAudio: req.normalizeAudio ?? false,
      output: req.output,
      music: req.music,
      seams: req.seams,
      audioFade: req.audioFade,
      storeResult: true,
      mainHold: req.mainHold,
      mainSpeed: req.mainSpeed,
      speed: req.speed,
      mute: req.mute,
    })
    currentJobId = null
    if (!mediaId) throw new Error(MEDIA_UNSUPPORTED)
    const [media, blob] = await Promise.all([fetchMediaInfo(mediaId), fetchMediaFile(mediaId)])
    return { media, blob }
  })
}

/**
 * Erzeugt eine kleine, schnell kodierte Vorschau des Zusammenfügens mit genau
 * denselben Einstellungen wie `cutMedia` (Reihenfolge, Von/Bis, Übergänge,
 * Musik, Ton-Blende, Ausgabeformat). Nichts landet in der Bibliothek; der
 * Server räumt den Job nach dem Abholen auf.
 */
async function previewMerge(req: MediaCutRequest): Promise<Blob> {
  return withProcessing(async () => {
    const { jobId } = await startAndWait({
      source: { mediaId: req.mediaId },
      segments: req.segments,
      mode: req.mode,
      operation: req.operation ?? 'keep',
      total: req.total ?? 0,
      transition: req.transition,
      crop: req.crop,
      appends: req.appends ?? [],
      normalizeAudio: req.normalizeAudio ?? false,
      output: req.output,
      music: req.music,
      seams: req.seams,
      audioFade: req.audioFade,
      preview: true,
      mainHold: req.mainHold,
      mainSpeed: req.mainSpeed,
      mute: req.mute,
    })
    const download = await fetch(`${API_BASE}/api/cut/${jobId}/download`)
    if (!download.ok) throw new Error(localizeError(await readError(download)))
    currentJobId = null
    return await download.blob()
  })
}

/**
 * Stumme Fassung eines Bibliotheks-Videos zum Herunterladen: ganzes Video
 * verlustfrei kopiert, ohne Tonspur. Nichts landet in der Bibliothek; der
 * Server räumt den Job nach dem Abholen auf.
 */
async function mutedCopy(mediaId: string, duration: number): Promise<Blob> {
  return withProcessing(async () => {
    const { jobId } = await startAndWait({
      source: { mediaId },
      segments: [{ start: 0, duration }],
      mode: 'copy',
      operation: 'keep',
      total: 0,
      appends: [],
      normalizeAudio: false,
      mute: true,
    })
    const download = await fetch(`${API_BASE}/api/cut/${jobId}/download`)
    if (!download.ok) throw new Error(localizeError(await readError(download)))
    currentJobId = null
    return await download.blob()
  })
}

/**
 * Kennt das Backend Grafiken? Fragt /api/health (Feature „graphics“). Ein
 * nicht erreichbarer Health-Endpunkt gilt als „unbekannt“ (true) – die
 * Job-Antwort wird ohnehin noch einmal geprüft.
 */
async function backendSupportsGraphics(
  signal?: AbortSignal,
  feature: 'graphics' | 'graphicMotion' | 'animSpeed' | 'animations2' = 'graphics',
): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/health`, { signal })
    if (!res.ok) return true
    const data = (await res.json()) as { features?: unknown }
    return Array.isArray(data.features) ? data.features.includes(feature) : false
  } catch (e) {
    if (signal?.aborted) throw e
    return true
  }
}

/**
 * Startet POST /api/text und liefert die Job-ID. Ein altes Backend (Route
 * unbekannt -> 404, oder fehlende Bestätigung `text`) ergibt TEXT_UNSUPPORTED;
 * sind Grafiken dabei und fehlt die Bestätigung `graphics`, GRAPHICS_UNSUPPORTED
 * (ein altes Backend würde sie sonst stillschweigend weglassen).
 * Exportiert für Tests.
 */
export async function startTextJob(
  mediaId: string,
  texts: TextOverlayData[],
  signal?: AbortSignal,
  graphics: ServerGraphic[] = [],
): Promise<string> {
  if (graphics.length && !(await backendSupportsGraphics(signal))) {
    throw new Error(GRAPHICS_UNSUPPORTED)
  }
  // Aufploppen/Dauer-Animationen: ein altes Backend würde 'pop' ablehnen und
  // `loop` stillschweigend ignorieren – vorher klar melden.
  const motion = graphics.some(hasMotion)
  if (motion && !(await backendSupportsGraphics(signal, 'graphicMotion'))) {
    throw new Error(GRAPHIC_MOTION_UNSUPPORTED)
  }
  // Abweichendes Tempo: ein altes Backend würde es stillschweigend ignorieren.
  const speed = [...texts, ...graphics].some((o) => animSpeedOf(o) !== 1)
  if (speed && !(await backendSupportsGraphics(signal, 'animSpeed'))) {
    throw new Error(ANIM_SPEED_UNSUPPORTED)
  }
  // Neue Animationen / Tempo unter 0,25×: ein altes Backend lehnt sie ab bzw.
  // hebt das Tempo stillschweigend auf 0,25× an – vorher klar melden.
  if (
    [...texts, ...graphics].some(needsAnimations2) &&
    !(await backendSupportsGraphics(signal, 'animations2'))
  ) {
    throw new Error(ANIMATIONS_UNSUPPORTED)
  }
  const res = await fetch(`${API_BASE}/api/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(graphics.length ? { mediaId, texts, graphics } : { mediaId, texts }),
    signal,
  })
  const raw = await res.text()
  let data: {
    jobId?: unknown
    text?: unknown
    graphics?: unknown
    graphicMotion?: unknown
    animSpeed?: unknown
    error?: unknown
  } = {}
  try {
    data = JSON.parse(raw) as typeof data
  } catch {
    /* keine JSON-Antwort (z. B. HTML-Fehlerseite) */
  }
  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : ''
    if (res.status === 404 && (!msg || msg === 'Nicht gefunden.')) throw new Error(TEXT_UNSUPPORTED)
    throw new Error(localizeError(msg || fallbackErrorMessage(res.status, retryAfterOf(res))))
  }
  if (typeof data.jobId !== 'string' || !data.jobId) {
    throw new Error(localizeError('Ungültige Serverantwort (keine jobId).'))
  }
  if (data.text !== true) {
    await fetch(`${API_BASE}/api/cut/${data.jobId}`, { method: 'DELETE' }).catch(() => {})
    throw new Error(TEXT_UNSUPPORTED)
  }
  if (graphics.length && data.graphics !== true) {
    await fetch(`${API_BASE}/api/cut/${data.jobId}`, { method: 'DELETE' }).catch(() => {})
    throw new Error(GRAPHICS_UNSUPPORTED)
  }
  if (motion && data.graphicMotion !== true) {
    await fetch(`${API_BASE}/api/cut/${data.jobId}`, { method: 'DELETE' }).catch(() => {})
    throw new Error(GRAPHIC_MOTION_UNSUPPORTED)
  }
  if (speed && data.animSpeed !== true) {
    await fetch(`${API_BASE}/api/cut/${data.jobId}`, { method: 'DELETE' }).catch(() => {})
    throw new Error(ANIM_SPEED_UNSUPPORTED)
  }
  return data.jobId
}

/**
 * Brennt Texte (und optional Grafiken) in ein Bibliotheks-Video ein. Das
 * Ergebnis wird auf dem Server als neues Video gespeichert und (wie beim
 * Schneiden) zurückgegeben.
 */
async function burnText(
  mediaId: string,
  texts: TextOverlayData[],
  graphics: ServerGraphic[] = [],
): Promise<MediaCutResult> {
  return withProcessing(async () => {
    // Kein Upload: direkt in die Verarbeitungsphase.
    phase.value = 'process'
    const controller = new AbortController()
    let cancelled = false
    rejectActive = () => {
      cancelled = true
      controller.abort()
    }
    let jobId: string
    try {
      jobId = await startTextJob(mediaId, texts, controller.signal, graphics)
    } catch (e) {
      if (cancelled) throw new Error(CUT_CANCELLED)
      throw e
    } finally {
      rejectActive = null
    }
    currentJobId = jobId
    // Abbruch zwischen Start und SSE-Verbindung: Job sofort beenden.
    if (cancelled) await abortJob(jobId, CUT_CANCELLED)
    const resultId = await waitForJob(jobId)
    currentJobId = null
    if (!resultId) throw new Error(MEDIA_UNSUPPORTED)
    const [media, blob] = await Promise.all([fetchMediaInfo(resultId), fetchMediaFile(resultId)])
    return { media, blob }
  })
}

export function useServerCut() {
  return {
    isProcessing,
    progress,
    phase,
    uploadedBytes,
    totalBytes,
    bytesPerSec,
    cut,
    cutMedia,
    previewMerge,
    mutedCopy,
    burnText,
    cancel,
  }
}

export { MEDIA_UNSUPPORTED }
