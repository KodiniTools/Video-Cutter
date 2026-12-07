import { describe, expect, it } from 'vitest'
import { SCROLL_MARGIN, scrollTopFor } from '@/lib/scrollIntoContainer'

describe('scrollTopFor', () => {
  it('lässt einen ganz sichtbaren Bereich in Ruhe', () => {
    expect(scrollTopFor(100, 600, 20, 300)).toBeNull()
    expect(scrollTopFor(0, 600, 0, 600)).toBeNull()
  })

  it('prüft die Sichtbarkeit ab visibleFrom (Überschrift darf fehlen)', () => {
    expect(scrollTopFor(100, 600, -80, 300, 20)).toBeNull()
  })

  it('holt einen Bereich weiter unten mit der Oberkante nach oben', () => {
    expect(scrollTopFor(100, 600, 500, 700)).toBe(100 + 500 - SCROLL_MARGIN)
  })

  it('holt einen Bereich weiter oben zurück', () => {
    expect(scrollTopFor(400, 600, -150, 50)).toBe(400 - 150 - SCROLL_MARGIN)
  })

  it('geht nie unter 0', () => {
    expect(scrollTopFor(2, 600, -100, 50)).toBe(0)
  })
})
