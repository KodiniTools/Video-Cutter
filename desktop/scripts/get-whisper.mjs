/**
 * Richtet die Spracherkennung (whisper.cpp) für die Windows-Anwendung ein:
 * lädt whisper-cli.exe (neueste Version von github.com/ggml-org/whisper.cpp)
 * und das Modell ggml-large-v3-turbo-q5_0.bin (ca. 550 MB, Hugging Face)
 * nach %APPDATA%\Video Cutter\whisper. Die Anwendung findet beides dort von
 * selbst; ein neuer Bau oder eine .env-Zeile ist nicht nötig. Liegt das
 * Modell schon dort (z. B. per scp vom VPS kopiert), wird es nicht geladen.
 *
 * Andere Quellen: WHISPER_ZIP_URL=… (Zip mit whisper-cli.exe),
 * WHISPER_MODEL_NAME=ggml-small.bin (kleineres Modell).
 */
import { execSync } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const RELEASES = 'https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest'
const MODEL_NAME = process.env.WHISPER_MODEL_NAME || 'ggml-large-v3-turbo-q5_0.bin'
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_NAME}`

const appData =
  process.env.APPDATA ||
  (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : path.join(os.homedir(), '.config'))
const target = path.join(appData, 'Video Cutter', 'whisper')
mkdirSync(target, { recursive: true })
const exeName = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli'

/** Zip-Adresse der CPU-Fassung für Windows x64 aus der neuesten Version. */
async function zipUrl() {
  if (process.env.WHISPER_ZIP_URL) return process.env.WHISPER_ZIP_URL
  const res = await fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json' } })
  if (!res.ok) throw new Error(`GitHub antwortet mit HTTP ${res.status}.`)
  const release = await res.json()
  const assets = (release.assets ?? []).map((a) => ({
    name: String(a.name),
    url: String(a.browser_download_url),
  }))
  const pick =
    assets.find((a) => a.name === 'whisper-bin-x64.zip') ??
    assets.find(
      (a) =>
        /x64.*\.zip$/i.test(a.name) && !/cublas|cuda|vulkan|blas|arm|xcframework/i.test(a.name),
    )
  if (!pick)
    throw new Error(
      `Keine Windows-Zip in ${release.tag_name ?? 'der neuesten Version'} gefunden ` +
        `(${assets.map((a) => a.name).join(', ') || 'keine Dateien'}). ` +
        'Zip von github.com/ggml-org/whisper.cpp/releases laden und WHISPER_ZIP_URL setzen.',
    )
  return pick.url
}

/** Ordner mit whisper-cli.exe im entpackten Archiv suchen. */
function findCli(dir, depth = 0) {
  if (existsSync(path.join(dir, exeName))) return dir
  if (depth > 4) return null
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const hit = findCli(path.join(dir, e.name), depth + 1)
    if (hit) return hit
  }
  return null
}

async function download(url, file) {
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${url}): HTTP ${res.status}`)
  const part = `${file}.part`
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part))
  renameSync(part, file)
}

// 1) Programm
if (existsSync(path.join(target, exeName))) {
  console.log(`whisper-cli ist schon da: ${target}`)
} else if (process.platform !== 'win32' && !process.env.WHISPER_ZIP_URL) {
  console.log('Nicht Windows: whisper-cli bitte selbst bauen (github.com/ggml-org/whisper.cpp).')
} else {
  const url = await zipUrl()
  const tmp = path.join(os.tmpdir(), `video-cutter-whisper-${Date.now()}`)
  mkdirSync(tmp, { recursive: true })
  console.log(`Lade ${url} …`)
  const zip = path.join(tmp, 'whisper.zip')
  await download(url, zip)
  execSync(`tar -xf "${zip}" -C "${tmp}"`, { stdio: 'inherit' })
  const bin = findCli(tmp)
  if (!bin) throw new Error(`${exeName} nicht im Archiv gefunden.`)
  // Mit allen DLLs daneben kopieren.
  for (const e of readdirSync(bin))
    cpSync(path.join(bin, e), path.join(target, e), { recursive: true })
  writeFileSync(path.join(target, 'QUELLE.txt'), `${url}\n${new Date().toISOString()}\n`)
  rmSync(tmp, { recursive: true, force: true })
}

// 2) Modell
const model = path.join(target, MODEL_NAME)
if (existsSync(model)) {
  console.log(`Modell ist schon da: ${model}`)
} else {
  console.log(`Lade Modell ${MODEL_NAME} (einige hundert MB) …`)
  await download(MODEL_URL, model)
}

console.log(
  `\nFertig: ${target}\nVideo Cutter neu starten, dann sind Untertitel und Transkription aktiv.`,
)
