// What the window is like: one hook for a media query, and the phone layout's breakpoint.

import { useEffect, useState, useSyncExternalStore } from 'react'
import { FIELD, FOOT, keyboardLeads, keyboardLeft, softKeyboardUp } from './keyboard.ts'
import { onReducedMotion, reducedMotion } from './motion.ts'
import { media } from './breakpoints.ts'
import { fits } from './window-fits.ts'

/** The phone layout: a narrow window, or a phone's touch screen either way up (breakpoints.ts). */
export const PHONE = media('(--phone)')
/** The wide layout: everything that is not a phone. */
export const WIDE = media('(--wide)')
export const isPhone = () => fits(PHONE)
/** A desktop, as Discord's desktop app is one: the wide layout and not a touch-first device. An
 *  iPad is wide but touch-first, so it is not (Discord's iPad app keeps its Send button). The same
 *  rule for CSS is `html[data-desktop]` (markDesktop, from main.tsx). */
export const DESKTOP = media('(--wide) and (pointer: fine)')
export const isDesktop = () => fits(DESKTOP)
export const useDesktop = () => useMediaQuery(DESKTOP)
/** An iPad: the wide layout on a touch-first screen. Its panels are popovers or form sheets (Panels.tsx
 *  panelForm). The same rule in CSS is `media('(--wide) and (pointer: coarse)')` written out. */
export const TABLET = media('(--wide) and (pointer: coarse)')
export const useTablet = () => useMediaQuery(TABLET)
export const isTablet = () => fits(TABLET)
/** A phone or an iPad: Discord has one app for both, and so do the parts that ask this. */
export const isMobile = () => isPhone() || isTablet()
export const useMobile = () => useMediaQuery(`${PHONE}, ${TABLET}`)
/** An iPhone or iPad, whatever is attached to it. An iPhone calls itself "like Mac OS X" and a large iPad "Macintosh": they are told
 *  apart by touch. */
export const handheld = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
/** Keeps `html[data-desktop]` in step with DESKTOP, for stylesheets. */
export function markDesktop() {
  const media = window.matchMedia(DESKTOP)
  const mark = () => document.documentElement.toggleAttribute('data-desktop', media.matches)
  mark()
  media.addEventListener('change', mark)
}
/** `html[data-lane]` where a list's scrollbar takes room, for the lane a list keeps for it (52-accessibility.css). An
 *  iPad with a mouse is asked like a computer, and draws its bars over the page all the same. */
export function markLane() {
  const media = window.matchMedia('(hover: hover) and (pointer: fine)')
  const mark = () => {
    const box = document.createElement('div')
    box.style.cssText = 'position:absolute;visibility:hidden;width:50px;height:50px;overflow-y:scroll'
    document.body.append(box)
    document.documentElement.toggleAttribute('data-lane', media.matches && box.offsetWidth > box.clientWidth)
    box.remove()
  }
  mark()
  media.addEventListener('change', mark)
}

/** Reduced motion, from the system or the switch (motion.ts), kept in step. */
export const useReducedMotion = () => useSyncExternalStore(onReducedMotion, reducedMotion)

// All parts hear of the window's new form in one go. Each by itself, they were drawn anew one after the other, and what one
// measured then was half of the old page: a popout hung from where its button was not yet.
const parts = new Map<string, { list: MediaQueryList; all: Set<(is: boolean) => void> }>()
const tellAll = () => {
  const now = [...parts].map(([query, { all }]) => [fits(query), [...all]] as const)
  for (const [is, all] of now) for (const say of all) say(is)
}
export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => fits(query))
  useEffect(() => {
    let part = parts.get(query)
    if (!part) {
      parts.set(query, (part = { list: window.matchMedia(query), all: new Set() }))
      part.list.addEventListener('change', tellAll)
    }
    const { all } = part
    setMatches(fits(query))
    all.add(setMatches)
    return () => void all.delete(setMatches)
  }, [query])
  return matches
}

// Phones: a view change takes the keyboard down with it, as Discord's app does. The message box
// loses the focus when the view it is on changes (back to the list, another chat, a panel, a
// sheet, settings), and so does any field no longer on screen (in a hidden, inert or moved-away
// view), so the keyboard is never left up over a view with nothing to type in.
const offScreen = (el: HTMLElement) => {
  if (!el.isConnected || !el.getClientRects().length || el.closest('[inert], [aria-hidden="true"]')) return true
  if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) return true
  const r = el.getBoundingClientRect()
  return r.right <= 0 || r.left >= window.innerWidth || r.bottom <= 0 || r.top >= window.innerHeight
}
// The field whose keyboard is being sent down by the page, until its blur.
let dropping: HTMLElement | null = null
// 'change': as something opens over the views or replaces them (a menu, sheet, dialog, settings,
// a panel, another chat), the message box and the list's search let go; a field in what opens
// (focused as it mounts, perhaps while it is still sliding in) keeps the focus. 'settled': once the
// move is over, only a field it left off screen lets go (the box he has tapped since stays).
const letsGo = (el: Element | null, when: 'change' | 'settled'): el is HTMLElement =>
  isPhone() && fits('(pointer: coarse)') && el instanceof HTMLElement && el.matches(FIELD)
  && (when === 'change' ? Boolean(el.closest('.composer, .sidebar')) : offScreen(el))
export function dropKeyboard(when: 'change' | 'settled' = 'change') {
  const el = document.activeElement
  if (letsGo(el, when)) letGo(el)
}
/** Whether the keyboard is going as something opens over the views now: the page lets go of the
 *  focused field for it (dropKeyboard, the same rule) or has already set off to, or a field has let
 *  go and the app has not said so yet (keyboard.ts keyboardLeft). A field that keeps the focus
 *  keeps its keyboard. */
export function keyboardGoing() {
  const el = document.activeElement
  if (el instanceof HTMLElement && el.matches(FIELD)) return el === dropping || letsGo(el, 'change')
  return keyboardLeft()
}

// A drag of the chat's list that scrolls it sends the keyboard down, as Discord's on iPhone and iPad
// (its list's keyboard dismissal is on drag): either way, from the first frame the list scrolls,
// and the keyboard then goes by itself. A field in the chat's foot (the message box, a field of
// its + drawer) lets go, and the app's shell takes the keyboard down with its focus. Only an
// on-screen keyboard is sent away: with a hardware keyboard (a desktop, an iPad's keyboard with
// at most its shortcut bar) none covers the chat, and the box keeps his typing.
export function dragKeyboardDown(list: HTMLElement) {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || !el.matches(FIELD) || !softKeyboardUp()) return false
  const chat = list.parentElement
  if (!chat || el.closest(FOOT)?.parentElement !== chat) return false
  letGo(el)
  return true
}

function letGo(el: HTMLElement) {
  // The message box in the iPhone app: the box sets off first, the blur two frames later
  // (keyboardLeads), unless the focus has gone elsewhere by then.
  // Asked twice for one change (a panel's own layer, then the app's views): the box is already on
  // its way and its blur is coming. The second ask found no keyboard left to lead and let go of the
  // box at once, before it had set off: it stood, then jumped.
  if (dropping === el) return
  if (el.closest('.composer') && keyboardLeads()) {
    dropping = el
    return void requestAnimationFrame(() => requestAnimationFrame(() => {
      dropping = null
      if (document.activeElement === el) el.blur()
      for (const run of afterDrop.splice(0)) run()
    }))
  }
  el.blur()
}

/** A press on what lies beside a field (Send, a file's cross, the box's own ground) leaves the caret in the field and the
 *  keyboard up, as Discord's. For `onMouseDown` alone: the focus goes with the mouse press a browser makes of a tap. On
 *  iPhone a refused `pointerdown` ends that press before it is asked, and the field lost its keyboard all the same. */
export const keepCaret = (e: { target: EventTarget | null; preventDefault: () => void }) => {
  if (document.activeElement?.matches(FIELD) && e.target instanceof Element && !e.target.closest(FIELD)) e.preventDefault()
}

// What waits for the box to let go (a sheet's focus, onceLetGo).
const afterDrop: Array<() => void> = []
/** Runs `run` once the message box the page is sending the keyboard down from has let go, at once
 *  when there is none. What opens over the chat and takes the focus (a card sheet, a page in a
 *  drawer) took it at once from the box, before the box had set off with the keyboard: the box
 *  stood, then jumped (the lead in letGo, undone). */
export function onceLetGo(run: () => void) {
  if (dropping) afterDrop.push(run)
  else run()
}
