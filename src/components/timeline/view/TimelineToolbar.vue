<script setup lang="ts">
import { computed, type ComponentPublicInstance } from 'vue'
import { useI18n } from 'vue-i18n'
import GraphicGallery from '../GraphicGallery.vue'
import { IMAGE_ACCEPT } from '@/lib/imageAssets'
import { formatTimeMs } from '@/lib/timeFormat'
import { MAX_ZOOM, MIN_ZOOM, useTimelineStore } from '@/stores/timeline'
import { emptyTrackIds, timeToSeconds, type OpError } from '@/timeline/model'
import type { TimelineCommands } from './useTimelineCommands'

/**
 * Werkzeugleiste der Timeline samt Banner des Ersetzen-Modus: Rückgängig,
 * Teilen, Löschen, Kopieren, Spuren, Text/Form/Bild/Marker anlegen und Zoom.
 * Was auch die Tastatur auslöst, liegt in den gemeinsamen Befehlen.
 */
const props = defineProps<{ commands: TimelineCommands }>()
/** Schalter „Tempo dehnen“ (wirkt beim Ziehen der Clip-Ränder in der Timeline). */
const stretch = defineModel<boolean>('stretch', { required: true })
const emit = defineEmits<{
  /** Zoom eine Stufe hinein oder hinaus (die Timeline hält die Ansicht fest). */
  zoom: [dir: 'in' | 'out']
  fit: []
  'add-marker': []
}>()
const { t } = useI18n()
const store = useTimelineStore()

const timeText = computed(
  () =>
    `${formatTimeMs(timeToSeconds(store.playhead))} / ${formatTimeMs(timeToSeconds(store.duration))}`,
)

/** Anzahl leerer Spuren, die sich entfernen lassen (Knopf „Leere Spuren löschen“). */
const emptyTracks = computed(() => emptyTrackIds(store.doc).length)

const canSplit = computed(() => store.splitTargets.length > 0)

/** Verstecktes Dateifeld bei den Befehlen anmelden (die Marker-Zeile öffnet es auch). */
function bindImageInput(el: Element | ComponentPublicInstance | null): void {
  props.commands.bindImageInput(el instanceof HTMLInputElement ? el : null)
}

/** Anleitung im Ersetzen-Banner je nach Art des wartenden Clips. */
const replaceHelp = computed(() => {
  const kind = store.replaceTargetKind
  return kind ? t(`timeline.replace.help.${kind}`) : ''
})

const REPLACE_ERRORS: Partial<Record<OpError, string>> = {
  'kind-mismatch': 'timeline.replace.mismatch',
  'track-locked': 'timeline.hint.locked',
  'too-short': 'timeline.hint.tooShort',
  overlap: 'timeline.hint.overlap',
}
const replaceErrorText = computed(() => {
  const e = store.replaceError
  if (e === null) return ''
  const key = REPLACE_ERRORS[e]
  return key ? t(key) : t('timeline.replace.failed')
})
</script>

<template>
  <div class="toolbar">
    <button
      type="button"
      class="tool"
      :disabled="!store.canUndo"
      :title="t('timeline.undo')"
      :aria-label="t('timeline.undo')"
      @click="store.undo()"
    >
      ↶
    </button>
    <button
      type="button"
      class="tool"
      :disabled="!store.canRedo"
      :title="t('timeline.redo')"
      :aria-label="t('timeline.redo')"
      @click="store.redo()"
    >
      ↷
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-split"
      :disabled="!canSplit"
      :title="t('timeline.splitTitle')"
      @click="commands.split"
    >
      {{ t('timeline.split') }}
    </button>
    <button
      v-if="store.canUnlink || !store.canLink"
      type="button"
      class="tool wide"
      data-testid="timeline-unlink"
      :disabled="!store.canUnlink"
      :title="t('timeline.unlinkTitle')"
      @click="commands.run(() => store.unlinkSelection())"
    >
      {{ t('timeline.unlink') }}
    </button>
    <button
      v-else
      type="button"
      class="tool wide"
      data-testid="timeline-link"
      :title="t('timeline.linkTitle')"
      @click="commands.run(() => store.linkSelection())"
    >
      {{ t('timeline.link') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-delete"
      :disabled="!store.selection.length"
      :title="t('timeline.removeTitle')"
      @click="commands.remove(false)"
    >
      {{ t('timeline.remove') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-ripple-delete"
      :disabled="!store.selection.length"
      :title="t('timeline.rippleRemoveTitle')"
      @click="commands.remove(true)"
    >
      {{ t('timeline.rippleRemove') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-duplicate"
      :disabled="!store.selection.length"
      :title="t('timeline.duplicateTitle')"
      @click="commands.duplicate"
    >
      {{ t('timeline.duplicate') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-copy"
      :disabled="!store.selection.length"
      :title="t('timeline.copyTitle')"
      @click="commands.copy"
    >
      {{ t('timeline.copy') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-paste"
      :disabled="!store.canPaste"
      :title="t('timeline.pasteTitle')"
      @click="commands.paste"
    >
      {{ t('timeline.paste') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-replace"
      :class="{ active: store.replaceTarget !== null }"
      :aria-pressed="store.replaceTarget !== null"
      :disabled="store.replaceTarget === null && store.replaceCandidate === null"
      :title="t('timeline.replace.title')"
      @click="commands.toggleReplace"
    >
      {{ t('timeline.replace.button') }}
    </button>
    <label class="snap" :title="t('timeline.snapTitle')">
      <input v-model="store.snapping" type="checkbox" data-testid="timeline-snap" />
      {{ t('timeline.snap') }}
    </label>
    <label class="snap" :title="t('timeline.stretchTitle')">
      <input v-model="stretch" type="checkbox" data-testid="timeline-stretch" />
      {{ t('timeline.stretch') }}
    </label>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-add-video"
      :title="t('timeline.addVideoTrackTitle')"
      @click="commands.run(() => store.newTrack('video'))"
    >
      {{ t('timeline.addVideoTrack') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-add-audio"
      :title="t('timeline.addAudioTrackTitle')"
      @click="commands.run(() => store.newTrack('audio'))"
    >
      {{ t('timeline.addAudioTrack') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-add-overlay"
      :title="t('timeline.addOverlayTrackTitle')"
      @click="commands.run(() => store.newTrack('overlay'))"
    >
      {{ t('timeline.addOverlayTrack') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-remove-empty"
      :disabled="emptyTracks === 0"
      :title="t('timeline.removeEmptyTracksTitle')"
      @click="commands.run(() => store.removeEmptyTracks())"
    >
      {{ t('timeline.removeEmptyTracks') }}
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-add-text"
      :title="t('timeline.addTextTitle')"
      @click="commands.addText"
    >
      {{ t('timeline.addText') }}
    </button>
    <GraphicGallery @add="commands.addGraphic" />
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-add-image"
      :title="t('timeline.addImageTitle')"
      :disabled="commands.imageBusy"
      @click="commands.pickImage(null)"
    >
      {{ commands.imageBusy ? t('graphics.image.loading') : t('timeline.addImage') }}
    </button>
    <input
      :ref="bindImageInput"
      type="file"
      hidden
      :accept="IMAGE_ACCEPT"
      data-testid="timeline-image-input"
      @change="commands.addImage"
    />
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-add-marker"
      :title="t('timeline.marker.addTitle')"
      @click="emit('add-marker')"
    >
      {{ t('timeline.marker.add') }}
    </button>
    <span class="time" data-testid="timeline-time">{{ timeText }}</span>
    <span v-if="commands.hint" class="hint" role="status">{{ commands.hint }}</span>
    <span class="spacer"></span>
    <button
      type="button"
      class="tool"
      :disabled="store.zoom <= MIN_ZOOM"
      :title="t('timeline.zoomOut')"
      :aria-label="t('timeline.zoomOut')"
      @click="emit('zoom', 'out')"
    >
      −
    </button>
    <button
      type="button"
      class="tool"
      :disabled="store.zoom >= MAX_ZOOM"
      :title="t('timeline.zoomIn')"
      :aria-label="t('timeline.zoomIn')"
      @click="emit('zoom', 'in')"
    >
      +
    </button>
    <button
      type="button"
      class="tool wide"
      data-testid="timeline-fit"
      :disabled="store.duration <= 0"
      @click="emit('fit')"
    >
      {{ t('timeline.fit') }}
    </button>
  </div>

  <div
    v-if="store.replaceTarget !== null"
    class="replace-bar"
    role="status"
    data-testid="replace-bar"
  >
    <strong>{{ t('timeline.replace.active') }}</strong>
    <span>{{ replaceHelp }}</span>
    <span v-if="replaceErrorText" class="hint" data-testid="replace-error">{{
      replaceErrorText
    }}</span>
    <button
      type="button"
      class="tool wide"
      data-testid="replace-cancel"
      @click="store.cancelReplace()"
    >
      {{ t('timeline.replace.cancel') }}
    </button>
  </div>
</template>

<style scoped src="./timelineBars.css"></style>
