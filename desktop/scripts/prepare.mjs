/**
 * Baut alles, was die Windows-Anwendung mitbringt, in den Ordner stage/:
 *
 *   stage/web     gebaute Oberfläche (vite build, Basis "/", API auf derselben Adresse)
 *   stage/server  gebauter Server (tsc) + nur die Laufzeit-Abhängigkeiten
 *                 + Schriften (server/fonts, eigene Schriften aus src/assets/fonts)
 *
 * und prüft, ob ffmpeg/ffmpeg.exe und ffmpeg/ffprobe.exe vorhanden sind
 * (sonst: npm run ffmpeg). Aufruf aus desktop/: node scripts/prepare.mjs
 */
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(desktop, '..')
const stage = path.join(desktop, 'stage')
const win = process.platform === 'win32'

function run(cmd, cwd, env = {}) {
  console.log(`\n> ${cmd}   (${path.relative(repo, cwd) || '.'})`)
  execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })
}

// 1) Oberfläche: Basis "/" und API ohne Unterordner (die Anwendung läuft auf 127.0.0.1).
run('npm ci --include=dev', repo)
run('npm run build', repo, {
  VITE_BASE: '/',
  VITE_API_BASE: '',
  VITE_OUT_DIR: path.join(stage, 'web'),
})

// 2) Server bauen.
const server = path.join(repo, 'server')
run('npm ci --include=dev', server)
run('npm run build', server)

// 3) Server bereitstellen: dist + package.json/-lock, nur Laufzeit-Abhängigkeiten.
const stageServer = path.join(stage, 'server')
rmSync(stageServer, { recursive: true, force: true })
mkdirSync(stageServer, { recursive: true })
cpSync(path.join(server, 'dist'), path.join(stageServer, 'dist'), { recursive: true })
for (const f of ['package.json', 'package-lock.json']) {
  cpSync(path.join(server, f), path.join(stageServer, f))
}
run('npm ci --omit=dev --ignore-scripts', stageServer)

// 4) Schriften wie auf dem VPS (deploy.sh): fonts/ und fonts/custom.
cpSync(path.join(server, 'fonts'), path.join(stageServer, 'fonts'), { recursive: true })
const custom = path.join(repo, 'src', 'assets', 'fonts')
if (existsSync(custom)) {
  cpSync(custom, path.join(stageServer, 'fonts', 'custom'), { recursive: true })
}

// 5) FFmpeg vorhanden?
const exe = (n) => path.join(desktop, 'ffmpeg', win ? `${n}.exe` : n)
const missing = ['ffmpeg', 'ffprobe'].filter((n) => !existsSync(exe(n)))
if (missing.length > 0) {
  console.warn(
    `\nHinweis: ${missing.join(' und ')} fehlt in desktop/ffmpeg/. ` +
      'Mit "npm run ffmpeg" herunterladen, sonst nutzt die Anwendung FFmpeg aus dem PATH.',
  )
}
console.log(`\nFertig: ${path.relative(repo, stage)}`)
