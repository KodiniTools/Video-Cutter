<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { followScroll } from '@/timeline/follow'
import TimelineClip, { type ClipGrab } from './TimelineClip.vue'
import TrackHeader from './TrackHeader.vue'
import TrackRemoveDialog from './TrackRemoveDialog.vue'
import MarkerBar from './view/MarkerBar.vue'
import TimelineToolbar from './view/TimelineToolbar.vue'
import { useTimelineCommands } from './view/useTimelineCommands'
import { formatTimeMs } from '@/lib/timeFormat'
import { MAX_ZOOM, MIN_ZOOM, useTimelineStore } from '@/stores/timeline'
import { useTimelineBeatsStore } from '@/stores/timelineBeats'
import { fitZoom, pxToTime, rulerTicks, timeToPx } from '@/timeline/layout'
import {
  findClip,
  frameTime,
  MICROS_PER_SECOND,
  timeToSeconds,
  type Clip,
  type Marker,
  type Time,
  type TrackKind,
} from '@/timeline/model'

/**
 * Mehrspur-Timeline: Lineal, Spuren mit Clips, Abspielkopf, Zoom und Auswahl.
 * Clips lassen sich ziehen (auch auf eine andere Spur gleicher Art), an den
 * Rändern trimmen, am Abspielkopf teilen und löschen – per Maus und Tastatur.
 */
const { t } = useI18n()
const store = useTimelineStore()

/** Breite der Spalte mit den Spurnamen (px). */
const HEADER_WIDTH = 150
/** Freier Platz hinter dem letzten Clip (px), mindestens. */
const TAIL = 240
const TRACK_HEIGHT: Record<TrackKind, number> = { video: 56, audio: 48, overlay: 48 }
const ZOOM_STEP = 1.5

const scroller = ref<HTMLDivElement | null>(null)
const viewportWidth = ref(800)
const scrollLeft = ref(0)
let observer: ResizeObserver | null = null

const laneViewport = computed(() => Math.max(100, viewportWidth.value - HEADER_WIDTH))
// Hinter dem Ende bleibt eine halbe Ansicht frei, damit der Abspielkopf auch
// dort in der Mitte stehen kann.
const contentWidth = computed(() =>
  Math.ceil(
    Math.max(
      timeToPx(store.duration, store.zoom) + Math.max(TAIL, laneViewport.value / 2),
      laneViewport.value,
    ),
  ),
)
const playheadLeft = computed(() => HEADER_WIDTH + timeToPx(store.playhead, store.zoom))

/** Nur die Striche im sichtbaren Bereich (lange Timelines hätten sonst Zehntausende). */
const ticks = computed(() =>
  rulerTicks(
    store.zoom,
    pxToTime(scrollLeft.value - 200, store.zoom),
    pxToTime(Math.min(contentWidth.value, scrollLeft.value + laneViewport.value + 200), store.zoom),
  ).map((tick) => ({ ...tick, left: timeToPx(tick.time, store.zoom) })),
)

// Takt-Raster der Musik (nur der sichtbare Ausschnitt, sonst wären es Tausende Linien).
const beats = useTimelineBeatsStore()
const beatLines = computed(() => {
  const from = pxToTime(scrollLeft.value - 200, store.zoom)
  const to = pxToTime(scrollLeft.value + laneViewport.value + 200, store.zoom)
  return beats.visibleTimes
    .filter((time) => time >= from && time <= to)
    .map((time) => ({ time, left: timeToPx(time, store.zoom) }))
})

function measure(): void {
  const el = scroller.value
  if (!el) return
  if (el.clientWidth > 0) viewportWidth.value = el.clientWidth
  scrollLeft.value = el.scrollLeft
}

// Der Scroll-Bereich entsteht erst mit der ersten Spur: Breite dann messen und beobachten.
watch(
  scroller,
  (el) => {
    observer?.disconnect()
    observer = null
    if (!el) return
    measure()
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(el)
    }
  },
  { immediate: true, flush: 'post' },
)
onBeforeUnmount(() => observer?.disconnect())

// --- Abspielkopf -------------------------------------------------------------

function seekFromEvent(event: PointerEvent): void {
  const ruler = event.currentTarget as HTMLElement
  store.seek(pxToTime(event.clientX - ruler.getBoundingClientRect().left, store.zoom))
}

function onRulerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  seekFromEvent(event)
}

function onRulerMove(event: PointerEvent): void {
  // Nur bei gedrückter Haupttaste (Ziehen über das Lineal).
  if (event.buttons & 1) seekFromEvent(event)
}

// Die Timeline folgt dem Abspielkopf: beim Abspielen steht er in der Mitte,
// pausiert bleibt die Ansicht stehen (siehe followScroll).
watch(
  () => [store.playhead, store.playing] as const,
  () => {
    const el = scroller.value
    if (!el) return
    const target = followScroll({
      playheadPx: timeToPx(store.playhead, store.zoom),
      viewport: laneViewport.value,
      contentWidth: contentWidth.value,
      scrollLeft: el.scrollLeft,
      playing: store.playing,
    })
    if (target === null) return
    el.scrollLeft = target
    measure()
  },
  { flush: 'post' },
)

// --- Zoom ----------------------------------------------------------------------

/** Zoom ändern und die Stelle unter `anchorPx` (im sichtbaren Bereich) festhalten. */
function zoomTo(next: number, anchorPx = 0): void {
  const el = scroller.value
  const before = store.zoom
  store.setZoom(next)
  if (!el || store.zoom === before) return
  const target = (el.scrollLeft + anchorPx) * (store.zoom / before) - anchorPx
  void nextTick(() => {
    el.scrollLeft = Math.max(0, target)
    measure()
  })
}

function onWheel(event: WheelEvent): void {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  const el = scroller.value
  const anchor = el
    ? Math.max(0, event.clientX - el.getBoundingClientRect().left - HEADER_WIDTH)
    : 0
  zoomTo(store.zoom * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP), anchor)
}

function fit(): void {
  store.setZoom(fitZoom(store.duration, laneViewport.value, MIN_ZOOM, MAX_ZOOM))
  void nextTick(() => {
    if (scroller.value) scroller.value.scrollLeft = 0
    measure()
  })
}

// --- Auswahl und Ziehen ----------------------------------------------------

/** Ab so vielen Pixeln Bewegung gilt ein gedrückter Zeiger als Ziehen. */
const DRAG_THRESHOLD = 3

interface Drag {
  id: string
  mode: ClipGrab
  pointerId: number
  startX: number
  startScroll: number
  /** Zeit des gegriffenen Rands bzw. Clip-Beginns beim Greifen. */
  origin: Time
  active: boolean
  /** Rand ziehen ändert das Tempo statt den Ausschnitt (Dehnen). */
  stretch: boolean
}
let drag: Drag | null = null
const dragging = ref(false)
/**
 * Schalter „Tempo dehnen“: Ränder von Video-/Ton-Clips dehnen den Clip statt
 * ihn zu trimmen. Alt beim Greifen wirkt für dieses eine Ziehen genauso.
 */
const stretchMode = ref(false)

/**
 * Klick auf den Spurkopf (auch auf den Namen) macht die Spur aktiv; die kleinen
 * Knöpfe und Felder darin behalten ihre eigene Wirkung.
 */
function activateFromHead(event: PointerEvent, trackId: string): void {
  const el = event.target as Element | null
  if (el?.closest('button.mini, input, select, textarea, label')) return
  store.setTarget(trackId)
}

/** Klick auf die leere Fläche einer Spur hebt die Auswahl auf und macht die Spur aktiv. */
function onLaneDown(trackId: string): void {
  store.select([])
  store.setTarget(trackId)
}

function onGrab(id: string, mode: ClipGrab, event: PointerEvent): void {
  root.value?.focus({ preventScroll: true })
  const toggle = event.ctrlKey || event.metaKey || event.shiftKey
  if (toggle) return store.selectClip(id, true)
  if (!store.selection.includes(id)) store.selectClip(id)
  store.revealSelection()
  const loc = findClip(store.doc, id)
  if (!loc || loc.track.locked) return
  const clip = loc.clip
  drag = {
    id,
    mode,
    pointerId: event.pointerId,
    startX: event.clientX,
    startScroll: scroller.value?.scrollLeft ?? 0,
    origin: mode === 'end' ? clip.start + clip.duration : clip.start,
    active: false,
    stretch:
      mode !== 'move' &&
      (clip.kind === 'video' || clip.kind === 'audio') &&
      (stretchMode.value || event.altKey),
  }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragEnd)
  window.addEventListener('pointercancel', onDragCancel)
}

function onDragMove(event: PointerEvent): void {
  if (!drag) return
  const scrolled = (scroller.value?.scrollLeft ?? 0) - drag.startScroll
  const dx = event.clientX - drag.startX + scrolled
  if (!drag.active) {
    if (Math.abs(dx) < DRAG_THRESHOLD) return
    drag.active = true
    dragging.value = true
    store.beginGesture()
  }
  const time = drag.origin + Math.round((dx / store.zoom) * MICROS_PER_SECOND)
  if (drag.mode === 'move') store.dragClipTo(drag.id, time, trackAt(event))
  else if (drag.stretch) store.dragStretchTo(drag.id, drag.mode, time)
  else store.dragTrimTo(drag.id, drag.mode, time)
}

/** Spur unter dem Zeiger (für das Ziehen auf eine andere Spur). */
function trackAt(event: PointerEvent): string | undefined {
  if (typeof document.elementFromPoint !== 'function') return undefined
  const el = document.elementFromPoint(event.clientX, event.clientY)
  return el?.closest<HTMLElement>('[data-track]')?.dataset.track
}

function stopDrag(): void {
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragEnd)
  window.removeEventListener('pointercancel', onDragCancel)
  drag = null
  dragging.value = false
}

function onDragEnd(): void {
  if (drag?.active) store.endGesture()
  stopDrag()
}

function onDragCancel(): void {
  if (drag?.active) store.cancelGesture()
  stopDrag()
}

onBeforeUnmount(onDragCancel)

// --- Befehle (Knöpfe und Tastatur) ------------------------------------------

const root = ref<HTMLElement | null>(null)
/** Befehle, die Werkzeugleiste, Marker-Zeile und Tastatur gemeinsam nutzen. */
const commands = useTimelineCommands(root)
const { run, split, remove, duplicate, copy, paste } = commands

/** Spur, für die gerade die Warnung vor dem Löschen samt Inhalt offen ist. */
const removing = ref<{ id: string; name: string; count: number } | null>(null)

/** Leere Spur sofort entfernen; hat sie Inhalt, erst warnen. */
function askRemoveTrack(trackId: string): void {
  const track = store.doc.tracks.find((t) => t.id === trackId)
  if (track && track.clips.length > 0 && !track.locked) {
    removing.value = { id: track.id, name: track.name, count: track.clips.length }
    return
  }
  run(() => store.removeTrack(trackId))
}

function confirmRemoveTrack(): void {
  const target = removing.value
  removing.value = null
  if (target) run(() => store.removeTrack(target.id))
}

function cancelRemoveTrack(): void {
  removing.value = null
  void nextTick(() => root.value?.focus())
}

// --- Marker --------------------------------------------------------------------

/** Angeklickter Marker: Name und Löschen stehen dann in der Marker-Zeile. */
const selectedMarkerId = ref<string | null>(null)
const markers = computed(() => {
  // Anzahl gebundener Clips je Marker (für das Zeichen am Fähnchen).
  const bound = new Map<string, number>()
  for (const track of store.doc.tracks)
    for (const c of track.clips as Clip[])
      if (c.marker) bound.set(c.marker, (bound.get(c.marker) ?? 0) + 1)
  return store.doc.markers.map((m) => ({
    marker: m,
    left: timeToPx(m.at, store.zoom),
    bound: bound.get(m.id) ?? 0,
  }))
})
const markerTime = (m: Marker) => formatTimeMs(timeToSeconds(m.at))
const markerBar = ref<InstanceType<typeof MarkerBar> | null>(null)

function addMarker(): void {
  run(() => {
    const id = store.addMarkerAtPlayhead()
    if (id) selectedMarkerId.value = id
    return id !== null
  })
  void nextTick(() => markerBar.value?.focusName())
}

function pickMarker(m: Marker): void {
  selectedMarkerId.value = m.id
  store.seek(m.at)
}

function removeMarker(id: string): void {
  run(() => store.removeMarker(id))
  if (selectedMarkerId.value === id) selectedMarkerId.value = null
}

let markerDrag: {
  id: string
  pointerId: number
  startX: number
  originPx: number
  moved: boolean
} | null = null

function onMarkerDown(event: PointerEvent, m: Marker): void {
  if (event.button !== 0) return
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  markerDrag = {
    id: m.id,
    pointerId: event.pointerId,
    startX: event.clientX,
    originPx: timeToPx(m.at, store.zoom),
    moved: false,
  }
}

function onMarkerMove(event: PointerEvent): void {
  const d = markerDrag
  if (!d || event.pointerId !== d.pointerId) return
  const dx = event.clientX - d.startX
  if (!d.moved) {
    if (Math.abs(dx) < 4) return
    d.moved = true
    store.beginGesture()
  }
  store.dragMarkerTo(d.id, pxToTime(d.originPx + dx, store.zoom))
}

function onMarkerUp(event: PointerEvent): void {
  const d = markerDrag
  if (!d || event.pointerId !== d.pointerId) return
  markerDrag = null
  if (d.moved) store.endGesture()
}

function stepPlayhead(frames: number): void {
  const fps = store.doc.settings.fps
  const index = Math.round((store.playhead * fps) / MICROS_PER_SECOND) + frames
  store.seek(frameTime(Math.max(0, index), fps))
}

function onKeydown(event: KeyboardEvent): void {
  const mod = event.ctrlKey || event.metaKey
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  let handled = true
  if (key === 'Escape') {
    if (drag) onDragCancel()
    else if (store.replaceTarget !== null) store.cancelReplace()
    else store.select([])
  } else if (mod && key === 'z') {
    if (event.shiftKey) store.redo()
    else store.undo()
  } else if (mod && key === 'y') store.redo()
  else if (mod && key === 'a') store.selectAll()
  else if (mod && (key === 'd' || key === 'c' || key === 'v')) {
    // In Eingabefeldern (z. B. Zahlenfeld im Spurkopf) bleiben Kopieren und
    // Einfügen beim Browser, ebenso ohne markierten bzw. kopierten Clip.
    const el = event.target as HTMLElement | null
    const typing = !!el?.closest?.('input, textarea, select, [contenteditable="true"]')
    if (typing) handled = false
    else if (key === 'd') duplicate()
    else if (key === 'c' && store.selection.length) copy()
    else if (key === 'v' && store.canPaste) paste()
    else handled = false
  } else if (mod || event.altKey) handled = false
  else if (key === 'Delete' || key === 'Backspace') remove(event.shiftKey)
  else if (key === 's') split()
  else if (key === 'm') addMarker()
  else if (key === ' ') store.togglePlay()
  else if (key === 'ArrowLeft')
    stepPlayhead(event.shiftKey ? -Math.round(store.doc.settings.fps) : -1)
  else if (key === 'ArrowRight')
    stepPlayhead(event.shiftKey ? Math.round(store.doc.settings.fps) : 1)
  else if (key === 'Home') store.seek(0)
  else if (key === 'End') store.seek(store.duration)
  else handled = false
  if (handled) event.preventDefault()
}
</script>

<template>
  <section
    ref="root"
    class="timeline"
    :class="{ dragging }"
    data-testid="timeline"
    tabindex="0"
    :aria-label="t('timeline.label')"
    @keydown="onKeydown"
  >
    <TimelineToolbar
      v-model:stretch="stretchMode"
      :commands="commands"
      @zoom="(dir) => zoomTo(dir === 'in' ? store.zoom * ZOOM_STEP : store.zoom / ZOOM_STEP)"
      @fit="fit"
      @add-marker="addMarker"
    />

    <MarkerBar
      v-if="store.doc.markers.length"
      ref="markerBar"
      v-model:selected="selectedMarkerId"
      :commands="commands"
      @remove="removeMarker"
    />

    <p v-if="!store.doc.tracks.length" class="empty">{{ t('timeline.empty') }}</p>

    <div v-else ref="scroller" class="scroller" @scroll="measure" @wheel="onWheel">
      <div class="grid" :style="{ width: `${HEADER_WIDTH + contentWidth}px` }">
        <div class="row ruler-row" :class="{ 'has-markers': markers.length > 0 }">
          <div class="head corner" :style="{ width: `${HEADER_WIDTH}px` }"></div>
          <div
            class="ruler"
            data-testid="timeline-ruler"
            :style="{ width: `${contentWidth}px` }"
            @pointerdown="onRulerDown"
            @pointermove="onRulerMove"
          >
            <span
              v-for="tick in ticks"
              :key="tick.time"
              class="tick"
              :class="{ major: tick.major }"
              :style="{ left: `${tick.left}px` }"
            >
              <span v-if="tick.label" class="tick-label">{{ tick.label }}</span>
            </span>
            <button
              v-for="m in markers"
              :key="m.marker.id"
              type="button"
              class="marker"
              :class="{
                active: m.marker.id === selectedMarkerId,
                beat: m.marker.beat,
                scene: m.marker.scene,
              }"
              :data-marker="m.marker.id"
              :style="{ left: `${m.left}px` }"
              :title="m.marker.label || t('timeline.marker.unnamed')"
              :aria-label="
                t('timeline.marker.flag', {
                  name: m.marker.label || t('timeline.marker.unnamed'),
                  time: markerTime(m.marker),
                })
              "
              :aria-pressed="m.marker.id === selectedMarkerId"
              @pointerdown.stop="onMarkerDown($event, m.marker)"
              @pointermove.stop="onMarkerMove"
              @pointerup="onMarkerUp"
              @pointercancel="onMarkerUp"
              @click="pickMarker(m.marker)"
              @keydown.delete.stop.prevent="removeMarker(m.marker.id)"
            >
              <span class="marker-label">{{ m.marker.label }}</span>
              <span
                v-if="m.marker.effect"
                class="marker-count"
                data-testid="timeline-marker-fx"
                :title="t(`timeline.marker.effect.kinds.${m.marker.effect.kind}`)"
                >✦</span
              >
              <span
                v-if="m.bound"
                class="marker-count"
                data-testid="timeline-marker-count"
                :title="t('timeline.marker.elements.count', { count: m.bound })"
                >⚡{{ m.bound }}</span
              >
            </button>
          </div>
        </div>

        <div
          v-for="(track, index) in store.doc.tracks"
          :key="track.id"
          class="row track"
          :data-kind="track.kind"
          :data-track="track.id"
          :data-locked="track.locked"
          :data-off="track.kind === 'audio' ? track.muted : track.hidden"
          :data-target="store.activeTarget === track.id"
          :style="{ height: `${TRACK_HEIGHT[track.kind]}px` }"
        >
          <div
            class="head"
            :style="{ width: `${HEADER_WIDTH}px` }"
            @pointerdown="(e) => activateFromHead(e, track.id)"
          >
            <TrackHeader
              :track="track"
              :can-move-up="index > 0"
              :can-move-down="index < store.doc.tracks.length - 1"
              :is-target="store.activeTarget === track.id"
              @target="store.setTarget(store.activeTarget === track.id ? null : track.id)"
              @update="(patch) => run(() => store.updateTrack(track.id, patch))"
              @move="(delta) => run(() => store.moveTrack(track.id, index + delta))"
              @remove="askRemoveTrack(track.id)"
            />
          </div>
          <div
            class="lane"
            :style="{ width: `${contentWidth}px` }"
            @pointerdown.self="onLaneDown(track.id)"
          >
            <TimelineClip
              v-for="clip in track.clips"
              :key="clip.id"
              :clip="clip"
              :zoom="store.zoom"
              :height="TRACK_HEIGHT[track.kind]"
              :selected="store.selection.includes(clip.id)"
              :locked="track.locked"
              @grab="onGrab"
            />
          </div>
        </div>

        <div
          v-for="m in markers"
          :key="m.marker.id"
          class="marker-line"
          :class="{ beat: m.marker.beat, scene: m.marker.scene }"
          :style="{ left: `${HEADER_WIDTH + m.left}px` }"
        ></div>
        <div
          v-for="b in beatLines"
          :key="`beat-${b.time}`"
          class="beat-line"
          data-testid="timeline-beat-line"
          :style="{ left: `${HEADER_WIDTH + b.left}px` }"
        ></div>
        <div
          class="playhead"
          data-testid="timeline-playhead"
          :style="{ left: `${playheadLeft}px` }"
        ></div>
      </div>
    </div>
    <TrackRemoveDialog
      v-if="removing"
      :name="removing.name"
      :count="removing.count"
      @confirm="confirmRemoveTrack"
      @cancel="cancelRemoveTrack"
    />
  </section>
</template>

<style scoped>
.timeline {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
  padding: var(--ds-space-3);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-surface-1);
}
.timeline:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.timeline.dragging,
.timeline.dragging :deep(.clip) {
  cursor: grabbing;
}
.empty {
  margin: 0;
  padding: var(--ds-space-6);
  border: 1px dashed var(--ds-border);
  border-radius: var(--ds-radius-md);
  color: var(--ds-text-2);
  font-size: var(--ds-text-sm);
  text-align: center;
}
.scroller {
  overflow-x: auto;
  overflow-y: hidden;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-0);
}
.grid {
  position: relative;
}
.row {
  display: flex;
}
.row + .row {
  border-top: 1px solid var(--ds-border);
}
.head {
  position: sticky;
  left: 0;
  z-index: 3;
  flex: none;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 var(--ds-space-2);
  border-right: 1px solid var(--ds-border);
  background: var(--ds-surface-2);
  box-sizing: border-box;
}
.track[data-locked='true'] .lane {
  background: repeating-linear-gradient(135deg, transparent 0 8px, var(--ds-surface-2) 8px 16px);
}
.track[data-off='true'] .lane {
  opacity: 0.45;
}
/* Aktive Spur: neue Clips der passenden Art landen hier. */
.track[data-target='true'] .head {
  box-shadow: inset 3px 0 0 var(--ds-accent);
  /* Tönung als Bild über der deckenden Grundfarbe: der Kopf bleibt undurchsichtig. */
  background-image: linear-gradient(
    color-mix(in srgb, var(--ds-accent) 14%, transparent),
    color-mix(in srgb, var(--ds-accent) 14%, transparent)
  );
}
.track[data-target='true'] .lane {
  background-image: linear-gradient(
    color-mix(in srgb, var(--ds-accent) 6%, transparent),
    color-mix(in srgb, var(--ds-accent) 6%, transparent)
  );
}
/* Bleibt oben stehen, wenn viele Spuren in der Höhe scrollen. */
.ruler-row {
  position: sticky;
  top: 0;
  z-index: 4;
  height: 28px;
  background: var(--ds-surface-0);
}
.ruler {
  position: relative;
  flex: none;
  cursor: pointer;
  touch-action: none;
  user-select: none;
}
.tick {
  position: absolute;
  bottom: 0;
  height: 6px;
  border-left: 1px solid var(--ds-border-strong);
}
.tick.major {
  height: 12px;
}
.tick-label {
  position: absolute;
  bottom: 12px;
  left: 3px;
  font-size: var(--ds-text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ds-text-2);
  white-space: nowrap;
}
.lane {
  position: relative;
  flex: none;
}
.marker:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
/* Mit Markern bekommt das Lineal oben einen eigenen Streifen für die Fähnchen. */
.ruler-row.has-markers {
  height: 44px;
}
.marker {
  position: absolute;
  top: 2px;
  z-index: 1;
  display: flex;
  align-items: center;
  height: 14px;
  min-width: 10px;
  max-width: 140px;
  padding: 0 4px;
  border: 0;
  border-left: 2px solid var(--ds-accent);
  border-radius: 0 var(--ds-radius-sm) var(--ds-radius-sm) 0;
  background: var(--ds-accent-soft);
  color: var(--ds-text);
  font-size: var(--ds-text-xs);
  line-height: 1;
  cursor: grab;
  touch-action: none;
}
.marker.active {
  background: var(--ds-accent);
  color: var(--ds-surface-0);
}
.marker-label {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.marker-count {
  flex: none;
  margin-left: 2px;
  font-variant-numeric: tabular-nums;
}
.marker-line {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 1;
  width: 0;
  border-left: 1px dashed var(--ds-accent);
  opacity: 0.6;
  pointer-events: none;
}
/* Takt-Marker: schmales Fähnchen ohne Namen, leisere Linie. */
.marker.beat {
  min-width: 6px;
  padding: 0;
}
.marker-line.beat {
  opacity: 0.35;
}
/* Szenen-Marker: schmales Fähnchen ohne Namen, blaue Linie. */
.marker.scene {
  min-width: 6px;
  padding: 0;
  border-left-color: #1e6fd9;
  background: rgba(30, 111, 217, 0.25);
}
.marker-line.scene {
  border-left-color: #1e6fd9;
  opacity: 0.6;
}
/* Takt-Raster (noch nicht übernommen): feine Linien über allen Spuren. */
.beat-line {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 1;
  width: 0;
  border-left: 1px solid var(--ds-success, #2e7d32);
  opacity: 0.45;
  pointer-events: none;
}
.playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 2;
  width: 2px;
  margin-left: -1px;
  background: var(--vc-playhead);
  pointer-events: none;
}
</style>
