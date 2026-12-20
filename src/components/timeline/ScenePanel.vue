<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from './RangeSpinner.vue'
import { SCENES_UNSUPPORTED } from '@/lib/scenesApi'
import { useTimelineStore } from '@/stores/timeline'
import { useTimelineScenesStore } from '@/stores/timelineScenes'
import { MAX_MARKERS, type OpError } from '@/timeline/model'
import {
  DEFAULT_SCENE_SENSITIVITY,
  MAX_SCENE_SENSITIVITY,
  MIN_SCENE_SENSITIVITY,
  sceneSourceClip,
} from '@/timeline/scenes'

/**
 * Szenenwechsel: Wechsel im Bild des markierten Video-Clips finden (ohne KI),
 * mit der Empfindlichkeit auswählen, Bild für Bild anspringen und übernehmen –
 * als Szenen-Marker oder als Schnitte genau zwischen zwei Bildern.
 */
const { t, locale } = useI18n()
const store = useTimelineStore()
const scenes = useTimelineScenesStore()

/** Markierter Video-Clip, dessen Bild sich untersuchen lässt. */
const candidate = computed(() => {
  const sel = store.selectedClips
  if (sel.length === 0 || sel.length > 2) return null
  const pick = sel.find((c) => c.kind === 'video')
  return pick ? sceneSourceClip(store.doc, pick.id) : null
})

const active = computed(() => scenes.analysis !== null || scenes.loading || scenes.error !== '')
const visible = computed(() => candidate.value !== null || active.value || scenes.sceneMarkers > 0)

const sourceName = computed(() => {
  const c = scenes.sourceClip
  return c && c.kind === 'video' ? (store.doc.assets[c.asset]?.name ?? '') : ''
})
const otherSelected = computed(
  () => candidate.value !== null && candidate.value.id !== scenes.clipId,
)
const sourceGone = computed(
  () => scenes.analysis !== null && scenes.clipId !== null && scenes.sourceClip === null,
)
const errorText = computed(() =>
  scenes.error === SCENES_UNSUPPORTED ? t('timeline.scenes.outdated') : scenes.error,
)
const fpsText = (v: number) => v.toLocaleString(locale.value, { maximumFractionDigits: 3 })

function onSensitivity(e: Event): void {
  const v = Math.round(Number((e.target as HTMLInputElement).value))
  if (Number.isFinite(v))
    scenes.sensitivity = Math.max(MIN_SCENE_SENSITIVITY, Math.min(MAX_SCENE_SENSITIVITY, v))
}

const note = ref('')
const noteWarn = ref(false)
function show(text: string, warn = false): void {
  note.value = text
  noteWarn.value = warn
}

async function detect(): Promise<void> {
  const c = candidate.value
  if (!c) return
  note.value = ''
  await scenes.detect(c.id)
}

// --- Anspringen ------------------------------------------------------------------

/** Nummer (ab 1) des Wechsels am Abspielkopf, sonst 0. */
const currentIndex = computed(() => scenes.times.indexOf(store.playhead) + 1)
const prevTime = computed(() => {
  const list = scenes.times.filter((x) => x < store.playhead)
  return list.length ? list[list.length - 1] : null
})
const nextTime = computed(() => scenes.times.find((x) => x > store.playhead) ?? null)

function jump(time: number | null): void {
  if (time !== null) store.seek(time)
}

// --- Übernehmen ------------------------------------------------------------------

function reason(error: OpError): string {
  const known = ['track-locked', 'overlap', 'too-many'] as const
  const key = (known as readonly string[]).includes(error) ? error : 'other'
  return t('timeline.beats.failed', { reason: t(`timeline.beats.reasons.${key}`) })
}

function applyMarkers(): void {
  const r = scenes.applyMarkers()
  if ('error' in r) return show(reason(r.error), true)
  const { added, dropped } = r.info
  if (added === 0 && dropped === 0) return show(t('timeline.scenes.markersNone'))
  let text = t('timeline.scenes.markersAdded', { n: added })
  if (dropped > 0)
    text += ` ${t('timeline.beats.markersDropped', { n: dropped, max: MAX_MARKERS })}`
  show(text, dropped > 0)
}

function removeMarkers(): void {
  const r = scenes.removeMarkers()
  if ('error' in r) return show(reason(r.error), true)
  show(t('timeline.scenes.markersRemoved', { n: r.info.removed }))
}

function split(): void {
  const r = scenes.splitClip()
  if ('error' in r) return show(reason(r.error), true)
  show(
    r.info.cuts > 0
      ? t('timeline.scenes.splitDone', { n: r.info.cuts })
      : t('timeline.scenes.splitNone'),
  )
}

const canApply = computed(() => scenes.times.length > 0)
</script>

<template>
  <section v-if="visible" class="inspector" data-testid="scene-panel">
    <h3>{{ t('timeline.scenes.title') }}</h3>
    <p v-if="!scenes.analysis" class="hint">{{ t('timeline.scenes.intro') }}</p>

    <button
      v-if="candidate && (!scenes.analysis || otherSelected)"
      type="button"
      class="btn primary"
      data-testid="scene-detect"
      :disabled="scenes.loading"
      @click="detect"
    >
      {{
        scenes.loading
          ? t('timeline.scenes.detecting')
          : scenes.analysis
            ? t('timeline.scenes.again')
            : t('timeline.scenes.detect')
      }}
    </button>
    <p v-else-if="!scenes.analysis && !scenes.loading" class="hint">
      {{ t('timeline.scenes.pick') }}
    </p>
    <p v-if="scenes.loading" class="hint" data-testid="scene-loading">
      {{ t('timeline.scenes.loadingHint') }}
    </p>
    <p v-if="errorText" class="hint warn" role="alert" data-testid="scene-error">
      {{ errorText }}
    </p>

    <template v-if="scenes.analysis">
      <p class="name" :title="sourceName">
        {{ t('timeline.scenes.source', { name: sourceName }) }}
      </p>
      <p v-if="sourceGone" class="hint warn" data-testid="scene-source-gone">
        {{ t('timeline.scenes.sourceGone') }}
      </p>
      <template v-else>
        <label class="field">
          <span>{{ t('timeline.scenes.sensitivity') }}</span>
          <RangeSpinner
            :min="MIN_SCENE_SENSITIVITY"
            :max="MAX_SCENE_SENSITIVITY"
            step="1"
            :value="scenes.sensitivity"
            :reset="DEFAULT_SCENE_SENSITIVITY"
            data-testid="scene-sensitivity"
            @input="onSensitivity"
          />
          <small class="hint">{{ t('timeline.scenes.sensitivityHint') }}</small>
        </label>
        <p class="result" data-testid="scene-result">
          {{ t('timeline.scenes.result', { n: scenes.times.length }) }}
        </p>
        <p v-if="scenes.fpsMismatch" class="hint warn" data-testid="scene-fps">
          {{
            t('timeline.scenes.fpsMismatch', {
              video: fpsText(scenes.fpsMismatch),
              project: fpsText(store.doc.settings.fps),
            })
          }}
        </p>

        <div v-if="canApply" class="nav">
          <button
            type="button"
            class="btn"
            data-testid="scene-prev"
            :disabled="prevTime === null"
            @click="jump(prevTime)"
          >
            ◀ {{ t('timeline.scenes.prev') }}
          </button>
          <span class="pos" data-testid="scene-pos">
            {{
              currentIndex > 0
                ? t('timeline.scenes.position', { i: currentIndex, n: scenes.times.length })
                : '–'
            }}
          </span>
          <button
            type="button"
            class="btn"
            data-testid="scene-next"
            :disabled="nextTime === null"
            @click="jump(nextTime)"
          >
            {{ t('timeline.scenes.next') }} ▶
          </button>
        </div>
        <small v-if="canApply" class="hint">{{ t('timeline.scenes.navHint') }}</small>

        <fieldset class="group">
          <legend>{{ t('timeline.scenes.applyTitle') }}</legend>
          <button
            type="button"
            class="btn"
            data-testid="scene-apply-markers"
            :disabled="!canApply"
            @click="applyMarkers"
          >
            {{ t('timeline.scenes.applyMarkers') }}
          </button>
          <button
            type="button"
            class="btn"
            data-testid="scene-split"
            :title="t('timeline.scenes.splitTitle')"
            :disabled="!canApply"
            @click="split"
          >
            {{ t('timeline.scenes.split') }}
          </button>
          <small class="hint">{{ t('timeline.scenes.splitTitle') }}</small>
        </fieldset>
      </template>
      <button type="button" class="btn link" data-testid="scene-clear" @click="scenes.clear()">
        {{ t('timeline.scenes.clear') }}
      </button>
    </template>

    <button
      v-if="scenes.sceneMarkers > 0"
      type="button"
      class="btn"
      data-testid="scene-remove-markers"
      @click="removeMarkers"
    >
      {{ t('timeline.scenes.removeMarkers', { n: scenes.sceneMarkers }) }}
    </button>
    <p v-if="note" class="hint" :class="{ warn: noteWarn }" role="status" data-testid="scene-note">
      {{ note }}
    </p>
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
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-1, 4px);
  min-width: 0;
  color: var(--ds-text-2);
}
.nav {
  display: flex;
  align-items: center;
  gap: var(--ds-space-2);
}
.nav .btn {
  flex: 1;
}
.pos {
  min-width: 4.5em;
  text-align: center;
  font-family: var(--ds-font-mono, monospace);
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
