import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'
import { derivedStore } from './derived'
import { detectFaces, type FaceBox } from './faceDetect'
import { isMediaId, mediaStore, type MediaStore } from './media'

/**
 * Gesicht eines Videos über die Zeit („Automatisch ins Hochformat“): FFmpeg
 * liefert zwei kleine Graustufenbilder je Sekunde, in jedem wird das
 * Hauptgesicht gesucht (faceDetect.ts, ohne KI-Dienst). Das Ergebnis ist eine
 * Liste von Zeiten mit Mitte und Größe des Gesichts; der Browser macht daraus
 * die Kamerafahrt (src/timeline/reframe.ts).
 */

/** Bilder je Sekunde, die untersucht werden. */
export const FACE_FPS = 2
/** Längere Seite der Analyse-Bilder (px). */
export const FACE_FRAME_SIZE = 480
/** Länger wird nicht analysiert (Sekunden). */
export const MAX_FACE_SECONDS = 2 * 60 * 60
/** Kleinstes Gesicht als Anteil der kürzeren Bildseite. */
const MIN_FACE = 0.08

/** Gesicht zu einer Zeit: Mitte (Anteil von Breite/Höhe) und Größe (Anteil der Höhe). */
export interface FaceSample {
  /** Zeit in Sekunden ab Beginn der Datei. */
  t: number
  x: number
  y: number
  size: number
}

export interface FaceTrack {
  /** Abstand der untersuchten Bilder (s). */
  step: number
  /** Untersuchte Dauer (s). */
  duration: number
  /** Nur Zeiten, zu denen ein Gesicht gefunden wurde, aufsteigend. */
  faces: FaceSample[]
}

/** Größe der Analyse-Bilder (gerade Seiten, längere Seite `FACE_FRAME_SIZE`). */
export function faceFrameSize(width: number, height: number): { w: number; h: number } {
  if (!(width > 0 && height > 0)) return { w: 0, h: 0 }
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2)
  return width >= height
    ? { w: FACE_FRAME_SIZE, h: even((FACE_FRAME_SIZE * height) / width) }
    : { w: even((FACE_FRAME_SIZE * width) / height), h: FACE_FRAME_SIZE }
}

export function buildFaceArgs(input: string, w: number, h: number): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-i',
    input,
    '-t',
    String(MAX_FACE_SECONDS),
    '-map',
    '0:v:0',
    '-an',
    '-sn',
    '-vf',
    `fps=${FACE_FPS},scale=${w}:${h},format=gray`,
    '-f',
    'rawvideo',
    'pipe:1',
  ]
}

/**
 * Hauptgesicht eines Bildes: das größte sichere. Ein Gesicht nahe am zuletzt
 * gewählten wird bevorzugt, damit die Wahl bei zwei Personen nicht springt.
 */
export function pickFace(
  faces: readonly FaceBox[],
  w: number,
  h: number,
  prev: FaceSample | undefined,
): FaceBox | undefined {
  let best: FaceBox | undefined
  let bestWeight = 0
  for (const f of faces) {
    let weight = f.score * f.size
    if (prev && Math.hypot(f.x / w - prev.x, f.y / h - prev.y) < 0.15) weight *= 3
    if (weight > bestWeight) {
      best = f
      bestWeight = weight
    }
  }
  return best
}

/** Sammelt die Rohbilder von FFmpeg und sucht in jedem das Hauptgesicht. */
export class FaceReducer {
  private buf: Buffer
  private filled = 0
  private frame = 0
  private prev: FaceSample | undefined
  readonly faces: FaceSample[] = []

  constructor(
    private w: number,
    private h: number,
  ) {
    this.buf = Buffer.alloc(w * h)
  }

  push(chunk: Buffer): void {
    let at = 0
    while (at < chunk.length) {
      const n = Math.min(chunk.length - at, this.buf.length - this.filled)
      chunk.copy(this.buf, this.filled, at, at + n)
      this.filled += n
      at += n
      if (this.filled === this.buf.length) {
        this.analyze()
        this.filled = 0
      }
    }
  }

  private analyze(): void {
    const { w, h } = this
    const short = Math.min(w, h)
    const found = detectFaces(this.buf, w, h, {
      minSize: Math.max(20, Math.round(short * MIN_FACE)),
      maxSize: short,
      minScore: 8,
    })
    const t = this.frame++ / FACE_FPS
    const face = pickFace(found, w, h, this.prev)
    // Nach einer Sekunde ohne Gesicht zählt die Nähe zum alten nicht mehr.
    if (!face) {
      if (this.prev && t - this.prev.t > 1) this.prev = undefined
      return
    }
    const r4 = (v: number) => Math.round(v * 10000) / 10000
    const sample = { t, x: r4(face.x / w), y: r4(face.y / h), size: r4(face.size / h) }
    this.prev = sample
    this.faces.push(sample)
  }

  finish(): FaceTrack {
    return { step: 1 / FACE_FPS, duration: this.frame / FACE_FPS, faces: this.faces }
  }
}

function runFaces(
  input: string,
  width: number,
  height: number,
  timeoutMs: number,
): Promise<FaceTrack> {
  const { w, h } = faceFrameSize(width, height)
  if (w === 0) return Promise.resolve({ step: 1 / FACE_FPS, duration: 0, faces: [] })
  const proc = spawn(config.ffmpegPath, buildFaceArgs(input, w, h), {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const reducer = new FaceReducer(w, h)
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
  return new Promise<FaceTrack>((resolve, reject) => {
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
export function parseFaceTrack(raw: unknown): FaceTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (!num(d.step) || d.step <= 0 || !num(d.duration) || d.duration < 0) return null
  if (!Array.isArray(d.faces)) return null
  const faces: FaceSample[] = []
  for (const f of d.faces as unknown[]) {
    if (!f || typeof f !== 'object') return null
    const s = f as Record<string, unknown>
    if (!num(s.t) || !num(s.x) || !num(s.y) || !num(s.size)) return null
    faces.push({ t: s.t, x: s.x, y: s.y, size: s.size })
  }
  return { step: d.step, duration: d.duration, faces }
}

const FACES_FILE = 'faces.json'
/** Version der Auswertung; ändert sich das Verfahren, wird neu gerechnet. */
const FACES_VERSION = 1

/**
 * Ergebnisse je Medium: im Speicher und als `faces.json` neben den übrigen
 * abgeleiteten Dateien (wird mit dem Medium gelöscht). Immer nur eine
 * Auswertung zur Zeit; gleichzeitige Anfragen für dasselbe Medium teilen sich
 * die laufende.
 */
export class FaceStore {
  private cache = new Map<string, FaceTrack>()
  private pending = new Map<string, Promise<FaceTrack>>()
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private dirOf: (id: string) => string = (id) => derivedStore.dir(id),
    private media: Pick<MediaStore, 'get' | 'acquire' | 'release' | 'onRemove'> = mediaStore,
    private timeoutMs = config.derivedTimeoutMs,
    private run: (
      input: string,
      width: number,
      height: number,
      timeoutMs: number,
    ) => Promise<FaceTrack> = runFaces,
  ) {
    this.media.onRemove((id) => this.cache.delete(id))
  }

  /**
   * Gesichter eines Mediums. `null`: Medium unbekannt. `'working'`: Die
   * Auswertung läuft noch länger als `waitMs` (später erneut fragen). Ohne
   * Bild ist das Ergebnis leer.
   */
  async get(id: string, waitMs: number): Promise<FaceTrack | 'working' | null> {
    const item = isMediaId(id) ? this.media.get(id) : undefined
    if (!item) return null
    const info = item.info
    if (info.hasVideo === false || info.image) return { step: 1 / FACE_FPS, duration: 0, faces: [] }
    const hit = this.cache.get(id) ?? (await this.load(id))
    if (hit) return hit
    let job = this.pending.get(id)
    if (!job) {
      job = this.chain.then(() => this.compute(id, item.path, info.width, info.height))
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

  private async load(id: string): Promise<FaceTrack | null> {
    const raw = await readFile(path.join(this.dirOf(id), FACES_FILE), 'utf8').catch(() => '')
    if (!raw) return null
    try {
      const data = JSON.parse(raw) as { version?: unknown }
      if (data.version !== FACES_VERSION) return null
      const parsed = parseFaceTrack(data)
      if (parsed) this.cache.set(id, parsed)
      return parsed
    } catch {
      return null
    }
  }

  private async compute(
    id: string,
    input: string,
    width: number,
    height: number,
  ): Promise<FaceTrack> {
    this.media.acquire([id])
    try {
      const result = await this.run(input, width, height, this.timeoutMs)
      this.cache.set(id, result)
      try {
        const dir = this.dirOf(id)
        await mkdir(dir, { recursive: true })
        const file = path.join(dir, FACES_FILE)
        await writeFile(`${file}.tmp`, JSON.stringify({ version: FACES_VERSION, ...result }))
        await rename(`${file}.tmp`, file)
      } catch (err) {
        console.error(`Gesichter für ${id} nicht gespeichert:`, err)
      }
      return result
    } finally {
      await this.media.release([id])
    }
  }
}

export const faceStore = new FaceStore()
