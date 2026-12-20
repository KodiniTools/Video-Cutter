<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from './RangeSpinner.vue'
import { BEATS_UNSUPPORTED } from '@/lib/beatsApi'
import { useTimelineStore } from '@/stores/timeline'
import { useTimelineBeatsStore } from '@/stores/timelineBeats'
import { BEAT_GRIDS, GRID_STEP, MAX_BEAT_OFFSET, beatSourceClip } from '@/timeline/beats'
import { clipGraphic } from '@/timeline/graphics'
import {
  DEFAULT_MARKER_EFFECTS,
  findClip,
  MARKER_EFFECTS,
  markerEffectsIntensity,
  MIN_EFFECT_INTENSITY,
  MAX_MARKERS,
  type Clip,
  type Marker,
  type MarkerEffectKind,
  type OpError,
} from '@/timeline/model'

/**
 * Schnitt im Takt: Takt des markierten Musik- bzw. Video-Clips erkennen, das
 * Raster prüfen (Linien auf der Timeline, Einrasten) und übernehmen – als
 * Takt-Marker (mit Drop-Effekt) oder als Schnitte auf einer Video-Spur.
 */
const { t, locale } = useI18n()
const store = useTimelineStore()
const beats = useTimelineBeatsStore()

/** Markierter Clip, dessen Takt sich erkennen lässt (Ton bzw. Video mit Ton). */
const candidate = computed(() => {
  const sel = store.selectedClips
  if (sel.length === 0 || sel.length > 2) return null
  // Bild + verknüpfter Ton: der Ton-Clip zählt (gleiche Quelle).
  const pick = sel.find((c) => c.kind === 'audio') ?? sel[0]
  return beatSourceClip(store.doc, pick.id)
})

const active = computed(() => beats.analysis !== null || beats.loading || beats.error !== '')
const visible = computed(() => candidate.value !== null || active.value || beats.beatMarkers > 0)

const assetName = (assetId: string) => store.doc.assets[assetId]?.name ?? ''
const sourceName = computed(() => {
  const c = beats.sourceClip
  return c && (c.kind === 'audio' || c.kind === 'video') ? assetName(c.asset) : ''
})
/** Markiert ist ein anderer Clip als der mit dem Raster. */
const otherSelected = computed(
  () => candidate.value !== null && candidate.value.id !== beats.clipId,
)

const errorText = computed(() =>
  beats.error === BEATS_UNSUPPORTED ? t('timeline.beats.outdated') : beats.error,
)
const bpmText = computed(() =>
  (beats.analysis?.bpm ?? 0).toLocaleString(locale.value, { maximumFractionDigits: 1 }),
)
const noBeat = computed(() => beats.analysis !== null && beats.analysis.beats.length === 0)
const sourceGone = computed(
  () => beats.analysis !== null && beats.clipId !== null && beats.sourceClip === null,
)

const step = computed(() => GRID_STEP[beats.grid])
/** „Beginnt bei Schlag“ als 1 … Schritt. */
const shiftOptions = computed(() =>
  step.value > 1 ? Array.from({ length: step.value }, (_, i) => i) : [],
)
watch(step, (s) => {
  if (beats.shift >= s) beats.shift = 0
})

const maxOffsetMs = MAX_BEAT_OFFSET / 1000
function onOffset(e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) beats.offsetMs = Math.max(-maxOffsetMs, Math.min(maxOffsetMs, v))
}

async function detect(): Promise<void> {
  const c = candidate.value
  if (!c) return
  note.value = ''
  await beats.detect(c.id)
}

// --- Übernehmen ----------------------------------------------------------------

const effect = ref<MarkerEffectKind | ''>('')

// Stärke des Effekts: gilt für neue Takt-Marker und ändert sofort die Effekte
// aller vorhandenen Takt-Marker (ein Verlaufsschritt je Zug).
const isBeat = (m: Marker) => m.beat === true
const beatEffects = computed(() => store.doc.markers.filter((m) => m.beat && m.effect))
const beatLevel = computed(() => markerEffectsIntensity(store.doc, isBeat))
const intensity = ref(DEFAULT_MARKER_EFFECTS.flash.intensity)
watch(effect, (kind) => {
  if (kind) intensity.value = beatLevel.value ?? DEFAULT_MARKER_EFFECTS[kind].intensity
})
const shownIntensity = computed(() => beatLevel.value ?? intensity.value)
const intensityReset = computed(() => {
  const kind = effect.value || beatEffects.value[0]?.effect?.kind || 'flash'
  return DEFAULT_MARKER_EFFECTS[kind].intensity
})
let sliding = false
function onIntensity(e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(v)) return
  intensity.value = v
  if (beatEffects.value.length === 0) return
  if (!sliding) {
    store.beginGesture()
    sliding = true
  }
  store.setMarkerEffectsIntensity(v, isBeat)
}
function endIntensity(): void {
  if (!sliding) return
  sliding = false
  store.endGesture()
}
onBeforeUnmount(endIntensity)
const note = ref('')
const noteWarn = ref(false)

const videoTracks = computed(() =>
  store.doc.tracks.filter((tr) => tr.kind === 'video' && tr.clips.length > 0),
)
const trackId = ref('')
watch(
  videoTracks,
  (tracks) => {
    if (!tracks.some((tr) => tr.id === trackId.value)) trackId.value = tracks[0]?.id ?? ''
  },
  { immediate: true },
)

function reason(error: OpError): string {
  const known = ['track-locked', 'overlap', 'too-many'] as const
  const key = (known as readonly string[]).includes(error) ? error : 'other'
  return t('timeline.beats.failed', { reason: t(`timeline.beats.reasons.${key}`) })
}

function show(text: string, warn = false): void {
  note.value = text
  noteWarn.value = warn
}

function applyMarkers(): void {
  const r = beats.applyMarkers(effect.value || null, intensity.value)
  if ('error' in r) return show(reason(r.error), true)
  const { added, dropped } = r.info
  if (added === 0 && dropped === 0) return show(t('timeline.beats.markersNone'))
  let text = t('timeline.beats.markersAdded', { n: added })
  if (dropped > 0)
    text += ` ${t('timeline.beats.markersDropped', { n: dropped, max: MAX_MARKERS })}`
  show(text, dropped > 0)
}

function removeMarkers(): void {
  const r = beats.removeMarkers()
  if ('error' in r) return show(reason(r.error), true)
  show(t('timeline.beats.markersRemoved', { n: r.info.removed }))
}

function fit(): void {
  if (!trackId.value) return
  const r = beats.fitClips(trackId.value)
  if ('error' in r) return show(reason(r.error), true)
  show(
    r.info.fitted > 0
      ? t('timeline.beats.fitted', { n: r.info.fitted })
      : t('timeline.beats.fitNone'),
  )
}

function split(): void {
  if (!trackId.value) return
  const r = beats.splitClips(trackId.value)
  if ('error' in r) return show(reason(r.error), true)
  show(
    r.info.cuts > 0
      ? t('timeline.beats.splitDone', { n: r.info.cuts })
      : t('timeline.beats.splitNone'),
  )
}

const canApply = computed(() => beats.times.length > 0)

// --- Elemente an Takt-Markern ----------------------------------------------------

/** Von/Bis (Marker-Nr. ab 1), jeder n-te, Kürzen bis zum nächsten gewählten Marker. */
const elFrom = ref(1)
const elTo = ref(1)
const elEvery = ref(1)
const elShorten = ref(true)
const elNote = ref('')
const elNoteWarn = ref(false)
const maxEvery = computed(() => Math.max(1, Math.min(16, beats.beatMarkers)))

watch(
  () => beats.beatMarkers,
  (n, before) => {
    // „Bis“ stand auf dem letzten Marker (oder war ungültig): auf den neuen letzten.
    if (before === undefined || elTo.value >= (before ?? 0) || elTo.value > n) elTo.value = n
    elFrom.value = Math.min(Math.max(1, elFrom.value), Math.max(1, n))
    elEvery.value = Math.min(elEvery.value, Math.max(1, Math.min(16, n)))
  },
  { immediate: true },
)

/** Anzahl der gewählten Takt-Marker. */
const elCount = computed(() => {
  if (beats.beatMarkers === 0 || elTo.value < elFrom.value) return 0
  return Math.floor((elTo.value - elFrom.value) / Math.max(1, elEvery.value)) + 1
})

function spin(target: typeof elFrom, max: number) {
  return (e: Event) => {
    const v = Math.round(Number((e.target as HTMLInputElement).value))
    if (Number.isFinite(v)) target.value = Math.max(1, Math.min(max, v))
  }
}
const onFrom = (e: Event) => spin(elFrom, beats.beatMarkers)(e)
const onTo = (e: Event) => spin(elTo, beats.beatMarkers)(e)
const onEvery = (e: Event) => spin(elEvery, maxEvery.value)(e)

/** Kurzname eines markierten Clips (Vorlage). */
function clipName(c: Clip): string {
  if (c.kind === 'text') {
    const text = typeof c.data.text === 'string' ? c.data.text.split('\n')[0].trim() : ''
    return text || t('timeline.marker.elements.text')
  }
  if (c.kind === 'graphic') {
    const g = clipGraphic(c.data)
    if (g.kind === 'emoji') return g.emoji || t('graphics.kinds.emoji')
    if (g.kind === 'image') return store.doc.assets[g.image]?.name ?? t('graphics.kinds.image')
    return g.kind === 'symbol' ? t(`graphics.symbols.${g.symbol}`) : t(`graphics.kinds.${g.kind}`)
  }
  return 'asset' in c && c.asset ? assetName(c.asset) || c.kind : c.kind
}

const template = computed(() =>
  beats.templateIds.flatMap((id) => {
    const loc = findClip(store.doc, id)
    return loc ? [loc.clip] : []
  }),
)
/** Die Musik mit dem Takt selbst taugt nicht als Vorlage. */
const templateIsSource = computed(() => {
  const src = beats.sourceClip
  if (!src) return false
  return template.value.some(
    (c) => c.id === src.id || (src.linkGroup !== undefined && c.linkGroup === src.linkGroup),
  )
})
const templateText = computed(() => template.value.map(clipName).join(', '))
const canPlace = computed(
  () => template.value.length > 0 && !templateIsSource.value && elCount.value > 0,
)

function elShow(text: string, warn = false): void {
  elNote.value = text
  elNoteWarn.value = warn
}

function elReason(error: OpError): string {
  if (error === 'too-many') return t('timeline.beats.elements.tooManyTracks')
  return reason(error)
}

function placeElements(): void {
  if (!canPlace.value) return
  const r = beats.placeElements(
    { from: elFrom.value, to: elTo.value, every: elEvery.value },
    elShorten.value,
  )
  if ('error' in r) return elShow(elReason(r.error), true)
  const { placed, skipped, shortened } = r.info
  if (placed === 0) return elShow(t('timeline.beats.elements.none'), true)
  let text = t('timeline.beats.elements.placed', { n: placed })
  if (skipped > 0) text += ` ${t('timeline.beats.elements.skipped', { n: skipped })}`
  if (shortened > 0) text += ` ${t('timeline.beats.elements.shortened')}`
  elShow(text)
}

function removeElements(): void {
  const r = beats.removeElements()
  if ('error' in r) return elShow(elReason(r.error), true)
  elShow(t('timeline.beats.elements.removed', { n: r.info.removed }))
}
</script>

<template>
  <section v-if="visible" class="inspector" data-testid="beat-panel">
    <h3>{{ t('timeline.beats.title') }}</h3>
    <p v-if="!beats.analysis" class="hint">{{ t('timeline.beats.intro') }}</p>

    <button
      v-if="candidate && (!beats.analysis || otherSelected)"
      type="button"
      class="btn primary"
      data-testid="beat-detect"
      :disabled="beats.loading"
      @click="detect"
    >
      {{
        beats.loading
          ? t('timeline.beats.detecting')
          : beats.analysis
            ? t('timeline.beats.again')
            : t('timeline.beats.detect')
      }}
    </button>
    <p v-else-if="!beats.analysis && !beats.loading" class="hint">
      {{ t('timeline.beats.pick') }}
    </p>
    <p v-if="errorText" class="hint warn" role="alert" data-testid="beat-error">
      {{ errorText }}
    </p>

    <template v-if="beats.analysis">
      <p class="name" :title="sourceName">{{ t('timeline.beats.source', { name: sourceName }) }}</p>
      <p v-if="sourceGone" class="hint warn" data-testid="beat-source-gone">
        {{ t('timeline.beats.sourceGone') }}
      </p>
      <p v-else-if="noBeat" class="hint warn" data-testid="beat-none">
        {{ t('timeline.beats.none') }}
      </p>
      <template v-else>
        <p class="result" data-testid="beat-result">
          {{ t('timeline.beats.result', { bpm: bpmText, n: beats.analysis.beats.length }) }}
        </p>
        <label class="field">
          <span>{{ t('timeline.beats.grid') }}</span>
          <select v-model="beats.grid" data-testid="beat-grid">
            <option v-for="g in BEAT_GRIDS" :key="g" :value="g">
              {{ t(`timeline.beats.grids.${g}`) }}
            </option>
          </select>
        </label>
        <label v-if="shiftOptions.length" class="field">
          <span>{{ t('timeline.beats.shift') }}</span>
          <select v-model.number="beats.shift" data-testid="beat-shift">
            <option v-for="i in shiftOptions" :key="i" :value="i">{{ i + 1 }}</option>
          </select>
        </label>
        <label class="field">
          <span>{{ t('timeline.beats.offset') }}</span>
          <RangeSpinner
            :min="-maxOffsetMs"
            :max="maxOffsetMs"
            step="5"
            :value="beats.offsetMs"
            :reset="0"
            data-testid="beat-offset"
            @input="onOffset"
          />
          <small class="hint">{{ t('timeline.beats.offsetHint') }}</small>
        </label>
        <label class="check">
          <input v-model="beats.showGrid" type="checkbox" data-testid="beat-show" />
          <span>{{ t('timeline.beats.show') }}</span>
        </label>
        <p class="hint" data-testid="beat-points">
          {{ t('timeline.beats.points', { n: beats.times.length }) }}
        </p>

        <fieldset class="group">
          <legend>{{ t('timeline.beats.markersTitle') }}</legend>
          <label class="field">
            <span>{{ t('timeline.beats.effect') }}</span>
            <select v-model="effect" data-testid="beat-effect">
              <option value="">{{ t('timeline.beats.noEffect') }}</option>
              <option v-for="k in MARKER_EFFECTS" :key="k" :value="k">
                {{ t(`timeline.marker.effect.kinds.${k}`) }}
              </option>
            </select>
          </label>
          <label v-if="effect || beatEffects.length" class="field">
            <span>{{ t('timeline.beats.intensity') }}</span>
            <span class="slider">
              <RangeSpinner
                :min="MIN_EFFECT_INTENSITY"
                max="1"
                step="0.05"
                :scale="100"
                :value="shownIntensity"
                :reset="intensityReset"
                data-testid="beat-effect-intensity"
                @input="onIntensity"
                @change="endIntensity"
              />
              <span class="unit">%</span>
            </span>
            <small class="hint">{{
              beatEffects.length
                ? t('timeline.beats.intensityHint', { n: beatEffects.length })
                : t('timeline.beats.intensityNew')
            }}</small>
          </label>
          <button
            type="button"
            class="btn"
            data-testid="beat-apply-markers"
            :disabled="!canApply"
            @click="applyMarkers"
          >
            {{ t('timeline.beats.applyMarkers') }}
          </button>
          <button
            v-if="beats.beatMarkers > 0"
            type="button"
            class="btn"
            data-testid="beat-remove-markers"
            @click="removeMarkers"
          >
            {{ t('timeline.beats.removeMarkers', { n: beats.beatMarkers }) }}
          </button>
          <small class="hint">{{ t('timeline.beats.markersNote') }}</small>
        </fieldset>

        <fieldset v-if="videoTracks.length" class="group">
          <legend>{{ t('timeline.beats.cutsTitle') }}</legend>
          <label v-if="videoTracks.length > 1" class="field">
            <span>{{ t('timeline.beats.track') }}</span>
            <select v-model="trackId" data-testid="beat-track">
              <option v-for="tr in videoTracks" :key="tr.id" :value="tr.id">{{ tr.name }}</option>
            </select>
          </label>
          <button
            type="button"
            class="btn"
            data-testid="beat-fit"
            :title="t('timeline.beats.fitTitle')"
            :disabled="!canApply || !trackId"
            @click="fit"
          >
            {{ t('timeline.beats.fit') }}
          </button>
          <small class="hint">{{ t('timeline.beats.fitTitle') }}</small>
          <button
            type="button"
            class="btn"
            data-testid="beat-split"
            :title="t('timeline.beats.splitTitle')"
            :disabled="!canApply || !trackId"
            @click="split"
          >
            {{ t('timeline.beats.split') }}
          </button>
        </fieldset>
      </template>
      <p v-if="note" class="hint" :class="{ warn: noteWarn }" role="status" data-testid="beat-note">
        {{ note }}
      </p>
      <button type="button" class="btn link" data-testid="beat-clear" @click="beats.clear()">
        {{ t('timeline.beats.clear') }}
      </button>
    </template>

    <fieldset v-if="beats.beatMarkers > 0" class="group" data-testid="beat-elements">
      <legend>{{ t('timeline.beats.elements.title') }}</legend>
      <p v-if="template.length === 0" class="hint" data-testid="beat-el-pick">
        {{ t('timeline.beats.elements.pick') }}
      </p>
      <p v-else-if="templateIsSource" class="hint warn" data-testid="beat-el-source">
        {{ t('timeline.beats.elements.notSource') }}
      </p>
      <p v-else class="name" :title="templateText" data-testid="beat-el-template">
        {{
          t(
            beats.templateRemembered
              ? 'timeline.beats.elements.templateLast'
              : 'timeline.beats.elements.template',
            { name: templateText },
          )
        }}
      </p>
      <label class="field">
        <span>{{ t('timeline.beats.elements.from') }}</span>
        <RangeSpinner
          :min="1"
          :max="beats.beatMarkers"
          step="1"
          :value="elFrom"
          :reset="1"
          data-testid="beat-el-from"
          @input="onFrom"
        />
      </label>
      <label class="field">
        <span>{{ t('timeline.beats.elements.to') }}</span>
        <RangeSpinner
          :min="1"
          :max="beats.beatMarkers"
          step="1"
          :value="elTo"
          :reset="beats.beatMarkers"
          data-testid="beat-el-to"
          @input="onTo"
        />
      </label>
      <label class="field">
        <span>{{ t('timeline.beats.elements.every') }}</span>
        <RangeSpinner
          :min="1"
          :max="maxEvery"
          step="1"
          :value="elEvery"
          :reset="1"
          data-testid="beat-el-every"
          @input="onEvery"
        />
      </label>
      <label class="check">
        <input v-model="elShorten" type="checkbox" data-testid="beat-el-shorten" />
        <span>{{ t('timeline.beats.elements.shorten') }}</span>
      </label>
      <button
        type="button"
        class="btn primary"
        data-testid="beat-el-apply"
        :disabled="!canPlace"
        @click="placeElements"
      >
        {{ t('timeline.beats.elements.apply', { n: elCount }) }}
      </button>
      <button
        v-if="beats.beatElements > 0"
        type="button"
        class="btn"
        data-testid="beat-el-remove"
        @click="removeElements"
      >
        {{ t('timeline.beats.elements.remove', { n: beats.beatElements }) }}
      </button>
      <p
        v-if="elNote"
        class="hint"
        :class="{ warn: elNoteWarn }"
        role="status"
        data-testid="beat-el-note"
      >
        {{ elNote }}
      </p>
      <button
        v-if="!beats.analysis || sourceGone || noBeat"
        type="button"
        class="btn"
        data-testid="beat-remove-markers"
        @click="removeMarkers"
      >
        {{ t('timeline.beats.removeMarkers', { n: beats.beatMarkers }) }}
      </button>
      <small class="hint">{{ t('timeline.beats.elements.single') }}</small>
    </fieldset>
  </section>
</template>

<style scoped>
.inspector {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-3);
  padding: var(--ds-space-4);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-surface-1);
  font-size: var(--ds-text-sm);
}
h3 {
  margin: 0;
  font-size: var(--ds-text-md, var(--ds-text-sm));
  font-weight: var(--ds-weight-semibold);
}
.name {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.result {
  margin: 0;
  font-weight: var(--ds-weight-semibold);
  font-variant-numeric: tabular-nums;
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-1, 4px);
  min-width: 0;
  color: var(--ds-text-2);
}
.check {
  display: flex;
  align-items: center;
  gap: var(--ds-space-2);
  color: var(--ds-text-2);
}
.group {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
  margin: 0;
  padding: var(--ds-space-3) 0 0;
  border: 0;
  border-top: 1px solid var(--ds-border);
  color: var(--ds-text-2);
}
.group legend {
  padding: 0;
  font-weight: var(--ds-weight-semibold);
  color: var(--ds-text);
}
.hint {
  margin: 0;
  color: var(--ds-text-2);
  line-height: 1.5;
}
.hint.warn {
  color: var(--ds-danger, #b3261e);
}
.slider {
  display: flex;
  align-items: center;
  gap: var(--ds-space-2);
}
.slider > :first-child {
  flex: 1;
  min-width: 0;
}
.btn {
  padding: var(--ds-space-2) var(--ds-space-3);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: center;
}
.btn.primary {
  border-color: var(--ds-accent);
  color: var(--ds-accent);
  font-weight: var(--ds-weight-semibold);
}
.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.btn.link {
  align-self: flex-start;
  padding: 0;
  border: 0;
  background: none;
  color: var(--ds-link);
}
</style>
