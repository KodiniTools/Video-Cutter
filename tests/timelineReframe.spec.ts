import { afterEach, describe, expect, it, vi } from 'vitest'
import { FACES_UNSUPPORTED, fetchFaces, parseFaceTrack, type FaceTrack } from '@/lib/facesApi'
import { MAX_CROP_KEYS, normalizeCrop, type ClipCrop } from '@/timeline/model'
import { reframeCrop, reframeWindow } from '@/timeline/reframe'

const s = (seconds: number) => Math.round(seconds * 1_000_000)
const LANDSCAPE = { width: 1920, height: 1080 }
const PORTRAIT = { width: 1080, height: 1920 }
const clip = (from: number, to: number, speed = 1) => ({
  sourceIn: s(from),
  duration: s((to - from) / speed),
  speed,
})
/** Gesichter im Halbsekunden-Raster; `x(t)` gibt die Mitte oder `null` (kein Gesicht). */
function track(seconds: number, x: (t: number) => number | null, y = 0.4): FaceTrack {
  const faces = []
  for (let i = 0; i <= seconds * 2; i++) {
    const cx = x(i / 2)
    if (cx !== null) faces.push({ t: i / 2, x: cx, y, size: 0.3 })
  }
  return { step: 0.5, duration: seconds, faces }
}
const cropOf = (r: ReturnType<typeof reframeCrop>): ClipCrop => {
  if (r.kind !== 'ok') throw new Error(r.kind)
  return r.crop
}
/** Lage des Ausschnitts zur Quellzeit (wie der Server: gerade Stücke, außen gehalten). */
function xAt(crop: ClipCrop, sec: number): number {
  const keys = crop.keys
  if (!keys) return crop.x
  const t = s(sec)
  if (t <= keys[0].at) return keys[0].x
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i].at) {
      const f = (t - keys[i - 1].at) / (keys[i].at - keys[i - 1].at)
      return keys[i - 1].x + (keys[i].x - keys[i - 1].x) * f
    }
  }
  return keys[keys.length - 1].x
}

describe('Gesicht mitführen: Ausschnitt', () => {
  it('Größe des Ausschnitts füllt das Projektformat', () => {
    expect(reframeWindow(LANDSCAPE, PORTRAIT)).toEqual({ width: 0.3164, height: 1 })
    expect(reframeWindow(PORTRAIT, LANDSCAPE)).toEqual({ width: 1, height: 0.3164 })
    expect(reframeWindow(LANDSCAPE, { width: 1080, height: 1080 })).toEqual({
      width: 0.5625,
      height: 1,
    })
    expect(reframeWindow(LANDSCAPE, { width: 1280, height: 720 })).toBeNull()
  })

  it('ruhiges Gesicht: fester Ausschnitt um das Gesicht, ohne Punkte', () => {
    // Kleines Zittern bleibt in der Ruhezone.
    const r = reframeCrop(
      track(6, (t) => 0.7 + (t % 1 === 0 ? 0.01 : -0.01)),
      clip(0, 6),
      LANDSCAPE,
      PORTRAIT,
    )
    const crop = cropOf(r)
    expect(crop.keys).toBeUndefined()
    expect(crop.width).toBe(0.3164)
    expect(crop.height).toBe(1)
    expect(crop.x + crop.width / 2).toBeCloseTo(0.71, 2)
    expect(r).toMatchObject({ total: 13, seen: 13 })
  })

  it('wanderndes Gesicht: Der Ausschnitt fährt nach und bleibt im Bild', () => {
    const face = (t: number) => (t < 3 ? 0.3 : t < 5 ? 0.3 + (t - 3) * 0.2 : 0.7)
    const crop = cropOf(reframeCrop(track(8, face), clip(0, 8), LANDSCAPE, PORTRAIT))
    expect(crop.keys!.length).toBeGreaterThan(1)
    expect(crop.keys!.length).toBeLessThan(12)
    expect(xAt(crop, 1) + crop.width / 2).toBeCloseTo(0.3, 2)
    expect(xAt(crop, 7) + crop.width / 2).toBeCloseTo(0.7, 1)
    // Das Gesicht bleibt die ganze Zeit im Ausschnitt.
    for (let t = 0; t <= 8; t += 0.25) {
      const x = xAt(crop, t)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x + crop.width).toBeLessThanOrEqual(1.0001)
      expect(face(t)).toBeGreaterThan(x + 0.02)
      expect(face(t)).toBeLessThan(x + crop.width - 0.02)
    }
    // Zeiten ganzzahlig und aufsteigend; die feste Lage ist die des ersten Punkts.
    expect(
      crop.keys!.every((k, i, a) => Number.isInteger(k.at) && (i === 0 || k.at > a[i - 1].at)),
    ).toBe(true)
    expect(crop.x).toBe(crop.keys![0].x)
  })

  it('Gesicht am Rand: Der Ausschnitt endet am Bildrand', () => {
    const crop = cropOf(
      reframeCrop(
        track(4, () => 0.05),
        clip(0, 4),
        LANDSCAPE,
        PORTRAIT,
      ),
    )
    expect(crop.x).toBe(0)
  })

  it('ein einzelner Ausreißer bewegt die Kamera nicht', () => {
    const crop = cropOf(
      reframeCrop(
        track(6, (t) => (t === 3 ? 0.2 : 0.6)),
        clip(0, 6),
        LANDSCAPE,
        PORTRAIT,
      ),
    )
    expect(crop.keys).toBeUndefined()
  })

  it('Sprung zu einer anderen Stelle: harter Wechsel statt langer Fahrt', () => {
    const crop = cropOf(
      reframeCrop(
        track(8, (t) => (t < 4 ? 0.2 : 0.8)),
        clip(0, 8),
        LANDSCAPE,
        PORTRAIT,
      ),
    )
    expect(crop.keys).toHaveLength(2)
    expect(crop.keys![1].at - crop.keys![0].at).toBe(s(0.04))
    expect(xAt(crop, 3.9) + crop.width / 2).toBeCloseTo(0.2, 2)
    expect(xAt(crop, 4) + crop.width / 2).toBeCloseTo(0.8, 2)
  })

  it('ohne Gesicht bleibt der Ausschnitt an der letzten Stelle', () => {
    const face = (t: number) => (t < 2 ? 0.3 : t < 5 ? null : 0.3)
    const r = reframeCrop(track(8, face), clip(0, 8), LANDSCAPE, PORTRAIT)
    expect(cropOf(r).keys).toBeUndefined()
    expect(r).toMatchObject({ total: 17, seen: 11 })
  })

  it('nur der Teil der Quelle zählt, den der Clip zeigt (auch mit Tempo)', () => {
    const face = (t: number) => (t < 10 ? 0.3 : 0.7)
    const early = cropOf(reframeCrop(track(20, face), clip(2, 6), LANDSCAPE, PORTRAIT))
    expect(early.keys).toBeUndefined()
    expect(early.x + early.width / 2).toBeCloseTo(0.3, 2)
    const fast = cropOf(reframeCrop(track(20, face), clip(8, 12, 2), LANDSCAPE, PORTRAIT))
    expect(fast.keys!.length).toBeGreaterThan(1)
    expect(fast.keys![0].at).toBeGreaterThanOrEqual(s(7))
    expect(fast.keys![fast.keys!.length - 1].at).toBeLessThanOrEqual(s(13))
  })

  it('Hochkant-Video im Querformat: Ausschnitt wandert senkrecht, Gesicht im oberen Teil', () => {
    const crop = cropOf(
      reframeCrop(
        track(4, () => 0.5, 0.5),
        clip(0, 4),
        PORTRAIT,
        LANDSCAPE,
      ),
    )
    expect(crop).toMatchObject({ x: 0, width: 1, height: 0.3164 })
    expect(crop.y).toBeCloseTo(0.5 - 0.4 * 0.3164, 3)
  })

  it('meldet: kein Gesicht, Format passt schon, Größe unbekannt', () => {
    const none = track(4, () => null)
    expect(reframeCrop(none, clip(0, 4), LANDSCAPE, PORTRAIT)).toEqual({ kind: 'no-faces' })
    // Gesichter nur außerhalb des Clips zählen nicht.
    expect(
      reframeCrop(
        track(20, (t) => (t > 15 ? 0.5 : null)),
        clip(0, 4),
        LANDSCAPE,
        PORTRAIT,
      ),
    ).toEqual({ kind: 'no-faces' })
    expect(
      reframeCrop(
        track(4, () => 0.5),
        clip(0, 4),
        LANDSCAPE,
        LANDSCAPE,
      ),
    ).toEqual({
      kind: 'fits',
    })
    expect(
      reframeCrop(
        track(4, () => 0.5),
        clip(0, 4),
        { width: 0, height: 0 },
        PORTRAIT,
      ),
    ).toEqual({
      kind: 'no-size',
    })
  })

  it('lange Aufnahme: bleibt unter der erlaubten Zahl von Punkten', () => {
    // Alle 20 s wechselt die Person ein Stück die Seite.
    const calm = (t: number) => (Math.floor(t / 20) % 2 === 0 ? 0.4 : 0.55)
    const crop = cropOf(reframeCrop(track(1200, calm), clip(0, 1200), LANDSCAPE, PORTRAIT))
    expect(crop.keys!.length).toBeGreaterThan(50)
    expect(crop.keys!.length).toBeLessThanOrEqual(MAX_CROP_KEYS)
    // Ständige Bewegung über 20 min: Die Ruhezone wächst, bis die Punkte reichen.
    const wild = (t: number) => 0.5 + 0.3 * Math.sin(t * 1.7) * Math.cos(t * 0.31)
    const r = cropOf(reframeCrop(track(1200, wild), clip(0, 1200), LANDSCAPE, PORTRAIT))
    expect(r.keys?.length ?? 0).toBeLessThanOrEqual(MAX_CROP_KEYS)
  })
})

describe('Zuschnitt mit Punkten', () => {
  const base = { x: 0.9, y: 0, width: 0.5, height: 1 }
  it('behält gültige Punkte, begrenzt die Lage und nimmt die des ersten', () => {
    expect(
      normalizeCrop({
        ...base,
        keys: [
          { at: 0, x: 0.1, y: 0 },
          { at: 1000.4, x: 0.9, y: 0.3 },
          { at: 500, x: 0.2, y: 0 },
        ],
      }),
    ).toEqual({
      x: 0.1,
      y: 0,
      width: 0.5,
      height: 1,
      keys: [
        { at: 0, x: 0.1, y: 0 },
        { at: 1000, x: 0.5, y: 0 },
      ],
    })
  })
  it('ohne Bewegung oder mit zu wenigen Punkten bleibt der feste Ausschnitt', () => {
    const still = [
      { at: 0, x: 0.2, y: 0 },
      { at: 10, x: 0.2, y: 0 },
    ]
    expect(normalizeCrop({ ...base, keys: still })).toEqual({ ...base, x: 0.5 })
    expect(normalizeCrop({ ...base, keys: [still[0]] })).toEqual({ ...base, x: 0.5 })
  })
})

describe('Gesichter vom Server', () => {
  afterEach(() => vi.unstubAllGlobals())
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('verwirft Unbrauchbares', () => {
    expect(
      parseFaceTrack({
        step: 0.5,
        duration: 3,
        faces: [
          { t: 0, x: 0.5, y: 0.4, size: 0.2 },
          { t: 0 },
          { t: 1, x: 2, y: 0.4, size: 0.2 },
          null,
        ],
      }),
    ).toEqual({
      step: 0.5,
      duration: 3,
      faces: [
        { t: 0, x: 0.5, y: 0.4, size: 0.2 },
        { t: 1, x: 1, y: 0.4, size: 0.2 },
      ],
    })
    expect(parseFaceTrack(null)).toEqual({ step: 0.5, duration: 0, faces: [] })
  })

  it('fragt erneut, solange der Server rechnet', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(202, { working: true }))
      .mockResolvedValueOnce(json(200, { step: 0.5, duration: 1, faces: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchFaces('m1', undefined, 1)).resolves.toEqual({
      step: 0.5,
      duration: 1,
      faces: [],
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/media/m1/faces')
  })

  it('altes Backend und Abbruch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(404, { error: 'Nicht gefunden.' })))
    await expect(fetchFaces('m1')).rejects.toThrow(FACES_UNSUPPORTED)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json(202, { working: true })))
    const abort = new AbortController()
    const pending = fetchFaces('m1', abort.signal, 10_000)
    setTimeout(() => abort.abort(), 5)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
