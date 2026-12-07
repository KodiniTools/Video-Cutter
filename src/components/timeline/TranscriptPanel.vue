<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { AI_CANCELLED, AI_UNSUPPORTED, type TranscribeLanguage } from '@/lib/aiApi'
import { useTimelineStore } from '@/stores/timeline'
import { useTimelineAiStore } from '@/stores/timelineAi'
import {
  clipEnd,
  secondsToTime,
  timeToSeconds,
  type AudioClip,
  type VideoClip,
} from '@/timeline/model'
import { removedSeconds } from '@/timeline/textCut'

/**
 * Schneiden über den Text: Das Gesprochene des markierten Clips steht als
 * Text da. Ein Klick auf ein Wort springt dorthin; markierte Wörter lassen
 * sich streichen. „Schnitte übernehmen“ schneidet die gestrichenen Stellen
 * aus dem Clip (samt verknüpftem Ton/Bild) und schließt die Lücken. Braucht
 * nur die Spracherkennung, kein Claude.
 */
const props = defineProps<{
  clip: VideoClip | AudioClip
  language: TranscribeLanguage
  /** Die Spracherkennung ist eingerichtet. */
  ready: boolean
}>()

const { t } = useI18n()
const store = useTimelineStore()
const ai = useTimelineAiStore()
const { running, transcriptEdit, transcriptSkip, transcriptWords, transcriptRanges } =
  storeToRefs(ai)

const error = ref('')
const notice = ref('')
const box = ref<HTMLElement | null>(null)

/** Ist das Transkript dieses Clips geöffnet? */
const open = computed(() => transcriptEdit.value?.clipId === props.clip.id)
const words = computed(() => (open.value ? transcriptWords.value : []))
const removed = computed(() => new Set(open.value ? (transcriptEdit.value?.removed ?? []) : []))
const cuts = computed(() => (open.value ? transcriptRanges.value : []))
/** So viel kürzer wird der Clip (s auf der Timeline). */
const saved = computed(() => removedSeconds(cuts.value) / props.clip.speed)
const seconds = (v: number) => (Math.round(v * 10) / 10).toLocaleString()

/** Zeit der Quelle (s) auf der Timeline. */
const toTimeline = (sec: number) =>
  props.clip.start + Math.round((secondsToTime(sec) - props.clip.sourceIn) / props.clip.speed)

/** Wort unter dem Abspielkopf (Index im Medium), sonst −1. */
const current = computed(() => {
  const c = props.clip
  if (!open.value || store.playhead < c.start || store.playhead >= clipEnd(c)) return -1
  const sec = timeToSeconds(c.sourceIn + Math.round((store.playhead - c.start) * c.speed))
  let hit = -1
  for (const w of words.value) {
    if (w.start > sec) break
    hit = w.index
  }
  return hit
})

// Anderer Clip markiert: Meldungen gehören zum alten.
watch(
  () => props.clip.id,
  () => {
    error.value = ''
    notice.value = ''
  },
)

function fail(e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e)
  if (msg === AI_CANCELLED) return
  error.value = msg === AI_UNSUPPORTED ? t('ai.outdated') : msg
}

async function onOpen(): Promise<void> {
  if (running.value) return
  error.value = ''
  notice.value = ''
  try {
    const n = await ai.openTranscript(props.clip.id, props.language)
    if (n === 0) {
      ai.closeTranscript()
      notice.value = t('timeline.ai.textCut.noSpeech')
    }
  } catch (e) {
    fail(e)
  }
}

/** Wörter (Index im Medium), die die Markierung im Textfeld berührt. */
function selectedWords(): number[] {
  const sel = window.getSelection()
  const el = box.value
  if (!sel || sel.isCollapsed || !el) return []
  const out: number[] = []
  for (const span of el.querySelectorAll<HTMLElement>('[data-word]')) {
    if (sel.containsNode(span, true)) out.push(Number(span.dataset.word))
  }
  return out
}

/** Markierte Wörter streichen bzw. wiederherstellen. */
function mark(strike: boolean): void {
  const picked = selectedWords()
  if (picked.length === 0) {
    notice.value = t('timeline.ai.textCut.selectFirst')
    return
  }
  notice.value = ''
  error.value = ''
  ai.setWordsRemoved(picked, strike)
  window.getSelection()?.removeAllRanges()
}

/** Klick ohne Markierung: an die Stelle springen. */
function onWordClick(start: number): void {
  const sel = window.getSelection()
  if (sel && !sel.isCollapsed) return
  store.playing = false
  store.seek(Math.max(props.clip.start, toTimeline(start)))
}

function onKey(e: KeyboardEvent): void {
  if (e.key !== 'Delete' && e.key !== 'Backspace') return
  if (selectedWords().length === 0) return
  e.preventDefault()
  e.stopPropagation()
  mark(true)
}

function onApply(): void {
  error.value = ''
  notice.value = ''
  try {
    const r = ai.applyTextCuts()
    notice.value =
      r.dropped > 0
        ? t('timeline.ai.cutsAppliedPartly', { n: r.cut, m: r.dropped })
        : t('timeline.ai.cutsApplied', { n: r.cut })
  } catch (e) {
    fail(e)
  }
}
</script>

<template>
  <div class="block" data-testid="timeline-ai-textcut">
    <span class="label">{{ t('timeline.ai.textCut.title') }}</span>
    <template v-if="!open">
      <button
        type="button"
        class="action"
        :disabled="running || !ready"
        data-testid="timeline-ai-textcut-open"
        @click="onOpen"
      >
        {{ t('timeline.ai.textCut.open') }}
      </button>
      <p class="hint">{{ t('timeline.ai.textCut.hint') }}</p>
    </template>
    <template v-else>
      <p class="hint">{{ t('timeline.ai.textCut.howTo') }}</p>
      <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -->
      <div
        ref="box"
        class="words"
        tabindex="0"
        :aria-label="t('timeline.ai.textCut.title')"
        data-testid="timeline-ai-textcut-words"
        @keydown="onKey"
      >
        <template v-for="w in words" :key="w.index">
          <!-- eslint-disable-next-line vuejs-accessibility/click-events-have-key-events, vuejs-accessibility/no-static-element-interactions -->
          <span
            class="word"
            :class="{ removed: removed.has(w.index), current: current === w.index }"
            :data-word="w.index"
            @click="onWordClick(w.start)"
            >{{ w.text }}</span
          >{{ ' ' }}
        </template>
      </div>
      <div class="buttons">
        <button
          type="button"
          class="action"
          data-testid="timeline-ai-textcut-strike"
          @mousedown.prevent
          @click="mark(true)"
        >
          {{ t('timeline.ai.textCut.strike') }}
        </button>
        <button
          type="button"
          class="action"
          :disabled="removed.size === 0"
          data-testid="timeline-ai-textcut-restore"
          @mousedown.prevent
          @click="mark(false)"
        >
          {{ t('timeline.ai.textCut.restore') }}
        </button>
        <button
          type="button"
          class="action"
          :disabled="removed.size === 0"
          data-testid="timeline-ai-textcut-restore-all"
          @click="ai.restoreAllWords()"
        >
          {{ t('timeline.ai.textCut.restoreAll') }}
        </button>
      </div>
      <label class="check">
        <input v-model="transcriptSkip" type="checkbox" data-testid="timeline-ai-textcut-skip" />
        <span>{{ t('timeline.ai.textCut.skip') }}</span>
      </label>
      <p v-if="cuts.length > 0" class="hint" data-testid="timeline-ai-textcut-summary">
        {{ t('timeline.ai.textCut.summary', { n: cuts.length, s: seconds(saved) }) }}
      </p>
      <div class="buttons">
        <button
          type="button"
          class="action primary"
          :disabled="cuts.length === 0"
          data-testid="timeline-ai-textcut-apply"
          @click="onApply"
        >
          {{ t('timeline.ai.textCut.apply', { n: cuts.length }) }}
        </button>
        <button
          type="button"
          class="action"
          data-testid="timeline-ai-textcut-close"
          @click="ai.closeTranscript()"
        >
          {{ t('timeline.ai.textCut.close') }}
        </button>
      </div>
    </template>
    <p v-if="error" class="hint warn" role="alert" data-testid="timeline-ai-textcut-error">
      {{ error }}
    </p>
    <p v-if="notice" class="hint ok" role="status" data-testid="timeline-ai-textcut-notice">
      {{ notice }}
    </p>
  </div>
</template>

<style scoped>
.block {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
}
.label {
  font-weight: var(--ds-weight-semibold);
}
.action {
  padding: var(--ds-space-2) var(--ds-space-3);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.action.primary {
  border-color: var(--ds-accent);
}
.action:disabled {
  opacity: 0.5;
  cursor: default;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-2);
}
.hint {
  margin: 0;
  color: var(--ds-text-2);
  line-height: 1.5;
}
.hint.warn {
  color: var(--ds-danger, #b3261e);
}
.hint.ok {
  color: var(--ds-success, #2e7d32);
}
.words {
  max-height: 16em;
  padding: var(--ds-space-3);
  overflow-y: auto;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  line-height: 1.8;
  user-select: text;
  cursor: text;
}
.words:focus-visible,
.action:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.word {
  border-radius: 3px;
  cursor: pointer;
}
.word:hover {
  background: color-mix(in srgb, var(--ds-accent) 18%, transparent);
}
.word.current {
  background: color-mix(in srgb, var(--ds-accent) 35%, transparent);
}
.word.removed {
  color: var(--ds-danger, #b3261e);
  text-decoration: line-through;
  opacity: 0.7;
}
.check {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-2);
  cursor: pointer;
}
.check input {
  accent-color: var(--ds-accent);
}
</style>
