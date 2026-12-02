// Phone keyboard dock. A keyboard only counts as open when the visual viewport
// shrinks by 120 px or more within 900 ms of a text field gaining focus (a
// hardware keyboard or a desktop focus is not a keyboard). While open the app
// is sized to the visual viewport, the page pan iOS adds is undone so the
// header stays put, and the state is re-checked while the field is focused
// (a field removed while focused never fires focusout).

import { appCan } from './native.ts'

const THRESHOLD = 120
const WINDOW_MS = 900

// For a sheet that takes the keyboard's place (the + sheet): how tall the last keyboard was
// (0 before any), and a way to say the keyboard was sent away from code, so the layout follows
// at once and not on the next check.
let lastHeight = 0
let settle = () => {}
export const keyboardHeight = () => lastHeight
export const settleKeyboard = () => settle()
/** The app's shell moves the window with the keyboard (it marks the page with data-kb, and its app
 *  info lists the feature); elsewhere the keyboard lies over the page and this file docks it. */
export const keyboardShell = () => 'kb' in document.documentElement.dataset || appCan('keyboard')
/** Whether the keyboard is up, as the shell or the dock says. */
export const keyboardUp = () => (keyboardShell() ? document.documentElement.dataset['kb'] === 'open' : document.documentElement.dataset['keyboard'] === 'open')

export function installKeyboardDock() {
  const vv = window.visualViewport
  if (!vv || !window.matchMedia('(pointer: coarse)').matches) return () => {}
  const root = document.documentElement
  let baseline = vv.height
  let innerBaseline = window.innerHeight
  let focusedAt = 0
  let poll: number | undefined

  // The app's shell moves the web view with the keyboard: it marks the page (data-kb) before each
  // move, and its app info lists the feature.
  const shellSizes = keyboardShell
  const isField = (el: Element | null) => Boolean(el && (el.matches('textarea, input:not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]), [contenteditable=true]')))
  const apply = () => {
    // A keyboard that shrinks the window itself (the iPhone app, which ends its web view at the
    // keyboard's top and says so, or a browser that resizes the page) has already sized the app:
    // nothing to do here but remember its height for the + sheet. Only one that lies over the
    // page is docked.
    if (shellSizes() || window.innerHeight - vv.height < THRESHOLD) {
      const fell = innerBaseline - window.innerHeight
      if (isField(document.activeElement) && fell >= THRESHOLD) lastHeight = fell
      if (root.dataset['keyboard']) {
        delete root.dataset['keyboard']
        root.style.removeProperty('--app-height')
        root.style.removeProperty('--kb-height')
      }
      if (!isField(document.activeElement)) {
        innerBaseline = Math.max(innerBaseline, window.innerHeight)
        baseline = Math.max(baseline, vv.height)
      }
      return
    }
    const shrunk = baseline - vv.height
    const open = isField(document.activeElement) && shrunk >= THRESHOLD && (root.dataset['keyboard'] === 'open' || performance.now() - focusedAt < WINDOW_MS || shrunk > 200)
    if (open) {
      root.dataset['keyboard'] = 'open'
      root.style.setProperty('--app-height', `${vv.height}px`)
      lastHeight = Math.max(0, baseline - vv.height)
      root.style.setProperty('--kb-height', `${lastHeight}px`)
      if (window.scrollY !== 0 || vv.offsetTop !== 0) window.scrollTo(0, 0)
    } else {
      delete root.dataset['keyboard']
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--kb-height')
      if (!isField(document.activeElement)) baseline = Math.max(baseline, vv.height)
    }
  }
  const onFocusIn = (e: FocusEvent) => {
    if (!isField(e.target as Element)) return
    focusedAt = performance.now()
    window.clearInterval(poll)
    poll = window.setInterval(() => {
      apply()
      if (!isField(document.activeElement)) window.clearInterval(poll)
    }, 400)
  }
  const onFocusOut = () => window.setTimeout(apply, 50)
  const onResize = () => {
    if (!isField(document.activeElement) && !root.dataset['keyboard']) {
      baseline = vv.height
      innerBaseline = window.innerHeight
    }
    apply()
  }
  settle = apply
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('focusout', onFocusOut)
  vv.addEventListener('resize', onResize)
  vv.addEventListener('scroll', apply)
  return () => {
    document.removeEventListener('focusin', onFocusIn)
    document.removeEventListener('focusout', onFocusOut)
    vv.removeEventListener('resize', onResize)
    vv.removeEventListener('scroll', apply)
    window.clearInterval(poll)
    settle = () => {}
  }
}
