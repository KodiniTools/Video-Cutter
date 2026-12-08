<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import EnvelopeEditor from '../EnvelopeEditor.vue'
import RangeSpinner from '../RangeSpinner.vue'
import { formatTimeMs } from '@/lib/timeFormat'
import { useTimelineStore } from '@/stores/timeline'
import {
  FADE_CURVES,
  MAX_CLIP_FADE,
  MAX_CLIP_GAIN,
  repeatLimit,
  secondsToTime,
  timeToSeconds,
  type AudioClip,
  type FadeCurve,
} from '@/timeline/model'
import type { ClipGesture } from './useClipGesture'
import type { SaveMp3 } from './useSaveMp3'

/**
 * Feld „Clip“, Abschnitt Ton: Lautstärke, Blende, Lautstärke-Kurve, als MP3
 * speichern und „bis zum Ende wiederholen“ des markierten Ton-Clips.
 */
const props = defineProps<{ audio: AudioClip; gesture: ClipGesture; mp3: SaveMp3 }>()
const { t, locale } = useI18n()
const store = useTimelineStore()

const gainPercent = computed(() => Math.round((props.audio.gain ?? 1) * 100))

/** Regler ziehen: bis `commit` ein einziger Rückgängig-Schritt. */
function onGain(e: Event): void {
  props.gesture.begin()
  store.setClipGain(props.audio.id, Number((e.target as HTMLInputElement).value) / 100)
}

// --- Ton-Blende --------------------------------------------------------------

const FADE_SIDES = ['in', 'out'] as const
type FadeSide = (typeof FADE_SIDES)[number]
const fadeOf = (side: FadeSide) => (side === 'in' ? props.audio.fadeIn : props.audio.fadeOut)
const fadeSeconds = (side: FadeSide) => timeToSeconds(fadeOf(side)?.duration ?? 0)
/** Beide Blenden zusammen passen in den Clip (höchstens 10 s je Seite). */
const maxFadeSeconds = (side: FadeSide) => {
  const other = fadeOf(side === 'in' ? 'out' : 'in')?.duration ?? 0
  const room = Math.max(0, Math.min(MAX_CLIP_FADE, props.audio.duration - other))
  return Math.floor(timeToSeconds(room) * 10) / 10
}
const fadeLabel = (side: FadeSide) =>
  fadeSeconds(side).toLocaleString(locale.value, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })

function onFade(side: FadeSide, e: Event): void {
  props.gesture.begin()
  const seconds = Number((e.target as HTMLInputElement).value)
  store.setClipFade(props.audio.id, side, { duration: secondsToTime(seconds) })
}

function onFadeCurve(side: FadeSide, e: Event): void {
  props.gesture.commit()
  const fade = fadeOf(side)
  if (!fade) return
  const curve = (e.target as HTMLSelectElement).value as FadeCurve
  store.setClipFade(props.audio.id, side, { duration: fade.duration, curve })
}

// --- Schleife ------------------------------------------------------------------

/** Nur eigenständige Ton-Clips (Musik), nicht der Ton eines Videos. */
const canRepeat = computed(() => !props.audio.linkGroup)
/** Bis hierhin würde wiederholt; `null` = nichts zu füllen. */
const repeatUntil = computed(() => repeatLimit(store.doc, props.audio.id))

function onRepeat(): void {
  props.gesture.commit()
  if (repeatUntil.value !== null) store.repeatClip(props.audio.id)
}
</script>

<template>
  <label class="field">
    <span>{{ t('timeline.clipInspector.gain') }} {{ gainPercent }} %</span>
    <RangeSpinner
      min="0"
      :max="MAX_CLIP_GAIN * 100"
      step="5"
      :value="gainPercent"
      :reset="100"
      data-testid="clip-gain"
      @input="onGain"
      @change="gesture.commit"
    />
  </label>
  <fieldset class="crop" data-testid="clip-fade">
    <legend>{{ t('timeline.clipInspector.fade') }}</legend>
    <template v-for="side in FADE_SIDES" :key="side">
      <label class="side">
        <span>{{ t(`timeline.clipInspector.fadeSides.${side}`) }}</span>
        <RangeSpinner
          min="0"
          :max="maxFadeSeconds(side)"
          step="0.1"
          :value="fadeSeconds(side)"
          :reset="0"
          :data-testid="`clip-fade-${side}`"
          @input="onFade(side, $event)"
          @change="gesture.commit"
        />
        <span class="value">{{ fadeLabel(side) }} s</span>
      </label>
      <label v-if="fadeOf(side)" class="side curve">
        <span>{{ t('audioFade.curve') }}</span>
        <select
          :value="fadeOf(side)?.curve"
          :data-testid="`clip-fade-${side}-curve`"
          @change="onFadeCurve(side, $event)"
        >
          <option v-for="c in FADE_CURVES" :key="c" :value="c">
            {{ t(`audioFade.curves.${c}`) }}
          </option>
        </select>
      </label>
    </template>
    <p class="hint">{{ t('timeline.clipInspector.fadeHint') }}</p>
  </fieldset>
  <EnvelopeEditor :clip="audio" />
  <button
    type="button"
    class="repeat"
    :disabled="mp3.busy"
    data-testid="clip-save-mp3"
    @click="mp3.save"
  >
    {{ mp3.saving ? t('timeline.clipInspector.mp3Saving') : t('timeline.clipInspector.mp3Save') }}
  </button>
  <p
    v-if="mp3.status"
    class="hint"
    :class="{ warn: mp3.status.error }"
    :role="mp3.status.error ? 'alert' : 'status'"
    data-testid="clip-save-mp3-status"
  >
    {{ mp3.status.text }}
  </p>
  <p v-else class="hint">{{ t('timeline.clipInspector.mp3Hint') }}</p>
  <template v-if="canRepeat">
    <button
      type="button"
      class="repeat"
      :disabled="repeatUntil === null"
      data-testid="clip-repeat"
      @click="onRepeat"
    >
      {{ t('timeline.clipInspector.repeat') }}
    </button>
    <p class="hint">
      {{
        repeatUntil === null
          ? t('timeline.clipInspector.repeatNone')
          : t('timeline.clipInspector.repeatHint', {
              time: formatTimeMs(timeToSeconds(repeatUntil)),
            })
      }}
    </p>
  </template>
</template>

<style scoped src="./clipSection.css"></style>
