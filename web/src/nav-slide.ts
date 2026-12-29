// The slides of a phone's list, chats and pages, and of an iPad's whole pages: one runs at a time, a
// finger or a second tap takes it over where it is, and what the hub sends waits until it is over.

import { castEdge } from './edge.ts'
import { leadsAway, pressesKept, underShields } from './layers.ts'
import { byTheClock } from './motion.ts'
import { navFrame, navTiming, pageFrame } from './nav-motion.ts'
import { store } from './store.ts'
import { takenOff } from './taken-off.ts'
import { isPhone } from './viewport.ts'

// What a finger moves gets a layer of its own for as long as it is moved: the compositor then only
// slides what is already drawn. Without one, each move of the finger has the whole chat (or the
// list) drawn again before it can be shown where it now is, which is what made a swipe stutter
// where a tap on Back, which the compositor runs by itself, did not.
const LIFTED = 'transform, filter'
export const lift = (...els: Array<HTMLElement | null | undefined>) => { for (const el of els) if (el && el.style.willChange !== LIFTED) el.style.willChange = LIFTED }
export const lower = (...els: Array<HTMLElement | null | undefined>) => { for (const el of els) if (el) el.style.willChange = '' }
// The --nav token in ms (the build may write it in seconds).
const navMs = (name = '--nav') => {
  const token = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return (parseFloat(token) || 0) * (token.endsWith('ms') ? 1 : 1000)
}
let navRun: { to: number; from: number; anims: Animation[]; /** The page of the second kind it moves; none for a chat. */ page?: Element; /** With a page: where the slide it opened over was going, already said. */ over?: number; end?: () => void; held?: boolean; release?: () => void; then?: () => void } | null = null
/** Whether a slide is under way. */
export const navSliding = () => Boolean(navRun)
/** Whether a slide is under way, or a finger drags a chat, the list or a page. */
export const navMoves = () => Boolean(navRun || 'stack' in document.documentElement.dataset || 'paging' in document.documentElement.dataset || document.querySelector('.app > .chat[data-swiping]'))
/** `run` once nothing moves (`navMoves`). Returns what calls it off. `unseen`: at once in a page nobody sees. No picture is drawn
 *  there to wait for, and what is drawn before he comes to it does not hold up his first moment in it. */
export function whenStill(run: () => void, unseen = false): () => void {
  if (unseen && document.hidden) {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => { port1.close(); run() }
    port2.postMessage(0)
    return () => port1.close()
  }
  const look = () => { if (navMoves()) frame = requestAnimationFrame(look); else run() }
  let frame = requestAnimationFrame(look)
  return () => cancelAnimationFrame(frame)
}
// Where a running slide is now; it stops there and hands its place back.
export function navStop(): number | null {
  const run = navRun
  if (!run) return null
  navRun = null
  const eased = byTheClock(run.anims.slice(0, 1), () => run.anims[0]?.effect?.getComputedTiming().progress)
  put(run)
  return run.from + (run.to - run.from) * (eased ?? 1)
}
function put(run: NonNullable<typeof navRun>) {
  run.release?.()
  run.end?.()
  for (const a of run.anims) a.cancel()
  if (navRun && !navRun.page) return
  delete document.documentElement.dataset['stack']
  delete document.documentElement.dataset['navPop']
}
/** A chat (`stack`) or a page (`paging`) is on its way. Said on the root, and on the still copies (chat-stack.ts), which see
 *  nothing of the root: what hangs on it in a chat or a page does the same in its copy. One made in this moment is styled
 *  first as it was, or what goes in it would have nowhere to set off from. */
function say(mark: 'stack' | 'paging', word = '') {
  const copies = [...document.querySelectorAll<HTMLElement>('.chat-ghost')]
  for (const copy of copies) void getComputedStyle(copy).opacity
  for (const el of [document.documentElement, ...copies]) el.dataset[mark] = word
}
// `end` runs when the slide finishes or is cut short by another one. `top` is moved in the
// chat's place: a chat over the one before it (chat-stack.ts).
// `then`: what the slide shows is only said once it is over (the end of a swipe). Said at the
// start, the page drew the list or the chat again while the slide was setting off, the slide's
// first frame came after that and was most of the way there: on the iPhone a let-go moved
// 150 to 250 pt in one frame. The slide holds its last frame until the page has caught up
// (the next slide asked for to the same place lets it go), or goes back (taken-off.ts).
// `alike`: chat over chat, and both have the connection's pill in the same place (App.tsx OfflineNotice): it stands still.
export function navSlide(from: number, to: number, end?: () => void, top?: HTMLElement, then?: () => void, velocity = 0, alike = false) {
  if (navRun?.over === to && !end) return
  if (navRun?.to === to && !navRun.page && !end) {
    if (navRun.held) navStop()
    return
  }
  // A page on its way is another place: a chat's slide does not go on from it.
  const was = navRun?.page, at = navStop()
  if (!was) from = at ?? from
  const root = document.documentElement
  const page = top ?? document.querySelector<HTMLElement>('.app > .chat')
  const style = getComputedStyle(root)
  // The end of a swipe has less of the way to go and takes less time, never under half, and sets
  // off at the finger's speed (navTiming).
  // A whole pop (Back to the list or the chat before, not a finger's let-go) on Discord's Back (--nav-back).
  const back = from === 0 && to === 1 && !velocity && style.getPropertyValue('--nav-back').trim() !== ''
  const { duration: ms, easing } = back
    ? { duration: navMs('--nav-back'), easing: style.getPropertyValue('--nav-back-ease').trim() || 'ease-in-out' }
    : navTiming(navMs(), style.getPropertyValue('--nav-ease').trim() || 'ease-out', from, to, velocity)
  if (!page || !(ms > 0) || (from === to && !then)) {
    end?.()
    return void then?.()
  }
  // Pulled the whole way by the finger, it has none left to go, and stands there until the page has caught up (`then`).
  const timing = { duration: from === to ? 0 : ms, easing, fill: 'both' as const }
  const run: NonNullable<typeof navRun> = { from, to, end, then, anims: [page.animate([navFrame(from), navFrame(to)], timing), castEdge(page, from, to, timing)] }
  // Taken over from a finger: it runs from the let-go, not from its first frame drawn, which would
  // hold the chat still for a frame where the finger left it before it set off (item 40b).
  if (velocity) for (const x of run.anims) x.startTime = document.timeline.currentTime
  else seenWhole(run)
  // What the hub sends meanwhile is told to the page once the slide is over (store.hold).
  run.release = store.hold()
  navRun = run
  say('stack', alike ? 'alike' : '')
  // It is inherited by everything in the chat, which is all styled again for it (styles/11-phone-stack.css): done once the
  // slide's first frame is out, and the compositor moves it. Before it, that was all the first frame waited for.
  if (to > from && !top) requestAnimationFrame(() => requestAnimationFrame(() => { if (navRun === run) root.dataset['navPop'] = '' }))
  rest(run)
}
// WebKit counts a move from the first look at a style in the task that sets it off, not from the picture that shows it first: what
// the page had still to do before that was lost of it. A chat opened from an iPhone's list was 62% of its way in when it was
// first seen. So the frame that draws a slide first has it where one stands on a page with nothing else to do: a picture in.
const PICTURE_MS = 1000 / 60
function seenWhole(run: NonNullable<typeof navRun>) {
  requestAnimationFrame(() => {
    if (navRun !== run) return
    const from = Number(document.timeline.currentTime) - PICTURE_MS
    for (const x of run.anims) if (x.startTime !== null && Number(x.startTime) < from) x.startTime = from
  })
}
// At its end a slide hands its place back, or holds it until the page has caught up (`then`).
function rest(run: NonNullable<typeof navRun>) {
  void Promise.all(run.anims.map((x) => x.finished)).then(() => {
    if (navRun !== run) return
    if (!run.then) return void navStop()
    run.held = true
    run.release?.()
    run.then()
    // Where it went is where he is: the list, or the chat.
    const there = () => (document.querySelector('.sidebar.open') !== null) === (run.to === 1)
    takenOff(() => navRun !== run || there(), () => navSlide(run.to, run.to ? 0 : 1), () => { if (navRun === run) navStop() })
  }, () => {})
}

// A slide that says where it went only once it is over (`then`: Back, or a let-go swipe, to the
// list) overtaken by a choice made meanwhile: a row tapped while the list was still sliding in.
// Its word is dropped and it turns back to the chat from where it is. Without this the list was
// said open as the slide ended, over the chat just tapped, which then never showed.
export function navTurn(to: number): boolean {
  const run = navRun
  if (!run?.then || run.held) return false
  run.then = undefined
  if (run.to !== to) navSlide(run.from, to)
  return true
}

// The same slide overtaken by a page (the bell pressed while the list is still coming): it goes on by itself under
// the page, and its word is for the page's slide to give, once that has begun: said, it asks for the slide it was
// (`over`). Dropped with the slide, the list was never open, and closing Notifications showed the chat he had left.
function navUnder() {
  const run = navRun
  if (!run?.then || run.page) return null
  navRun = null
  void Promise.all(run.anims.map((x) => x.finished)).then(() => put(run), () => {})
  return { to: run.to, tell: run.held ? undefined : run.then }
}

// Discord's second kind of page (Notifications, Search, Pinned messages: PanelFrame's `page` form). What it was
// opened from goes with it (pageFrame), on --page both ways: a phone's list or chat, an iPad's whole app (with a
// chat's page in it, under its Search), or the page in whose place it is drawn (Bookmarks from Notifications). That
// one is no longer in the app by then: it is kept as it was drawn, for the slide in and for the way back, until it is again.
type Kept = { page: HTMLElement; scrolls: Array<[Element, number]> }
const parents = new WeakMap<Element, Kept>()
let leaving: Kept | null = null
let shown: HTMLElement | null = null
const unshow = () => { shown?.remove(); shown = null }
/** A page is about to be taken away: the one drawn in its place in this moment may be its own, or what it was opened from. */
export function pageLeaves(page: HTMLElement) {
  const now = leaving = { page, scrolls: [...page.querySelectorAll('.panel-body')].map((el): [Element, number] => [el, el.scrollTop]) }
  queueMicrotask(() => { if (leaving === now) leaving = null; pageRests(page) })
}
function beneath(page: HTMLElement): HTMLElement[] {
  const parent = parents.get(page)
  if (parent) {
    if (shown !== parent.page) {
      unshow()
      shown = parent.page
      shown.inert = true
      shown.style.transform = shown.style.filter = ''
      page.before(shown)
      for (const [el, top] of parent.scrolls) el.scrollTop = top
      // Put back, all in it would come once more.
      for (const a of shown.getAnimations({ subtree: true })) if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish()
    }
    return [parent.page]
  }
  return app(page)
}
// What of the app itself is under a page.
function app(page: HTMLElement): HTMLElement[] {
  if (isPhone()) {
    // The list or the chat: where a slide still under way is going, else where he is.
    const list = navRun?.then ? navRun.to === 1 : document.querySelector('.sidebar.open') !== null
    return [document.querySelector<HTMLElement>(list ? '.sidebar' : 'main > .chat, .app > .chat, section.chat')].filter((el) => el !== null)
  }
  // The panes, and a panel over them. What floats over the app (the skip link, a notice, a tip) stays where it is:
  // it may stand, or be kept off the screen, by a transform of its own.
  return [...(page.parentElement?.children ?? [])].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== page && el.getClientRects().length > 0 &&
    (el.matches('.side-panel, .panel-shield') || getComputedStyle(el).position !== 'fixed'))
}
/** A page under a finger: `at` puts it at a place from 0 (it fills the screen) to 1 (off to the right), with what is beneath. */
export function pageHold(page: HTMLElement) {
  let under: HTMLElement[] = []
  return {
    /** Takes it over from a slide: where it is now. */
    take: () => {
      const same = navRun?.page === page, at = navStop()
      under = beneath(page)
      return same ? (at ?? 0) : 0
    },
    at(p: number) {
      const frame = pageFrame(Math.min(1, p))
      if (!('paging' in document.documentElement.dataset)) say('paging')
      lift(page, ...under)
      page.style.transform = frame.page.transform
      for (const el of under) Object.assign(el.style, frame.under)
    },
    /** Let go at `p`: on to `to`, setting off at the finger's speed (screen widths per ms). */
    go: (p: number, to: 0 | 1, velocity: number, end?: () => void) => slidePage(page, under, p, to, velocity, end),
  }
}
/** Another page is still on its way in over this one: a finger beside that one is not for this. */
export const pageCovered = (page: Element) => Boolean(navRun?.page && navRun.page !== page && !navRun.to)
/** A finger draws the page down, off what it was opened from. Still on its way in, it goes on to its place from where it is,
 *  and what lies beneath with it. */
export function pageDrawn(page: HTMLElement) {
  const from = navRun?.page === page ? navStop()! : 0, under = from || parents.has(page) ? beneath(page) : []
  if (!from) return
  const timing = pageTiming(from, 0)
  // (Its transform is the finger's.)
  page.animate({ translate: [`${from * 100}%`, '0'] }, timing)
  for (const el of under) el.animate([pageFrame(from).under, pageFrame(1).under], timing)
}
/** Drawn down, it is back at its place, or gone: nothing lies beneath it any more. (Taken sideways by now, it does until that is over.) */
export const pageRests = (page: Element) => { if (shown && shown === parents.get(page)?.page && !('paging' in document.documentElement.dataset)) unshow() }
let stands = false
/** A page that `draw` brings is there at once: what lay over it moves instead. */
export function pageStands(draw: () => void) {
  stands = true
  draw()
  stands = false
}
/** Brings a page in, or takes it off. Null where nothing moves: with reduced motion, and where the page takes the
 *  place of another. `child`: it was opened from the page in whose place it is drawn. `stays`: taken off, it was not closed. */
export function pageSlide(page: HTMLElement, out: boolean, child = false, stays?: () => void): Promise<void> | null {
  const was = out ? null : leaving
  // The page itself again, for what was kept of it: that can still be on its way there, where the one over it was drawn down.
  if (was && shown && shown === parents.get(was.page)?.page) for (const run of shown.getAnimations()) {
    const effect = run.effect as KeyframeEffect, on = page.animate(effect.getKeyframes() as Keyframe[], effect.getTiming())
    if (run.startTime === null) on.currentTime = run.currentTime; else on.startTime = run.startTime
  }
  if (!out) unshow()
  if (was && child) parents.set(page, was)
  if (!(navMs('--page') > 0) || (was && !child) || (stands && !out)) return null
  return new Promise((done) => slidePage(page, beneath(page), out ? 0 : 1, out ? 1 : 0, 0, done, stays))
}
/** `copy` stands for `page`, which is about to be taken away for something in what it lay over: it goes off as the page
 *  would on Back, and what is beneath comes back with it. */
export function pageGoes(copy: HTMLElement, page: HTMLElement) {
  slidePage(copy, app(page), 0, 1, 0, () => copy.remove())
}
/** A page that goes takes no press any more. A finger on what is left of it is for what will stand in that place, so the press
 *  (the last one) is made once the page is gone. The same with one beside it, where what lies beneath cannot take it yet: the
 *  app has the page for open until then, or only a still copy lies there. A clear shield over it all takes them. (`beneath`:
 *  what he sees there is on its way to its place with this, and is pressed where it will stand.)
 *  `his`: what lies beneath is his at once (a page of Settings). There is no shield then, and a press beside the page goes
 *  through. Returns what ends it: with the page `gone`, the press is made. */
export function goingShield(page: Element, beneath: Element | null = shown, his = false): (gone: boolean) => void {
  const presses = pressesKept(), heard = new AbortController(), el = document.createElement('div')
  const press = (e: MouseEvent) => {
    const { clientX: x, clientY: y } = e, { left, top } = page.getBoundingClientRect(), on = x >= left && y >= top
    // (A key presses what has the focus.)
    if (his && (!e.detail || !on)) return presses.drop()
    e.preventDefault()
    e.stopImmediatePropagation()
    const seen = underShields(x, y), at = on ? x : beneath && x - new DOMMatrix(getComputedStyle(beneath).transform).m41
    presses.keep(e, () => (at === null ? seen : document.elementFromPoint(at, y)))
  }
  leadsAway()
  if (his) window.addEventListener('click', press, { capture: true, signal: heard.signal })
  else {
    el.className = 'going-shield'
    el.setAttribute('aria-hidden', 'true')
    // (From a chat the next swipe goes on, to the one before that.)
    if (!page.matches('.chat')) el.dataset['swipe'] = 'off'
    el.onclick = press
    document.body.append(el)
  }
  const end = (gone: boolean) => {
    clearTimeout(late)
    heard.abort()
    el.remove()
    if (gone) presses.made()
  }
  // Whatever a way out comes to, the app is never without his presses for longer.
  const late = window.setTimeout(end, 8000, false)
  return end
}
const pageTiming = (from: number, to: number, velocity = 0) => navTiming(navMs('--page'), getComputedStyle(document.documentElement).getPropertyValue('--page-ease').trim() || 'ease-out', from, to, velocity)
function slidePage(page: HTMLElement, under: HTMLElement[], from: number, to: 0 | 1, velocity: number, end?: () => void, stays?: () => void) {
  const same = navRun?.page === page, was = navUnder(), at = navStop()
  if (same) {
    from = at ?? from
    // The slide it turns round from has just taken away what it was opened from.
    under = beneath(page)
  }
  // (A copy that goes lies over the app itself, which has every press at once.)
  const root = document.documentElement, shield = to && !page.matches('.chat-ghost') ? goingShield(page) : null
  const settle = () => {
    delete root.dataset['paging']
    // A page that has gone stays off the screen until it is taken away, and what it was opened from until it is back.
    page.style.transform = to && page.isConnected ? pageFrame(1).page.transform : ''
    for (const el of under) el.style.transform = el.style.filter = ''
    lower(page, ...under)
    const was = shown
    if (!to) unshow()
    else if (was) window.setTimeout(() => shown === was && unshow(), 1000)
    end?.()
    if (to) takenOff(() => !page.isConnected || navRun?.page === page, () => {
      shield?.(false)
      stays?.()
      slidePage(page, beneath(page), 1, 0, 0)
    }, () => shield?.(!page.isConnected))
  }
  const { duration, easing } = pageTiming(from, to, velocity)
  if (!(duration > 0) || from === to) return settle(), was?.tell?.()
  say('paging')
  const timing = { duration, easing, fill: 'both' as const }
  const [a, b] = [pageFrame(from), pageFrame(to)]
  const run: NonNullable<typeof navRun> = { from, to, page, over: was?.to, end: settle, anims: [page.animate([a.page, b.page], { ...timing, id: 'page-move' }), ...under.map((el) => el.animate([a.under, b.under], timing))] }
  if (velocity) for (const x of run.anims) x.startTime = document.timeline.currentTime
  else seenWhole(run)
  run.release = store.hold()
  navRun = run
  rest(run)
  was?.tell?.()
}
