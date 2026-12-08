import { XFADE_TYPES, buildCropFilter } from '../args'
import {
  colorFilter,
  cropKeysIn,
  num,
  piecewiseExpr,
  pieces,
  sec,
  treeExpr,
  type CompileContext,
} from './compileBase'
import {
  MICROS_PER_SECOND,
  clipEnd,
  type DocCrop,
  type DocCropKey,
  type DocLayoutKey,
  type DocVideoClip,
  type DocVideoTrack,
  type Time,
} from './doc'

/** Zuschnitt des Clips; mit Keyframes wandert der Ausschnitt je Bild mit. */
function cropStep(clip: DocVideoClip, offset: Time): string {
  const crop = clip.crop as DocCrop
  const speed = clip.kind === 'still' ? 1 : clip.speed
  // Quellzeit des ersten Bildes der Eingabe; davor liegende Punkte entfallen.
  const from = clip.sourceIn + offset * speed
  const keys = crop.keys ? cropKeysIn(crop.keys, from, clip.sourceIn + clip.duration * speed) : []
  if (keys.length < 2) {
    return buildCropFilter(keys.length === 1 ? { ...crop, x: keys[0].x, y: keys[0].y } : crop)
  }
  const T = `(${num(from / MICROS_PER_SECOND)}+t*${num(speed)})`
  const axis = (pick: (k: DocCropKey) => number, size: 'iw' | 'ih', span: number) => {
    const max = Math.max(0, 1 - span)
    const pts = keys.map((k) => ({
      at: k.at / MICROS_PER_SECOND,
      value: Math.min(max, Math.max(0, pick(k))),
    }))
    return pts.every((p) => p.value === pts[0].value)
      ? `trunc(${size}*${num(pts[0].value)}/2)*2`
      : `'${size}*(${treeExpr(pts, T)})'`
  }
  return (
    `crop=trunc(iw*${num(crop.width)}/2)*2:trunc(ih*${num(crop.height)}/2)*2:` +
    `${axis((k) => k.x, 'iw', crop.width)}:${axis((k) => k.y, 'ih', crop.height)}`
  )
}

/**
 * Clip ins Projektformat bringen (ohne Längenschnitt). `offset` ist die
 * Zeit im Clip, bei der das erste Bild der Eingabe liegt (für Keyframes).
 * `lane` nennt Pixelformat und Füllfarbe der Spur (unterste Spur deckend,
 * höhere durchsichtig).
 */
function fitSteps(
  ctx: CompileContext,
  lane: { format: string; fill: string },
  clip: DocVideoClip,
  offset: Time,
): string[] {
  const { fps, width, height, size, label } = ctx
  const { format, fill } = lane
  const head = [
    clip.kind === 'still' || clip.speed === 1
      ? 'setpts=PTS-STARTPTS'
      : `setpts=(PTS-STARTPTS)/${num(clip.speed)}`,
    `fps=${fps}`,
    ...(clip.crop ? [cropStep(clip, offset)] : []),
    ...(clip.color ? [colorFilter(clip.color)] : []),
  ]
  const l = clip.layout
  if (!l) {
    return [
      ...head,
      `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      `format=${format}`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${fill}`,
      'setsar=1',
    ]
  }
  if (l.keys) {
    // Keyframes: Größe und Mitte je Bild berechnen. Die Zeit beginnt beim
    // ersten Bild der Eingabe; die Keyframes stehen in Quellzeit.
    const keys = l.keys
    const speed = clip.kind === 'still' ? 1 : clip.speed
    const sourceTime = (t: string) =>
      `(${num(clip.sourceIn / MICROS_PER_SECOND)}` +
      `+(${t}+${num(offset / MICROS_PER_SECOND)})*${num(speed)})`
    const curve = (pick: (k: DocLayoutKey) => number, t = 't') =>
      piecewiseExpr(
        keys.map((k) => ({ at: k.at / MICROS_PER_SECOND, value: pick(k) })),
        sourceTime(t),
        l.ease === 'smooth',
      )
    const S = curve((k) => k.scale)
    const pip = label('pip')
    const canvas = label('cv')
    const fixedOpacity = keys.every((k) => k.opacity === keys[0].opacity)
    const steps = [
      ...head,
      `scale=w='2*round(${width}*(${S})/2)':h='2*round(${height}*(${S})/2)'` +
        ':force_original_aspect_ratio=decrease:force_divisible_by=2:eval=frame',
      'format=yuva420p',
      ...(fixedOpacity && keys[0].opacity < 1 ? [`lut=a=val*${num(keys[0].opacity)}`] : []),
      // Das wechselnd große Bild liegt auf einer durchsichtigen Fläche im
      // Projektformat; dieser Schritt schließt die Kette und öffnet die nächste.
      `setsar=1[${pip}];` +
        `color=c=black@0:s=${size}:r=${fps},format=yuva420p[${canvas}];` +
        `[${canvas}][${pip}]overlay=` +
        (l.free
          ? `x='(${curve((k) => k.x)})*W-w/2':y='(${curve((k) => k.y)})*H-h/2':`
          : `x='max(0,min(W-w,(${curve((k) => k.x)})*W-w/2))':` +
            `y='max(0,min(H-h,(${curve((k) => k.y)})*H-h/2))':`) +
        'format=auto:shortest=1:eval=frame',
      'setsar=1',
    ]
    if (fixedOpacity) return steps
    // Wechselnde Deckkraft: Die Transparenz der Fläche wird je Bild mit
    // einer einfarbigen Maske multipliziert. Die Maske entsteht winzig
    // (dort rechnet `geq` je Bild nur 16×16 Punkte) und wird vergrößert.
    const color = label('kc')
    const alpha = label('ka')
    const mask = label('km')
    const dimmed = label('kd')
    return [
      ...steps,
      `split[${color}][${alpha}];` +
        `color=c=black:s=16x16:r=${fps},format=gray,` +
        `geq=lum='255*(${curve((k) => k.opacity, 'T')})',` +
        `scale=${width}:${height}:flags=neighbor[${mask}];` +
        `[${alpha}]alphaextract[${alpha}x];` +
        `[${alpha}x][${mask}]blend=all_mode=multiply:shortest=1[${dimmed}];` +
        `[${color}][${dimmed}]alphamerge`,
    ]
  }
  // Bild-in-Bild: in den verkleinerten Rahmen einpassen, um die Mitte
  // (x, y) legen (ganz im Bild), der Rest bleibt durchsichtig.
  const boxW = Math.max(2, Math.round((width * l.scale) / 2) * 2)
  const boxH = Math.max(2, Math.round((height * l.scale) / 2) * 2)
  if (l.free) {
    // Frei: Das Bild darf über den Rand ragen. `pad` kann das nicht, darum
    // liegt es auf einer durchsichtigen Fläche im Projektformat.
    const pip = label('pip')
    const canvas = label('cv')
    return [
      ...head,
      `scale=${boxW}:${boxH}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      'format=yuva420p',
      ...(l.opacity < 1 ? [`lut=a=val*${num(l.opacity)}`] : []),
      `setsar=1[${pip}];` +
        `color=c=black@0:s=${size}:r=${fps},format=yuva420p[${canvas}];` +
        `[${canvas}][${pip}]overlay=` +
        `x='${num(l.x)}*W-w/2':y='${num(l.y)}*H-h/2':format=auto:shortest=1`,
      'setsar=1',
    ]
  }
  return [
    ...head,
    `scale=${boxW}:${boxH}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    'format=yuva420p',
    ...(l.opacity < 1 ? [`lut=a=val*${num(l.opacity)}`] : []),
    `pad=${width}:${height}:` +
      `'max(0,min(ow-iw,${num(l.x)}*ow-iw/2))':'max(0,min(oh-ih,${num(l.y)}*oh-ih/2))'` +
      ':color=black@0',
    'setsar=1',
  ]
}
/** Auf genau `count` Bilder bringen; endet die Quelle zu früh, hält das letzte Bild. */

/**
 * Eine Video-Spur zu einem durchgehenden Strom verketten (Clips, Lücken,
 * gehaltene Bilder, Übergänge) und als Ebene an `layers` anhängen. Spuren
 * ohne Bild im Abschnitt fallen weg.
 */
function compileVideoTrack(ctx: CompileContext, track: DocVideoTrack, layers: string[]): void {
  const { rate, fps, frameOf, timeOf, secondsOf, f0, f1, frames, size, background } = ctx
  const { chains, label, addInput } = ctx
  /**
   * Clip, dessen letztes Bild die Lücke am Bild `frame` füllt (`hold`): der
   * letzte Clip davor, sofern danach noch ein Clip folgt.
   */
  const holderAt = (frame: number) => {
    let held: DocVideoClip | undefined
    let next: DocVideoClip | undefined
    for (const c of track.clips) {
      if (frameOf(clipEnd(c)) <= frame) held = c
      else {
        next = c
        break
      }
    }
    // Ein ausgeblendeter Clip hält kein Bild: Es käme nach dem Ausblenden zurück.
    if (!held?.hold || held.fadeOut || !next || frameOf(next.start) <= frame) return null
    return { clip: held, next, start: frameOf(clipEnd(held)), end: frameOf(next.start) }
  }
  const parts =
    pieces(track.clips, frameOf, timeOf, f0, f1) ??
    // Der ganze Abschnitt liegt in einer gehaltenen Lücke.
    (holderAt(f0) ? [{ frames, clip: null, offset: 0 }] : null)
  if (!parts) return
  // Ein verkleinerter oder durchscheinender Clip braucht den Hintergrund
  // unter sich: Liegt er auf der untersten Spur, kommt der zuerst.
  if (layers.length === 0 && track.clips.some((c) => c.layout)) {
    const base = label('base')
    chains.push(
      `color=c=${background}:s=${size}:r=${fps},format=yuv420p,trim=end_frame=${frames}[${base}]`,
    )
    layers.push(base)
  }
  const opaque = layers.length === 0
  const format = opaque ? 'yuv420p' : 'yuva420p'
  const fill = opaque ? background : 'black@0'
  const labels: string[] = []
  const fit = (clip: DocVideoClip, offset: Time) => fitSteps(ctx, { format, fill }, clip, offset)
  const lengthSteps = (count: number): string[] => [
    `tpad=stop_mode=clone:stop_duration=${sec(secondsOf(count))}`,
    `trim=end_frame=${count}`,
    'setpts=PTS-STARTPTS',
  ]
  const clipFrames = (clip: DocVideoClip): number =>
    Math.max(1, frameOf(clipEnd(clip)) - frameOf(clip.start))
  /** Bilder der halben Übergangsdauer, höchstens `limit`. */
  const halfFrames = (clip: DocVideoClip, limit: number): number =>
    clip.transitionIn ? Math.min(limit, frameOf(Math.round(clip.transitionIn.duration / 2))) : 0
  /** Blende mit Zeiten im Clip, damit sie über Abschnittsgrenzen hinweg stimmt. */
  const fadeSteps = (dir: 'in' | 'out', startFrame: number, count: number, local: number) => [
    `setpts=PTS+${sec(secondsOf(local))}/TB`,
    `fade=t=${dir}:st=${sec(secondsOf(startFrame))}:d=${sec(secondsOf(count))}` +
      (opaque ? `:color=${background}` : ':alpha=1'),
    'setpts=PTS-STARTPTS',
  ]
  /** Letztes Bild von `clip`, `count` Bilder lang angehalten. */
  const frozenSteps = (clip: DocVideoClip, count: number): string => {
    const total = clipFrames(clip)
    const tail = Math.min(total, Math.max(1, Math.ceil(rate.num / rate.den / 2)))
    const offset = Math.max(0, timeOf(frameOf(clip.start) + total - tail) - clip.start)
    const index = addInput(clip, { frames: tail, clip, offset }, 'v')
    return `[${index}:v:0]${[
      ...fit(clip, offset),
      `trim=end_frame=${tail}`,
      // Letztes vorhandenes Bild, auch wenn die Quelle etwas früher endet.
      'reverse',
      'trim=end_frame=1',
      ...lengthSteps(count),
    ].join(',')}`
  }
  /** Erstes Bild des Stücks auf der Timeline. */
  let cursor = f0
  for (const piece of parts) {
    const out = label('v')
    const pieceStart = cursor
    cursor += piece.frames
    const holder = piece.clip ? null : holderAt(pieceStart)
    if (holder) {
      // Lücke mit gehaltenem Bild; beginnt der nächste Clip mit „Blende“,
      // blendet das Standbild an seinem Ende aus.
      const gap = holder.end - holder.start
      const local = pieceStart - holder.start
      const nOut = holder.next.transitionIn?.preset === 'fade' ? halfFrames(holder.next, gap) : 0
      const fade =
        nOut > 0 && local + piece.frames > gap - nOut
          ? fadeSteps('out', gap - nOut, nOut, local)
          : []
      chains.push(
        `${frozenSteps(holder.clip, piece.frames)}${fade.map((f) => `,${f}`).join('')}[${out}]`,
      )
    } else if (!piece.clip) {
      chains.push(
        `color=c=${fill}:s=${size}:r=${fps},format=${format},trim=end_frame=${piece.frames}[${out}]`,
      )
    } else {
      const clip = piece.clip
      const at = track.clips.indexOf(clip)
      const before = at > 0 ? track.clips[at - 1] : undefined
      const adjacent = before !== undefined && frameOf(clipEnd(before)) === frameOf(clip.start)
      // Voriges Bild für den Übergang: direkt davor oder über die Lücke gehalten.
      // Ein ausgeblendeter Clip liefert keins (sein Bild ist am Ende schon weg).
      const prev = before && !before.fadeOut && (adjacent || before.hold) ? before : undefined
      const after = track.clips[at + 1]
      const next = after && frameOf(after.start) === frameOf(clipEnd(clip)) ? after : undefined
      const total = clipFrames(clip)
      /** Erstes Bild dieses Stücks, gezählt im Clip. */
      const local = frameOf(clip.start + piece.offset) - frameOf(clip.start)
      const nIn = halfFrames(clip, total)
      const preset = clip.transitionIn?.preset
      const inActive = nIn > 0 && local < nIn
      // Ausblenden, wenn der nächste Clip mit „Blende“ beginnt.
      // Oder der Clip blendet selbst aus (`fadeOut`); das längere von beiden gilt.
      const ownOut = clip.fadeOut ? Math.min(total, frameOf(clip.fadeOut.duration)) : 0
      const nOut = Math.max(
        ownOut,
        next?.transitionIn?.preset === 'fade' ? halfFrames(next, total) : 0,
      )
      const outActive = nOut > 0 && local + piece.frames > total - nOut
      const fades = [
        ...(inActive && preset === 'fade' ? fadeSteps('in', 0, nIn, local) : []),
        ...(outActive ? fadeSteps('out', total - nOut, nOut, local) : []),
      ]
      if (inActive && preset && preset !== 'fade') {
        // Der Clip läuft ab seinem ersten Bild über dem angehaltenen letzten
        // Bild des vorigen Clips ein; danach wird auf das Stück gekürzt.
        const from = label('xa')
        if (prev) {
          chains.push(`${frozenSteps(prev, nIn)}[${from}]`)
        } else {
          chains.push(
            `color=c=${fill}:s=${size}:r=${fps},format=${format},trim=end_frame=${nIn}[${from}]`,
          )
        }
        const to = label('xb')
        const span = local + piece.frames
        const index = addInput(clip, { frames: span, clip, offset: 0 }, 'v')
        chains.push(`[${index}:v:0]${[...fit(clip, 0), ...lengthSteps(span)].join(',')}[${to}]`)
        chains.push(
          `[${from}][${to}]${[
            `xfade=transition=${XFADE_TYPES[preset]}:duration=${sec(secondsOf(nIn))}:offset=0`,
            `trim=start_frame=${local}:end_frame=${span}`,
            'setpts=PTS-STARTPTS',
            ...fades,
          ].join(',')}[${out}]`,
        )
      } else {
        const index = addInput(clip, piece, 'v')
        const steps = [...fit(clip, piece.offset), ...lengthSteps(piece.frames), ...fades]
        chains.push(`[${index}:v:0]${steps.join(',')}[${out}]`)
      }
    }
    labels.push(out)
  }
  const layer = label('layer')
  chains.push(
    labels.length === 1
      ? `[${labels[0]}]null[${layer}]`
      : `${labels.map((l) => `[${l}]`).join('')}concat=n=${labels.length}:v=1:a=0[${layer}]`,
  )
  layers.push(layer)
}

/**
 * Bild: jede sichtbare Video-Spur von unten nach oben, dann alle Ebenen
 * übereinander. Schreibt die Marke `[vout]`.
 */
export function compileVideo(ctx: CompileContext): void {
  const { doc, fps, frames, size, background, chains, label } = ctx
  const videoTracks = doc.tracks.filter((t): t is DocVideoTrack => t.kind === 'video' && !t.hidden)
  /** Von unten nach oben (im Dokument liegt Index 0 oben). */
  const layers: string[] = []
  for (const track of videoTracks.slice().reverse()) compileVideoTrack(ctx, track, layers)

  if (layers.length === 0) {
    chains.push(
      `color=c=${background}:s=${size}:r=${fps},format=yuv420p,trim=end_frame=${frames}[vout]`,
    )
  } else {
    let current = layers[0]
    for (let i = 1; i < layers.length; i++) {
      const next = label('mix')
      chains.push(`[${current}][${layers[i]}]overlay=format=auto:eof_action=pass[${next}]`)
      current = next
    }
    chains.push(`[${current}]format=yuv420p[vout]`)
  }
}
