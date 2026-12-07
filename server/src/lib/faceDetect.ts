import { FACE_CASCADE_BASE64 } from './faceCascade'

/**
 * Gesichter in einem Graustufenbild finden – ohne KI-Dienst und ohne native
 * Bibliothek. Verfahren „pico“ (Markuš u. a., „Object Detection with Pixel
 * Intensity Comparisons Organized in Decision Trees“): Ein Fenster wandert in
 * mehreren Größen über das Bild; eine Kaskade von Entscheidungsbäumen
 * vergleicht je Knoten zwei Pixel und verwirft das Fenster früh, sobald die
 * Summe der Blattwerte unter die Schwelle der Stufe fällt. Portierung von
 * pico.js (MIT-Lizenz, https://github.com/nenadmarkus/picojs).
 *
 * Erkennt Gesichter von vorn (leicht gedreht geht), keine Profile.
 */

/** Gefundenes Gesicht: Mitte und Kantenlänge in Pixeln, `score` = Sicherheit. */
export interface FaceBox {
  x: number
  y: number
  size: number
  score: number
}

interface Cascade {
  depth: number
  trees: number
  codes: Int8Array
  preds: Float32Array
  thresh: Float32Array
}

/** Kaskaden-Datei von pico entpacken. */
export function unpackCascade(bytes: Uint8Array): Cascade {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Die ersten 8 Bytes (Version, Lern-Daten) werden übersprungen.
  let p = 8
  const depth = view.getInt32(p, true)
  p += 4
  const trees = view.getInt32(p, true)
  p += 4
  if (!(depth > 0 && depth < 16 && trees > 0 && trees < 10000)) {
    throw new Error('Gesichts-Kaskade ist ungültig.')
  }
  const leaves = 1 << depth
  const codes = new Int8Array(trees * 4 * leaves)
  const preds = new Float32Array(trees * leaves)
  const thresh = new Float32Array(trees)
  for (let t = 0; t < trees; t++) {
    // Knoten 0 bleibt leer (die Wurzel hat Index 1).
    for (let i = 0; i < 4 * leaves - 4; i++) codes[t * 4 * leaves + 4 + i] = view.getInt8(p + i)
    p += 4 * leaves - 4
    for (let i = 0; i < leaves; i++) {
      preds[t * leaves + i] = view.getFloat32(p, true)
      p += 4
    }
    thresh[t] = view.getFloat32(p, true)
    p += 4
  }
  return { depth, trees, codes, preds, thresh }
}

let cascade: Cascade | undefined
function faceCascade(): Cascade {
  cascade ??= unpackCascade(Buffer.from(FACE_CASCADE_BASE64, 'base64'))
  return cascade
}

/** Bewertung eines Fensters (Mitte `r`/`c`, Größe `s`); ≤ 0 = kein Gesicht. */
function classify(
  k: Cascade,
  r: number,
  c: number,
  s: number,
  pixels: Uint8Array,
  width: number,
): number {
  const r256 = 256 * r
  const c256 = 256 * c
  const leaves = 1 << k.depth
  const { codes, preds, thresh } = k
  let root = 0
  let o = 0
  for (let i = 0; i < k.trees; i++) {
    let idx = 1
    for (let j = 0; j < k.depth; j++) {
      const n = root + 4 * idx
      const a = pixels[((r256 + codes[n] * s) >> 8) * width + ((c256 + codes[n + 1] * s) >> 8)]
      const b = pixels[((r256 + codes[n + 2] * s) >> 8) * width + ((c256 + codes[n + 3] * s) >> 8)]
      idx = 2 * idx + (a <= b ? 1 : 0)
    }
    o += preds[leaves * i + idx - leaves]
    if (o <= thresh[i]) return -1
    root += 4 * leaves
  }
  return o - thresh[k.trees - 1]
}

export interface DetectOptions {
  /** Kleinstes Gesicht in Pixeln. */
  minSize: number
  /** Größtes Gesicht in Pixeln. */
  maxSize: number
  /** Schritt des Fensters als Anteil seiner Größe. */
  shift?: number
  /** Faktor zwischen zwei Fenstergrößen. */
  scale?: number
  /** Ab dieser Summe der Treffer gilt eine Stelle als Gesicht. */
  minScore?: number
}

/** Überlappung zweier Fenster (Schnitt durch Vereinigung). */
function iou(a: FaceBox, b: FaceBox): number {
  const overY = Math.max(
    0,
    Math.min(a.y + a.size / 2, b.y + b.size / 2) - Math.max(a.y - a.size / 2, b.y - b.size / 2),
  )
  const overX = Math.max(
    0,
    Math.min(a.x + a.size / 2, b.x + b.size / 2) - Math.max(a.x - a.size / 2, b.x - b.size / 2),
  )
  return (overY * overX) / (a.size * a.size + b.size * b.size - overY * overX)
}

/**
 * Gesichter in einem Graustufenbild (`width` × `height`, ein Byte je Pixel),
 * nach Sicherheit sortiert. Überlappende Treffer werden zusammengefasst; ihre
 * Summe ist die Sicherheit (ein echtes Gesicht trifft in vielen Fenstern).
 */
export function detectFaces(
  pixels: Uint8Array,
  width: number,
  height: number,
  options: DetectOptions,
): FaceBox[] {
  const k = faceCascade()
  const shift = options.shift ?? 0.1
  const factor = options.scale ?? 1.1
  const minScore = options.minScore ?? 50
  const maxSize = Math.min(options.maxSize, width, height)
  const hits: FaceBox[] = []
  for (let size = options.minSize; size <= maxSize; size *= factor) {
    const step = Math.max(1, Math.floor(shift * size))
    const offset = Math.floor(size / 2 + 1)
    for (let r = offset; r <= height - offset; r += step) {
      for (let c = offset; c <= width - offset; c += step) {
        const q = classify(k, r, c, size, pixels, width)
        if (q > 0) hits.push({ x: c, y: r, size, score: q })
      }
    }
  }
  hits.sort((a, b) => b.score - a.score)
  const used = new Uint8Array(hits.length)
  const out: FaceBox[] = []
  for (let i = 0; i < hits.length; i++) {
    if (used[i]) continue
    let x = 0
    let y = 0
    let size = 0
    let score = 0
    let n = 0
    for (let j = i; j < hits.length; j++) {
      if (used[j] || iou(hits[i], hits[j]) <= 0.2) continue
      used[j] = 1
      x += hits[j].x
      y += hits[j].y
      size += hits[j].size
      score += hits[j].score
      n++
    }
    if (score >= minScore) out.push({ x: x / n, y: y / n, size: size / n, score })
  }
  return out.sort((a, b) => b.score - a.score)
}
