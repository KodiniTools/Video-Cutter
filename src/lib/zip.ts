/**
 * ZIP-Archive im Browser lesen, ohne sie ganz in den Speicher zu laden: Das
 * Inhaltsverzeichnis steht am Ende der Datei, jeder Eintrag wird einzeln über
 * `Blob.slice` geholt und mit `DecompressionStream` entpackt. ZIP64 (über 4 GB
 * oder 65 535 Einträge) wird gelesen; verschlüsselte Einträge und andere
 * Verfahren als „gespeichert“ und Deflate nicht.
 */

/**
 * `invalid`: kein (vollständiges) ZIP oder beschädigt · `encrypted`: mit
 * Passwort · `method`: unbekanntes Packverfahren · `browser`: Browser kann
 * Deflate nicht entpacken.
 */
export type ZipErrorCode = 'invalid' | 'encrypted' | 'method' | 'browser'

export class ZipError extends Error {
  constructor(
    readonly code: ZipErrorCode,
    message: string = code,
  ) {
    super(message)
    this.name = 'ZipError'
  }
}

export interface ZipEntry {
  /** Pfad im Archiv, mit `/` getrennt. */
  path: string
  /** Größe entpackt (Bytes). */
  size: number
  compressedSize: number
  /** 0 = gespeichert, 8 = Deflate. */
  method: number
  encrypted: boolean
  /** Beginn des lokalen Kopfes in der Datei. */
  offset: number
}

const EOCD = 0x06054b50
const EOCD64 = 0x06064b50
const EOCD64_LOCATOR = 0x07064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const EOCD_SIZE = 22
/** Größter Kommentar am Archivende. */
const MAX_COMMENT = 0xffff
/** Obergrenze fürs Inhaltsverzeichnis: schützt vor unsinnigen Angaben. */
const MAX_DIRECTORY = 64 * 1024 * 1024

/** Zeichen 128–255 der DOS-Zeichentabelle 437 (ältere ZIP-Programme). */
const CP437 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0'

function decodeName(bytes: Uint8Array): string {
  try {
    // Viele Programme schreiben UTF-8, ohne es im Kopf anzugeben.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return Array.from(bytes, (b) => (b < 128 ? String.fromCharCode(b) : CP437[b - 128])).join('')
  }
}

async function view(file: Blob, start: number, end: number): Promise<DataView> {
  if (start < 0 || end > file.size || end < start) throw new ZipError('invalid')
  return new DataView(await file.slice(start, end).arrayBuffer())
}

function u64(v: DataView, at: number): number {
  const n = Number(v.getBigUint64(at, true))
  if (!Number.isSafeInteger(n)) throw new ZipError('invalid')
  return n
}

/** Lage des Inhaltsverzeichnisses aus dem Archivende lesen. */
async function findDirectory(file: Blob): Promise<{ start: number; size: number; count: number }> {
  const tailStart = Math.max(0, file.size - EOCD_SIZE - MAX_COMMENT)
  const tail = await view(file, tailStart, file.size)
  for (let at = tail.byteLength - EOCD_SIZE; at >= 0; at--) {
    if (tail.getUint32(at, true) !== EOCD) continue
    // Der Kommentar muss in die Datei passen, sonst ist es ein Zufallstreffer.
    if (at + EOCD_SIZE + tail.getUint16(at + 20, true) > tail.byteLength) continue
    const count = tail.getUint16(at + 10, true)
    const size = tail.getUint32(at + 12, true)
    const start = tail.getUint32(at + 16, true)
    if (count !== 0xffff && size !== 0xffffffff && start !== 0xffffffff)
      return { start, size, count }
    const locatorAt = tailStart + at - 20
    if (locatorAt < 0) return { start, size, count }
    const locator = await view(file, locatorAt, locatorAt + 20)
    if (locator.getUint32(0, true) !== EOCD64_LOCATOR) return { start, size, count }
    const endAt = u64(locator, 8)
    const end = await view(file, endAt, endAt + 56)
    if (end.getUint32(0, true) !== EOCD64) throw new ZipError('invalid')
    return { count: u64(end, 32), size: u64(end, 40), start: u64(end, 48) }
  }
  throw new ZipError('invalid')
}

/** Alle Dateien des Archivs (ohne Ordner). Wirft `ZipError`. */
export async function readZipEntries(file: Blob): Promise<ZipEntry[]> {
  const dir = await findDirectory(file)
  if (dir.size > MAX_DIRECTORY) throw new ZipError('invalid')
  const v = await view(file, dir.start, dir.start + dir.size)
  const entries: ZipEntry[] = []
  let at = 0
  for (let i = 0; i < dir.count; i++) {
    if (at + 46 > v.byteLength || v.getUint32(at, true) !== CENTRAL) throw new ZipError('invalid')
    const flags = v.getUint16(at + 8, true)
    const nameLength = v.getUint16(at + 28, true)
    const extraLength = v.getUint16(at + 30, true)
    const next = at + 46 + nameLength + extraLength + v.getUint16(at + 32, true)
    if (next > v.byteLength) throw new ZipError('invalid')
    let compressedSize = v.getUint32(at + 20, true)
    let size = v.getUint32(at + 24, true)
    let offset = v.getUint32(at + 42, true)
    // ZIP64: Werte, die nicht in 32 Bit passen, stehen im Zusatzfeld 0x0001.
    const extraEnd = at + 46 + nameLength + extraLength
    for (let x = at + 46 + nameLength; x + 4 <= extraEnd;) {
      const id = v.getUint16(x, true)
      const end = x + 4 + v.getUint16(x + 2, true)
      if (end > extraEnd) break
      if (id === 1) {
        let p = x + 4
        const take = (): number => {
          if (p + 8 > end) throw new ZipError('invalid')
          p += 8
          return u64(v, p - 8)
        }
        if (size === 0xffffffff) size = take()
        if (compressedSize === 0xffffffff) compressedSize = take()
        if (offset === 0xffffffff) offset = take()
      }
      x = end
    }
    const path = decodeName(new Uint8Array(v.buffer, at + 46, nameLength)).replaceAll('\\', '/')
    if (path && !path.endsWith('/'))
      entries.push({
        path,
        size,
        compressedSize,
        method: v.getUint16(at + 10, true),
        encrypted: (flags & 1) !== 0,
        offset,
      })
    at = next
  }
  return entries
}

/** Einen Eintrag entpacken. Wirft `ZipError` bzw. den Abbruch des Signals. */
export async function extractZipEntry(
  file: Blob,
  entry: ZipEntry,
  type = '',
  signal?: AbortSignal,
): Promise<Blob> {
  signal?.throwIfAborted()
  if (entry.encrypted) throw new ZipError('encrypted')
  if (entry.method !== 0 && entry.method !== 8) throw new ZipError('method')
  const head = await view(file, entry.offset, entry.offset + 30)
  if (head.getUint32(0, true) !== LOCAL) throw new ZipError('invalid')
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true)
  const end = start + entry.compressedSize
  if (end > file.size) throw new ZipError('invalid')
  const packed = file.slice(start, end, type)
  if (entry.method === 0) {
    if (entry.size !== entry.compressedSize) throw new ZipError('invalid')
    return packed
  }
  let inflate: DecompressionStream
  try {
    inflate = new DecompressionStream('deflate-raw')
  } catch {
    // Ältere Browser kennen die Schnittstelle oder „deflate-raw“ nicht.
    throw new ZipError('browser')
  }
  let written = 0
  // Nie mehr entpacken als angegeben (beschädigte Archive, „ZIP-Bomben“).
  const guard = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      written += chunk.byteLength
      if (written > entry.size) throw new ZipError('invalid')
      controller.enqueue(chunk)
    },
  })
  try {
    const stream = packed.stream().pipeThrough(inflate, { signal }).pipeThrough(guard)
    const blob = await new Response(stream, { headers: { 'Content-Type': type } }).blob()
    if (blob.size !== entry.size) throw new ZipError('invalid')
    return blob
  } catch (err) {
    signal?.throwIfAborted()
    throw err instanceof ZipError ? err : new ZipError('invalid')
  }
}
