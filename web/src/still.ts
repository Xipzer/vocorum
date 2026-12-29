// Motion that never ends (an agent's working dots, the busy halo in the list, a running step's
// shimmer, a spinner) is held to a pace it can be seen at, and held still while nobody looks.
//
// Left to the browser, each such animation makes the page draw a new frame at the display's full
// rate for as long as it runs: 360 frames a second on a 360 Hz monitor, each a full trip through the
// GPU process, for a dot two pixels high. On such a monitor that was 27% of a core in the
// WebView2 GPU process and 32% in the page while a thread was only being read. So on a display
// faster than FAST_HZ each endless animation is cut into steps when it starts, AMBIENT_HZ a second:
// the browser's compositor draws only when a step changes something, and the motion looks as it does
// on an ordinary display. The page itself has no part in it (a clock of its own that moved them woke
// it 60 times a second, 9% of a core at 144 Hz for an agent's three dots). At FAST_HZ and under
// nothing changes (Apple's 120 Hz screens move such motion in the system's compositor).
//
// While the app's window is not the one in use (another window has the focus, the app is hidden, the
// screen is locked: screen-lock.ts) each element with endless motion carries data-idles, which holds it
// (styles/52-accessibility.css, --ambient): a still page draws nothing. It moves again the moment the
// window is used, from where it held. The root says so too (data-still), but nothing inherited hangs on that: every
// element of the page was styled anew for it as he left and as he came back, and an iPhone's app stands still until the
// page has drawn its first picture.
//
// Nor does it run where it is out of view: the outlines above nearly every chat, which stand for the page before the
// one that is loaded, a busy thread further down the list. Its element carries data-unseen meanwhile. Under a phone's
// other pane (pane-rest.ts) it carries data-rests.
//
// Paused is not enough on Apple's systems. What moves or grows there without end is moved by the system, on a layer of its
// own, and for as long as a layer has such a motion the whole screen is drawn anew at its full rate, though all of them are
// paused: 60 pictures a second of a chat in which nothing moved. In steps a motion is the page's own and on no layer. So it
// goes in steps while it is paused (pace): it stands as it stood, no picture is drawn, and it goes on from there by the system.

export const AMBIENT_HZ = 60
export const FAST_HZ = 120
const BEAT = 1000 / AMBIENT_HZ

// A display's rate is read from the middle one of so many gaps between frames: a frame that comes late is one long gap
// among them. Never from the shortest: at 120 Hz WebKit's gaps wander between 5 and 11 ms, and by the short ones that is a
// display of 160 Hz.
export const LOOK = 24
export const fastDisplay = (gaps: number[]) => 1000 / [...gaps].sort((a, b) => a - b)[gaps.length >> 1]! > FAST_HZ * 1.1

// So it moves already as it comes into view.
const NEAR = '200px'
const MOMENT_MS = 1000
const ROUND_MS = 60_000

// What turns in depth: out of the plane of the page.
const IN_DEPTH = /rotate(X|Y|3d)\(|perspective\(|matrix3d\(|translateZ\(/

const endless = (a: Animation) => (a.effect?.getComputedTiming().iterations ?? 1) === Infinity
const targetOf = (a: Animation) => (a.effect as KeyframeEffect | null)?.target
/** Paused by the stylesheet (--ambient). */
const paused = (a: Animation) => Boolean(targetOf(a)?.matches('[data-unseen], [data-rests], [data-idles]'))
// The display is faster than FAST_HZ.
let fast = false
// Each that goes in steps, by this.
const stepped = new WeakSet<Animation>()
const inSteps = (duration: number) => `steps(${Math.max(1, Math.round(duration / BEAT))})`
/** In steps while it is paused, or while the display is a fast one; else as it was made. */
function pace(animations: Iterable<Animation>) {
  const change: Array<[a: Animation, easing: string]> = []
  for (const a of animations) {
    if ((fast || paused(a)) === stepped.has(a)) continue
    if (stepped.has(a)) change.push([a, 'linear'])
    else {
      // Every motion of a stylesheet has its curve in its keyframes. One made with a curve of its own keeps it.
      const { iterations, duration, easing } = a.effect!.getComputedTiming()
      if (iterations === Infinity && easing === 'linear' && a.playState !== 'idle') change.push([a, inSteps(Number(duration))])
    }
  }
  // All are read before one is written: what is read of the next would have the page's styles worked out anew.
  for (const [a, easing] of change) {
    if (!stepped.delete(a)) stepped.add(a)
    a.effect?.updateTiming({ easing })
    if (fast) together(a)
  }
}
// All change on the same beat, or two that change by turns would draw twice as often.
const together = (a: Animation) => void a.ready.then(() => {
  if (a.playState === 'running') a.startTime = Math.round(Number(a.startTime) / BEAT) * BEAT
}, () => {})

// Said on each that moves and not on the pane: --ambient is inherited, and all in the pane would be styled anew for it
// as he opens or leaves a chat.
const under = new WeakMap<Element, Set<Animation>>()
const goUnder = (pane: Element, animations: Animation[]) => {
  const own = animations.filter(endless)
  for (const a of own) {
    targetOf(a)?.setAttribute('data-rests', '')
    under.get(pane)!.add(a)
  }
  pace(own)
}
/** Endless motion in `pane` stands still, also what starts there meanwhile. */
export function stillIn(pane: Element, on: boolean) {
  if (under.has(pane) === on) return
  if (on) {
    under.set(pane, new Set())
    goUnder(pane, pane.getAnimations({ subtree: true }))
  } else {
    const rested = under.get(pane)!
    under.delete(pane)
    for (const el of pane.querySelectorAll('[data-rests]')) el.removeAttribute('data-rests')
    pace(rested)
  }
}

// React listens for every event at its root, asked for or not. Once anything hears an animation's rounds end, Chromium
// brings the page in for some four frames at the end of each, for every endless one, also those its compositor runs
// alone. Nothing here asks for it (tests/stylesheets.test.ts), so the page never listens. Before React's root is made.
export function hearNoRounds() {
  const add = HTMLElement.prototype.addEventListener
  HTMLElement.prototype.addEventListener = function (this: HTMLElement, type: string, ...rest: [EventListenerOrEventListenerObject, (boolean | AddEventListenerOptions)?]) {
    if (!/^(webkit)?animationiteration$/i.test(type)) add.call(this, type, ...rest)
  }
}

/**
 * A short animation over an element that has an endless one, on the same properties. Chromium takes the endless one out
 * of the compositor meanwhile and leaves it out: the page then works out its styles anew at each frame for as long as it
 * runs. It looks again when the time is set, to what it was, and only once the short one is off the element.
 */
export function playOver(el: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
  const run = el.animate(frames, timing)
  run.onfinish = () => {
    run.cancel()
    for (const a of el.getAnimations()) if (endless(a) && a.playState === 'running') a.startTime = a.startTime
  }
  return run
}

export function installStill(root: HTMLElement = document.documentElement) {
  let measuring = 0
  const still = () => 'still' in root.dataset
  const watched = new WeakSet<Element>()
  // WebKit wakes the page at the end of every round of every endless CSS animation, also of those the system moves alone,
  // as soon as anything listens for any word of one: `started` does, and React for all of them. So as many rounds as fill
  // a minute are made one, each drawn as it was, and an agent's three dots wake it three times a minute and not 150.
  // What turns in depth keeps its own rounds. Where such a turn and a fade share one animation, Apple's compositor draws of
  // a long round the fade alone: with nothing else in motion on the page the loading V stood still on an iPhone, while the
  // page took it for turning. Long keyframes in the stylesheet itself stand just the same. Only a film shows it.
  // Motion in steps (the Linux app's signs) stays as it is too: on Apple's systems the page itself draws each step, and on
  // Linux a long round of them costs no less. What the stylesheet says later of a length no longer counts, so with motion
  // reduced each rule takes its animation away (tests/stylesheets.test.ts).
  const long = new WeakSet<Animation>()
  const lengthen = (animations: Animation[]) => {
    const longer: Array<() => void> = []
    for (const a of animations) {
      if (!(a instanceof CSSAnimation) || long.has(a) || !endless(a) || a.playState === 'idle') continue
      const effect = a.effect as KeyframeEffect
      const { duration, direction } = effect.getComputedTiming()
      const rounds = Math.ceil(ROUND_MS / Number(duration))
      if (direction !== 'normal' || rounds < 2 || !Number.isFinite(rounds)) continue
      const one = effect.getKeyframes()
      if (one.some((frame) => /^step/.test(frame.easing) || IN_DEPTH.test(String(frame['transform'])))) continue
      long.add(a)
      longer.push(() => {
        effect.setKeyframes(Array.from({ length: rounds }, (_, r) => one.map(({ computedOffset, ...frame }) => ({ ...frame, offset: (r + computedOffset) / rounds }))).flat())
        // One held before this stands where it stood only in as many more steps.
        effect.updateTiming({ duration: Number(duration) * rounds, ...(stepped.has(a) && { easing: inSteps(Number(duration) * rounds) }) })
      })
    }
    // As in pace: all are read before one is written.
    for (const write of longer) write()
  }
  // Those that belong together (a run's three dots, rising from behind the box) come into sight a few frames apart: one
  // that stood for a moment only goes on where it would be had it not, so they stay in step.
  const stood = new WeakMap<Animation, { began: CSSNumberish; from: number }>()
  // WebKit gives a shape inside a picture no size and the corner of the picture as its place, which may be out of view
  // though all of the picture is seen: its breath stood still for good. So the picture is looked at for each shape in it.
  const shapes = new WeakMap<Element, Set<Element>>()
  const view = new IntersectionObserver((entries) => {
    for (const { target: seen, isIntersecting } of entries) for (const target of [seen, ...(shapes.get(seen) ?? [])]) {
      if (!watched.has(target)) continue
      // One that is gone would be kept by its picture.
      if (target !== seen && !target.isConnected) { shapes.get(seen)!.delete(target); watched.delete(target); continue }
      const all = target.getAnimations({ subtree: true }).filter((a) => targetOf(a) === target && endless(a))
      const own = all.filter((a) => !(a.effect as KeyframeEffect).pseudoElement)
      if (!isIntersecting) for (const a of own) if (a.playState === 'running' && a.startTime !== null) stood.set(a, { began: a.startTime, from: performance.now() })
      target.toggleAttribute('data-unseen', !isIntersecting)
      pace(all)
      if (isIntersecting) for (const a of own) {
        const was = stood.get(a)
        if (was && performance.now() - was.from < MOMENT_MS) void a.ready.then(() => { if (a.playState === 'running') a.startTime = was.began }, () => {})
      }
      if (fast && isIntersecting) for (const a of all) if (stepped.has(a)) together(a)
      if (isIntersecting) inStep(own)
    }
  }, { rootMargin: NEAR, scrollMargin: NEAR } as IntersectionObserverInit)
  const watch = (animations: Animation[]) => {
    for (const a of animations) {
      const el = endless(a) ? targetOf(a) : undefined
      if (!el || watched.has(el)) continue
      watched.add(el)
      const picture = (el as Partial<SVGElement>).ownerSVGElement
      if (picture) shapes.set(picture, (shapes.get(picture) ?? new Set()).add(el))
      // Looked at already, it says again where it is.
      if (picture) view.unobserve(picture)
      view.observe(picture ?? el)
    }
  }
  // The colours of all that nobody hears of go round as one (unheard.css): what begins, or moves again after it stood out
  // of view or with the window, goes on where the one is that has moved the longest.
  const round = (a: Animation) => a instanceof CSSAnimation && a.animationName === 'pearl'
  const inStep = (animations: Animation[]) => {
    const own = animations.filter(round)
    if (own.length) void Promise.allSettled(own.map((a) => a.ready)).then(() => {
      const all = document.getAnimations().filter((a) => round(a) && a.playState === 'running' && a.startTime !== null)
      const first = Math.min(...all.map((a) => Number(a.startTime)))
      for (const a of all) if (a.startTime !== first) a.startTime = first
    })
  }
  // A CSS animation announces itself when it starts, paused or not; its element's own animations
  // and its pseudo-elements' are taken then.
  // Rows that load start theirs by the dozen in one frame. They are taken together at the end of the events, before it is drawn.
  const begun = new Set<Element>()
  let taking = 0
  const started = (e: Event) => {
    if (!(e.target instanceof Element)) return
    begun.add(e.target)
    taking ||= requestAnimationFrame(() => {
      taking = 0
      const all = new Set<Animation>()
      for (const el of begun) {
        const animations = el.getAnimations({ subtree: true }), pane = el.closest('[data-covered]')
        if (pane && under.has(pane)) goUnder(pane, animations)
        for (const a of animations) all.add(a)
      }
      begun.clear()
      watch([...all])
      lengthen([...all])
      if (still()) idle(all)
      pace(all)
      inStep([...all])
    })
  }
  // The display's rate, read again each time the window comes into use, since it may be on another screen.
  const measure = () => {
    if (measuring) return
    const gaps: number[] = []
    let last = 0
    const frame = (t: number) => {
      if (last) gaps.push(t - last)
      last = t
      if (gaps.length < LOOK && !still()) {
        measuring = requestAnimationFrame(frame)
        return
      }
      measuring = 0
      if (gaps.length < LOOK) return
      const wasFast = fast
      fast = fastDisplay(gaps)
      if (fast !== wasFast) pace(document.getAnimations())
    }
    measuring = requestAnimationFrame(frame)
  }

  const idle = (animations: Iterable<Animation>) => { for (const a of animations) if (endless(a)) targetOf(a)?.setAttribute('data-idles', '') }
  const uses = () => {
    delete root.dataset['still']
    for (const el of document.querySelectorAll('[data-idles]')) el.removeAttribute('data-idles')
  }
  const update = () => {
    const all = document.getAnimations()
    if (document.visibilityState !== 'visible' || !document.hasFocus()) {
      root.dataset['still'] = ''
      idle(all)
      pace(all)
      return
    }
    uses()
    pace(all)
    if (fast) for (const a of all) if (stepped.has(a)) together(a)
    inStep(all)
    measure()
  }
  update()
  watch(document.getAnimations())
  lengthen(document.getAnimations())
  document.addEventListener('animationstart', started, true)
  window.addEventListener('focus', update)
  window.addEventListener('blur', update)
  document.addEventListener('visibilitychange', update)
  return () => {
    if (measuring) cancelAnimationFrame(measuring)
    view.disconnect()
    document.removeEventListener('animationstart', started, true)
    cancelAnimationFrame(taking)
    window.removeEventListener('focus', update)
    window.removeEventListener('blur', update)
    document.removeEventListener('visibilitychange', update)
    uses()
    fast = false
    pace(document.getAnimations())
  }
}
