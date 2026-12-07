import { describe, expect, it } from 'vitest'
import { detectFaces } from '../src/lib/faceDetect'
import {
  FACE_FPS,
  FACE_FRAME_SIZE,
  FaceReducer,
  buildFaceArgs,
  faceFrameSize,
  parseFaceTrack,
  pickFace,
} from '../src/lib/faceTrack'

describe('Gesichter: Hilfen', () => {
  it('Analyse-Bild: längere Seite fest, Seiten gerade', () => {
    expect(faceFrameSize(1920, 1080)).toEqual({ w: FACE_FRAME_SIZE, h: 270 })
    expect(faceFrameSize(1080, 1920)).toEqual({ w: 270, h: FACE_FRAME_SIZE })
    expect(faceFrameSize(0, 100)).toEqual({ w: 0, h: 0 })
  })

  it('FFmpeg liefert graue Rohbilder in fester Rate', () => {
    const args = buildFaceArgs('/m/a.mp4', 480, 270)
    expect(args).toContain(`fps=${FACE_FPS},scale=480:270,format=gray`)
    expect(args.slice(-3)).toEqual(['-f', 'rawvideo', 'pipe:1'])
  })

  it('wählt das größte sichere Gesicht, bleibt aber beim bisherigen in der Nähe', () => {
    const small = { x: 100, y: 100, size: 40, score: 20 }
    const big = { x: 380, y: 120, size: 60, score: 20 }
    expect(pickFace([small, big], 480, 270, undefined)).toBe(big)
    const prev = { t: 0, x: 100 / 480, y: 100 / 270, size: 0.15 }
    expect(pickFace([small, big], 480, 270, prev)).toBe(small)
    expect(pickFace([], 480, 270, prev)).toBeUndefined()
  })

  it('ein leeres Bild enthält kein Gesicht', () => {
    const blank = new Uint8Array(160 * 120).fill(128)
    expect(detectFaces(blank, 160, 120, { minSize: 20, maxSize: 120, minScore: 8 })).toEqual([])
  })

  it('zählt Bilder auch über Stückgrenzen hinweg', () => {
    const r = new FaceReducer(64, 48)
    const frame = Buffer.alloc(64 * 48, 128)
    r.push(frame.subarray(0, 1000))
    r.push(Buffer.concat([frame.subarray(1000), frame, frame.subarray(0, 10)]))
    expect(r.finish()).toEqual({ step: 1 / FACE_FPS, duration: 2 / FACE_FPS, faces: [] })
  })

  it('prüft gespeicherte Ergebnisse', () => {
    const ok = { step: 0.5, duration: 2, faces: [{ t: 0.5, x: 0.4, y: 0.3, size: 0.2, z: 1 }] }
    expect(parseFaceTrack(ok)).toEqual({
      step: 0.5,
      duration: 2,
      faces: [{ t: 0.5, x: 0.4, y: 0.3, size: 0.2 }],
    })
    expect(parseFaceTrack({ ...ok, step: 0 })).toBeNull()
    expect(parseFaceTrack({ ...ok, faces: [{ t: 'x' }] })).toBeNull()
    expect(parseFaceTrack(null)).toBeNull()
  })
})
