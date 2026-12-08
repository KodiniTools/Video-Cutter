<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import EnvelopeEditor from './EnvelopeEditor.vue'
import RangeSpinner from './RangeSpinner.vue'
import { formatSpeedFactor, SPEED_STEPS, speedFactor } from '@/lib/clipSpeed'
import { formatTimeMs } from '@/lib/timeFormat'
import { AUDIO_LIBRARY_UNSUPPORTED } from '@/lib/audioLibraryApi'
import { useAudioLibraryStore } from '@/stores/audioLibrary'
import { useTimelineStore } from '@/stores/timeline'
import {
  CLIP_TRANSITIONS,
  FADE_CURVES,
  MAX_CLIP_FADE,
  MAX_CLIP_GAIN,
  MAX_TRANSITION,
  MIN_CROP_SIZE,
  LAYOUT_POS_MAX,
  LAYOUT_POS_MIN,
  MIN_LAYOUT_SCALE,
  MIN_SPEED,
  MIN_TRANSITION,
  SLOW_FACTORS,
  findClip,
  repeatLimit,
  secondsToTime,
  timeToSeconds,
  type AudioClip,
  type ClipColor,
  type ClipLayout,
  type ClipTransitionPreset,
  type FadeCurve,
  type VideoClip,
} from '@/timeline/model'
import { cropPixelSize, DEFAULT_CLIP_CROP } from '@/timeline/cropFrame'
import { FACES_UNSUPPORTED, fetchFaces } from '@/lib/facesApi'
import { reframeCrop, reframeWindow } from '@/timeline/reframe'
import { clipSourceSize, layoutBox, withFreeLayout } from '@/timeline/positionFrame'
import {
  canAddKey,
  FULL_LAYOUT,
  keyIndexAt,
  layoutAt,
  visibleKeys,
  withKeyAt,
  withLayoutChange,
  withoutKey,
} from '@/timeline/layoutKeys'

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

const gainPercent = computed(() => Math.round((audio.value?.gain ?? 1) * 100))
let editing = false

/** Regler ziehen: bis `commit` ein einziger Rückgängig-Schritt. */
function onGain(e: Event): void {
  const clip = audio.value
  if (!clip) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  store.setClipGain(clip.id, Number((e.target as HTMLInputElement).value) / 100)
}

function commit(): void {
  if (!editing) return
  editing = false
  store.endGesture()
}

// --- Ton-Blende --------------------------------------------------------------

const FADE_SIDES = ['in', 'out'] as const
type FadeSide = (typeof FADE_SIDES)[number]
const fadeOf = (side: FadeSide) => (side === 'in' ? audio.value?.fadeIn : audio.value?.fadeOut)
const fadeSeconds = (side: FadeSide) => timeToSeconds(fadeOf(side)?.duration ?? 0)
/** Beide Blenden zusammen passen in den Clip (höchstens 10 s je Seite). */
const maxFadeSeconds = (side: FadeSide) => {
  const clip = audio.value
  if (!clip) return 0
  const other = fadeOf(side === 'in' ? 'out' : 'in')?.duration ?? 0
  const room = Math.max(0, Math.min(MAX_CLIP_FADE, clip.duration - other))
  return Math.floor(timeToSeconds(room) * 10) / 10
}
const fadeLabel = (side: FadeSide) =>
  fadeSeconds(side).toLocaleString(locale.value, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })

function onFade(side: FadeSide, e: Event): void {
  const clip = audio.value
  if (!clip) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  const seconds = Number((e.target as HTMLInputElement).value)
  store.setClipFade(clip.id, side, { duration: secondsToTime(seconds) })
}

function onFadeCurve(side: FadeSide, e: Event): void {
  commit()
  const clip = audio.value
  const fade = fadeOf(side)
  if (!clip || !fade) return
  const curve = (e.target as HTMLSelectElement).value as FadeCurve
  store.setClipFade(clip.id, side, { duration: fade.duration, curve })
}

// --- Als MP3 in den Ton-Ordner ----------------------------------------------------

const audioLib = useAudioLibraryStore()
const mp3Status = ref<{ clip: string; text: string; error: boolean } | null>(null)
const mp3Saving = computed(() => audio.value !== null && audioLib.savingClip === audio.value.id)

async function onSaveMp3(): Promise<void> {
  commit()
  const clip = audio.value
  if (!clip || audioLib.savingClip) return
  mp3Status.value = null
  try {
    const file = await audioLib.saveClip(store.doc, clip.id)
    mp3Status.value = {
      clip: clip.id,
      text: t('timeline.clipInspector.mp3Saved', { name: file.name }),
      error: false,
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    mp3Status.value = {
      clip: clip.id,
      text:
        msg === AUDIO_LIBRARY_UNSUPPORTED
          ? t('timeline.audioFolder.outdated')
          : msg || t('timeline.audioFolder.failed'),
      error: true,
    }
  }
}

// --- Schleife ------------------------------------------------------------------

/** Nur eigenständige Ton-Clips (Musik), nicht der Ton eines Videos. */
const canRepeat = computed(() => audio.value !== null && !audio.value.linkGroup)
/** Bis hierhin würde wiederholt; `null` = nichts zu füllen. */
const repeatUntil = computed(() => (audio.value ? repeatLimit(store.doc, audio.value.id) : null))

function onRepeat(): void {
  commit()
  if (audio.value && repeatUntil.value !== null) store.repeatClip(audio.value.id)
}

// --- Zuschnitt (Ränder in Anteilen der Quelle) ------------------------------

const video = computed(() => clips.value.find((c): c is VideoClip => c.kind === 'video') ?? null)
const CROP_SIDES = ['left', 'right', 'top', 'bottom'] as const
type CropSide = (typeof CROP_SIDES)[number]

/** Abgeschnittene Ränder des Clips (0 = nichts). */
const margins = computed<Record<CropSide, number>>(() => {
  const c = video.value?.crop
  if (!c) return { left: 0, right: 0, top: 0, bottom: 0 }
  return {
    left: c.x,
    right: Math.max(0, 1 - c.x - c.width),
    top: c.y,
    bottom: Math.max(0, 1 - c.y - c.height),
  }
})
const cropped = computed(() => CROP_SIDES.some((side) => margins.value[side] > 0))
const percent = (v: number) => Math.round(v * 1000) / 10
/** So viel darf ein Rand höchstens wegnehmen (der Rest bleibt mindestens sichtbar). */
const maxMargin = (side: CropSide) => {
  const m = margins.value
  const other =
    side === 'left' ? m.right : side === 'right' ? m.left : side === 'top' ? m.bottom : m.top
  return Math.max(0, 1 - MIN_CROP_SIZE - other)
}

function onCrop(side: CropSide, e: Event): void {
  const clip = video.value
  if (!clip) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  const value = Number((e.target as HTMLInputElement).value) / 100
  const m = { ...margins.value, [side]: Math.min(maxMargin(side), Math.max(0, value)) }
  store.setClipCrop(clip.id, {
    x: m.left,
    y: m.top,
    width: 1 - m.left - m.right,
    height: 1 - m.top - m.bottom,
  })
}

function resetCrop(): void {
  commit()
  if (video.value) store.setClipCrop(video.value.id, null)
}

/** Wird der Ausschnitt dieses Clips gerade in der Vorschau gewählt? */
const pickingCrop = computed(() => !!video.value && store.cropEditing === video.value.id)
/** Größe des Ausschnitts in Pixeln der Quelle (nur mit Zuschnitt). */
const cropSize = computed(() => {
  const v = video.value
  return v && cropped.value ? cropPixelSize(store.doc.assets[v.asset], v.crop) : null
})

/** Rechteck in der Vorschau ein-/ausschalten; ohne Zuschnitt beginnt es zentriert bei 80 %. */
function toggleCropPicker(): void {
  commit()
  const v = video.value
  if (!v) return
  if (pickingCrop.value) {
    store.cropEditing = null
    return
  }
  if (!v.crop) store.setClipCrop(v.id, DEFAULT_CLIP_CROP)
  store.cropEditing = v.id
}

// --- Gesicht mitführen (automatisch ins Projektformat) ----------------------------

/** Kann der Clip das Projektformat durch einen Ausschnitt füllen (Format weicht ab)? */
const canFollow = computed(() => {
  const v = video.value
  const asset = v ? store.doc.assets[v.asset] : undefined
  if (!asset?.width || !asset.height) return false
  return reframeWindow({ width: asset.width, height: asset.height }, store.doc.settings) !== null
})
/** Folgt der Ausschnitt schon einem Gesicht? Dann so viele Punkte hat die Fahrt. */
const followKeys = computed(() => video.value?.crop?.keys?.length ?? 0)
const followBusy = ref(false)
/** Meldung nach dem letzten Versuch (Schlüssel + Werte) samt Clip, zu dem sie gehört. */
const followNote = ref<{
  clipId: string
  key: string
  values?: Record<string, number>
  error?: boolean
} | null>(null)
const followStatus = computed(() =>
  followNote.value && followNote.value.clipId === video.value?.id ? followNote.value : null,
)
let followAbort: AbortController | null = null

async function followFace(): Promise<void> {
  commit()
  const v = video.value
  const asset = v ? store.doc.assets[v.asset] : undefined
  if (!v || !asset || followBusy.value) return
  const clipId = v.id
  followAbort?.abort()
  const abort = (followAbort = new AbortController())
  followBusy.value = true
  followNote.value = { clipId, key: 'followWorking' }
  try {
    const track = await fetchFaces(v.asset, abort.signal)
    // Der Clip kann inzwischen geschnitten oder verschoben worden sein: neu lesen.
    const now = findClip(store.doc, clipId)?.clip
    if (!now || now.kind !== 'video') {
      followNote.value = null
      return
    }
    const result = reframeCrop(
      track,
      now,
      { width: asset.width ?? 0, height: asset.height ?? 0 },
      store.doc.settings,
    )
    if (result.kind !== 'ok') {
      const key = { fits: 'followFits', 'no-faces': 'followNone', 'no-size': 'followNone' }
      followNote.value = { clipId, key: key[result.kind], error: result.kind !== 'fits' }
      return
    }
    if (store.cropEditing === clipId) store.cropEditing = null
    store.setClipCrop(clipId, result.crop)
    const share = result.total > 0 ? Math.round((result.seen / result.total) * 100) : 0
    followNote.value = {
      clipId,
      key: result.crop.keys ? (share < 60 ? 'followDoneWeak' : 'followDone') : 'followStill',
      values: { share },
    }
  } catch (err) {
    if (abort.signal.aborted) return
    const message = err instanceof Error ? err.message : ''
    followNote.value =
      message === FACES_UNSUPPORTED
        ? { clipId, key: 'followOutdated', error: true }
        : { clipId, key: 'followFailed', error: true }
    if (message !== FACES_UNSUPPORTED) console.error('Gesicht mitführen fehlgeschlagen:', err)
  } finally {
    if (followAbort === abort) {
      followAbort = null
      followBusy.value = false
    }
  }
}
onBeforeUnmount(() => followAbort?.abort())

// --- Farbkorrektur -------------------------------------------------------------

const COLOR_FIELDS = ['brightness', 'contrast', 'saturation'] as const
type ColorField = (typeof COLOR_FIELDS)[number]
const NO_COLOR: ClipColor = { brightness: 0, contrast: 0, saturation: 0 }
const color = computed<ClipColor>(() => video.value?.color ?? NO_COLOR)
const hasColor = computed(() => video.value?.color !== undefined)
const signed = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`

function onColor(field: ColorField, e: Event): void {
  const clip = video.value
  if (!clip) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  const value = Number((e.target as HTMLInputElement).value) / 100
  store.setClipColor(clip.id, { ...color.value, [field]: value })
}

function resetColor(): void {
  commit()
  if (video.value) store.setClipColor(video.value.id, null)
}

// --- Bild-in-Bild (Größe, Lage, Deckkraft) -----------------------------------

const LAYOUT_FIELDS = ['scale', 'opacity', 'x', 'y'] as const
type LayoutField = (typeof LAYOUT_FIELDS)[number]
/** Zeit im Clip, an der der Abspielkopf steht (in den Clip geholt). */
const layoutOffset = computed(() => {
  const clip = video.value
  return clip ? Math.min(clip.duration, Math.max(0, store.playhead - clip.start)) : 0
})
/**
 * Der Video-Clip mit freier Lage: Eine Lage von früher (ganz im Bild gehalten)
 * ist umgerechnet, das Bild bleibt dabei, wo es ist. Ändern geht von hier aus.
 */
const layoutClip = computed(() => (video.value ? withFreeLayout(video.value, store.doc) : null))
/** Lage am Abspielkopf (mit Keyframes: der Wert an dieser Stelle). */
const layout = computed<ClipLayout>(() =>
  layoutClip.value ? layoutAt(layoutClip.value, layoutOffset.value) : FULL_LAYOUT,
)
const hasLayout = computed(() => video.value?.layout !== undefined)
const isPosition = (field: LayoutField) => field === 'x' || field === 'y'
/** Waagerecht/Senkrecht: −50 … 150 % (50 = Mitte), damit das Bild ganz hinausgeschoben werden kann. */
const layoutMin = (field: LayoutField) =>
  field === 'scale' ? MIN_LAYOUT_SCALE * 100 : isPosition(field) ? LAYOUT_POS_MIN * 100 : 0
const layoutMax = (field: LayoutField) => (isPosition(field) ? LAYOUT_POS_MAX * 100 : 100)

function onLayout(field: LayoutField, e: Event): void {
  const clip = layoutClip.value
  if (!clip) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  const value = Number((e.target as HTMLInputElement).value) / 100
  store.setClipLayout(clip.id, withLayoutChange(clip, layoutOffset.value, { [field]: value }))
}

/** Abstand zum Bildrand beim Legen in eine Ecke (Anteil des Projektformats). */
const CORNER_MARGIN = 0.03
const CORNERS = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const
type Corner = (typeof CORNERS)[number]

/**
 * In eine Ecke legen; ein Clip in voller Größe wird dabei auf ein Drittel
 * verkleinert. Der Abstand zum Rand zählt vom Bild selbst (bei einem Hochkant-
 * Video in einem Querformat also vom schmalen Bild, nicht vom Rahmen).
 */
function toCorner(corner: Corner): void {
  commit()
  const clip = layoutClip.value
  if (!clip) return
  const scale = layout.value.scale >= 1 ? 0.33 : layout.value.scale
  const { width, height } = store.doc.settings
  const src = clipSourceSize(clip, store.doc)
  const box = layoutBox(
    { x: 0.5, y: 0.5, scale, free: true },
    src.width || width,
    src.height || height,
    width,
    height,
  )
  const nearX = CORNER_MARGIN + box.width / 2
  const nearY = CORNER_MARGIN + box.height / 2
  const round = (v: number) => Math.round(v * 10000) / 10000
  store.setClipLayout(
    clip.id,
    withLayoutChange(clip, layoutOffset.value, {
      scale,
      x: round(corner === 'topLeft' || corner === 'bottomLeft' ? nearX : 1 - nearX),
      y: round(corner === 'topLeft' || corner === 'topRight' ? nearY : 1 - nearY),
    }),
  )
}

function resetLayout(): void {
  commit()
  if (video.value) store.setClipLayout(video.value.id, null)
}

// --- Keyframes der Lage ---------------------------------------------------------

/** Steht der Abspielkopf auf dem Clip? Nur dort lässt sich ein Keyframe setzen. */
const playheadOnClip = computed(() => {
  const clip = video.value
  return !!clip && store.playhead >= clip.start && store.playhead <= clip.start + clip.duration
})
const layoutKeys = computed(() => {
  const clip = video.value
  if (!clip) return []
  const current = keyIndexAt(clip, layoutOffset.value)
  return visibleKeys(clip).map((k) => ({
    ...k,
    time: formatTimeMs(timeToSeconds(k.offset)),
    current: playheadOnClip.value && k.index === current,
  }))
})
const hiddenKeys = computed(
  () => (video.value?.layout?.keys?.length ?? 0) - layoutKeys.value.length,
)
const canKey = computed(
  () => !!video.value && playheadOnClip.value && canAddKey(video.value, layoutOffset.value),
)

const layoutSmooth = computed(() => video.value?.layout?.ease === 'smooth')

/** Bewegung zwischen den Keyframes: weich oder gleichmäßig. */
function setLayoutSmooth(e: Event): void {
  commit()
  const clip = layoutClip.value
  if (!clip?.layout?.keys?.length) return
  const { ease: _ease, ...rest } = clip.layout
  const smooth = (e.target as HTMLInputElement).checked
  store.setClipLayout(clip.id, smooth ? { ...rest, ease: 'smooth' } : rest)
}

function addLayoutKey(): void {
  commit()
  const clip = layoutClip.value
  if (clip && canKey.value) store.setClipLayout(clip.id, withKeyAt(clip, layoutOffset.value))
}

function seekLayoutKey(offset: number): void {
  if (video.value) store.seek(video.value.start + offset)
}

function removeLayoutKey(index: number): void {
  commit()
  const clip = layoutClip.value
  if (clip) store.setClipLayout(clip.id, withoutKey(clip, index))
}

// --- Übergang am Anfang ------------------------------------------------------

/** Dauer eines neuen Übergangs bzw. Ausblendens (wie im Store), Ziel der Knöpfe ↺. */
const DEFAULT_FADE_SECONDS = 1

const transition = computed(() => video.value?.transitionIn ?? null)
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
  commit()
  const clip = video.value
  if (!clip) return
  const value = (e.target as HTMLSelectElement).value
  store.setClipTransition(clip.id, value === '' ? null : { preset: value as ClipTransitionPreset })
}

function onTransitionDuration(e: Event): void {
  const clip = video.value
  const current = transition.value
  if (!clip || !current) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  const seconds = Number((e.target as HTMLInputElement).value)
  store.setClipTransition(clip.id, {
    preset: current.preset,
    duration: secondsToTime(seconds),
  })
}

// --- Ausblenden am Ende ------------------------------------------------------

const fadeOut = computed(() => video.value?.fadeOut ?? null)
const fadeOutSeconds = computed(() => (fadeOut.value ? timeToSeconds(fadeOut.value.duration) : 1))
const fadeOutLabel = computed(() =>
  fadeOutSeconds.value.toLocaleString(locale.value, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }),
)

function onFadeOutToggle(e: Event): void {
  commit()
  const clip = video.value
  if (clip) store.setClipFadeOut(clip.id, (e.target as HTMLInputElement).checked ? {} : null)
}

function onFadeOutDuration(e: Event): void {
  const clip = video.value
  if (!clip || !fadeOut.value) return
  if (!editing) {
    store.beginGesture()
    editing = true
  }
  const seconds = Number((e.target as HTMLInputElement).value)
  store.setClipFadeOut(clip.id, { duration: secondsToTime(seconds) })
}

function onHold(e: Event): void {
  commit()
  if (video.value) store.setClipHold(video.value.id, (e.target as HTMLInputElement).checked)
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

onBeforeUnmount(commit)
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
    <label v-if="audio" class="field">
      <span>{{ t('timeline.clipInspector.gain') }} {{ gainPercent }} %</span>
      <RangeSpinner
        min="0"
        :max="MAX_CLIP_GAIN * 100"
        step="5"
        :value="gainPercent"
        :reset="100"
        data-testid="clip-gain"
        @input="onGain"
        @change="commit"
      />
    </label>
    <fieldset v-if="audio" class="crop" data-testid="clip-fade">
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
            @change="commit"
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
    <EnvelopeEditor v-if="audio" :clip="audio" />
    <template v-if="audio">
      <button
        type="button"
        class="repeat"
        :disabled="audioLib.savingClip !== null"
        data-testid="clip-save-mp3"
        @click="onSaveMp3"
      >
        {{
          mp3Saving ? t('timeline.clipInspector.mp3Saving') : t('timeline.clipInspector.mp3Save')
        }}
      </button>
      <p
        v-if="mp3Status && mp3Status.clip === audio.id"
        class="hint"
        :class="{ warn: mp3Status.error }"
        :role="mp3Status.error ? 'alert' : 'status'"
        data-testid="clip-save-mp3-status"
      >
        {{ mp3Status.text }}
      </p>
      <p v-else class="hint">{{ t('timeline.clipInspector.mp3Hint') }}</p>
    </template>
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
    <fieldset v-if="video" class="crop" data-testid="clip-transition">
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
          @change="commit"
        />
        <span class="value">{{ transitionLabel }} s</span>
      </label>
      <p class="hint">{{ t('timeline.clipInspector.transitionHint') }}</p>
    </fieldset>
    <fieldset v-if="video" class="crop" data-testid="clip-fade-out">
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
          @change="commit"
        />
        <span class="value">{{ fadeOutLabel }} s</span>
      </label>
      <p class="hint">{{ t('timeline.clipInspector.fadeOutHint') }}</p>
    </fieldset>
    <label v-if="video" class="check">
      <input
        type="checkbox"
        :checked="video.hold === true"
        data-testid="clip-hold"
        @change="onHold"
      />
      <span>{{ t('timeline.clipInspector.hold') }}</span>
    </label>
    <p v-if="video" class="hint">{{ t('timeline.clipInspector.holdHint') }}</p>
    <fieldset v-if="video" class="crop" data-testid="clip-crop">
      <legend>{{ t('timeline.clipInspector.crop') }}</legend>
      <button
        type="button"
        class="crop-pick"
        :class="{ active: pickingCrop }"
        :aria-pressed="pickingCrop"
        data-testid="clip-crop-pick"
        @click="toggleCropPicker"
      >
        {{
          pickingCrop
            ? t('timeline.clipInspector.cropPickDone')
            : t('timeline.clipInspector.cropPick')
        }}
      </button>
      <p v-if="cropSize" class="hint" data-testid="clip-crop-size">
        {{ t('timeline.clipInspector.cropSize', cropSize) }}
      </p>
      <label v-for="side in CROP_SIDES" :key="side" class="side">
        <span>{{ t(`timeline.clipInspector.cropSides.${side}`) }}</span>
        <RangeSpinner
          min="0"
          :max="Math.round(maxMargin(side) * 100)"
          step="1"
          :value="Math.round(margins[side] * 100)"
          :reset="0"
          :data-testid="`clip-crop-${side}`"
          @input="onCrop(side, $event)"
          @change="commit"
        />
        <span class="value">{{ percent(margins[side]) }} %</span>
      </label>
      <template v-if="canFollow || followKeys > 0">
        <button
          type="button"
          class="crop-pick"
          :disabled="followBusy || !canFollow"
          data-testid="clip-crop-follow"
          @click="followFace"
        >
          {{
            followBusy
              ? t('timeline.clipInspector.followWorking')
              : followKeys > 0
                ? t('timeline.clipInspector.followAgain')
                : t('timeline.clipInspector.follow')
          }}
        </button>
        <p
          v-if="followStatus && !followBusy"
          class="hint"
          :class="{ warn: followStatus.error }"
          :role="followStatus.error ? 'alert' : 'status'"
          data-testid="clip-crop-follow-status"
        >
          {{ t(`timeline.clipInspector.${followStatus.key}`, followStatus.values ?? {}) }}
        </p>
        <p v-if="followKeys > 0" class="hint" data-testid="clip-crop-follow-on">
          {{ t('timeline.clipInspector.followOn', { count: followKeys }) }}
        </p>
        <p v-else class="hint">{{ t('timeline.clipInspector.followHint') }}</p>
      </template>
      <button
        v-if="cropped"
        type="button"
        class="plain"
        data-testid="clip-crop-reset"
        @click="resetCrop"
      >
        {{ t('timeline.clipInspector.cropReset') }}
      </button>
      <p class="hint">{{ t('timeline.clipInspector.cropHint') }}</p>
    </fieldset>
    <fieldset v-if="video" class="crop" data-testid="clip-color">
      <legend>{{ t('timeline.clipInspector.color') }}</legend>
      <label v-for="field in COLOR_FIELDS" :key="field" class="side">
        <span>{{ t(`timeline.clipInspector.colorFields.${field}`) }}</span>
        <RangeSpinner
          min="-100"
          max="100"
          step="1"
          :value="Math.round(color[field] * 100)"
          :reset="0"
          :data-testid="`clip-color-${field}`"
          @input="onColor(field, $event)"
          @change="commit"
        />
        <span class="value">{{ signed(color[field]) }}</span>
      </label>
      <button
        v-if="hasColor"
        type="button"
        class="plain"
        data-testid="clip-color-reset"
        @click="resetColor"
      >
        {{ t('timeline.clipInspector.colorReset') }}
      </button>
      <p class="hint">{{ t('timeline.clipInspector.colorHint') }}</p>
    </fieldset>
    <fieldset v-if="video" class="crop" data-testid="clip-layout">
      <legend>{{ t('timeline.clipInspector.layout') }}</legend>
      <label v-for="field in LAYOUT_FIELDS" :key="field" class="side">
        <span>{{ t(`timeline.clipInspector.layoutFields.${field}`) }}</span>
        <RangeSpinner
          :min="layoutMin(field)"
          :max="layoutMax(field)"
          step="1"
          :value="Math.round(layout[field] * 100)"
          :reset="Math.round(FULL_LAYOUT[field] * 100)"
          :data-testid="`clip-layout-${field}`"
          @input="onLayout(field, $event)"
          @change="commit"
        />
        <span class="value">{{ Math.round(layout[field] * 100) }} %</span>
      </label>
      <div class="corners">
        <span>{{ t('timeline.clipInspector.layoutCorner') }}</span>
        <button
          v-for="corner in CORNERS"
          :key="corner"
          type="button"
          class="corner"
          :title="t(`timeline.clipInspector.layoutCorners.${corner}`)"
          :aria-label="t(`timeline.clipInspector.layoutCorners.${corner}`)"
          :data-testid="`clip-layout-${corner}`"
          @click="toCorner(corner)"
        >
          <span :class="['dot', corner]" aria-hidden="true"></span>
        </button>
      </div>
      <div class="keys" data-testid="clip-layout-keys">
        <button
          type="button"
          class="plain"
          :disabled="!canKey"
          :title="playheadOnClip ? undefined : t('timeline.clipInspector.keys.addOutside')"
          data-testid="clip-layout-key-add"
          @click="addLayoutKey"
        >
          {{ t('timeline.clipInspector.keys.add') }}
        </button>
        <ul v-if="layoutKeys.length" class="key-list">
          <li v-for="key in layoutKeys" :key="key.index" :class="{ current: key.current }">
            <button
              type="button"
              class="key-time"
              :title="t('timeline.clipInspector.keys.seek', { time: key.time })"
              :aria-current="key.current ? 'true' : undefined"
              :data-testid="`clip-layout-key-${key.index}`"
              @click="seekLayoutKey(key.offset)"
            >
              ◆ {{ key.time }}
            </button>
            <button
              type="button"
              class="key-remove"
              :aria-label="t('timeline.clipInspector.keys.remove', { time: key.time })"
              :title="t('timeline.clipInspector.keys.remove', { time: key.time })"
              :data-testid="`clip-layout-key-remove-${key.index}`"
              @click="removeLayoutKey(key.index)"
            >
              ✕
            </button>
          </li>
        </ul>
        <label v-if="video.layout?.keys?.length" class="check">
          <input
            type="checkbox"
            :checked="layoutSmooth"
            data-testid="clip-layout-ease"
            @change="setLayoutSmooth"
          />
          <span>{{ t('timeline.clipInspector.keys.smooth') }}</span>
        </label>
        <p v-if="hiddenKeys > 0" class="hint" data-testid="clip-layout-keys-hidden">
          {{ t('timeline.clipInspector.keys.hidden', hiddenKeys) }}
        </p>
        <p class="hint">{{ t('timeline.clipInspector.keys.hint') }}</p>
      </div>
      <button
        v-if="hasLayout"
        type="button"
        class="plain"
        data-testid="clip-layout-reset"
        @click="resetLayout"
      >
        {{ t('timeline.clipInspector.layoutReset') }}
      </button>
      <p class="hint">{{ t('timeline.clipInspector.layoutHint') }}</p>
    </fieldset>
    <p class="hint">
      {{ audio ? t('timeline.clipInspector.hint') : t('timeline.clipInspector.hintNoAudio') }}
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
.crop {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
  margin: 0;
  padding: 0;
  border: 0;
  color: var(--ds-text-2);
}
.crop legend {
  padding: 0;
  margin-bottom: var(--ds-space-2);
}
.side {
  display: grid;
  grid-template-columns: 6em minmax(0, 1fr) 3.5em;
  align-items: center;
  gap: var(--ds-space-2);
}
.side.curve {
  grid-template-columns: 6em minmax(0, 1fr);
}
.value {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.corners {
  display: flex;
  align-items: center;
  gap: var(--ds-space-2);
}
.corner {
  position: relative;
  width: 2.4em;
  height: 1.6em;
  padding: 0;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-sm);
  background: var(--ds-surface-2);
  cursor: pointer;
}
.dot {
  position: absolute;
  width: 40%;
  height: 40%;
  border-radius: 2px;
  background: var(--ds-accent);
}
.dot.topLeft {
  top: 2px;
  left: 2px;
}
.dot.topRight {
  top: 2px;
  right: 2px;
}
.dot.bottomLeft {
  bottom: 2px;
  left: 2px;
}
.dot.bottomRight {
  bottom: 2px;
  right: 2px;
}
.repeat {
  padding: var(--ds-space-2) var(--ds-space-3);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.crop-pick {
  align-self: flex-start;
  padding: var(--ds-space-2) var(--ds-space-3);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  font: inherit;
  cursor: pointer;
}
.crop-pick.active {
  border-color: var(--ds-accent);
  color: var(--ds-accent);
}
.repeat:disabled {
  opacity: 0.5;
  cursor: default;
}
.plain {
  align-self: flex-start;
  padding: 0;
  border: 0;
  background: none;
  color: var(--ds-link);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
select {
  width: 100%;
  padding: var(--ds-space-2);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  font: inherit;
}
input[type='range'] {
  width: 100%;
  accent-color: var(--ds-accent);
}
select:focus-visible,
input:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.hint {
  margin: 0;
  color: var(--ds-text-2);
  font-size: var(--ds-text-xs);
  font-variant-numeric: tabular-nums;
}
.hint.warn {
  color: var(--ds-danger);
}
.keys {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
}
.key-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.key-list li {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-full);
  background: var(--ds-surface-1);
}
.key-list li.current {
  border-color: var(--ds-accent);
  background: var(--ds-accent-soft);
}
.key-time,
.key-remove {
  height: var(--ds-control-sm);
  border: 0;
  background: transparent;
  color: var(--ds-text);
  font-size: var(--ds-text-xs);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.key-time {
  padding: 0 var(--ds-space-1) 0 var(--ds-space-2);
}
.key-remove {
  padding: 0 var(--ds-space-2) 0 var(--ds-space-1);
  color: var(--ds-text-2);
}
.key-time:focus-visible,
.key-remove:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
  border-radius: var(--ds-radius-full);
}
</style>
