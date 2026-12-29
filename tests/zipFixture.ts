import { deflateRawSync } from 'node:zlib'

export interface FixtureEntry {
  path: string
  data: string | Uint8Array
  deflate?: boolean
  encrypted?: boolean
  /** Abweichendes Packverfahren im Kopf. */
  method?: number
  /** Abweichende Größenangabe (entpackt). */
  size?: number
  /** Name als Rohbytes (z. B. alte DOS-Kodierung). */
  rawName?: Uint8Array
  /** Größen und Lage im ZIP64-Zusatzfeld ablegen. */
  zip64?: boolean
}

/** Kleines ZIP-Archiv für Tests bauen (Prüfsummen bleiben 0). */
export function makeZip(entries: readonly FixtureEntry[], comment = ''): Uint8Array<ArrayBuffer> {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const raw = Buffer.from(e.data as Uint8Array)
    const body = e.deflate ? deflateRawSync(raw) : raw
    const name = e.rawName ? Buffer.from(e.rawName) : Buffer.from(e.path)
    const size = e.size ?? raw.length
    const flags = e.encrypted ? 1 : 0
    const method = e.method ?? (e.deflate ? 8 : 0)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(name.length, 26)
    const extra = Buffer.alloc(e.zip64 ? 28 : 0)
    if (e.zip64) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(24, 2)
      extra.writeBigUInt64LE(BigInt(size), 4)
      extra.writeBigUInt64LE(BigInt(body.length), 12)
      extra.writeBigUInt64LE(BigInt(offset), 20)
    }
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(flags, 8)
    head.writeUInt16LE(method, 10)
    head.writeUInt32LE(e.zip64 ? 0xffffffff : body.length, 20)
    head.writeUInt32LE(e.zip64 ? 0xffffffff : size, 24)
    head.writeUInt16LE(name.length, 28)
    head.writeUInt16LE(extra.length, 30)
    head.writeUInt32LE(e.zip64 ? 0xffffffff : offset, 42)
    locals.push(local, name, body)
    central.push(head, name, extra)
    offset += 30 + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  const note = Buffer.from(comment)
  end.writeUInt16LE(note.length, 20)
  const parts = [...locals, directory]
  if (entries.some((e) => e.zip64)) {
    const end64 = Buffer.alloc(56)
    end64.writeUInt32LE(0x06064b50, 0)
    end64.writeBigUInt64LE(BigInt(entries.length), 32)
    end64.writeBigUInt64LE(BigInt(directory.length), 40)
    end64.writeBigUInt64LE(BigInt(offset), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8)
    end.writeUInt16LE(0xffff, 10)
    end.writeUInt32LE(0xffffffff, 12)
    end.writeUInt32LE(0xffffffff, 16)
    parts.push(end64, locator)
  }
  return new Uint8Array(Buffer.concat([...parts, end, note]))
}
