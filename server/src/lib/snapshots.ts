import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'
import { isOwnerId, ownedBy } from './owner'
import type { CompiledTimeline } from './render/compile'
import { ASS_PLACEHOLDER, FONTS_PLACEHOLDER, CompileError } from './render/compile'
import { escapeFilterPath } from './textOverlay'

/**
 * Standbild-Ordner: einzelne Bilder (Screenshots) aus der Timeline am
 * Abspielkopf, in voller Projektgröße als PNG. Wie Galerie und Ton-Ordner
 * liegt der Ordner außerhalb des Backend-Ordners und übersteht Neustarts und
 * Deploys.
 *
 * Dateien je Eintrag:
 *   <dir>/<id>.png    Bild
 *   <dir>/<id>.json   Metadaten (Name, Zeit, Größe, Maße, Zeitpunkt)
 */

export interface Snapshot {
  id: string
  /** Anzeigename ohne Endung. */
  name: string
  createdAt: number
  /** Dateigröße in Bytes. */
  size: number
  width: number
  height: number
  /** Zeitpunkt in der Timeline (Sekunden). */
  at: number
  /** Kennung des Browsers, der das Bild angelegt hat. */
  owner?: string
}

export class SnapshotsFullError extends Error {}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function isSnapshotId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v)
}

/** Anzeigename: ohne Steuerzeichen und Pfadtrenner, höchstens 120 Zeichen. */
export function cleanSnapshotName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : ''
  const cleaned = s
    .replace(/\.png$/i, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return cleaned || 'Standbild'
}

/** Dateiname zum Herunterladen (`:` aus Zeitangaben wird zum Punkt). */
export function snapshotDownloadName(name: string): string {
  return `${name.replace(/:/g, '.').replace(/[<>"|?*]/g, '_')}.png`
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Prüft eine Metadaten-Datei; `null` = unbrauchbar. */
export function parseSnapshotMeta(raw: unknown): Snapshot | null {
  if (!isRecord(raw) || !isSnapshotId(raw.id)) return null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  return {
    id: raw.id,
    name: cleanSnapshotName(raw.name),
    createdAt: n(raw.createdAt),
    size: n(raw.size),
    width: n(raw.width),
    height: n(raw.height),
    at: n(raw.at),
    ...(isOwnerId(raw.owner) ? { owner: raw.owner } : {}),
  }
}

export class SnapshotLibrary {
  private items = new Map<string, Snapshot>()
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
          const meta = parseSnapshotMeta(
            JSON.parse(await readFile(path.join(this.dir, name), 'utf8')),
          )
          if (!meta) continue
          // Metadaten ohne Bild (z. B. von Hand gelöscht) überspringen.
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
    return path.join(this.dir, `${id}.png`)
  }

  get totalBytes(): number {
    let n = 0
    for (const i of this.items.values()) n += i.size
    return n
  }

  get maxBytes(): number {
    return this.maxTotalBytes
  }

  /** Neueste zuerst; mit `owner` nur dessen Bilder. */
  list(owner?: string): Snapshot[] {
    return [...this.items.values()]
      .filter((f) => ownedBy(f, owner))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  get(id: string, owner?: string): Snapshot | undefined {
    const f = this.items.get(id)
    return f && ownedBy(f, owner) ? f : undefined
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
   * Übernimmt ein fertiges PNG (wird kopiert, das Original bleibt beim
   * Aufrufer). Wirft SnapshotsFullError, wenn das Limit erreicht ist.
   */
  async add(
    src: string,
    meta: { name: string; width: number; height: number; at: number },
    owner?: string,
  ): Promise<Snapshot> {
    await this.init()
    const { size } = await stat(src)
    if (this.totalBytes + size > this.maxTotalBytes) {
      throw new SnapshotsFullError(
        'Der Standbild-Ordner ist voll. Bitte nicht mehr benötigte Bilder löschen.',
      )
    }
    const snap: Snapshot = {
      id: randomUUID(),
      name: cleanSnapshotName(meta.name),
      createdAt: Date.now(),
      size,
      width: Math.max(0, meta.width),
      height: Math.max(0, meta.height),
      at: Math.max(0, meta.at),
      ...(owner ? { owner } : {}),
    }
    await copyFile(src, this.filePath(snap.id))
    // Metadaten zuletzt: Ein Eintrag gilt erst mit JSON als vorhanden.
    await writeFile(path.join(this.dir, `${snap.id}.json`), JSON.stringify(snap))
    this.items.set(snap.id, snap)
    return snap
  }

  async remove(id: string, owner?: string): Promise<boolean> {
    await this.init()
    const f = this.items.get(id)
    if (!f || !ownedBy(f, owner)) return false
    this.items.delete(id)
    await Promise.all(
      [this.filePath(id), path.join(this.dir, `${id}.json`)].map((p) => rm(p, { force: true })),
    )
    return true
  }
}

export const snapshotLibrary = new SnapshotLibrary(
  config.snapshotsDir,
  config.maxSnapshotsTotalBytes,
)

/**
 * FFmpeg-Argumente: genau ein Bild (das erste Bild des kompilierten Abschnitts)
 * als PNG. Der Ton wird verworfen. Das Bild wird wie bei der Wiedergabe von
 * HD-Videos üblich mit BT.709 (begrenzter Bereich) nach RGB gewandelt.
 */
export function buildSnapshotArgs(
  compiled: CompiledTimeline,
  output: string,
  text?: { assPath: string; fontsDir: string },
): string[] {
  let filter = compiled.filter
  if (compiled.ass !== undefined) {
    if (!text) throw new CompileError('Für Texte fehlen ASS-Datei oder Schriftordner.')
    filter = filter
      .replace(ASS_PLACEHOLDER, () => escapeFilterPath(text.assPath))
      .replace(FONTS_PLACEHOLDER, () => escapeFilterPath(text.fontsDir))
  }
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    ...compiled.inputs,
    '-filter_complex',
    `${filter};[vout]scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24[snap];[aout]anullsink`,
    '-map',
    '[snap]',
    '-frames:v',
    '1',
    '-f',
    'image2',
    '-c:v',
    'png',
    output,
  ]
}
