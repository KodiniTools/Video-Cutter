import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'
import { derivedStore } from './derived'
import { isMediaId, mediaStore, type MediaStore } from './media'

/**
 * Szenenwechsel eines Videos (ohne KI-Dienst): FFmpeg vergleicht jedes Bild
 * mit dem vorigen (`select` mit `scene`) und gibt je Bild einen Wert 0…1 aus.
 * Gespeichert werden alle Bilder ab `MIN_SCENE_SCORE`; welche davon als
 * Wechsel zählen, entscheidet der Browser mit seiner Empfindlichkeit.
 *
 * Die Zeit eines Eintrags ist der Anfang des ersten Bildes der neuen Szene,
 * gemessen ab dem ersten Bild der Datei – ein Schnitt dort liegt genau
 * zwischen dem letzten alten und dem ersten neuen Bild.
 */

/** Kleinster gespeicherter Wert (darunter: Rauschen, leichte Bewegung). */
export const MIN_SCENE_SCORE = 0.05
/** Breite der Analyse-Bilder (px); reicht für den Vergleich und ist schnell. */
export const SCENE_FRAME_WIDTH = 160
/** Länger wird nicht analysiert (Sekunden). */
export const MAX_SCENE_SECONDS = 2 * 60 * 60

export interface SceneCut {
  /** Sekunden ab dem ersten Bild der Datei. */
  t: number
  /** Stärke des Wechsels 0…1. */
  score: number
}

export interface SceneAnalysis {
  /** Untersuchte Dauer (s). */
  duration: number
  /** Bildrate der Analyse (Bilder je Sekunde), 0 = unbekannt. */
  fps: number
  /** Kandidaten, aufsteigend nach Zeit. */
  cuts: SceneCut[]
}

export function buildSceneArgs(input: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-i',
    input,
    '-t',
    String(MAX_SCENE_SECONDS),
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    `scale=${SCENE_FRAME_WIDTH}:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-`,
    '-f',
    'null',
    '-',
  ]
}

const round = (v: number, digits: number) => {
  const f = 10 ** digits
  return Math.round(v * f) / f
}

/**
 * Liest die Ausgabe von `metadata=print` zeilenweise: auf `frame:… pts_time:x`
 * folgt `lavfi.scene_score=y`. Das erste Bild hat keinen Vorgänger und zählt
 * nie als Wechsel.
 */
export class SceneReducer {
  private rest = ''
  private first: number | null = null
  private last: number | null = null
  private frames = 0
  private time: number | null = null
  private cuts: SceneCut[] = []

  push(chunk: Buffer | string): void {
    const text = this.rest + chunk.toString()
    const lines = text.split('\n')
    this.rest = lines.pop() ?? ''
    for (const line of lines) this.line(line)
  }

  private line(raw: string): void {
    const line = raw.trim()
    const pts = /pts_time:(-?[\d.]+(?:e-?\d+)?)/.exec(line)
    if (pts) {
      const t = Number(pts[1])
      this.time = Number.isFinite(t) ? t : null
      if (this.time === null) return
      if (this.first === null) this.first = this.time
      this.last = this.time
      this.frames++
      return
    }
    const score = /^lavfi\.scene_score=([\d.]+)/.exec(line)
    if (!score || this.time === null || this.first === null || this.frames < 2) return
    const s = Number(score[1])
    if (!Number.isFinite(s) || s < MIN_SCENE_SCORE) return
    const t = round(this.time - this.first, 6)
    if (t <= 0) return
    this.cuts.push({ t, score: round(Math.min(1, s), 4) })
  }

  finish(): SceneAnalysis {
    if (this.rest) this.line(this.rest)
    this.rest = ''
    // Mittlere Bildrate über alle Bilder (pts_time hat nur wenige Stellen).
    const span0 = this.first !== null && this.last !== null ? this.last - this.first : 0
    const fps = this.frames > 1 && span0 > 0 ? round((this.frames - 1) / span0, 3) : 0
    const span = span0 + (fps > 0 ? 1 / fps : 0)
    const cuts = this.cuts.sort((a, b) => a.t - b.t)
    return { duration: round(Math.max(0, span), 6), fps, cuts }
  }
}

function runScenes(input: string, timeoutMs: number): Promise<SceneAnalysis> {
  const proc = spawn(config.ffmpegPath, buildSceneArgs(input), {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const reducer = new SceneReducer()
  let stderrTail = ''
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    proc.kill('SIGKILL')
  }, timeoutMs)
  proc.stdout.on('data', (chunk: Buffer) => reducer.push(chunk))
  proc.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-2048)
  })
  return new Promise<SceneAnalysis>((resolve, reject) => {
    proc.on('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`FFmpeg konnte nicht gestartet werden: ${err.message}`))
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) reject(new Error('Zeitlimit überschritten.'))
      else if (code !== 0)
        reject(new Error(`FFmpeg-Fehler (Code ${code}). ${stderrTail.trim().slice(-300)}`))
      else resolve(reducer.finish())
    })
  })
}

/** Gespeichertes Ergebnis prüfen (Datei kann beschädigt oder alt sein). */
export function parseSceneAnalysis(raw: unknown): SceneAnalysis | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (!num(d.duration) || d.duration < 0 || !num(d.fps) || d.fps < 0) return null
  if (!Array.isArray(d.cuts)) return null
  const cuts: SceneCut[] = []
  for (const c of d.cuts as unknown[]) {
    if (!c || typeof c !== 'object') return null
    const s = c as Record<string, unknown>
    if (!num(s.t) || s.t < 0 || !num(s.score) || s.score < 0 || s.score > 1) return null
    cuts.push({ t: s.t, score: s.score })
  }
  return { duration: d.duration, fps: d.fps, cuts }
}

const SCENES_FILE = 'scenes.json'
/** Version der Auswertung; ändert sich das Verfahren, wird neu gerechnet. */
const SCENES_VERSION = 1

const EMPTY: SceneAnalysis = { duration: 0, fps: 0, cuts: [] }

/**
 * Ergebnisse je Medium: im Speicher und als `scenes.json` neben den übrigen
 * abgeleiteten Dateien (wird mit dem Medium gelöscht). Immer nur eine
 * Auswertung zur Zeit; gleichzeitige Anfragen für dasselbe Medium teilen sich
 * die laufende.
 */
export class SceneStore {
  private cache = new Map<string, SceneAnalysis>()
  private pending = new Map<string, Promise<SceneAnalysis>>()
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private dirOf: (id: string) => string = (id) => derivedStore.dir(id),
    private media: Pick<MediaStore, 'get' | 'acquire' | 'release' | 'onRemove'> = mediaStore,
    private timeoutMs = config.derivedTimeoutMs,
    private run: (input: string, timeoutMs: number) => Promise<SceneAnalysis> = runScenes,
  ) {
    this.media.onRemove((id) => this.cache.delete(id))
  }

  /**
   * Szenenwechsel eines Mediums. `null`: Medium unbekannt. `'working'`: Die
   * Auswertung läuft noch länger als `waitMs` (später erneut fragen). Ohne
   * Bild (Ton, Foto) ist das Ergebnis leer.
   */
  async get(id: string, waitMs: number): Promise<SceneAnalysis | 'working' | null> {
    const item = isMediaId(id) ? this.media.get(id) : undefined
    if (!item) return null
    if (item.info.hasVideo === false || item.info.image) return EMPTY
    const hit = this.cache.get(id) ?? (await this.load(id))
    if (hit) return hit
    let job = this.pending.get(id)
    if (!job) {
      job = this.chain.then(() => this.compute(id, item.path))
      this.chain = job.catch(() => {})
      this.pending.set(id, job)
      void job.finally(() => this.pending.delete(id)).catch(() => {})
    }
    let timer: NodeJS.Timeout | undefined
    const wait = new Promise<'working'>((resolve) => {
      timer = setTimeout(() => resolve('working'), waitMs)
    })
    try {
      return await Promise.race([job, wait])
    } finally {
      clearTimeout(timer)
    }
  }

  private async load(id: string): Promise<SceneAnalysis | null> {
    const raw = await readFile(path.join(this.dirOf(id), SCENES_FILE), 'utf8').catch(() => '')
    if (!raw) return null
    try {
      const data = JSON.parse(raw) as { version?: unknown }
      if (data.version !== SCENES_VERSION) return null
      const parsed = parseSceneAnalysis(data)
      if (parsed) this.cache.set(id, parsed)
      return parsed
    } catch {
      return null
    }
  }

  private async compute(id: string, input: string): Promise<SceneAnalysis> {
    this.media.acquire([id])
    try {
      const result = await this.run(input, this.timeoutMs)
      this.cache.set(id, result)
      try {
        const dir = this.dirOf(id)
        await mkdir(dir, { recursive: true })
        const file = path.join(dir, SCENES_FILE)
        await writeFile(`${file}.tmp`, JSON.stringify({ version: SCENES_VERSION, ...result }))
        await rename(`${file}.tmp`, file)
      } catch (err) {
        console.error(`Szenenwechsel für ${id} nicht gespeichert:`, err)
      }
      return result
    } finally {
      await this.media.release([id])
    }
  }
}

export const sceneStore = new SceneStore()
