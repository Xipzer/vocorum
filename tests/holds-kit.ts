// What he looks at in a list that scrolls stays where it is as things come and go above and below it: each thing he sees, read in
// every picture, and nothing of the list's own glides or comes up among them.
import type { Page } from 'playwright-core'

export type Held = { frames: number; /** By how many px it stood off its place at most, the outermost of them. */ moved: string[]; /** What went or came up in view. */ went: string[] }
type State = { read: (end: boolean) => Held; stop: () => void }

/** From now on, until `held` asks. `list`: a box of the list, or in it. What scrolls it is found. */
export const watchHeld = (p: Page, list: string) => p.evaluate((list) => {
  const w = window as unknown as { held?: State }
  w.held?.stop()
  let el = [...document.querySelectorAll<HTMLElement>(list)].filter((e) => e.getClientRects().length).at(-1)!
  while (el.parentElement && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement
  const label = (e: Element) => `${e.localName}${[...e.classList].slice(0, 2).map((c) => `.${c}`).join('')} "${(e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 28)}"`
  const view = () => { const r = el.getBoundingClientRect(); return { top: Math.max(r.top, 0), foot: Math.min(r.bottom, innerHeight) } }
  const inView = (r: DOMRect, v = view()) => r.width > 0 && r.height > 0 && r.bottom > v.top && r.top < v.foot
  // A box that begins above what he sees is told by what is in it: it may get longer up there.
  const seen = [...el.querySelectorAll('*')].map((e) => [e, e.getBoundingClientRect()] as const).filter(([, r]) => inView(r)), holds = new Set<Element | null>(seen.map(([e]) => e.parentElement))
  const stood = new Map(seen.filter(([e, r]) => r.top >= view().top - 1 || !holds.has(e)).map(([e, r]) => [e, r.top]))
  const most = new Map<Element, number>(), went = new Set<string>()
  let frames = 0, on = true
  const look = () => {
    if (!on) return
    frames++
    for (const [e, top] of stood) {
      if (!e.isConnected) continue
      const by = e.getBoundingClientRect().top - top
      if (Math.abs(by) > Math.abs(most.get(e) ?? 0)) most.set(e, by)
    }
    for (const a of document.getAnimations()) {
      const of = a.effect instanceof KeyframeEffect ? a.effect.target : null
      if (a.constructor === Animation && of && el.contains(of) && inView(of.getBoundingClientRect())) went.add(label(of))
    }
    next()
  }
  const next = () => { requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); look() }); last.observe(document.documentElement) }) }
  next()
  w.held = {
    stop: () => { on = false },
    read: () => {
      on = false
      const off = [...most].filter(([, by]) => Math.abs(by) >= 1), all = new Map(off)
      return { frames, moved: off.filter(([e]) => !e.parentElement || !all.has(e.parentElement)).map(([e, by]) => `${Math.round(by)} px: ${label(e)}`), went: [...went] }
    },
  }
}, list)

export async function held(p: Page, ms = 700): Promise<Held> {
  await p.waitForTimeout(ms)
  const is = await p.evaluate(() => (window as unknown as { held: State }).held.read(true))
  if (is.frames < 3) throw new Error(`Only ${is.frames} pictures were looked at: that proves nothing.`)
  return is
}

/** Scrolls what scrolls `list` to its middle or its end. How far it is then. */
export const scrollList = (p: Page, list: string, where: 'middle' | 'end' | 'top') => p.evaluate(async ([list, where]) => {
  let el = [...document.querySelectorAll<HTMLElement>(list!)].filter((e) => e.getClientRects().length).at(-1)!
  while (el.parentElement && !(/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement
  const frame = () => new Promise(requestAnimationFrame), end = el.scrollHeight - el.clientHeight
  el.scrollTop = where === 'end' ? end : where === 'middle' ? Math.round(end / 2) : 0
  for (let i = 0; i < 4; i++) await frame()
  return el.scrollTop
}, [list, where] as const)
