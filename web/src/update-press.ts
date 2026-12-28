// A press on an update outlives this page: the hub restarts, the page loads again on its new screens, on a computer the app
// starts again. What the press needs to go on after each is kept on this device until it is done: in the app also while
// that is closed, in a browser for the tab. public/theme.js reads it before the first paint.
import type { DeviceInfo, HubUpdate } from './api.ts'
import type { ChangeDay } from './changelog.ts'
import { appVersion, linuxApp, native } from './native.ts'

/** Where he was as the page ended for the update, for the next one to open there. */
export type Back = {
  /** What was open: Settings at Updates, or the title bar's dialog; and whether a phone's own profile lay under it. */
  in: 'updates' | 'dialog' | null
  self: boolean
  /** The app's version, which the dialog names. */
  installed: string
  /** How far Updates was scrolled, and whether its list of what is new was open whole. */
  top: number
  all: boolean
  /** The pages that lay over it (pagesOpen), and how far the last of them was scrolled. */
  pages: string[]
  read: number
  /** What the page had heard, so that all of it stands at once. */
  hub: HubUpdate | null
  devices: DeviceInfo[] | null
  /** The version its hub ran, and since when the page knew it (wall time, ms). */
  version?: { commit: string; at: number }
  /** The address, and what its entry in the history holds: nothing where the app itself starts again. */
  url: string
  state: unknown
}
export type UpdatePress = {
  /** Whose: the hub and the account (inputOwner), or null in a window that is not signed in. */
  owner: string | null
  /** Its last sign of life (wall time, ms). */
  at: number
  /** The button's words, which stay on it until the end; whether it offered an update already; and the list of what is new. */
  said: string
  offered: boolean
  news: ChangeDay[]
  /** The part under way (PARTS, updates.ts), where in the whole the bar began, and how far it stands (percent). */
  step: string
  first: number
  share: number
  /** When the hub's last run before the press began (its clock): any other is this press's. */
  run: number | null
  /** The version of the app it installed: never the same one twice. */
  app: string | null
  back: Back | null
}

const KEY = 'update:press'
// One nobody came back for in this long is over (theme.js knows it too).
const LASTS = 30 * 60_000
const place = () => (native ? localStorage : sessionStorage)

export function keptPress(): UpdatePress | null {
  try {
    const kept = JSON.parse(place().getItem(KEY) ?? 'null') as UpdatePress | null
    if (kept && Math.abs(Date.now() - kept.at) < LASTS) return kept
    if (kept) place().removeItem(KEY)
  } catch { /* nothing that can be read */ }
  return null
}
export function keepPress(press: UpdatePress | null) {
  try {
    if (press) place().setItem(KEY, JSON.stringify({ ...press, at: Date.now() }))
    else place().removeItem(KEY)
  } catch { /* it lasts as long as this page */ }
}

/** The pages open behind rows of Settings, by their names (usePageOpen, SettingsKit.tsx). */
export const pagesOpen = new Set<string>()

/** How much of a bar is drawn (percent). */
export const drawn = (fill: HTMLElement) => fill.offsetWidth / (fill.parentElement!.clientWidth || 1) * 100
/** Where he is now, and how far the bar is, if there is one. */
export function placeNow(): { back: Omit<Back, 'hub' | 'devices' | 'version' | 'state'>; drawn: number | null } {
  const page = document.querySelector('.updates-page'), bar = document.querySelector<HTMLElement>('.update-progress > i')
  let top = 0
  for (let el: Element | null = page; el && !top; el = el.parentElement) top = el.scrollTop
  return {
    back: { in: document.querySelector('.update-check') ? 'dialog' : page ? 'updates' : null, self: document.querySelector('.self-sheet') !== null, installed: appVersion() ?? '', top, all: document.querySelector('.changelog[data-all]') !== null, pages: [...pagesOpen], read: [...document.querySelectorAll('.settings-behind > .behind > .settings-content')].at(-1)?.scrollTop ?? 0, url: location.href },
    drawn: bar && drawn(bar),
  }
}

/** Ends this page, whose picture stays until the next one has opened where he was (theme.js): a reload showed the start of the
 *  app in between. The next one takes the mark off the address, without which this would be a reload. The app on Linux does show
 *  that start: WebKitGTK, painting in software as it does there, draws nothing more in a window that has kept a picture. */
export function moveOn() {
  if (!linuxApp) document.head.appendChild(document.createElement('style')).textContent = '@view-transition { navigation: auto }'
  location.replace('/?updated')
}

const kept = keptPress()
/** Where he was as the page before this one ended for the update, until this one stands there. */
export let cameBack = kept?.back ?? null
if (kept?.back) keepPress({ ...kept, back: null })

// As long as the picture of the page before stays at most (styles/36-loading.css).
const HELD = 4_000
let stands = () => {}
/** Once this page stands where he was, or he waited long enough for it. */
export const standing = cameBack && new Promise<void>((resolve) => {
  stands = resolve
  window.setTimeout(resolve, HELD)
})
/** The start of the app is over. */
export function isBack() {
  if (!cameBack) return
  cameBack = null
  // What was open does not come in again, nor does a card under it step back again.
  for (const move of document.getAnimations()) {
    const effect = move.effect as KeyframeEffect
    if ((move instanceof CSSAnimation || move instanceof CSSTransition) && !effect.pseudoElement?.startsWith('::view-transition') && effect.getComputedTiming().endTime !== Infinity) move.finish()
  }
  requestAnimationFrame(() => { delete document.documentElement.dataset['back'] })
  stands()
}
