import { setsOff } from './nav-motion.ts'
import { fits } from './window-fits.ts'
import { fromOtherWindow } from './other-window.ts'
// Reduced motion is asked for by the system's setting or by the switch in Accessibility (kept on
// this device), and is one answer for the whole app: reducedMotion() for code, and
// html[data-motion='reduce'] for the stylesheets, set here and before the first paint by
// public/theme.js.

const KEY = 'reduce-motion'
const QUERY = '(prefers-reduced-motion: reduce)'
const listeners = new Set<() => void>()

export const reduceMotionChosen = () => localStorage.getItem(KEY) === 'on'
export const reducedMotion = () => reduceMotionChosen() || fits(QUERY)

export function setReduceMotion(on: boolean) {
  if (on) localStorage.setItem(KEY, 'on')
  else localStorage.removeItem(KEY)
  apply()
}

function apply() {
  const root = document.documentElement, reduced = reducedMotion()
  const before = root.dataset['motion'] && !reduced ? new Set(document.getAnimations()) : undefined
  if (reduced) root.dataset['motion'] = 'reduce'
  else delete root.dataset['motion']
  // What is there has come already. Given back its way in, it came once more: all of Settings, as he switched this off there. (Over long
  // since: WebKit's clock goes back a little with the next picture, and what had only just ended went on.)
  if (before) for (const a of document.getAnimations()) {
    const end = Number(a.effect?.getComputedTiming().endTime)
    if (a instanceof CSSAnimation && !before.has(a) && end < Infinity) a.currentTime = end + 1000
  }
  for (const l of listeners) l()
}

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia(QUERY).addEventListener('change', apply)
  fromOtherWindow([KEY], apply)
  apply()
}

/** Tells `l` when the answer may have changed; returns the unsubscribe. */
export function onReducedMotion(l: () => void) {
  listeners.add(l)
  return () => void listeners.delete(l)
}

// A phone's drawers (the + and emoji drawers, the box riding over them) come and go on one motion:
// --sheet-move, --sheet-out and --sheet-ease (styles/01-tokens-base.css); its pop-up sheets (action
// sheets, the message sheet, the hold preview) on their own, about twice as fast: --popsheet-*.
// Code that moves a sheet itself, or waits for one to finish, reads them here, so a sheet drawn by
// a script and one drawn by the stylesheet keep the same clock.
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
const ms = (value: string, fallback: number) => {
  const n = parseFloat(value)
  if (!Number.isFinite(n)) return fallback
  return /\ds$/.test(value) && !value.endsWith('ms') ? n * 1000 : n
}
export const sheetMotion = () => ({
  move: ms(token('--sheet-move'), 440),
  out: ms(token('--sheet-out'), 440),
  ease: token('--sheet-ease') || 'cubic-bezier(0.3, 0.5, 0.1, 1)',
  outEase: token('--sheet-out-ease') || 'cubic-bezier(0.3, 0.8, 0.28, 1)',
})
export const popSheetMotion = () => ({
  move: ms(token('--popsheet-in'), 360),
  out: ms(token('--popsheet-out'), 160),
  ease: token('--popsheet-in-ease') || 'cubic-bezier(0.3, 1.2, 0.35, 1)',
  outEase: token('--popsheet-out-ease') || 'ease-in',
})

/** How long something moves and on what curve, for what must move in step with it. */
export type Clock = { ms: number; ease: string }

/** A motion the stylesheet gives `el` in two of its custom properties, a length and a curve, for a
 *  script that runs it: no length where motion is reduced, as the stylesheet's own would have. */
export function motionAt(el: Element, length: string, curve: string): Clock {
  const style = getComputedStyle(el)
  return { ms: reducedMotion() ? 0 : ms(style.getPropertyValue(length).trim(), 0), ease: style.getPropertyValue(curve).trim() || 'ease' }
}

/** What is new where something else stood is not to be seen until that has gone so much of its way. */
export const FREE = 0.9

/** What `read` finds with `runs` at their places by the clock. He sees a move go on without the page, which on a busy phone
 *  draws its next frame late, and what the page can say of it until then is old: where it was in the last frame, and once its
 *  time is up WebKit even tells how the thing stood long before, up to its whole way off. That it is late cannot be asked:
 *  WebKit's own clock is on time then, and what it says of a move is not. So each is held at its place for as long as `read`
 *  looks. `at`: the moment to look at, the same for two places that are compared. */
export function byTheClock<T>(runs: Animation[], read: () => T, at = performance.now()): T {
  const held = runs.flatMap((run) => {
    const began = run.startTime, { endTime, progress } = run.effect!.getComputedTiming()
    // (Over, and holding its last frame: that is where it is.)
    if (began === null || !Number.isFinite(endTime) || (run.playState === 'finished' && progress !== null)) return []
    run.startTime = null
    run.currentTime = (at - Number(began)) * run.playbackRate
    return [() => { run.startTime = began }]
  })
  try { return read() } finally { for (const back of held) back() }
}
/** The time and curve of a move, and when it is to have begun: null, with the frame that shows it first. */
export type Pace = { duration: number; easing: string; began: number | null }
// When that frame was, for as long as the browser does not tell. Chromium moves a thing by itself from then on, and says so to the page
// some time later: on a busy one, after the next change.
const shown = new WeakMap<Animation, number>()
/** Sets moves off that something may go on from (goesOn). One that has begun by the clock begins after the time of the frame it is first
 *  drawn in: until then it stands where it sets out from, and not already where it ends. */
export function begin(runs: Animation[], began: number | null) {
  if (began !== null) for (const run of runs) {
    if (['auto', 'none'].includes(run.effect?.getTiming().fill ?? '')) run.effect!.updateTiming({ fill: 'backwards' })
    run.startTime = began
  }
  const el = began === null && (runs[0]?.effect as KeyframeEffect | null | undefined)?.target
  if (!el) return
  // Told of in the frame that shows them, just before: also where that is this one.
  const first = new ResizeObserver(() => {
    first.disconnect()
    for (const run of runs) shown.set(run, performance.now())
  })
  first.observe(el)
}
/** How much of its way `run` still has to go, from 1 to 0, `later` ms from this `moment` by the clock, and for how long. `now`: when that
 *  is; null: it has not been seen to go, or is held. (The page's own clock, `document.timeline`, stands still for as long as the page is at
 *  one thing: `run` goes on.) */
export function stillToGo(run: Animation, later = 0, moment = performance.now()): { left: number; ms: number; now: number | null } {
  const began = run.startTime ?? (run.playState === 'running' && !run.currentTime ? shown.get(run) : undefined)
  const now = began === undefined ? null : Math.max(moment, Number(began))
  // Asked of its like: what the page can say of a move that the browser has is old.
  const like = new Animation(new KeyframeEffect(null, null, run.effect!.getTiming())), at = now === null ? run.currentTime : (now + later - Number(began)) * run.playbackRate
  like.currentTime = at
  return { left: 1 - (like.effect!.getComputedTiming().progress ?? 1), ms: Math.max(0, Number(run.effect!.getTiming().duration) - Number(at)), now }
}
/** What was `from` px off its place as `run` began to take it there, and has `by` px more to go now: from where it is by the clock, as fast
 *  as it goes there, and from this moment on. Undefined: it is there. A busy page shows the change late, and `run` goes on until then:
 *  begun where the page last drew it, or with the page's next frame, all he sees went back by as much. */
export function goesOn(run: Animation, from: number, by: number, ms: number): (Pace & { way: number }) | undefined {
  const step = 8, moment = performance.now(), { left, now } = stillToGo(run, 0, moment), at = from * left, way = at + by
  const speed = (at - from * stillToGo(run, step, moment).left) / step * Math.sign(way)
  if (!at) return undefined
  return { way, ...(speed > 0 ? setsOff(Math.abs(way), speed, ms, 0.58) : { duration: ms, easing: 'ease-in-out' }), began: now }
}
/** `el` as he sees it at this moment, for what goes on from there. */
export const asSeen = <T>(el: Element, read: (style: CSSStyleDeclaration) => T): T => byTheClock(el.getAnimations(), () => read(getComputedStyle(el)))

/** Once what now moves `el`, or anything in it, has come to its end, however late a busy page let it begin. Never a timer
 *  of about its length, which on such a page cuts it short. `only` the moves asked for; the endless ones are never waited for. */
export function moved(el: Element, only: (a: Animation) => boolean = () => true): Promise<unknown> {
  return Promise.allSettled(el.getAnimations({ subtree: true }).filter((a) => only(a) && Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished))
}

/** Puts a sheet where it rests without sliding it there: `apply` writes its place (a half height
 *  measured after it was drawn), and no transition of it or anything in it runs for that change.
 *  Only a move between two places it has stood at is slid. */
export function settleAtOnce(el: HTMLElement, apply: () => void) {
  el.dataset['atOnce'] = ''
  apply()
  // Styled now with no transitions, so dropping the mark changes nothing to transition from.
  void el.offsetHeight
  delete el.dataset['atOnce']
}
