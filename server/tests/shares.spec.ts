import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import express from 'express'

// Der Ordner der geteilten Videos liegt im Test in einem eigenen Temp-Ordner.
const sharesDir = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR || '/tmp'}/shares-test-${process.pid}`
  process.env.SHARES_DIR = dir
  return dir
})

import { config } from '../src/config'
import { jobManager } from '../src/lib/jobs'
import {
  ShareStore,
  SharesFullError,
  cleanShareName,
  isShareToken,
  parseShareMeta,
  shareExt,
} from '../src/lib/shares'
import { cutRouter } from '../src/routes/cut'
import { sharesRouter } from '../src/routes/shares'

describe('ShareStore', () => {
  let dir = ''
  let src = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'shares-'))
    src = path.join(dir, 'quelle.mp4')
    await writeFile(src, 'videodaten')
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  it('speichert Video + Metadaten, übersteht einen Neustart, löscht samt Link', async () => {
    const lib = path.join(dir, 'lib')
    const a = new ShareStore(lib, 1000)
    const v = await a.add(src, 'Mein Film.mp4', 12.5)
    expect(v).toMatchObject({ name: 'Mein Film.mp4', ext: 'mp4', size: 10, duration: 12.5 })
    expect(isShareToken(v.token)).toBe(true)
    expect((await readdir(lib)).sort()).toEqual([`${v.id}.json`, `${v.id}.mp4`].sort())
    // Das Original bleibt beim Aufrufer.
    await expect(stat(src)).resolves.toBeTruthy()
    await writeFile(path.join(lib, 'kaputt.json'), '{')

    const b = new ShareStore(lib, 1000)
    await b.init()
    expect(b.list()).toEqual([v])
    expect(b.getByToken(v.token)).toEqual(v)
    expect(await b.remove(v.id)).toBe(true)
    expect(b.getByToken(v.token)).toBeUndefined()
    expect(await b.remove(v.id)).toBe(false)
    expect((await readdir(lib)).filter((n) => n.startsWith(v.id))).toEqual([])
  })

  it('vergibt je Video einen eigenen Schlüssel und meldet vollen Speicher', async () => {
    const a = new ShareStore(path.join(dir, 'voll'), 25)
    const one = await a.add(src, 'a.mp4', 1)
    const two = await a.add(src, 'a.mp4', 1)
    expect(one.token).not.toBe(two.token)
    await expect(a.add(src, 'c.mp4', 1)).rejects.toBeInstanceOf(SharesFullError)
  })

  it('bereinigt Namen, Endungen und Metadaten', () => {
    expect(shareExt('film.MOV')).toBe('mov')
    expect(shareExt('film.exe')).toBe('mp4')
    expect(cleanShareName('../a:b?.mov', 'mp4')).toBe('.. a b.mp4')
    expect(cleanShareName('', 'webm')).toBe('video.webm')
    expect(isShareToken('kurz')).toBe(false)
    expect(parseShareMeta({ id: '11111111-1111-4111-8111-111111111111', token: 'x' })).toBeNull()
    expect(
      parseShareMeta({
        id: '11111111-1111-4111-8111-111111111111',
        token: 'A'.repeat(32),
        ext: 'exe',
      }),
    ).toBeNull()
  })
})

describe('Routen /api/shares und /api/share', () => {
  let server: Server
  let base = ''
  const output = path.join(config.tmpDir, 'shares-test-out.mp4')
  const jobId = 'shares-test-job'

  beforeAll(async () => {
    await mkdir(config.tmpDir, { recursive: true })
    execFileSync('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25:duration=2'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', output],
    ])
    // Fertiger Export, der noch nicht abgeholt wurde.
    const job = jobManager.create({
      id: jobId,
      inputPath: '',
      ownsInput: false,
      outputPath: output,
      outputName: 'Mein Film.mp4',
    })
    job.state = 'done'
    const app = express()
    app.use('/api', sharesRouter)
    app.use('/api', cutRouter)
    server = app.listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  })

  afterAll(async () => {
    await new Promise((r) => server.close(r))
    await jobManager.remove(jobId)
    await rm(output, { force: true })
    await rm(sharesDir, { recursive: true, force: true })
  })

  const post = (body: unknown) =>
    fetch(`${base}/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('lehnt unbekannte Exporte und Links ab', async () => {
    expect((await post({ jobId: 'gibt-es-nicht' })).status).toBe(404)
    expect((await post({})).status).toBe(404)
    expect((await fetch(`${base}/share/${'A'.repeat(32)}`)).status).toBe(404)
    expect((await fetch(`${base}/share/kurz`)).status).toBe(404)
  })

  it('teilt einen Export: Link liefert das Video, Download bleibt, Löschen sperrt den Link', async () => {
    const res = await post({ jobId })
    expect(res.status).toBe(201)
    const { share } = (await res.json()) as {
      share: { id: string; token: string; name: string; duration: number; size: number }
    }
    expect(share.name).toBe('Mein Film.mp4')
    expect(share.duration).toBeCloseTo(2, 1)
    const size = (await stat(output)).size
    expect(share.size).toBe(size)

    const list = (await (await fetch(`${base}/shares`)).json()) as { shares: Array<{ id: string }> }
    expect(list.shares.map((s) => s.id)).toContain(share.id)

    const view = await fetch(`${base}/share/${share.token}/Mein%20Film.mp4`)
    expect(view.status).toBe(200)
    expect(view.headers.get('content-type')).toBe('video/mp4')
    expect(view.headers.get('content-disposition')).toBe('inline')
    expect(view.headers.get('x-robots-tag')).toContain('noindex')
    expect((await view.arrayBuffer()).byteLength).toBe(size)

    const part = await fetch(`${base}/share/${share.token}`, { headers: { Range: 'bytes=0-99' } })
    expect(part.status).toBe(206)
    expect((await part.arrayBuffer()).byteLength).toBe(100)

    const dl = await fetch(`${base}/share/${share.token}?download=1`)
    expect(dl.headers.get('content-disposition')).toContain('Mein Film.mp4')
    await dl.arrayBuffer()

    // Der Export lässt sich weiterhin herunterladen; das geteilte Video bleibt danach.
    const own = await fetch(`${base}/cut/${jobId}/download`)
    expect(own.status).toBe(200)
    await own.arrayBuffer()
    await new Promise((r) => setTimeout(r, 100))
    expect(jobManager.getOutput(jobId)).toBeUndefined()
    expect((await fetch(`${base}/share/${share.token}`)).status).toBe(200)
    expect((await post({ jobId })).status).toBe(404)

    expect((await fetch(`${base}/shares/${share.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await fetch(`${base}/share/${share.token}`)).status).toBe(404)
    expect(await readdir(sharesDir)).toEqual([])
  }, 30_000)
})
