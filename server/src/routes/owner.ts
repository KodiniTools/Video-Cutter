import { Router, type NextFunction, type Request, type Response } from 'express'
import { config } from '../config'
import { audioLibrary } from '../lib/audioLibrary'
import { gallery } from '../lib/gallery'
import { ownerOf, sameSecret } from '../lib/owner'
import { projectStore } from '../lib/projects'
import { shareStore } from '../lib/shares'
import { snapshotLibrary } from '../lib/snapshots'

/** Kürzer wäre der Code zu leicht zu erraten. */
export const MIN_CLAIM_CODE_LENGTH = 16

export const ownerRouter = Router()

/**
 * GET /api/owner/claim?code=… -> { projects, gallery, audio, shares, snapshots }
 *
 * Übernimmt alle alten Einträge ohne Besitzer (angelegt, bevor es den eigenen
 * Bereich je Browser gab) für den aufrufenden Browser. Nur aktiv, wenn auf dem
 * Server LEGACY_CLAIM_CODE gesetzt ist; nach der Übernahme den Code wieder
 * entfernen. Bewusst GET: Die Adresse wird einmal im Browser geöffnet, damit
 * dessen Kennung gilt.
 */
ownerRouter.get('/owner/claim', (req: Request, res: Response, next: NextFunction) => {
  const expected = config.legacyClaimCode
  const code = typeof req.query.code === 'string' ? req.query.code : ''
  const owner = ownerOf(req)
  if (expected.length < MIN_CLAIM_CODE_LENGTH || !owner || !sameSecret(code, expected)) {
    res.status(404).json({ error: 'Nicht gefunden.' })
    return
  }
  void (async () => {
    const [projects, galleryCount, audio, shares, snapshots] = [
      await projectStore.adoptUnowned(owner),
      await gallery.adoptUnowned(owner),
      await audioLibrary.adoptUnowned(owner),
      await shareStore.adoptUnowned(owner),
      await snapshotLibrary.adoptUnowned(owner),
    ]
    res.setHeader('Cache-Control', 'no-store')
    res.json({ projects, gallery: galleryCount, audio, shares, snapshots })
  })().catch(next)
})
