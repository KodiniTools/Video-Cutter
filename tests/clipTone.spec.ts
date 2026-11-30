import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TimelineClip from '@/components/timeline/TimelineClip.vue'
import { i18n } from '@/i18n'
import { clipTone } from '@/timeline/clipTone'
import { newGraphicData, newImageData } from '@/timeline/graphics'
import type { Clip } from '@/timeline/model'

const S = 1_000_000
const base = { start: 0, duration: 2 * S }
const media = { ...base, asset: 'a', sourceIn: 0, speed: 1 }
const clips: Record<string, Clip> = {
  video: { id: 'v', kind: 'video', ...media },
  audio: { id: 'a', kind: 'audio', ...media, gain: 1 },
  text: { id: 't', kind: 'text', ...base, data: { text: 'Hallo' } },
  shape: { id: 's', kind: 'graphic', ...base, data: newGraphicData('rect') },
  emoji: { id: 'e', kind: 'graphic', ...base, data: newGraphicData('emoji') },
  image: { id: 'i', kind: 'graphic', ...base, data: newImageData('bild-1') },
}

describe('Farbe der Clips nach Art', () => {
  it('ordnet jede Art ihrem Ton zu', () => {
    expect(clipTone(clips.video)).toBe('video')
    expect(clipTone(clips.audio)).toBe('audio')
    expect(clipTone(clips.text)).toBe('text')
    expect(clipTone(clips.shape)).toBe('shape')
    expect(clipTone(clips.emoji)).toBe('shape')
    expect(clipTone(clips.image)).toBe('image')
  })

  it('der Clip auf der Timeline trägt den Ton als data-tone', () => {
    setActivePinia(createPinia())
    for (const [name, tone] of [
      ['video', 'video'],
      ['audio', 'audio'],
      ['image', 'image'],
      ['shape', 'shape'],
      ['text', 'text'],
    ] as const) {
      const w = mount(TimelineClip, {
        props: { clip: clips[name], zoom: 50, height: 48, selected: false },
        global: { plugins: [i18n] },
      })
      expect(w.get('.clip').attributes('data-tone')).toBe(tone)
    }
  })
})
