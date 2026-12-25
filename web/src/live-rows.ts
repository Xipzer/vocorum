import type { FocusEvent, TouchEvent } from 'react'
import { handling, listen } from './perf.ts'
import { afterPress, FIELD } from './own-press.ts'
import { fits } from './window-fits.ts'

// A row's control in this list: liveRows owns its focus when it goes. In a hold row, or a desktop
// row's own button, which is no hold row and says so with data-row-action (on itself or its group):
// a queued message's Remove, a waiting request's Dismiss. (The menu a hold opens is drawn over the
// screen, out of the list: HoldRow hands its focus back itself, parkOnList.)
export const rowControl = (action: EventTarget, list: Element): action is HTMLElement =>
  action instanceof HTMLElement && Boolean(action.closest('.hold-row[data-hold], [data-row-action]')) && list.contains(action)

// Nobody has the keyboard: it is on the page, or only on a list keeping its place for a row gone. Code
// that hands the focus back itself a moment later (Undo returns it to its row) reads this, not the page.
export const placeOnly = () => document.activeElement === document.body || Boolean(document.activeElement?.matches('[data-live-rows][data-row-focus]'))

// A list that can take the focus: on the page, and not hidden or on its way out.
const standing = (list: HTMLElement) => list.isConnected && !list.closest('[inert],[hidden],[aria-hidden=true],[data-leaving]')

// A finger or a mouse has no focus to lose: a control the browser focused because a pointer pressed it
// gives no focus on when it goes, so no list takes it and no ring shows where there was none (a phone's
// tap; on the desktop a click on a reaction or a bar's button, where the whole chat took the ring).
// A focus the keyboard, VoiceOver or the app put there is the keyboard's, even with a pointer down when
// its item goes, and so is a clicked control once a key is pressed on it.
let pressed: EventTarget | null = null, by = '', pointerFocus = false, mouseFocus = false
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', e => { pressed = e.target; by = e.pointerType }, true)
  window.addEventListener('keydown', () => { pressed = null; pointerFocus = mouseFocus = false }, true)
  window.addEventListener('focusin', e => {
    pointerFocus = pressed instanceof Node && e.target instanceof Node && e.target.contains(pressed)
    mouseFocus = pointerFocus && by === 'mouse'
  }, true)
}
/** Focus handed back (a layer's to its opener as it goes). A click's focus in the layer stays a click's
 *  (a menu's Delete clicked: the message it goes back to is no keyboard's place, and the chat shows no
 *  ring when that message goes). A finger's menu gives back the app's focus, as a hold put it there. */
export function handBack(to: HTMLElement) {
  const was = mouseFocus
  to.focus({ preventScroll: true })
  if (document.activeElement === to && was) pointerFocus = mouseFocus = true
}
// What a touch screen opens a keyboard for: never given the focus there.
const typing = (el: Element) => el.matches(FIELD) && fits('(hover: none)')

// Focus a row's action held, gone with it: the list takes it, unless something else already did.
export function parkOnList(list: HTMLElement) {
  if (pointerFocus || document.activeElement !== document.body || !standing(list)) return
  const temporary = !list.hasAttribute('tabindex')
  if (temporary) list.tabIndex = -1
  list.dataset.rowFocus = ''
  list.addEventListener('blur', () => {
    delete list.dataset.rowFocus
    if (temporary) list.removeAttribute('tabindex')
  }, { once: true })
  list.focus({ preventScroll: true })
}

// Where the keyboard came from into a list (or a home): when the list goes too and nothing around it
// stays (a banner over the app, a bar that goes with its last choice), it goes back there.
const cameFrom = new WeakMap<HTMLElement, HTMLElement>()


// A place that keeps the keyboard's place for what comes and goes in it, with no rows of its own to
// hold (a message for its reactions, the chat for its messages, a field for its chips): the same rule.
export const focusHome = {
  'data-live-rows': '',
  onFocusCapture(e: FocusEvent<HTMLElement>) {
    const action = e.target, list = e.currentTarget
    if (e.relatedTarget instanceof HTMLElement && !list.contains(e.relatedTarget)) cameFrom.set(list, e.relatedTarget)
    // The nearest list owns its rows' controls. When it goes with its last row (a list drawn only
    // while it has rows: the attachments, a chip row), the list it sits in takes the focus.
    if (action.parentElement?.closest('[data-live-rows]') !== list || !rowControl(action, list)) return
    const lists: HTMLElement[] = []
    for (let at: HTMLElement | null = list; at; at = at.parentElement?.closest<HTMLElement>('[data-live-rows]') ?? null) lists.push(at)
    // WebKit can remove the focused element without delivering blur. Watch
    // only while a row control owns focus, and defer to any new focus owner.
    const fallback = () => {
      if (action.isConnected) return
      const home = lists.find(standing)
      if (home) return parkOnList(home)
      const back = lists.map(l => cameFrom.get(l)).find(at => at && standing(at))
      if (!back || pointerFocus || typing(back)) return
      const give = () => { if (!pointerFocus && document.activeElement === document.body && standing(back)) back.focus({ preventScroll: true }) }
      // A field only once the key is up: its repeats would be typing there.
      if (back.matches(FIELD)) afterPress(give)
      else give()
    }
    const watch = new MutationObserver(() => {
      if (action.isConnected) return
      watch.disconnect()
      // Let the departing row's own focus handoff run first. The neutral
      // list is only a fallback when no surviving control took focus.
      queueMicrotask(fallback)
    })
    // From the outermost list's parent: the list itself can go with its last row.
    const outer = lists.at(-1)!
    watch.observe(outer.parentNode ?? outer, { childList: true, subtree: true })
    action.addEventListener('blur', event => {
      if ('relatedTarget' in event && event.relatedTarget) return watch.disconnect()
      queueMicrotask(() => {
        if (!action.isConnected) return
        // Disabled while its request is away (Chromium then drops its focus to the page), or inert while
        // its row leaves: it is still the row's, so the list takes the focus when the row goes, unless
        // something takes it first.
        if (action.matches(':disabled') || action.closest('[inert], [aria-hidden=true]')) document.addEventListener('focusin', () => watch.disconnect(), { once: true })
        else watch.disconnect()
      })
    }, { once: true })
  },
}

// The list survives a live update; individual actions may not. Don't move
// focus to an action on a different item (Enter could already be down), and don't leave it on the
// page either (the keyboard would start again from the top): the list keeps the keyboard's place.
export const liveRows = {
  ...focusHome,
  onTouchStartCapture: handling('touchstart', (e: TouchEvent<HTMLElement>) => {
    const target = e.target
    if (!(target instanceof Element) || !target.closest('.hold-row[data-hold]') || !e.currentTarget.contains(target)) return
    // The original node still receives touchend after removal. Cancel only
    // that lift's compatibility click before it can hit a replacement.
    const stop = new AbortController()
    listen(target, 'touchend', end => {
      stop.abort()
      if (!target.isConnected && end.cancelable) end.preventDefault()
    }, { passive: false, signal: stop.signal })
    listen(target, 'touchcancel', () => stop.abort(), { signal: stop.signal })
  }),
}
