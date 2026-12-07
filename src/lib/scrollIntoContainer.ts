/**
 * Scrollt ein Element in seinem nächsten scrollbaren Vorfahren sichtbar,
 * ohne die Seite selbst zu bewegen (anders als `scrollIntoView`) und ohne
 * den Fokus zu ändern.
 */

/** Abstand zum oberen Rand des Containers in px. */
export const SCROLL_MARGIN = 8

/**
 * Neue `scrollTop` des Containers für einen Bereich `top…bottom` (relativ zur
 * sichtbaren Oberkante des Containers). `null`, wenn `visibleFrom…bottom`
 * schon ganz sichtbar ist; sonst landet `top` knapp unter der Oberkante.
 */
export function scrollTopFor(
  current: number,
  viewHeight: number,
  top: number,
  bottom: number,
  visibleFrom = top,
  margin = SCROLL_MARGIN,
): number | null {
  if (visibleFrom >= 0 && bottom <= viewHeight) return null
  return Math.max(0, current + top - margin)
}

/** Nächster Vorfahr, der selbst senkrecht scrollt (nicht die Seite). */
export function scrollContainerOf(el: Element): HTMLElement | null {
  let node = el.parentElement
  while (node && node !== document.body && node !== document.documentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node
    }
    node = node.parentElement
  }
  return null
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

/**
 * Zeigt `target` im scrollbaren Container. Ist es nicht ganz sichtbar, kommt
 * die Oberkante von `from` (z. B. die Überschrift des Abschnitts) nach oben. Ohne eigenen Container (schmale Ansicht, Seite
 * scrollt) passiert nichts, damit die Seite nicht von der Timeline wegspringt.
 * Gibt zurück, ob gescrollt wurde.
 */
export function scrollIntoContainer(target: Element, from: Element = target): boolean {
  const container = scrollContainerOf(target)
  if (!container) return false
  const box = container.getBoundingClientRect()
  const top = from.getBoundingClientRect().top - box.top
  const rect = target.getBoundingClientRect()
  const next = scrollTopFor(
    container.scrollTop,
    container.clientHeight,
    top,
    rect.bottom - box.top,
    rect.top - box.top,
  )
  if (next === null) return false
  container.scrollTo({ top: next, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  return true
}
