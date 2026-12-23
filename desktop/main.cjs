'use strict'
/**
 * Video Cutter als Windows-Anwendung (Electron).
 *
 * Ablauf: Der mitgelieferte Server (server/dist/index.js, derselbe Code wie
 * auf dem VPS) startet als eigener Node-Prozess auf 127.0.0.1 und liefert die
 * gebaute Oberfläche (web/) mit aus. Das Fenster öffnet diese lokale Adresse.
 * FFmpeg/FFprobe liegen im Ordner ffmpeg/ neben der Anwendung.
 *
 * Daten: Projekte, Galerie, Ton- und Standbild-Ordner liegen wie auf dem
 * Server unter %USERPROFILE%\.video-cutter, der Arbeitsordner (Uploads,
 * Vorschau-Zwischenspeicher) unter %APPDATA%\Video Cutter\work.
 * Eigene Einstellungen (z. B. ANTHROPIC_API_KEY) in %APPDATA%\Video Cutter\.env.
 */
const { app, BrowserWindow, dialog, shell, utilityProcess } = require('electron')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const os = require('node:os')

/** Feste Adresse: Einstellungen im Browser-Speicher gelten pro Port. */
const PREFERRED_PORT = Number(process.env.VIDEO_CUTTER_PORT) || 39015
const HOST = '127.0.0.1'
const START_TIMEOUT_MS = 60_000

/** Mitgelieferte Teile: im Paket unter resources/, beim Entwickeln unter stage/. */
function resourcePath(...parts) {
  const base = app.isPackaged ? process.resourcesPath : path.join(__dirname, 'stage')
  return path.join(base, ...parts)
}
function ffmpegPath(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name
  const base = app.isPackaged ? process.resourcesPath : __dirname
  const bundled = path.join(base, 'ffmpeg', exe)
  // Ohne mitgeliefertes FFmpeg: das aus dem PATH (z. B. beim Entwickeln unter Linux).
  return fs.existsSync(bundled) ? bundled : name
}

/**
 * Spracherkennung: whisper.cpp aus %APPDATA%\Video Cutter\whisper (von
 * `npm run whisper` eingerichtet). Liegt dort nichts, bleibt sie aus; eigene
 * WHISPER_*-Zeilen in der .env gehen vor.
 */
function whisperEnv(userData) {
  const dir = path.join(userData, 'whisper')
  const cli = path.join(dir, process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli')
  if (!fs.existsSync(cli)) return {}
  let models = []
  try {
    models = fs.readdirSync(dir).filter((f) => /^ggml-.*\.bin$/.test(f))
  } catch {
    return {}
  }
  if (!models.length) return {}
  const model = models.find((f) => f.includes('large-v3-turbo')) ?? models.sort()[0]
  return {
    WHISPER_CLI: cli,
    WHISPER_MODEL: path.join(dir, model),
    WHISPER_THREADS: String(Math.max(1, Math.min(8, os.cpus().length - 1))),
  }
}

/** Ist der Port frei? */
function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => srv.close(() => resolve(true)))
    srv.listen(port, HOST)
  })
}

/** Bevorzugter Port, sonst der nächste freie (dann gelten frische Browser-Einstellungen). */
async function pickPort() {
  for (let p = PREFERRED_PORT; p < PREFERRED_PORT + 20; p++) {
    if (await portFree(p)) return p
  }
  throw new Error(`Kein freier Port ab ${PREFERRED_PORT}.`)
}

/** Einfache .env-Datei lesen (SCHLÜSSEL=Wert, # Kommentare). */
function readEnvFile(file) {
  const out = {}
  if (!fs.existsSync(file)) return out
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line)
    if (!m) continue
    out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2')
  }
  return out
}

let serverProc = null
let serverLog = []
let quitting = false

function startServer(port) {
  const userData = app.getPath('userData')
  const workDir = path.join(userData, 'work')
  fs.mkdirSync(workDir, { recursive: true })
  // Der Windows-Editor speichert gern als „.env.txt“: die gilt dann auch.
  const envFile = ['.env', '.env.txt']
    .map((n) => path.join(userData, n))
    .find((f) => fs.existsSync(f))
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    HOST,
    STATIC_DIR: resourcePath('web'),
    ALLOWED_ORIGINS: `http://${HOST}:${port},http://localhost:${port}`,
    TMP_DIR: workDir,
    FFMPEG_PATH: ffmpegPath('ffmpeg'),
    FFPROBE_PATH: ffmpegPath('ffprobe'),
    // Ein Nutzer am eigenen Rechner: ein gemeinsamer Bereich, keine Ratenlimits.
    OWNER_MODE: 'shared',
    RATE_LIMIT_WRITE_MAX: '100000',
    RATE_LIMIT_READ_MAX: '1000000',
    AI_DAILY_PER_BROWSER: '0',
    AI_DAILY_TOTAL: '0',
    ...whisperEnv(userData),
    // Eigene Werte (API-Schlüssel, Grenzen) gewinnen.
    ...(envFile ? readEnvFile(envFile) : {}),
  }
  serverLog = []
  serverProc = utilityProcess.fork(resourcePath('server', 'dist', 'index.js'), [], {
    cwd: userData,
    env,
    stdio: 'pipe',
    serviceName: 'Video Cutter Server',
  })
  const keep = (chunk) => {
    const text = chunk.toString()
    process.stdout.write(text)
    serverLog.push(text)
    if (serverLog.length > 200) serverLog.shift()
  }
  serverProc.stdout?.on('data', keep)
  serverProc.stderr?.on('data', keep)
  serverProc.on('exit', (code) => {
    serverProc = null
    if (quitting) return
    dialog.showErrorBox(
      'Video Cutter',
      `Der Server wurde unerwartet beendet (Code ${code}).\n\n${serverLog.slice(-20).join('')}`,
    )
    app.quit()
  })
}

/** Warten, bis /api/health antwortet. */
async function waitForServer(port) {
  const url = `http://${HOST}:${port}/api/health`
  const until = Date.now() + START_TIMEOUT_MS
  while (Date.now() < until) {
    if (!serverProc) throw new Error('Server beendet.')
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // startet noch
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('Der Server antwortet nicht.')
}

function createWindow(port) {
  const origin = `http://${HOST}:${port}`
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 700,
    title: 'Video Cutter',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // Fremde Links (Blog, Hilfe …) im Standard-Browser öffnen, nicht im Fenster.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(origin)) void shell.openExternal(url)
    return { action: url.startsWith(origin) ? 'allow' : 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin)) {
      event.preventDefault()
      void shell.openExternal(url)
    }
  })
  // Der Editor warnt per beforeunload vor ungespeicherten Änderungen. Electron
  // zeigt dafür keine Rückfrage und hält das Fenster einfach offen; deshalb
  // hier selbst fragen.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      title: 'Video Cutter',
      message: 'Es gibt ungespeicherte Änderungen.',
      detail:
        'Beim Schließen gehen sie verloren. Zum Sichern „Abbrechen“ wählen und das Projekt speichern.',
      buttons: ['Ohne Speichern schließen', 'Abbrechen'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    // preventDefault übergeht die Sperre der Seite: Das Fenster schließt.
    if (choice === 0) event.preventDefault()
  })
  void win.loadURL(`${origin}/`)
}

/** Server sauber herunterfahren (Windows kennt kein SIGTERM). */
function stopServer() {
  const proc = serverProc
  if (!proc) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.kill()
      resolve()
    }, 8000)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    proc.postMessage('shutdown')
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(async () => {
    try {
      const port = await pickPort()
      startServer(port)
      await waitForServer(port)
      createWindow(port)
    } catch (err) {
      dialog.showErrorBox(
        'Video Cutter',
        `Start fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}\n\n${serverLog
          .slice(-20)
          .join('')}`,
      )
      quitting = true
      await stopServer()
      app.quit()
    }
  })

  app.on('window-all-closed', () => app.quit())

  app.on('before-quit', (event) => {
    if (quitting || !serverProc) return
    event.preventDefault()
    quitting = true
    void stopServer().then(() => app.quit())
  })
}
