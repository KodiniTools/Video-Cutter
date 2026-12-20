<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ClipAudio from './clip/ClipAudio.vue'
import ClipColor from './clip/ClipColor.vue'
import ClipCrop from './clip/ClipCrop.vue'
import ClipDefault from './clip/ClipDefault.vue'
import ClipLayout from './clip/ClipLayout.vue'
import ClipTransition from './clip/ClipTransition.vue'
import { useClipGesture } from './clip/useClipGesture'
import { useFaceFollow } from './clip/useFaceFollow'
import { useSaveMp3 } from './clip/useSaveMp3'
import { formatSpeedFactor, SPEED_STEPS, speedFactor } from '@/lib/clipSpeed'
import { formatTimeMs } from '@/lib/timeFormat'
import { useTimelineStore } from '@/stores/timeline'
import {
  MIN_SPEED,
  SLOW_FACTORS,
  timeToSeconds,
  type AudioClip,
  type VideoClip,
} from '@/timeline/model'

/**
 * Einstellungen des markierten Video- bzw. Ton-Clips: Tempo (gilt für Bild
 * und verknüpften Ton gemeinsam), Lautstärke und Blende des Ton-Clips,
 * Zuschnitt, Lage im Bild (Bild-in-Bild) und Übergang des Video-Clips. Jede Änderung
 * geht ins Dokument; die Vorschau rendert den betroffenen Abschnitt neu.
 */
const { t, locale } = useI18n()
const store = useTimelineStore()

/** Markiert ist genau ein Clip oder ein verknüpftes Paar aus Bild und Ton. */
const clips = computed<(VideoClip | AudioClip)[]>(() => {
  const all = store.selectedClips
  if (all.length === 0 || all.length > 2) return []
  const media = all.filter(
    (c): c is VideoClip | AudioClip => c.kind === 'video' || c.kind === 'audio',
  )
  if (media.length !== all.length) return []
  if (media.length === 2 && (!media[0].linkGroup || media[0].linkGroup !== media[1].linkGroup)) {
    return []
  }
  return media
})
const main = computed(() => clips.value[0] ?? null)
const audio = computed(() => clips.value.find((c): c is AudioClip => c.kind === 'audio') ?? null)
const video = computed(() => clips.value.find((c): c is VideoClip => c.kind === 'video') ?? null)
const name = computed(() => (main.value ? (store.doc.assets[main.value.asset]?.name ?? '') : ''))

/**
 * Stufen wie im bisherigen Editor (−2,5 … +2,5) plus Zeitlupe bis MIN_SPEED
 * (0,25×, 0,2×, 0,15×, 0,1×, 0,05×); der Clip trägt den Faktor.
 */
const steps = [
  ...SLOW_FACTORS.filter((f) => f >= MIN_SPEED).map((factor) => ({ step: null, factor })),
  ...SPEED_STEPS.map((step) => ({ step, factor: speedFactor(step) })),
].sort((a, b) => a.factor - b.factor)
/** Gewählter Eintrag (Index in `steps`), `null` = Tempo außerhalb der Liste. */
const step = computed(() => {
  const speed = main.value?.speed ?? 1
  const i = steps.findIndex((s) => Math.abs(s.factor - speed) < 1e-6)
  return i >= 0 ? i : null
})
const factorText = (f: number) => `${f.toLocaleString(locale.value, { maximumFractionDigits: 2 })}×`
const speedLabel = (s: { step: number | null; factor: number }) =>
  s.step === null ? factorText(s.factor) : formatSpeedFactor(s.step, locale.value)
/** Tempo außerhalb der Stufen (z. B. aus einem anderen Stand): nur anzeigen. */
const customSpeed = computed(() =>
  step.value === null && main.value ? factorText(main.value.speed) : '',
)

/** Ein Zug an einem Regler gilt für alle Abschnitte des Feldes gemeinsam. */
const gesture = useClipGesture()
const { commit } = gesture
const mp3 = useSaveMp3(audio, commit)
const follow = useFaceFollow(video, commit)

/** Spätere Clips mitverschieben, wenn sich die Länge ändert. */
const ripple = ref(true)
const failed = ref(false)
watch(main, () => (failed.value = false))

function onSpeed(e: Event): void {
  commit()
  const clip = main.value
  const picked = steps[Number((e.target as HTMLSelectElement).value)]
  if (!clip || !picked) return
  failed.value = !store.setClipSpeed(clip.id, picked.factor, { ripple: ripple.value })
}

const timing = computed(() => {
  const clip = main.value
  if (!clip) return ''
  const used = Math.round(clip.duration * clip.speed)
  return t('timeline.clipInspector.timing', {
    length: formatTimeMs(timeToSeconds(clip.duration)),
    from: formatTimeMs(timeToSeconds(clip.sourceIn)),
    to: formatTimeMs(timeToSeconds(clip.sourceIn + used)),
  })
})
</script>

<template>
  <section v-if="main" class="inspector" data-testid="clip-inspector" @focusout="commit">
    <h3>{{ t('timeline.clipInspector.title') }}</h3>
    <p class="name" :title="name">{{ name }}</p>
    <p class="hint" data-testid="clip-timing">{{ timing }}</p>
    <label class="field">
      <span>{{ t('timeline.clipInspector.speed') }}</span>
      <select :value="step ?? ''" data-testid="clip-speed" @change="onSpeed">
        <option v-if="step === null" value="" disabled>{{ customSpeed }}</option>
        <option v-for="(s, i) in steps" :key="s.factor" :value="i">
          {{ speedLabel(s) }}{{ s.step === 0 ? ` (${t('timeline.clipInspector.normal')})` : '' }}
        </option>
      </select>
    </label>
    <label class="check">
      <input v-model="ripple" type="checkbox" data-testid="clip-speed-ripple" />
      <span>{{ t('timeline.clipInspector.ripple') }}</span>
    </label>
    <p v-if="failed" class="hint warn" role="alert" data-testid="clip-speed-error">
      {{ t('timeline.clipInspector.noRoom') }}
    </p>
    <ClipAudio v-if="audio" :audio="audio" :gesture="gesture" :mp3="mp3" />
    <template v-if="video">
      <ClipTransition :video="video" :gesture="gesture" />
      <ClipCrop :video="video" :gesture="gesture" :follow="follow" />
      <ClipColor :video="video" :gesture="gesture" />
      <ClipLayout :video="video" :gesture="gesture" />
      <ClipDefault :key="video.id" :video="video" :gesture="gesture" />
    </template>
    <p class="hint">
      {{ audio ? t('timeline.clipInspector.hint') : t('timeline.clipInspector.hintNoAudio') }}
    </p>
  </section>
</template>

<style scoped src="./clip/clipSection.css"></style>
