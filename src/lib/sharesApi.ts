import { localizeError } from '@/lib/errorText'
import { API_BASE } from './apiBase'
import { fallbackErrorMessage, retryAfterOf } from './httpError'

/**
 * Client für geteilte Videos: Ein fertiger Export bleibt dauerhaft auf dem
 * Server und ist über einen geheimen Link ohne Anmeldung abrufbar.
 */

/** Fehler-Kennung: Das Backend kennt das Teilen noch nicht (veraltet). */
export const SHARES_UNSUPPORTED = 'SHARES_UNSUPPORTED'

export interface SharedVideo {
  id: string
  /** Geheimer Schlüssel im Link. */
  token: string
  /** Dateiname mit Endung. */
  name: string
  createdAt: number
  size: number
  /** Länge in Sekunden (0 = unbekannt). */
  duration: number
}

export interface ShareList {
  shares: SharedVideo[]
  totalBytes: number
  maxBytes: number
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

export function parseSharedVideo(raw: unknown): SharedVideo | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id || typeof r.token !== 'string' || !r.token) return null
  return {
    id: r.id,
    token: r.token,
    name: typeof r.name === 'string' && r.name ? r.name : 'video.mp4',
    createdAt: num(r.createdAt),
    size: num(r.size),
    duration: num(r.duration),
  }
}

async function readError(res: Response, routeMissing: boolean): Promise<Error> {
  let msg = ''
  try {
    msg = ((await res.json()) as { error?: string }).error ?? ''
  } catch {
    /* keine JSON-Antwort */
  }
  // Altes Backend: Route unbekannt -> generisches „Nicht gefunden.“ bzw. HTML.
  if (res.status === 404 && (routeMissing || !msg || msg === 'Nicht gefunden.'))
    return new Error(!msg || msg === 'Nicht gefunden.' ? SHARES_UNSUPPORTED : localizeError(msg))
  return new Error(localizeError(msg || fallbackErrorMessage(res.status, retryAfterOf(res))))
}

/**
 * Vollständiger Link zum Weitergeben. Der Dateiname am Ende ist nur Zierde
 * (der Server schaut auf den Schlüssel), hilft aber Empfängern und Apps.
 */
export function shareUrl(
  share: Pick<SharedVideo, 'token' | 'name'>,
  origin = window.location.origin,
): string {
  const path = `${API_BASE}/api/share/${encodeURIComponent(share.token)}/${encodeURIComponent(share.name)}`
  return new URL(path, origin).toString()
}

export async function listShares(signal?: AbortSignal): Promise<ShareList> {
  const res = await fetch(`${API_BASE}/api/shares`, { signal })
  if (!res.ok) throw await readError(res, true)
  const d = (await res.json()) as Record<string, unknown>
  return {
    shares: (Array.isArray(d.shares) ? d.shares : [])
      .map(parseSharedVideo)
      .filter((s): s is SharedVideo => s !== null),
    totalBytes: num(d.totalBytes),
    maxBytes: num(d.maxBytes),
  }
}

/** Übernimmt das fertige Ergebnis des Exports `jobId` als geteiltes Video. */
export async function createShare(jobId: string): Promise<SharedVideo> {
  const res = await fetch(`${API_BASE}/api/shares`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId }),
  })
  if (!res.ok) throw await readError(res, false)
  const share = parseSharedVideo(((await res.json()) as { share?: unknown }).share)
  if (!share) throw new Error(localizeError(fallbackErrorMessage(502, null)))
  return share
}

/** Löscht das Video vom Server; der Link wird ungültig. */
export async function deleteShare(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/shares/${encodeURIComponent(id)}`, { method: 'DELETE' })
  // 404 = schon weg: gilt als gelöscht.
  if (!res.ok && res.status !== 404) throw await readError(res, false)
}

/** Text in die Zwischenablage; `false`, wenn der Browser es nicht zulässt. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
