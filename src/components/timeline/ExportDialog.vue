<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  cancelRender,
  fetchGpuEncoder,
  loadGpuChoice,
  RENDER_QUALITIES,
  RENDER_UNSUPPORTED,
  renderDownloadUrl,
  saveGpuChoice,
  startRenderJob,
  watchRender,
  type RenderQuality,
  type RenderWatch,
} from '@/lib/renderApi'
import { downloadUrl as startDownload, hasSavePicker, saveUrlWithPicker } from '@/lib/download'
import { GRAPHICS_UNSUPPORTED, MissingGraphicsError } from '@/lib/graphicsApi'
import { copyText, SHARES_UNSUPPORTED, shareUrl, type SharedVideo } from '@/lib/sharesApi'
import { formatTimeMs } from '@/lib/timeFormat'
import { useSharesStore } from '@/stores/shares'
import { useTimelineStore } from '@/stores/timeline'
import { graphicImages } from '@/timeline/graphics'
import { losslessCheck } from '@/timeline/lossless'
import { chapterMarkers } from '@/timeline/markers'
import { timeToSeconds } from '@/timeline/model'
import type { QualityHint } from '@/timeline/quality'
import QualityCheck from './QualityCheck.vue'

/**
 * Export der Timeline: Der Server rendert in voller Größe mit demselben Code
 * wie die Vorschau. Der Dialog zeigt den Fortschritt und bietet das Ergebnis
 * zum Herunterladen an.
 */

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const store = useTimelineStore()

type Phase = 'setup' | 'running' | 'done' | 'error'

const dialogEl = ref<HTMLDialogElement | null>(null)
const phase = ref<Phase>('setup')
/** Qualitätsstufe oder `lossless` (kopieren ohne Neu-Kodieren). */
const quality = ref<RenderQuality | 'lossless'>('standard')
const name = ref('projekt')
const normalizeAudio = ref(false)
/** Hat der Server eine nutzbare Grafikkarte? Nur dann gibt es den Schalter. */
const gpuAvailable = ref(false)
const gpu = ref(loadGpuChoice())
/** Womit gerendert wurde: `false` = Grafikkarte ausgefallen, `null` = nicht verlangt. */
const gpuUsed = ref<boolean | null>(null)
const progress = ref(0)
const error = ref('')
const downloaded = ref(false)
/** Die Datei wird gerade über den „Speichern unter"-Dialog geschrieben. */
const saving = ref(false)
/** Über den Dialog gespeichert (statt Download gestartet). */
const saved = ref(false)
/** Endung der fertigen Datei (verlustfrei: Container der Quelle, wie der Server). */
const outputExt = ref('mp4')
/** Verlustfrei verlangt, aber der Server hat neu kodiert (altes Backend). */
const losslessMissed = ref(false)

/** Geht verlustfrei? Sonst der Grund. */
const lossless = computed(() => losslessCheck(store.doc))
const losslessHint = computed(() => {
  const check = lossless.value
  return check.ok
    ? t(check.audio ? 'timelineExport.lossless.hint' : 'timelineExport.lossless.hintNoAudio')
    : t(`timelineExport.lossless.blocked.${check.reason}`)
})

let jobId: string | null = null
let watch: RenderWatch | null = null
let startCtrl: AbortController | null = null

const summary = computed(() =>
  t('timelineExport.summary', {
    width: store.doc.settings.width,
    height: store.doc.settings.height,
    fps: Math.round(store.doc.settings.fps * 100) / 100,
    duration: formatTimeMs(timeToSeconds(store.duration)),
  }),
)
/** Marker innerhalb des Films: Der Server schreibt sie als Kapitel in die Datei. */
const chapterCount = computed(
  () => chapterMarkers(store.doc.markers).filter((m) => m.at < store.duration).length,
)
const downloadUrl = computed(() =>
  phase.value === 'done' && jobId ? renderDownloadUrl(jobId) : '',
)

/** Wie `losslessExt` auf dem Server: nur bekannte Container, sonst mp4. */
const LOSSLESS_EXTS = ['mp4', 'mov', 'm4v', 'webm', 'mkv']
const MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
}
function losslessExtOf(check: ReturnType<typeof losslessCheck>): string {
  if (!check.ok) return 'mp4'
  const m = /\.([^.]+)$/.exec(store.doc.assets[check.asset]?.name ?? '')
  const ext = m ? m[1].toLowerCase() : ''
  return LOSSLESS_EXTS.includes(ext) ? ext : 'mp4'
}

/** Dateiname wie auf dem Server (`safeBaseName`), für den Speichern-Dialog. */
const fileName = computed(() => {
  const base = (name.value.trim() || 'projekt')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9-_ ]+/g, '')
    .trim()
    .slice(0, 80)
  return `${base || 'projekt'}.${outputExt.value}`
})

/**
 * Herunterladen: Wo der Browser es kann (Chromium), öffnet sich der
 * „Speichern unter"-Dialog für Ort und Namen. Sonst lädt der Link wie bisher
 * (Firefox/Safari fragen nur, wenn das in den Browser-Einstellungen steht).
 */
async function download(ev: MouseEvent): Promise<void> {
  if (!hasSavePicker()) {
    downloaded.value = true
    return
  }
  ev.preventDefault()
  if (saving.value || !downloadUrl.value) return
  const url = downloadUrl.value
  const file = fileName.value
  saving.value = true
  try {
    const result = await saveUrlWithPicker(url, file, MIME_BY_EXT[outputExt.value] ?? 'video/mp4')
    if (result === 'unsupported') startDownload(url, file)
    // Abgebrochen: Knopf bleibt, der Server hält die Datei weiter bereit.
    saved.value = result === 'saved'
    if (result !== 'cancelled') downloaded.value = true
  } catch (e) {
    // Der Server hat die Datei beim Abholen schon verworfen: neu exportieren.
    jobId = null
    error.value = t('timelineExport.saveFailed', {
      reason: e instanceof Error ? e.message : String(e),
    })
    phase.value = 'error'
  } finally {
    saving.value = false
  }
}

// --- Link zum Teilen ----------------------------------------------------------

const sharesStore = useSharesStore()
/** Das Ergebnis dieses Exports liegt als geteiltes Video auf dem Server. */
const share = ref<SharedVideo | null>(null)
const sharing = ref(false)
const shareError = ref('')
const copied = ref(false)
const shareLink = computed(() => (share.value ? shareUrl(share.value) : ''))

/**
 * Übernimmt das fertige Video dauerhaft und zeigt den Link. Geht nur, solange
 * das Ergebnis noch auf dem Server liegt (also vor dem Herunterladen); der
 * Download bleibt danach weiter möglich.
 */
async function createShareLink(): Promise<void> {
  if (!jobId || sharing.value || share.value) return
  sharing.value = true
  shareError.value = ''
  try {
    share.value = await sharesStore.create(jobId)
    copied.value = await copyText(shareLink.value)
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    shareError.value =
      msg === SHARES_UNSUPPORTED ? t('timelineShare.outdated') : msg || t('timelineShare.failed')
  } finally {
    sharing.value = false
  }
}

async function copyShareLink(ev: Event): Promise<void> {
  copied.value = await copyText(shareLink.value)
  // Ohne Zugriff auf die Zwischenablage: Link markieren zum Kopieren von Hand.
  if (!copied.value)
    (ev.currentTarget as HTMLElement).parentElement?.querySelector('input')?.select()
}

async function start(): Promise<void> {
  phase.value = 'running'
  share.value = null
  shareError.value = ''
  copied.value = false
  progress.value = 0
  error.value = ''
  downloaded.value = false
  saved.value = false
  losslessMissed.value = false
  gpuUsed.value = null
  const ctrl = (startCtrl = new AbortController())
  try {
    const copy = quality.value === 'lossless' && lossless.value.ok
    const options = {
      // Fällt die Kopie aus (altes Backend), dann wenigstens in bester Qualität.
      quality: quality.value === 'lossless' ? ('high' as const) : quality.value,
      name: name.value.trim() || 'projekt',
      normalizeAudio: !copy && normalizeAudio.value,
      lossless: copy,
      gpu: !copy && gpuAvailable.value && gpu.value,
    }
    // Formen und Emojis zeichnet der Browser: Bilder vorab hochladen. Hat der
    // Server eines nicht mehr, einmal neu hochladen und wiederholen.
    const begin = async () =>
      startRenderJob(await graphicImages.prepare(store.doc), options, ctrl.signal)
    const job = await begin().catch((e: unknown) => {
      if (!(e instanceof MissingGraphicsError)) throw e
      graphicImages.forget(e.ids)
      return begin()
    })
    const id = job.jobId
    losslessMissed.value = copy && !job.lossless
    outputExt.value = job.lossless ? losslessExtOf(lossless.value) : 'mp4'
    if (ctrl.signal.aborted) {
      void cancelRender(id)
      return
    }
    jobId = id
    watch = watchRender(id, (p) => (progress.value = p))
    const result = await watch.done
    if (jobId !== id) return
    watch = null
    gpuUsed.value = result.gpu
    progress.value = 100
    phase.value = 'done'
  } catch (e) {
    if (ctrl.signal.aborted) return
    watch = null
    jobId = null
    const msg = e instanceof Error ? e.message : String(e)
    error.value =
      msg === RENDER_UNSUPPORTED || msg === GRAPHICS_UNSUPPORTED
        ? t('timelineExport.unsupported')
        : msg
    phase.value = 'error'
  }
}

/** Laufenden Export abbrechen bzw. nicht abgeholtes Ergebnis verwerfen. */
function discard(): void {
  startCtrl?.abort()
  startCtrl = null
  watch?.stop()
  watch = null
  // Nach dem Download hat der Server bereits aufgeräumt.
  if (jobId && !downloaded.value) void cancelRender(jobId)
  jobId = null
}

function cancel(): void {
  discard()
  phase.value = 'setup'
}

function close(): void {
  discard()
  emit('close')
}

/** Hinweis des Qualitäts-Checks: Dialog schließen, Stelle zeigen, Clip markieren. */
function jumpTo(hint: QualityHint): void {
  store.seek(hint.at)
  if (hint.clipId) store.selectClip(hint.clipId)
  close()
}

function onCancel(e: Event): void {
  e.preventDefault()
  close()
}

onMounted(() => {
  void fetchGpuEncoder().then((encoder) => (gpuAvailable.value = encoder !== null))
  const d = dialogEl.value
  if (!d) return
  // showModal fehlt in alten Browsern/jsdom -> Fallback auf open-Attribut.
  if (typeof d.showModal === 'function') d.showModal()
  else d.setAttribute('open', '')
})

onBeforeUnmount(discard)
</script>

<template>
  <dialog
    ref="dialogEl"
    class="export"
    data-testid="export-dialog"
    :aria-label="t('timelineExport.title')"
    @cancel="onCancel"
  >
    <div class="box">
      <header class="head">
        <h2>{{ t('timelineExport.title') }}</h2>
        <button
          type="button"
          class="btn ghost"
          :aria-label="t('timelineExport.close')"
          @click="close"
        >
          ✕
        </button>
      </header>
      <p class="summary" data-testid="export-summary">{{ summary }}</p>

      <form v-if="phase === 'setup' || phase === 'error'" class="form" @submit.prevent="start">
        <label class="field">
          <span>{{ t('timelineExport.name') }}</span>
          <span class="name">
            <input v-model="name" type="text" maxlength="80" data-testid="export-name" />
            <span class="ext">.mp4</span>
          </span>
        </label>
        <fieldset class="field">
          <legend>{{ t('timelineExport.quality') }}</legend>
          <label v-for="q in RENDER_QUALITIES" :key="q" class="option">
            <input v-model="quality" type="radio" name="export-quality" :value="q" />
            <span>
              <strong>{{ t(`timelineExport.qualities.${q}.label`) }}</strong>
              <small>{{ t(`timelineExport.qualities.${q}.hint`) }}</small>
            </span>
          </label>
          <label class="option" :class="{ off: !lossless.ok }">
            <input
              v-model="quality"
              type="radio"
              name="export-quality"
              value="lossless"
              :disabled="!lossless.ok"
              data-testid="export-lossless"
            />
            <span>
              <strong>{{ t('timelineExport.lossless.label') }}</strong>
              <small data-testid="export-lossless-hint">{{ losslessHint }}</small>
            </span>
          </label>
        </fieldset>
        <label class="option">
          <input
            v-model="normalizeAudio"
            type="checkbox"
            :disabled="quality === 'lossless'"
            data-testid="export-normalize"
          />
          <span>
            <strong>{{ t('timelineExport.normalize') }}</strong>
            <small>{{ t('timelineExport.normalizeHint') }}</small>
          </span>
        </label>
        <label v-if="gpuAvailable" class="option">
          <input
            v-model="gpu"
            type="checkbox"
            :disabled="quality === 'lossless'"
            data-testid="export-gpu"
            @change="saveGpuChoice(gpu)"
          />
          <span>
            <strong>{{ t('timelineExport.gpu.label') }}</strong>
            <small>{{ t('timelineExport.gpu.hint') }}</small>
          </span>
        </label>
        <QualityCheck :normalized="normalizeAudio && quality !== 'lossless'" @jump="jumpTo" />
        <p v-if="chapterCount > 0" class="summary" data-testid="export-chapters">
          {{ t('timelineExport.chapters', chapterCount) }}
        </p>
        <p v-if="phase === 'error'" class="error" role="alert" data-testid="export-error">
          {{ error }}
        </p>
        <div class="actions">
          <button type="button" class="btn" @click="close">{{ t('timelineExport.cancel') }}</button>
          <button type="submit" class="btn primary kt-btn-gold" data-testid="export-start">
            {{ t(phase === 'error' ? 'timelineExport.retry' : 'timelineExport.start') }}
          </button>
        </div>
      </form>

      <div v-else-if="phase === 'running'" class="form">
        <p role="status">{{ t('timelineExport.running', { pct: Math.round(progress) }) }}</p>
        <progress max="100" :value="progress" data-testid="export-progress" />
        <div class="actions">
          <button type="button" class="btn" data-testid="export-cancel" @click="cancel">
            {{ t('timelineExport.abort') }}
          </button>
        </div>
      </div>

      <div v-else class="form">
        <p role="status">
          {{
            t(
              saved
                ? 'timelineExport.saved'
                : downloaded
                  ? 'timelineExport.downloaded'
                  : 'timelineExport.done',
            )
          }}
        </p>
        <p v-if="gpuUsed !== null" class="summary" data-testid="export-gpu-result">
          {{ t(gpuUsed ? 'timelineExport.gpu.used' : 'timelineExport.gpu.failed') }}
        </p>
        <p v-if="losslessMissed" class="error" data-testid="export-lossless-missed">
          {{ t('timelineExport.lossless.missed') }}
        </p>
        <div v-if="share" class="share" data-testid="export-share">
          <label class="field">
            <span>{{ t('timelineShare.link') }}</span>
            <span class="name">
              <input
                type="text"
                readonly
                :value="shareLink"
                data-testid="export-share-link"
                @focus="($event.target as HTMLInputElement).select()"
              />
              <button
                type="button"
                class="btn"
                data-testid="export-share-copy"
                @click="copyShareLink"
              >
                {{ t(copied ? 'timelineShare.copied' : 'timelineShare.copy') }}
              </button>
            </span>
          </label>
          <p class="summary">{{ t('timelineShare.hint') }}</p>
        </div>
        <template v-else>
          <p v-if="shareError" class="error" role="alert" data-testid="export-share-error">
            {{ shareError }}
          </p>
          <p v-else class="summary">
            {{ t(downloaded ? 'timelineShare.tooLate' : 'timelineShare.offer') }}
          </p>
        </template>
        <div class="actions">
          <button type="button" class="btn" @click="close">{{ t('timelineExport.close') }}</button>
          <button
            v-if="!share"
            type="button"
            class="btn"
            :disabled="downloaded || sharing || saving"
            data-testid="export-share-create"
            @click="createShareLink"
          >
            {{ t(sharing ? 'timelineShare.creating' : 'timelineShare.create') }}
          </button>
          <a
            v-if="!downloaded"
            class="btn primary kt-btn-gold"
            :href="downloadUrl"
            download
            data-testid="export-download"
            :aria-disabled="saving || undefined"
            @click="download"
          >
            {{ t(saving ? 'timelineExport.saving' : 'timelineExport.download') }}
          </a>
        </div>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.export {
  /* Globales Reset setzt margin: 0 – zentrieren wie der Browser-Standard. */
  margin: auto;
  padding: 0;
  border: 1px solid var(--ds-border-strong);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-surface-1);
  color: var(--ds-text);
  box-shadow: var(--ds-shadow-overlay);
  width: min(560px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow-y: auto;
}
.export::backdrop {
  background: rgb(0 0 0 / 0.65);
}
.box {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-3);
  padding: var(--ds-space-4);
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ds-space-3);
}
.head h2 {
  margin: 0;
  font-size: var(--ds-text-lg);
  font-weight: var(--ds-weight-semibold);
}
.summary {
  margin: 0;
  color: var(--ds-text-2);
  font-size: var(--ds-text-sm);
  font-variant-numeric: tabular-nums;
}
.form {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-3);
}
.form p {
  margin: 0;
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
  margin: 0;
  padding: 0;
  border: 0;
  font-size: var(--ds-text-sm);
}
.field legend {
  padding: 0;
  margin-bottom: var(--ds-space-2);
}
.name {
  display: flex;
  align-items: center;
  gap: var(--ds-space-2);
}
.name input {
  flex: 1;
  min-width: 0;
  height: var(--ds-control-sm);
  padding: 0 var(--ds-space-2);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
}
.ext {
  color: var(--ds-text-2);
}
.option {
  display: flex;
  align-items: flex-start;
  gap: var(--ds-space-2);
  cursor: pointer;
}
.option span {
  display: flex;
  flex-direction: column;
}
.option.off {
  cursor: default;
}
.option.off strong {
  color: var(--ds-text-2);
}
.option small {
  color: var(--ds-text-2);
}
.error {
  color: var(--ds-danger);
  font-size: var(--ds-text-sm);
}
progress {
  width: 100%;
  accent-color: var(--ds-accent);
}
.share {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
}
.share input {
  flex: 1;
  min-width: 0;
}
.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--ds-space-2);
}
.btn {
  display: inline-flex;
  align-items: center;
  height: var(--ds-control-sm);
  padding: 0 var(--ds-space-3);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  font-size: var(--ds-text-sm);
  text-decoration: none;
  cursor: pointer;
}
.btn:hover {
  border-color: var(--ds-accent);
}
.btn.ghost {
  border-color: transparent;
  background: transparent;
}
.btn:focus-visible,
.name input:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
</style>
