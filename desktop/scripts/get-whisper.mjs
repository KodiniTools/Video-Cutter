/**
 * Richtet die Spracherkennung (whisper.cpp) für die Windows-Anwendung ein:
 * lädt whisper-cli.exe (Version 1.9.2 von github.com/ggml-org/whisper.cpp)
 * und das Modell ggml-large-v3-turbo-q5_0.bin (ca. 550 MB, Hugging Face)
 * nach %APPDATA%\Video Cutter\whisper. Die Anwendung findet beides dort von
 * selbst; ein neuer Bau oder eine .env-Zeile ist nicht nötig. Liegt das
 * Modell schon dort (z. B. per scp vom VPS kopiert), wird es nicht geladen.
 *
 * Andere Quellen: WHISPER_ZIP_URL=… (Zip mit whisper-cli.exe),
 * WHISPER_MODEL_NAME=ggml-small.bin (kleineres Modell).
 */
import { execSync, spawnSync } from 'node:child_process'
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

// Feste Version: Nicht jede Veröffentlichung hat eine Windows-Zip (v1.9.3 bis
// v1.9.6 haben keine). Vor dem Anheben prüfen, ob whisper-bin-x64.zip dabei ist.
const DEFAULT_ZIP_URL =
  'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip'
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
  const url = process.env.WHISPER_ZIP_URL || DEFAULT_ZIP_URL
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

// Startet das Programm? 0xC0000135 = DLL fehlt (Visual-C++-Laufzeit).
if (process.platform === 'win32') {
  const probe = spawnSync(path.join(target, exeName), ['--help'], { stdio: 'ignore' })
  if (probe.status === 0xc0000135)
    console.warn(
      '\nAchtung: whisper-cli startet nicht, die Visual-C++-Laufzeit fehlt. Bitte installieren:\n' +
        'https://aka.ms/vs/17/release/vc_redist.x64.exe\n',
    )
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
