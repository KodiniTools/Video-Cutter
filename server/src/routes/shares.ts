import express, { Router, type NextFunction, type Request, type Response } from 'express'
import { jobManager } from '../lib/jobs'
import { probeMedia } from '../lib/probe'
import { ownerOf } from '../lib/owner'
import {
  SHARE_MIME,
  SharesFullError,
  isShareId,
  isShareToken,
  shareStore,
  type SharedVideo,
} from '../lib/shares'

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res, next).catch(next)

function view(v: SharedVideo): Omit<SharedVideo, 'ext'> {
  return {
    id: v.id,
    token: v.token,
    name: v.name,
    createdAt: v.createdAt,
    size: v.size,
    duration: v.duration,
  }
}

export const sharesRouter = Router()

/**
 * Geteilte Videos.
 *
 * Verwaltung (hinter dem Zugangsschutz der App):
 * - GET    /api/shares            -> { shares, totalBytes, maxBytes }
 * - POST   /api/shares { jobId }  -> 201 { share }
 *          Übernimmt das fertige, noch nicht abgeholte Ergebnis eines Exports.
 *          Der Export bleibt danach weiter zum Herunterladen bereit.
 * - DELETE /api/shares/:id        -> Video löschen, Link wird ungültig
 *
 * Öffentlich (im Nginx vom Zugangsschutz ausgenommen, siehe
 * deploy/nginx-video-cutter-api.conf):
 * - GET /api/share/:token[/:name][?download=1] -> Video (mit Range, zum Ansehen)
 */
sharesRouter.get(
  '/shares',
  asyncHandler(async (req, res) => {
    await shareStore.init()
    res.json({
      shares: shareStore.list(ownerOf(req)).map(view),
      totalBytes: shareStore.totalBytes,
      maxBytes: shareStore.maxBytes,
    })
  }),
)

sharesRouter.post(
  '/shares',
  express.json({ limit: '10kb' }),
  asyncHandler(async (req, res) => {
    const jobId = (req.body as { jobId?: unknown } | undefined)?.jobId
    const out = typeof jobId === 'string' ? jobManager.getOutput(jobId) : undefined
    if (!out) {
      res.status(404).json({
        error:
          'Das Ergebnis liegt nicht mehr auf dem Server (schon heruntergeladen?). Bitte neu exportieren.',
      })
      return
    }
    try {
      const info = await probeMedia(out.path).catch(() => null)
      const share = await shareStore.add(out.path, out.name, info?.duration ?? 0, ownerOf(req))
      res.status(201).json({ share: view(share) })
    } catch (err) {
      if (err instanceof SharesFullError) {
        res.status(507).json({ error: err.message })
        return
      }
      throw err
    }
  }),
)

sharesRouter.delete(
  '/shares/:id',
  asyncHandler(async (req, res) => {
    const id = req.params.id
    const ok = isShareId(id) && (await shareStore.remove(id, ownerOf(req)))
    res.status(ok ? 200 : 404).json({ deleted: ok })
  }),
)

sharesRouter.get(
  ['/share/:token', '/share/:token/:name'],
  asyncHandler(async (req, res) => {
    await shareStore.init()
    const token = req.params.token
    const video = isShareToken(token) ? shareStore.getByToken(token) : undefined
    if (!video) {
      res.status(404).type('text/plain; charset=utf-8').send('Dieser Link ist nicht (mehr) gültig.')
      return
    }
    res.setHeader('Content-Type', SHARE_MIME[video.ext] ?? 'video/mp4')
    // Geheime Links gehören nicht in Suchmaschinen oder fremde Zwischenspeicher.
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.setHeader('Cache-Control', 'private, max-age=3600')
    if (req.query.download === '1') res.attachment(video.name)
    else res.setHeader('Content-Disposition', 'inline')
    // Der Standardordner liegt unter ~/.video-cutter (Punkt-Ordner).
    res.sendFile(shareStore.filePath(video), { dotfiles: 'allow' }, (err) => {
      if (err && !res.headersSent) res.status(404).end()
    })
  }),
)
