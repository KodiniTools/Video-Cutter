import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import express from 'express'

// Alle dauerhaften Ordner liegen im Test in einem eigenen Temp-Ordner.
const base = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR || '/tmp'}/owner-test-${process.pid}`
  process.env.PROJECTS_DIR = `${dir}/projects`
  process.env.GALLERY_DIR = `${dir}/gallery`
  process.env.AUDIO_LIBRARY_DIR = `${dir}/audio`
  process.env.SHARES_DIR = `${dir}/shares`
  process.env.SNAPSHOTS_DIR = `${dir}/snapshots`
  process.env.TMP_DIR = `${dir}/tmp`
  process.env.LEGACY_CLAIM_CODE = 'ein-langer-geheimer-code'
  return dir
})

import { AiQuota } from '../src/lib/aiQuota'
import { config } from '../src/config'
import { audioLibrary } from '../src/lib/audioLibrary'
import { gallery } from '../src/lib/gallery'
import {
  OWNER_COOKIE,
  isOwnerId,
  newOwnerId,
  ownedBy,
  ownerMiddleware,
  readOwnerCookie,
} from '../src/lib/owner'
import { projectStore } from '../src/lib/projects'
import { shareStore } from '../src/lib/shares'
import { aiRouter } from '../src/routes/ai'
import { audioLibraryRouter } from '../src/routes/audioLibrary'
import { ownerRouter } from '../src/routes/owner'
import { projectsRouter } from '../src/routes/projects'
import { sharesRouter } from '../src/routes/shares'

describe('Kennung je Browser', () => {
  it('liest nur gültige Kennungen aus dem Cookie-Header', () => {
    const id = newOwnerId()
    expect(isOwnerId(id)).toBe(true)
    expect(readOwnerCookie(`a=1; ${OWNER_COOKIE}=${id}; b=2`)).toBe(id)
    expect(readOwnerCookie(`${OWNER_COOKIE}=zu-kurz`)).toBeUndefined()
    expect(readOwnerCookie(`${OWNER_COOKIE}x=${id}`)).toBeUndefined()
    expect(readOwnerCookie(undefined)).toBeUndefined()
  })

  it('ohne Kennung (Tests, Wartung) gilt keine Einschränkung, sonst nur der Besitzer', () => {
    expect(ownedBy({}, undefined)).toBe(true)
    expect(ownedBy({ owner: 'a' }, 'a')).toBe(true)
    expect(ownedBy({ owner: 'a' }, 'b')).toBe(false)
    // Alte Einträge ohne Besitzer sieht niemand, bis sie übernommen sind.
    expect(ownedBy({}, 'a')).toBe(false)
  })
})

describe('AiQuota', () => {
  it('begrenzt je Browser, je IP (dreifach) und insgesamt; neuer Tag setzt zurück', () => {
    let now = Date.UTC(2026, 0, 1, 12)
    const q = new AiQuota(2, 7, () => now)
    expect(q.take('a', '1.1.1.1')).toBe(true)
    expect(q.take('a', '1.1.1.1')).toBe(true)
    expect(q.take('a', '1.1.1.1')).toBe(false)
    // Neue Kennung, gleiche IP: bis zum Dreifachen.
    expect(q.take('b', '1.1.1.1', 2)).toBe(true)
    expect(q.take('c', '1.1.1.1', 2)).toBe(true)
    expect(q.take('d', '1.1.1.1')).toBe(false)
    // Andere IP: Gesamtgrenze 7 (6 verbraucht).
    expect(q.take('e', '2.2.2.2', 2)).toBe(false)
    expect(q.take('e', '2.2.2.2')).toBe(true)
    expect(q.take('f', '3.3.3.3')).toBe(false)
    now += 24 * 60 * 60 * 1000
    expect(q.take('a', '1.1.1.1')).toBe(true)
  })

  it('0 schaltet die Grenzen ab', () => {
    const q = new AiQuota(0, 0)
    for (let i = 0; i < 100; i++) expect(q.take('a', '1.1.1.1')).toBe(true)
  })
})

describe('Eigener Bereich: Routen', () => {
  let server: Server
  let url = ''
  const A = newOwnerId()
  const B = newOwnerId()
  const as = (owner: string) => ({ headers: { cookie: `${OWNER_COOKIE}=${owner}` } })
  const get = async (p: string, owner: string) => (await fetch(url + p, as(owner))).json()
  const ids: Record<string, string> = {}
  let legacyShare = ''

  beforeAll(async () => {
    const src = path.join(await mkdtemp(path.join(os.tmpdir(), 'owner-src-')), 'a.mp4')
    await writeFile(src, 'daten')
    ids.share = (await shareStore.add(src, 'A.mp4', 1, A)).id
    legacyShare = (await shareStore.add(src, 'Alt.mp4', 1)).id
    ids.audio = (await audioLibrary.add(src, 'A', 1, A)).id
    ids.image = (await gallery.add(Buffer.from('x'), 'image/png', 'p', 'm', A)).id
    ids.project = (
      await projectStore.save({ name: 'A', state: {}, media: [], assets: [] }, A)
    ).project.id
    await projectStore.save({ name: 'Alt', state: {}, media: [], assets: [] })

    const app = express()
    app.use('/api', ownerMiddleware)
    app.use('/api', ownerRouter, projectsRouter, sharesRouter, audioLibraryRouter, aiRouter)
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve)
    })
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  })
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(base, { recursive: true, force: true })
  })

  it('vergibt eine Kennung als HttpOnly-Cookie, aber nicht für geteilte Links', async () => {
    const res = await fetch(`${url}/shares`)
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(new RegExp(`^${OWNER_COOKIE}=[A-Za-z0-9_-]{32};`))
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    expect((await res.json()).shares).toEqual([])
    // Bekannte Kennung: kein neues Cookie.
    expect((await fetch(`${url}/shares`, as(A))).headers.get('set-cookie')).toBeNull()
    const open = await fetch(`${url}/share/${'x'.repeat(32)}`)
    expect(open.headers.get('set-cookie')).toBeNull()
  })

  it('Listen zeigen nur eigene Einträge (und keine Kennung)', async () => {
    const own = {
      shares: (await get('/shares', A)).shares,
      files: (await get('/audio-library', A)).files,
      images: (await get('/ai/gallery', A)).images,
      projects: (await get('/projects', A)).projects,
    }
    expect(own.shares.map((s: { id: string }) => s.id)).toEqual([ids.share])
    expect(own.files.map((s: { id: string }) => s.id)).toEqual([ids.audio])
    expect(own.images.map((s: { id: string }) => s.id)).toEqual([ids.image])
    expect(own.projects.map((s: { id: string }) => s.id)).toEqual([ids.project])
    expect(JSON.stringify(own)).not.toContain(A)

    expect((await get('/shares', B)).shares).toEqual([])
    expect((await get('/audio-library', B)).files).toEqual([])
    expect((await get('/ai/gallery', B)).images).toEqual([])
    expect((await get('/projects', B)).projects).toEqual([])
  })

  it('fremde Einträge lassen sich weder öffnen noch ändern oder löschen', async () => {
    const del = (p: string, owner: string) => fetch(url + p, { method: 'DELETE', ...as(owner) })
    for (const p of [
      `/shares/${ids.share}`,
      `/audio-library/${ids.audio}`,
      `/ai/gallery/${ids.image}`,
      `/projects/${ids.project}`,
    ]) {
      expect((await del(p, B)).status, p).toBe(404)
    }
    for (const p of [
      `/projects/${ids.project}`,
      `/audio-library/${ids.audio}/file`,
      `/ai/gallery/${ids.image}/file`,
    ]) {
      expect((await fetch(url + p, as(B))).status, p).toBe(404)
      expect((await fetch(url + p, as(A))).status, p).toBe(200)
    }
    const rename = (owner: string) =>
      fetch(`${url}/projects/${ids.project}/rename`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...as(owner).headers },
        body: JSON.stringify({ name: 'Neu' }),
      })
    expect((await rename(B)).status).toBe(404)
    expect((await rename(A)).status).toBe(200)
    // Überschreiben eines fremden Projekts per ID.
    const save = await fetch(`${url}/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...as(B).headers },
      body: JSON.stringify({ id: ids.project, name: 'Fremd', state: {}, media: [], assets: [] }),
    })
    expect(save.status).toBe(404)
    expect((await get(`/projects/${ids.project}`, A)).project.name).toBe('Neu')
  })

  it('der geteilte Link bleibt für alle abrufbar', async () => {
    const token = shareStore.get(ids.share)!.token
    expect((await fetch(`${url}/share/${token}`)).status).toBe(200)
  })

  it('alte Einträge ohne Besitzer: unsichtbar, bis ein Browser sie mit dem Code übernimmt', async () => {
    expect((await get('/shares', B)).shares).toEqual([])
    expect((await fetch(`${url}/owner/claim?code=falsch`, as(B))).status).toBe(404)
    expect((await fetch(`${url}/owner/claim`, as(B))).status).toBe(404)
    const res = await fetch(`${url}/owner/claim?code=ein-langer-geheimer-code`, as(B))
    expect(await res.json()).toEqual({ projects: 1, gallery: 0, audio: 0, shares: 1, snapshots: 0 })
    expect((await get('/shares', B)).shares.map((s: { id: string }) => s.id)).toEqual([legacyShare])
    expect((await get('/projects', B)).projects.map((p: { name: string }) => p.name)).toEqual([
      'Alt',
    ])
    // Zweiter Aufruf übernimmt nichts mehr; A behält seine Einträge.
    const again = await fetch(`${url}/owner/claim?code=ein-langer-geheimer-code`, as(A))
    expect(await again.json()).toEqual({
      projects: 0,
      gallery: 0,
      audio: 0,
      shares: 0,
      snapshots: 0,
    })
    expect((await get('/shares', A)).shares).toHaveLength(1)
  })

  it('OWNER_MODE=shared: jeder Browser sieht und bearbeitet alles, neue Einträge behalten ihren Besitzer', async () => {
    const shared = config as { sharedOwnerArea: boolean }
    shared.sharedOwnerArea = true
    try {
      const C = newOwnerId()
      expect(ownedBy({ owner: 'a' }, 'b')).toBe(true)
      expect(ownedBy({}, 'b')).toBe(true)
      const projects = (await get('/projects', C)).projects.map((p: { id: string }) => p.id)
      expect(projects).toHaveLength(2)
      expect(projects).toContain(ids.project)
      expect((await get('/shares', C)).shares).toHaveLength(2)
      expect((await get('/audio-library', C)).files).toHaveLength(1)
      expect((await get('/ai/gallery', C)).images).toHaveLength(1)
      expect((await fetch(`${url}/projects/${ids.project}`, as(C))).status).toBe(200)
    } finally {
      shared.sharedOwnerArea = false
    }
    // Wieder aus: getrennte Bereiche wie vorher.
    expect((await get('/projects', newOwnerId())).projects).toEqual([])
  })
})

describe('Meldungen an Besucher', () => {
  it('nennen keine Server-Einstellungen (Schlüsselnamen, .env, Deploy)', async () => {
    const { readdir, readFile } = await import('node:fs/promises')
    const root = path.resolve(__dirname, '../src')
    const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith('.ts'))
    const bad: string[] = []
    for (const f of files) {
      const text = await readFile(path.join(root, f), 'utf8')
      // Nur Zeichenketten in Fehlermeldungen (Error/ValidationError/error:), keine Kommentare.
      const re = /(?:Error\(\s*|error:\s*)(['`])((?:\\.|(?!\1)[\s\S])*?)\1/g
      for (const m of text.matchAll(re)) {
        if (/_API_KEY|\.env\b|deploy\.sh|WHISPER_MODEL|GEMINI_[A-Z_]+MODEL|pm2/.test(m[2]))
          bad.push(`${f}: ${m[2]}`)
      }
    }
    expect(bad).toEqual([])
  })
})
