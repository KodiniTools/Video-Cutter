/**
 * Läuft bei `npm install`/`npm ci` (Skript "prepare"): schaltet die Hooks aus
 * .githooks ein (Sperre gegen .env und API-Schlüssel). Ohne Git oder außerhalb
 * eines Git-Ordners tut es nichts und bricht nie die Installation ab.
 */
import { execFileSync } from 'node:child_process'

try {
  const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  if (inside === 'true') {
    execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' })
    console.log('Git-Hooks aktiv: Commits mit .env oder API-Schlüsseln werden abgewiesen.')
  }
} catch {
  // Kein Git: nichts zu tun.
}
