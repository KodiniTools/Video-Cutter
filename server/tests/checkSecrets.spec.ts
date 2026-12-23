import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// @ts-expect-error reines JS-Skript im Repo-Wurzelordner (ohne Typen)
import { findSecrets, isEnvFile } from '../../scripts/check-secrets.mjs'

const script = path.resolve(__dirname, '../../scripts/check-secrets.mjs')

describe('Sperre gegen .env und API-Schlüssel', () => {
  it('erkennt .env-Dateien, lässt Vorlagen durch', () => {
    expect(isEnvFile('.env')).toBe(true)
    expect(isEnvFile('server/.env')).toBe(true)
    expect(isEnvFile('server/.env.production')).toBe(true)
    expect(isEnvFile('server/.env.example')).toBe(false)
    expect(isEnvFile('src/env.d.ts')).toBe(false)
  })

  it('findet echte Schlüssel, aber keine Platzhalter oder Test-Werte', () => {
    const fake = 'sk-ant-api03-' + 'A1b2C3d4E5f6G7h8I9j0K1l2'
    const diff = [
      '+++ b/server/notes.txt',
      `+key ${fake}`,
      '+++ b/server/.env.example',
      '+# ANTHROPIC_API_KEY=sk-ant-...',
      '+GEMINI_API_KEY=...',
      '+++ b/server/tests/x.spec.ts',
      "+    process.env.GEMINI_API_KEY = 'test-key'",
      '+++ b/deploy.sh',
      '+ELEVENLABS_API_KEY=abcdefghijklmnop1234',
    ].join('\n')
    expect(findSecrets(diff)).toEqual([
      { file: 'server/notes.txt', name: 'Anthropic-Schlüssel' },
      { file: 'deploy.sh', name: 'Schlüssel-Zeile wie in .env' },
    ])
  })

  it('bricht einen Commit mit `git add -f .env` ab und lässt saubere durch', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vc-secrets-'))
    const run = (cmd: string, args: string[]) =>
      execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
    try {
      run('git', ['init', '-q'])
      writeFileSync(path.join(dir, '.gitignore'), '.env\n')
      writeFileSync(path.join(dir, 'a.txt'), 'hallo\n')
      run('git', ['add', '.gitignore', 'a.txt'])
      expect(() => run('node', [script])).not.toThrow()
      writeFileSync(path.join(dir, '.env'), 'ANTHROPIC_API_KEY=geheim\n')
      run('git', ['add', '-f', '.env'])
      let err = ''
      try {
        run('node', [script])
      } catch (e) {
        err = String((e as { stderr?: string }).stderr)
      }
      expect(err).toContain('.env: .env-Dateien gehören nie ins Repository.')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
