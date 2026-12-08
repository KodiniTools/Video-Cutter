import { LOUDNORM_FILTER, atempoChain } from '../args'
import {
  DUCK_COMPRESSOR,
  DUCK_PRIME_SEC,
  clipFadeFilters,
  envelopeFilter,
  num,
  pieces,
  sec,
  type CompileContext,
} from './compileBase'
import { MICROS_PER_SECOND, type DocAudioTrack } from './doc'

/**
 * Ton: jede hörbare Ton-Spur zu einem Strom verketten, automatisches
 * Absenken, mischen, auf Wunsch Lautheit angleichen und Gesamtlautstärke.
 * Schreibt die Marke `[aout]`.
 */
export function compileAudio(ctx: CompileContext): void {
  const { doc, opts, frameOf, timeOf, secondsOf, f0, f1, duration, sr } = ctx
  const { chains, label, source, addInput } = ctx
  const audioAll = doc.tracks.filter((t): t is DocAudioTrack => t.kind === 'audio')
  const anySolo = audioAll.some((t) => t.solo)
  const audible = audioAll.filter((t) => (anySolo ? t.solo : !t.muted) && t.volume > 0)
  let mixes: string[] = []
  /** Spur-Mischungen, die bei Ton auf den übrigen Spuren leiser werden. */
  const ducked = new Map<string, number>()
  for (const track of audible) {
    // Clips ohne Tonspur in der Quelle zählen als Stille.
    const withSound = track.clips.filter((c) => source(c.asset).hasAudio && c.gain > 0)
    const parts = pieces(withSound, frameOf, timeOf, f0, f1)
    if (!parts) continue
    const labels: string[] = []
    for (const piece of parts) {
      const out = label('a')
      const length = sec(secondsOf(piece.frames))
      if (!piece.clip) {
        chains.push(`anullsrc=r=${sr}:cl=stereo,atrim=duration=${length}[${out}]`)
      } else {
        const clip = piece.clip
        const index = addInput(clip, piece, 'a')
        const volume = clip.gain * track.volume
        const steps = [
          'asetpts=PTS-STARTPTS',
          ...envelopeFilter(
            clip.envelope ?? [],
            (clip.sourceIn + Math.round(piece.offset * clip.speed)) / MICROS_PER_SECOND,
          ),
          ...atempoChain(clip.speed),
          `aresample=${sr}`,
          'aformat=sample_fmts=fltp:channel_layouts=stereo',
          ...(Math.abs(volume - 1) > 1e-6 ? [`volume=${num(volume)}`] : []),
          ...clipFadeFilters(clip, piece.offset, timeOf(piece.frames)),
          'apad',
          `atrim=duration=${length}`,
          'asetpts=PTS-STARTPTS',
        ]
        chains.push(`[${index}:a:0]${steps.join(',')}[${out}]`)
      }
      labels.push(out)
    }
    const mix = label('track')
    chains.push(
      labels.length === 1
        ? `[${labels[0]}]anull[${mix}]`
        : `${labels.map((l) => `[${l}]`).join('')}concat=n=${labels.length}:v=0:a=1[${mix}]`,
    )
    mixes.push(mix)
    if (track.duck) ducked.set(mix, track.duck)
  }

  // Automatisches Absenken: Die übrigen Spuren steuern einen Kompressor auf der
  // abgesenkten Spur. Der Anfang des Steuersignals läuft einmal vorweg, damit
  // der Kompressor an jeder Segmentgrenze der Vorschau schon eingeschwungen ist.
  const keys = mixes.filter((m) => !ducked.has(m))
  if (ducked.size > 0 && keys.length > 0) {
    const prime = num(DUCK_PRIME_SEC)
    const forKey: string[] = []
    const forMix = new Map<string, string>()
    for (const key of keys) {
      const a = label('keymix')
      const b = label('keyside')
      chains.push(`[${key}]asplit=2[${a}][${b}]`)
      forMix.set(key, a)
      forKey.push(b)
    }
    const bus = label('keybus')
    chains.push(
      forKey.length === 1
        ? `[${forKey[0]}]anull[${bus}]`
        : `${forKey.map((l) => `[${l}]`).join('')}amix=inputs=${forKey.length}:duration=longest:normalize=0[${bus}]`,
    )
    const body = label('keybody')
    const head = label('keyhead')
    const primed = label('keyprimed')
    chains.push(`[${bus}]asplit=2[${body}][${head}]`)
    chains.push(
      `[${head}]apad,atrim=duration=${prime},asetpts=PTS-STARTPTS[${head}t]`,
      `[${head}t][${body}]concat=n=2:v=0:a=1[${primed}]`,
    )
    const sides = [...ducked.keys()].map(() => label('side'))
    chains.push(
      sides.length === 1
        ? `[${primed}]anull[${sides[0]}]`
        : `[${primed}]asplit=${sides.length}${sides.map((l) => `[${l}]`).join('')}`,
    )
    let i = 0
    for (const [mix, amount] of ducked) {
      const out = label('duck')
      chains.push(
        `[${mix}]adelay=${Math.round(DUCK_PRIME_SEC * 1000)}:all=1[${out}in]`,
        `[${out}in][${sides[i++]}]sidechaincompress=${DUCK_COMPRESSOR}:mix=${num(amount)},` +
          `atrim=start=${prime},asetpts=PTS-STARTPTS[${out}]`,
      )
      forMix.set(mix, out)
    }
    mixes = mixes.map((m) => forMix.get(m) ?? m)
  }

  if (mixes.length === 0) {
    chains.push(`anullsrc=r=${sr}:cl=stereo,atrim=duration=${sec(duration)}[aout]`)
  } else if (mixes.length === 1) {
    chains.push(`[${mixes[0]}]anull[aout]`)
  } else {
    chains.push(
      `${mixes.map((l) => `[${l}]`).join('')}amix=inputs=${mixes.length}:duration=longest:normalize=0[aout]`,
    )
  }

  if (opts.normalizeAudio && mixes.length > 0) {
    // `loudnorm` arbeitet intern mit 192 kHz: danach zurück auf die Projektrate.
    const last = chains.length - 1
    chains[last] = chains[last].replace(/\[aout\]$/, '[amixed]')
    chains.push(`[amixed]${LOUDNORM_FILTER},aresample=${sr},atrim=duration=${sec(duration)}[aout]`)
  }

  // Gesamtlautstärke zuletzt (auch nach dem Angleichen): wirkt auf die ganze Ausgabe.
  const master = doc.settings.volume
  if (mixes.length > 0 && Math.abs(master - 1) > 1e-6) {
    const last = chains.length - 1
    chains[last] = chains[last].replace(/\[aout\]$/, '[amaster]')
    chains.push(`[amaster]volume=${num(master)}[aout]`)
  }
}
