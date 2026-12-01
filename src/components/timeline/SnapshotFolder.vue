<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ImageLightbox from './ImageLightbox.vue'
import {
  SNAPSHOTS_UNSUPPORTED,
  snapshotDownloadName,
  snapshotUrl,
  type Snapshot,
} from '@/lib/snapshotsApi'
import { formatTimeMs } from '@/lib/timeFormat'
import { useMediaPoolStore } from '@/stores/mediaPool'
import { useSnapshotsStore } from '@/stores/snapshots'
import { useTimelineStore } from '@/stores/timeline'
import { DEFAULT_GRAPHIC_DURATION, newImageData } from '@/timeline/graphics'
import { secondsToTime } from '@/timeline/model'

/**
 * Standbild-Ordner auf dem Server: alle Screenshots der Timeline als PNG.
 * Ansehen, herunterladen, als Bild an den Abspielkopf legen und löschen.
 * Erzeugt werden sie über den Knopf „📷 Standbild“ unter der Vorschau.
 */
const { t, locale } = useI18n()
const lib = useSnapshotsStore()
const pool = useMediaPoolStore()
const timeline = useTimelineStore()

const open = ref(false)
const error = ref('')
const notice = ref('')
/** Erster Klick auf 🗑 fragt nach, der zweite löscht. */
const confirmDelete = ref<string | null>(null)
const busy = ref<string | null>(null)
const zoomId = ref<string | null>(null)
const zoomed = computed(() => lib.snapshots.find((s) => s.id === zoomId.value) ?? null)

function fail(e: unknown): void {
  const msg = e instanceof Error ? e.message : ''
  error.value =
    msg === SNAPSHOTS_UNSUPPORTED
      ? t('timeline.snapshots.outdated')
      : msg || t('timeline.snapshots.failed')
}

async function refresh(): Promise<void> {
  error.value = ''
  try {
    await lib.load()
  } catch (e) {
    fail(e)
  }
}

onMounted(() => {
  if (!lib.loaded) void refresh()
})

// Neues Standbild: Ordner aufklappen, damit es gleich zu sehen ist.
watch(
  () => lib.lastAdded,
  (id) => {
    if (id) open.value = true
  },
)

async function toTimeline(snap: Snapshot): Promise<void> {
  if (busy.value) return
  busy.value = snap.id
  error.value = ''
  notice.value = ''
  try {
    const media = await lib.toMedia(snap.id)
    pool.addMedia(media)
    // Der Browser zeichnet Bild-Clips selbst: erst laden, dann einfügen.
    await pool.loadImages([media])
    const placed = timeline.insertImageAtPlayhead(
      newImageData(media.id),
      secondsToTime(DEFAULT_GRAPHIC_DURATION),
    )
    notice.value = t(placed ? 'timeline.snapshots.added' : 'timeline.snapshots.addedPoolOnly', {
      name: snap.name,
    })
  } catch (e) {
    fail(e)
  } finally {
    busy.value = null
  }
}

async function onDelete(snap: Snapshot): Promise<void> {
  if (confirmDelete.value !== snap.id) {
    confirmDelete.value = snap.id
    return
  }
  confirmDelete.value = null
  if (zoomId.value === snap.id) zoomId.value = null
  error.value = ''
  try {
    await lib.remove(snap.id)
  } catch (e) {
    fail(e)
  }
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `${Math.max(0.1, bytes / 1024 ** 2).toFixed(1)} MB`
}
function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(locale.value, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
const details = (s: Snapshot) =>
  `${s.width}×${s.height} · ${formatTimeMs(s.at)} · ${formatSize(s.size)}`

const usage = computed(() =>
  lib.maxBytes > 0
    ? t('timeline.snapshots.usage', {
        used: formatSize(lib.totalBytes),
        max: formatSize(lib.maxBytes),
      })
    : '',
)
</script>

<template>
  <section class="inspector" data-testid="snapshot-folder">
    <div class="head">
      <button
        type="button"
        class="toggle"
        :aria-expanded="open"
        data-testid="snapshot-folder-toggle"
        @click="open = !open"
      >
        <span aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
        {{ t('timeline.snapshots.title') }}
        <span class="count" data-testid="snapshot-folder-count">({{ lib.snapshots.length }})</span>
      </button>
      <button
        v-if="open"
        type="button"
        class="icon"
        :disabled="lib.loading"
        :title="t('timeline.snapshots.refresh')"
        :aria-label="t('timeline.snapshots.refresh')"
        data-testid="snapshot-folder-refresh"
        @click="refresh"
      >
        ⟳
      </button>
    </div>
    <template v-if="open">
      <p v-if="lib.snapshots.length === 0 && !lib.loading" class="hint">
        {{ t('timeline.snapshots.empty') }}
      </p>
      <ul v-else class="files">
        <li
          v-for="snap in lib.snapshots"
          :key="snap.id"
          class="file"
          :class="{ fresh: snap.id === lib.lastAdded }"
          :data-id="snap.id"
          data-testid="snapshot-folder-item"
        >
          <button
            type="button"
            class="thumb"
            :title="t('timeline.snapshots.zoom')"
            :aria-label="t('timeline.snapshots.zoom')"
            data-action="zoom"
            @click="zoomId = snap.id"
          >
            <img :src="snapshotUrl(snap.id)" :alt="snap.name" loading="lazy" />
          </button>
          <div class="info">
            <span class="name" :title="snap.name">{{ snap.name }}</span>
            <span class="meta"
              >{{ snap.width }}×{{ snap.height }} · {{ formatSize(snap.size) }}</span
            >
            <span class="meta">{{ formatDate(snap.createdAt) }}</span>
          </div>
          <span class="actions">
            <button
              type="button"
              class="small"
              :disabled="busy !== null"
              :title="t('timeline.snapshots.toTimelineTitle')"
              data-action="timeline"
              @click="toTimeline(snap)"
            >
              {{ busy === snap.id ? '…' : t('timeline.snapshots.toTimeline') }}
            </button>
            <a
              class="icon"
              :href="snapshotUrl(snap.id, true)"
              :download="snapshotDownloadName(snap.name)"
              :title="t('timeline.snapshots.download')"
              :aria-label="t('timeline.snapshots.download')"
              data-action="download"
              >⬇</a
            >
            <button
              type="button"
              class="icon"
              :class="{ danger: confirmDelete === snap.id }"
              :title="
                confirmDelete === snap.id
                  ? t('timeline.snapshots.confirmDelete')
                  : t('timeline.snapshots.delete')
              "
              :aria-label="
                confirmDelete === snap.id
                  ? t('timeline.snapshots.confirmDelete')
                  : t('timeline.snapshots.delete')
              "
              data-action="delete"
              @click="onDelete(snap)"
              @blur="confirmDelete === snap.id && (confirmDelete = null)"
            >
              {{ confirmDelete === snap.id ? '✓' : '🗑' }}
            </button>
          </span>
        </li>
      </ul>
      <p v-if="usage" class="hint">{{ usage }}</p>
      <p class="hint">{{ t('timeline.snapshots.hint') }}</p>
    </template>
    <p v-if="notice" class="hint" role="status" data-testid="snapshot-folder-notice">
      {{ notice }}
    </p>
    <p v-if="error" class="hint warn" role="alert" data-testid="snapshot-folder-error">
      {{ error }}
    </p>
    <ImageLightbox
      v-if="zoomed"
      :key="zoomed.id"
      :src="snapshotUrl(zoomed.id)"
      :name="zoomed.name"
      :details="details(zoomed)"
      @close="zoomId = null"
    />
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
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ds-space-2);
}
.toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-2);
  padding: 0;
  border: 0;
  background: none;
  color: var(--ds-text);
  font: inherit;
  font-size: var(--ds-text-md, var(--ds-text-sm));
  font-weight: var(--ds-weight-semibold);
  cursor: pointer;
}
.count {
  color: var(--ds-text-2);
  font-weight: normal;
}
.files {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.file {
  display: flex;
  align-items: center;
  gap: var(--ds-space-2);
  padding: var(--ds-space-2);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-2);
}
.file.fresh {
  border-color: var(--ds-accent);
}
.thumb {
  flex-shrink: 0;
  width: 64px;
  height: 40px;
  padding: 0;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-sm, 4px);
  background: #000;
  overflow: hidden;
  cursor: zoom-in;
}
.thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.info {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.name {
  overflow-wrap: anywhere;
}
.meta {
  color: var(--ds-text-2);
  font-size: var(--ds-text-xs);
  font-variant-numeric: tabular-nums;
}
.actions {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--ds-space-1, 4px);
}
.icon,
.small {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 28px;
  padding: 0 var(--ds-space-2);
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-md);
  background: var(--ds-surface-1);
  color: inherit;
  font: inherit;
  font-size: var(--ds-text-xs);
  text-decoration: none;
  cursor: pointer;
}
.icon.danger {
  border-color: var(--ds-danger);
  color: var(--ds-danger);
}
.icon:disabled,
.small:disabled {
  opacity: 0.5;
  cursor: default;
}
.icon:focus-visible,
.small:focus-visible,
.thumb:focus-visible,
.toggle:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.hint {
  margin: 0;
  color: var(--ds-text-2);
  font-size: var(--ds-text-xs);
}
.hint.warn {
  color: var(--ds-danger);
}
</style>
