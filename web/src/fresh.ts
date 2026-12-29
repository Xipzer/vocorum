// An open page keeps running the build it loaded, so after the hub is updated a browser tab or
// the Home Screen app would show the old interface until someone reloaded it. Each time the
// connection to the hub comes back, and when the hub says it serves another build, the page asks which build the hub serves now, and moves to it
// when that costs the person nothing: at once if they are not looking (the page is hidden) or have
// only just come back to it, otherwise the next time the page is hidden or has sat untouched for
// five minutes. Never during a call, a recording, an upload or an open shell. Typed drafts survive a reload.
//
// The desktop app moves the same way to a signed interface update its shell has checked and
// stored (UI over the air): it asks the shell whether one is ready, tells it to switch, reloads,
// and once the page has drawn, says so, which keeps that interface; otherwise the shell goes back.
//
// An app that says when it comes to the front (`vocorum:resumed`, feature `resumed`) never moves under him while it is
// open. On a computer it moves while he is away: once its window has been hidden or minimised for two seconds, and for a
// build that comes later in that time as soon as it is there. So the return has nothing to wait for. Only where he finds all
// as he left it: with a menu, a panel, a thread beside the chat, words in another box than the message box, a sound he
// stopped halfway or a press still on its way to the hub, it waits. Tried once for each build, never again and again.
//
// On a phone or tablet the same, but as he leaves: iOS stops the page some moments after the app was put away, and no wait
// would end before he is back. A page that is loading by then it lets go on. So it moves as soon as what is saved at leaving
// is on the device. Until he is back his screen and the system's picture of the app show the page before.
//
// What did not move then moves at the return, and so does a build that came while the app slept. Not on a phone that moves as he
// leaves: the page would load in his hand, and he leaves again soon. Only what has waited for an hour does.
// Not while he is typing in a box (it holds text and has focus) or chooses a file, nor during a
// call, a recording, an upload or an open shell: then the next time it comes to the front. A return after less
// than a second away is not one: a menu, a dialog or a picker of the system took focus for a
// moment (the desktop app counts focus). A switch to another app and back, two seconds, is one.
// On an iPhone and iPad a page that is shown again is such a return, and tells itself so: the app's word comes 0.24 s
// after it at the middle, 0.6 s for one in ten, and until the new page stood he had the old one before him for so much longer.
//
// Where nothing stands there is nothing to lose: "Can't reach the hub", a failure in place of the app, a chat that stays outlines
// (bare.ts). The newer page may be the very cure, so an app moves from there also under his eyes, after 20 s of it. The list beside
// such a chat stands as before after the move, so it holds up nothing once he has let it be for ten seconds; what a reload would take
// from him does (`loses`): a second chat beside it, an open panel or menu, words in a box, a sound. Once for each build. A hub that is
// off or slow leaves the same picture and is no fault of the page: the app says which it is (`ui-caught`, bundles.rs `caught`). A page
// that did not even draw cannot do its part: the app moves it itself (`frees` there).
//
// All this is for updates nobody asked for. After his own press on one the page moves at once, and the next one opens where
// he was (updates.ts).

import { isBare, onBare } from './bare.ts'
import { busy, choosesFile, reloadLoses } from './busy.ts'
import { kept } from './device-db.ts'
import { handOver } from './held-answers.ts'
import { appCan, appPlatform, appReady, invoke, iosApp, native } from './native.ts'
import { keptPress } from './update-press.ts'

const ENTRY = /<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+)"/
const UNTOUCHED = 5 * 60_000
// Arriving back: the page became visible this recently, and nothing has been touched since.
const ARRIVING = 3_000
const TRIED = 'fresh:tried'
// The shortest time away that makes a return to the app (see above).
const AWAY = 1_000
// Hidden this long, he is away and not on his way through.
const GONE = 2_000
// A phone's page takes a build as he leaves. One that could not be taken so for this long is taken at a return.
const OWED = 60 * 60_000
// How long a move waits for copies of what the hub has that are still being written, ms.
const COPIES = 50
const COMPUTERS = ['macos', 'windows', 'linux']
// A page on which nothing stands for this long is caught, unless he does something there.
const CAUGHT = 20_000
const AT_WORK = 10_000
// How often it is looked, and the most between two looks that count: on a busy computer they come late, and so does what is to stand.
const LOOK = 5_000
const LATE = 7_500

/** The entry script a page's HTML names, or null (the dev server's HTML names none under /assets/). */
export const entryOf = (html: string) => ENTRY.exec(html)?.[1] ?? null

/** Whether a page that knows of a newer build may move to it now. */
export function mayReload(now: { hidden: boolean; busy: boolean; sinceTouch: number; sinceShown: number }): boolean {
  if (now.busy) return false
  if (now.hidden) return true
  return now.sinceTouch >= UNTOUCHED || (now.sinceShown <= ARRIVING && now.sinceTouch > now.sinceShown)
}

/** Whether an app that has just come to the front may move to a newer build now. */
export function mayReloadOnResume(now: { busy: boolean; typing: boolean; hiddenMs?: number }): boolean {
  return !now.busy && !now.typing && (now.hiddenMs === undefined || now.hiddenMs >= AWAY)
}

/** Whether an app may move to a newer build while its window is hidden. `gone`: it has been for GONE. `loses`: something stands in it that a reload does not bring back. */
export function mayReloadAway(now: { gone: boolean; busy: boolean; typing: boolean; loses: boolean }): boolean {
  return now.gone && !now.busy && !now.typing && !now.loses
}

/** Whether an app may move from a page on which nothing has stood for `bare`, while he looks at it. */
export function mayReloadCaught(now: { bare: number; busy: boolean; typing: boolean; loses: boolean; sinceTouch: number }): boolean {
  return now.bare >= CAUGHT - LOOK / 2 && now.sinceTouch >= AT_WORK && !now.busy && !now.typing && !now.loses
}

/** The boxes that hold text. */
export const writtenIn = () => [...document.querySelectorAll<HTMLElement>('textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"]), [contenteditable="true"]')]
  .filter((el) => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : el.textContent ?? '').trim())

/** Words in a field that a reload empties: the message box keeps its draft. */
export const wordsGo = () => writtenIn().some((el) => !el.matches('.composer textarea'))

// What the window shows and a reload does not bring back. The message box keeps its draft; a page of an extension has a state of its own.
const loses = () => reloadLoses() || location.hash.startsWith('#/x/') || document.querySelector('.chat.split') !== null ||
  wordsGo() ||
  [...document.querySelectorAll<HTMLMediaElement>('audio, video')].some((sound) => !sound.muted && sound.played.length > 0 && !sound.ended)

/** A box with focus that holds text: what he is writing. */
export function typing() {
  const el = document.activeElement
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value.trim() !== ''
  return el instanceof HTMLElement && el.isContentEditable && (el.textContent ?? '').trim() !== ''
}

// The build this page runs; null: the dev server has none.
const loadedEntry = () => document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.getAttribute('src') ?? null

/** The screens that stand ready in place of this page's own, by name, or null. Undefined: offline, or the hub is restarting. `now`: he pressed
 *  Update, so an app does not leave them until its line is free. */
export async function otherScreens(now = false): Promise<string | null | undefined> {
  let ready: string | null = null
  if (native) {
    const seq = await invoke<number | null>('ui_pending', { now }).catch(() => null)
    if (seq) ready = `ui:${seq}`
  } else try {
    const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' })
    if (!response.ok) return undefined
    const loaded = loadedEntry(), served = loaded ? entryOf(await response.text()) : null
    if (served !== loaded) ready = served
  } catch {
    return undefined
  }
  // Once per build: a page that still loads the old one after reloading (a cache in between) must not loop.
  return sessionStorage.getItem(TRIED) === ready ? null : ready
}

// What is asked to keep his place before this page ends, for the next one to open there.
const keepers = new Set<() => void>()
export function beforeMove(keep: () => void) {
  keepers.add(keep)
  return () => void keepers.delete(keep)
}

let moving: Promise<never> | null = null
/** Moves this page to them: it ends here, by `go`. Rejects when the app does not take them after all. */
export const moveTo = (screens: string, go = () => location.reload()): Promise<never> => (moving ??= (async () => {
  sessionStorage.setItem(TRIED, screens)
  try {
    if (native) await invoke('ui_apply')
  } catch (error) {
    // No reload took place. If the shell still offers this build on the next
    // safe return, let it try again. Don't clear a newer build's guard.
    if (sessionStorage.getItem(TRIED) === screens) sessionStorage.removeItem(TRIED)
    moving = null
    throw error
  }
  for (const keep of keepers) try { keep() } catch { /* no room on the device: he comes to the newest instead */ }
  handOver()
  go()
  return new Promise<never>(() => {})
})())

/** `onMaybeNew` calls back each time the connection to the hub has come back, or the hub says it serves another build. */
export function keepFresh(onMaybeNew: (check: () => void) => void) {
  if (!loadedEntry()) return
  if (native) drawn()
  let waiting: string | null = null, since = 0
  let touched = performance.now()
  let shown = performance.now()
  let left = Infinity
  const touch = () => (touched = performance.now())
  // Hidden long enough, and the one wait for that. The build the app did not take while he was away: his return tries it again.
  let gone = false, wait: number | undefined, refused: string | null = null
  // `resumed`: back at the front of the app, after this long away (if the app says).
  const may = (resumed?: { hiddenMs?: number }) => {
    if (!appCan('resumed')) return mayReload({ hidden: document.visibilityState === 'hidden', busy: busy.size > 0, sinceTouch: performance.now() - touched, sinceShown: performance.now() - shown })
    if (resumed && asHeLeaves() && waiting !== refused && !isBare() && Date.now() - since < OWED) return false
    if (resumed) return mayReloadOnResume({ busy: busy.size > 0 || choosesFile(), typing: typing(), hiddenMs: resumed.hiddenMs })
    return waiting !== refused && mayReloadAway({ gone, busy: busy.size > 0, typing: typing(), loses: loses() })
  }
  // An app of before counts a page it does not show as one that failed (`trial-in-front`, bundles.rs).
  const asHeLeaves = () => iosApp() && appCan('trial-in-front')
  const mayGo = (resumed?: { hiddenMs?: number }) => waiting && !keptPress() && may(resumed)
  const move = async (resumed?: { hiddenMs?: number }) => {
    if (!mayGo(resumed)) return
    // Not from under what is still on its way to the device: what iOS stopped as he left is undone at his return and goes once more.
    await kept(COPIES)
    if (!waiting || !mayGo(resumed)) return
    const target = waiting
    void moveTo(target).catch(() => {
      refused = target
      if (waiting === target) waiting = null
    })
  }
  const check = async (resumed?: { hiddenMs?: number }) => {
    const found = await otherScreens()
    // Not to be asked now: the next reconnect asks again.
    if (found && found !== waiting) since = Date.now()
    if (found !== undefined) waiting = found
    void move(resumed)
  }
  const away = () => {
    if (document.visibilityState !== 'hidden' || gone) return
    gone = true
    void check()
  }
  const leaves = () => {
    if (document.visibilityState !== 'hidden' || gone || !appCan('resumed')) return
    if (iosApp()) return void (asHeLeaves() && away())
    if (!COMPUTERS.includes(appPlatform() ?? '')) return
    window.clearTimeout(wait)
    wait = window.setTimeout(away, GONE)
  }
  // Opened out of sight, as after a move while he is away: a build that comes after this one is taken there too.
  void appReady.then(leaves)
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, touch, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      shown = performance.now()
      window.clearTimeout(wait)
      gone = false
      if (iosApp() && appCan('resumed')) void check({ hiddenMs: Math.max(0, shown - left) })
    } else {
      left = performance.now()
      leaves()
    }
    void move()
  })
  window.addEventListener('vocorum:resumed', (e) => {
    shown = performance.now()
    const away = (e as CustomEvent<{ hiddenMs?: unknown } | null>).detail?.hiddenMs
    void check({ hiddenMs: typeof away === 'number' ? away : undefined })
  })
  window.setInterval(native ? () => void check() : () => void move(), 60_000)
  if (native) {
    let bare = 0, looked = 0, looks: number | undefined
    const look = () => {
      const now = performance.now(), gap = now - looked
      looked = now
      if (!isBare()) {
        window.clearInterval(looks)
        looks = undefined
        return
      }
      if (gap <= LATE) bare += gap
      const caught = () => mayReloadCaught({ bare, busy: busy.size > 0, typing: typing(), loses: loses(), sinceTouch: now - touched })
      if (!appCan('ui-caught') || !caught()) return
      void invoke<boolean>('ui_caught').then((says) => {
        if (!says || !isBare() || !caught()) return
        // One that the app does not take after all is not tried at each look.
        bare = 0
        return check({})
      }, () => {})
    }
    const begins = () => {
      if (looks !== undefined) return
      bare = 0
      looked = performance.now()
      looks = window.setInterval(look, LOOK)
    }
    onBare(begins)
    if (isBare()) begins()
  }
  onMaybeNew(() => void check())
}

/** Runs `fn` once: at the next frame, or after a second when no frame comes (a window that is not shown gets none). */
export function atNextFrame(fn: () => void, frame: (cb: () => void) => unknown = (cb) => requestAnimationFrame(cb), timer: (cb: () => void, ms: number) => unknown = (cb, ms) => window.setTimeout(cb, ms)) {
  let done = false
  const once = () => {
    if (done) return
    done = true
    fn()
  }
  frame(once)
  timer(once, 1000)
}

// The app's own tree has committed (main.tsx says so from inside it). What is in #root says nothing:
// index.html carries a splash there before any script runs, and a tree that threw leaves it empty.
let mounted = () => {}
const whenMounted = new Promise<void>((resolve) => (mounted = resolve))
export const uiMounted = () => mounted()

/** Runs `tell` once the app's own tree has committed, then drawn (or a second passed with no frame). */
export function onceMounted(tell: () => void, next: (fn: () => void) => void = atNextFrame) {
  void whenMounted.then(() => next(tell))
}

// Tells the desktop shell this page's own code ran and mounted. On screen that is after a frame; in a
// window that is not shown the second stands in: the shell takes silence for a page that never
// started and goes back to the interface before.
function drawn() {
  onceMounted(() => void invoke('ui_loaded').catch(() => {}))
}
