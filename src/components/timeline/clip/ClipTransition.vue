<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from '../RangeSpinner.vue'
import { useTimelineStore } from '@/stores/timeline'
import {
  CLIP_TRANSITIONS,
  MAX_TRANSITION,
  MIN_TRANSITION,
  secondsToTime,
  timeToSeconds,
  type ClipTransitionPreset,
  type VideoClip,
} from '@/timeline/model'
import type { ClipGesture } from './useClipGesture'

/**
 * Feld „Clip“, Abschnitt Übergänge: Übergang am Anfang, Ausblenden am Ende
 * und „letztes Bild halten“ des markierten Video-Clips.
 */
const props = defineProps<{ video: VideoClip; gesture: ClipGesture }>()
const { t, locale } = useI18n()
const store = useTimelineStore()

// --- Übergang am Anfang ------------------------------------------------------

/** Dauer eines neuen Übergangs bzw. Ausblendens (wie im Store), Ziel der Knöpfe ↺. */
const DEFAULT_FADE_SECONDS = 1

const transition = computed(() => props.video.transitionIn ?? null)
const transitionSeconds = computed(() =>
  transition.value ? timeToSeconds(transition.value.duration) : 1,
)
const transitionLabel = computed(() =>
  transitionSeconds.value.toLocaleString(locale.value, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }),
)

function onTransitionPreset(e: Event): void {
  props.gesture.commit()
  const value = (e.target as HTMLSelectElement).value
  store.setClipTransition(
    props.video.id,
    value === '' ? null : { preset: value as ClipTransitionPreset },
  )
}

function onTransitionDuration(e: Event): void {
  const current = transition.value
  if (!current) return
  props.gesture.begin()
  const seconds = Number((e.target as HTMLInputElement).value)
  store.setClipTransition(props.video.id, {
    preset: current.preset,
    duration: secondsToTime(seconds),
  })
}

// --- Ausblenden am Ende ------------------------------------------------------

const fadeOut = computed(() => props.video.fadeOut ?? null)
const fadeOutSeconds = computed(() => (fadeOut.value ? timeToSeconds(fadeOut.value.duration) : 1))
const fadeOutLabel = computed(() =>
  fadeOutSeconds.value.toLocaleString(locale.value, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }),
)

function onFadeOutToggle(e: Event): void {
  props.gesture.commit()
  store.setClipFadeOut(props.video.id, (e.target as HTMLInputElement).checked ? {} : null)
}

function onFadeOutDuration(e: Event): void {
  if (!fadeOut.value) return
  props.gesture.begin()
  const seconds = Number((e.target as HTMLInputElement).value)
  store.setClipFadeOut(props.video.id, { duration: secondsToTime(seconds) })
}

function onHold(e: Event): void {
  props.gesture.commit()
  store.setClipHold(props.video.id, (e.target as HTMLInputElement).checked)
}
</script>

<template>
  <fieldset class="crop" data-testid="clip-transition">
    <legend>{{ t('timeline.clipInspector.transition') }}</legend>
    <label class="side curve">
      <span>{{ t('timeline.clipInspector.transitionType') }}</span>
      <select
        :value="transition?.preset ?? ''"
        data-testid="clip-transition-preset"
        @change="onTransitionPreset"
      >
        <option value="">{{ t('anim.none') }}</option>
        <option v-for="p in CLIP_TRANSITIONS" :key="p" :value="p">{{ t(`anim.${p}`) }}</option>
      </select>
    </label>
    <label v-if="transition" class="side">
      <span>{{ t('timeline.clipInspector.transitionDuration') }}</span>
      <RangeSpinner
        :min="timeToSeconds(MIN_TRANSITION) * 2"
        :max="timeToSeconds(MAX_TRANSITION)"
        step="0.1"
        :value="transitionSeconds"
        :reset="DEFAULT_FADE_SECONDS"
        data-testid="clip-transition-duration"
        @input="onTransitionDuration"
        @change="gesture.commit"
      />
      <span class="value">{{ transitionLabel }} s</span>
    </label>
    <p class="hint">{{ t('timeline.clipInspector.transitionHint') }}</p>
  </fieldset>
  <fieldset class="crop" data-testid="clip-fade-out">
    <legend>{{ t('timeline.clipInspector.fadeOut') }}</legend>
    <label class="check">
      <input
        type="checkbox"
        :checked="!!fadeOut"
        data-testid="clip-fade-out-toggle"
        @change="onFadeOutToggle"
      />
      <span>{{ t('timeline.clipInspector.fadeOutOn') }}</span>
    </label>
    <label v-if="fadeOut" class="side">
      <span>{{ t('timeline.clipInspector.transitionDuration') }}</span>
      <RangeSpinner
        :min="timeToSeconds(MIN_TRANSITION)"
        :max="timeToSeconds(MAX_TRANSITION)"
        step="0.1"
        :value="fadeOutSeconds"
        :reset="DEFAULT_FADE_SECONDS"
        data-testid="clip-fade-out-duration"
        @input="onFadeOutDuration"
        @change="gesture.commit"
      />
      <span class="value">{{ fadeOutLabel }} s</span>
    </label>
    <p class="hint">{{ t('timeline.clipInspector.fadeOutHint') }}</p>
  </fieldset>
  <label class="check">
    <input
      type="checkbox"
      :checked="video.hold === true"
      data-testid="clip-hold"
      @change="onHold"
    />
    <span>{{ t('timeline.clipInspector.hold') }}</span>
  </label>
  <p class="hint">{{ t('timeline.clipInspector.holdHint') }}</p>
</template>

<style scoped src="./clipSection.css"></style>
