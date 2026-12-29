// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { extractZipEntry, readZipEntries } from '@/lib/zip'
import { archiveMedia, isZipFile, mediaTypeOf } from '@/lib/mediaArchive'
import { makeZip } from './zipFixture'

const blob = (...args: Parameters<typeof makeZip>) => new Blob([makeZip(...args)])

describe('ZIP lesen', () => {
  it('liest gespeicherte und gepackte Dateien, ohne Ordner', async () => {
    const long = 'Kodini '.repeat(5000)
    const file = blob(
      [
        { path: 'ordner/', data: '' },
        { path: 'ordner/größe.txt', data: long, deflate: true },
        { path: 'b.txt', data: 'kurz' },
      ],
      'Kommentar am Ende',
    )
    const entries = await readZipEntries(file)
    expect(entries.map((e) => e.path)).toEqual(['ordner/größe.txt', 'b.txt'])
    const first = await extractZipEntry(file, entries[0], 'text/plain')
    expect(first.type).toBe('text/plain')
    expect(await first.text()).toBe(long)
    expect(await (await extractZipEntry(file, entries[1])).text()).toBe('kurz')
  })

  it('liest ZIP64 und alte DOS-Dateinamen', async () => {
    const file = blob([
      { path: 'x', rawName: new Uint8Array([0x81, 0x62, 0x65, 0x72]), data: 'ü', zip64: true },
      { path: 'y', data: 'zwei', deflate: true, zip64: true },
    ])
    const entries = await readZipEntries(file)
    expect(entries.map((e) => e.path)).toEqual(['über', 'y'])
    expect(await (await extractZipEntry(file, entries[1])).text()).toBe('zwei')
  })

  it('meldet, was nicht geht', async () => {
    await expect(readZipEntries(new Blob(['kein zip']))).rejects.toMatchObject({ code: 'invalid' })
    const whole = makeZip([{ path: 'a', data: 'a'.repeat(100) }])
    // Abgeschnittener Download: Das Ende fehlt.
    await expect(readZipEntries(new Blob([whole.slice(0, 100)]))).rejects.toMatchObject({
      code: 'invalid',
    })
    const file = blob([
      { path: 'geheim', data: 'x', encrypted: true },
      { path: 'lzma', data: 'x', method: 14 },
      // Entpackt mehr als angegeben.
      { path: 'bombe', data: 'x'.repeat(100_000), deflate: true, size: 10 },
      { path: 'muell', data: 'kein deflate', method: 8 },
    ])
    const codes = []
    for (const e of await readZipEntries(file))
      codes.push(await extractZipEntry(file, e).catch((err: { code: string }) => err.code))
    expect(codes).toEqual(['encrypted', 'method', 'invalid', 'invalid'])
    expect(await readZipEntries(blob([]))).toEqual([])
  })
})

describe('Medien im Archiv', () => {
  it('erkennt ZIP-Dateien und Medientypen nach Endung', () => {
    expect(isZipFile({ name: 'a.ZIP', type: '' })).toBe(true)
    expect(isZipFile({ name: 'a', type: 'application/x-zip-compressed' })).toBe(true)
    expect(isZipFile({ name: 'a.mp4', type: 'video/mp4' })).toBe(false)
    expect(
      ['a.JPG', 'b.mov', 'c.wav', 'd.txt', 'constructor', 'e.constructor'].map(mediaTypeOf),
    ).toEqual(['image/jpeg', 'video/quicktime', 'audio/wav', '', '', ''])
  })

  it('sortiert natürlich und lässt Systemdateien still weg', async () => {
    const paths = ['b/10.png', 'b/2.png', '__MACOSX/b/._2.png', '.DS_Store', 'x/Thumbs.db', 'l.pdf']
    const entries = await readZipEntries(blob(paths.map((path) => ({ path, data: 'x' }))))
    const { media, skipped } = archiveMedia(entries)
    expect(media.map((m) => m.name)).toEqual(['2.png', '10.png'])
    expect(skipped).toBe(1)
  })
})
