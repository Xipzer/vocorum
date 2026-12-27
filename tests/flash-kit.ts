// What flashes. A move has taken something off the screen, and for a frame or two it stands there whole again before it is out
// of the page (`again`). Or something that comes stands in its place already, and only then sets off for it (`early`). Or it is
// gone for a moment between two in which it is there (`out`). Or its move is broken off on the way, and the next one takes it
// up somewhere else (`leapt`). He sees one frame of it, and no test that waits for the end does.
import type { Page } from 'playwright-core'

export type Flash = { how: 'again' | 'early' | 'out' | 'leapt'; what: string; /** ms from the start of the watch. */ at: number; /** How many frames it lasted, as far as it was seen to end; of a leap, how many px. */ frames: number }
/** What he saw through as it came: how much of it was there at the least, and for how many ms from the first frame it was drawn
 *  in. `itself`: the sheet, the menu, the page, and not only something large in it. */
export type Thin = { what: string; itself: boolean; least: number; ms: number }
type State = { found: Flash[]; frames: number; /** The flashes planted for it that it found. */ planted: string[]; /** Forgets what has gone. */ anew: () => void; stop: () => void; thin: (is: string) => Thin[] }

/** For a page not opened yet: the app answers late, as on a phone with much on the page. What React draws in a task of its own
 *  (it posts null to itself) comes `ms` later, and so does the history's answer to a step back. What a move lets go of before
 *  the app has caught up is then drawn for all that time and seen in every run, not only where the computer is slow. */
export const answersLate = (page: Page, ms = 100) => page.addInitScript((ms) => {
  const post = MessagePort.prototype.postMessage as (...all: unknown[]) => void
  MessagePort.prototype.postMessage = function (this: MessagePort, ...all: unknown[]) { if (all[0] === null) setTimeout(() => post.apply(this, all), ms); else post.apply(this, all) }
  for (const step of ['back', 'forward'] as const) {
    const go = History.prototype[step]
    History.prototype[step] = function () { setTimeout(() => go.call(this), ms) }
  }
}, ms)

/** Every move of the app takes so many times as long, those of the stylesheets and those of the code that reads its lengths
 *  there: a way out taken in the middle of a way in is then in the middle of it, however slow the computer. */
export const slower = (page: Page, times = 4) => page.evaluate((times) => {
  for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule) || !/^:root$/.test(rule.selectorText)) continue
    for (const name of rule.style) {
      const length = /^([\d.]+)(m?s)$/.exec(name.startsWith('--') ? rule.style.getPropertyValue(name).trim() : '')
      if (length) document.documentElement.style.setProperty(name, `${Number(length[1]) * times}${length[2]}`)
    }
  }
}, times)

/** From now on, until `flashes` asks: how much of each thing on the page he sees, frame by frame. It has looked once. */
export const watchFlashes = (page: Page) => page.evaluate(recorder)

/** What flashed since it was last asked. The watch goes on, and what has gone by now may come back at once: he opens it anew. */
export const flashedSoFar = (page: Page) => page.evaluate(() => {
  const s = (window as unknown as { flashes: State }).flashes
  s.anew()
  return s.found.splice(0)
})

/** Of what `is` names, opened since the last look and at rest by now: what was not all there from the first frame on. */
export const thinSoFar = (page: Page, is: string) => page.evaluate((is) => (window as unknown as { flashes: State }).flashes.thin(is), is)

/** What flashed since. The eye is tried at the end of every watch, in the same page: one flash of each kind, made by the kit
 *  itself, must be found, or this fails. An eye that is shut finds nothing, and that looks like a page in which all is well. */
export async function flashes(page: Page): Promise<Flash[]> {
  const { found, frames, planted } = await page.evaluate(async () => {
    const s = (window as unknown as { flashes: State }).flashes, frames = s.frames, off = { transform: 'translateX(-200vw)' }
    const frame = () => new Promise((done) => requestAnimationFrame(done))
    const plant = (name: string) => {
      const el = document.createElement('i')
      el.dataset['planted'] = name
      el.style.cssText = 'position: fixed; left: 8px; top: 8px; width: 60px; height: 60px; z-index: 2147483647; pointer-events: none'
      document.body.append(el)
      return el
    }
    for (let n = 0; n < 12 && s.planted.length < 4; n++) {
      const again = plant('again'), out = plant('out'), leapt = plant('leapt')
      for (let i = 0; i < 3; i++) await frame()
      const goes = again.animate([{}, off], { duration: 120, fill: 'forwards' }), way = leapt.animate([{ transform: 'translateX(300px)' }, { transform: 'translateX(320px)' }], { duration: 400, fill: 'forwards' })
      out.style.visibility = 'hidden'
      await frame()
      await frame()
      out.style.visibility = ''
      const early = plant('early')
      await goes.finished
      goes.cancel()
      way.cancel()
      leapt.animate([{}, { transform: 'translateX(20px)' }], 400)
      await frame()
      await frame()
      again.remove()
      await early.animate([off, {}], 120).finished
      for (let i = 0; i < 3; i++) await frame()
      for (const el of [out, early, leapt]) el.remove()
      await frame()
    }
    s.stop()
    return { found: s.found, frames, planted: s.planted }
  })
  if (!frames || planted.length < 4) throw new Error(`The eye for flashes was shut: ${frames ? `of four planted for it, it found ${planted.join(', ') || 'none'}` : 'it looked at no frame'}. What it did not find proves nothing.`)
  return found
}

function recorder() {
  const w = window as unknown as { flashes?: State }
  w.flashes?.stop()
  // So much of a thing at once is no step of a move. A flash is over within so many frames.
  const EDGE = 0.3, SHORT = 15, LATELY = 200
  // What moves takes no step much longer than the ones around it, for the time it took; so many px are no leap.
  const LEAP = 24, LATE = 50, BEHIND = 250
  const DRAWN = ['transform', 'translate', 'scale']
  /** How much of a thing he sees, by what it is moved, and where a finger holds it. */
  type Look = { seen: number; by: Animation[]; held: string; light: number; size: number }
  /** One thing: its last look, and the frames in which it was led off, came at once and went at once. */
  type Track = { last: Look; ledOff: number; came: number; /** What it said as it came. */ said: string; /** It had come at once, and went as these began. */ went?: { by: Animation[]; seen: number; frames: number }; fell: number; full: number; spots: Spot[]; thin: Through }
  /** The light it had at the least, since when it is drawn, and until when that was not all of it. */
  type Through = { least: number; from: number; until: number }
  /** Where it stood in a frame, whether a move of its own had it there, and whether a finger did. */
  type Spot = { x: number; y: number; time: number; /** When it was looked at, which can be a while later. */ clock: number; seen: number; moved: boolean; /** By a place of its own, which the finger gives it. */ carried: boolean; finger: boolean; by: Animation[] }
  const tracks = new Map<Element | string, Track>(), left = new Map<string, number>(), pseudo = new WeakMap<Element, string>(), ways = new WeakMap<Animation, 'here' | 'off'>()
  let running = true, frame = 0, pseudos = 0, finger = false, hand: Touch | null = null, pull = { x: 0, y: 0 }, stroked: Array<{ x: number; y: number; clock: number }> = []
  let first = () => {}
  const looked = new Promise<void>((done) => { first = done; setTimeout(done, 3000) })
  const started = performance.now(), heard = new AbortController(), touched = (e: Event) => {
    finger = true
    const at = 'touches' in e ? (e as TouchEvent).touches[0] : undefined
    if (at && hand && e.type === 'touchmove') {
      const [x, y] = [at.clientX - hand.clientX, at.clientY - hand.clientY]
      pull = { x: pull.x + x, y: pull.y + y }
      stroked.push({ x, y, clock: performance.now() })
    }
    hand = at ?? hand
  }
  for (const type of ['touchstart', 'touchmove', 'pointermove']) window.addEventListener(type, touched, { capture: true, passive: true, signal: heard.signal })
  // The moves that began since the last look. On a page that draws no frame for so long one can be over by the next, and is
  // listed nowhere then.
  const begun: Array<{ on: Element; over: (listed: Animation[]) => boolean }> = [], { animate } = Element.prototype
  Element.prototype.animate = function (...all) {
    const run = animate.apply(this, all)
    begun.push({ on: this, over: () => run.playState === 'finished' })
    return run
  }
  for (const type of ['animationstart', 'transitionstart']) window.addEventListener(type, (e) => {
    const { animationName, propertyName } = e as AnimationEvent & TransitionEvent, its = (a: Animation) => animationName ? (a as CSSAnimation).animationName === animationName : (a as CSSTransition).transitionProperty === propertyName
    begun.push({ on: e.target as Element, over: (listed) => !listed.some(its) })
  }, { capture: true, signal: heard.signal })
  const whole = (): Through => ({ least: 1, from: 0, until: 0 })
  const state: State = w.flashes = { found: [], frames: 0, planted: [], anew: () => { left.clear(); for (const t of tracks.values()) { t.ledOff = -1e9; t.thin = whole() } }, stop: () => { running = false; heard.abort(); Element.prototype.animate = animate }, thin: (is) => {
    const it = [...document.querySelectorAll(is)].at(-1), large = (el: Element) => { const { width, height } = el.getBoundingClientRect(); return width * height }
    if (!it) return []
    const card = large(it) < innerWidth * innerHeight ? it : [...it.querySelectorAll('.sheet, .modal, [role=dialog], [role=menu]')].find((el) => large(el) > 0) ?? it
    const pale = [...tracks].flatMap(([key, { thin, last }]) => key instanceof Element && it.contains(key) && thin.until && (last.light > 0.99 || key.contains(card)) && large(key) >= large(card) / 2 ? [{ el: key, thin }] : [])
    return pale.filter(({ el }) => !pale.some((o) => o.el !== el && o.el.contains(el))).map(({ el, thin }) => ({ what: name(el), itself: el.contains(card), least: Math.round(thin.least * 100) / 100, ms: Math.round(thin.until - thin.from) }))
  } }
  const text = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 32)
  const name = (el: Element) => `${el.localName}${[...el.classList].slice(0, 3).map((c) => `.${c}`).join('')} "${text(el)}"`
  // The same thing made anew: what it is called, not the node it is. Every chat's parts have the same names: of this one. What
  // a copy of a chat shows cannot be read: each is a thing of its own.
  const copies = new WeakMap<Element, number>()
  const kind = (el: Element) => {
    if (el.matches('.chat-ghost') && !copies.has(el)) copies.set(el, ++pseudos)
    return `${el.localName}.${el.classList[0] ?? ''} ${copies.get(el) ?? text(el)} ${el.closest('.chat')?.querySelector('.chat-title')?.textContent ?? ''}`
  }
  /** Where a move leads: to the thing's place, or off it. */
  const way = (a: Animation) => {
    let to = ways.get(a)
    if (to) return to
    const timing = a.effect!.getTiming(), ends = (a.effect as KeyframeEffect).getKeyframes().filter((k) => k.computedOffset === (timing.direction === 'reverse' ? 0 : 1))
    const off = ends.some((k) => (k['transform'] !== undefined && k['transform'] !== 'none' && !(new DOMMatrix(String(k['transform']).replace(/(-?[\d.]+)(%|v[wh]|d?v[wh])/g, '$1px'))).isIdentity) || (k['opacity'] !== undefined && Number(k['opacity']) < 1) || k['visibility'] === 'hidden')
    ways.set(a, to = off ? 'off' : 'here')
    return to
  }
  /** Glass: it only takes his presses, and there is nothing of it to see. */
  const glass = (el: Element) => { const s = getComputedStyle(el); return !el.childNodes.length && !el.matches('img, video, canvas, iframe, input') && /^(transparent|rgba\(.*, 0\))$/.test(s.backgroundColor) && s.backgroundImage === 'none' && s.boxShadow === 'none' }
  /** It is moved or faded by it. A box that only grows pushes what is in it about. */
  const brings = (a: Animation) => Boolean((a.effect as KeyframeEffect | null)?.getKeyframes().some((k) => [...DRAWN, 'opacity', 'visibility', 'clipPath'].some((name) => name in k)))
  /** Where it would have stood at that time, led by those moves: what has begun since, at its beginning. Null: one of them is
   *  over by now, as a short one is on a busy computer, and cannot be asked. Each stands still while it is asked: WebKit reads
   *  one that runs by the clock, and not by the frame. */
  const would = (el: Element, moves: Animation[], time: number) => {
    const then = (a: Animation) => Math.max(0, time - Number(a.startTime)) * a.playbackRate
    const live = moves.filter((a) => a.playState !== 'finished' || a.startTime === null || then(a) < Number(a.effect!.getComputedTiming().endTime))
    if (live.some((a) => a.playState !== 'running')) return null
    const begun = live.flatMap((a) => a.startTime === null ? [] : { a, start: a.startTime, at: then(a) })
    for (const { a, at } of begun) { a.startTime = null; a.currentTime = at }
    const { left, top } = el.getBoundingClientRect()
    for (const { a, start } of begun) a.startTime = start
    return { x: left, y: top }
  }
  /** Every move as it was when it was last seen on its way: once it is broken off, nothing of that can be asked. */
  const stood = new WeakMap<Animation, { frames: Keyframe[]; timing: EffectTiming; start: number; rate: number; width: number; height: number }>()
  /** How far they were to bring it from one time to another. He sees them go on also while the page draws no frame. */
  const ahead = (moves: Animation[], since: number, until: number) => {
    const on = { x: 0, y: 0 }, box = document.createElement('i')
    document.body.append(box)
    for (const was of moves.flatMap((a) => stood.get(a) ?? [])) {
      box.style.cssText = `position: fixed; left: 0; top: 0; width: ${was.width}px; height: ${was.height}px; visibility: hidden; pointer-events: none`
      const run = box.animate(was.frames, { ...was.timing, fill: 'both' }), at = (time: number) => { run.currentTime = Math.max(0, time - was.start) * was.rate; return box.getBoundingClientRect() }
      run.pause()
      const { left, top } = at(since), then = at(until)
      on.x += then.left - left
      on.y += then.top - top
      run.cancel()
    }
    box.remove()
    return on
  }
  // Under something else nobody sees it. What takes no finger, or nothing at all (inert: what goes, and what lies under a page),
  // is asked for as if it did: it is not among what a point finds.
  const onTop = (el: Element) => {
    const r = el.getBoundingClientRect(), [l, t] = [Math.max(r.left, 0), Math.max(r.top, 0)], [x, y] = [(l + Math.min(r.right, innerWidth)) / 2, (t + Math.min(r.bottom, innerHeight)) / 2]
    const back: Array<() => void> = []
    for (let up: Element | null = el; up; up = up.parentElement) if (up instanceof HTMLElement) {
      const held = up, { style } = up, was = style.getPropertyValue('pointer-events'), how = style.getPropertyPriority('pointer-events')
      if (held.inert) { held.inert = false; back.push(() => { held.inert = true }) }
      if (getComputedStyle(up).pointerEvents === 'none') { style.setProperty('pointer-events', 'auto', 'important'); back.push(() => style.setProperty('pointer-events', was, how)) }
    }
    const top = document.elementsFromPoint(x, y)[0]
    for (const put of back) put()
    return !top || el.contains(top) || top.contains(el)
  }
  const look = () => {
    if (!running) return
    frame++
    const byFinger = finger, pulled = pull
    finger = false
    pull = { x: 0, y: 0 }
    const moves = new Map<Element, Animation[]>(), ends = new Map<Animation, number>(), high = innerHeight, wide = innerWidth, now = new Set<Element | string>()
    const told: Array<{ el: Element; key: Element | string; how: Flash['how']; frames: number }> = []
    for (const a of document.getAnimations()) {
      const target = a.effect instanceof KeyframeEffect ? a.effect.target : null, timing = a.effect!.getComputedTiming()
      if (!target || timing.iterations === Infinity) continue
      if (a.startTime !== null && !/forwards|both/.test(timing.fill!)) ends.set(a, Number(a.startTime) + Number(timing.endTime) / a.playbackRate)
      // (Asked now: once its element is out of the page WebKit has nothing of it left.)
      way(a)
      const list = moves.get(target)
      if (list) list.push(a); else moves.set(target, [a])
      if (a.playState === 'running' && a.startTime !== null && target instanceof HTMLElement) stood.set(a, { frames: stood.get(a)?.frames ?? (a.effect as KeyframeEffect).getKeyframes() as Keyframe[], timing: a.effect!.getTiming(), start: Number(a.startTime), rate: a.playbackRate, width: target.offsetWidth, height: target.offsetHeight })
    }
    // One that was drawn anew in this very frame, in its own place, goes on where it was: he sees no difference.
    const anew = new Map<string, Track>()
    for (const [key, t] of tracks) if (key instanceof Element && !key.isConnected) anew.set(kind(key), t)
    const part = (a: Animation) => (a.effect as KeyframeEffect).pseudoElement ?? ''
    // What a whole move went by on unseen.
    const unseen = begun.splice(0).flatMap(({ on, over }) => over(moves.get(on) ?? []) ? [on] : [])
    const time = Number(document.timeline.currentTime)
    const see = (key: Element | string, el: Element, which: string, seen: number, by: Animation[], held: string, light: number, size: number, spot?: { x: number; y: number; moved: boolean; carried: boolean; behind: boolean; drawn: boolean }) => {
      now.add(key)
      const was = tracks.get(key), prior = !was && !which && anew.size ? anew.get(kind(el)) : undefined
      const t: Track = was ?? { ...(prior ?? { ledOff: left.get(kind(el) + which) ?? -1e9, came: -1e9, said: '', fell: -1e9, full: 0, spots: [], thin: whole() }), last: { seen: frame === 1 ? seen : prior?.last.seen ?? 0, by, held, light, size } }
      if (!was) tracks.set(key, t)
      // A move over by the clock, and the page has not ticked yet: he sees it where that led, and WebKit says where it once stood.
      if (by.some((a) => ends.get(a)! <= performance.now())) return void (t.last = { ...t.last, by })
      // (Of a box that grew or shrank there is another share to see, and nothing of it came or went.)
      const before = t.last.seen, change = Math.abs(size - t.last.size) > 2 ? 0 : seen - before, gone = t.ledOff
      // Led by the same move in both frames, or put there by the finger.
      const led = (was && t.last.by.some((a) => by.includes(a))) || (byFinger && held !== '' && held !== t.last.held)
      const live = by.filter((a) => a.playState === 'running' || a.pending), { went } = t
      if (went) {
        const same = by.some((a) => went.by.includes(a)), back = seen - went.seen >= EDGE && (same || !by.length)
        if (back) told.push({ el, key, how: 'early', frames: went.frames })
        if (back || !same) t.went = undefined
      }
      if ((change < 0 && led) || live.some((a) => way(a) === 'off')) t.ledOff = frame
      else if (change <= -EDGE && live.some((a) => way(a) === 'here' && brings(a))) {
        // It came at once, and now goes to where its move begins: a flash if that brings it. What hangs on another thing leaves as
        // that goes to its own place. (Another thing comes in the same box, for one that stood there: no flash.)
        if (frame - t.came <= SHORT && t.said === text(el)) t.went = { by: live, seen, frames: frame - t.came }
      } else if (!led && change <= -EDGE) { t.fell = frame; t.full = before }
      // Nothing leads it here now, the move it was in did not either, and none went by in between.
      if (!led && change >= EDGE && !live.some((a) => way(a) === 'here') && !(was && t.last.by.some((a) => way(a) === 'here')) && !unseen.some((on) => on.contains(el))) {
        if (before <= 0.6 && frame - gone < LATELY) told.push({ el, key, how: 'again', frames: 0 })
        else if (frame - t.fell <= SHORT && t.full >= 0.5) told.push({ el, key, how: 'out', frames: frame - t.fell })
        // What comes behind another thing is not seen to come.
        if (which || onTop(el)) { t.came = frame; t.said = text(el) }
      }
      t.last = { seen, by, held, light, size }
      if (!spot) return
      if (spot.drawn) {
        t.thin.from ||= performance.now()
        if (light < 0.99) t.thin = { least: Math.min(t.thin.least, light), from: t.thin.from, until: performance.now() + 1 }
      }
      const s = t.spots
      s.push({ ...spot, time, clock: performance.now(), seen: spot.behind ? 0 : seen, finger: byFinger, by })
      // The finger went one way since the last frame, and it the other, further than its own move had it going.
      const [b, a] = s.slice(-3)
      if (byFinger && s.length > 2 && spot.moved && a!.moved && Math.min(a!.seen, seen) > 0.1) for (const along of ['x', 'y'] as const) {
        const step = spot[along] - a![along], rate = Math.abs(a![along] - b![along]) / Math.max(a!.time - b!.time, 8)
        if (Math.abs(pulled[along]) > 2 * LEAP && step * pulled[along] < 0 && Math.abs(step) > 2 * LEAP + 2 * rate * (time - a!.time)) told.push({ el, key, how: 'leapt', frames: Math.round(Math.abs(step)) })
      }
      if (s.length > 4) s.shift()
      if (s.length < 4 || s.some((at) => at.finger) || !s.some((at, i) => i && at.moved) || !(Math.min(s[1]!.seen, s[2]!.seen) > 0.1)) return
      const step = (i: number) => Math.hypot(s[i]!.x - s[i - 1]!.x, s[i]!.y - s[i - 1]!.y), took = (i: number) => Math.max(s[i]!.time - s[i - 1]!.time, 8)
      // (In a frame that came late it has gone far, and so has a quick move drawn on few: the same one leads it there.)
      const same = s[2]!.by.some(brings) && s[1]!.by.length === s[2]!.by.length && s[2]!.by.every((a) => s[1]!.by.includes(a))
      if (same || took(2) > LATE || step(2) <= LEAP + 2 * took(2) * Math.max(step(1) / took(1), step(3) / took(3))) return
      // Another one leads it now, and sets off fast: does it begin where the thing was, or on the way it still went from there?
      const from = s[2]!.by.length ? would(el, s[2]!.by, s[1]!.time) : s[2]!, least = LEAP + took(2) * step(1) / took(1)
      if (!from || Math.hypot(from.x - s[1]!.x, from.y - s[1]!.y) <= least) return
      const on = ahead(s[1]!.by, s[1]!.time, s[2]!.clock)
      // What the app draws under his finger (a height), and is not carried by it, comes some frames later: it has his way to make up,
      // also where a move of the stylesheet still brings it.
      if (!s[1]!.carried) for (const { x, y, clock } of stroked) if (clock > s[1]!.clock - BEHIND) { on.x += x; on.y += y }
      const off = (along: 'x' | 'y') => { const by = from[along] - s[1]![along]; return by - Math.max(Math.min(0, on[along]), Math.min(by, Math.max(0, on[along]))) }
      const far = Math.hypot(off('x'), off('y'))
      if (far > least) told.push({ el, key, how: 'leapt', frames: Math.round(far) })
    }
    type Clip = { l: number; t: number; r: number; b: number }
    const all: Clip = { l: 0, t: 0, r: wide, b: high }
    // What takes its place behind something else is not seen to leap there: none of so many places of the window shows it.
    const shows = Array.from({ length: 48 }, (_, i) => { const [x, y] = [(i % 6 + 0.5) * wide / 6, (Math.floor(i / 6) + 0.5) * high / 8]; return { x, y, top: document.elementFromPoint(x, y) } })
    const covered = (el: Element, at: Clip) => {
      const here = shows.filter(({ x, y }) => x > at.l && x < at.r && y > at.t && y < at.b)
      return here.length > 1 && !here.some(({ top }) => !top || el.contains(top) || top.contains(el)) && !el.closest('[inert]')
    }
    const walk = (el: Element, light: number, clip: Clip, by: Animation[], held: string, behind: boolean) => {
      const s = getComputedStyle(el)
      if (s.display === 'none') return
      const own = moves.get(el)?.filter((a) => !part(a))
      if (own?.length) by = [...by, ...own]
      if (el instanceof HTMLElement && el.style.length) held += el.style.cssText
      light *= Number(s.opacity)
      const r = el.getBoundingClientRect(), at = s.position === 'fixed' ? all : clip
      const cut = { l: Math.max(at.l, r.left), t: Math.max(at.t, r.top), r: Math.min(at.r, r.right), b: Math.min(at.b, r.bottom) }
      // (What is 40 px wide is a hair less on its way.)
      if (r.width > 39 && r.height > 23 && el !== document.body) {
        behind ||= s.pointerEvents !== 'none' && covered(el, cut)
        const room = Math.min(r.width, wide) * Math.min(r.height, high)
        const carried = el instanceof HTMLElement && el.style.transform !== ''
        const moved = Boolean(own?.some((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => DRAWN.some((name) => name in k))) || carried)
        see(el, el, '', s.visibility === 'visible' ? light * Math.max(0, cut.r - cut.l) * Math.max(0, cut.b - cut.t) / room : 0, by, held, light, el instanceof HTMLElement ? el.offsetWidth + el.offsetHeight : 0, { x: r.left, y: r.top, moved, carried, behind, drawn: s.visibility === 'visible' && cut.r - cut.l > 1 && cut.b - cut.t > 1 })
        // The dark behind it is a part only the stylesheet draws.
        if (r.width * r.height >= wide * high / 2) for (const which of ['::before', '::after']) {
          const p = getComputedStyle(el, which)
          if (p.content === 'none' || p.content === 'normal' || !/fixed|absolute/.test(p.position) || !(parseFloat(p.width) * parseFloat(p.height) >= wide * high / 2)) continue
          if (!pseudo.has(el)) pseudo.set(el, String(++pseudos))
          see(`${pseudo.get(el)}${which}`, el, which, light * Number(p.opacity) * (p.visibility === 'visible' ? 1 : 0), [...by, ...(moves.get(el) ?? []).filter((a) => part(a) === which)], held, light, 0)
        }
      }
      clip = s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.clipPath !== 'none' ? cut : at
      for (const child of el.children) if (child.localName !== 'svg') walk(child, light, clip, by, held, behind)
    }
    walk(document.body, 1, all, [], '', false)
    for (const [key, t] of tracks) {
      if (now.has(key)) continue
      // Out of the page. Made anew a moment later, it is the same thing.
      if (key instanceof Element && frame - t.ledOff < LATELY) left.set(kind(key), t.ledOff)
      tracks.delete(key)
    }
    for (const { el, key, how, frames } of told) {
      if (el instanceof HTMLElement && el.dataset['planted']) { if (el.dataset['planted'] === how && !state.planted.includes(how)) state.planted.push(how); continue }
      if (told.some((o) => o.el !== el && o.el.contains(el)) || (typeof key !== 'string' && glass(el)) || !onTop(el)) continue
      // A list is laid out anew while the words in it stay where they are.
      if (how === 'leapt' && /auto|scroll/.test(getComputedStyle(el).overflowY) && !told.some((o) => o.how === how && o.el !== el && el.contains(o.el))) continue
      state.found.push({ how, what: name(el) + (typeof key === 'string' ? key.replace(/^\d+/, '') : ''), at: Math.round(performance.now() - started), frames })
    }
    state.frames++
    first()
    next()
  }
  // Read as the frame is drawn, after all the page does in it (leaps-kit.ts).
  const next = () => { requestAnimationFrame(() => { const last = new ResizeObserver(() => { last.disconnect(); look() }); last.observe(document.documentElement) }) }
  next()
  return looked
}
