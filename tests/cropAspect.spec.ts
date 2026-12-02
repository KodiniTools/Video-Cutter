import { describe, it, expect } from 'vitest'
import {
  CROP_ASPECT_PRESETS,
  cropFractionRatio,
  fitCropToRatio,
  resizeCropLocked,
  type CropHandle,
} from '@/lib/cropAspect'
import type { CropRect } from '@/stores/videoEditor'

const MIN = 0.1
const VW = 1920
const VH = 1080

/** Pixel-Seitenverhältnis eines Anteils-Rechtecks im 1920×1080-Video. */
function pxRatio(r: CropRect): number {
  return (r.width * VW) / (r.height * VH)
}

function inside(r: CropRect): void {
  const eps = 1e-9
  expect(r.x).toBeGreaterThanOrEqual(-eps)
  expect(r.y).toBeGreaterThanOrEqual(-eps)
  expect(r.x + r.width).toBeLessThanOrEqual(1 + eps)
  expect(r.y + r.height).toBeLessThanOrEqual(1 + eps)
  expect(r.width).toBeGreaterThanOrEqual(MIN - eps)
  expect(r.height).toBeGreaterThanOrEqual(MIN - eps)
}

describe('cropFractionRatio', () => {
  it('ist null für „Frei“ und bei unbekannter Auflösung', () => {
    expect(cropFractionRatio('free', VW, VH)).toBeNull()
    expect(cropFractionRatio('16:9', 0, 0)).toBeNull()
  })

  it('rechnet Pixel- in Anteilsverhältnis um', () => {
    expect(cropFractionRatio('16:9', VW, VH)).toBeCloseTo(1, 9)
    expect(cropFractionRatio('1:1', VW, VH)).toBeCloseTo(1080 / 1920, 9)
    expect(cropFractionRatio('9:16', 1080, 1920)).toBeCloseTo(1, 9)
  })

  it('enthält „Frei“ und die gängigen Social-Media-Formate', () => {
    const ids = CROP_ASPECT_PRESETS.map((p) => p.id)
    expect(ids[0]).toBe('free')
    for (const id of ['16:9', '9:16', '1:1', '4:5', '2:3', '4:3'] as const) {
      expect(ids).toContain(id)
    }
  })
})

describe('fitCropToRatio', () => {
  it('liefert den größten Ausschnitt mit exaktem Verhältnis, zentriert', () => {
    const r = fitCropToRatio(null, cropFractionRatio('9:16', VW, VH)!)
    expect(pxRatio(r)).toBeCloseTo(9 / 16, 9)
    expect(r.height).toBeCloseTo(1, 9)
    expect(r.x + r.width / 2).toBeCloseTo(0.5, 9)
    inside(r)
  })

  it('bleibt bei Mitte nahe am Rand im Bild', () => {
    const r = fitCropToRatio(
      { x: 0.85, y: 0, width: 0.15, height: 0.2 },
      cropFractionRatio('1:1', VW, VH)!,
    )
    expect(pxRatio(r)).toBeCloseTo(1, 9)
    inside(r)
  })
})

describe('resizeCropLocked', () => {
  const ratio = cropFractionRatio('1:1', VW, VH)!
  const start: CropRect = { x: 0.3, y: 0.3, width: 0.3 * ratio, height: 0.3 }
  const handles: CropHandle[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']

  it('hält bei allen Griffen das Verhältnis und bleibt im Bild', () => {
    const moves = [
      [0.05, 0.05],
      [-0.05, -0.05],
      [0.9, 0.9],
      [-0.9, -0.9],
      [0.2, -0.4],
    ]
    for (const h of handles) {
      for (const [dx, dy] of moves) {
        const r = resizeCropLocked(start, h, dx, dy, ratio, MIN)
        expect(pxRatio(r)).toBeCloseTo(1, 6)
        inside(r)
      }
    }
  })

  it('hält beim Ecken-Ziehen die gegenüberliegende Ecke fest', () => {
    const r = resizeCropLocked(start, 'se', 0.1, 0.1, ratio, MIN)
    expect(r.x).toBeCloseTo(start.x, 9)
    expect(r.y).toBeCloseTo(start.y, 9)
    expect(r.width).toBeGreaterThan(start.width)

    const l = resizeCropLocked(start, 'nw', 0.05, 0.05, ratio, MIN)
    expect(l.x + l.width).toBeCloseTo(start.x + start.width, 9)
    expect(l.y + l.height).toBeCloseTo(start.y + start.height, 9)
    expect(l.width).toBeLessThan(start.width)
  })

  it('wächst beim Kanten-Ziehen symmetrisch in der anderen Achse', () => {
    const r = resizeCropLocked(start, 'e', 0.05, 0, ratio, MIN)
    expect(r.x).toBeCloseTo(start.x, 9)
    expect(r.y + r.height / 2).toBeCloseTo(start.y + start.height / 2, 9)
  })

  it('begrenzt die Größe am Bildrand statt das Verhältnis zu brechen', () => {
    const r = resizeCropLocked(start, 'se', 5, 5, ratio, MIN)
    expect(r.y + r.height).toBeCloseTo(1, 9)
    expect(pxRatio(r)).toBeCloseTo(1, 6)
  })
})
