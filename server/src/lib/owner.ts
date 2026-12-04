import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { config } from '../config'

/**
 * Eigener Bereich je Browser: Projekte, Galerie, Ton-Ordner und geteilte Videos
 * gehören dem Browser, der sie angelegt hat. Ohne Anmeldung: Der Server vergibt
 * eine zufällige Kennung als Cookie (nicht per Skript lesbar) und speichert sie
 * an jedem Eintrag. Listen zeigen nur eigene Einträge; fremde Einträge lassen
 * sich weder öffnen noch ändern oder löschen.
 *
 * Wer die Cookies löscht, verliert den Zugriff auf seine Einträge (es gibt kein
 * Konto, über das sie sich wiederfinden ließen).
 */
export const OWNER_COOKIE = 'vc_owner'

const OWNER_RE = /^[A-Za-z0-9_-]{32}$/
/** 400 Tage: mehr lassen Browser nicht zu. */
const MAX_AGE_SEC = 400 * 24 * 60 * 60

export function isOwnerId(v: unknown): v is string {
  return typeof v === 'string' && OWNER_RE.test(v)
}

export function newOwnerId(): string {
  return randomBytes(24).toString('base64url')
}

/** Kennung aus dem Cookie-Header (ohne zusätzliche Abhängigkeit). */
export function readOwnerCookie(header: string | undefined): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0 || part.slice(0, eq).trim() !== OWNER_COOKIE) continue
    const value = part.slice(eq + 1).trim()
    if (isOwnerId(value)) return value
  }
  return undefined
}

type WithOwner = Request & { owner?: string }

function setCookie(req: Request, res: Response, id: string): void {
  res.cookie(OWNER_COOKIE, id, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    path: config.ownerCookiePath,
    maxAge: MAX_AGE_SEC * 1000,
  })
}

/**
 * Liest die Kennung oder vergibt eine neue. Geteilte Links (`/share/…`) sind
 * öffentlich und bekommen kein Cookie.
 */
export function ownerMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.path.startsWith('/share/')) {
    next()
    return
  }
  let id = readOwnerCookie(req.headers.cookie)
  if (!id) {
    id = newOwnerId()
    setCookie(req, res, id)
  } else if (req.path === '/health') {
    // Beim Öffnen der App die Laufzeit verlängern.
    setCookie(req, res, id)
  }
  ;(req as WithOwner).owner = id
  next()
}

/**
 * Kennung der Anfrage. `undefined` nur, wenn die Middleware nicht eingebunden
 * ist (einzelne Router in Tests) – dann gilt keine Einschränkung.
 */
export function ownerOf(req: Request): string | undefined {
  return (req as WithOwner).owner
}

/**
 * Gehört der Eintrag zu dieser Kennung? Ohne Kennung (Tests, Wartung) und im
 * gemeinsamen Bereich (`OWNER_MODE=shared`) immer.
 */
export function ownedBy(item: { owner?: string }, owner: string | undefined): boolean {
  return owner === undefined || config.sharedOwnerArea || item.owner === owner
}

/** Vergleich ohne Zeitunterschiede (Übernahme-Code). */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
