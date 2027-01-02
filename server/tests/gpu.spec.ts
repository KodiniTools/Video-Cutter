import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { config } from '../src/config'
import { buildGpuProbeArgs, detectGpuEncoder, gpuVideoArgs } from '../src/lib/gpu'
import { jobManager } from '../src/lib/jobs'

const at = (args: string[], key: string) => args[args.indexOf(key) + 1]

describe('Grafikkarte erkennen', () => {
  it('meldet den Encoder nur nach gelungenem Testlauf; „off“ prüft gar nicht', async () => {
    const run = vi.fn(() => Promise.resolve(true))
    expect(await detectGpuEncoder('auto', run)).toBe('h264_nvenc')
    expect(await detectGpuEncoder('auto', () => Promise.resolve(false))).toBeNull()
    run.mockClear()
    expect(await detectGpuEncoder(' OFF ', run)).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('testet mit denselben Schaltern wie der Export', () => {
    const video = gpuVideoArgs('h264_nvenc', 23)
    expect(at(video, '-c:v')).toBe('h264_nvenc')
    expect(at(video, '-cq')).toBe('23')
    expect(buildGpuProbeArgs('h264_nvenc').join(' ')).toContain(video.join(' '))
  })
})

describe('Export mit Grafikkarte: Rückfall auf den Prozessor', () => {
  const out = path.join(config.tmpDir, 'gpu-test-out.mp4')
  const source = ['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=1']
  const good = ['-y', '-loglevel', 'error', ...source, '-c:v', 'libx264', out]
  const bad = ['-y', '-loglevel', 'error', ...source, '-c:v', 'gibt-es-nicht', out]
  const create = (id: string) =>
    jobManager.create({ id, inputPath: '', ownsInput: false, outputPath: out, outputName: 'a.mp4' })

  beforeAll(() => mkdir(config.tmpDir, { recursive: true }))
  afterAll(() => rm(out, { force: true }))

  it('rendert mit dem Prozessor neu und sagt es', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await jobManager.run(create('gpu-1'), good, 1, undefined, bad)
    expect(jobManager.getSnapshot('gpu-1')).toMatchObject({ state: 'done', gpu: false })
    expect((await stat(out)).size).toBeGreaterThan(0)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    await jobManager.remove('gpu-1')
  })

  it('meldet Erfolg der Grafikkarte; ohne Wunsch fehlt die Angabe', async () => {
    await jobManager.run(create('gpu-2'), bad, 1, undefined, good)
    expect(jobManager.getSnapshot('gpu-2')).toMatchObject({ state: 'done', gpu: true })
    await jobManager.remove('gpu-2')
    await jobManager.run(create('gpu-3'), good, 1)
    expect(jobManager.getSnapshot('gpu-3')).not.toHaveProperty('gpu')
    await jobManager.remove('gpu-3')
  })

  it('fängt nach einem Abbruch nicht mit dem Prozessor von vorn an', async () => {
    const endless = ['-y', '-re', '-f', 'lavfi', '-i', 'testsrc=size=160x90', '-f', 'null', '-']
    const running = jobManager.run(create('gpu-4'), good, 1, undefined, endless)
    await jobManager.cancel('gpu-4')
    await running
    await expect(stat(out)).rejects.toThrow()
  })

  it('FFmpeg kennt alle Schalter (scheitert höchstens an Karte oder Treiber)', () => {
    const encoders = execFileSync(config.ffmpegPath, ['-hide_banner', '-encoders']).toString()
    if (!encoders.includes('h264_nvenc')) return
    let stderr = ''
    try {
      execFileSync(config.ffmpegPath, buildGpuProbeArgs('h264_nvenc'), { stdio: 'pipe' })
    } catch (e) {
      stderr = String((e as { stderr?: Buffer }).stderr)
    }
    expect(stderr).not.toMatch(/Unrecognized option|Undefined constant|Unable to parse|not found/i)
  })
})
