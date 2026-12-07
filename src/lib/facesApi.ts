import { localizeError } from '@/lib/errorText'
import { API_BASE } from './apiBase'
import { fallbackErrorMessage, retryAfterOf } from './httpError'

/**
 * Client für die Gesichtserkennung (`GET /api/media/:id/faces`). Der Server
 * sucht beim ersten Abruf zweimal je Sekunde das Hauptgesicht (ohne KI-Dienst)
 * und hebt das Ergebnis auf. Dauert das länger, antwortet er mit 202; dann
 * wird erneut gefragt, bis das Ergebnis da ist.
 */

/** Fehler-Kennung: Das Backend kennt die Gesichtserkennung noch nicht (veraltet). */
export const FACES_UNSUPPORTED = 'FACES_UNSUPPORTED'

/** Gesicht zu einer Zeit: Mitte (Anteil von Breite/Höhe) und Größe (Anteil der Höhe). */
export interface FaceSample {
  /** Sekunden ab Beginn der Quelle. */
  t: number
  x: number
  y: number
  size: number
}

export interface FaceTrack {
  /** Abstand der untersuchten Bilder (s). */
  step: number
  /** Untersuchte Dauer (s). */
  duration: number
  /** Nur Zeiten mit Gesicht, aufsteigend. */
  faces: FaceSample[]
}

/** Prüft eine Server-Antwort; Unbrauchbares wird verworfen. */
export function parseFaceTrack(data: unknown): FaceTrack {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const step = num(d.step) && d.step > 0 ? d.step : 0.5
  const duration = num(d.duration) && d.duration > 0 ? d.duration : 0
  const faces: FaceSample[] = []
  for (const f of Array.isArray(d.faces) ? (d.faces as unknown[]) : []) {
    if (!f || typeof f !== 'object') continue
    const s = f as Record<string, unknown>
    if (!num(s.t) || !num(s.x) || !num(s.y) || !num(s.size)) continue
    if (s.t < 0 || (faces.length > 0 && s.t <= faces[faces.length - 1].t)) continue
    const part = (v: number) => Math.min(1, Math.max(0, v))
    faces.push({ t: s.t, x: part(s.x), y: part(s.y), size: part(s.size) })
  }
  return { step, duration, faces }
}

/** Pause zwischen zwei Nachfragen, solange der Server noch rechnet. */
export const FACES_POLL_MS = 3000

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

export async function fetchFaces(
  mediaId: string,
  signal?: AbortSignal,
  pollMs = FACES_POLL_MS,
): Promise<FaceTrack> {
  for (;;) {
    const res = await fetch(`${API_BASE}/api/media/${encodeURIComponent(mediaId)}/faces`, {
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
        throw new Error(FACES_UNSUPPORTED)
      throw new Error(localizeError(msg || fallbackErrorMessage(res.status, retryAfterOf(res))))
    }
    return parseFaceTrack(await res.json())
  }
}
