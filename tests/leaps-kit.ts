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
 *  this fails. An eye that never opened finds nothing, and that looked like a page in which all is well. `least`: it looks on
 *  until it has seen that many frames. A computer at its limit draws a few in the time in which another draws forty. */
export async function leaps(page: Page, least = 0) {
  const { found, frames, open } = await answers('The eye for leaps was shut, the page hangs', 30_000, page.evaluate(async (least) => {
    const s = (window as unknown as { leaps: State }).leaps, planted = document.createElement('i')
    planted.dataset['planted'] = ''
    planted.style.cssText = 'background: rgb(1 1 1); position: fixed; left: 8px; top: 8px; width: 8px; height: 8px; z-index: 2147483647; pointer-events: none; transition: none; animation: none'
    // A page that is hidden draws none.
    let blind = false
    const frame = () => new Promise<void>((done) => { const none = setTimeout(() => { blind = true; done() }, 3000); requestAnimationFrame(() => { clearTimeout(none); done() }) })
    for (const since = performance.now(); s.frames < least && !blind && performance.now() - since < 10_000;) await frame()
    const frames = s.frames
    document.body.append(planted)
    for (let n = 0; n < 60 && !s.open && !blind; n++) {
      planted.style.top = `${n % 2 ? 8 : 48}px`
      for (let i = 0; i < 5 && !s.open && !blind; i++) await frame()
    }
    planted.remove()
    s.stop()
    return { found: s.found, frames, open: s.open }
  }, least))
  if (!frames || !open) throw new Error(`The eye for leaps was shut: ${frames ? 'it did not find the leap planted for it' : 'it looked at no frame'}. What it did not find proves nothing.`)
  return { found, frames }
}

function recorder({ within, kept }: { within: string; kept: boolean }) {
  const w = window as unknown as { leaps?: State; tellLeap?: (leap: Leap) => void; glideMade?: (run: Animation) => void }
  w.leaps?.stop()
  // What moves others along with it (in its own column, or its layer), and what moves only what it is on.
  const ROOM = ['width', 'maxWidth', 'gridTemplateColumns', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'padding', 'paddingLeft', 'paddingRight', 'flexBasis', 'flexGrow', 'top', 'bottom', 'left', 'right', 'inset', 'gap']
  const DRAWN = ['transform', 'translate', 'scale', 'rotate']
  // What only makes it higher: the words in it wrap as they did, and its box tells by how much it moves the others.
  const HIGH = ['height', 'maxHeight', 'minHeight', 'gridTemplateRows', 'paddingTop', 'paddingBottom']
  const label = (el: Element) => `${el.localName}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 32)}"${el.localName === 'svg' && el.parentElement ? ` in ${el.parentElement.localName}${[...el.parentElement.classList].slice(0, 1).map((c) => `.${c}`).join('')}` : ''}`
  type Seen = { x: number; y: number; w: number; h: number; scroll: number; at: number }
  // How far, and in how many frames one after the other, a thing has moved since it last stood still.
  type Move = { x: number; y: number; frames: number; at: number; led: boolean; hid: boolean }
  // Grown at its end, at its start or about its middle, it stands where it stood: what it pushed is asked for itself. Whichever of
  // them a glide accounts for best: a sheet that turns into a lower one glides down to its place.
  const shifts = (by: number, more: number) => [by, by + more / 2, by + more]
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
  // that glide lie over the one among them that leapt. What is only fading in hides no more than is drawn of it.
  const covers = (el: Element, under: Element) => {
    let drawn = /^(img|video|canvas|iframe)$/.test(el.localName) ? 1 : Math.max(...[undefined, '::before', '::after'].map((part) => {
      const c = getComputedStyle(el, part)
      if (part && !(parseFloat(c.width) >= el.clientWidth && parseFloat(c.height) >= el.clientHeight)) return 0
      return (c.backgroundImage === 'none' ? hides(c.backgroundColor) : 1) * (part ? Number(c.opacity) : 1)
    }))
    for (let up: Element | null = el; drawn > 0.25 && up && !up.contains(under); up = up.parentElement) drawn *= Number(getComputedStyle(up).opacity)
    return drawn > 0.25
  }
  const pageOf = (el: Element | null | undefined) => el?.closest('.app > *, body > *') ?? document.body
  // Under a page or a sheet that covers it, nobody sees it go back to its place. A tip goes to what it names, at once.
  const seen = (el: Element) => {
    if (el.closest('[role=tooltip]')) return false
    const r = el.getBoundingClientRect(), [l, t] = [Math.max(r.left, 0), Math.max(r.top, 0)]
    const x = (l + Math.min(r.right, innerWidth)) / 2, y = (t + Math.min(r.bottom, innerHeight)) / 2
    // What lets a press through is not among the things there. What holds it is, as far as its box goes there: a line can stand beside its row.
    const misses = (e: Element) => { const b = e.getBoundingClientRect(); return getComputedStyle(e).pointerEvents === 'none' || x < b.left || x > b.right || y < b.top || y > b.bottom }
    let held = el
    while (held.parentElement && held !== pageOf(el) && misses(held)) held = held.parentElement
    const there = document.elementsFromPoint(x, y), top = there.find((over) => held.contains(over) || over.contains(held) || covers(over, held))
    // Past the edge of a list that scrolls it is cut off, whatever lies there.
    for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowY !== 'visible') { const box = up.getBoundingClientRect(); if (y < box.top || y > box.bottom) return false }
    return !top || held.contains(top) || top.contains(held) || (held !== el && !there.includes(held))
  }
  // A page can lie ready under another and set out from beside it: it was seen nowhere before. Asked at its middle and near two corners.
  const under = (page: Element) => {
    const r = page.getBoundingClientRect(), [l, t] = [Math.max(r.left, 0), Math.max(r.top, 0)], wide = Math.min(r.right, innerWidth) - l, high = Math.min(r.bottom, innerHeight) - t
    return wide > 1 && high > 1 && [[0.5, 0.5], [0.1, 0.1], [0.9, 0.9]].every(([x, y]) => {
      const there = document.elementsFromPoint(l + wide * x!, t + high * y!), top = there.find((over) => page.contains(over) || covers(over, page))
      return there.includes(page) && top && !page.contains(top)
    })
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
  // A glide is asked by its own clock: how far from its place it draws its thing at that moment, and how high it makes it.
  // NaN where that is not told: it turns or grows the picture, or its height hangs on others. The rows of a grid do, and
  // Chromium says of a fold that opens how high it is now, for both ends of its way.
  type Spot = { x: number; y: number; high: number }
  // `ms`: its own time as the frame began, `goes`: at any moment. One that runs back sets out from its end, and is over (`ended`)
  // where it began. `gone`, `over`: for how many looks. The rest is WebKit's (below).
  type Glide = { el: Element; draws: boolean; grows: boolean; at: (ms: number) => Spot; ms: number; goes: (time: number) => number; from: number; end: number; ended: (time: number) => boolean; gone: number; live: boolean; over: number; rough: boolean }
  const clock = (g: Glide, time: number) => (g.live ? g.goes(time) : g.ms)
  const px = (v: string, all: number) => { const [, n, of] = /^(-?[\d.]+)(px|%)?$/.exec(v.trim()) ?? []; return of === '%' ? Number(n) / 100 * all : of || Number(n) === 0 ? Number(n) : NaN }
  const spot = (k: ComputedKeyframe, el: Element, high: string[]): Spot => {
    const { offsetWidth: wide, offsetHeight: tall } = el as HTMLElement, at = { x: 0, y: 0, high: high.includes('gridTemplateRows') ? NaN : high.reduce((all, m) => all + px(String(k[m] ?? ''), NaN), 0) }
    const go = (x: string, y = '0') => { at.x += px(x, wide); at.y += px(y, tall) }
    const [x = 'none', y] = String(k['translate'] ?? 'none').split(' ')
    if (x !== 'none') go(x, y)
    const more = String(k['transform'] ?? 'none').replace(/translate(3d|X|Y)?\(([^()]*)\)|matrix\(1, 0, 0, 1, ([^,]*), ([^)]*)\)/g, (_, way, own, mx, my) => {
      const [m, n] = own === undefined ? [`${mx}px`, `${my}px`] : String(own).split(',') as [string, string?]
      if (way === 'Y') go('0', m)
      else go(m, way === 'X' ? '0' : n)
      return ''
    })
    return /^(none)?$/.test(more.trim()) && !('scale' in k) && !('rotate' in k) ? at : { ...at, x: NaN, y: NaN }
  }
  const eased = (easing: string, part: number) => {
    if (easing === 'linear') return part
    const clock = new Animation(new KeyframeEffect(null, null, { duration: 1, easing, fill: 'both' }))
    clock.currentTime = part
    return clock.effect!.getComputedTiming().progress!
  }
  // Asked anew when its frames were changed on the way, or its thing has another size.
  const asked = new WeakMap<Animation, { said: string; at: Glide['at'] }>()
  const ask = (a: Animation, effect: KeyframeEffect, frames: ComputedKeyframe[]) => {
    const { offsetWidth, offsetHeight } = effect.target as HTMLElement, said = JSON.stringify([frames, offsetWidth, offsetHeight]), last = asked.get(a)
    if (last?.said === said) return last.at
    // Its height has its padding in it. What a frame does not say is as the page has it, and that is told nowhere.
    const says = HIGH.filter((m) => frames.some((k) => m in k)), high = says.includes('height') ? ['height'] : says
    const spots = frames.map((k) => spot(k, effect.target!, high)), told = new Map<number, Spot>()
    // In WebKit a spring's points are told to two decimals, and a copy has them all. In Chromium a copy tells the app that its
    // glide has begun and ended, whenever it is asked.
    const own = asks ? new KeyframeEffect(effect) : new KeyframeEffect(null, null, effect.getTiming())
    own.target = null
    own.updateTiming({ fill: 'both' })
    const clock = new Animation(own)
    const at = (ms: number) => {
      const known = told.get(ms)
      if (known) return known
      clock.currentTime = ms
      const all = own.getComputedTiming().progress!, n = Math.max(0, Math.min(frames.findLastIndex((k) => k.computedOffset <= all), frames.length - 2))
      const [from, to, a, b] = [frames[n], frames[n + 1], spots[n], spots[n + 1]]
      const part = to ? eased(from!.easing, (all - from!.computedOffset) / (to.computedOffset - from!.computedOffset)) : NaN
      const [x, y, high] = (['x', 'y', 'high'] as const).map((way) => a![way] + ((b?.[way] ?? NaN) - a![way]) * part)
      const is = { x: x!, y: y!, high: high! }
      told.set(ms, is)
      return is
    }
    asked.set(a, { said, at })
    return at
  }
  // WebKit goes on with a glide its compositor runs while it is being asked (`live`), and any other stands still within a frame,
  // as all do in Chromium. It tells the time to a millisecond: a place in such a glide counts if none went by as it was read.
  // A glide whose end goes by while it is asked, or before a next frame came, is drawn where it once was, for a look or two
  // (`over`: how many began after its end). Of a spring it tells the points to two decimals (`rough`).
  const asks = navigator.vendor.startsWith('Apple')
  // And an app that sends a thing on from where it is drawn hears of its place as of now: a glide made and replaced before a
  // frame came had gone a part of its way. One can be over by then, on a busy computer. The app puts something round `animate` too
  // (let-go.ts), so this is never taken off.
  let made: Array<[Animation, number]> = []
  if (!w.glideMade) {
    const { animate } = Element.prototype
    Element.prototype.animate = function (...how) {
      const run = animate.apply(this, how)
      w.glideMade!(run)
      return run
    }
  }
  w.glideMade = (run) => { made.push([run, Number(document.timeline.currentTime)]) }
  // The fill of a bar moves nothing but itself.
  const leads = (el: Element | null | undefined) => (el?.closest('[role=progressbar]') ? [] : [pageOf(el)])
  // On a busy computer a whole glide can lie between two drawings: it is heard of all the same.
  let glided: Element[] = [], grew: Element[] = [], went: Element[] = []
  const hear = (el: Element, way: string, pseudo: string) => {
    const what = way.replace(/-(.)/g, (_, c: string) => c.toUpperCase())
    if (DRAWN.includes(what) && !pseudo) went.push(el)
    else if (HIGH.includes(what)) grew.push(el)
    else if (ROOM.includes(what)) glided.push(...leads(el))
  }
  const glides = (e: TransitionEvent) => hear(e.target as Element, e.propertyName, e.pseudoElement)
  document.addEventListener('transitionrun', glides, true)
  // Of one with a name only the styles say what it moves. Seen by a look, it is asked itself.
  const named = (rules: CSSRuleList, name: string): string[] => [...rules].flatMap((rule) => (rule instanceof CSSKeyframesRule
    ? rule.name === name ? [...rule.cssRules].flatMap((frame) => [...(frame as CSSKeyframeRule).style]) : []
    : 'cssRules' in rule ? named(rule.cssRules as CSSRuleList, name) : []))
  let begun: AnimationEvent[] = []
  const begins = (e: AnimationEvent) => { begun.push(e) }
  const passes = (e: AnimationEvent) => {
    if (!begun.some((b) => b.target === e.target && b.animationName === e.animationName && b.pseudoElement === e.pseudoElement)) return
    for (const way of new Set([...document.styleSheets].flatMap((sheet) => named(sheet.cssRules, e.animationName)))) hear(e.target as Element, way, e.pseudoElement)
  }
  document.addEventListener('animationstart', begins, true)
  document.addEventListener('animationend', passes, true)
  // What he draws goes with his finger, in steps as long as the finger's.
  const draws = (e: TouchEvent) => { glided.push(...leads(e.target as Element)) }
  document.addEventListener('touchmove', draws, true)
  // The time the glides go by. A test's clock moves `performance` and the time of events, and not theirs.
  const ticks = () => new PerformanceMark('').startTime
  // And it is ahead of theirs from the start, in WebKit by a third of a second: the app, which asks it where a thing on its way
  // is seen (byTheClock, web/src/motion.ts), heard that it had come.
  if (!w.leaps) {
    const told = performance.now.bind(performance), least = ticks(), is = told(), most = ticks(), ahead = is - (least + most) / 2
    if ((is < least - 1 || is > most + 1) && Math.abs(ahead) < 2000) performance.now = () => told() - ahead
  }
  const started = performance.now(), state: State = w.leaps = { found: [], frames: 0, open: false, stop: () => { running = false; w.glideMade = () => {}; document.removeEventListener('input', types, true); document.removeEventListener('transitionrun', glides, true); document.removeEventListener('animationstart', begins, true); document.removeEventListener('animationend', passes, true); document.removeEventListener('touchmove', draws, true) } }
  let columns = document.querySelectorAll('.app > [data-column]:not([data-leaves])').length
  let running = true, ledBefore: Element[][] = [], drawnBefore: Element[] = [], glidesBefore = new Map<Animation, Glide>(), frameBefore = 0, underBefore: Element[] = []
  const tall = new WeakMap<Element, number>(), known = new WeakSet<Animation>()
  let tick = 0
  const read = <T>(what: () => T) => {
    for (;;) {
      const is = what(), now = ticks()
      if (now === tick) return is
      tick = now
    }
  }
  // Which of them went on by themselves from one millisecond to the next.
  const alive = (all: Element[]) => {
    const places = () => read(() => all.map((el) => { const r = el.getBoundingClientRect(); return r.x + 3 * r.y }))
    const was = places(), then = tick
    let is = was
    while (tick === then) is = places()
    const by = new Map(all.map((el, n) => [el, is[n]! - was[n]!]))
    return all.map((el) => {
      let up = el.parentElement
      while (up && !by.has(up)) up = up.parentElement
      return Math.abs(by.get(el)! - (up ? by.get(up)! : 0)) > 0.001
    })
  }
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
    const led = glided, heard = grew, past = went
    glided = []
    grew = []
    went = []
    begun = []
    const drawn: Element[] = [], on = new Map<Animation, Glide>(), frame = Number(document.timeline.currentTime), looked = ticks()
    // `since`: made then, and over or replaced already.
    const take = (a: Animation, since?: number) => {
      const passed = since !== undefined
      if ((a.playState === 'idle' && !passed) || !(a.effect instanceof KeyframeEffect) || !a.effect.target) return
      const el = a.effect.target, frames = a.effect.getKeyframes(), { iterations, endTime } = a.effect.getComputedTiming()
      // One that ended as the watch began is drawn where it was, for a look, and WebKit still names it.
      const runs = passed || a.playState === 'running' || (asks && !state.frames && a.playState === 'finished')
      const moves = (what: string[]) => frames.some((k) => what.some((m) => m in k))
      if (runs && iterations !== Infinity && moves(ROOM)) led.push(...leads(el))
      const draws = !a.effect.pseudoElement && moves(DRAWN), grows = runs && moves(HIGH), back = a.playbackRate < 0, end = Number(endTime), from = back ? end : 0, speed = runs ? a.playbackRate : 0
      const ms = passed ? from + (frame - since) * speed : Number(a.currentTime ?? 0), goes = (time: number) => ms + (time - frame) * speed, ended = (time: number) => (back ? goes(time) <= 0 : goes(time) >= end)
      if (!draws && !grows) return
      const at = ask(a, a.effect, frames), told = !Number.isNaN(at(0).x + at(0).y)
      if (draws && !told && a.playState !== 'paused') drawn.push(el)
      const over = asks && !passed && ended(frame) ? (glidesBefore.get(a)?.over ?? 0) + 1 : 0, rough = asks && frames.some((k) => k.easing.startsWith('linear('))
      on.set(a, { el, draws: draws && told, grows, at, ms, goes, from, end, ended, gone: passed ? 1 : 0, live: passed, over, rough })
    }
    // What comes up from nothing stands where it comes up, and what stood elsewhere is gone: a menu that turns into the next one.
    // `past`: it can be over before a next frame came.
    const anew: Element[] = [], rises = (a: Animation, past = false) => {
      if (known.has(a) || !(a.effect instanceof KeyframeEffect) || !a.effect.target || a.effect.pseudoElement || (!past && a.effect.getComputedTiming().progress === null)) return
      known.add(a)
      if (a.playbackRate > 0 && Number(a.effect.getKeyframes()[0]?.['opacity']) === 0) anew.push(a.effect.target)
    }
    for (const a of document.getAnimations()) {
      take(a)
      rises(a)
    }
    for (const [a] of made) rises(a, true)
    if (anew.length) for (const el of before.keys()) if (anew.some((up) => up.contains(el))) before.delete(el)
    for (const [a, since] of made) if (!on.has(a) && !glidesBefore.has(a)) take(a, since)
    made = []
    const drawing = asks ? [...on.values()].filter((g) => g.draws && !g.gone) : []
    if (drawing.length) for (const [n, live] of alive(drawing.map((g) => g.el)).entries()) drawing[n]!.live = live || drawing[n]!.ended(tick)
    const lives = drawing.filter((g) => g.live).map((g) => g.el), inLive = new Map<Element | null, boolean>()
    for (const [a, g] of glidesBefore) if (!on.has(a) && g.gone < 3) on.set(a, { ...g, gone: g.gone + 1, live: true, over: 0 })
    // How far one went that the styles made, and that is over already, is told nowhere.
    drawn.push(...past.filter((el) => ![...on.values()].some((g) => g.el === el)))
    const now = new Map<Element, Seen>(), scrolls = new Map<Element, number>(), high = innerHeight, wide = innerWidth
    if (document.body) for (const root of document.querySelectorAll(`${within}, [data-planted]`)) for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.closest('svg') && el.localName !== 'svg') continue
      const up = el.parentElement, scroll = up ? (scrolls.get(up) ?? 0) + up.scrollTop : 0
      scrolls.set(el, scroll)
      const live = lives.length > 0 && (lives.includes(el) || (inLive.get(up) ?? lives.some((g) => g.contains(el))))
      inLive.set(el, live)
      const r = live ? read(() => el.getBoundingClientRect()) : el.getBoundingClientRect()
      // What is hidden stands nowhere, by its opacity too: a page goes back to its place under another, and sets out from beside it.
      if (r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < high && r.right > 0 && r.left < wide && el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) now.set(el, { x: r.left, y: r.top, w: r.width, h: r.height, scroll, at: live ? tick : frame })
    }
    // A column that slides in or out beside the chat gives it its new width at once, one time.
    const beside = document.querySelectorAll('.app > [data-column]:not([data-leaves])').length
    if (beside !== columns) for (const el of before.keys()) if (el.closest('.app > .chat')) before.delete(el)
    columns = beside
    // What a glide has moved itself is no leap: as far as its own clock went since the last look, and what grew moves its column
    // by as much as it has grown. One that is cut off has moved nothing to its end, one that sets out from elsewhere nothing there.
    const moved = (a: Animation, g: Glide, was: number, is: number, way: 'x' | 'y' | 'high') => {
      // One that another took the place of went on until then, and on a busy computer that is a good while after the frame began.
      const then = glidesBefore.get(a), by = g.at(clock(g, g.gone ? looked : is))[way] - g.at(then ? clock(then, was) : g.from)[way]
      const ends = (o: Glide, time: number) => (o.over ? o.over < 4 : asks && !o.gone && o.ended(time))
      const part = ends(g, is) || (then && ends(then, was)) ? 1 : g.rough ? 0.01 : 0, more = part && g.end < Infinity ? part * Math.abs(g.at(g.end)[way] - g.at(0)[way]) : 0
      return [Math.min(0, by) - more, Math.max(0, by) + more] as const
    }
    const grown = new Map<Element, number>(heard.map((el) => [el, Infinity]))
    for (const [a, g] of on) if (g.grows) {
      const [less, more] = moved(a, g, frameBefore, frame, 'high'), by = more - less
      grown.set(g.el, (grown.get(g.el) ?? 0) + (Number.isNaN(by) ? Infinity : by))
    }
    const pushed = [...grown].map(([el, most]) => {
      const is = el.getBoundingClientRect().height, by = Math.min(most, Math.abs(is - (before.get(el)?.h ?? tall.get(el) ?? 0)))
      tall.set(el, is)
      return [leads(el), by] as const
    })
    const carried = (el: Element, was: Seen, r: Seen) => {
      const x = [0, 0], y = [0, 0]
      for (const [a, g] of on) if (g.draws && g.el.contains(el)) for (const [way, by] of [[x, moved(a, g, was.at, r.at, 'x')], [y, moved(a, g, was.at, r.at, 'y')]] as const) {
        way[0]! += by[0]
        way[1]! += by[1]
      }
      for (const [column, by] of pushed) if (column.some((c) => c.contains(el))) {
        y[0]! -= by
        y[1]! += by
      }
      return { x, y }
    }
    const rest = (all: number[], [least, most]: number[]) => all.map((by) => by - Math.max(least!, Math.min(most!, by))).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a))
    const leapt: Array<[Element, Move]> = []
    for (const [el, r] of now) {
      const was = before.get(el), m = moving.get(el)
      if (!was) { moving.delete(el); continue }
      const across = shifts(r.x - was.x, r.w - was.w), down = shifts(r.y - was.y, r.h - was.h), none = [0, 0]
      const by = Math.abs(rest(across, none)) < 0.5 && Math.abs(rest(down, none)) < 0.5 ? { x: none, y: none } : carried(el, was, r)
      const x = rest(across, by.x), y = rest(down, by.y)
      // Scrolled by its scroller, it stands where it stood in its list.
      const still = Math.abs(x) < 0.5 && (Math.abs(y) < 0.5 || (!kept && Math.abs(rest(down.map((v) => v + r.scroll - was.scroll), by.y)) < 0.5))
      if (!still) {
        const go = m ?? { x: 0, y: 0, frames: 0, at: performance.now() - started, led: false, hid: underBefore.includes(pageOf(el)) }
        go.x += x
        go.y += y
        go.frames++
        go.led ||= [...led, ...ledBefore.flat(), ...drawn, ...drawnBefore].some((d) => d.contains(el))
        moving.set(el, go)
      } else if (m) {
        moving.delete(el)
        if (el instanceof HTMLElement && 'planted' in el.dataset) { state.open ||= !m.led && Math.abs(m.y) > 2; continue }
        // Over in up to three frames: nobody followed it.
        if (!m.led && !m.hid && m.frames <= 3 && (Math.abs(m.x) > 2 || Math.abs(m.y) > 2) && performance.now() - typed > 700 && paints(el) && seen(el)) leapt.push([el, m])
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
    glidesBefore = on
    frameBefore = frame
    underBefore = [...document.querySelectorAll('.app > *, body > *')].filter(under)
    state.frames++
    next()
  }
  look()
}
