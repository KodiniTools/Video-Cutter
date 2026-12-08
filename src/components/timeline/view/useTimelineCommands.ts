import { nextTick, reactive, ref, shallowRef, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { addImageAsset, ImageAssetError } from '@/lib/imageAssets'
import { DEFAULT_TEXT_DURATION, DEFAULT_TEXT_STYLE } from '@/lib/textOverlay'
import type { GraphicSymbol } from '@/lib/graphicOverlay'
import { MEDIA_IMAGE_UNSUPPORTED, UPLOAD_ABORTED } from '@/lib/mediaApi'
import { useMediaPoolStore } from '@/stores/mediaPool'
import { useTextDefaultStore } from '@/stores/textDefault'
import { useTimelineStore } from '@/stores/timeline'
import {
  DEFAULT_GRAPHIC_DURATION,
  newGraphicData,
  newImageData,
  type TimelineGraphicKind,
} from '@/timeline/graphics'
import { secondsToTime, type OpError } from '@/timeline/model'

const HINTS: Partial<Record<OpError, string>> = {
  'track-locked': 'timeline.hint.locked',
  'too-short': 'timeline.hint.tooShort',
  'invalid-time': 'timeline.hint.nothingAtPlayhead',
  overlap: 'timeline.hint.overlap',
  'too-many': 'timeline.hint.tooManyMarkers',
}

/**
 * Befehle der Timeline, die Werkzeugleiste, Marker-Zeile und Tastatur gemeinsam
 * nutzen: ausführen mit Hinweis bei Ablehnung, Clips teilen/löschen/kopieren,
 * Text, Form und eigenes Bild anlegen. Die Timeline legt sie einmal an und
 * reicht sie an ihre Leisten weiter.
 *
 * @param root Wurzel der Timeline: bekommt den Fokus zurück, wenn der gedrückte Knopf verschwindet.
 */
export function useTimelineCommands(root: Ref<HTMLElement | null>) {
  const { t } = useI18n()
  const store = useTimelineStore()
  const pool = useMediaPoolStore()
  const textDefault = useTextDefaultStore()

  /** Warum der letzte Befehl nichts bewirkt hat (kurzer Hinweis in der Leiste). */
  const hint = ref('')

  function run(command: () => boolean): void {
    if (command()) hint.value = ''
    else {
      const key = store.lastError ? HINTS[store.lastError] : undefined
      hint.value = key ? t(key) : ''
    }
    // Verschwindet der gedrückte Knopf (z. B. Spur entfernt), bliebe die Tastatur
    // sonst ohne Ziel: nach dem Neuzeichnen Fokus zurück auf die Timeline.
    void nextTick(() => {
      const el = root.value
      if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
    })
  }

  const split = () => run(() => store.splitAtPlayhead())
  const remove = (ripple: boolean) => run(() => store.removeSelection({ ripple }))
  const duplicate = () => run(() => store.duplicateSelection())
  const copy = () => run(() => store.copySelection())
  const paste = () => run(() => store.pasteAtPlayhead())

  /** Daten eines neuen Textes: gespeicherter Text-Standard des Nutzers geht vor. */
  const newTextData = (): Record<string, unknown> => ({
    ...DEFAULT_TEXT_STYLE,
    animSpeed: 1,
    ...textDefault.value,
    text: t('text.defaultText'),
  })

  const insertText = (): boolean =>
    store.addText(newTextData(), secondsToTime(DEFAULT_TEXT_DURATION)) !== null

  /**
   * Text am Abspielkopf anlegen; die Einstellungen stehen danach neben der Vorschau.
   * Im Ersetzen-Modus tritt er an die Stelle des wartenden Elements.
   */
  function addText(): void {
    if (store.replaceTarget !== null) store.replaceWithOverlay('text', newTextData())
    else run(insertText)
  }

  function toggleReplace(): void {
    if (store.replaceTarget !== null) store.cancelReplace()
    else run(() => store.startReplace())
  }

  /** Form, Symbol oder Emoji am Abspielkopf anlegen (Auswahl aus der Galerie). */
  function addGraphic(
    kind: TimelineGraphicKind,
    extra: { symbol?: GraphicSymbol; emoji?: string },
  ): void {
    if (store.replaceTarget !== null) {
      store.replaceWithOverlay('graphic', { ...newGraphicData(kind), ...extra })
      return
    }
    run(
      () =>
        store.addGraphic(
          { ...newGraphicData(kind), ...extra },
          secondsToTime(DEFAULT_GRAPHIC_DURATION),
        ) !== null,
    )
  }

  /** Verstecktes Dateifeld der Werkzeugleiste (siehe `bindImageInput`). */
  const imageInput = shallowRef<HTMLInputElement | null>(null)
  const imageBusy = ref(false)
  /** Marker, an den das nächste geladene Bild kommt (`null` = an den Abspielkopf). */
  let imageForMarker: string | null = null

  function pickImage(markerId: string | null): void {
    imageForMarker = markerId
    imageInput.value?.click()
  }

  /** Eigenes Bild laden und am Abspielkopf als Clip anlegen. */
  async function addImage(e: Event): Promise<void> {
    const el = e.target as HTMLInputElement
    const file = el.files?.[0]
    el.value = ''
    if (!file || imageBusy.value) return
    imageBusy.value = true
    // Über die Marker-Zeile geöffnet: Bild am Marker anlegen und binden.
    const markerId = imageForMarker
    imageForMarker = null
    try {
      // Wie Videos über die Medienliste auf den Server: Das Bild steht dann in
      // der Liste und kommt mit dem Projekt wieder. Älteres Backend: nur im Browser.
      let imageId: string
      try {
        imageId = (await pool.addImage(file, { quietUnsupported: true })).id
      } catch (err) {
        if (!(err instanceof Error && err.message === MEDIA_IMAGE_UNSUPPORTED)) throw err
        imageId = (await addImageAsset(file)).id
      }
      if (!markerId && store.replaceTarget !== null) {
        store.replaceWithOverlay('graphic', newImageData(imageId))
        return
      }
      const insert = () =>
        store.addGraphic(newImageData(imageId), secondsToTime(DEFAULT_GRAPHIC_DURATION)) !== null
      run(() => (markerId ? store.addAtMarker(markerId, insert) : insert()))
    } catch (err) {
      hint.value =
        err instanceof ImageAssetError
          ? t(`graphics.image.errors.${err.code}`, { name: file.name })
          : err instanceof Error && err.message && err.message !== UPLOAD_ABORTED
            ? err.message
            : t('graphics.image.errors.decode', { name: file.name })
    } finally {
      imageBusy.value = false
    }
  }

  return reactive({
    hint,
    /** Hinweis von außen setzen (z. B. abgelehnter Marker-Effekt). */
    setHint(text: string): void {
      hint.value = text
    },
    run,
    split,
    remove,
    duplicate,
    copy,
    paste,
    insertText,
    addText,
    toggleReplace,
    addGraphic,
    imageBusy,
    /** Die Werkzeugleiste meldet hier ihr verstecktes Dateifeld an. */
    bindImageInput(el: HTMLInputElement | null): void {
      imageInput.value = el
    },
    pickImage,
    addImage,
  })
}

export type TimelineCommands = ReturnType<typeof useTimelineCommands>
