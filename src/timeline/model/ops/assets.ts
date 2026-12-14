/**
 * Medien des Dokuments (Verweise auf hochgeladene Dateien).
 */
import { type AssetRef, type OpResult, type TimelineDoc } from '../types'
import { fail, ok } from './core'

/** Medium anmelden bzw. dessen Metadaten aktualisieren. */
export function putAsset(doc: TimelineDoc, asset: AssetRef): TimelineDoc {
  return { ...doc, assets: { ...doc.assets, [asset.id]: asset } }
}

/**
 * Wird das Medium von einem Clip verwendet? Bilder der Medienliste nennen
 * Bild-Clips (Grafiken der Art `image`) in `data.image`.
 */
export function assetInUse(doc: TimelineDoc, assetId: string): boolean {
  return doc.tracks.some((t) =>
    t.clips.some(
      (c) =>
        ('asset' in c && c.asset === assetId) ||
        (c.kind === 'graphic' && c.data.kind === 'image' && c.data.image === assetId),
    ),
  )
}

/**
 * Alle Medien, die gerade ein Clip verwendet (gleiche Regel wie `assetInUse`).
 * Für die Markierung „in der Timeline“ in der Medienliste.
 */
export function usedAssetIds(doc: TimelineDoc): Set<string> {
  const ids = new Set<string>()
  for (const t of doc.tracks)
    for (const c of t.clips) {
      if ('asset' in c && c.asset) ids.add(c.asset)
      if (c.kind === 'graphic' && c.data.kind === 'image' && typeof c.data.image === 'string')
        ids.add(c.data.image)
    }
  return ids
}

/** Medium abmelden; abgelehnt, solange ein Clip es verwendet. */
export function removeAsset(doc: TimelineDoc, assetId: string): OpResult {
  if (!doc.assets[assetId]) return fail('asset-not-found')
  if (assetInUse(doc, assetId)) return fail('asset-in-use')
  const assets = { ...doc.assets }
  delete assets[assetId]
  return ok({ ...doc, assets })
}
