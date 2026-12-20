<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useClipDefaultStore } from '@/stores/clipDefault'
import { useTimelineStore } from '@/stores/timeline'
import {
  applyClipDefault,
  CLIP_DEFAULT_PARTS,
  clipDefaultFrom,
  clipDefaultParts,
  clipDefaultPending,
  linkedAudio,
  matchesClipDefault,
  type ClipDefault,
  type ClipDefaultPart,
} from '@/timeline/clipDefault'
import { timeToSeconds, type VideoClip } from '@/timeline/model'
import type { ClipGesture } from './useClipGesture'

/**
 * Feld „Clip“, Abschnitt Video-Standard: gewählte Einstellungen dieses Videos
 * (Übergang am Anfang, Ausblenden am Ende, Farbe, Ton) als Standard für alle
 * vorhandenen und neuen Videos speichern, erneut anwenden oder aufheben.
 */
const props = defineProps<{ video: VideoClip; gesture: ClipGesture }>()
const { t, locale } = useI18n()
const store = useTimelineStore()
const clipDefault = useClipDefaultStore()

/** Gewählte Teile: die des gespeicherten Standards, sonst Übergang + Ausblenden. */
const parts = ref<ClipDefaultPart[]>(
  clipDefault.value ? clipDefaultParts(clipDefault.value) : ['transition', 'fadeOut'],
)
const hasAudio = computed(() => linkedAudio(store.doc, props.video) !== null)

function toggle(part: ClipDefaultPart, e: Event): void {
  const on = (e.target as HTMLInputElement).checked
  const rest = parts.value.filter((p) => p !== part)
  parts.value = on ? CLIP_DEFAULT_PARTS.filter((p) => p === part || rest.includes(p)) : rest
}

/** Standard aus diesem Video mit den gewählten Teilen. */
const candidate = computed(() => clipDefaultFrom(store.doc, props.video, parts.value))

const isDefault = computed(
  () =>
    !!clipDefault.value &&
    !!candidate.value &&
    JSON.stringify(candidate.value) === JSON.stringify(clipDefault.value),
)
const matches = computed(
  () => !!clipDefault.value && matchesClipDefault(store.doc, props.video, clipDefault.value),
)
const pending = computed(() =>
  clipDefault.value ? clipDefaultPending(store.doc, clipDefault.value) : 0,
)

const note = ref('')

/** Gespeicherten Standard auf alle Videos anwenden (ein Rückgängig-Schritt). */
function applyToAll(): void {
  props.gesture.commit()
  const def = clipDefault.value
  if (!def) return
  let changed = 0
  store.apply((d) => {
    const r = applyClipDefault(d, def)
    changed = r.changed
    return { ok: true, doc: r.doc }
  })
  note.value = t('timeline.clipDefault.applied', { n: changed })
}

/** Gewählte Einstellungen dieses Videos speichern; alle Videos übernehmen sie. */
function save(): void {
  props.gesture.commit()
  if (!clipDefault.save(candidate.value)) return
  applyToAll()
}

function clear(): void {
  clipDefault.clear()
  note.value = t('timeline.clipDefault.cleared')
}

const seconds = (us: number) =>
  timeToSeconds(us).toLocaleString(locale.value, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })

/** Kurze Beschreibung des gespeicherten Standards. */
const summary = computed(() => {
  const def: ClipDefault | null = clipDefault.value
  if (!def) return ''
  const out: string[] = []
  if (def.transition !== undefined) {
    out.push(
      def.transition
        ? t('timeline.clipDefault.sumTransition', {
            type: t(`anim.${def.transition.preset}`),
            s: seconds(def.transition.duration),
          })
        : t('timeline.clipDefault.sumNoTransition'),
    )
  }
  if (def.fadeOut !== undefined) {
    out.push(
      def.fadeOut
        ? t('timeline.clipDefault.sumFadeOut', { s: seconds(def.fadeOut.duration) })
        : t('timeline.clipDefault.sumNoFadeOut'),
    )
  }
  if (def.color !== undefined) {
    out.push(t(def.color ? 'timeline.clipDefault.sumColor' : 'timeline.clipDefault.sumNoColor'))
  }
  if (def.audio) {
    out.push(
      t('timeline.clipDefault.sumAudio', {
        gain: Math.round(def.audio.gain * 100),
        in: seconds(def.audio.fadeIn?.duration ?? 0),
        out: seconds(def.audio.fadeOut?.duration ?? 0),
      }),
    )
  }
  return out.join(' · ')
})
</script>

<template>
  <fieldset class="crop" data-testid="clip-default">
    <legend>{{ t('timeline.clipDefault.title') }}</legend>
    <label v-for="p in CLIP_DEFAULT_PARTS" :key="p" class="check">
      <input
        type="checkbox"
        :checked="parts.includes(p)"
        :disabled="p === 'audio' && !hasAudio"
        :data-testid="`clip-default-part-${p}`"
        @change="toggle(p, $event)"
      />
      <span>{{ t(`timeline.clipDefault.parts.${p}`) }}</span>
    </label>
    <div class="buttons">
      <button
        type="button"
        class="crop-pick"
        data-testid="clip-default-save"
        :disabled="!candidate || isDefault"
        :title="t('timeline.clipDefault.saveTitle')"
        @click="save"
      >
        {{ t(clipDefault.value ? 'timeline.clipDefault.update' : 'timeline.clipDefault.save') }}
      </button>
      <button
        v-if="clipDefault.value"
        type="button"
        class="crop-pick"
        data-testid="clip-default-apply"
        :disabled="pending === 0"
        :title="t('timeline.clipDefault.applyTitle')"
        @click="applyToAll"
      >
        {{ t('timeline.clipDefault.apply', { n: pending }) }}
      </button>
      <button
        v-if="clipDefault.value"
        type="button"
        class="crop-pick"
        data-testid="clip-default-clear"
        :title="t('timeline.clipDefault.clearTitle')"
        @click="clear"
      >
        {{ t('timeline.clipDefault.clear') }}
      </button>
    </div>
    <p v-if="clipDefault.value" class="hint" data-testid="clip-default-summary">
      {{ t('timeline.clipDefault.saved', { what: summary }) }}
    </p>
    <p class="hint" data-testid="clip-default-status">
      {{
        t(
          !clipDefault.value
            ? 'timeline.clipDefault.none'
            : matches
              ? 'timeline.clipDefault.active'
              : 'timeline.clipDefault.differs',
        )
      }}
    </p>
    <p v-if="note" class="hint" role="status" data-testid="clip-default-note">{{ note }}</p>
  </fieldset>
</template>

<style scoped src="./clipSection.css"></style>
<style scoped>
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-2);
}
.crop-pick:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
