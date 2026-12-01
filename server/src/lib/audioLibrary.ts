import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'
import { isOwnerId, ownedBy } from './owner'
import { atempoFilters } from './args'
import { clipFadeFilters, envelopeFilter } from './render/compile'
import { MICROS_PER_SECOND, type DocAudioClip, type RenderDoc } from './render/doc'

/**
 * Ton-Ordner: Ton-Clips der Timeline (z. B. per „Ton lösen“ vom Video
 * getrennt) als MP3 dauerhaft auf dem Server. Wie die KI-Galerie liegt der
 * Ordner außerhalb des Backend-Ordners und übersteht Neustarts und Deploys.
 *
 * Dateien je Eintrag:
 *   <dir>/<id>.mp3    Ton
 *   <dir>/<id>.json   Metadaten (Name, Zeit, Größe, Länge)
 */

export interface AudioFile {
  id: string
  /** Anzeigename ohne Endung. */
  name: string
  createdAt: number
  /** Dateigröße in Bytes. */
  size: number
  /** Länge in Sekunden. */
  duration: number
  /** Kennung des Browsers, der die Datei angelegt hat (fehlt bei alten Einträgen). */
  owner?: string
}

export class AudioLibraryFullError extends Error {}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function isAudioFileId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v)
}

/** Anzeigename: ohne Steuerzeichen und Pfadtrenner, höchstens 120 Zeichen. */
export function cleanAudioName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : ''
  const cleaned = s
    .replace(/\.mp3$/i, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return cleaned || 'Ton'
}

/**
 * Dateiname zum Herunterladen: Zeichen, die Windows/Browser nicht erlauben,
 * werden ersetzt (`:` aus Zeitangaben wird zum Punkt).
 */
export function downloadName(name: string): string {
  return `${name.replace(/:/g, '.').replace(/[<>"|?*]/g, '_')}.mp3`
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Prüft eine Metadaten-Datei; `null` = unbrauchbar. */
export function parseAudioMeta(raw: unknown): AudioFile | null {
  if (!isRecord(raw) || !isAudioFileId(raw.id)) return null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  return {
    id: raw.id,
    name: cleanAudioName(raw.name),
    createdAt: n(raw.createdAt),
    size: n(raw.size),
    duration: n(raw.duration),
    ...(isOwnerId(raw.owner) ? { owner: raw.owner } : {}),
  }
}

export class AudioLibrary {
  private items = new Map<string, AudioFile>()
  private ready: Promise<void> | null = null

  constructor(
    private dir: string,
    private maxTotalBytes: number,
  ) {}

  /** Liest den Ordner einmal ein (legt ihn bei Bedarf an). */
  init(): Promise<void> {
    this.ready ??= (async () => {
      await mkdir(this.dir, { recursive: true })
      for (const name of await readdir(this.dir)) {
        if (!name.endsWith('.json')) continue
        try {
          const meta = parseAudioMeta(JSON.parse(await readFile(path.join(this.dir, name), 'utf8')))
          if (!meta) continue
          // Metadaten ohne MP3 (z. B. von Hand gelöscht) überspringen.
          await stat(this.filePath(meta.id))
          this.items.set(meta.id, meta)
        } catch {
          /* kaputter Eintrag – ignorieren */
        }
      }
    })()
    return this.ready
  }

  filePath(id: string): string {
    return path.join(this.dir, `${id}.mp3`)
  }

  get totalBytes(): number {
    let n = 0
    for (const i of this.items.values()) n += i.size
    return n
  }

  get maxBytes(): number {
    return this.maxTotalBytes
  }

  /** Neueste zuerst; mit `owner` nur dessen Dateien. */
  list(owner?: string): AudioFile[] {
    return [...this.items.values()]
      .filter((f) => ownedBy(f, owner))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  get(id: string, owner?: string): AudioFile | undefined {
    const f = this.items.get(id)
    return f && ownedBy(f, owner) ? f : undefined
  }

  /** Belegter Speicher eines Besitzers. */
  bytesOf(owner?: string): number {
    let n = 0
    for (const i of this.items.values()) if (ownedBy(i, owner)) n += i.size
    return n
  }

  /** Alte Einträge ohne Besitzer übernehmen; liefert die Anzahl. */
  async adoptUnowned(owner: string): Promise<number> {
    await this.init()
    let n = 0
    for (const f of this.items.values()) {
      if (f.owner) continue
      f.owner = owner
      await writeFile(path.join(this.dir, `${f.id}.json`), JSON.stringify(f))
      n++
    }
    return n
  }

  /**
   * Übernimmt eine fertige MP3 (wird kopiert, das Original bleibt beim
   * Aufrufer). Wirft AudioLibraryFullError, wenn das Limit erreicht ist.
   */
  async add(src: string, name: string, duration: number, owner?: string): Promise<AudioFile> {
    await this.init()
    const { size } = await stat(src)
    if (this.totalBytes + size > this.maxTotalBytes) {
      throw new AudioLibraryFullError(
        'Der Ton-Ordner ist voll. Bitte nicht mehr benötigte Dateien löschen.',
      )
    }
    const file: AudioFile = {
      id: randomUUID(),
      name: cleanAudioName(name),
      createdAt: Date.now(),
      size,
      duration: Math.max(0, duration),
      ...(owner ? { owner } : {}),
    }
    await copyFile(src, this.filePath(file.id))
    // Metadaten zuletzt: Ein Eintrag gilt erst mit JSON als vorhanden.
    await writeFile(path.join(this.dir, `${file.id}.json`), JSON.stringify(file))
    this.items.set(file.id, file)
    return file
  }

  async remove(id: string, owner?: string): Promise<boolean> {
    await this.init()
    const f = this.items.get(id)
    if (!f || !ownedBy(f, owner)) return false
    this.items.delete(id)
    await Promise.all(
      [this.filePath(id), path.join(this.dir, `${id}.json`)].map((f) => rm(f, { force: true })),
    )
    return true
  }
}

export const audioLibrary = new AudioLibrary(
  config.audioLibraryDir,
  config.maxAudioLibraryTotalBytes,
)

/** Ton-Clip mit dieser ID im Dokument; `null`, wenn es keiner ist. */
export function findAudioClip(doc: RenderDoc, clipId: string): DocAudioClip | null {
  for (const track of doc.tracks) {
    if (track.kind !== 'audio') continue
    const clip = track.clips.find((c) => c.id === clipId)
    if (clip) return clip
  }
  return null
}

/** Abtastrate der MP3 (Standard für Musikdateien). */
export const MP3_SAMPLE_RATE = 44100
export const MP3_BITRATE = '192k'

const sec = (t: number) => (t / MICROS_PER_SECOND).toFixed(6)

/**
 * FFmpeg-Argumente: genau der Bereich des Clips (Quelle ab `sourceIn`, so lang
 * wie auf der Timeline) mit seinem Tempo, seiner Lautstärke, Kurve und Blende –
 * so, wie er im Export klingt, aber ohne Spur-Lautstärke, Absenken und
 * Gesamtlautstärke (die gehören zur Mischung, nicht zum Ton selbst).
 */
export function buildClipMp3Args(clip: DocAudioClip, input: string, output: string): string[] {
  const span = (clip.duration * clip.speed) / MICROS_PER_SECOND
  const steps = [
    'asetpts=PTS-STARTPTS',
    ...envelopeFilter(clip.envelope ?? [], clip.sourceIn / MICROS_PER_SECOND),
    ...atempoFilters(clip.speed),
    `aresample=${MP3_SAMPLE_RATE}`,
    'aformat=sample_fmts=fltp:channel_layouts=stereo',
    ...(Math.abs(clip.gain - 1) > 1e-6 ? [`volume=${clip.gain.toFixed(6)}`] : []),
    ...clipFadeFilters(clip, 0, clip.duration),
    'apad',
    `atrim=duration=${sec(clip.duration)}`,
    'asetpts=PTS-STARTPTS',
  ]
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    sec(clip.sourceIn),
    // Etwas Reserve hinter dem Ende: Die genaue Länge schneidet der Filter.
    '-t',
    (span + 0.5).toFixed(6),
    '-i',
    input,
    '-vn',
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-af',
    steps.join(','),
    '-c:a',
    'libmp3lame',
    '-b:a',
    MP3_BITRATE,
    '-ar',
    String(MP3_SAMPLE_RATE),
    '-ac',
    '2',
    '-f',
    'mp3',
    '-y',
    output,
  ]
}
