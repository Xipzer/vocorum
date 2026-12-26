// Motion that never ends (an agent's working dots, the busy halo in the list, a running step's
// shimmer, a spinner) is held to a pace it can be seen at, and held still while nobody looks.
//
// Left to the browser, each such animation makes the page draw a new frame at the display's full
// rate for as long as it runs: 360 frames a second on a 360 Hz monitor, each a full trip through the
// GPU process, for a dot two pixels high. On such a monitor that was 27% of a core in the
// WebView2 GPU process and 32% in the page while a thread was only being read. So on a display
// faster than FAST_HZ each endless animation is taken over from the browser when it starts (paused)
// and stepped on by one clock at AMBIENT_HZ: the page draws AMBIENT_HZ frames a second, and the
// motion looks as it does on an ordinary display. At FAST_HZ and under the browser keeps its own
// pace: nothing changes there (Apple's 120 Hz screens move such motion in the system's compositor).
//
// While the app's window is not the one in use (another window has the focus, or the app is hidden)
// the clock stops and the root carries data-still, which holds endless motion the browser paces as
// well (styles/52-accessibility.css, --ambient): a still page draws nothing. It moves again the
// moment the window is used, from where it held.
//
// Nor does it run where it is out of view: the outlines above nearly every chat, which stand for the page before the
// one that is loaded, a busy thread further down the list. Its element carries data-unseen meanwhile.

export const AMBIENT_HZ = 60
export const FAST_HZ = 120

// So it moves already as it comes into view.
const NEAR = '200px'

const endless = (a: Animation) => (a.effect?.getComputedTiming().iterations ?? 1) === Infinity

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
  // Each animation taken over, with the clock time and its own time when it was last stepped.
  const held = new Map<Animation, { at: number; time: number }>()
  let clock = 0
  let fast = false
  let measuring = 0
  const now = () => performance.now()
  const still = () => 'still' in root.dataset
  const away = new WeakSet<Element>(), watched = new WeakSet<Element>()
  const seen = (a: Animation) => { const el = (a.effect as KeyframeEffect | null)?.target; return !el || !away.has(el) }
  const view = new IntersectionObserver((entries) => {
    const t = now()
    for (const { target, isIntersecting } of entries) {
      target.toggleAttribute('data-unseen', !isIntersecting)
      if (!isIntersecting) { away.add(target); continue }
      away.delete(target)
      for (const [a, last] of held) if ((a.effect as KeyframeEffect | null)?.target === target) last.at = t
    }
    startClock()
  }, { rootMargin: NEAR, scrollMargin: NEAR } as IntersectionObserverInit)
  const watch = (animations: Animation[]) => {
    for (const a of animations) {
      const el = endless(a) ? (a.effect as KeyframeEffect | null)?.target : undefined
      if (!el || watched.has(el)) continue
      watched.add(el)
      view.observe(el)
    }
  }
  const step = () => {
    const t = now()
    // First every state is read, then every time is set: reading one after a time was set would
    // make the browser bring its styles up to date again, once per animation instead of once a
    // step. One that CSS took away (its element left, or lost the rule) is let go: stepped on, it
    // would come back.
    for (const a of held.keys()) if (a.playState === 'idle') held.delete(a)
    let moved = false
    for (const [a, last] of held) {
      if (!seen(a)) continue
      moved = true
      last.time += t - last.at
      last.at = t
      a.currentTime = last.time
    }
    if (!moved) stopClock()
  }
  const startClock = () => {
    if (!clock && !still() && [...held.keys()].some(seen)) clock = window.setInterval(step, 1000 / AMBIENT_HZ)
  }
  const stopClock = () => {
    if (clock) window.clearInterval(clock)
    clock = 0
  }
  const take = (animations: Animation[]) => {
    if (!fast) return
    // What left while the clock stood: nothing holds its element.
    for (const a of held.keys()) if (a.playState === 'idle') held.delete(a)
    const t = now()
    for (const a of animations) {
      if (held.has(a) || !endless(a) || a.playState === 'idle') continue
      const time = Number(a.currentTime ?? 0)
      a.pause()
      held.set(a, { at: t, time })
    }
    startClock()
  }
  const release = () => {
    stopClock()
    for (const a of held.keys()) if (a.playState !== 'idle') a.play()
    held.clear()
  }
  // A CSS animation announces itself when it starts, paused or not; its element's own animations
  // and its pseudo-elements' are taken then.
  const started = (e: Event) => {
    const el = e.target
    if (!(el instanceof Element)) return
    const animations = el.getAnimations({ subtree: true })
    watch(animations)
    take(animations)
  }
  // The display's rate, from the gaps between a few frames: the third shortest, since a frame that
  // comes late spans two or more of the display's own, and none comes early. Read again each time
  // the window comes into use, since it may be on another screen.
  const measure = () => {
    if (measuring) return
    const gaps: number[] = []
    let last = 0
    const frame = (t: number) => {
      if (last) gaps.push(t - last)
      last = t
      if (gaps.length < 12 && !still()) {
        measuring = requestAnimationFrame(frame)
        return
      }
      measuring = 0
      if (gaps.length < 12) return
      const gap = gaps.sort((a, b) => a - b)[2]!
      const wasFast = fast
      fast = 1000 / gap > FAST_HZ * 1.1
      if (fast && !wasFast) take(document.getAnimations())
      else if (!fast && wasFast) release()
    }
    measuring = requestAnimationFrame(frame)
  }

  const update = () => {
    if (document.visibilityState !== 'visible' || !document.hasFocus()) {
      root.dataset['still'] = ''
      stopClock()
      return
    }
    delete root.dataset['still']
    // Its own times start again from now: held time does not jump ahead.
    const t = now()
    for (const last of held.values()) last.at = t
    startClock()
    measure()
  }
  update()
  watch(document.getAnimations())
  document.addEventListener('animationstart', started, true)
  window.addEventListener('focus', update)
  window.addEventListener('blur', update)
  document.addEventListener('visibilitychange', update)
  return () => {
    if (measuring) cancelAnimationFrame(measuring)
    release()
    view.disconnect()
    document.removeEventListener('animationstart', started, true)
    window.removeEventListener('focus', update)
    window.removeEventListener('blur', update)
    document.removeEventListener('visibilitychange', update)
    delete root.dataset['still']
  }
}
