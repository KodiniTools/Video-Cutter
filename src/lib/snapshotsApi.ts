import { localizeError } from '@/lib/errorText'
import { API_BASE } from './apiBase'
import { MissingGraphicsError, parseMissingGraphics } from './graphicsApi'
import { fallbackErrorMessage, retryAfterOf } from './httpError'
import { parseMediaView, type MediaView } from './mediaApi'
import type { Time, TimelineDoc } from '@/timeline/model'

/**
 * Client für den Standbild-Ordner: Bilder der Timeline am Abspielkopf (in
 * voller Projektgröße, wie im Export) dauerhaft als PNG auf dem Server
 * (ansehen, herunterladen, in die Medienliste holen, löschen).
 */

/** Fehler-Kennung: Das Backend kennt den Standbild-Ordner noch nicht (veraltet). */
export const SNAPSHOTS_UNSUPPORTED = 'SNAPSHOTS_UNSUPPORTED'

export interface Snapshot {
  id: string
  /** Anzeigename ohne Endung. */
  name: string
  createdAt: number
  size: number
  width: number
  height: number
  /** Zeitpunkt in der Timeline (Sekunden). */
  at: number
}

export interface SnapshotList {
  snapshots: Snapshot[]
  totalBytes: number
  maxBytes: number
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

export function parseSnapshot(raw: unknown): Snapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  return {
    id: r.id,
    name: typeof r.name === 'string' && r.name ? r.name : 'Standbild',
    createdAt: num(r.createdAt),
    size: num(r.size),
    width: num(r.width),
    height: num(r.height),
    at: num(r.at),
  }
}

async function readError(res: Response): Promise<Error> {
  let data: { error?: unknown; missingGraphics?: unknown } = {}
  try {
    data = (await res.json()) as typeof data
  } catch {
    /* keine JSON-Antwort */
  }
  const msg = typeof data.error === 'string' ? data.error : ''
  // Altes Backend: Route unbekannt -> generisches „Nicht gefunden.“ bzw. HTML.
  if (res.status === 404 && (!msg || msg === 'Nicht gefunden.'))
    return new Error(SNAPSHOTS_UNSUPPORTED)
  const missing = parseMissingGraphics(data.missingGraphics)
  if (res.status === 409 && missing.length > 0)
    return new MissingGraphicsError(missing, localizeError(msg || fallbackErrorMessage(409, null)))
  return new Error(localizeError(msg || fallbackErrorMessage(res.status, retryAfterOf(res))))
}

export async function listSnapshots(signal?: AbortSignal): Promise<SnapshotList> {
  const res = await fetch(`${API_BASE}/api/snapshots`, { signal })
  if (!res.ok) throw await readError(res)
  const d = (await res.json()) as Record<string, unknown>
  return {
    snapshots: (Array.isArray(d.snapshots) ? d.snapshots : [])
      .map(parseSnapshot)
      .filter((f): f is Snapshot => f !== null),
    totalBytes: num(d.totalBytes),
    maxBytes: num(d.maxBytes),
  }
}

/**
 * Bild der Timeline am Zeitpunkt `at` als PNG im Standbild-Ordner speichern.
 * `doc` muss vorbereitet sein (Grafiken hochgeladen, siehe `graphicImages.prepare`);
 * fehlt dem Server eine Grafik, kommt ein MissingGraphicsError.
 */
export async function createSnapshot(doc: TimelineDoc, at: Time): Promise<Snapshot> {
  const res = await fetch(`${API_BASE}/api/snapshots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ doc, at }),
  })
  if (!res.ok) throw await readError(res)
  const snap = parseSnapshot(((await res.json()) as { snapshot?: unknown }).snapshot)
  if (!snap) throw new Error(localizeError(fallbackErrorMessage(502, null)))
  return snap
}

/** Adresse des PNGs zum Ansehen bzw. (mit `download`) zum Herunterladen. */
export function snapshotUrl(id: string, download = false): string {
  return `${API_BASE}/api/snapshots/${encodeURIComponent(id)}/file${download ? '?download=1' : ''}`
}

/** Dateiname zum Herunterladen (wie der Server: ohne `:` und andere verbotene Zeichen). */
export function snapshotDownloadName(name: string): string {
  return `${name.replace(/:/g, '.').replace(/[<>"|?*/\\]/g, '_')}.png`
}

/** Legt das PNG als Bild in die Medienliste (Bibliothek) des Servers. */
export async function snapshotToMedia(id: string): Promise<MediaView> {
  const res = await fetch(`${API_BASE}/api/snapshots/${encodeURIComponent(id)}/media`, {
    method: 'POST',
  })
  if (!res.ok) throw await readError(res)
  return parseMediaView(await res.json())
}

export async function deleteSnapshot(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/snapshots/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  // 404 = schon weg: gilt als gelöscht.
  if (!res.ok && res.status !== 404) throw await readError(res)
}
