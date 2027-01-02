import { PROGRESS } from '../args'
import { escapeFilterPath } from '../textOverlay'
import { compileAudio } from './compileAudio'
import {
  ASS_PLACEHOLDER,
  CompileError,
  FONTS_PLACEHOLDER,
  createCompileContext,
  sec,
  type CompileOptions,
  type CompiledTimeline,
} from './compileBase'
import { compileMarkerEffects, compileOverlays } from './compileOverlays'
import { compileVideo } from './compileVideo'
import type { RenderDoc } from './doc'

/**
 * Compiler: übersetzt ein geprüftes Timeline-Dokument (oder einen Abschnitt
 * davon) in **einen** FFmpeg-Aufruf. Vorschau und Export nutzen denselben
 * Code, nur Größe, Abschnitt und Encoder-Einstellungen unterscheiden sich.
 *
 * Aufbau des Filtergraphen:
 *  - Je Spur werden Clips und Lücken zu einem durchgehenden Strom verkettet
 *    (`concat`). Clips einer Spur überlappen sich nie.
 *  - Die unterste sichtbare Video-Spur ist deckend (Lücken = Hintergrund),
 *    höhere Spuren sind in den Lücken durchsichtig und werden per `overlay`
 *    darübergelegt: ein `overlay` je Spur, nicht je Clip.
 *  - Ton-Spuren werden mit `amix` gemischt.
 *  - `hold` an einem Video-Clip füllt die Lücke bis zum nächsten Clip der Spur
 *    mit seinem letzten Bild.
 *  - Übergänge (`transitionIn`) ändern keine Zeiten: `fade` blendet den
 *    vorigen Clip aus und diesen ein; die übrigen laufen am Clip-Anfang über
 *    dem angehaltenen letzten Bild des vorigen Clips (`xfade`).
 *  - Alle Grenzen liegen auf dem Bildraster des Projekts; Längen werden in
 *    ganzen Bildern gezählt, damit Bild und Ton nie auseinanderlaufen.
 */

export * from './compileBase'

/**
 * Die Teile laufen in fester Reihenfolge und schreiben in denselben Zustand:
 * Bild ({@link compileVideo}), Grafiken und Texte ({@link compileOverlays}),
 * Marker-Effekte ({@link compileMarkerEffects}), Ton ({@link compileAudio}).
 */
export function compileTimeline(doc: RenderDoc, opts: CompileOptions): CompiledTimeline {
  const ctx = createCompileContext(doc, opts)
  compileVideo(ctx)
  const ass = compileOverlays(ctx)
  compileMarkerEffects(ctx)
  compileAudio(ctx)
  return {
    inputs: ctx.inputs,
    filter: ctx.chains.join(';'),
    ...(ass === undefined ? {} : { ass }),
    frames: ctx.frames,
    duration: ctx.duration,
    width: ctx.width,
    height: ctx.height,
    fps: ctx.fps,
    sampleRate: ctx.sr,
  }
}

export interface EncodeOptions {
  output: string
  /** x264-Voreinstellung und Qualität. */
  preset: string
  crf: number
  audioBitrate?: string
  /** Bild mit anderen Codec-Argumenten statt x264 (Grafikkarte, siehe `gpuVideoArgs`). */
  videoArgs?: readonly string[]
  /** FFmpeg-Threads; ohne Angabe entscheidet FFmpeg. */
  threads?: number
  /** Schlüsselbild-Abstand in Bildern (für die Vorschau klein halten). */
  gop?: number
  /** MP4-Schalter; Standard `+faststart` (Download). Die Vorschau nutzt fragmentiertes MP4. */
  movflags?: string
  /**
   * Für die Vorschau: Abschnitte, die der Browser lückenlos aneinanderreiht.
   * Ohne B-Bilder und ohne Zeitverschiebung durch den Muxer liegt das erste
   * Bild exakt bei 0 und jedes weitere auf dem Bildraster.
   */
  seamless?: boolean
  /** Pfad der geschriebenen ASS-Datei und Schriftordner (nötig, wenn `compiled.ass` gesetzt ist). */
  assPath?: string
  fontsDir?: string
  /** Pfad einer FFMETADATA-Datei mit Kapiteln (siehe `chapterMetadata`). */
  chaptersPath?: string
  /**
   * Filtergraph aus einer Datei lesen statt als Argument (siehe
   * {@link needsFilterScript}): Pfad der Datei mit dem Inhalt von
   * {@link filterText} und der passende FFmpeg-Schalter.
   */
  filterScript?: { path: string; option: string }
}

/** Setzt die Pfade für die Text-Datei in den Filter ein. */
function resolveFilter(compiled: CompiledTimeline, enc: EncodeOptions): string {
  if (compiled.ass === undefined) return compiled.filter
  if (!enc.assPath || !enc.fontsDir)
    throw new CompileError('Für Texte fehlen ASS-Datei oder Schriftordner.')
  return compiled.filter
    .replace(ASS_PLACEHOLDER, () => escapeFilterPath(enc.assPath as string))
    .replace(FONTS_PLACEHOLDER, () => escapeFilterPath(enc.fontsDir as string))
}

/** Der fertige Filtergraph (Platzhalter für Texte eingesetzt). */
export function filterText(compiled: CompiledTimeline, enc: EncodeOptions): string {
  return resolveFilter(compiled, enc)
}

/**
 * Ab dieser Länge kommt der Filtergraph in eine Datei: Ein einzelnes
 * Argument darf unter Linux höchstens 128 KiB lang sein (sonst E2BIG), und
 * viele Marker-Effekte oder Grafiken sprengen das.
 */
export const FILTER_SCRIPT_MIN = 60_000
export function needsFilterScript(filter: string): boolean {
  return Buffer.byteLength(filter, 'utf8') >= FILTER_SCRIPT_MIN
}

/**
 * Schalter, mit dem FFmpeg den Filtergraph aus einer Datei liest: bis
 * Version 6 `-filter_complex_script`, ab 7 `-/filter_complex` (der alte
 * Schalter ist dort veraltet und fällt später weg).
 */
export function filterScriptOption(ffmpegMajor: number | null): string {
  return ffmpegMajor !== null && ffmpegMajor >= 7 ? '-/filter_complex' : '-filter_complex_script'
}

/** Vollständige FFmpeg-Argumente für ein kompiliertes Stück (H.264 + AAC in MP4). */
export function buildRenderArgs(compiled: CompiledTimeline, enc: EncodeOptions): string[] {
  return [
    ...PROGRESS,
    ...compiled.inputs,
    // Kapitel kommen als letzte Eingabe dazu; sie hat keine Bild- oder Tonspur.
    ...(enc.chaptersPath
      ? [
          ...['-f', 'ffmetadata', '-i', enc.chaptersPath],
          ...['-map_chapters', String(compiled.inputs.filter((a) => a === '-i').length)],
        ]
      : []),
    ...(enc.filterScript
      ? [enc.filterScript.option, enc.filterScript.path]
      : ['-filter_complex', resolveFilter(compiled, enc)]),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-r',
    compiled.fps,
    ...(enc.videoArgs ?? ['-c:v', 'libx264', '-preset', enc.preset, '-crf', String(enc.crf)]),
    '-pix_fmt',
    'yuv420p',
    ...(enc.seamless ? ['-bf', '0', '-avoid_negative_ts', 'disabled'] : []),
    ...(enc.gop
      ? ['-g', String(enc.gop), '-keyint_min', String(enc.gop), '-sc_threshold', '0']
      : []),
    '-c:a',
    'aac',
    '-b:a',
    enc.audioBitrate ?? '160k',
    '-ar',
    String(compiled.sampleRate),
    '-ac',
    '2',
    ...(enc.threads ? ['-threads', String(Math.max(1, Math.trunc(enc.threads)))] : []),
    // Bild und Ton enden gemeinsam (der Ton ist auf Bildlänge geschnitten).
    '-t',
    sec(compiled.duration),
    '-movflags',
    enc.movflags ?? '+faststart',
    // Dateiendung sagt nichts (temporäre Namen): Format ausdrücklich setzen.
    '-f',
    'mp4',
    enc.output,
  ]
}
