import { clipGraphic } from './graphics'
import type { Clip } from './model'

/** Farbton eines Clips auf der Timeline, nach seiner Art. */
export const CLIP_TONES = ['video', 'audio', 'image', 'shape', 'text'] as const
export type ClipTone = (typeof CLIP_TONES)[number]

/**
 * Art des Clips für die Farbe auf der Timeline: Video (auch Standbild der
 * Video-Spur), Ton, eigenes Bild, Form/Linie/Symbol/Emoji, Text.
 */
export function clipTone(clip: Clip): ClipTone {
  switch (clip.kind) {
    case 'video':
    case 'still':
      return 'video'
    case 'audio':
      return 'audio'
    case 'text':
      return 'text'
    case 'image':
      return 'image'
    case 'graphic':
      return clipGraphic(clip.data).kind === 'image' ? 'image' : 'shape'
  }
}
