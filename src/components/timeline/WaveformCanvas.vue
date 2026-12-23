<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { waveformBarsRange } from '@/lib/waveform'

/** Zeichnet eine Wellenform als gespiegelte Balken in der Textfarbe des Elements. */
const props = defineProps<{
  /** Ein Wert (0–255) je Abschnitt; `null` = (noch) keine Wellenform. */
  peaks: Uint8Array | null
}>()

/** Höchstbreite der Zeichenfläche in CSS-Pixeln (Browser-Grenze für Canvas-Größen). */
const MAX_COLUMNS = 4096

const box = ref<HTMLDivElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
let observer: ResizeObserver | null = null
let scroller: HTMLElement | null = null
let frame = 0

/** Nächster waagrecht scrollender Vorfahre (die Timeline). */
function findScroller(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowX
    if (o === 'auto' || o === 'scroll') return p
  }
  return null
}

/**
 * Sichtbarer Ausschnitt [von, bis) in Pixeln ab dem linken Rand der Wellenform.
 * Sehr breite (stark gezoomte) Clips zeichnen nur diesen Ausschnitt in voller
 * Schärfe, statt eine auf 4096 Pixel begrenzte Fläche breitzuziehen.
 */
function visibleRange(el: HTMLElement, width: number): [number, number] {
  if (width <= MAX_COLUMNS) return [0, width]
  const rect = el.getBoundingClientRect()
  const view = scroller?.getBoundingClientRect()
  const left = view ? view.left : 0
  const right = view ? view.right : window.innerWidth
  let from = Math.max(0, Math.floor(left - rect.left))
  let to = Math.min(width, Math.ceil(right - rect.left))
  if (to <= from) return [0, 0]
  // Etwas Vorlauf zu beiden Seiten, damit beim Scrollen kein Rand aufblitzt.
  const pad = Math.min(512, Math.floor((MAX_COLUMNS - (to - from)) / 2))
  if (pad > 0) {
    from = Math.max(0, from - pad)
    to = Math.min(width, to + pad)
  }
  return [from, Math.min(to, from + MAX_COLUMNS)]
}

function draw(): void {
  frame = 0
  const el = canvas.value
  const wrap = box.value
  if (!el || !wrap) return
  const width = Math.floor(wrap.clientWidth)
  const height = wrap.clientHeight
  if (width <= 0 || height <= 0) return
  const [from, to] = visibleRange(wrap, width)
  const columns = to - from
  el.style.left = `${from}px`
  el.style.width = `${columns}px`
  const ratio = Math.min(3, window.devicePixelRatio || 1)
  el.width = Math.max(1, Math.round(columns * ratio))
  el.height = Math.round(height * ratio)
  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = el.getContext('2d')
  } catch {
    ctx = null
  }
  if (!ctx) return
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, columns, height)
  if (columns <= 0) return
  ctx.fillStyle = getComputedStyle(el).color
  const mid = height / 2
  waveformBarsRange(props.peaks, width, from, columns).forEach((bar, x) => {
    // Auch Stille bekommt eine dünne Linie, damit die Länge erkennbar bleibt.
    const h = Math.max(1, bar * height)
    ctx.fillRect(x, mid - h / 2, 1, h)
  })
}

/** Beim Scrollen höchstens einmal je Bild neu zeichnen, und nur breite Clips. */
function onScroll(): void {
  if (frame || !box.value || box.value.clientWidth <= MAX_COLUMNS) return
  frame = requestAnimationFrame(draw)
}

onMounted(() => {
  if (box.value) scroller = findScroller(box.value)
  draw()
  scroller?.addEventListener('scroll', onScroll, { passive: true })
  if (typeof ResizeObserver !== 'undefined' && box.value) {
    observer = new ResizeObserver(() => draw())
    observer.observe(box.value)
  }
})
onBeforeUnmount(() => {
  observer?.disconnect()
  scroller?.removeEventListener('scroll', onScroll)
  if (frame) cancelAnimationFrame(frame)
})
watch(() => props.peaks, draw, { flush: 'post' })
</script>

<template>
  <div ref="box" class="waveform-box" aria-hidden="true">
    <canvas ref="canvas" class="waveform"></canvas>
  </div>
</template>

<style scoped>
.waveform-box {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.waveform {
  position: absolute;
  top: 0;
  left: 0;
  display: block;
  width: 100%;
  height: 100%;
}
</style>
