import { spawn } from 'node:child_process'
import { config } from '../config'

/**
 * Rendern mit dem H.264-Encoder der Grafikkarte (NVIDIA NVENC). Nur das
 * Kodieren läuft dort; Effekte, Texte und Übergänge rechnet weiter der
 * Prozessor. Auf Servern ohne passende Karte bleibt alles bei x264.
 */
export type GpuEncoder = 'h264_nvenc'

/**
 * Bildqualität (`-cq`) passend zu den x264-Stufen (`crf`): NVENC braucht für
 * einen ähnlichen Eindruck etwas höhere Zahlen; die Skalen sind nicht gleich.
 */
export const GPU_QUALITIES = { high: 19, standard: 23, small: 28 } as const

/** FFmpeg-Argumente für das Bild, `cq` kleiner = besser und größer. */
export function gpuVideoArgs(encoder: GpuEncoder, cq: number): string[] {
  return [
    ...['-c:v', encoder, '-preset', 'p5', '-tune', 'hq', '-profile:v', 'high'],
    // Konstante Qualität ohne feste Bitrate.
    ...['-rc', 'vbr', '-cq', String(cq), '-b:v', '0', '-spatial-aq', '1'],
  ]
}

/** Testlauf mit genau den Schaltern des Exports: ein paar Bilder, keine Datei. */
export function buildGpuProbeArgs(encoder: GpuEncoder): string[] {
  return [
    ...['-hide_banner', '-loglevel', 'error', '-nostdin'],
    ...['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30', '-frames:v', '10'],
    ...gpuVideoArgs(encoder, GPU_QUALITIES.standard),
    ...['-pix_fmt', 'yuv420p', '-f', 'null', '-'],
  ]
}

const PROBE_TIMEOUT_MS = 20_000

/** Läuft der Encoder wirklich (FFmpeg-Bau, Treiber und Karte)? */
function probe(encoder: GpuEncoder): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn(config.ffmpegPath, buildGpuProbeArgs(encoder), {
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: PROBE_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    })
    let stderr = ''
    proc.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString()).slice(-600)))
    proc.on('error', () => resolve(false))
    proc.on('close', (code) => {
      if (code !== 0) console.log(`Grafikkarte (${encoder}) nicht nutzbar: ${stderr.trim()}`)
      resolve(code === 0)
    })
  })
}

/** Ermittelt den nutzbaren Encoder; `setting` „off“ schaltet ihn ab (`RENDER_GPU`). */
export async function detectGpuEncoder(
  setting: string,
  run: (encoder: GpuEncoder) => Promise<boolean> = probe,
): Promise<GpuEncoder | null> {
  if (['off', '0', 'false', 'no'].includes(setting.trim().toLowerCase())) return null
  return (await run('h264_nvenc')) ? 'h264_nvenc' : null
}

let found: Promise<GpuEncoder | null> | null = null
/** Nutzbarer Encoder der Grafikkarte (einmal je Serverstart geprüft), sonst `null`. */
export function gpuEncoder(): Promise<GpuEncoder | null> {
  found ??= detectGpuEncoder(config.renderGpu)
  return found
}
