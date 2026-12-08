<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from '../RangeSpinner.vue'
import { useTimelineStore } from '@/stores/timeline'
import { MIN_CROP_SIZE, type VideoClip } from '@/timeline/model'
import { cropPixelSize, DEFAULT_CLIP_CROP } from '@/timeline/cropFrame'
import type { ClipGesture } from './useClipGesture'
import type { FaceFollow } from './useFaceFollow'

/**
 * Feld „Clip“, Abschnitt Zuschneiden: Ränder in Anteilen der Quelle, Ausschnitt
 * in der Vorschau wählen und „Gesicht mitführen“ des markierten Video-Clips.
 */
const props = defineProps<{ video: VideoClip; gesture: ClipGesture; follow: FaceFollow }>()
const { t } = useI18n()
const store = useTimelineStore()

const CROP_SIDES = ['left', 'right', 'top', 'bottom'] as const
type CropSide = (typeof CROP_SIDES)[number]

/** Abgeschnittene Ränder des Clips (0 = nichts). */
const margins = computed<Record<CropSide, number>>(() => {
  const c = props.video.crop
  if (!c) return { left: 0, right: 0, top: 0, bottom: 0 }
  return {
    left: c.x,
    right: Math.max(0, 1 - c.x - c.width),
    top: c.y,
    bottom: Math.max(0, 1 - c.y - c.height),
  }
})
const cropped = computed(() => CROP_SIDES.some((side) => margins.value[side] > 0))
const percent = (v: number) => Math.round(v * 1000) / 10
/** So viel darf ein Rand höchstens wegnehmen (der Rest bleibt mindestens sichtbar). */
const maxMargin = (side: CropSide) => {
  const m = margins.value
  const other =
    side === 'left' ? m.right : side === 'right' ? m.left : side === 'top' ? m.bottom : m.top
  return Math.max(0, 1 - MIN_CROP_SIZE - other)
}

function onCrop(side: CropSide, e: Event): void {
  props.gesture.begin()
  const value = Number((e.target as HTMLInputElement).value) / 100
  const m = { ...margins.value, [side]: Math.min(maxMargin(side), Math.max(0, value)) }
  store.setClipCrop(props.video.id, {
    x: m.left,
    y: m.top,
    width: 1 - m.left - m.right,
    height: 1 - m.top - m.bottom,
  })
}

function resetCrop(): void {
  props.gesture.commit()
  store.setClipCrop(props.video.id, null)
}

/** Wird der Ausschnitt dieses Clips gerade in der Vorschau gewählt? */
const pickingCrop = computed(() => store.cropEditing === props.video.id)
/** Größe des Ausschnitts in Pixeln der Quelle (nur mit Zuschnitt). */
const cropSize = computed(() => {
  const v = props.video
  return cropped.value ? cropPixelSize(store.doc.assets[v.asset], v.crop) : null
})

/** Rechteck in der Vorschau ein-/ausschalten; ohne Zuschnitt beginnt es zentriert bei 80 %. */
function toggleCropPicker(): void {
  props.gesture.commit()
  const v = props.video
  if (pickingCrop.value) {
    store.cropEditing = null
    return
  }
  if (!v.crop) store.setClipCrop(v.id, DEFAULT_CLIP_CROP)
  store.cropEditing = v.id
}
</script>

<template>
  <fieldset class="crop" data-testid="clip-crop">
    <legend>{{ t('timeline.clipInspector.crop') }}</legend>
    <button
      type="button"
      class="crop-pick"
      :class="{ active: pickingCrop }"
      :aria-pressed="pickingCrop"
      data-testid="clip-crop-pick"
      @click="toggleCropPicker"
    >
      {{
        pickingCrop
          ? t('timeline.clipInspector.cropPickDone')
          : t('timeline.clipInspector.cropPick')
      }}
    </button>
    <p v-if="cropSize" class="hint" data-testid="clip-crop-size">
      {{ t('timeline.clipInspector.cropSize', cropSize) }}
    </p>
    <label v-for="side in CROP_SIDES" :key="side" class="side">
      <span>{{ t(`timeline.clipInspector.cropSides.${side}`) }}</span>
      <RangeSpinner
        min="0"
        :max="Math.round(maxMargin(side) * 100)"
        step="1"
        :value="Math.round(margins[side] * 100)"
        :reset="0"
        :data-testid="`clip-crop-${side}`"
        @input="onCrop(side, $event)"
        @change="gesture.commit"
      />
      <span class="value">{{ percent(margins[side]) }} %</span>
    </label>
    <template v-if="follow.can || follow.keys > 0">
      <button
        type="button"
        class="crop-pick"
        :disabled="follow.busy || !follow.can"
        data-testid="clip-crop-follow"
        @click="follow.run"
      >
        {{
          follow.busy
            ? t('timeline.clipInspector.followWorking')
            : follow.keys > 0
              ? t('timeline.clipInspector.followAgain')
              : t('timeline.clipInspector.follow')
        }}
      </button>
      <p
        v-if="follow.status && !follow.busy"
        class="hint"
        :class="{ warn: follow.status.error }"
        :role="follow.status.error ? 'alert' : 'status'"
        data-testid="clip-crop-follow-status"
      >
        {{ t(`timeline.clipInspector.${follow.status.key}`, follow.status.values ?? {}) }}
      </p>
      <p v-if="follow.keys > 0" class="hint" data-testid="clip-crop-follow-on">
        {{ t('timeline.clipInspector.followOn', { count: follow.keys }) }}
      </p>
      <p v-else class="hint">{{ t('timeline.clipInspector.followHint') }}</p>
    </template>
    <button
      v-if="cropped"
      type="button"
      class="plain"
      data-testid="clip-crop-reset"
      @click="resetCrop"
    >
      {{ t('timeline.clipInspector.cropReset') }}
    </button>
    <p class="hint">{{ t('timeline.clipInspector.cropHint') }}</p>
  </fieldset>
</template>

<style scoped src="./clipSection.css"></style>
