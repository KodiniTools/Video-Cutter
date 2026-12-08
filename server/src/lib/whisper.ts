import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../config'

/**
 * Lokale Transkription mit whisper.cpp (`whisper-cli`). Ablauf:
 * 1. FFmpeg zieht die Tonspur als 16-kHz-Mono-WAV heraus (Whisper-Eingabe).
 * 2. whisper-cli transkribiert Wort für Wort (`-ml 1 -sow`) und schreibt JSON.
 * Ergebnis: Wörter mit Start/Ende in Sekunden. Alle Prozesse via `spawn`
 * (keine Shell), abbrechbar über ein AbortSignal.
 */

/** Ein erkanntes Wort mit Zeitstempeln (Sekunden). */
export interface Word {
  start: number
  end: number
  text: string
}

export interface Transcript {
  /** Erkannte Sprache (ISO-Kürzel, z. B. "de"). */
  language: string
  words: Word[]
  /** 'dtw' = Wortzeiten aus dem genaueren Verfahren (siehe `dtwPreset`). */
  timing?: 'dtw'
}

/** Voreinstellungen von whisper-cli für `-dtw` (je Modellgröße eigene Aufmerksamkeits-Köpfe). */
export const DTW_PRESETS = [
  'tiny',
  'tiny.en',
  'base',
  'base.en',
  'small',
  'small.en',
  'medium',
  'medium.en',
  'large.v1',
  'large.v2',
  'large.v3',
  'large.v3.turbo',
] as const

/**
 * Voreinstellung für die genaueren Wortzeiten (DTW über die Aufmerksamkeit des
 * Modells statt geschätzter Zeiten). Sie muss zum Modell passen, sonst rechnet
 * whisper mit den falschen Köpfen. 'auto' liest sie aus dem Dateinamen
 * (`ggml-large-v3-turbo-q5_0.bin` → `large.v3.turbo`). `null` = aus/unbekannt.
 */
export function dtwPreset(setting: string, modelPath: string): string | null {
  const known = (v: string): string | null => {
    const name = v.trim().toLowerCase().replace(/[-_]/g, '.')
    return (DTW_PRESETS as readonly string[]).includes(name) ? name : null
  }
  const wanted = setting.trim().toLowerCase()
  if (['off', '0', 'false', 'none', 'no'].includes(wanted)) return null
  if (wanted && wanted !== 'auto') return known(wanted)
  const base = path
    .basename(modelPath)
    .toLowerCase()
    .replace(/^ggml-/, '')
    .replace(/\.bin$/, '')
    // Quantisierung (-q5_0, -q8_0 …) ändert die Köpfe nicht.
    .replace(/-q\d[a-z0-9_]*$/, '')
  return known(base)
}

/** Längste Dauer eines Wortes aus den DTW-Zeiten (Pausen hängen sonst am Wort). */
const MAX_DTW_WORD = 3

/**
 * Erlaubte Sprachangaben für die Erkennung (Whisper-Kürzel, wie
 * src/lib/aiApi.ts TRANSCRIBE_LANGUAGES). Eine feste Sprache ist zuverlässiger
 * als 'auto': Whisper erkennt nur anhand der ersten 30 Sekunden und
 * verwechselt nah verwandte Sprachen (z. B. Kroatisch/Bosnisch/Serbisch).
 */
export const TRANSCRIBE_LANGUAGES = [
  'auto',
  'de',
  'en',
  'hr',
  'bs',
  'sr',
  'sl',
  'it',
  'fr',
  'es',
  'pt',
  'nl',
  'pl',
  'cs',
  'sk',
  'hu',
  'ro',
  'tr',
  'ru',
  'uk',
] as const
export type TranscribeLanguage = (typeof TRANSCRIBE_LANGUAGES)[number]

/** Liegt das Programm im PATH bzw. unter dem angegebenen Pfad? */
function binaryExists(bin: string): boolean {
  if (bin.includes('/') || bin.includes('\\')) return existsSync(bin)
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  return dirs.some((d) => existsSync(path.join(d, bin)))
}

/** Ist die Transkription eingerichtet (Programm + Modell vorhanden)? */
export function whisperReady(): boolean {
  return (
    Boolean(config.whisperModel) &&
    existsSync(config.whisperModel) &&
    binaryExists(config.whisperPath)
  )
}

/**
 * Wertet die JSON-Ausgabe von whisper-cli (`-oj`) aus. Mit `-ml 1 -sow` ist
 * jedes Element von `transcription` ein Wort; `offsets` sind Millisekunden.
 * Mit `-ojf -dtw` trägt jedes Wort zusätzlich `tokens` mit `t_dtw` (Ende des
 * Tokens) und in neueren Versionen `t_dtw_start`, beide in 1/100 s, −1 = keine
 * Zeit. Diese Zeiten haben Vorrang; fehlen sie, gelten die `offsets`.
 * Rein (ohne Prozess) und daher direkt testbar.
 */
export function parseWhisperJson(json: string): Transcript {
  let data: {
    result?: { language?: unknown }
    transcription?: Array<{
      offsets?: { from?: unknown; to?: unknown }
      text?: unknown
      tokens?: unknown
    }>
  }
  try {
    data = JSON.parse(json) as typeof data
  } catch {
    throw new Error('Whisper lieferte ungültige Daten.')
  }
  const list = Array.isArray(data.transcription) ? data.transcription : []
  const words: Word[] = []
  let dtwWords = 0
  /** Ende des letzten Tokens mit DTW-Zeit = Anfang des nächsten (ältere Versionen ohne t_dtw_start). */
  let dtwCursor: number | null = null
  for (const item of list) {
    const text = typeof item.text === 'string' ? item.text.trim() : ''
    const from = Number(item.offsets?.from)
    const to = Number(item.offsets?.to)
    // DTW-Zeiten auch für übersprungene Einträge mitführen (Reihenfolge der Tokens).
    const dtw = dtwSpan(item.tokens, dtwCursor)
    if (dtw) dtwCursor = dtw.end
    // Leere Einträge und Steuer-Token wie "[_BEG_]" / "[Musik]" überspringen.
    if (!text || /^\[.*\]$/.test(text) || !Number.isFinite(from) || !Number.isFinite(to)) continue
    let start = Math.max(0, from / 1000)
    let end = Math.max(start, to / 1000)
    if (dtw) {
      const rough = start
      // Ohne bekannten Anfang (erstes Wort, ältere Version) gilt die Schätzung.
      start = dtw.start ?? Math.min(rough, dtw.end)
      end = Math.max(start, dtw.end)
      if (end - start > MAX_DTW_WORD) {
        // Eine Pause (Zwischenspiel) hängt am Wort. Liegt die geschätzte Zeit
        // im Wort, beginnt es dort; sonst endet es nach der Höchstdauer.
        if (rough > start && rough < end) start = rough
        end = Math.min(end, start + MAX_DTW_WORD)
      }
      dtwWords++
    }
    // Satzzeichen, die whisper als eigenes "Wort" liefert, an das vorige hängen.
    const prev = words[words.length - 1]
    if (prev && /^[.,!?;:…)»"']+$/.test(text)) {
      prev.text += text
      prev.end = Math.max(prev.end, Math.min(end, prev.end + MAX_DTW_WORD))
      continue
    }
    // Zeiten laufen nie rückwärts (gemischte Quellen DTW/geschätzt).
    if (prev && start < prev.start) start = prev.start
    words.push({ start, end: Math.max(start, end), text })
  }
  const lang = typeof data.result?.language === 'string' ? data.result.language : ''
  const out: Transcript = { language: lang || 'auto', words }
  if (dtwWords > 0) out.timing = 'dtw'
  return out
}

/** Anfang/Ende (s) eines Wortes aus den DTW-Zeiten seiner Tokens; `null` = keine. */
function dtwSpan(
  tokens: unknown,
  cursor: number | null,
): { start: number | null; end: number } | null {
  if (!Array.isArray(tokens)) return null
  let start: number | null = null
  let end: number | null = null
  for (const tok of tokens as Array<Record<string, unknown> | null>) {
    const t1 = Number(tok?.t_dtw)
    if (!Number.isFinite(t1) || t1 < 0) continue
    const t0 = Number(tok?.t_dtw_start)
    if (start === null) start = Number.isFinite(t0) && t0 >= 0 ? t0 / 100 : cursor
    end = t1 / 100
  }
  if (end === null) return null
  return { start: start === null ? null : Math.max(0, Math.min(start, end)), end }
}

interface ProcResult {
  code: number | null
  stderrTail: string
}

/** Startet einen Prozess, leitet stderr-Zeilen weiter und beachtet Abbruch/Zeitlimit. */
function runProcess(
  bin: string,
  args: string[],
  signal: AbortSignal,
  timeoutMs: number,
  onStderrLine?: (line: string) => void,
): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Abgebrochen.'))
      return
    }
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderrTail = ''
    let buf = ''
    let killedBy: 'abort' | 'timeout' | null = null
    const kill = (why: 'abort' | 'timeout') => {
      killedBy = why
      proc.kill('SIGKILL')
    }
    const onAbort = () => kill('abort')
    signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => kill('timeout'), timeoutMs)

    // stdout leeren, damit der Prozess nicht an einer vollen Pipe hängt.
    proc.stdout.resume()
    proc.stderr.on('data', (chunk: Buffer) => {
      const s = chunk.toString()
      stderrTail = (stderrTail + s).slice(-4096)
      if (!onStderrLine) return
      buf += s
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        onStderrLine(buf.slice(0, nl))
        buf = buf.slice(nl + 1)
      }
    })
    proc.on('error', (err) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(new Error(`${path.basename(bin)} konnte nicht gestartet werden: ${err.message}`))
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (killedBy === 'abort') reject(new Error('Abgebrochen.'))
      else if (killedBy === 'timeout')
        reject(new Error('Zeitlimit der Transkription überschritten.'))
      else resolve({ code, stderrTail })
    })
  })
}

function lastLines(text: string, n = 3): string {
  return text.split('\n').filter(Boolean).slice(-n).join(' ').trim()
}

/** FFmpeg-Argumente: erste Tonspur als 16 kHz Mono PCM-WAV. */
export function buildAudioExtractArgs(inputPath: string, wavPath: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    inputPath,
    '-map',
    '0:a:0',
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    wavPath,
  ]
}

/** whisper-cli-Argumente (Wort-Zeitstempel, JSON-Datei, Fortschritt auf stderr). */
export function buildWhisperArgs(
  wavPath: string,
  outBase: string,
  language: TranscribeLanguage,
  dtw: { preset: string; noFlashAttn: boolean } | null = null,
): string[] {
  // Genauere Wortzeiten: `-ojf` schreibt die Tokens mit DTW-Zeit. Neuere
  // Versionen rechnen DTW nur ohne Flash-Attention (`-nfa`); ältere kennen
  // den Schalter nicht und brechen mit ihm ab, deshalb ist er abschaltbar.
  const precise = dtw ? ['-ojf', '-dtw', dtw.preset, ...(dtw.noFlashAttn ? ['-nfa'] : [])] : []
  return [
    '-m',
    config.whisperModel,
    '-f',
    wavPath,
    '-l',
    language,
    '-t',
    String(Math.max(1, Math.round(config.whisperThreads))),
    '-ml',
    '1',
    '-sow',
    '-oj',
    '-of',
    outBase,
    '-pp',
    ...precise,
  ]
}

/**
 * Transkribiert die Tonspur einer Videodatei.
 * @param onProgress Fortschritt 0–100.
 */
export async function transcribeFile(
  inputPath: string,
  workBase: string,
  language: TranscribeLanguage,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
): Promise<Transcript> {
  const wavPath = `${workBase}.wav`
  const outBase = `${workBase}-whisper`
  try {
    onProgress(1)
    const ff = await runProcess(
      config.ffmpegPath,
      buildAudioExtractArgs(inputPath, wavPath),
      signal,
      config.ffmpegTimeoutMs,
    )
    if (ff.code !== 0) {
      throw new Error(`Tonspur konnte nicht gelesen werden. ${lastLines(ff.stderrTail)}`)
    }
    onProgress(5)

    const onLine = (line: string) => {
      const m = /progress\s*=\s*(\d+)%/.exec(line)
      if (m) onProgress(5 + Math.round(Number(m[1]) * 0.94))
    }
    // Erst mit genaueren Wortzeiten versuchen. Kennt die installierte Version
    // einen Schalter nicht, bricht sie sofort ab: dann ohne `-nfa`, zuletzt
    // wie bisher. So wird die Erkennung nie schlechter als vorher.
    const preset = dtwPreset(config.whisperDtw, config.whisperModel)
    const attempts: Array<{ preset: string; noFlashAttn: boolean } | null> = preset
      ? [{ preset, noFlashAttn: true }, { preset, noFlashAttn: false }, null]
      : [null]
    let json: string | null = null
    let wh: ProcResult = { code: null, stderrTail: '' }
    for (const dtw of attempts) {
      await rm(`${outBase}.json`, { force: true }).catch(() => {})
      wh = await runProcess(
        config.whisperPath,
        buildWhisperArgs(wavPath, outBase, language, dtw),
        signal,
        config.whisperTimeoutMs,
        onLine,
      )
      // whisper-cli beendet sich bei manchen Fehlern (z. B. Modell fehlt) mit Code 0.
      json = wh.code === 0 ? await readFile(`${outBase}.json`, 'utf8').catch(() => null) : null
      if (json !== null) break
      if (dtw) {
        console.warn(
          `[ai] whisper mit genaueren Wortzeiten (${dtw.preset}${dtw.noFlashAttn ? ', -nfa' : ''}) fehlgeschlagen, nächster Versuch: ${lastLines(wh.stderrTail)}`,
        )
      }
    }
    if (wh.code !== 0)
      throw new Error(`Whisper-Fehler (Code ${wh.code}). ${lastLines(wh.stderrTail)}`)
    if (json === null) {
      throw new Error(`Whisper lieferte kein Ergebnis. ${lastLines(wh.stderrTail)}`)
    }
    const transcript = parseWhisperJson(json)
    console.log(
      `[ai] Transkript: ${transcript.words.length} Wörter, Wortzeiten ${
        transcript.timing === 'dtw' ? `genau (DTW ${preset})` : 'geschätzt (Standard)'
      }`,
    )
    onProgress(100)
    return transcript
  } finally {
    await rm(wavPath, { force: true }).catch(() => {})
    await rm(`${outBase}.json`, { force: true }).catch(() => {})
  }
}
