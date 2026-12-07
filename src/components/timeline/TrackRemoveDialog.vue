<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * Warnung, bevor eine Spur samt Inhalt gelöscht wird. Die Dateien selbst
 * bleiben in der Medienliste; das Löschen lässt sich rückgängig machen.
 */
defineProps<{ name: string; count: number }>()
const emit = defineEmits<{ (e: 'confirm'): void; (e: 'cancel'): void }>()
const { t } = useI18n()
const dialogEl = ref<HTMLDialogElement | null>(null)

onMounted(() => {
  const d = dialogEl.value
  if (!d) return
  // showModal fehlt in alten Browsern/jsdom -> Fallback auf open-Attribut.
  if (typeof d.showModal === 'function') d.showModal()
  else d.setAttribute('open', '')
})
</script>

<template>
  <dialog
    ref="dialogEl"
    class="remove-track"
    role="alertdialog"
    data-testid="track-remove-dialog"
    :aria-label="t('timeline.track.removeTitle', { name })"
    @cancel.prevent="emit('cancel')"
    @keydown.stop
  >
    <div class="box">
      <h2>{{ t('timeline.track.removeTitle', { name }) }}</h2>
      <p data-testid="track-remove-text">{{ t('timeline.track.removeText', { count }, count) }}</p>
      <p class="note">{{ t('timeline.track.removeNote') }}</p>
      <div class="actions">
        <button
          type="button"
          class="btn ghost"
          autofocus
          data-testid="track-remove-cancel"
          @click="emit('cancel')"
        >
          {{ t('timeline.track.removeCancel') }}
        </button>
        <button
          type="button"
          class="btn danger"
          data-testid="track-remove-confirm"
          @click="emit('confirm')"
        >
          {{ t('timeline.track.removeConfirm') }}
        </button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.remove-track {
  /* Globales Reset setzt margin: 0 – zentrieren wie der Browser-Standard. */
  margin: auto;
  padding: 0;
  border: 1px solid var(--ds-border-strong);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-surface-1);
  color: var(--ds-text);
  box-shadow: var(--ds-shadow-overlay);
  width: min(440px, calc(100vw - 32px));
}
.remove-track::backdrop {
  background: rgb(0 0 0 / 0.65);
}
.box {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-3);
  padding: var(--ds-space-4);
}
h2 {
  margin: 0;
  font-size: var(--ds-text-lg);
  font-weight: var(--ds-weight-semibold);
}
p {
  margin: 0;
  font-size: var(--ds-text-sm);
}
.note {
  color: var(--ds-text-2);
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
  cursor: pointer;
}
.btn:hover {
  border-color: var(--ds-accent);
}
.btn:focus-visible {
  outline: 2px solid var(--ds-accent);
  outline-offset: 2px;
}
.btn.danger {
  border-color: var(--ds-danger, #c0392b);
  background: var(--ds-danger, #c0392b);
  color: #fff;
}
</style>
