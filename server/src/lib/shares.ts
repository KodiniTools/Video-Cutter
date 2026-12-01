import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile, link, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'
import { isOwnerId, ownedBy } from './owner'

/**
 * Geteilte Videos: Fertig exportierte Videos, die dauerhaft auf dem Server
 * bleiben und über einen geheimen Link ohne Anmeldung abrufbar sind
 * (`GET /api/share/:token`). Wer den Link löscht, nimmt das Video zurück.
 *
 * Dateien je Eintrag:
 *   <dir>/<id>.<ext>   Video
 *   <dir>/<id>.json    Metadaten (Name, Link-Schlüssel, Zeit, Größe, Länge)
 */

export interface SharedVideo {
  id: string
  /** Geheimer Schlüssel im Link (zufällig, nicht erratbar). */
  token: string
  /** Dateiname mit Endung. */
  name: string
  ext: string
  createdAt: number
  size: number
  /** Länge in Sekunden (0 = unbekannt). */
  duration: number
  /** Kennung des Browsers, der das Video geteilt hat (fehlt bei alten Einträgen). */
  owner?: string
}

export class SharesFullError extends Error {}

export const SHARE_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/

export function isShareId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v)
}

export function isShareToken(v: unknown): v is string {
  return typeof v === 'string' && TOKEN_RE.test(v)
}

/** Endung der Datei (nur bekannte Container), sonst mp4. */
export function shareExt(file: string): string {
  const ext = path.extname(file).slice(1).toLowerCase()
  return SHARE_MIME[ext] ? ext : 'mp4'
}

/** Dateiname ohne Steuerzeichen, Pfadtrenner und in Windows verbotene Zeichen. */
export function cleanShareName(raw: unknown, ext: string): string {
  const base = (typeof raw === 'string' ? raw : '')
    .replace(/\.[^.]+$/, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\<>:"|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
  return `${base || 'video'}.${ext}`
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Prüft eine Metadaten-Datei; `null` = unbrauchbar. */
export function parseShareMeta(raw: unknown): SharedVideo | null {
  if (!isRecord(raw) || !isShareId(raw.id) || !isShareToken(raw.token)) return null
  const ext = typeof raw.ext === 'string' && SHARE_MIME[raw.ext] ? raw.ext : null
  if (!ext) return null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  return {
    id: raw.id,
    token: raw.token,
    name: cleanShareName(raw.name, ext),
    ext,
    createdAt: n(raw.createdAt),
    size: n(raw.size),
    duration: n(raw.duration),
    ...(isOwnerId(raw.owner) ? { owner: raw.owner } : {}),
  }
}

export class ShareStore {
  private items = new Map<string, SharedVideo>()
  private byToken = new Map<string, SharedVideo>()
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
          const meta = parseShareMeta(JSON.parse(await readFile(path.join(this.dir, name), 'utf8')))
          if (!meta) continue
          // Metadaten ohne Video (z. B. von Hand gelöscht) überspringen.
          await stat(this.filePath(meta))
          this.items.set(meta.id, meta)
          this.byToken.set(meta.token, meta)
        } catch {
          /* kaputter Eintrag – ignorieren */
        }
      }
    })()
    return this.ready
  }

  filePath(v: SharedVideo): string {
    return path.join(this.dir, `${v.id}.${v.ext}`)
  }

  get totalBytes(): number {
    let n = 0
    for (const i of this.items.values()) n += i.size
    return n
  }

  get maxBytes(): number {
    return this.maxTotalBytes
  }

  /** Neueste zuerst; mit `owner` nur dessen Videos. */
  list(owner?: string): SharedVideo[] {
    return [...this.items.values()]
      .filter((v) => ownedBy(v, owner))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  get(id: string, owner?: string): SharedVideo | undefined {
    const v = this.items.get(id)
    return v && ownedBy(v, owner) ? v : undefined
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
    for (const v of this.items.values()) {
      if (v.owner) continue
      v.owner = owner
      await writeFile(path.join(this.dir, `${v.id}.json`), JSON.stringify(v))
      n++
    }
    return n
  }

  getByToken(token: string): SharedVideo | undefined {
    return this.byToken.get(token)
  }

  /**
   * Übernimmt ein fertiges Video; das Original bleibt beim Aufrufer (auf
   * derselben Platte ohne Kopieren, sonst als Kopie). Wirft SharesFullError,
   * wenn das Limit erreicht ist.
   */
  async add(src: string, name: string, duration: number, owner?: string): Promise<SharedVideo> {
    await this.init()
    const { size } = await stat(src)
    if (this.totalBytes + size > this.maxTotalBytes) {
      throw new SharesFullError(
        'Der Speicher für geteilte Videos ist voll. Bitte nicht mehr benötigte Links löschen.',
      )
    }
    const ext = shareExt(name)
    const video: SharedVideo = {
      id: randomUUID(),
      token: randomBytes(24).toString('base64url'),
      name: cleanShareName(name, ext),
      ext,
      createdAt: Date.now(),
      size,
      duration: Math.max(0, duration),
      ...(owner ? { owner } : {}),
    }
    const file = this.filePath(video)
    await link(src, file).catch(() => copyFile(src, file))
    // Metadaten zuletzt: Ein Eintrag gilt erst mit JSON als vorhanden.
    await writeFile(path.join(this.dir, `${video.id}.json`), JSON.stringify(video))
    this.items.set(video.id, video)
    this.byToken.set(video.token, video)
    return video
  }

  /** Löscht das Video; der Link ist danach ungültig. */
  async remove(id: string, owner?: string): Promise<boolean> {
    await this.init()
    const video = this.items.get(id)
    if (!video || !ownedBy(video, owner)) return false
    this.items.delete(id)
    this.byToken.delete(video.token)
    await Promise.all(
      [this.filePath(video), path.join(this.dir, `${id}.json`)].map((f) => rm(f, { force: true })),
    )
    return true
  }
}

export const shareStore = new ShareStore(config.sharesDir, config.maxSharesTotalBytes)
