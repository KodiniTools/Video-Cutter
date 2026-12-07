<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import RangeSpinner from './RangeSpinner.vue'
import FontSelect from '@/components/FontSelect.vue'
import {
  ANIM_SPEEDS,
  animParts,
  animPatch,
  DEFAULT_TEXT_STYLE,
  formatAnimSpeed,
  MAX_LETTER_SPACING,
  MAX_TEXT_LENGTH,
  MAX_TEXT_SIZE,
  MIN_LETTER_SPACING,
  MIN_TEXT_SIZE,
  IN_ANIMATIONS,
  OUT_ANIMATIONS,
  POSITION_PRESETS,
  TEXT_STYLES,
  type AnimParts,
  type InAnimation,
  type OutAnimation,
  type PositionPreset,
} from '@/lib/textOverlay'
import { useTimelineStore } from '@/stores/timeline'
import { useTextDefaultStore } from '@/stores/textDefault'
import { matchesTextDefault, textDefaultPatches } from '@/timeline/textDefault'
import OverlayKeys from './OverlayKeys.vue'
import { scrollIntoContainer } from '@/lib/scrollIntoContainer'
import { graphicMotionAt, withGraphicChange } from '@/timeline/graphicKeys'
import {
  charCount,
  charIndex,
  colorPieces,
  parseColorSpans,
  shiftColorSpans,
  withColorSpan,
} from '@/timeline/textColors'
import {
  DEFAULT_KARAOKE_COLOR,
  KARAOKE_MODES,
  hasWordTimes,
  karaokeOf,
  karaokePatches,
} from '@/timeline/karaoke'

/**
 * Einstellungen des markierten Text-Clips. Jede Änderung geht ins Dokument,
 * die Vorschau rendert den betroffenen Abschnitt neu. Tippen und Ziehen eines
 * Reglers zählen zusammen als ein Rückgängig-Schritt.
 */

/** Wie auf dem Server: höchstens so viele Zeilen je Text. */
const MAX_TEXT_LINES = 6

const { t, locale } = useI18n()
const fontLabelId = `text-font-label-${Math.random().toString(36).slice(2, 9)}`
const store = useTimelineStore()

/** Der Text-Clip, wenn genau einer markiert ist. */
const clip = computed(() => {
  const [only, ...rest] = store.selectedClips
  return only && rest.length === 0 && only.kind === 'text' ? only : null
})

const str = (key: string, fallback: string) => {
  const v = clip.value?.data[key]
  return typeof v === 'string' ? v : fallback
}
const num = (key: string, fallback: number) => {
  const v = clip.value?.data[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

const text = computed(() => str('text', ''))
const font = computed(() => str('font', DEFAULT_TEXT_STYLE.font))
const size = computed(() => num('size', DEFAULT_TEXT_STYLE.size))
const color = computed(() => str('color', DEFAULT_TEXT_STYLE.color))
const style = computed(() => str('style', DEFAULT_TEXT_STYLE.style))
const accent = computed(() => str('accent', DEFAULT_TEXT_STYLE.accent))
/** Fehlen bei älteren Texten: deckend, ohne zusätzlichen Abstand. */
const opacity = computed(() => Math.min(1, Math.max(0, num('opacity', 1))))
const letterSpacing = computed(() =>
  Math.min(MAX_LETTER_SPACING, Math.max(MIN_LETTER_SPACING, num('letterSpacing', 0))),
)
/** Ein- und Ausblenden getrennt (ältere Texte werden passend gedeutet). */
const anim = computed(() =>
  animParts({ animation: DEFAULT_TEXT_STYLE.animation, ...clip.value?.data }),
)

/** Schreibt immer alle vier Felder, damit Ein- und Ausblenden unabhängig bleiben. */
function setAnim(change: Partial<AnimParts>): void {
  set(animPatch({ ...anim.value, ...change }))
}
/** Zeit im Clip, an der der Abspielkopf steht (in den Clip geholt). */
const offset = computed(() => {
  const c = clip.value
  return c ? Math.min(c.duration, Math.max(0, store.playhead - c.start)) : 0
})
/** Mitte am Abspielkopf (mit Keyframes: der Wert an dieser Stelle). */
const motion = computed(() =>
  clip.value
    ? graphicMotionAt(clip.value, offset.value)
    : { x: DEFAULT_TEXT_STYLE.x, y: DEFAULT_TEXT_STYLE.y, scale: 1 },
)
const x = computed(() => motion.value.x)
const y = computed(() => motion.value.y)
const percent = (v: number) => Math.round(v * 1000) / 10

let editing = false

/** Änderung übernehmen; bis `commit` zählt alles als ein Schritt. */
function edit(patch: Record<string, unknown>): void {
  const id = clip.value?.id
  if (!id) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  store.updateClipData(id, patch)
}

function commit(): void {
  if (!editing) return
  editing = false
  store.endGesture()
}

/** Einzelne Auswahl (Liste, Farbe, Knopf): sofort ein eigener Schritt. */
function set(patch: Record<string, unknown>): void {
  commit()
  const id = clip.value?.id
  if (id) store.updateClipData(id, patch)
}

const value = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value

function onText(e: Event): void {
  const el = e.target as HTMLTextAreaElement
  const lines = el.value.split('\n')
  // Mehr Zeilen nähme der Server nicht an.
  if (lines.length > MAX_TEXT_LINES) el.value = lines.slice(0, MAX_TEXT_LINES).join('\n')
  // Farbige Abschnitte wandern mit dem Text mit (nur wenn es welche gibt).
  const moved =
    spans.value.length > 0 ? { colorSpans: shiftColorSpans(text.value, el.value, spans.value) } : {}
  edit({ text: el.value, ...moved })
  readSelection()
}

// --- Farben für markierte Textteile -----------------------------------------

/** Eigene Farben für Teile des Textes (Zeichen-Positionen, siehe textColors.ts). */
const spans = computed(() => parseColorSpans(clip.value?.data.colorSpans, charCount(text.value)))
const pieces = computed(() => colorPieces(text.value, spans.value))
const textarea = ref<HTMLTextAreaElement | null>(null)
const section = ref<HTMLElement | null>(null)

/**
 * Wird ein Text-Clip markiert oder in der Timeline erneut angeklickt,
 * scrollt die Seitenleiste zum Feld „Text bearbeiten“, wenn der Textinhalt
 * nicht schon ganz sichtbar ist. Tippen, Regler und Rückgängig ändern die
 * Auswahl nicht und scrollen deshalb nicht. Der Fokus bleibt, wo er ist.
 */
watch(
  [() => store.selection, () => store.selectionReveal],
  () => {
    if (clip.value && section.value && textarea.value) {
      scrollIntoContainer(textarea.value, section.value)
    }
  },
  { immediate: true, flush: 'post' },
)
/** Markierung im Textfeld in Zeichen; leer = nichts markiert. */
const selection = ref<{ from: number; to: number } | null>(null)
/** Zuletzt gewählte Farbe für Markierungen. */
const spanColor = ref('#ffcc00')

function readSelection(): void {
  const el = textarea.value
  if (!el) return
  const from = charIndex(el.value, Math.min(el.selectionStart, el.selectionEnd))
  const to = charIndex(el.value, Math.max(el.selectionStart, el.selectionEnd))
  selection.value = to > from ? { from, to } : null
}

watch(
  () => clip.value?.id,
  () => (selection.value = null),
)

/** Markierten Text färben (`null` = wieder Textfarbe); ein Rückgängig-Schritt. */
function colorSelection(color: string | null): void {
  const sel = selection.value
  if (!sel) return
  const next = withColorSpan(spans.value, charCount(text.value), sel.from, sel.to, color)
  set({ colorSpans: next })
  // Markierung wieder zeigen, damit man sieht, was gefärbt wurde.
  const el = textarea.value
  if (el) {
    const start = Array.from(el.value).slice(0, sel.from).join('').length
    const end = Array.from(el.value).slice(0, sel.to).join('').length
    el.focus()
    el.setSelectionRange(start, end)
  }
}

function pickSpanColor(e: Event): void {
  spanColor.value = value(e)
  colorSelection(spanColor.value)
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** Mitte ändern: mit Keyframes im Keyframe am Abspielkopf. */
const place = (at: { x?: number; y?: number }) =>
  clip.value ? withGraphicChange(clip.value, offset.value, at) : {}

function preset(name: PositionPreset): void {
  set(place({ x: 0.5, y: POSITION_PRESETS[name] }))
}

// --- Wort für Wort hervorheben (Karaoke) -------------------------------------

const karaoke = computed(() => karaokeOf(clip.value?.data ?? {}))
/** Stammen die Wortzeiten aus der Spracherkennung und passen noch zum Text? */
const spokenTimes = computed(() => !!clip.value && hasWordTimes(clip.value.data))
/** Weicht ein anderer Text von dieser Einstellung ab? */
const karaokeOthersDiffer = computed(
  () => !!clip.value && karaokePatches(store.doc, karaoke.value).length > 0,
)

/** Einstellung dieses Textes auf alle Texte übertragen (ein Rückgängig-Schritt). */
function applyKaraokeToAll(): void {
  commit()
  const patches = karaokePatches(store.doc, karaoke.value)
  if (patches.length > 0) store.updateClipsData(patches)
}

// --- Text-Standard -----------------------------------------------------------

const textDefault = useTextDefaultStore()

/** Vollständige Einstellungen des markierten Textes (fehlende Felder = Vorgabe). */
const currentStyle = computed<Record<string, unknown>>(() => ({
  ...DEFAULT_TEXT_STYLE,
  animSpeed: 1,
  ...clip.value?.data,
}))

/** Entspricht der markierte Text dem gespeicherten Standard? */
const isDefault = computed(
  () => !!textDefault.value && matchesTextDefault(currentStyle.value, textDefault.value),
)
/** Weicht irgendein Text vom Standard ab? */
const othersDiffer = computed(
  () => !!textDefault.value && textDefaultPatches(store.doc, textDefault.value).length > 0,
)

/** Gespeicherten Standard auf alle Texte anwenden (ein Rückgängig-Schritt). */
function applyDefaultToAll(): void {
  commit()
  const def = textDefault.value
  if (!def) return
  const patches = textDefaultPatches(store.doc, def)
  if (patches.length > 0) store.updateClipsData(patches)
}

/** Diesen Text als Standard speichern; alle anderen Texte übernehmen ihn. */
function saveDefault(): void {
  commit()
  if (clip.value && textDefault.save(currentStyle.value)) applyDefaultToAll()
}

onBeforeUnmount(commit)
</script>

<template>
  <section
    v-if="clip"
    ref="section"
    class="inspector"
    data-testid="text-inspector"
    @focusout="commit"
  >
    <h3>{{ t('timeline.textInspector') }}</h3>
    <label class="field">
      <span>{{ t('text.content') }}</span>
      <textarea
        ref="textarea"
        rows="3"
        :maxlength="MAX_TEXT_LENGTH"
        :value="text"
        data-testid="text-content"
        @input="onText"
        @change="commit"
        @select="readSelection"
        @keyup="readSelection"
        @mouseup="readSelection"
      ></textarea>
    </label>
    <div class="spans" data-testid="text-spans">
      <div class="presets">
        <label class="field color">
          <span>{{ t('text.spanColor') }}</span>
          <input
            type="color"
            :value="spanColor"
            :disabled="!selection"
            data-testid="text-span-color"
            @change="pickSpanColor"
          />
        </label>
        <button
          type="button"
          :disabled="!selection"
          data-testid="text-span-apply"
          @mousedown.prevent
          @click="colorSelection(spanColor)"
        >
          <span class="swatch" :style="{ background: spanColor }" aria-hidden="true"></span>
          {{ t('text.spanApply') }}
        </button>
        <button
          type="button"
          :disabled="!selection || spans.length === 0"
          data-testid="text-span-clear"
          @mousedown.prevent
          @click="colorSelection(null)"
        >
          {{ t('text.spanClear') }}
        </button>
      </div>
      <p
        v-if="spans.length > 0"
        class="span-preview"
        :aria-label="t('text.spanPreview')"
        :title="t('text.spanPreview')"
        :style="{ color }"
        data-testid="text-span-preview"
      >
        <span v-for="(p, i) in pieces" :key="i" :style="p.color ? { color: p.color } : undefined">{{
          p.text
        }}</span>
      </p>
      <p class="hint">{{ t('text.spanHint') }}</p>
    </div>
    <div class="row">
      <div class="field">
        <span :id="fontLabelId">{{ t('text.font') }}</span>
        <FontSelect
          :value="font"
          :aria-labelledby="fontLabelId"
          data-testid="text-font"
          @change="set({ font: $event })"
        />
      </div>
      <label class="field">
        <span>{{ t('text.size') }} {{ percent(size) }} %</span>
        <RangeSpinner
          :scale="100"
          :min="MIN_TEXT_SIZE"
          :max="MAX_TEXT_SIZE"
          step="0.005"
          :value="size"
          :reset="DEFAULT_TEXT_STYLE.size"
          data-testid="text-size"
          @input="edit({ size: Number(value($event)) })"
          @change="commit"
        />
      </label>
    </div>
    <div class="row">
      <label class="field">
        <span>{{ t('text.style') }}</span>
        <select :value="style" data-testid="text-style" @change="set({ style: value($event) })">
          <option v-for="s in TEXT_STYLES" :key="s" :value="s">{{ t(`text.styles.${s}`) }}</option>
        </select>
      </label>
      <label class="field color">
        <span>{{ t('text.color') }}</span>
        <input
          type="color"
          :value="color"
          data-testid="text-color"
          @change="set({ color: value($event) })"
        />
      </label>
      <label class="field color">
        <span>{{ t('text.accent') }}</span>
        <input
          type="color"
          :value="accent"
          data-testid="text-accent"
          @change="set({ accent: value($event) })"
        />
      </label>
    </div>
    <div class="row">
      <label class="field">
        <span>{{ t('text.opacity') }} {{ percent(opacity) }} %</span>
        <RangeSpinner
          :scale="100"
          min="0"
          max="1"
          step="0.01"
          :value="opacity"
          :reset="1"
          data-testid="text-opacity"
          @input="edit({ opacity: clamp01(Number(value($event))) })"
          @change="commit"
        />
      </label>
      <label class="field">
        <span>{{ t('text.letterSpacing') }} {{ percent(letterSpacing) }} %</span>
        <RangeSpinner
          :scale="100"
          :min="MIN_LETTER_SPACING"
          :max="MAX_LETTER_SPACING"
          step="0.01"
          :value="letterSpacing"
          :reset="0"
          data-testid="text-letter-spacing"
          @input="edit({ letterSpacing: Number(value($event)) })"
          @change="commit"
        />
      </label>
    </div>
    <div class="row">
      <label class="field">
        <span>{{ t('text.animIn') }}</span>
        <select
          :value="anim.in"
          data-testid="text-animation"
          @change="setAnim({ in: value($event) as InAnimation })"
        >
          <option v-for="a in IN_ANIMATIONS" :key="a" :value="a">
            {{ t(`text.inAnimations.${a}`) }}
          </option>
        </select>
      </label>
      <label class="field">
        <span>{{ t('text.animInSpeed') }}</span>
        <select
          :value="anim.inSpeed"
          :disabled="anim.in === 'none'"
          data-testid="text-anim-speed"
          @change="setAnim({ inSpeed: Number(value($event)) })"
        >
          <option v-for="s in ANIM_SPEEDS" :key="s" :value="s">
            {{ formatAnimSpeed(s, locale) }}
          </option>
        </select>
      </label>
    </div>
    <div class="row">
      <label class="field">
        <span>{{ t('text.animOut') }}</span>
        <select
          :value="anim.out"
          data-testid="text-anim-out"
          @change="setAnim({ out: value($event) as OutAnimation })"
        >
          <option v-for="a in OUT_ANIMATIONS" :key="a" :value="a">
            {{ t(`text.outAnimations.${a}`) }}
          </option>
        </select>
      </label>
      <label class="field">
        <span>{{ t('text.animOutSpeed') }}</span>
        <select
          :value="anim.outSpeed"
          :disabled="anim.out === 'none'"
          data-testid="text-anim-out-speed"
          @change="setAnim({ outSpeed: Number(value($event)) })"
        >
          <option v-for="s in ANIM_SPEEDS" :key="s" :value="s">
            {{ formatAnimSpeed(s, locale) }}
          </option>
        </select>
      </label>
    </div>
    <div class="karaoke" data-testid="text-karaoke">
      <label class="check">
        <input
          type="checkbox"
          :checked="karaoke.on"
          data-testid="text-karaoke-toggle"
          @change="set({ karaoke: ($event.target as HTMLInputElement).checked })"
        />
        <span>{{ t('text.karaoke.toggle') }}</span>
      </label>
      <template v-if="karaoke.on">
        <div class="row">
          <div class="field color">
            <span>{{ t('text.karaoke.color') }}</span>
            <span class="color-pair">
              <input
                type="color"
                :value="karaoke.color"
                :aria-label="t('text.karaoke.color')"
                data-testid="text-karaoke-color"
                @change="set({ karaokeColor: value($event) })"
              />
              <button
                type="button"
                class="reset"
                :disabled="karaoke.color === DEFAULT_KARAOKE_COLOR"
                :title="t('text.karaoke.reset')"
                :aria-label="t('text.karaoke.reset')"
                data-testid="text-karaoke-color-reset"
                @click="set({ karaokeColor: DEFAULT_KARAOKE_COLOR })"
              >
                ↺
              </button>
            </span>
          </div>
          <label class="field">
            <span>{{ t('text.karaoke.mode') }}</span>
            <select
              :value="karaoke.mode"
              data-testid="text-karaoke-mode"
              @change="set({ karaokeMode: value($event) })"
            >
              <option v-for="m in KARAOKE_MODES" :key="m" :value="m">
                {{ t(`text.karaoke.modes.${m}`) }}
              </option>
            </select>
          </label>
        </div>
        <p class="hint" data-testid="text-karaoke-status">
          {{
            t(
              anim.in === 'typewriter'
                ? 'text.karaoke.typewriter'
                : spokenTimes
                  ? 'text.karaoke.spoken'
                  : 'text.karaoke.even',
            )
          }}
        </p>
      </template>
      <div class="presets">
        <button
          type="button"
          :disabled="!karaokeOthersDiffer"
          :title="t('text.karaoke.applyAllTitle')"
          data-testid="text-karaoke-all"
          @click="applyKaraokeToAll"
        >
          {{ t('text.karaoke.applyAll') }}
        </button>
      </div>
    </div>
    <div class="row">
      <label class="field">
        <span>{{ t('text.pos.x') }} {{ percent(x) }} %</span>
        <RangeSpinner
          :scale="100"
          min="0"
          max="1"
          step="0.005"
          :value="x"
          :reset="DEFAULT_TEXT_STYLE.x"
          data-testid="text-x"
          @input="edit(place({ x: clamp01(Number(value($event))) }))"
          @change="commit"
        />
      </label>
      <label class="field">
        <span>{{ t('text.pos.y') }} {{ percent(y) }} %</span>
        <RangeSpinner
          :scale="100"
          min="0"
          max="1"
          step="0.005"
          :value="y"
          :reset="DEFAULT_TEXT_STYLE.y"
          data-testid="text-y"
          @input="edit(place({ y: clamp01(Number(value($event))) }))"
          @change="commit"
        />
      </label>
    </div>
    <div class="presets">
      <span>{{ t('text.position') }}</span>
      <button
        v-for="name in ['top', 'center', 'bottom'] as const"
        :key="name"
        type="button"
        :data-testid="`text-pos-${name}`"
        @click="preset(name)"
      >
        {{ t(`text.positions.${name}`) }}
      </button>
    </div>
    <p class="hint">{{ t('timeline.textInspectorHint') }}</p>
    <div class="default" data-testid="text-default">
      <span class="default-title">{{ t('timeline.textDefault.title') }}</span>
      <div class="presets">
        <button
          type="button"
          data-testid="text-default-save"
          :disabled="isDefault"
          :title="t('timeline.textDefault.saveTitle')"
          @click="saveDefault"
        >
          {{ t(textDefault.value ? 'timeline.textDefault.update' : 'timeline.textDefault.save') }}
        </button>
        <button
          v-if="textDefault.value"
          type="button"
          data-testid="text-default-apply"
          :disabled="!othersDiffer"
          :title="t('timeline.textDefault.applyTitle')"
          @click="applyDefaultToAll"
        >
          {{ t('timeline.textDefault.apply') }}
        </button>
        <button
          v-if="textDefault.value"
          type="button"
          data-testid="text-default-clear"
          :title="t('timeline.textDefault.clearTitle')"
          @click="textDefault.clear()"
        >
          {{ t('timeline.textDefault.clear') }}
        </button>
      </div>
      <p class="hint" data-testid="text-default-status">
        {{
          t(
            !textDefault.value
              ? 'timeline.textDefault.none'
              : isDefault
                ? 'timeline.textDefault.active'
                : 'timeline.textDefault.differs',
          )
        }}
      </p>
    </div>
    <OverlayKeys :clip="clip" prefix="text" :hint="t('timeline.textKeys.hint')" />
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
.row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-3);
}
.field {
  display: flex;
  flex: 1 1 120px;
  flex-direction: column;
  gap: var(--ds-space-1, 4px);
  min-width: 0;
  color: var(--ds-text-2);
}
/* Direkt im Feld-Stapel: natürliche Höhe (die Basis oben gilt nur in Zeilen). */
.inspector > .field {
  flex: none;
}
.field.color {
  flex: 0 0 auto;
}
textarea,
select {
  width: 100%;
  padding: var(--ds-space-2);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  font: inherit;
}
textarea {
  resize: vertical;
}
input[type='range'] {
  width: 100%;
  accent-color: var(--ds-accent);
}
input[type='color'] {
  width: var(--ds-control-sm);
  height: var(--ds-control-sm);
  padding: 2px;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  cursor: pointer;
}
.presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ds-space-2);
  color: var(--ds-text-2);
}
.presets button {
  height: var(--ds-control-sm);
  padding: 0 var(--ds-space-3);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  cursor: pointer;
}
.presets button:hover:not(:disabled) {
  border-color: var(--ds-accent);
}
.presets button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
textarea:focus-visible,
select:focus-visible,
input:focus-visible,
button:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.spans {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
}
.spans .presets {
  align-items: flex-end;
}
.presets button {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-2);
}
.swatch {
  width: 12px;
  height: 12px;
  border: 1px solid var(--ds-border);
  border-radius: 3px;
}
input[type='color']:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
/* Dunkler Grund wie meist im Video, damit helle Textfarben lesbar sind. */
.span-preview {
  margin: 0;
  padding: var(--ds-space-2);
  border-radius: var(--ds-radius-md);
  background: #202020;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.karaoke {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
  padding-top: var(--ds-space-3);
  border-top: 1px solid var(--ds-border);
}
.check {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-2);
  color: var(--ds-text);
  cursor: pointer;
}
.check input {
  accent-color: var(--ds-accent);
}
.color-pair {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-1, 4px);
}
.reset {
  width: var(--ds-control-sm);
  height: var(--ds-control-sm);
  padding: 0;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  cursor: pointer;
}
.reset:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.default {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
  padding-top: var(--ds-space-3);
  border-top: 1px solid var(--ds-border);
}
.default-title {
  font-size: var(--ds-text-sm);
  font-weight: var(--ds-weight-semibold);
}
.hint {
  margin: 0;
  color: var(--ds-text-2);
  font-size: var(--ds-text-xs, var(--ds-text-sm));
}
</style>
