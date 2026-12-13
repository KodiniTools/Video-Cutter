<script setup lang="ts">
/**
 * „An neuen Editor senden": legt ein Video des bisherigen Editors (z. B. das
 * Schnitt-Ergebnis) in die Medienliste eines Projekts im neuen Editor. Das
 * Ziel wählt man hier: das Projekt, das im neuen Editor gerade offen ist, oder
 * eines der gespeicherten Projekte (wird dafür geöffnet).
 *
 * Der neue Editor bekommt eine eigene Kopie auf dem Server: Löschen oder
 * erneutes Schneiden im bisherigen Editor nimmt sie ihm nicht weg.
 */
import { computed, ref, watch, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { PROJECTS_UNSUPPORTED } from '@/lib/projectApi'
import { useMediaPoolStore } from '@/stores/mediaPool'
import {
  TIMELINE_PROJECT_BUSY,
  TIMELINE_PROJECT_INVALID,
  useTimelineProjectStore,
} from '@/stores/timelineProjects'

/** Ziel „das im neuen Editor gerade offene Projekt". */
const CURRENT = 'current'

const props = defineProps<{
  /** Das zu sendende Video; `null` = Dialog geschlossen. */
  file: File | null
}>()

const emit = defineEmits<{
  close: []
  /** Das Video ist unterwegs in die Medienliste; der Aufrufer wechselt zum neuen Editor. */
  sent: []
}>()

const { t } = useI18n()
const projects = useTimelineProjectStore()
const pool = useMediaPoolStore()
const { current, dirty } = storeToRefs(projects)

const dialogEl = ref<HTMLDialogElement | null>(null)
const target = ref<string>(CURRENT)
const error = ref('')
const loading = ref(false)
const sending = ref(false)

/** Gespeicherte Projekte des neuen Editors, ohne das gerade offene (steht oben). */
const saved = computed(() =>
  projects.projects.filter((p) => p.kind === 'timeline' && p.id !== current.value?.id),
)
/** Ein anderes Projekt öffnen verwirft ungespeicherte Änderungen im neuen Editor. */
const discards = computed(() => target.value !== CURRENT && dirty.value)

function messageOf(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  const map: Record<string, string> = {
    [PROJECTS_UNSUPPORTED]: 'timelineProjects.outdated',
    [TIMELINE_PROJECT_INVALID]: 'timelineProjects.invalid',
    [TIMELINE_PROJECT_BUSY]: 'timelineProjects.busy',
  }
  return map[msg] ? t(map[msg]) : msg
}

async function load(): Promise<void> {
  loading.value = true
  try {
    await projects.refresh()
  } catch (e) {
    error.value = messageOf(e)
  } finally {
    loading.value = false
  }
}

function sync(open: boolean): void {
  const d = dialogEl.value
  if (!d) return
  if (open && !d.open) {
    target.value = CURRENT
    error.value = ''
    // showModal fehlt in alten Browsern/jsdom -> Fallback auf open-Attribut.
    if (typeof d.showModal === 'function') d.showModal()
    else d.setAttribute('open', '')
    void load()
  } else if (!open && d.open) {
    if (typeof d.close === 'function') d.close()
    else d.removeAttribute('open')
  }
}

watch(
  () => props.file,
  (file) => sync(file !== null),
)
onMounted(() => sync(props.file !== null))

async function send(): Promise<void> {
  const file = props.file
  if (!file || sending.value) return
  error.value = ''
  sending.value = true
  try {
    if (target.value !== CURRENT) await projects.open(target.value)
    // Eigene Kopie hochladen; die Medienliste zeigt den Fortschritt.
    pool.add([file])
    emit('sent')
  } catch (e) {
    error.value = messageOf(e)
  } finally {
    sending.value = false
  }
}

/** Esc schließt den nativen Dialog selbst – den Zustand nachziehen. */
function onCancel(e: Event): void {
  e.preventDefault()
  if (!sending.value) emit('close')
}
function onBackdrop(e: MouseEvent): void {
  if (e.target === dialogEl.value && !sending.value) emit('close')
}
</script>

<template>
  <dialog
    ref="dialogEl"
    class="send-dialog"
    data-testid="send-to-editor-dialog"
    :aria-label="t('sendToEditor.title')"
    @cancel="onCancel"
    @click="onBackdrop"
  >
    <div v-if="file" class="box">
      <header class="head">
        <h2 class="title">{{ t('sendToEditor.title') }}</h2>
        <button
          class="btn tiny ghost"
          type="button"
          :aria-label="t('sendToEditor.cancel')"
          :disabled="sending"
          @click="emit('close')"
        >
          ✕
        </button>
      </header>
      <p class="what">{{ t('sendToEditor.what', { name: file.name }) }}</p>

      <fieldset class="targets" :disabled="sending">
        <legend>{{ t('sendToEditor.choose') }}</legend>
        <label class="target">
          <input v-model="target" type="radio" name="send-target" :value="CURRENT" />
          <span>
            <strong>{{
              current
                ? t('sendToEditor.currentNamed', { name: current.name })
                : t('sendToEditor.currentNew')
            }}</strong>
            <small>{{ t('sendToEditor.currentHint') }}</small>
          </span>
        </label>
        <label v-for="p in saved" :key="p.id" class="target" :data-project="p.id">
          <input v-model="target" type="radio" name="send-target" :value="p.id" />
          <span>
            <strong>{{ p.name }}</strong>
            <small>{{ t('sendToEditor.savedHint') }}</small>
          </span>
        </label>
        <p v-if="loading" class="note">{{ t('sendToEditor.loading') }}</p>
        <p v-else-if="saved.length === 0" class="note">{{ t('sendToEditor.none') }}</p>
      </fieldset>

      <p v-if="discards" class="warn" role="status" data-testid="send-to-editor-warn">
        {{ t('sendToEditor.discards') }}
      </p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p class="hint">{{ t('sendToEditor.hint') }}</p>

      <div class="actions">
        <button class="btn" type="button" :disabled="sending" @click="emit('close')">
          {{ t('sendToEditor.cancel') }}
        </button>
        <button
          class="btn primary"
          type="button"
          data-testid="send-to-editor-confirm"
          :disabled="sending"
          @click="send"
        >
          {{ sending ? t('sendToEditor.sending') : t('sendToEditor.confirm') }}
        </button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.send-dialog {
  /* Globales Reset setzt margin: 0 – zentrieren wie der Browser-Standard. */
  margin: auto;
  padding: 0;
  border: 1px solid var(--ds-border-strong);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-surface-1);
  color: var(--ds-text);
  box-shadow: var(--ds-shadow-overlay);
  width: min(520px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
}
.send-dialog::backdrop {
  background: rgb(0 0 0 / 0.65);
}
.box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.title {
  margin: 0;
  font-size: var(--ds-text-lg);
  font-weight: var(--ds-weight-semibold);
}
.what {
  margin: 0;
  overflow-wrap: anywhere;
}
.targets {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 8px;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-sm);
  max-height: min(320px, 45vh);
  overflow-y: auto;
}
.targets legend {
  padding: 0 4px;
  font-size: var(--ds-text-sm);
  color: var(--ds-text-2);
}
.target {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px;
  border-radius: var(--ds-radius-sm);
  cursor: pointer;
}
.target:hover {
  background: var(--ds-surface-2);
}
.target input {
  margin-top: 3px;
}
.target span {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.target strong {
  overflow-wrap: anywhere;
}
.target small,
.note,
.hint {
  margin: 0;
  font-size: var(--ds-text-sm);
  color: var(--ds-text-2);
}
.warn {
  margin: 0;
  font-size: var(--ds-text-sm);
  color: var(--ds-warning, #b45309);
}
.error {
  margin: 0;
  font-size: var(--ds-text-sm);
  color: var(--ds-danger, #b91c1c);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.btn {
  appearance: none;
  border: 1px solid var(--ds-border-strong);
  background: var(--ds-surface-2);
  color: var(--ds-text);
  padding: 9px 14px;
  border-radius: var(--ds-radius-md);
  font-size: var(--ds-text-md);
  cursor: pointer;
}
.btn:hover {
  border-color: var(--ds-accent);
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn:focus-visible {
  outline: none;
  box-shadow: var(--ds-focus-ring);
}
.btn.tiny {
  padding: 4px 8px;
  font-size: var(--ds-text-sm);
}
.btn.ghost {
  background: transparent;
  border-color: transparent;
}
.btn.primary {
  background: var(--ds-accent);
  border-color: var(--ds-accent);
  color: var(--ds-on-accent);
  font-weight: var(--ds-weight-semibold);
}
.btn.primary:hover:not(:disabled) {
  background: var(--ds-accent-hover);
  border-color: var(--ds-accent-hover);
}
</style>
