import { localizeError } from '@/lib/errorText'
import { API_BASE } from './apiBase'
import { fallbackErrorMessage, retryAfterOf } from './httpError'

/**
 * Client für die Szenenwechsel (`GET /api/media/:id/scenes`). Der Server
 * vergleicht beim ersten Abruf jedes Bild mit dem vorigen (ohne KI-Dienst) und
 * hebt das Ergebnis auf. Dauert das länger, antwortet er mit 202; dann wird
 * erneut gefragt, bis das Ergebnis da ist.
 */

/** Fehler-Kennung: Das Backend kennt die Szenenwechsel noch nicht (veraltet). */
export const SCENES_UNSUPPORTED = 'SCENES_UNSUPPORTED'

/** Pause zwischen zwei Nachfragen, solange der Server noch rechnet. */
export const SCENES_POLL_MS = 3000

export interface SceneCut {
  /** Sekunden ab dem ersten Bild der Quelle: Anfang des ersten neuen Bildes. */
  t: number
  /** Stärke des Wechsels 0…1. */
  score: number
}

export interface SceneAnalysis {
  /** Untersuchte Dauer (s). */
  duration: number
  /** Bildrate der Quelle laut Analyse, 0 = unbekannt. */
  fps: number
  /** Kandidaten, aufsteigend nach Zeit. */
  cuts: SceneCut[]
}

/** Prüft eine Server-Antwort; Unbrauchbares fällt weg bzw. wird 0. */
export function parseSceneAnalysis(data: unknown): SceneAnalysis {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const cuts: SceneCut[] = []
  for (const c of Array.isArray(d.cuts) ? (d.cuts as unknown[]) : []) {
    if (!c || typeof c !== 'object') continue
    const s = c as Record<string, unknown>
    if (!num(s.t) || s.t <= 0 || !num(s.score) || s.score < 0 || s.score > 1) continue
    if (cuts.length > 0 && s.t <= cuts[cuts.length - 1].t) continue
    cuts.push({ t: s.t, score: s.score })
  }
  return {
    duration: num(d.duration) && d.duration > 0 ? d.duration : 0,
    fps: num(d.fps) && d.fps > 0 ? d.fps : 0,
    cuts,
  }
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

export async function fetchScenes(
  mediaId: string,
  signal?: AbortSignal,
  pollMs = SCENES_POLL_MS,
): Promise<SceneAnalysis> {
  for (;;) {
    const res = await fetch(`${API_BASE}/api/media/${encodeURIComponent(mediaId)}/scenes`, {
      signal,
    })
    if (res.status === 202) {
      await wait(pollMs, signal)
      continue
    }
    if (!res.ok) {
      let msg = ''
      try {
        msg = ((await res.json()) as { error?: string }).error ?? ''
      } catch {
        /* keine JSON-Antwort */
      }
      // Altes Backend: Route unbekannt -> generisches „Nicht gefunden.“ bzw. HTML.
      if (res.status === 404 && (!msg || msg === 'Nicht gefunden.'))
        throw new Error(SCENES_UNSUPPORTED)
      throw new Error(localizeError(msg || fallbackErrorMessage(res.status, retryAfterOf(res))))
    }
    return parseSceneAnalysis(await res.json())
  }
}
