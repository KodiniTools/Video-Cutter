<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import MarkerEffect from '../MarkerEffect.vue'
import RangeSpinner from '../RangeSpinner.vue'
import { getImageAsset } from '@/lib/imageAssets'
import { formatTimeMs } from '@/lib/timeFormat'
import { useTimelineStore } from '@/stores/timeline'
import {
  clipGraphic,
  DEFAULT_GRAPHIC_DURATION,
  isTimelineGraphicKind,
  newGraphicData,
  TIMELINE_GRAPHIC_KINDS,
} from '@/timeline/graphics'
import { chapterList } from '@/timeline/markers'
import {
  findClip,
  markerClipIds,
  markerEffectsIntensity,
  MAX_MARKER_LABEL,
  MIN_EFFECT_INTENSITY,
  secondsToTime,
  timeToSeconds,
  type Clip,
  type Marker,
  type Time,
} from '@/timeline/model'
import type { TimelineCommands } from './useTimelineCommands'

/**
 * Marker-Zeile der Timeline: zwischen Markern springen, den angeklickten Marker
 * benennen, Elemente an ihn binden, Effekt wählen und die Kapitelliste kopieren.
 * Die Fähnchen selbst zeichnet die Timeline im Lineal.
 */
const props = defineProps<{ commands: TimelineCommands }>()
/** Angeklickter Marker: Name und Löschen stehen dann in der Marker-Zeile. */
const selectedMarkerId = defineModel<string | null>('selected', { required: true })
const emit = defineEmits<{
  /** Marker löschen (die Timeline hebt dabei auch die Auswahl auf). */
  remove: [id: string]
}>()
const { t, locale } = useI18n()
const store = useTimelineStore()
const run = (command: () => boolean) => props.commands.run(command)
const insertText = () => props.commands.insertText()
const pickImage = (markerId: string | null) => props.commands.pickImage(markerId)

const selectedMarker = computed(
  () => store.doc.markers.find((m) => m.id === selectedMarkerId.value) ?? null,
)
const markerTime = (m: Marker) => formatTimeMs(timeToSeconds(m.at))
const copyNote = ref('')

const markerName = ref<HTMLInputElement | null>(null)
/** Namensfeld des angeklickten Markers greifen (nach „+ Marker“). */
defineExpose({ focusName: () => markerName.value?.focus() })

function jumpMarker(dir: -1 | 1): void {
  const id = store.jumpToMarker(dir)
  if (id) selectedMarkerId.value = id
}

function renameMarker(event: Event): void {
  const m = selectedMarker.value
  if (m) run(() => store.updateMarker(m.id, { label: (event.target as HTMLInputElement).value }))
}

/** Effekte aller Marker: Stärke auf einmal setzen (ein Verlaufsschritt je Zug). */
const effectCount = computed(() => store.doc.markers.filter((m) => m.effect).length)
const allIntensity = computed(() => markerEffectsIntensity(store.doc) ?? 1)
let slidingAll = false
function onAllIntensity(e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(v)) return
  if (!slidingAll) {
    store.beginGesture()
    slidingAll = true
  }
  store.setMarkerEffectsIntensity(v)
}
function endAllIntensity(): void {
  if (!slidingAll) return
  slidingAll = false
  store.endGesture()
}
onBeforeUnmount(endAllIntensity)

/** Alle Marker auf einmal löschen (Rückgängig holt sie zurück). */
function removeAllMarkers(): void {
  const n = store.doc.markers.length
  if (n === 0) return
  selectedMarkerId.value = null
  // Die Marker-Zeile verschwindet ohne Marker: Meldung in der Werkzeugleiste.
  if (store.removeMarkers()) props.commands.setHint(t('timeline.marker.removedAll', { n }))
}

/** Clips am angeklickten Marker (wie die Elemente eines Beat-Drop-Markers im Visualizer). */
const markerElements = computed(() => {
  const m = selectedMarker.value
  if (!m) return []
  return markerClipIds(store.doc, m.id).flatMap((id) => {
    const loc = findClip(store.doc, id)
    if (!loc) return []
    const offset = loc.clip.start - m.at
    return [{ id, name: elementName(loc.clip), offset }]
  })
})

/** Kurzname eines Clips für die Marker-Zeile. */
function elementName(clip: Clip): string {
  if (clip.kind === 'text') {
    const text = typeof clip.data.text === 'string' ? clip.data.text.split('\n')[0].trim() : ''
    return text || t('timeline.marker.elements.text')
  }
  if (clip.kind === 'graphic') {
    const g = clipGraphic(clip.data)
    if (g.kind === 'emoji') return g.emoji || t('graphics.kinds.emoji')
    if (g.kind === 'image')
      return (
        getImageAsset(g.image)?.name ?? store.doc.assets[g.image]?.name ?? t('graphics.kinds.image')
      )
    return g.kind === 'symbol' ? t(`graphics.symbols.${g.symbol}`) : t(`graphics.kinds.${g.kind}`)
  }
  if ('asset' in clip && clip.asset) return store.doc.assets[clip.asset]?.name ?? clip.kind
  return clip.kind
}

/** Abstand zum Marker, z. B. „+0,50 s“ (leer bei 0). */
function offsetText(offset: Time): string {
  if (offset === 0) return ''
  const s = timeToSeconds(Math.abs(offset)).toLocaleString(locale.value, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${offset > 0 ? '+' : '−'}${s} s`
}

/** Tondateien aus der Medienliste (können am Marker einsetzen). */
const audioAssets = computed(() =>
  Object.values(store.doc.assets).filter((a) => a.kind === 'audio' && a.duration !== null),
)

/** Auswahl „+ Am Marker“: Text, Form/Emoji, Bild oder Ton am Marker anlegen und binden. */
function addAtMarker(e: Event): void {
  const el = e.target as HTMLSelectElement
  const value = el.value
  el.value = ''
  const m = selectedMarker.value
  if (!m || !value) return
  if (value === 'text') run(() => store.addAtMarker(m.id, insertText))
  else if (value === 'image') pickImage(m.id)
  else if (value.startsWith('graphic:')) {
    const kind = value.slice('graphic:'.length)
    if (!isTimelineGraphicKind(kind)) return
    run(() =>
      store.addAtMarker(
        m.id,
        () =>
          store.addGraphic(newGraphicData(kind), secondsToTime(DEFAULT_GRAPHIC_DURATION)) !== null,
      ),
    )
  } else if (value.startsWith('audio:')) {
    const assetId = value.slice('audio:'.length)
    run(() => store.addAtMarker(m.id, () => store.insertAudioAt(assetId, m.at)))
  }
}

function bindSelection(): void {
  const m = selectedMarker.value
  if (m) run(() => store.bindSelectionToMarker(m.id))
}

function selectElement(id: string): void {
  store.select([id])
}

async function copyChapters(): Promise<void> {
  const text = chapterList(store.doc.markers, t('timeline.marker.chapter'))
  try {
    await navigator.clipboard.writeText(text)
    copyNote.value = t('timeline.marker.copied')
  } catch {
    copyNote.value = t('timeline.marker.copyFailed')
  }
}
watch(
  () => store.doc.markers,
  () => (copyNote.value = ''),
)
</script>

<template>
  <div class="marker-bar" data-testid="marker-bar">
    <button
      type="button"
      class="tool"
      data-testid="timeline-prev-marker"
      :title="t('timeline.marker.prev')"
      :aria-label="t('timeline.marker.prev')"
      @click="jumpMarker(-1)"
    >
      ⇤
    </button>
    <button
      type="button"
      class="tool"
      data-testid="timeline-next-marker"
      :title="t('timeline.marker.next')"
      :aria-label="t('timeline.marker.next')"
      @click="jumpMarker(1)"
    >
      ⇥
    </button>
    <template v-if="selectedMarker">
      <span class="marker-at">{{
        t('timeline.marker.at', { time: markerTime(selectedMarker) })
      }}</span>
      <input
        ref="markerName"
        :key="selectedMarker.id"
        class="marker-name"
        type="text"
        data-testid="timeline-marker-name"
        :maxlength="MAX_MARKER_LABEL"
        :value="selectedMarker.label"
        :placeholder="t('timeline.marker.namePlaceholder')"
        :aria-label="t('timeline.marker.name')"
        @change="renameMarker"
        @keydown.stop
        @keydown.enter="($event.target as HTMLInputElement).blur()"
      />
      <select
        class="tool wide add-graphic"
        data-testid="timeline-marker-add"
        :title="t('timeline.marker.elements.addTitle')"
        :aria-label="t('timeline.marker.elements.addTitle')"
        :disabled="commands.imageBusy"
        @change="addAtMarker"
        @keydown.stop
      >
        <option value="">{{ t('timeline.marker.elements.add') }}</option>
        <option value="text">{{ t('timeline.marker.elements.text') }}</option>
        <optgroup :label="t('timeline.marker.elements.graphics')">
          <option v-for="k in TIMELINE_GRAPHIC_KINDS" :key="k" :value="`graphic:${k}`">
            {{ t(`graphics.kinds.${k}`) }}
          </option>
        </optgroup>
        <option value="image">{{ t('timeline.marker.elements.image') }}</option>
        <optgroup v-if="audioAssets.length" :label="t('timeline.marker.elements.audio')">
          <option v-for="a in audioAssets" :key="a.id" :value="`audio:${a.id}`">
            {{ a.name }}
          </option>
        </optgroup>
      </select>
      <button
        type="button"
        class="tool wide"
        data-testid="timeline-marker-bind"
        :title="t('timeline.marker.elements.bindTitle')"
        :disabled="store.selection.length === 0"
        @click="bindSelection"
      >
        {{ t('timeline.marker.elements.bind') }}
      </button>
      <button
        type="button"
        class="tool wide"
        data-testid="timeline-marker-remove"
        :title="markerElements.length ? t('timeline.marker.elements.removeKeeps') : undefined"
        @click="emit('remove', selectedMarker.id)"
      >
        {{ t('timeline.marker.remove') }}
      </button>
      <span
        v-if="markerElements.length"
        class="marker-elements"
        data-testid="timeline-marker-elements"
      >
        <span class="marker-hint">{{ t('timeline.marker.elements.title') }}</span>
        <span
          v-for="el in markerElements"
          :key="el.id"
          class="marker-element"
          :class="{ active: store.selection.includes(el.id) }"
          :data-element="el.id"
        >
          <button
            type="button"
            class="element-pick"
            :title="t('timeline.marker.elements.pick')"
            @click="selectElement(el.id)"
          >
            {{ el.name
            }}<span v-if="el.offset" class="element-offset"> {{ offsetText(el.offset) }}</span>
          </button>
          <button
            type="button"
            class="element-unbind"
            data-testid="timeline-marker-unbind"
            :title="t('timeline.marker.elements.unbind')"
            :aria-label="t('timeline.marker.elements.unbindNamed', { name: el.name })"
            @click="run(() => store.unbindClip(el.id))"
          >
            ×
          </button>
        </span>
      </span>
      <MarkerEffect
        :key="selectedMarker.id"
        :marker="selectedMarker"
        @rejected="commands.setHint(t('timeline.marker.effect.rejected'))"
      />
    </template>
    <span v-else class="marker-hint">{{ t('timeline.marker.selectHint') }}</span>
    <span class="spacer"></span>
    <label
      v-if="effectCount >= 2"
      class="all-intensity"
      data-testid="marker-effects-all"
      :title="t('timeline.marker.effect.allIntensityTitle')"
    >
      <span class="marker-hint">{{
        t('timeline.marker.effect.allIntensity', { n: effectCount })
      }}</span>
      <RangeSpinner
        :min="MIN_EFFECT_INTENSITY"
        max="1"
        step="0.05"
        :scale="100"
        :value="allIntensity"
        :reset="1"
        data-testid="marker-effects-intensity"
        @input="onAllIntensity"
        @change="endAllIntensity"
      />
      <span class="marker-hint">%</span>
    </label>
    <span v-if="copyNote" class="marker-hint" role="status">{{ copyNote }}</span>
    <button
      v-if="store.doc.markers.length > 0"
      type="button"
      class="tool wide"
      data-testid="timeline-markers-clear"
      :title="t('timeline.marker.removeAllTitle')"
      @click="removeAllMarkers"
    >
      {{ t('timeline.marker.removeAll', { n: store.doc.markers.length }) }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-copy-chapters"
      :title="t('timeline.marker.copyChaptersTitle')"
      @click="copyChapters"
    >
      {{ t('timeline.marker.copyChapters') }}
    </button>
  </div>
</template>

<style scoped src="./timelineBars.css"></style>
<style scoped>
.all-intensity {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-2);
}
</style>
