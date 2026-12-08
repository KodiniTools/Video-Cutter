import { graphicFilter } from '../graphicOverlay'
import { buildAss, type TextOverlay } from '../textOverlay'
import {
  ASS_PLACEHOLDER,
  FONTS_PLACEHOLDER,
  graphicMotion,
  sec,
  type CompileContext,
} from './compileBase'
import { clipEnd, type DocOverlayTrack } from './doc'
import { markerEffectFilters, markerEffectLayers } from './effects'

/**
 * Grafiken und Texte über das fertige Bild legen. Liefert den Inhalt der
 * ASS-Datei, wenn der Abschnitt Texte enthält. Erwartet `[vout]` als letzte
 * Kette und schreibt es neu.
 */
export function compileOverlays(ctx: CompileContext): string | undefined {
  const { doc, opts, fps, frameOf, secondsOf, t0, t1, width, height } = ctx
  const { chains, label, pushInput } = ctx
  // Beide liegen über allen Video-Spuren: erst die Grafiken (untere Spur
  // zuerst), darüber die Texte. Ihre Zeiten sind die der ganzen Timeline; das
  // Bild wird dafür kurz auf diese Zeiten verschoben. So laufen Animationen
  // über Abschnittsgrenzen hinweg nahtlos weiter.
  const texts: TextOverlay[] = []
  const graphics: Array<{ index: number; filter: (i: string, o: string) => string }> = []
  const overlayTracks = doc.tracks.filter(
    (t): t is DocOverlayTrack => t.kind === 'overlay' && !t.hidden,
  )
  for (const track of overlayTracks.slice().reverse()) {
    for (const clip of track.clips) {
      const start = secondsOf(frameOf(clip.start))
      const end = secondsOf(frameOf(clipEnd(clip)))
      if (end <= t0 || start >= t1 || end <= start) continue
      if (clip.kind === 'text' && clip.text) texts.push({ ...clip.text, start, end })
      const g = clip.kind === 'graphic' ? clip.graphic : undefined
      const image = g ? opts.graphics?.[g.png] : undefined
      if (!g || !image) continue
      // Das PNG ist für die Projekthöhe `refHeight` gezeichnet: auf die
      // Ausgabegröße bringen (Vorschau kleiner, Export meist 1:1).
      const factor = height / g.refHeight
      const w = Math.max(1, Math.round(image.width * factor))
      const h = Math.max(1, Math.round(image.height * factor))
      // Das Bild läuft nur rund um seine Einblendzeit mit (ein Bild Vorlauf,
      // zwei Bilder Nachlauf) statt über das ganze Stück: Bei hunderten
      // Grafiken (Elemente an Takt-Markern) dauerte der Export sonst Stunden.
      const from = Math.max(t0, start - secondsOf(1))
      const span = Math.min(t1, end) - from + secondsOf(2)
      const pre = [
        `setpts=PTS+${sec(from)}/TB`,
        ...(w === image.width && h === image.height ? [] : [`scale=${w}:${h}`]),
      ]
      const index = pushInput(['-loop', '1', '-framerate', fps, '-t', sec(span), '-i', image.path])
      const overlay = {
        width: w,
        height: h,
        x: g.x,
        y: g.y,
        start,
        end,
        animation: g.animation,
        loop: g.loop,
        animSpeed: g.animSpeed,
        ...(g.animOut !== undefined
          ? { animOut: g.animOut, animOutSpeed: g.animOutSpeed ?? 1 }
          : {}),
        ...(g.loopSpeed !== undefined ? { loopSpeed: g.loopSpeed } : {}),
        ...(g.keys?.length ? { motion: graphicMotion(g.keys, start, g.ease === 'smooth') } : {}),
      }
      graphics.push({
        index,
        filter: (i, o) =>
          graphicFilter(overlay, index, `[${i}]`, `[${o}]`, width, height, pre, true),
      })
    }
  }
  let ass: string | undefined
  if (texts.length > 0) ass = buildAss(texts, width, height)
  if (ass !== undefined || graphics.length > 0) {
    const last = chains.length - 1
    chains[last] = chains[last].replace(/\[vout\]$/, '[vplain]')
    let head = `[vplain]setpts=PTS+${sec(t0)}/TB,`
    if (graphics.length > 0) {
      let current = label('gbase')
      chains.push(`[vplain]setpts=PTS+${sec(t0)}/TB[${current}]`)
      for (const g of graphics) {
        const next = label('gmix')
        chains.push(g.filter(current, next))
        current = next
      }
      head = `[${current}]`
    }
    chains.push(
      head +
        (ass === undefined
          ? ''
          : `ass=filename=${ASS_PLACEHOLDER}:fontsdir=${FONTS_PLACEHOLDER},`) +
        'setpts=PTS-STARTPTS,format=yuv420p[vout]',
    )
  }
  return ass
}

/**
 * Drop-Effekte und Film-Looks an Markern. Erwartet `[vout]` als letzte Kette
 * und schreibt es neu.
 */
export function compileMarkerEffects(ctx: CompileContext): void {
  const { doc, secondsOf, t0, t1, width, height, chains } = ctx
  // Ganz oben über Bild, Grafiken und Texten; Zeiten wie bei den Grafiken.
  const fx = markerEffectFilters(doc.effects ?? [], {
    t0,
    t1,
    frameSec: secondsOf(1),
    width,
    height,
  })
  // Kratzer und Staub: eigene Ebenen (Rauschen als Alpha), über alles gelegt.
  const lookLayers = markerEffectLayers(doc.effects ?? [], { t0, t1, width, height })
  if (fx.length > 0 || lookLayers.length > 0) {
    const last = chains.length - 1
    chains[last] = chains[last].replace(/\[vout\]$/, '[vprefx]')
    let cur = 'vfx0'
    chains.push(`[vprefx]setpts=PTS+${sec(t0)}/TB${fx.length ? `,${fx.join(',')}` : ''}[${cur}]`)
    lookLayers.forEach((layer, k) => {
      chains.push(...layer.chains)
      const next = `vfx${k + 1}`
      chains.push(
        `[${cur}][${layer.label}]overlay=eof_action=pass:repeatlast=0` +
          `:enable='gte(t,${sec(layer.from)})*lt(t,${sec(layer.to)})'[${next}]`,
      )
      cur = next
    })
    chains.push(`[${cur}]setpts=PTS-STARTPTS,format=yuv420p[vout]`)
  }
}
