<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AUDIO_LIBRARY_UNSUPPORTED,
  audioDownloadName,
  audioFileUrl,
  type AudioFile,
} from '@/lib/audioLibraryApi'
import { formatClockDuration } from '@/lib/timeFormat'
import { useAudioLibraryStore } from '@/stores/audioLibrary'
import { useMediaPoolStore } from '@/stores/mediaPool'
import { useTimelineStore } from '@/stores/timeline'

/**
 * Ton-Ordner auf dem Server: alle als MP3 gespeicherten Ton-Clips. Abspielen,
 * herunterladen, wieder an den Abspielkopf legen und löschen. Gespeichert wird
 * über den Knopf im Feld „Clip“ eines Ton-Clips.
 */
const { t, locale } = useI18n()
const lib = useAudioLibraryStore()
const pool = useMediaPoolStore()
const timeline = useTimelineStore()

const open = ref(false)
const error = ref('')
const notice = ref('')
const playing = ref<string | null>(null)
/** Erster Klick auf 🗑 fragt nach, der zweite löscht. */
const confirmDelete = ref<string | null>(null)
const busy = ref<string | null>(null)
let player: HTMLAudioElement | null = null

function fail(e: unknown): void {
  const msg = e instanceof Error ? e.message : ''
  error.value =
    msg === AUDIO_LIBRARY_UNSUPPORTED
      ? t('timeline.audioFolder.outdated')
      : msg || t('timeline.audioFolder.failed')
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

function stop(): void {
  player?.pause()
  player = null
  playing.value = null
}
onBeforeUnmount(stop)

function togglePlay(file: AudioFile): void {
  if (playing.value === file.id) {
    stop()
    return
  }
  stop()
  const audio = new Audio(audioFileUrl(file.id))
  audio.addEventListener('ended', () => {
    if (player === audio) stop()
  })
  audio.play().catch(() => {
    if (player === audio) stop()
    error.value = t('timeline.audioFolder.playFailed')
  })
  player = audio
  playing.value = file.id
}

async function toTimeline(file: AudioFile): Promise<void> {
  if (busy.value) return
  busy.value = file.id
  error.value = ''
  notice.value = ''
  const at = timeline.playhead
  try {
    const media = await lib.toMedia(file.id)
    pool.addMedia(media)
    const placed = timeline.insertAudioAt(media.id, at)
    notice.value = t(placed ? 'timeline.audioFolder.added' : 'timeline.audioFolder.addedPoolOnly', {
      name: file.name,
    })
  } catch (e) {
    fail(e)
  } finally {
    busy.value = null
  }
}

async function onDelete(file: AudioFile): Promise<void> {
  if (confirmDelete.value !== file.id) {
    confirmDelete.value = file.id
    return
  }
  confirmDelete.value = null
  if (playing.value === file.id) stop()
  error.value = ''
  try {
    await lib.remove(file.id)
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

const usage = computed(() =>
  lib.maxBytes > 0
    ? t('timeline.audioFolder.usage', {
        used: formatSize(lib.totalBytes),
        max: formatSize(lib.maxBytes),
      })
    : '',
)
</script>

<template>
  <section class="inspector" data-testid="audio-folder">
    <div class="head">
      <button
        type="button"
        class="toggle"
        :aria-expanded="open"
        data-testid="audio-folder-toggle"
        @click="open = !open"
      >
        <span aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
        {{ t('timeline.audioFolder.title') }}
        <span class="count" data-testid="audio-folder-count">({{ lib.files.length }})</span>
      </button>
      <button
        v-if="open"
        type="button"
        class="icon"
        :disabled="lib.loading"
        :title="t('timeline.audioFolder.refresh')"
        :aria-label="t('timeline.audioFolder.refresh')"
        data-testid="audio-folder-refresh"
        @click="refresh"
      >
        ⟳
      </button>
    </div>
    <template v-if="open">
      <p v-if="lib.files.length === 0 && !lib.loading" class="hint">
        {{ t('timeline.audioFolder.empty') }}
      </p>
      <ul v-else class="files">
        <li
          v-for="file in lib.files"
          :key="file.id"
          class="file"
          :data-id="file.id"
          data-testid="audio-folder-file"
        >
          <button
            type="button"
            class="icon"
            :class="{ active: playing === file.id }"
            :title="
              playing === file.id ? t('timeline.audioFolder.stop') : t('timeline.audioFolder.play')
            "
            :aria-label="
              playing === file.id ? t('timeline.audioFolder.stop') : t('timeline.audioFolder.play')
            "
            data-action="play"
            @click="togglePlay(file)"
          >
            {{ playing === file.id ? '⏸' : '▶' }}
          </button>
          <div class="info">
            <span class="name" :title="file.name">{{ file.name }}</span>
            <span class="meta"
              >{{ formatClockDuration(file.duration) }} · {{ formatSize(file.size) }} ·
              {{ formatDate(file.createdAt) }}</span
            >
          </div>
          <span class="actions">
            <button
              type="button"
              class="small"
              :disabled="busy !== null"
              :title="t('timeline.audioFolder.toTimelineTitle')"
              data-action="timeline"
              @click="toTimeline(file)"
            >
              {{ busy === file.id ? '…' : t('timeline.audioFolder.toTimeline') }}
            </button>
            <a
              class="icon"
              :href="audioFileUrl(file.id, true)"
              :download="audioDownloadName(file.name)"
              :title="t('timeline.audioFolder.download')"
              :aria-label="t('timeline.audioFolder.download')"
              data-action="download"
              >⬇</a
            >
            <button
              type="button"
              class="icon"
              :class="{ danger: confirmDelete === file.id }"
              :title="
                confirmDelete === file.id
                  ? t('timeline.audioFolder.confirmDelete')
                  : t('timeline.audioFolder.delete')
              "
              :aria-label="
                confirmDelete === file.id
                  ? t('timeline.audioFolder.confirmDelete')
                  : t('timeline.audioFolder.delete')
              "
              data-action="delete"
              @click="onDelete(file)"
              @blur="confirmDelete === file.id && (confirmDelete = null)"
            >
              {{ confirmDelete === file.id ? '✓' : '🗑' }}
            </button>
          </span>
        </li>
      </ul>
      <p v-if="usage" class="hint">{{ usage }}</p>
      <p class="hint">{{ t('timeline.audioFolder.hint') }}</p>
    </template>
    <p v-if="notice" class="hint" role="status" data-testid="audio-folder-notice">{{ notice }}</p>
    <p v-if="error" class="hint warn" role="alert" data-testid="audio-folder-error">{{ error }}</p>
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
.icon.active {
  border-color: var(--ds-accent);
  color: var(--ds-accent);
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
