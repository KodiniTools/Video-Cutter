import type { ZipEntry } from './zip'

/** Dateiauswahl: diese Endung bzw. diese Typen öffnen den Entpacker. */
export const ZIP_ACCEPT = '.zip,application/zip,application/x-zip-compressed'

/** Ist die Datei ein ZIP-Archiv (nach Typ oder Endung)? */
export function isZipFile(file: Pick<File, 'type' | 'name'>): boolean {
  return (
    file.type === 'application/zip' ||
    file.type === 'application/x-zip-compressed' ||
    /\.zip$/i.test(file.name)
  )
}

/** Dateien im Archiv haben keinen Typ; er folgt aus der Endung. */
const TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  wma: 'audio/x-ms-wma',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  mts: 'video/mp2t',
  m2ts: 'video/mp2t',
  flv: 'video/x-flv',
  '3gp': 'video/3gpp',
  ogv: 'video/ogg',
}

/** Medientyp nach Endung; leer, wenn die Medienliste die Datei nicht annimmt. */
export function mediaTypeOf(name: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? ''
  return Object.hasOwn(TYPES, ext) ? TYPES[ext] : ''
}

export interface ArchiveMedia {
  entry: ZipEntry
  /** Dateiname ohne Ordner. */
  name: string
  type: string
}

/**
 * Bilder, Ton und Videos eines Archivs in natürlicher Reihenfolge (Bild 2 vor
 * Bild 10), auch aus Unterordnern. `skipped` zählt alle übrigen Dateien;
 * unsichtbare Systemdateien (macOS, `.DS_Store`, `Thumbs.db`) zählen nicht.
 */
export function archiveMedia(entries: readonly ZipEntry[]): {
  media: ArchiveMedia[]
  skipped: number
} {
  const media: ArchiveMedia[] = []
  let skipped = 0
  for (const entry of entries) {
    const parts = entry.path.split('/')
    const name = parts[parts.length - 1]
    if (
      parts[0] === '__MACOSX' ||
      name.startsWith('.') ||
      /^(thumbs\.db|desktop\.ini)$/i.test(name)
    )
      continue
    const type = mediaTypeOf(name)
    if (type) media.push({ entry, name, type })
    else skipped++
  }
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  media.sort((a, b) => order.compare(a.entry.path, b.entry.path))
  return { media, skipped }
}
