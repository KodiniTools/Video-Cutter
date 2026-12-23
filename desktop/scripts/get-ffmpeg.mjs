/**
 * Lädt FFmpeg für Windows (64 Bit, GPL-Build von BtbN mit libass, x264,
 * fontconfig …) und legt ffmpeg.exe und ffprobe.exe nach desktop/ffmpeg/.
 * Andere Fassung: FFMPEG_ZIP_URL=… npm run ffmpeg
 * Braucht Windows 10/11 (tar entpackt ZIP-Dateien).
 */
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_URL =
  'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-gpl-8.1.zip'
const url = process.env.FFMPEG_ZIP_URL || DEFAULT_URL

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const target = path.join(desktop, 'ffmpeg')
const tmp = path.join(os.tmpdir(), `video-cutter-ffmpeg-${Date.now()}`)
mkdirSync(tmp, { recursive: true })

console.log(`Lade ${url} …`)
const res = await fetch(url)
if (!res.ok) throw new Error(`Download fehlgeschlagen: HTTP ${res.status}`)
const zip = path.join(tmp, 'ffmpeg.zip')
writeFileSync(zip, Buffer.from(await res.arrayBuffer()))

console.log('Entpacke …')
execSync(`tar -xf "${zip}" -C "${tmp}"`, { stdio: 'inherit' })

/** bin-Ordner mit ffmpeg.exe im entpackten Archiv suchen. */
function findBin(dir, depth = 0) {
  if (existsSync(path.join(dir, 'ffmpeg.exe'))) return dir
  if (depth > 3) return null
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const hit = findBin(path.join(dir, e.name), depth + 1)
    if (hit) return hit
  }
  return null
}
const bin = findBin(tmp)
if (!bin) throw new Error('ffmpeg.exe nicht im Archiv gefunden.')

mkdirSync(target, { recursive: true })
for (const f of ['ffmpeg.exe', 'ffprobe.exe']) cpSync(path.join(bin, f), path.join(target, f))
// Lizenz mitliefern (GPL).
const license = path.join(bin, '..', 'LICENSE.txt')
if (existsSync(license)) cpSync(license, path.join(target, 'LICENSE.txt'))
writeFileSync(path.join(target, 'QUELLE.txt'), `${url}\n${new Date().toISOString()}\n`)
rmSync(tmp, { recursive: true, force: true })
console.log(`Fertig: ${target}`)
