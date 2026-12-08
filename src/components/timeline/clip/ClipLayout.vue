<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from '../RangeSpinner.vue'
import { formatTimeMs } from '@/lib/timeFormat'
import { useTimelineStore } from '@/stores/timeline'
import {
  LAYOUT_POS_MAX,
  LAYOUT_POS_MIN,
  MIN_LAYOUT_SCALE,
  timeToSeconds,
  type ClipLayout,
  type VideoClip,
} from '@/timeline/model'
import { clipSourceSize, layoutBox, withFreeLayout } from '@/timeline/positionFrame'
import {
  canAddKey,
  FULL_LAYOUT,
  keyIndexAt,
  layoutAt,
  visibleKeys,
  withKeyAt,
  withLayoutChange,
  withoutKey,
} from '@/timeline/layoutKeys'
import type { ClipGesture } from './useClipGesture'

/**
 * Feld „Clip“, Abschnitt Bild-in-Bild: Größe, Lage und Deckkraft des
 * markierten Video-Clips samt Keyframes der Lage.
 */
const props = defineProps<{ video: VideoClip; gesture: ClipGesture }>()
const { t } = useI18n()
const store = useTimelineStore()

const LAYOUT_FIELDS = ['scale', 'opacity', 'x', 'y'] as const
type LayoutField = (typeof LAYOUT_FIELDS)[number]
/** Zeit im Clip, an der der Abspielkopf steht (in den Clip geholt). */
const layoutOffset = computed(() => {
  const clip = props.video
  return Math.min(clip.duration, Math.max(0, store.playhead - clip.start))
})
/**
 * Der Video-Clip mit freier Lage: Eine Lage von früher (ganz im Bild gehalten)
 * ist umgerechnet, das Bild bleibt dabei, wo es ist. Ändern geht von hier aus.
 */
const layoutClip = computed(() => withFreeLayout(props.video, store.doc))
/** Lage am Abspielkopf (mit Keyframes: der Wert an dieser Stelle). */
const layout = computed<ClipLayout>(() => layoutAt(layoutClip.value, layoutOffset.value))
const hasLayout = computed(() => props.video.layout !== undefined)
const isPosition = (field: LayoutField) => field === 'x' || field === 'y'
/** Waagerecht/Senkrecht: −50 … 150 % (50 = Mitte), damit das Bild ganz hinausgeschoben werden kann. */
const layoutMin = (field: LayoutField) =>
  field === 'scale' ? MIN_LAYOUT_SCALE * 100 : isPosition(field) ? LAYOUT_POS_MIN * 100 : 0
const layoutMax = (field: LayoutField) => (isPosition(field) ? LAYOUT_POS_MAX * 100 : 100)

function onLayout(field: LayoutField, e: Event): void {
  const clip = layoutClip.value
  props.gesture.begin()
  const value = Number((e.target as HTMLInputElement).value) / 100
  store.setClipLayout(clip.id, withLayoutChange(clip, layoutOffset.value, { [field]: value }))
}

/** Abstand zum Bildrand beim Legen in eine Ecke (Anteil des Projektformats). */
const CORNER_MARGIN = 0.03
const CORNERS = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const
type Corner = (typeof CORNERS)[number]

/**
 * In eine Ecke legen; ein Clip in voller Größe wird dabei auf ein Drittel
 * verkleinert. Der Abstand zum Rand zählt vom Bild selbst (bei einem Hochkant-
 * Video in einem Querformat also vom schmalen Bild, nicht vom Rahmen).
 */
function toCorner(corner: Corner): void {
  props.gesture.commit()
  const clip = layoutClip.value
  const scale = layout.value.scale >= 1 ? 0.33 : layout.value.scale
  const { width, height } = store.doc.settings
  const src = clipSourceSize(clip, store.doc)
  const box = layoutBox(
    { x: 0.5, y: 0.5, scale, free: true },
    src.width || width,
    src.height || height,
    width,
    height,
  )
  const nearX = CORNER_MARGIN + box.width / 2
  const nearY = CORNER_MARGIN + box.height / 2
  const round = (v: number) => Math.round(v * 10000) / 10000
  store.setClipLayout(
    clip.id,
    withLayoutChange(clip, layoutOffset.value, {
      scale,
      x: round(corner === 'topLeft' || corner === 'bottomLeft' ? nearX : 1 - nearX),
      y: round(corner === 'topLeft' || corner === 'topRight' ? nearY : 1 - nearY),
    }),
  )
}

function resetLayout(): void {
  props.gesture.commit()
  store.setClipLayout(props.video.id, null)
}

// --- Keyframes der Lage ---------------------------------------------------------

/** Steht der Abspielkopf auf dem Clip? Nur dort lässt sich ein Keyframe setzen. */
const playheadOnClip = computed(() => {
  const clip = props.video
  return store.playhead >= clip.start && store.playhead <= clip.start + clip.duration
})
const layoutKeys = computed(() => {
  const clip = props.video
  const current = keyIndexAt(clip, layoutOffset.value)
  return visibleKeys(clip).map((k) => ({
    ...k,
    time: formatTimeMs(timeToSeconds(k.offset)),
    current: playheadOnClip.value && k.index === current,
  }))
})
const hiddenKeys = computed(() => (props.video.layout?.keys?.length ?? 0) - layoutKeys.value.length)
const canKey = computed(() => playheadOnClip.value && canAddKey(props.video, layoutOffset.value))

const layoutSmooth = computed(() => props.video.layout?.ease === 'smooth')

/** Bewegung zwischen den Keyframes: weich oder gleichmäßig. */
function setLayoutSmooth(e: Event): void {
  props.gesture.commit()
  const clip = layoutClip.value
  if (!clip.layout?.keys?.length) return
  const { ease: _ease, ...rest } = clip.layout
  const smooth = (e.target as HTMLInputElement).checked
  store.setClipLayout(clip.id, smooth ? { ...rest, ease: 'smooth' } : rest)
}

function addLayoutKey(): void {
  props.gesture.commit()
  const clip = layoutClip.value
  if (canKey.value) store.setClipLayout(clip.id, withKeyAt(clip, layoutOffset.value))
}

function seekLayoutKey(offset: number): void {
  store.seek(props.video.start + offset)
}

function removeLayoutKey(index: number): void {
  props.gesture.commit()
  const clip = layoutClip.value
  store.setClipLayout(clip.id, withoutKey(clip, index))
}
</script>

<template>
  <fieldset class="crop" data-testid="clip-layout">
    <legend>{{ t('timeline.clipInspector.layout') }}</legend>
    <label v-for="field in LAYOUT_FIELDS" :key="field" class="side">
      <span>{{ t(`timeline.clipInspector.layoutFields.${field}`) }}</span>
      <RangeSpinner
        :min="layoutMin(field)"
        :max="layoutMax(field)"
        step="1"
        :value="Math.round(layout[field] * 100)"
        :reset="Math.round(FULL_LAYOUT[field] * 100)"
        :data-testid="`clip-layout-${field}`"
        @input="onLayout(field, $event)"
        @change="gesture.commit"
      />
      <span class="value">{{ Math.round(layout[field] * 100) }} %</span>
    </label>
    <div class="corners">
      <span>{{ t('timeline.clipInspector.layoutCorner') }}</span>
      <button
        v-for="corner in CORNERS"
        :key="corner"
        type="button"
        class="corner"
        :title="t(`timeline.clipInspector.layoutCorners.${corner}`)"
        :aria-label="t(`timeline.clipInspector.layoutCorners.${corner}`)"
        :data-testid="`clip-layout-${corner}`"
        @click="toCorner(corner)"
      >
        <span :class="['dot', corner]" aria-hidden="true"></span>
      </button>
    </div>
    <div class="keys" data-testid="clip-layout-keys">
      <button
        type="button"
        class="plain"
        :disabled="!canKey"
        :title="playheadOnClip ? undefined : t('timeline.clipInspector.keys.addOutside')"
        data-testid="clip-layout-key-add"
        @click="addLayoutKey"
      >
        {{ t('timeline.clipInspector.keys.add') }}
      </button>
      <ul v-if="layoutKeys.length" class="key-list">
        <li v-for="key in layoutKeys" :key="key.index" :class="{ current: key.current }">
          <button
            type="button"
            class="key-time"
            :title="t('timeline.clipInspector.keys.seek', { time: key.time })"
            :aria-current="key.current ? 'true' : undefined"
            :data-testid="`clip-layout-key-${key.index}`"
            @click="seekLayoutKey(key.offset)"
          >
            ◆ {{ key.time }}
          </button>
          <button
            type="button"
            class="key-remove"
            :aria-label="t('timeline.clipInspector.keys.remove', { time: key.time })"
            :title="t('timeline.clipInspector.keys.remove', { time: key.time })"
            :data-testid="`clip-layout-key-remove-${key.index}`"
            @click="removeLayoutKey(key.index)"
          >
            ✕
          </button>
        </li>
      </ul>
      <label v-if="video.layout?.keys?.length" class="check">
        <input
          type="checkbox"
          :checked="layoutSmooth"
          data-testid="clip-layout-ease"
          @change="setLayoutSmooth"
        />
        <span>{{ t('timeline.clipInspector.keys.smooth') }}</span>
      </label>
      <p v-if="hiddenKeys > 0" class="hint" data-testid="clip-layout-keys-hidden">
        {{ t('timeline.clipInspector.keys.hidden', hiddenKeys) }}
      </p>
      <p class="hint">{{ t('timeline.clipInspector.keys.hint') }}</p>
    </div>
    <button
      v-if="hasLayout"
      type="button"
      class="plain"
      data-testid="clip-layout-reset"
      @click="resetLayout"
    >
      {{ t('timeline.clipInspector.layoutReset') }}
    </button>
    <p class="hint">{{ t('timeline.clipInspector.layoutHint') }}</p>
  </fieldset>
</template>

<style scoped src="./clipSection.css"></style>
