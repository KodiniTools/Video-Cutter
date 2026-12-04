import { describe, expect, it } from 'vitest'
import {
  adjustColor,
  applyAdjust,
  applyBlur,
  applySharpen,
  applyVignette,
  clampAdjust,
  hasAdjust,
  IMAGE_FILTERS,
  NEUTRAL_ADJUST,
  type ImageAdjust,
} from '@/lib/imageFilters'
import {
  clampGraphic,
  defaultGraphic,
  IMAGE_SHADOW_BLUR,
  IMAGE_SHADOW_OFFSET,
  lookKey,
  shadowPad,
  shapeExtent,
  type GraphicData,
} from '@/lib/graphicOverlay'
import { clipGraphic } from '@/timeline/graphics'

const a = (p: Partial<ImageAdjust> = {}): ImageAdjust => ({ ...NEUTRAL_ADJUST, ...p })
const round = (c: number[]) => c.map((v) => Math.round(v))

/** Bild w×h, jedes Pixel gleich. */
function solid(w: number, h: number, rgba: [number, number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i)
  return { data, width: w, height: h }
}

describe('Bildbearbeitung: Farben', () => {
  it('neutral ändert nichts', () => {
    expect(hasAdjust(a())).toBe(false)
    const img = solid(4, 4, [10, 120, 230, 255])
    const before = Array.from(img.data)
    applyAdjust(img, a(), 1080)
    expect(Array.from(img.data)).toEqual(before)
  })

  it('Vorlagen: Schwarzweiß, Negativ, Stärke mischt mit dem Original', () => {
    const [r, g, b] = round(adjustColor([200, 100, 50], a({ filter: 'grayscale' })))
    expect(r).toBe(g)
    expect(g).toBe(b)
    expect(round(adjustColor([200, 100, 50], a({ filter: 'invert' })))).toEqual([55, 155, 205])
    expect(round(adjustColor([200, 100, 50], a({ filter: 'invert', filterAmount: 0.5 })))).toEqual([
      128, 128, 128,
    ])
    expect(round(adjustColor([200, 100, 50], a({ filter: 'sepia', filterAmount: 0 })))).toEqual([
      200, 100, 50,
    ])
    // Jede Vorlage liefert gültige Zahlen.
    for (const f of IMAGE_FILTERS) {
      for (const v of adjustColor([30, 140, 250], a({ filter: f })))
        expect(Number.isFinite(v)).toBe(true)
    }
  })

  it('Helligkeit, Kontrast, Sättigung, Wärme, Farbton', () => {
    expect(adjustColor([100, 100, 100], a({ brightness: 0.5 }))).toEqual([150, 150, 150])
    expect(adjustColor([100, 100, 100], a({ brightness: -1 }))).toEqual([0, 0, 0])
    // Kontrast spreizt um die Mitte 128.
    expect(adjustColor([100, 160, 128], a({ contrast: 0.5 }))).toEqual([72, 192, 128])
    // Sättigung −1 = grau.
    const [r, g, b] = round(adjustColor([200, 100, 50], a({ saturation: -1 })))
    expect(r).toBe(g)
    expect(g).toBe(b)
    const [wr, , wb] = adjustColor([100, 100, 100], a({ warmth: 1 }))
    expect(wr).toBeGreaterThan(100)
    expect(wb).toBeLessThan(100)
    // Farbton 360° ≈ unverändert, Grau bleibt grau.
    expect(round(adjustColor([200, 100, 50], a({ hue: 180 })))).not.toEqual([200, 100, 50])
    expect(round(adjustColor([90, 90, 90], a({ hue: 120 })))).toEqual([90, 90, 90])
  })

  it('Alpha bleibt, durchsichtige Pixel bleiben unberührt', () => {
    const img = solid(2, 1, [100, 100, 100, 128])
    img.data.set([1, 2, 3, 0], 4)
    applyAdjust(img, a({ filter: 'invert' }), 100)
    expect(Array.from(img.data)).toEqual([155, 155, 155, 128, 1, 2, 3, 0])
  })

  it('clampAdjust: Grenzen und unbekannte Werte', () => {
    expect(
      clampAdjust({
        brightness: 5,
        hue: -999,
        filter: 'x' as never,
        filterAmount: Number.NaN,
        blur: -1,
      }),
    ).toMatchObject({ brightness: 1, hue: -180, filter: 'none', filterAmount: 1, blur: 0 })
  })
})

describe('Bildbearbeitung: Weichzeichnen, Schärfen, Vignette', () => {
  it('Weichzeichnen glättet eine Kante, Fläche bleibt gleich', () => {
    const w = 20
    const img = solid(w, 3, [0, 0, 0, 255])
    for (let y = 0; y < 3; y++)
      for (let x = 10; x < w; x++) img.data.set([255, 255, 255, 255], (y * w + x) * 4)
    applyBlur(img.data, w, 3, 3)
    const px = (x: number) => img.data[(w + x) * 4]
    expect(px(0)).toBe(0) // Rand wird fortgesetzt, kein Aufhellen von außen
    expect(px(19)).toBe(255)
    expect(px(9)).toBeGreaterThan(0)
    expect(px(10)).toBeLessThan(255)
    expect(img.data[(w + 5) * 4 + 3]).toBe(255) // Alpha voll
  })

  it('Schärfen verstärkt eine Kante, ändert keine Fläche', () => {
    const w = 20
    const img = solid(w, 1, [100, 100, 100, 255])
    for (let x = 10; x < w; x++) img.data.set([160, 160, 160, 255], x * 4)
    applySharpen(img.data, w, 1, 1, 2)
    expect(img.data[9 * 4]).toBeLessThan(100)
    expect(img.data[10 * 4]).toBeGreaterThan(160)
    expect(img.data[0]).toBe(100)
    expect(img.data[19 * 4]).toBe(160)
  })

  it('Vignette dunkelt die Ecken ab, die Mitte nicht', () => {
    const img = solid(21, 21, [200, 200, 200, 255])
    applyVignette(img.data, 21, 21, 1)
    expect(img.data[(10 * 21 + 10) * 4]).toBe(200)
    expect(img.data[0]).toBeLessThan(100)
  })
})

describe('Grafik-Daten: Bildbearbeitung, Umriss, Schatten', () => {
  const img = (p: Partial<GraphicData> = {}): GraphicData => ({
    ...defaultGraphic('image'),
    image: 'fehlt',
    start: 0,
    end: 3,
    x: 0.5,
    y: 0.5,
    ...p,
  })

  it('ältere Daten ohne neue Felder: neutral und Schatten wie bisher', () => {
    const old = { ...img(), shadow: true } as Partial<GraphicData>
    for (const k of [
      'brightness',
      'filter',
      'blur',
      'flipY',
      'shadowColor',
      'shadowBlur',
      'shadowX',
      'shadowY',
      'shadowOpacity',
      'outlineWidth',
    ] as const)
      delete old[k]
    const c = clampGraphic(old as GraphicData)
    expect(c).toMatchObject({
      brightness: 0,
      filter: 'none',
      blur: 0,
      flipY: false,
      shadowColor: '#000000',
      shadowBlur: IMAGE_SHADOW_BLUR,
      shadowY: IMAGE_SHADOW_OFFSET,
      outlineWidth: 0,
    })
    // Schattenrand wie vor der Änderung.
    expect(shadowPad(old as GraphicData, 1000)).toBe(
      Math.ceil((IMAGE_SHADOW_BLUR * 1.5 + IMAGE_SHADOW_OFFSET) * 1000),
    )
    // Clip-Daten aus älteren Projekten ebenso.
    expect(clipGraphic({ kind: 'image', image: 'x' })).toMatchObject({ filter: 'none', hue: 0 })
  })

  it('Look-Schlüssel ändert sich mit jeder Bearbeitung, neutral bleibt er wie bisher', () => {
    const base = lookKey(img(), 720)
    expect(base.split('|')).toHaveLength(21)
    for (const p of [
      { filter: 'sepia' as const },
      { brightness: 0.2 },
      { blur: 0.3 },
      { vignette: 0.5 },
      { flipY: true },
      { outlineWidth: 0.01 },
      { outlineWidth: 0.01, outlineColor: '#ff0000' },
    ])
      expect(lookKey(img(p), 720)).not.toBe(base)
    expect(lookKey(img({ shadow: true, shadowColor: '#ffffff' }), 720)).not.toBe(
      lookKey(img({ shadow: true }), 720),
    )
  })

  it('Umriss vergrößert die Ausdehnung, Schatten-Versatz den Rand', () => {
    const e0 = shapeExtent(img(), 1000)
    const e1 = shapeExtent(img({ outlineWidth: 0.01 }), 1000)
    expect(e1.right - e0.right).toBe(10)
    expect(shadowPad(img({ shadow: true, shadowX: -0.04, shadowY: 0 }), 1000)).toBe(
      Math.ceil((IMAGE_SHADOW_BLUR * 1.5 + 0.04) * 1000),
    )
    // Nur Bilder.
    expect(shapeExtent({ ...img({ outlineWidth: 0.01 }), kind: 'rect' }, 1000)).toEqual(
      shapeExtent({ ...img(), kind: 'rect' }, 1000),
    )
  })
})
