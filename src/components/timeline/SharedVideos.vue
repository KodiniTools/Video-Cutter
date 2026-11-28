<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { copyText, SHARES_UNSUPPORTED, shareUrl, type SharedVideo } from '@/lib/sharesApi'
import { formatClockDuration } from '@/lib/timeFormat'
import { useSharesStore } from '@/stores/shares'

/**
 * Geteilte Videos auf dem Server: Link kopieren, ansehen, und löschen (damit
 * wird der Link ungültig). Geteilt wird im Export-Dialog über „Link zum Teilen“.
 */
const { t, locale } = useI18n()
const store = useSharesStore()

const open = ref(false)
const error = ref('')
/** Zuletzt kopierter Link (zeigt kurz „Kopiert“). */
const copied = ref<string | null>(null)
/** Erster Klick auf 🗑 fragt nach, der zweite löscht. */
const confirmDelete = ref<string | null>(null)

function fail(e: unknown): void {
  const msg = e instanceof Error ? e.message : ''
  error.value =
    msg === SHARES_UNSUPPORTED ? t('timelineShare.outdated') : msg || t('timelineShare.failed')
}

async function refresh(): Promise<void> {
  error.value = ''
  try {
    await store.load()
  } catch (e) {
    fail(e)
  }
}

onMounted(() => {
  if (!store.loaded) void refresh()
})

async function onCopy(share: SharedVideo): Promise<void> {
  error.value = ''
  if (await copyText(shareUrl(share))) copied.value = share.id
  else error.value = t('timelineShare.copyFailed')
}

async function onDelete(share: SharedVideo): Promise<void> {
  if (confirmDelete.value !== share.id) {
    confirmDelete.value = share.id
    return
  }
  confirmDelete.value = null
  error.value = ''
  try {
    await store.remove(share.id)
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
  store.maxBytes > 0
    ? t('timeline.audioFolder.usage', {
        used: formatSize(store.totalBytes),
        max: formatSize(store.maxBytes),
      })
    : '',
)
</script>

<template>
  <section class="inspector" data-testid="shared-videos">
    <div class="head">
      <button
        type="button"
        class="toggle"
        :aria-expanded="open"
        data-testid="shared-videos-toggle"
        @click="open = !open"
      >
        <span aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
        {{ t('timelineShare.title') }}
        <span class="count" data-testid="shared-videos-count">({{ store.shares.length }})</span>
      </button>
      <button
        v-if="open"
        type="button"
        class="icon"
        :disabled="store.loading"
        :title="t('timeline.audioFolder.refresh')"
        :aria-label="t('timeline.audioFolder.refresh')"
        data-testid="shared-videos-refresh"
        @click="refresh"
      >
        ⟳
      </button>
    </div>
    <template v-if="open">
      <p v-if="store.shares.length === 0 && !store.loading" class="hint">
        {{ t('timelineShare.empty') }}
      </p>
      <ul v-else class="files">
        <li
          v-for="share in store.shares"
          :key="share.id"
          class="file"
          :data-id="share.id"
          data-testid="shared-video"
        >
          <div class="info">
            <span class="name" :title="share.name">{{ share.name }}</span>
            <span class="meta"
              >{{ share.duration > 0 ? `${formatClockDuration(share.duration)} · ` : ''
              }}{{ formatSize(share.size) }} · {{ formatDate(share.createdAt) }}</span
            >
          </div>
          <span class="actions">
            <button
              type="button"
              class="small"
              :title="t('timelineShare.copyTitle')"
              data-action="copy"
              @click="onCopy(share)"
            >
              {{ t(copied === share.id ? 'timelineShare.copied' : 'timelineShare.copy') }}
            </button>
            <a
              class="icon"
              :href="shareUrl(share)"
              target="_blank"
              rel="noopener"
              :title="t('timelineShare.openLink')"
              :aria-label="t('timelineShare.openLink')"
              data-action="open"
              >↗</a
            >
            <button
              type="button"
              class="icon"
              :class="{ danger: confirmDelete === share.id }"
              :title="
                confirmDelete === share.id
                  ? t('timeline.audioFolder.confirmDelete')
                  : t('timelineShare.delete')
              "
              :aria-label="
                confirmDelete === share.id
                  ? t('timeline.audioFolder.confirmDelete')
                  : t('timelineShare.delete')
              "
              data-action="delete"
              @click="onDelete(share)"
              @blur="confirmDelete === share.id && (confirmDelete = null)"
            >
              {{ confirmDelete === share.id ? '✓' : '🗑' }}
            </button>
          </span>
        </li>
      </ul>
      <p v-if="usage" class="hint">{{ usage }}</p>
      <p class="hint">{{ t('timelineShare.listHint') }}</p>
    </template>
    <p v-if="error" class="hint warn" role="alert" data-testid="shared-videos-error">{{ error }}</p>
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
