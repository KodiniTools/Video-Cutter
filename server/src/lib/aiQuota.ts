import { config } from '../config'

/**
 * Tagesgrenze für bezahlte KI-Aufrufe: je Browser (Kennung), je IP-Adresse und
 * für alle zusammen. Schützt vor Kosten, wenn die App ohne Anmeldung offen ist.
 * Eine neue Kennung ist leicht zu bekommen (Cookies löschen); deshalb zählen
 * zusätzlich die IP-Adresse und die Gesamtgrenze.
 *
 * Gezählt wird im Arbeitsspeicher je Kalendertag (UTC); ein Neustart setzt die
 * Zähler zurück.
 */
export class AiQuota {
  private day = ''
  private used = new Map<string, number>()

  constructor(
    private perBrowser = config.aiDailyPerBrowser,
    private total = config.aiDailyTotal,
    private now: () => number = Date.now,
  ) {}

  private roll(): void {
    const day = new Date(this.now()).toISOString().slice(0, 10)
    if (day !== this.day) {
      this.day = day
      this.used.clear()
    }
  }

  private limits(owner: string | undefined, ip: string | undefined): Array<[string, number]> {
    const out: Array<[string, number]> = []
    if (this.perBrowser > 0 && owner) out.push([`o:${owner}`, this.perBrowser])
    if (this.perBrowser > 0 && ip) out.push([`i:${ip}`, this.perBrowser * 3])
    if (this.total > 0) out.push(['all', this.total])
    return out
  }

  /** Bucht `cost` Aufrufe, wenn alle Grenzen es zulassen; sonst `false` (nichts gebucht). */
  take(owner: string | undefined, ip: string | undefined, cost = 1): boolean {
    this.roll()
    const limits = this.limits(owner, ip)
    for (const [key, max] of limits) if ((this.used.get(key) ?? 0) + cost > max) return false
    for (const [key] of limits) this.used.set(key, (this.used.get(key) ?? 0) + cost)
    return true
  }
}

export const aiQuota = new AiQuota()

/** Kosten je Art: Ein KI-Video ist deutlich teurer als ein Text- oder Bildaufruf. */
export const AI_VIDEO_COST = 5
