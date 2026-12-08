<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from '../RangeSpinner.vue'
import { useTimelineStore } from '@/stores/timeline'
import type { ClipColor, VideoClip } from '@/timeline/model'
import type { ClipGesture } from './useClipGesture'

/** Feld „Clip“, Abschnitt Farbe: Helligkeit, Kontrast und Sättigung des Video-Clips. */
const props = defineProps<{ video: VideoClip; gesture: ClipGesture }>()
const { t } = useI18n()
const store = useTimelineStore()

const COLOR_FIELDS = ['brightness', 'contrast', 'saturation'] as const
type ColorField = (typeof COLOR_FIELDS)[number]
const NO_COLOR: ClipColor = { brightness: 0, contrast: 0, saturation: 0 }
const color = computed<ClipColor>(() => props.video.color ?? NO_COLOR)
const hasColor = computed(() => props.video.color !== undefined)
const signed = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`

function onColor(field: ColorField, e: Event): void {
  props.gesture.begin()
  const value = Number((e.target as HTMLInputElement).value) / 100
  store.setClipColor(props.video.id, { ...color.value, [field]: value })
}

function resetColor(): void {
  props.gesture.commit()
  store.setClipColor(props.video.id, null)
}
</script>

<template>
  <fieldset class="crop" data-testid="clip-color">
    <legend>{{ t('timeline.clipInspector.color') }}</legend>
    <label v-for="field in COLOR_FIELDS" :key="field" class="side">
      <span>{{ t(`timeline.clipInspector.colorFields.${field}`) }}</span>
      <RangeSpinner
        min="-100"
        max="100"
        step="1"
        :value="Math.round(color[field] * 100)"
        :reset="0"
        :data-testid="`clip-color-${field}`"
        @input="onColor(field, $event)"
        @change="gesture.commit"
      />
      <span class="value">{{ signed(color[field]) }}</span>
    </label>
    <button
      v-if="hasColor"
      type="button"
      class="plain"
      data-testid="clip-color-reset"
      @click="resetColor"
    >
      {{ t('timeline.clipInspector.colorReset') }}
    </button>
    <p class="hint">{{ t('timeline.clipInspector.colorHint') }}</p>
  </fieldset>
</template>

<style scoped src="./clipSection.css"></style>
