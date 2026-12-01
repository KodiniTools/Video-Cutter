import { localizeError } from '@/lib/errorText'
import { API_BASE } from './apiBase'
import { fallbackErrorMessage, retryAfterOf } from './httpError'
import { parseMediaView, type MediaView } from './mediaApi'
import type { AudioTrack, TimelineDoc } from '@/timeline/model'

/**
 * Client für den Ton-Ordner: Ton-Clips der Timeline als MP3 dauerhaft auf dem
 * Server (abspielen, herunterladen, zurück in die Medienliste, löschen).
 */

/** Fehler-Kennung: Das Backend kennt den Ton-Ordner noch nicht (veraltet). */
export const AUDIO_LIBRARY_UNSUPPORTED = 'AUDIO_LIBRARY_UNSUPPORTED'

export interface AudioFile {
  id: string
  /** Anzeigename ohne Endung. */
  name: string
  createdAt: number
  size: number
  /** Länge in Sekunden. */
  duration: number
}

export interface AudioLibraryList {
  files: AudioFile[]
  totalBytes: number
  maxBytes: number
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

export function parseAudioFile(raw: unknown): AudioFile | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  return {
    id: r.id,
    name: typeof r.name === 'string' && r.name ? r.name : 'Ton',
    createdAt: num(r.createdAt),
    size: num(r.size),
    duration: num(r.duration),
  }
}

async function readError(res: Response): Promise<Error> {
  let msg = ''
  try {
    msg = ((await res.json()) as { error?: string }).error ?? ''
  } catch {
    /* keine JSON-Antwort */
  }
  // Altes Backend: Route unbekannt -> generisches „Nicht gefunden.“ bzw. HTML.
  if (res.status === 404 && (!msg || msg === 'Nicht gefunden.'))
    return new Error(AUDIO_LIBRARY_UNSUPPORTED)
  return new Error(localizeError(msg || fallbackErrorMessage(res.status, retryAfterOf(res))))
}

/**
 * Nur der Ton-Clip mit seiner Spur: Der Server braucht nichts sonst, und
 * Texte/Grafiken müssten für ein vollständiges Dokument erst hochgeladen werden.
 * `null`, wenn `clipId` kein Ton-Clip ist.
 */
export function clipOnlyDoc(doc: TimelineDoc, clipId: string): TimelineDoc | null {
  for (const track of doc.tracks) {
    if (track.kind !== 'audio') continue
    const clip = track.clips.find((c) => c.id === clipId)
    if (!clip) continue
    const only: AudioTrack = { ...track, clips: [clip] }
    const asset = doc.assets[clip.asset]
    return {
      ...doc,
      assets: asset ? { [clip.asset]: asset } : {},
      tracks: [only],
      markers: [],
    }
  }
  return null
}

export async function listAudioFiles(signal?: AbortSignal): Promise<AudioLibraryList> {
  const res = await fetch(`${API_BASE}/api/audio-library`, { signal })
  if (!res.ok) throw await readError(res)
  const d = (await res.json()) as Record<string, unknown>
  return {
    files: (Array.isArray(d.files) ? d.files : [])
      .map(parseAudioFile)
      .filter((f): f is AudioFile => f !== null),
    totalBytes: num(d.totalBytes),
    maxBytes: num(d.maxBytes),
  }
}

/** Erzeugt aus dem Ton-Clip eine MP3 im Ton-Ordner. */
export async function saveClipAsMp3(
  doc: TimelineDoc,
  clipId: string,
  name?: string,
): Promise<AudioFile> {
  const only = clipOnlyDoc(doc, clipId)
  if (!only) throw new Error(localizeError('Kein Ton-Clip markiert.'))
  const res = await fetch(`${API_BASE}/api/audio-library`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ doc: only, clipId, ...(name ? { name } : {}) }),
  })
  if (!res.ok) throw await readError(res)
  const file = parseAudioFile(((await res.json()) as { file?: unknown }).file)
  if (!file) throw new Error(localizeError(fallbackErrorMessage(502, null)))
  return file
}

/** Adresse der MP3 zum Abspielen bzw. (mit `download`) zum Herunterladen. */
export function audioFileUrl(id: string, download = false): string {
  return `${API_BASE}/api/audio-library/${encodeURIComponent(id)}/file${download ? '?download=1' : ''}`
}

/** Dateiname zum Herunterladen (wie der Server: ohne `:` und andere verbotene Zeichen). */
export function audioDownloadName(name: string): string {
  return `${name.replace(/:/g, '.').replace(/[<>"|?*/\\]/g, '_')}.mp3`
}

/** Legt die MP3 als Tondatei in die Medienliste (Bibliothek) des Servers. */
export async function audioFileToMedia(id: string): Promise<MediaView> {
  const res = await fetch(`${API_BASE}/api/audio-library/${encodeURIComponent(id)}/media`, {
    method: 'POST',
  })
  if (!res.ok) throw await readError(res)
  return parseMediaView(await res.json())
}

export async function deleteAudioFile(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/audio-library/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  // 404 = schon weg: gilt als gelöscht.
  if (!res.ok && res.status !== 404) throw await readError(res)
}
