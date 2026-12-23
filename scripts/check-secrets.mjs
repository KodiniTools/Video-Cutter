#!/usr/bin/env node
/**
 * Sperre vor jedem Commit (über .githooks/pre-commit): weist Commits ab, die
 * eine .env-Datei enthalten oder in neuen Zeilen nach einem echten
 * API-Schlüssel aussehen. Das gilt auch für `git add -f .env`.
 * Bewusst umgehen (nur wenn sicher kein Geheimnis drin ist): `git commit --no-verify`.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** Erlaubte Vorlagen ohne echte Werte. */
const TEMPLATE_NAMES = new Set(['.env.example', '.env.sample', '.env.template'])

/** true für `.env`, `.env.local`, `.env.production` … in jedem Ordner. */
export function isEnvFile(file) {
  const base = path.posix.basename(file.replaceAll('\\', '/'))
  return /^\.env(\..+)?$/.test(base) && !TEMPLATE_NAMES.has(base)
}

/** Muster echter Schlüssel (Platzhalter wie `sk-ant-...` treffen nicht). */
export const SECRET_PATTERNS = [
  { name: 'Anthropic-Schlüssel', re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'Google/Gemini-Schlüssel', re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'ElevenLabs-Schlüssel', re: /\bsk_[a-f0-9]{40,}/ },
  { name: 'OpenAI-Schlüssel', re: /\bsk-(proj-)?[A-Za-z0-9]{32,}/ },
  { name: 'GitHub-Token', re: /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/ },
  { name: 'privater Schlüssel', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  {
    name: 'Schlüssel-Zeile wie in .env',
    re: /^\s*(export\s+)?[A-Z0-9_]*(API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*['"]?[^\s'"#.]{16,}/,
  },
]

/** Findet Treffer in den hinzugefügten Zeilen eines `git diff -U0`. */
export function findSecrets(diff) {
  const hits = []
  let file = ''
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      file = line.slice(4).replace(/^b\//, '')
      continue
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue
    const text = line.slice(1)
    for (const p of SECRET_PATTERNS) if (p.re.test(text)) hits.push({ file, name: p.name })
  }
  return hits
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

/** Prüft, was gerade gestaged ist; gibt die Fehlermeldungen zurück. */
export function checkStaged() {
  const problems = []
  const files = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
    .split('\0')
    .filter(Boolean)
  for (const f of files.filter(isEnvFile))
    problems.push(`${f}: .env-Dateien gehören nie ins Repository.`)
  const diff = git(['diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--diff-filter=ACMR'])
  for (const h of findSecrets(diff)) problems.push(`${h.file}: sieht nach ${h.name} aus.`)
  return [...new Set(problems)]
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = checkStaged()
  if (problems.length) {
    console.error('\nCommit abgebrochen, mögliche Geheimnisse gefunden:\n')
    for (const p of problems) console.error(`  - ${p}`)
    console.error(
      '\nDatei aus dem Commit nehmen:  git restore --staged <Datei>' +
        '\nNur wenn sicher kein Geheimnis drin ist:  git commit --no-verify\n',
    )
    process.exit(1)
  }
}
