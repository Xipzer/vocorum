import type { FocusEvent, TouchEvent } from 'react'
import { handling, listen } from './perf.ts'

// A row's control in this list: liveRows owns its focus when it goes. In a hold row, or a desktop
// row's own button, which is no hold row and says so with data-row-action (on itself or its group):
// a queued message's Remove, a waiting request's Dismiss. (The menu a hold opens is drawn over the
// screen, out of the list: HoldRow hands its focus back itself, parkOnList.)
export const rowControl = (action: EventTarget, list: Element): action is HTMLElement =>
  action instanceof HTMLElement && Boolean(action.closest('.hold-row[data-hold], [data-row-action]')) && list.contains(action)

// Focus a row's action held, gone with it: the list takes it, unless something else already did.
export function parkOnList(list: HTMLElement) {
  if (document.activeElement !== document.body || !list.isConnected || list.closest('[inert],[hidden],[aria-hidden=true],[data-leaving]')) return
  const temporary = !list.hasAttribute('tabindex')
  if (temporary) list.tabIndex = -1
  list.dataset.rowFocus = ''
  list.addEventListener('blur', () => {
    delete list.dataset.rowFocus
    if (temporary) list.removeAttribute('tabindex')
  }, { once: true })
  list.focus({ preventScroll: true })
}

// The list survives a live update; individual actions may not. Don't move
// focus to an action on a different item (Enter could already be down), and don't leave it on the
// page either (the keyboard would start again from the top): the list keeps the keyboard's place.
export const liveRows = {
  'data-live-rows': '',
  onFocusCapture(e: FocusEvent<HTMLElement>) {
    const action = e.target, list = e.currentTarget
    if (!rowControl(action, list)) return
    // WebKit can remove the focused element without delivering blur. Watch
    // only while a row control owns focus, and defer to any new focus owner.
    const fallback = () => { if (!action.isConnected) parkOnList(list) }
    const watch = new MutationObserver(() => {
      if (action.isConnected) return
      watch.disconnect()
      // Let the departing row's own focus handoff run first. The neutral
      // list is only a fallback when no surviving control took focus.
      queueMicrotask(fallback)
    })
    watch.observe(list, { childList: true, subtree: true })
    action.addEventListener('blur', event => {
      if ('relatedTarget' in event && event.relatedTarget) watch.disconnect()
      else queueMicrotask(() => { if (action.isConnected) watch.disconnect() })
    }, { once: true })
  },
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
