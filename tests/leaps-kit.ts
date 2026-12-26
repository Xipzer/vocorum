// What leaps: something stands more than 2 px from where it stood a moment before, and nothing led the eye there. A press,
// an answer or a list that loads may leave all in its place, or move it in one glide that can be followed; never this.
import type { BrowserContext, Page } from 'playwright-core'

/** One moment in which things leapt: the outermost of them, by how far, and how many in all went along. */
export type Leap = { at: number; x: number; y: number; what: string; count: number }
type State = { found: Leap[]; frames: number; /** It found the leap planted for it. */ open: boolean; stop: () => void }

/** From now on, until `leaps` asks: whatever of `within` he sees, each thing by itself, frame by frame. `kept`: he scrolls
 *  nothing meanwhile, so a list that scrolls by itself (a chat kept at its end) moves its rows like anything else. */
export const watchLeaps = (page: Page, within = 'body', kept = false) => page.evaluate(recorder, { within, kept })
/** The same from the page's first drawing on: before it is opened. */
export const watchOpening = (page: Page, within = 'body') => page.addInitScript(recorder, { within, kept: false })
/** The same over all the pages that follow one another in a window: `tell` hears of each leap. */
export async function watchPages(context: BrowserContext, within: string, tell: (leap: Leap) => void) {
  await context.exposeFunction('tellLeap', tell)
  await context.addInitScript(recorder, { within, kept: false })
}

/** `work`, or an error that says what gave no answer: a page that hangs keeps an evaluate, a press and even its closing waiting for ever. */
export async function answers<T>(what: string, ms: number, work: Promise<T>): Promise<T> {
  let late: ReturnType<typeof setTimeout>
  try {
    return await Promise.race([work, new Promise<never>((_, fail) => { late = setTimeout(() => fail(new Error(`${what}: no answer in ${ms / 1000} s`)), ms) })])
  } finally {
    clearTimeout(late!)
    work.catch(() => {})
  }
}

/** What leapt since. The eye is tried at the end of every watch, in the same page: a leap of the kit's own must be found, or
 *  this fails. An eye that never opened finds nothing, and that looked like a page in which all is well. */
export async function leaps(page: Page) {
  const { found, frames, open } = await answers('The eye for leaps was shut, the page hangs', 20_000, page.evaluate(async () => {
    const s = (window as unknown as { leaps: State }).leaps, planted = document.createElement('i'), frames = s.frames
    planted.dataset['planted'] = ''
    planted.style.cssText = 'background: rgb(1 1 1); position: fixed; left: 8px; top: 8px; width: 8px; height: 8px; z-index: 2147483647; pointer-events: none; transition: none; animation: none'
    document.body.append(planted)
    // A page that is hidden draws none.
    let blind = false
    const frame = () => new Promise<void>((done) => { const none = setTimeout(() => { blind = true; done() }, 3000); requestAnimationFrame(() => { clearTimeout(none); done() }) })
    for (let n = 0; n < 60 && !s.open && !blind; n++) {
      planted.style.top = `${n % 2 ? 8 : 48}px`
      for (let i = 0; i < 5 && !s.open && !blind; i++) await frame()
    }
    planted.remove()
    s.stop()
    return { found: s.found, frames, open: s.open }
  }))
  if (!frames || !open) throw new Error(`The eye for leaps was shut: ${frames ? 'it did not find the leap planted for it' : 'it looked at no frame'}. What it did not find proves nothing.`)
  return { found, frames }
}

function recorder({ within, kept }: { within: string; kept: boolean }) {
  const w = window as unknown as { leaps?: State; tellLeap?: (leap: Leap) => void }
  w.leaps?.stop()
  // What moves others along with it (in its own column, or its layer), and what moves only what it is on.
  const ROOM = ['height', 'maxHeight', 'minHeight', 'width', 'maxWidth', 'gridTemplateRows', 'gridTemplateColumns', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'flexBasis', 'flexGrow', 'top', 'bottom', 'left', 'right', 'inset', 'gap']
  const DRAWN = ['transform', 'translate', 'scale', 'rotate']
  const label = (el: Element) => `${el.localName}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 32)}"${el.localName === 'svg' && el.parentElement ? ` in ${el.parentElement.localName}${[...el.parentElement.classList].slice(0, 1).map((c) => `.${c}`).join('')}` : ''}`
  type Seen = { x: number; y: number; w: number; h: number; scroll: number }
  // How far, and in how many frames one after the other, a thing has moved since it last stood still.
  type Move = { x: number; y: number; frames: number; at: number; led: boolean }
  // Grown at its end, at its start or about its middle, it stands where it stood: what it pushed is asked for itself.
  const shift = (by: number, more: number) => [by, by + more / 2, by + more].sort((a, b) => Math.abs(a) - Math.abs(b))[0]!
  let before = new Map<Element, Seen>()
  const moving = new Map<Element, Move>()
  // What he types finds other rows, and those are there at once.
  let typed = -1e9
  const types = () => { typed = performance.now() }
  document.addEventListener('input', types, true)
  // How much a colour hides of what is under it. Black is rgb(0, 0, 0), and hides all.
  const hides = (colour: string) => (colour === 'transparent' ? 0 : Number(/(?:^rgba.*,|\/) ?([\d.]+)\)$/.exec(colour)?.[1] ?? 1))
  const clear = (colour: string) => hides(colour) === 0
  // A ground covers, its own or one drawn over all of it. A bare box and the fill of a hover or a press do not: the rows
  // that glide lie over the one among them that leapt.
  const covers = (el: Element) => /^(img|video|canvas|iframe)$/.test(el.localName) || [undefined, '::before', '::after'].some((part) => {
    const c = getComputedStyle(el, part)
    return (!part || (parseFloat(c.width) >= el.clientWidth && parseFloat(c.height) >= el.clientHeight)) && (hides(c.backgroundColor) > 0.25 || c.backgroundImage !== 'none')
  })
  // Under a page or a sheet that covers it, nobody sees it go back to its place. A tip goes to what it names, at once.
  const seen = (el: Element) => {
    if (el.closest('[role=tooltip]')) return false
    const r = el.getBoundingClientRect(), [l, t] = [Math.max(r.left, 0), Math.max(r.top, 0)]
    const x = (l + Math.min(r.right, innerWidth)) / 2, y = (t + Math.min(r.bottom, innerHeight)) / 2
    const top = document.elementsFromPoint(x, y).find((over) => el.contains(over) || over.contains(el) || covers(over))
    // Past the edge of a list that scrolls it is cut off, whatever lies there.
    for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowY !== 'visible') { const box = up.getBoundingClientRect(); if (y < box.top || y > box.bottom) return false }
    return !top || el.contains(top) || top.contains(el) || getComputedStyle(el).pointerEvents === 'none'
  }
  // A bare box round others is not seen itself: what stands in it is asked by itself.
  const paints = (el: Element) => {
    if (/^(img|svg|video|canvas|input|textarea|select|iframe|hr|progress|meter)$/.test(el.localName)) return true
    if ([...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())) return true
    return [undefined, '::before', '::after'].some((part) => {
      const c = getComputedStyle(el, part)
      if (part && (c.content === 'none' || c.content === 'normal')) return false
      return !clear(c.backgroundColor) || c.backgroundImage !== 'none' || c.boxShadow !== 'none' || Boolean(part && c.content !== '""')
        || (['Top', 'Right', 'Bottom', 'Left'] as const).some((side) => parseFloat(c[`border${side}Width`]) > 0 && !clear(c[`border${side}Color`]))
    })
  }
  // The fill of a bar moves nothing but itself.
  const leads = (el: Element | null | undefined) => (el?.closest('[role=progressbar]') ? [] : [el?.closest('.app > *, body > *') ?? document.body])
  // On a busy computer a whole glide can lie between two drawings: it is heard of all the same.
  let glided: Element[] = []
  const glides = (e: TransitionEvent) => { if (ROOM.includes(e.propertyName.replace(/-(.)/g, (_, c: string) => c.toUpperCase()))) glided.push(...leads(e.target as Element)) }
  document.addEventListener('transitionrun', glides, true)
  // What he draws goes with his finger, in steps as long as the finger's.
  const draws = (e: TouchEvent) => { glided.push(...leads(e.target as Element)) }
  document.addEventListener('touchmove', draws, true)
  const started = performance.now(), state: State = w.leaps = { found: [], frames: 0, open: false, stop: () => { running = false; document.removeEventListener('input', types, true); document.removeEventListener('transitionrun', glides, true); document.removeEventListener('touchmove', draws, true) } }
  let columns = document.querySelectorAll('.app > [data-column]:not([data-leaves])').length
  let running = true, ledBefore: Element[][] = [], drawnBefore: Element[] = []
  // Read as the frame is drawn: after what the page puts right as it hears of new sizes (observers are told in the order they
  // were made, and this one is made last), and before anything that comes after the frame. A press that lands between a frame
  // and a message sent from it was read half done.
  const next = () => { requestAnimationFrame(() => {
    // A page that begins has no root yet.
    if (!document.documentElement) return next()
    const last = new ResizeObserver(() => { last.disconnect(); look() })
    last.observe(document.documentElement)
  }) }
  const look = () => {
    if (!running) return
    // Not on the screen yet: a page waits for its styles before it draws anything.
    // (Asked of the styles themselves: with a test's clock, and in WebKit, no entry says that it was painted.)
    const sheets = [...document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')]
    if (!document.body?.childElementCount || sheets.some((l) => !l.sheet)) return void next()
    // Under the picture of the page before (theme.js) nothing is seen yet.
    if (document.documentElement.dataset['back'] !== undefined) {
      before = new Map()
      moving.clear()
      return void next()
    }
    const led = glided
    glided = []
    const drawn: Element[] = []
    for (const a of document.getAnimations()) {
      if (a.playState === 'paused' || a.playState === 'idle' || !(a.effect instanceof KeyframeEffect)) continue
      const frames = a.effect.getKeyframes()
      if (a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity && frames.some((k) => ROOM.some((m) => m in k))) led.push(...leads(a.effect.target))
      if (a.effect.target && frames.some((k) => DRAWN.some((m) => m in k))) drawn.push(a.effect.target)
    }
    const now = new Map<Element, Seen>(), scrolls = new Map<Element, number>(), high = innerHeight, wide = innerWidth
    if (document.body) for (const root of document.querySelectorAll(`${within}, [data-planted]`)) for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.closest('svg') && el.localName !== 'svg') continue
      const up = el.parentElement, scroll = up ? (scrolls.get(up) ?? 0) + up.scrollTop : 0
      scrolls.set(el, scroll)
      const r = el.getBoundingClientRect()
      if (r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < high && r.right > 0 && r.left < wide) now.set(el, { x: r.left, y: r.top, w: r.width, h: r.height, scroll })
    }
    // A column that slides in or out beside the chat gives it its new width at once, one time.
    const beside = document.querySelectorAll('.app > [data-column]:not([data-leaves])').length
    if (beside !== columns) for (const el of before.keys()) if (el.closest('.app > .chat')) before.delete(el)
    columns = beside
    const leapt: Array<[Element, Move]> = []
    for (const [el, r] of now) {
      const was = before.get(el), m = moving.get(el)
      if (!was) { moving.delete(el); continue }
      const x = shift(r.x - was.x, r.w - was.w), y = shift(r.y - was.y, r.h - was.h)
      // Scrolled by its scroller, it stands where it stood in its list.
      const still = Math.abs(x) < 0.5 && (Math.abs(y) < 0.5 || (!kept && Math.abs(y + r.scroll - was.scroll) < 0.5))
      if (!still) {
        const go = m ?? { x: 0, y: 0, frames: 0, at: performance.now() - started, led: false }
        go.x += x
        go.y += y
        go.frames++
        go.led ||= [...led, ...ledBefore.flat(), ...drawn, ...drawnBefore].some((d) => d.contains(el))
        moving.set(el, go)
      } else if (m) {
        moving.delete(el)
        if (el instanceof HTMLElement && 'planted' in el.dataset) { state.open ||= !m.led && Math.abs(m.y) > 2; continue }
        // Over in up to three frames: nobody followed it.
        if (!m.led && m.frames <= 3 && (Math.abs(m.x) > 2 || Math.abs(m.y) > 2) && performance.now() - typed > 700 && paints(el) && seen(el)) leapt.push([el, m])
      }
    }
    for (const el of moving.keys()) if (!now.has(el)) moving.delete(el)
    const all = new Map(leapt)
    const outer = leapt.filter(([el, m]) => { const up = el.parentElement && all.get(el.parentElement); return !up || Math.abs(up.x - m.x) > 1 || Math.abs(up.y - m.y) > 1 })
    if (outer.length) {
      const [el, m] = outer.sort((a, b) => Math.hypot(b[1].x, b[1].y) - Math.hypot(a[1].x, a[1].y))[0]!
      const leap = { at: Math.round(m.at), x: Math.round(m.x), y: Math.round(m.y), what: outer.slice(0, 4).map(([e]) => label(e)).join(' | ') || label(el), count: leapt.length }
      state.found.push(leap)
      w.tellLeap?.(leap)
    }
    before = now
    // WebKit calls a move over a frame or two before it lays its last stretch out.
    ledBefore = [led, ...ledBefore].slice(0, 3)
    drawnBefore = drawn
    state.frames++
    next()
  }
  look()
}
