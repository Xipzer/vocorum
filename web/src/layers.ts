// Everything that opens over the app is a layer on one stack: a menu, a sheet, a dialog, the
// image viewer, the emoji picker, settings, a popout. One window listener gives Escape, and
// the other keys a layer asks for, to the top layer only.

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { lostByReload } from './busy.ts'
import { softKeyboardUp } from './keyboard.ts'
import { dropKeyboard } from './viewport.ts'
import type { Clock } from './motion.ts'
import { breaksOff, onShield, seize } from './gesture.ts'
import { listen } from './perf.ts'
import { handBack, parkOnList } from './live-rows.ts'
import { fits } from './window-fits.ts'
import { keyOf, modOf } from './shortcut-keys.ts'
import { takenOff } from './taken-off.ts'

type Entry = { escape: () => void; key?: (e: KeyboardEvent) => void; late: boolean; /** Opened by a pointer that rests, not by him (a hover card). */ hover?: boolean; /** All that a modal draws, its dim included. */ surface?: () => HTMLElement | null; /** What it covers of the app: its card, without the dim. */ box?: () => HTMLElement | null; /** A menu or a picker: it goes at once for what a shortcut opens (pastMenus), which then runs `then`. */ light?: (then: () => void) => void; card?: Card; leaving?: boolean; opener?: HTMLElement | null; place?: string }
const stack: Entry[] = []
lostByReload(() => stack.some((l) => !l.hover))
// A layer that is drawn as one thing on a phone and another beside a wider window (the channel's
// page: a card, then a column) goes and comes back as he turns the phone. It comes back where it
// was: under the layers that were over it as it went, while any of them is still open.
const vacated = new Map<string, Entry[]>()

/** A phone card: a sheet or page at the screen's height (a profile, a channel's page, Settings). */
export type Card = { el: () => HTMLElement | null; /** Close it outright (not one page back). */ dismiss: () => void; /** The next page of the card beneath, pushed in over it, and no card of its own (a channel's settings over its page). */ pushed?: () => boolean }

// Cards stack as iOS's do: one opened over another leaves it in place, dimmed
// and stepped back (data-under, styles/13-sheets-menus.css), and closing the top one comes back to
// it as it was, its scroll and focus. Two deep at most: a third takes the top one's place, and
// closing it comes back to the first, to what opened the one it replaced.
function restack() {
  const cards = stack.filter((l) => l.card && !l.leaving)
  cards.forEach((l, i) => {
    const over = cards[i + 1]?.card, pushed = Boolean(over?.pushed?.()), under = Boolean(over) && !pushed
    // Stepping back, it does so on the sheets' own clock, not the one it last came forward on.
    if (under && !l.card!.el()?.hasAttribute('data-under')) keepStep(l.card!.el(), null)
    l.card!.el()?.toggleAttribute('data-under', under)
    l.card!.el()?.toggleAttribute('data-beneath', pushed)
    l.card!.el()?.toggleAttribute('data-over', i > 0)
  })
}

const alone = (card?: Card) => {
  keepStep(card?.el(), null)
  for (const mark of ['data-under', 'data-beneath']) card?.el()?.removeAttribute(mark)
}

// The card beneath and the one over it move as one. Under a finger it is as far forward as that one is
// drawn off (`away`, 0 to 1); let go (null), it goes the rest of the way on that one's own clock. Timed
// apart, it was still dark and small once the card over it had gone, and then jumped.
function keepStep(el: HTMLElement | null | undefined, away: number | null, clock?: Clock) {
  if (!el) return
  el.toggleAttribute('data-drawn', away !== null)
  const say = (name: string, value?: string) => value ? el.style.setProperty(name, value) : el.style.removeProperty(name)
  say('--away', away === null ? undefined : String(away))
  say('--step', clock && `${clock.ms}ms`)
  say('--step-ease', clock?.ease)
}

// A side panel or popout is `late`: it sits under every other layer whenever it opened, and
// hears Escape on the way back up, after a focused field (a message edit, a reply) had it.
// A hover card is under all of them: it came up by itself, so it never stands before what he opened or picked.
const top = () => stack.findLast((l) => !l.late) ?? stack.findLast((l) => !l.hover) ?? stack.at(-1)

/** A menu, dialog, viewer or picker is open over the app (side panels and popouts do not count). */
export const layerOpen = () => stack.some((l) => !l.late)
/** What a shortcut opens or folds stands under no other layer: a menu or a picker goes first, and where a window is open (a dialog,
 *  Settings, a picture) nothing is opened beneath it. */
export function pastMenus(open: () => void) {
  const over = stack.filter((l) => l.surface && !l.leaving)
  if (over.some((l) => !l.light)) return
  const next = over.at(-1)
  if (next) next.light!(() => pastMenus(open))
  else open()
}
// Told as a layer opens or goes, for what is drawn differently under one (useLayerOpen).
const watchers = new Set<() => void>()
const tell = () => watchers.forEach((heard) => heard())
const watch = (heard: () => void) => { watchers.add(heard); return () => void watchers.delete(heard) }
/** `layerOpen`, kept in step: for what is drawn inside the app and would lie under a layer over it. */
export const useLayerOpen = () => useSyncExternalStore(watch, layerOpen, () => false)

export type Area = { left: number; top: number; right: number; bottom: number }
/** Where an element stands once its slide is over: its place in the layout, whatever moves it meanwhile. */
export function restsAt(el: HTMLElement): Area {
  let left = 0, top = 0
  for (let at: HTMLElement | null = el; at; at = at.offsetParent as HTMLElement | null) { left += at.offsetLeft; top += at.offsetTop }
  return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight }
}
/** The open layers' cards, the top one last. */
export const layerCards = () => stack.map((l) => (l.leaving ? null : l.box?.())).filter((box): box is HTMLElement => Boolean(box?.isConnected))
/** The top one of the open layers' cards that covers this part of the window, or will once it has slid in, of those that `count`. */
export const layerOver = (area: Area, count: (card: HTMLElement) => boolean = () => true) => layerCards().filter(count).findLast((box) => {
  const r = restsAt(box)
  return r.left < area.right && r.right > area.left && r.top < area.bottom && r.bottom > area.top
}) ?? null
/** All that is drawn with a card: the whole layer of the modal it is, or lies in, its dim too. */
export const layerOf = (card: HTMLElement) => stack.findLast((l) => l.surface?.()?.contains(card))?.surface?.() ?? card
/** Told as a layer opens or goes. */
export const watchLayers = watch

export type Layer = { /** Nothing is open above this layer. */ top: () => boolean; close: (clock?: Clock) => void; draw: (away: number | null, clock?: Clock) => void; /** The card it took the place of: what opened that one. */ opener: () => HTMLElement | null | undefined; /** It becomes a card or stops being one (a rotation): in its place on the stack. */ setCard: (card: Card | undefined) => void; /** The card under this one. */ below: () => HTMLElement | null }

export function openLayer(escape: () => void, options: { key?: (e: KeyboardEvent) => void; late?: boolean; hover?: boolean; /** Not drawn over anything: words typed in the focused field, which keeps the focus. */ typed?: boolean; surface?: () => HTMLElement | null; box?: () => HTMLElement | null; light?: (then: () => void) => void; card?: Card; opener?: HTMLElement | null; /** What it is, the same each time it is drawn (see vacated). */ place?: string } = {}): Layer {
  const entry: Entry = { escape, key: options.key, late: Boolean(options.late), hover: options.hover, surface: options.surface, box: options.box, light: options.light, card: options.card, opener: options.opener, place: options.place }
  const over = options.place ? vacated.get(options.place)?.filter((l) => stack.includes(l)) : undefined
  if (options.place) vacated.delete(options.place)
  if (over?.length) stack.splice(Math.min(...over.map((l) => stack.indexOf(l))), 0, entry)
  else if (entry.card) {
    const cards = stack.filter((l) => l.card && !l.leaving)
    const replaced = cards.length >= 2 ? cards.at(-1)! : null
    if (replaced) {
      replaced.leaving = true
      entry.opener = replaced.opener ?? entry.opener
      replaced.card!.dismiss()
    }
  }
  if (!over?.length) stack.push(entry)
  restack()
  tell()
  // A phone's keyboard goes down under a menu, sheet, dialog, settings or panel.
  if (!options.typed) dropKeyboard()
  // Opened under a finger (a long press, a hold): the rest of that touch is not the app's.
  if (!entry.late) seize()
  const uncover = entry.surface ? cover() : undefined
  const below = () => {
    const cards = stack.filter((l) => l.card && !l.leaving)
    return cards[cards.indexOf(entry) - 1]?.card!.el() ?? null
  }
  return {
    top: () => top() === entry,
    draw: (away, clock) => { if (below()?.hasAttribute('data-under')) keepStep(below(), away, clock) },
    close: (clock) => {
      keepStep(below(), null, clock)
      const at = stack.indexOf(entry)
      if (at >= 0 && entry.place) vacated.set(entry.place, stack.slice(at + 1))
      if (at >= 0) stack.splice(at, 1)
      alone(entry.card)
      restack()
      uncover?.()
      tell()
    },
    opener: () => entry.opener,
    setCard: (card) => {
      if (!card) alone(entry.card)
      entry.card = card
      restack()
    },
    below,
  }
}

// --- what is behind a layer, to a finger

// A modal layer (a sheet, a menu, the picture viewer, settings, a dialog) owns every touch while
// it is the top one. A finger that comes down outside it, where the layer is not under the finger
// at all (a layer that does not reach there, or lets touches through), presses nothing, scrolls
// nothing, selects nothing and starts no long press or swipe in what is behind. What is drawn
// over the layer (a banner, the title bar) is still itself: there the layer is under the finger
// too. It is settled here for every modal, so one built later has it without code of its own.
// (Not the inert attribute, here nor in holdApp: it has the whole app styled and laid out again as it
// changes, 40 to 50 ms on a long list, in the frame the sheet opens and in the one it goes.)
/** A press on a layer over the page (a sheet, a modal, a dialog), which may be drawn far from what
 *  opened it (HoldRow's menu is over the whole screen): never "somewhere else" to what lies under it. */
export const onLayer = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('.modal-layer, .sheet-layer, [role=dialog]'))

const behind = (e: Event) => {
  const layer = top()
  const surface = layer && !layer.late ? layer.surface?.() : null
  if (!surface || !(e.target instanceof Node) || surface.contains(e.target) || onShield(e.target)) return false
  const at = 'touches' in e ? (e as TouchEvent).touches[0] : (e as MouseEvent)
  return !at || !document.elementsFromPoint(at.clientX, at.clientY).some((el) => surface.contains(el))
}
const refuse = (e: Event) => {
  if (!e.isTrusted || (e instanceof PointerEvent && e.pointerType === 'mouse') || !behind(e)) return
  // Its moves are nobody's either (gesture.ts).
  if (e.type === 'touchstart') seize()
  e.stopImmediatePropagation()
  if (e.cancelable) e.preventDefault()
}
let covers = 0
let uncoverAll: (() => void) | null = null
function cover(): () => void {
  if (++covers === 1) {
    // A touch refused as it starts makes no scroll, no selection, no long press and no click.
    const offTouch = listen(window, 'touchstart', refuse, { capture: true, passive: false })
    window.addEventListener('pointerdown', refuse, true)
    uncoverAll = () => {
      offTouch()
      window.removeEventListener('pointerdown', refuse, true)
    }
  }
  let on = true
  return () => {
    if (!on) return
    on = false
    if (--covers === 0) uncoverAll?.()
  }
}

if (typeof window !== 'undefined') {
  // Capture, and registered before any component mounts: the top layer hears a key before
  // the focused element and before every other window listener, and Escape stops with it.
  window.addEventListener('keydown', (e) => {
    // A composition key belongs to the input method, including the confirming
    // key on engines that clear isComposing first. Leave its native action and
    // composition/input events alone, but keep it out of the app's shortcuts.
    if (e.isComposing || e.keyCode === 229) return e.stopImmediatePropagation()
    const layer = top()
    if (!layer || layer.late) return
    // History chords belong to the foreground layer even on the first route
    // (no earlier chat) and in viewers that page with the bare arrow keys.
    const mod = modOf(e)
    const back = !e.shiftKey && (mod && !e.altKey ? keyOf(e) === '[' : !mod && e.altKey && e.key === 'ArrowLeft')
    const forward = !e.shiftKey && (mod && !e.altKey ? keyOf(e) === ']' : !mod && e.altKey && e.key === 'ArrowRight')
    if (e.key === 'Escape' || back || forward) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!forward && !(e.key === 'Escape' && breaksOff(e))) layer.escape()
      return
    }
    layer.key?.(e)
    // Pointer-opened menus can leave focus in the original row or field.
    // Keep its native button activation, typing and row commands below the menu.
    const surface = layer.surface?.()
    if (surface && e.target instanceof Node && !surface.contains(e.target) &&
      ((!e.ctrlKey && !e.metaKey && !e.altKey) || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }, true)
  window.addEventListener('keydown', (e) => {
    const layer = top()
    if (!layer?.late) return
    // A late layer that covers the app (a page) keeps Tab inside it too, after the field had the key.
    if (e.key !== 'Escape') return void (e.defaultPrevented || layer.key?.(e))
    if (e.defaultPrevented) return
    e.preventDefault()
    // A hover card goes with it, and takes no Escape of its own from what is open under the pointer.
    for (const card of stack.filter((l) => l.hover && l !== layer)) card.escape()
    layer.escape()
  })
}

// --- focus

const TABBABLE = 'a[href], button, input, select, textarea, [tabindex]'
const focusable = (el: HTMLElement) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0 && !el.closest('[inert]')
// Out of reading is out of the keyboard too: what is aria-hidden (a phone's covered pane, App.tsx) takes no Tab stop.
const unread = (el: Element) => Boolean(el.closest('[aria-hidden="true"]'))
/** What Tab reaches inside `root`, in order. */
export function tabbable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => {
    if (!focusable(el) || unread(el)) return false
    // Tab stops once on a radio group: at its checked radio.
    return !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked && root.querySelector(`input[type=radio][name="${CSS.escape(el.name)}"]:checked`))
  })
}

/** Tab stays inside `root`: it wraps at either end, and from outside it comes in. */
export function keepTab(e: KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== 'Tab' || !root) return
  const items = tabbable(root)
  const active = document.activeElement
  // Something further on in that direction: the browser's own step stays inside.
  const side = e.shiftKey ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING
  if (active && root.contains(active) && items.some((el) => el !== active && el.compareDocumentPosition(active) & side)) return
  e.preventDefault()
  const next = (e.shiftKey ? items.at(-1) : items[0]) ?? root
  next.focus({ preventScroll: true })
  // What scrolls (a menu in a short window, a list of pages) shows what it has come round to, as the browser does at any other step.
  next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
}

// A phone's covered pane is aria-hidden and not inert (inert costs the whole pane's style and layout
// on each open and Back, App.tsx), so the browser's own Tab would still step into it. Where its next
// stop is in something hidden from reading, Tab goes on to the next one that is not, or round to the
// first; Shift+Tab the same way back. Any other Tab is the browser's.
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.metaKey) return
    // The whole document: a sheet or menu is drawn outside #root, and the browser's order runs through it.
    const active = document.activeElement
    const all = [...document.body.querySelectorAll<HTMLElement>(TABBABLE)].filter(focusable)
    const order = e.shiftKey ? all.reverse() : all
    // From outside the page (focus on the body) the browser comes in at the first stop in that direction.
    const outside = !(active instanceof HTMLElement) || active === document.body
    const ahead = (el: HTMLElement) => outside || (el !== active && Boolean(el.compareDocumentPosition(active) & (e.shiftKey ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING)))
    // Nothing further on: the browser takes focus out of the page, as anywhere.
    const next = order.find(ahead)
    if (!next || !unread(next)) return
    const to = order.find((el) => ahead(el) && !unread(el)) ?? order.find((el) => !unread(el))
    if (!to) return
    e.preventDefault()
    to.focus()
  })
}

// --- the app behind a modal

// Who holds what. Not read out, and out of the keys' way (keepTab): a finger is kept out by what lies over it.
const held = new Map<Element, number>()
const voice = (el: Element) => (held.has(el) || el.hasAttribute('data-covered') ? el.setAttribute('aria-hidden', 'true') : el.removeAttribute('aria-hidden'))
// Focus that some code of the app's own asks for behind a modal goes back to where it was.
const kept = (el: Element) => [...held.keys()].some((h) => h.contains(el))
const keepOut = (e: FocusEvent) => {
  const to = e.target, from = e.relatedTarget
  if (!(to instanceof HTMLElement) || !kept(to)) return
  if (from instanceof HTMLElement && from.isConnected && !kept(from)) from.focus({ preventScroll: true })
  else to.blur()
}
function holdAll(all: Element[]): () => void {
  if (!held.size && all.length) document.addEventListener('focusin', keepOut)
  for (const el of all) { held.set(el, (held.get(el) ?? 0) + 1); voice(el) }
  return () => {
    for (const el of all.splice(0)) {
      const left = held.get(el)! - 1
      if (left) held.set(el, left)
      else held.delete(el)
      voice(el)
    }
    if (!held.size) document.removeEventListener('focusin', keepOut)
  }
}
/** A phone's pane under another (App.tsx): the chat under the list, the list under a chat. */
export function coverPane(pane: Element, on: boolean) {
  pane.toggleAttribute('data-covered', on)
  voice(pane)
}
/** The app behind a modal takes no focus, clicks or reading until every holder lets go. */
export function holdApp(): () => void {
  const root = document.getElementById('root')
  return holdAll(root ? [root] : [])
}

/** A modal drawn inside the app (a panel's form sheet or popover, which is no portal) cannot hold the
 *  whole app: it would hold itself. Everything beside it is held instead, at each level up to the
 *  root, but for what `keep` names (its own dim, which a tap must still reach). */
export function holdAround(el: HTMLElement, keep?: (beside: Element) => boolean): () => void {
  const root = document.getElementById('root')
  const all: Element[] = []
  if (root?.contains(el)) {
    for (let at: Element = el; at !== root && at.parentElement; at = at.parentElement) {
      for (const beside of at.parentElement.children) {
        if (beside === at || beside.hasAttribute('inert') || keep?.(beside)) continue
        all.push(beside)
      }
    }
  }
  return holdAll(all)
}

const coarse = () => fits('(pointer: coarse)')

// What opened a layer is what has focus as it opens. A control that is disabled while it
// works (a bot's button, until the modal it asked for arrives) loses focus for that alone:
// it is remembered here, and is still the opener.
let last: HTMLElement | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => (last = e.target as HTMLElement), true)
  document.addEventListener('focusout', (e) => (last = e.relatedTarget || (e.target as HTMLElement).matches(':disabled') ? last : null), true)
}
export function focusNow(): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null
  return marked(active && active !== document.body ? active : last?.isConnected ? last : active)
}
// On an iPhone and an iPad a tap moves no focus (a button takes none): what opens a layer there is
// not what has the focus as it opens, which is still the field he was typing in. The control last
// pressed, until the focus moves or a key is pressed (from then the focus says what opens a layer).
let pressed: HTMLElement | null = null
const TEXT = 'input, textarea, [contenteditable]'
const controlAt = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('button, a[href], [role=button], [tabindex]') : null)
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => { pressed = controlAt(e.target) }, true)
  document.addEventListener('focusin', () => { pressed = null }, true)
  document.addEventListener('keydown', () => { pressed = null }, true)
}
/** How focus comes back from a layer opened now, where its opener is a text field on a touch screen
 *  (focusBack). `pressed`: the control pressed to open it. `typing`: an on-screen keyboard is up for
 *  the field; with none (a hardware keyboard types into it) the field takes the focus back. */
export type Back = { pressed: HTMLElement | null; typing: boolean }
export const backNow = (): Back => ({ pressed: pressed?.isConnected && !pressed.matches(TEXT) ? marked(pressed) : null, typing: softKeyboardUp() })

// What an opener is, beyond its node: a list or a header drawn again while a layer is open (a row
// that moved to another group, a bar redrawn at a new size) makes a new node for the same control.
// Noted as it opens, while its place in the page can still be read; its look (open, away) is not part of it.
const marks = new WeakMap<HTMLElement, string>()
// An opener inside another layer (a menu's item that opened a panel) goes with that layer: focus then
// goes where that layer's own would have gone, to what opened it (useModal notes each one's).
const modalOpeners = new Map<HTMLElement, HTMLElement | null>()
const within = new WeakMap<HTMLElement, HTMLElement>()
// What it stood in that has the keyboard's place of its own (a message, for a button of the bar that comes and goes with the focus).
const homes = new WeakMap<HTMLElement, HTMLElement>()
const KEPT = ['role', 'aria-label', 'title', 'name', 'href']
const scopeOf = (el: Element) => {
  const at = el.parentElement?.closest('[id], [data-id], [data-mention], [data-channel], [data-nav]')
  return at ? [...at.attributes].filter((a) => a.name === 'id' || a.name.startsWith('data-')).map((a) => `${a.name}=${a.value}`).join(' ') : ''
}
// Who a control stands for, where its row says so: a member, a chat, a mention. With one, that is what
// it is: its words and its look are what is live about it (a member's device and where it is, a chat's
// unread count), and they change while a layer it opened is open, so a row drawn anew with other
// words is still the same row (before, a presence change sent focus to the body). Without one, its words.
const IDENTITIES = ['data-key', 'data-nav', 'data-channel', 'data-mention'] as const
const identityOf = (el: Element) => {
  for (const name of IDENTITIES) {
    const value = el.getAttribute(name)
    if (value) return `${name}=${value}`
  }
  return null
}
// A tooltip takes a control's title into data-tip once hovered (Tooltip.tsx): one label either way.
const markOf = (el: HTMLElement) => {
  const who = identityOf(el)
  if (who) return [el.tagName, el.getAttribute('role') ?? '', who, scopeOf(el)].join('\n')
  return [el.tagName, ...KEPT.map((name) => el.getAttribute(name) ?? (name === 'title' ? el.getAttribute('data-tip') : null) ?? ''), ...[...el.attributes].filter((a) => a.name.startsWith('data-') && !a.name.startsWith('data-tip')).map((a) => `${a.name}=${a.value}`), (el.textContent ?? '').trim().slice(0, 160), scopeOf(el)].join('\n')
}
/** Note what `el` is, so that focus can find it again once it is drawn anew (openerNow). */
export function marked<T extends HTMLElement | null>(el: T): T {
  if (el && el !== document.body && !marks.has(el)) {
    marks.set(el, markOf(el))
    const home = el.parentElement?.closest<HTMLElement>('[tabindex]')
    if (home) homes.set(el, home)
    for (const [root, opener] of modalOpeners) if (opener && root.contains(el)) within.set(el, opener)
  }
  return el
}
/** The opener itself while it is in the page, else the one control now drawn in its place. */
export function openerNow(opener: HTMLElement): HTMLElement | null {
  if (opener.isConnected) return opener
  const mark = marks.get(opener)
  const same = mark ? [...document.getElementsByTagName(opener.tagName)].filter((el): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0 && !el.matches(':disabled') && markOf(el) === mark) : []
  if (same.length === 1) return same[0]!
  const outer = within.get(opener), home = homes.get(opener)
  return outer ? openerNow(outer) : home?.isConnected ? home : null
}
/** A press made again, on `on`: the same one, where that is still in the page. */
export const pressAgain = (press: MouseEvent, on: Element) => on.isConnected && on.dispatchEvent(new (press.constructor as typeof MouseEvent)('click', press))
// The latest press, and the one that led away from where it was made (leadsAway).
type Press = { x: number; y: number; at: number }
let latest: Press | null = null, led: Press | null = null
if (typeof window !== 'undefined') window.addEventListener('click', (e) => {
  const now = { x: e.clientX, y: e.clientY, at: e.timeStamp }
  // (A key presses what has the focus: it is no tap. And after a press on something else, the next one is no second tap.)
  if (!led || !e.detail || now.at - led.at >= 400 || Math.hypot(now.x - led.x, now.y - led.y) >= 24) return void ([latest, led] = [now, null])
  e.preventDefault()
  e.stopImmediatePropagation()
}, true)
/** What the latest press was on goes away with it: Back, a page that closes, a panel pressed off. The second tap of a quick
 *  double one was meant for the same, and is nobody's, whatever stands in that place by then. */
export const leadsAway = () => { led = latest }
/** For something clear over what cannot take a press yet, while a page or a panel is still on its way out: the last press on it
 *  is kept, and `made` once that is gone, `on` what is asked for then. */
export function pressesKept() {
  let last: { press: MouseEvent; on: () => Element | null } | null = null
  return {
    keep(press: MouseEvent, on: () => Element | null) { last = { press, on } },
    drop() { last = null },
    made() {
      const kept = last
      last = null
      if (kept && performance.now() - kept.press.timeStamp < 5000) setTimeout(() => { const on = kept.on(); if (on) pressAgain(kept.press, on) })
    },
  }
}
/** What he sees at a place under those clear shields. */
export const underShields = (x: number, y: number) => document.elementsFromPoint(x, y).find((el) => !el.matches('.panel-shield, .going-shield')) ?? null
/** What opened a layer, pressed again while that is still on its way out: the press waits until it is gone, and is made then.
 *  (The app hears that it is closed only then. Until then it had it for open, and the press came to nothing.) Returns what ends
 *  the wait: with it `gone`, the press is made. */
export function pressWaits(opener: HTMLElement | null) {
  let press: MouseEvent | null = null
  const listeners = new AbortController()
  window.addEventListener('click', (e) => {
    const on = controlAt(e.target)
    press = on && opener && on === openerNow(opener) ? e : null
    if (!press) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }, { capture: true, signal: listeners.signal })
  return (gone: boolean) => {
    listeners.abort()
    if (!gone || !press) return
    const on = press.target as Element, now = on.isConnected ? on : openerNow(opener!)
    if (now) pressAgain(press, now)
  }
}
/** Focus goes back to what opened a layer as it goes: one rule for every layer that took focus
 *  (a modal, the search field). `root`: the layer, while it is still in the page. `back`: what was
 *  noted as it opened (backNow). */
export function focusBack(opener: HTMLElement | null, root?: HTMLElement | null, back?: Back) {
  const active = document.activeElement
  // Only when focus was left in the layer (or nowhere): a close that already moved it keeps its choice.
  if (active && active !== document.body && !root?.contains(active)) return
  opener = opener && openerNow(opener)
  if (!opener) return
  // A touch screen keeps its keyboard down: focus does not go back into a text field by itself where
  // that would bring the on-screen keyboard up again. It goes to the control that was pressed to open
  // the layer (it stayed nowhere: on the page's body, from where a key or a reader starts at the top).
  // A field a hardware keyboard was typing into (no on-screen keyboard was up for it) takes it back.
  if (coarse() && opener.matches(TEXT) && (back?.typing ?? true)) {
    opener = back?.pressed ? openerNow(back.pressed) : null
    if (!opener) return
  }
  handBack(opener)
}

const CONTROLS = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
/** What had the keyboard in a layer goes, and nothing took the focus over (a step that gave way to the next one, a button its
 *  own press took away): the nearest place around it that stays keeps it, so Tab goes on from there and not from the page's top. */
function placeKept(el: HTMLElement) {
  let had: HTMLElement | null = null, around: HTMLElement[] = []
  const took = (e: FocusEvent) => {
    had = e.target as HTMLElement
    around = []
    for (let at = had.parentElement; at && el.contains(at); at = at.parentElement) around.push(at)
  }
  const watch = new MutationObserver(() => {
    if (!had || had.isConnected) return
    had = null
    const stays = around
    // What the layer does about it itself, it does with the same change.
    requestAnimationFrame(() => {
      const place = stays.find((at) => at.isConnected && at.getClientRects().length > 0)
      if (place) parkOnList(place)
    })
  })
  el.addEventListener('focusin', took)
  watch.observe(el, { childList: true, subtree: true })
  return () => { el.removeEventListener('focusin', took); watch.disconnect() }
}

/** A layer keeps the keyboard when a control of its own frame (`frame`: its head) had focus and is
 *  taken out of the page (a button that a lost right removes): focus, left on nothing, moves to the
 *  layer's way out (`exit`), else to its first control, and as focusBack never into a text field on a
 *  touch screen. For what the layer holds, see placeKept. The answer is the layer's onFocusCapture. */
export function useFocusKept(root: RefObject<HTMLElement | null>, frame: string, exit?: string) {
  const held = useRef<Element | null>(null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const watch = new MutationObserver(() => {
      const gone = held.current
      if (!gone || gone.isConnected) return
      held.current = null
      const active = document.activeElement
      if (active && active !== document.body) return
      const shown = (all: string) => [...el.querySelectorAll<HTMLElement>(all)].find((c) => c.getClientRects().length > 0 && !(coarse() && c.matches('input, textarea, [contenteditable]')))
      ;((exit && shown(exit)) || shown(CONTROLS))?.focus({ preventScroll: true })
    })
    watch.observe(el, { childList: true, subtree: true })
    const free = placeKept(el)
    return () => { watch.disconnect(); free() }
  }, [root, exit])
  return (e: { target: EventTarget }) => {
    const at = e.target as Element, el = root.current
    held.current = el && [...el.querySelectorAll(frame)].some((part) => part.contains(at)) ? at : null
  }
}

/** A layer for as long as `open`: Escape (and `key`) while it is the top one. */
export function useLayer(open: boolean, escape: () => void, options: { key?: (e: KeyboardEvent) => void; late?: boolean; hover?: boolean; typed?: boolean; surface?: () => HTMLElement | null; box?: () => HTMLElement | null; light?: ((then: () => void) => void) | undefined; card?: Card | null; opener?: HTMLElement | null; place?: string; round?: number } = {}) {
  const live = useRef({ escape, light: options.light, key: options.key, surface: options.surface, box: options.box, card: options.card })
  // A card that stops being one still names its element, for its step back to be undone.
  live.current = { escape, light: options.light, key: options.key, surface: options.surface, box: options.box, card: options.card ?? (live.current.card && { ...live.current.card, dismiss: () => {} }) }
  const layer = useRef<Layer | null>(null)
  const late = Boolean(options.late)
  const modal = Boolean(options.surface)
  const card = Boolean(options.card)
  const [asCard] = useState<Card>(() => ({ el: () => live.current.card?.el() ?? null, dismiss: () => live.current.card?.dismiss(), pushed: () => Boolean(live.current.card?.pushed?.()) }))
  useLayoutEffect(() => {
    if (!open) return
    const mine = (layer.current = openLayer(() => live.current.escape(), {
      key: (e) => live.current.key?.(e),
      late,
      hover: options.hover,
      typed: options.typed,
      surface: modal ? () => live.current.surface?.() ?? null : undefined,
      box: () => live.current.box?.() ?? null,
      light: options.light && ((then) => live.current.light?.(then)),
      card: card ? asCard : undefined,
      opener: options.opener,
      place: options.place,
    }))
    return () => {
      mine.close()
      layer.current = null
    }
    // A layer that becomes a card or stops being one (a phone turned) keeps its place: it is not
    // closed and opened again on top of the stack, above what was opened over it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, late, modal, options.round])
  useLayoutEffect(() => layer.current?.setCard(card ? asCard : undefined), [card])
  return {
    top: () => Boolean(layer.current?.top()),
    /** Off the stack before it unmounts: a layer on its way out. A card that goes says on what clock. */ drop: (clock?: Clock) => layer.current?.close(clock),
    /** A card under a finger, `away` of its way off (0 to 1); null: let go, to where it was, on `clock`. */ draw: (away: number | null, clock?: Clock) => layer.current?.draw(away, clock),
    opener: () => layer.current?.opener(),
    below: () => layer.current?.below() ?? null,
  }
}

/** A modal layer over `root`: on the stack, Tab kept inside, and focus back to what opened it
 *  when it goes. `hold` takes the app behind from him (holdApp). `release()` does the going early, for a
 *  layer that animates out: from then the keys are no longer its own; `again()` takes it all back, where it
 *  stays after all (taken-off.ts). `waits`: what opened it, pressed while it goes (pressWaits). `layer`: all that it
 *  draws, where `root` is only its card (the dim round a sheet is the sheet's too): a touch
 *  outside it, where it is not under the finger, is refused. */
export function useModal(root: RefObject<HTMLElement | null>, escape: () => void, options: { key?: (e: KeyboardEvent) => void; hold?: boolean; opener?: HTMLElement | null; layer?: RefObject<HTMLElement | null>; /** See Entry. */ light?: (then: () => void) => void; /** A phone card (see Card): it stacks over another. */ card?: Card | null; /** See vacated. */ place?: string } = {}) {
  const [opener] = useState(() => (options.opener ? marked(options.opener) : focusNow()))
  const [back] = useState(backNow)
  const letGo = useRef<((clock?: Clock) => void) | null>(null)
  const [round, setRound] = useState(0)
  const layer = useLayer(true, escape, {
    round,
    key: (e) => {
      keepTab(e, root.current)
      options.key?.(e)
    },
    surface: () => options.layer?.current ?? root.current,
    box: () => root.current,
    light: options.light,
    card: options.card,
    opener,
    place: options.place,
  })
  const hold = Boolean(options.hold)
  useLayoutEffect(() => {
    const free = hold ? holdApp() : undefined
    const card = root.current, unwatch = card ? placeKept(card) : undefined
    if (card) modalOpeners.set(card, opener)
    let done = false
    const release = (letGo.current = (clock?: Clock) => {
      // Taking another card's place, it goes back to what opened that one.
      const first = layer.opener() ?? opener
      layer.drop(clock)
      free?.()
      unwatch?.()
      if (card) modalOpeners.delete(card)
      if (done) return
      done = true
      focusBack(first, root.current, back)
    })
    return () => release()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hold, round])
  return { ...layer, release: (clock?: Clock) => letGo.current?.(clock), again: () => setRound((n) => n + 1), waits: () => pressWaits(back.pressed ?? opener) }
}

// --- Back

// A layer that Back closes (a phone's back gesture or button, the browser's Back) has one history
// entry while it is open. Each entry carries the layers open at it, outermost first
// (history.state.layers), so a layer closes exactly when Back reaches an entry that no longer lists
// it: Back from a menu inside Settings, or a sheet inside a sheet, closes the inner one alone, and
// any layer that takes Back through useBackEntry gets that by itself. A layer closed another way
// takes its entry back with it; an entry left behind (the page changed under an open menu) is
// stepped over in the direction of travel.
const backOpen = new Set<string>()
// Entries outlive the page that made them (a reload, an update), and on the next one React counts its ids from the start again: a
// layer there took an older one's entry for its own and got none, and Back closed the one under it as well. An id says which page's it is.
const PAGE = Math.random().toString(36).slice(2)
const entryLayers = (): string[] => (Array.isArray(history.state?.layers) ? history.state.layers : [])
// A page that starts anew has none of the layers its entry lists, and what is under that entry is of the page before: Back onto it
// would load that one. React counts its ids from the start again, so a layer opened now took such a name for its own entry, and got none.
if (typeof window !== 'undefined' && entryLayers().length) history.replaceState({ ...history.state, layers: [] }, '')
// A link that opens a layer (#/inbox) makes a history entry of its own (see linkEntry).
const LINK = 'link'
// The layers of the entry he was on before the newest one: a link's fresh entry has no state yet.
let lastLayers: string[] = []
// The layers of the entry he is on, also a fresh one's (none), and those of the one that the popstate being heard has left.
let hereLayers: string[] = [], leftLayers: string[] = []
// Which of the app's pages it belongs to, by the number the app gives each (App.tsx): the later one has the higher number, and a
// layer's entry has its page's. This says whether a step went forward: WebKit's Navigation API is there and knows no traversal.
let herePage: number | undefined, newestPage = 0
const entryPage = (): number | undefined => history.state?.vocorumRoute ?? history.state?.overRoute
/** The app has given the entry he is on its number: a new one, with none after it. */
export function pageStamped(at: number) { herePage = newestPage = at }
const note = () => {
  hereLayers = entryLayers()
  if (history.state === null) return
  lastLayers = hereLayers
  herePage = entryPage()
}
type Nav = { currentEntry: { index: number } | null }
const nav = typeof window === 'undefined' ? undefined : (window as { navigation?: Nav }).navigation
// A step this file takes through history (a left-behind entry stepped over, a closed layer's entry
// taken back) lands a moment later. A layer opened before it lands waits for it: an entry pushed on
// the entry being left would be left with it, and the landing would close that layer at once. (WebKit's
// navigation.canGoBack can be false with entries behind, so every step back is taken and waited for.
// Forward onto a left-behind last entry has nowhere on to go, and no popstate would end its wait: the
// step goes back instead, as if that Forward had not been taken.) Each step in flight waits for a
// popstate of its own, of any kind.
let landing: Promise<void> | null = null
let steps = 0
let landed = () => {}
// A step whose popstate does not come (nothing behind to go to, a shell that swallows it) is given
// up after this long: what waited for it goes on, on the entry that was to be left, which is then
// an entry left behind and stepped over as any other. A step lands in a few milliseconds; a second
// is far past a slow device's, and short enough that a tap is not lost.
const LAND_MS = 1000
let lost = 0
let onward = false
const arrive = () => {
  window.clearTimeout(lost)
  passing = false
  steps = 0
  landing = null
  landed()
}
// An address that arrives from outside this file while a step back is on its way (a link followed,
// the app's shell opening a place, the address bar; the app's own pages wait, see goTo) is a new
// entry on the entry being left. The step then lands on that entry, or on the one under it where the
// browser had already worked out where it goes, and the address was undone: he stayed where he was.
// Such an arrival is known by one more entry and another address than the step set off from; it is
// not the step's landing, and once the step has landed it goes forward again, onto the address, and
// over the closed layer's entry on the way there. The address stays one entry, over the entry left
// behind, which Back steps over.
let setOff: { entries: number; at: number | undefined; href: string } | null = null
// The entry just landed on is only passed: this file goes on from it at once (forward onto an address
// that came meanwhile, over a closed layer's entry, past a link's entry). Its page is not drawn: the
// route waits for where the steps end (passingEntry, afterLanding).
let passing = false
// The popstate being heard is the landing of a step of this file's, not a Back or Forward of his.
let landingOurs = false
export const passingEntry = () => passing
let overtaken = false
// A fragment navigation's new entry has no state until the app stamps it (after this file has looked):
// known so also where the browser keeps no more entries (Chromium's 50, where neither the count nor the
// index moves) and where there is no Navigation API (WebKit).
const cameFromOutside = () => steps > 0 && setOff !== null && location.href !== setOff.href &&
  (history.state === null || history.length > setOff.entries || (setOff.at !== undefined && (nav?.currentEntry?.index ?? -1) > setOff.at))
function travel(forward: boolean) {
  const at = nav?.currentEntry?.index
  onward = forward
  if (!steps) {
    landing = new Promise<void>(done => (landed = done))
    setOff = forward ? null : { entries: history.length, at, href: location.href }
    overtaken = false
  }
  steps++
  window.clearTimeout(lost)
  lost = window.setTimeout(arrive, LAND_MS)
  if (forward) history.forward()
  else history.back()
}
/** Runs `enter` once no step of this file is on its way through history (at once when none is). */
export function afterLanding(enter: () => void) {
  const wait = (): unknown => (landing ? landing.then(wait) : enter())
  wait()
}
/** The app goes to a page of its own (a route's hash): every place that does goes through here.
 *  While a step of this file is on its way through history (a drawer's entry being taken back as a
 *  row in it was tapped), the page waits for that step to land: pushed on the entry being left it
 *  would be left with it, and he stayed where he was with the drawer closed ("Open to answer" in
 *  the Agents drawer, when the thread's messages came before the step landed). Of two pages asked
 *  for during one wait the last is gone to, and only that one. With no step on its way the page
 *  is gone to at once, in the same turn; `then` runs right after the hash is set. */
let asked: (() => void) | null = null
let gone: string | undefined
/** Whether this new address was written by the page itself (goTo), and not by a link or by the app around it. Asked once. */
export function wentItself(hash: string) {
  const own = gone === hash
  gone = undefined
  return own
}
function whenSteady(run: () => void) {
  const waiting = asked !== null
  asked = run
  if (waiting) return
  afterLanding(() => {
    const page = asked
    asked = null
    page?.()
  })
}
export function goTo(hash: string, then?: () => void) {
  whenSteady(() => {
    gone = hash
    const from = location.href
    location.hash = hash
    if (location.href !== from) tellNow(from)
    then?.()
  })
}
// The browser tells of a new address in a task of its own, and under load that came after his next step: a row tapped, Back
// to the list, and the row's own event closed the list again. An address of the app's own is told at once, with what the
// same press changes, and the browser's word for it is not heard any more.
const OWN_MS = 5000
const told: Array<{ url: string; at: number }> = []
let telling = false
function tellNow(oldURL: string) {
  told.push({ url: location.href, at: performance.now() })
  telling = true
  try { window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href })) } finally { telling = false }
}
if (typeof window !== 'undefined') window.addEventListener('hashchange', (e) => {
  if (telling) return
  while (told[0] && performance.now() - told[0].at > OWN_MS) told.shift()
  const own = told.findIndex((one) => one.url === e.newURL)
  if (own < 0) return
  told.splice(own, 1)
  e.stopImmediatePropagation()
}, true)
/** The app's other writes of its own address with a state of its own (the Workspace's item), in place
 *  or as a new entry, wait as goTo's pages do, and are decided when they run. A new entry keeps only the
 *  layers still open of those it names: an entry naming a closed layer is that layer's, stepped over. */
export function writeEntry(make: () => { push: boolean; url: string; state: Record<string, unknown> } | null, then?: () => void) {
  whenSteady(() => {
    const entry = make()
    if (!entry) return
    const { state, url } = entry
    if (entry.push) history.pushState(Array.isArray(state['layers']) ? { ...state, layers: (state['layers'] as string[]).filter((id) => backOpen.has(id)) } : state, '', url)
    else history.replaceState(state, '', url)
    then?.()
  })
}
if (typeof window !== 'undefined') {
  note()
  // His own Back off a link's entry that no layer took (see the popstate below), until it has landed.
  let offLink = false
  // A link followed in the page is a new entry, with or without a popstate (engines differ).
  // An address from outside drops a page of the app's own still waiting: the newer intent wins.
  const overtake = () => {
    overtaken = true
    asked = null
  }
  window.addEventListener('hashchange', () => {
    hereLayers = entryLayers()
    if (cameFromOutside()) overtake()
  })
  window.addEventListener('popstate', () => {
    passing = false
    const outside = cameFromOutside()
    if (outside) overtake()
    const ours = landingOurs = steps > 0 && !outside
    if (ours && overtaken) {
      // The step has landed under the address that came meanwhile: forward again, onto it. That
      // landing is this step's, and from a closed layer's entry it goes on the same way.
      overtaken = false
      onward = true
      setOff = null
      note()
      window.clearTimeout(lost)
      lost = window.setTimeout(arrive, LAND_MS)
      passing = true
      history.forward()
      return
    }
    if (ours && --steps === 0) arrive()
    const left = leftLayers = hereLayers, leftPage = herePage
    note()
    const forward = ours ? onward
      // (After the newest page there is only what a layer left: nothing to go on to, and no popstate would come.)
      : herePage !== undefined && leftPage !== undefined && herePage < newestPage && (herePage > leftPage || (herePage === leftPage && hereLayers.length > left.length))
    // A link's entry that no layer took (a computer's Inbox is no Back layer) shows the page of the
    // entry under it. His Back from one is not done on that entry, which would change nothing: it goes
    // on to the page before, past every such entry between (two links in a row). Back that only passes
    // one, from a page opened after the link, stops on the page under it, as it did.
    // A traversal is known by its entry's state: a link's new entry has none.
    if (!ours) offLink = history.state !== null && !forward && left.at(-1) === LINK
    const innermost = entryLayers().at(-1)
    if (innermost !== undefined && !backOpen.has(innermost)) {
      passing = true
      return travel(forward)
    }
    if (!offLink) return
    offLink = false
    passing = true
    travel(false)
  })
}

/** A link that opens a layer made a history entry of its own (the app shows the page he was on under it).
 *  That entry is not a page, so it is not a Back step: the layer the link opens takes it as its own
 *  entry, and when that layer is already open below it, the entry is taken back at once. */
export function linkEntry() {
  const open = lastLayers.at(-1)
  if (open !== undefined && backOpen.has(open)) travel(false)
  else {
    history.replaceState({ ...history.state, layers: [LINK], overRoute: herePage }, '')
    hereLayers = [LINK]
    newestPage = herePage ?? 0
  }
}

export type BackEntry = { /** This layer's entry is the one on top (nothing opened over it since). */ isTop: () => boolean; /** What opened over it since and has a step back of its own is still there, and goes first. (Not the same as no longer on top: its own entry can be gone, after a Back that did not close it.) */ covered: () => boolean; /** Close as Back would: take its entry back if it is on top, else call onBack at once. */ back: () => void }

/** While `open`, the layer has its history entry and `onBack` runs when Back leaves it. Still open after that (it asks first, or
 *  is not let go), it gets another: or his next Back took the page under it as well, and on the app's first page the app. */
export function useBackEntry(open: boolean, onBack: () => void, /** What it is (see vacated): drawn again, its entry is still its own. */ place?: string): BackEntry {
  const made = useId()
  const id = place ? `place:${place}` : `${PAGE}${made}`
  const run = useRef(onBack)
  run.current = onBack
  // Its entry already on its way back (back()): what closes it next must not take another step. A
  // sheet whose owner goes in the tick its confirmed action runs (a queue row drawn anew by that
  // very action) was stepped back twice, past the app's first page.
  const stepped = useRef(false)
  // The layers its entry stands on. Any other that is open came after it, and lies over it.
  const under = useRef<string[]>([])
  const over = (top = entryLayers().at(-1)) => top !== undefined && top !== id && backOpen.has(top) && !under.current.includes(top)
  useEffect(() => {
    if (!open) return
    stepped.current = false
    under.current = entryLayers()
    let url = location.href, live = true
    backOpen.add(id)
    let left = false
    const enter = () => {
      url = location.href
      left = false
      const all = entryLayers(), own = all.indexOf(id)
      under.current = own < 0 ? all : all.slice(0, own)
      // Drawn again while its entry is still listed (gone for a rotation, and what opened over it
      // kept its entries on top): that entry is still its own, under theirs.
      if (own >= 0) { /* its entry */ }
      else if (all.at(-1) === LINK) history.replaceState({ ...history.state, layers: [...all.slice(0, -1), id] }, '')
      else history.pushState({ ...history.state, layers: [...all, id] }, '')
      note()
    }
    const onPop = () => {
      const was = left
      left = !entryLayers().includes(id)
      if (!left) return
      // Once for a Back of his: when the entry under it is left behind and stepped over, that landing is no second
      // Back (a question over the menu it came from, already on its way down, was taken away at once). Nor is one
      // that closes what lay over it meanwhile.
      if (!was || !(landingOurs || over(leftLayers.at(-1)))) run.current()
      takenOff(() => !live, () => afterLanding(() => { if (live && left && !over()) enter() }))
    }
    afterLanding(() => {
      if (!live) return
      enter()
      window.addEventListener('popstate', onPop)
    })
    return () => {
      live = false
      window.removeEventListener('popstate', onPop)
      backOpen.delete(id)
      // Closed another way: its entry goes too. Not when it opens again at once (a remount), and
      // not when a layer opened as this closed already has the top: that entry stays and is
      // stepped over later.
      queueMicrotask(() => {
        if (backOpen.has(id) || stepped.current) return
        if (entryLayers().at(-1) === id && location.href === url) { stepped.current = true; travel(false) }
      })
    }
  }, [open, id])
  return {
    isTop: () => entryLayers().at(-1) === id,
    covered: () => over(),
    back: () => {
      if (entryLayers().at(-1) !== id) return run.current()
      if (stepped.current) return
      stepped.current = true
      travel(false)
      // Landed, or come to nothing: then it is still open, and its next way out takes a step again.
      afterLanding(() => { stepped.current = false })
    },
  }
}
