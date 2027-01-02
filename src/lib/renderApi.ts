import { localizeError } from '@/lib/errorText'
import { API_BASE } from './apiBase'
import { MissingGraphicsError, parseMissingGraphics } from './graphicsApi'
import { fallbackErrorMessage, retryAfterOf } from './httpError'
import type { TimelineDoc } from '@/timeline/model'

/**
 * Client für den Export des Timeline-Editors. Der Server rendert die ganze
 * Timeline in voller Größe; Fortschritt, Download und Abbrechen laufen über
 * die Job-Endpunkte, die auch das Schneiden nutzt.
 */

/** Fehler-Kennung: Das Backend kennt den Export noch nicht (veraltet). */
export const RENDER_UNSUPPORTED = 'RENDER_UNSUPPORTED'

export const RENDER_QUALITIES = ['high', 'standard', 'small'] as const
export type RenderQuality = (typeof RENDER_QUALITIES)[number]

export interface RenderOptions {
  quality: RenderQuality
  /** Dateiname ohne Endung. */
  name: string
  /** Lautstärke des fertigen Tons angleichen (EBU R128). */
  normalizeAudio?: boolean
  /** Ohne Neu-Kodieren kopieren (nur im Sonderfall möglich, siehe `losslessCheck`). */
  lossless?: boolean
  /** Mit der Grafikkarte des Servers kodieren (siehe `fetchGpuEncoder`). */
  gpu?: boolean
}

export interface RenderJob {
  jobId: string
  /** Hat der Server verlustfrei kopiert? `false` auch bei altem Backend, das die Option nicht kennt. */
  lossless: boolean
}

/**
 * Kann der Server mit der Grafikkarte kodieren? `null` = nein, auch bei einem
 * älteren Server oder ohne Verbindung (dann bleibt es beim Prozessor).
 */
export async function fetchGpuEncoder(): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/api/render/gpu`)
    if (!res.ok) return null
    const data = (await res.json()) as { encoder?: unknown } | null
    return typeof data?.encoder === 'string' && data.encoder ? data.encoder : null
  } catch {
    return null
  }
}

const GPU_KEY = 'videoCutter.exportGpu'

/** Grafikkarte verwenden, wenn es geht? (Standard: ja, je Browser gespeichert.) */
export function loadGpuChoice(): boolean {
  try {
    return localStorage.getItem(GPU_KEY) !== 'off'
  } catch {
    return true
  }
}

export function saveGpuChoice(on: boolean): void {
  try {
    localStorage.setItem(GPU_KEY, on ? 'on' : 'off')
  } catch {
    // Ohne Speicher gilt die Wahl nur für diesen Dialog.
  }
}

/** Export starten; liefert die Job-ID. */
export async function startRender(
  doc: TimelineDoc,
  options: RenderOptions,
  signal?: AbortSignal,
): Promise<string> {
  return (await startRenderJob(doc, options, signal)).jobId
}

/** Export starten; liefert die Job-ID und ob verlustfrei kopiert wird. */
export async function startRenderJob(
  doc: TimelineDoc,
  options: RenderOptions,
  signal?: AbortSignal,
): Promise<RenderJob> {
  const res = await fetch(`${API_BASE}/api/render`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      doc,
      quality: options.quality,
      name: options.name,
      normalizeAudio: options.normalizeAudio === true,
      ...(options.lossless === true ? { lossless: true } : {}),
      ...(options.gpu === true ? { gpu: true } : {}),
    }),
    signal,
  })
  let data: { jobId?: unknown; error?: unknown; missingGraphics?: unknown; lossless?: unknown } = {}
  try {
    data = (await res.json()) as typeof data
  } catch {
    /* keine JSON-Antwort */
  }
  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : ''
    // Altes Backend: Route unbekannt -> generisches „Nicht gefunden.“ bzw. HTML.
    if (res.status === 404 && (!msg || msg === 'Nicht gefunden.'))
      throw new Error(RENDER_UNSUPPORTED)
    const missing = parseMissingGraphics(data.missingGraphics)
    if (res.status === 409 && missing.length > 0)
      throw new MissingGraphicsError(missing, localizeError(msg || fallbackErrorMessage(409, null)))
    throw new Error(localizeError(msg || fallbackErrorMessage(res.status, retryAfterOf(res))))
  }
  if (typeof data.jobId !== 'string' || !data.jobId)
    throw new Error(localizeError(fallbackErrorMessage(502, null)))
  return { jobId: data.jobId, lossless: data.lossless === true }
}

export interface RenderWatch {
  /**
   * Erfüllt, wenn der Export fertig ist; abgelehnt bei Fehler. `gpu`: mit der
   * Grafikkarte gerendert, `false` = sie fiel aus, `null` = nicht verlangt.
   */
  done: Promise<{ gpu: boolean | null }>
  /** Beobachtung beenden (der Export läuft auf dem Server weiter). */
  stop: () => void
}

/** Fortschritt (0–100) eines Exports über Server-Sent Events verfolgen. */
export function watchRender(jobId: string, onProgress: (percent: number) => void): RenderWatch {
  const source = new EventSource(`${API_BASE}/api/cut/${encodeURIComponent(jobId)}/events`)
  const done = new Promise<{ gpu: boolean | null }>((resolve, reject) => {
    source.onmessage = (ev) => {
      let data: { state?: unknown; progress?: unknown; error?: unknown; gpu?: unknown }
      try {
        data = JSON.parse(String(ev.data)) as typeof data
      } catch {
        return
      }
      if (typeof data.progress === 'number' && Number.isFinite(data.progress))
        onProgress(Math.min(100, Math.max(0, data.progress)))
      if (data.state === 'done') {
        source.close()
        resolve({ gpu: typeof data.gpu === 'boolean' ? data.gpu : null })
      } else if (data.state === 'error') {
        source.close()
        reject(
          new Error(
            localizeError(typeof data.error === 'string' ? data.error : 'Export fehlgeschlagen.'),
          ),
        )
      }
    }
    source.onerror = () => {
      source.close()
      reject(new Error(localizeError('Verbindung zum Server unterbrochen.')))
    }
  })
  return { done, stop: () => source.close() }
}

/** Laufenden Export abbrechen bzw. fertiges Ergebnis verwerfen. */
export async function cancelRender(jobId: string): Promise<void> {
  await fetch(`${API_BASE}/api/cut/${encodeURIComponent(jobId)}`, { method: 'DELETE' }).catch(
    () => undefined,
  )
}

/** Adresse zum Herunterladen; der Server räumt den Export danach auf. */
export const renderDownloadUrl = (jobId: string) =>
  `${API_BASE}/api/cut/${encodeURIComponent(jobId)}/download`
