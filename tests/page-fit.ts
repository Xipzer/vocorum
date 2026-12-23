// What of a page does not fit a phone, measured in the page: shared by every test that walks a
// page for it, so the rule is written once.
import type { Page } from 'playwright-core'

export type Seen = { screen: number; html: number; body: number; out: string[]; sideways: string[]; pinchable: string[] }
export const measure = (p: Page): Promise<Seen> => p.evaluate(() => {
  const W = innerWidth, H = innerHeight
  const name = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`
  const out: string[] = []
  const sideways: string[] = []
  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    if (el.closest('svg') && el.tagName !== 'svg') continue
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility !== 'visible') continue
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    // A horizontal strip of tabs can scroll within the page. Its own bounds, the page and
    // every tab still get the clipping and pinch checks below.
    if (/auto|scroll/.test(style.overflowX) && r.left <= 0.5 && r.right >= W - 0.5 && el.scrollWidth > el.clientWidth + 1) {
      const tabs = el.matches('[role="tablist"]:not([aria-orientation="vertical"])') && el.children.length > 1 &&
        [...el.children].map(child => child.matches('[role="presentation"]') ? child.querySelector(':scope > [role="tab"]') ?? child : child).every(child => child.matches('[role="tab"]') && child.getBoundingClientRect().width <= el.clientWidth)
      if (!tabs) sideways.push(`${name(el)} scrolls ${el.scrollWidth} in ${el.clientWidth}`)
    }
    // Its box as drawn: what the ancestors that clip leave of it. A fixed box is clipped by none above it.
    let left = r.left, right = r.right
    let fixed = style.position === 'fixed'
    for (let a = el.parentElement; a && !fixed; a = a.parentElement) {
      const s = getComputedStyle(a)
      if (s.overflowX !== 'visible') {
        const c = a.getBoundingClientRect()
        left = Math.max(left, c.left)
        right = Math.min(right, c.right)
      }
      fixed = s.position === 'fixed'
    }
    // Wholly off the screen is put away (a list that is shut), not sticking out.
    if (right <= left || right <= 0 || left >= W) continue
    if (left < -0.5 || right > W + 0.5) out.push(`${name(el)} ${Math.round(left)}..${Math.round(right)}`)
  }
  // Two fingers zoom the page from an element unless it or something above it, up to the root, refuses.
  const zooms = (el: Element | null) => {
    for (let a = el; a; a = a.parentElement) {
      const t = getComputedStyle(a).touchAction
      if (t !== 'auto' && t !== 'manipulation' && !t.includes('pinch-zoom')) return false
    }
    return true
  }
  const pinchable = new Set<string>()
  for (let y = 12; y < H; y += H / 12) for (const x of [12, W / 2, W - 12]) {
    const el = document.elementFromPoint(x, y)
    if (el && zooms(el)) pinchable.add(name(el))
  }
  return { screen: W, html: document.documentElement.scrollWidth, body: document.body.scrollWidth, out, sideways, pinchable: [...pinchable] }
})
