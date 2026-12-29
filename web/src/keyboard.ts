// Phone keyboard dock. A keyboard only counts as open when the visual viewport
// shrinks by 120 px or more within 900 ms of a text field gaining focus (a
// hardware keyboard or a desktop focus is not a keyboard). While open the app
// is sized to the visual viewport, the page pan iOS adds is undone so the
// header stays put, and the state is re-checked while the field is focused
// (a field removed while focused never fires focusout).

import { appCan, appReady } from './native.ts'
import { passDown } from './pass-down.ts'
import { listen, setOff } from './perf.ts'
import { asSeen, byTheClock, reducedMotion, sheetMotion } from './motion.ts'
import { isEnd, moveList, movesAgain, outOfView, readingList, roomTraded, staysLifted } from './follow.ts'
import { fits } from './window-fits.ts'
import { roomIn } from './scroller.ts'
import { FITS, keepsHead, liftSheet, sheetLift } from './sheet-keys.ts'

const THRESHOLD = 120
const WINDOW_MS = 900
/** The chat's foot (Chat.tsx): the jump button's dock and the bar the chat ends in, whichever it is
 *  (the message box, or the bar of a chat that has none), in one box. A chat with no jump button
 *  may have the bar itself as its foot. What a keyboard lying over the page
 *  lifts, and where the chat's list ends. */
export const FOOT = '.chat-foot'
const BAR = ':is(.footer, .archived-bar, .output-bar)'
// What a keyboard lying over the page moves itself (installKeyboardOverlay): the chat, by its foot
// and list, and a phone's sheets, by their layer.
const MOVED = '.chat, .sheet-layer.phone'
// The app's frame: the page, its root and the app, which keep the whole screen. Each surface (the
// chat, a page, a panel, a dialog's layer, Settings) is one of their children.
const FRAME = 'body, #root, .app'
// The room the chat's bar keeps for the home bar: its bottom padding on a phone (10 with none), the margin
// under it on an iPad, whose bar is a card. The foot around a bar has no padding of its own, so it is read
// from the bar.
const homeRoom = (foot: Element | null | undefined) => {
  const bar = foot?.matches(BAR) ? foot : foot?.querySelector(`:scope > ${BAR}`)
  if (!bar) return 10
  const { marginBottom, paddingBottom } = getComputedStyle(bar)
  return parseFloat(marginBottom) || parseFloat(paddingBottom) || 10
}

// For a sheet that takes the keyboard's place (the + sheet): how tall the last keyboard was
// (0 before any), and a way to say the keyboard was sent away from code, so the layout follows
// at once and not on the next check.
// Before the first keyboard of a launch it is the last one this device showed at this width,
// remembered: the sheet then stands where the keyboard will, and the box does not move when the
// keyboard takes its place. (A guess of the common height was some points out on some phones.)
const HEIGHT_KEY = () => `vocorum.keyboard-height.${window.innerWidth}`
let lastHeight = 0
let lastWidth = -1
let settle = () => {}
const remember = (height: number) => {
  lastHeight = height
  lastWidth = window.innerWidth
  try { if (localStorage.getItem(HEIGHT_KEY()) !== String(height)) localStorage.setItem(HEIGHT_KEY(), String(height)) } catch { /* private mode */ }
}
export const keyboardHeight = () => {
  if (lastHeight > 0 && lastWidth === window.innerWidth) return lastHeight
  let kept = 0
  try { kept = Number(localStorage.getItem(HEIGHT_KEY())) || 0 } catch { /* private mode */ }
  return kept > 0 ? kept : lastHeight
}
/** The keyboard's height where none was seen yet: an iPhone's usual one, and on an iPad the one of its long side, both
 *  ways up, as Discord's + drawer there (498 on a 13-inch iPad). */
export const likelyKeyboard = () => keyboardHeight() || (window.innerWidth >= 768 && window.innerHeight >= 600
  ? Math.min(498, Math.round(Math.max(screen.width, screen.height) * 0.362)) : 336)
export const settleKeyboard = () => settle()
/** The app's shell moves the window with the keyboard (it marks the page with data-kb, and its app
 *  info lists the feature); elsewhere the keyboard lies over the page and this file docks it. */
export const keyboardShell = () => 'kb' in document.documentElement.dataset || appCan('keyboard')
/** Whether an on-screen keyboard is on the screen (not a hardware keyboard's slim bar): only then
 *  is Return a new line on a touch screen. With a Smart Keyboard or any hardware keyboard on an
 *  iPad, iOS shows at most its shortcut bar (well under 120pt), and Enter sends, as on Discord. */
export const softKeyboardUp = () => {
  const root = document.documentElement
  if (keyboardShell()) return root.dataset['kb'] === 'open' && px('--kb-height') >= THRESHOLD
  return root.dataset['keyboard'] === 'open'
}
/** Whether the keyboard is up, as the shell or the dock says. */
export const keyboardUp = () => (keyboardShell() ? document.documentElement.dataset['kb'] === 'open' : document.documentElement.dataset['keyboard'] === 'open')

/** The iPhone app keeps its web view the whole screen and the keyboard lies over it; the page
 *  moves its own layers in step (see installKeyboardOverlay). */
export const keyboardOverlay = () => 'kbOverlay' in document.documentElement.dataset
// An app can report the on-screen keyboard even with a fine pointer. Its
// Return edits the draft or takes a choice. A hardware bar alone does not.
export const softwareReturn = () => (keyboardOverlay() || fits('(pointer: coarse)')) && softKeyboardUp()
// A search shows what it finds as he types. Nothing is left for "Search" on the Return key but to let the keyboard go, so that he
// sees it, as in the iPhone's own apps.
if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => {
  const el = e.target
  if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || !(el instanceof HTMLInputElement) || el.getAttribute('enterkeyhint') !== 'search' || !softwareReturn()) return
  // Behind the key: a form it submits hears of it first.
  setTimeout(() => el.blur())
})
// What the app wrote on the root, read from the root's own style where it is (it always writes
// there): reading the computed style would first style the page again for the app's change,
// before the box can set off. The duration may come in seconds.
const px = (name: string) => {
  const own = document.documentElement.style.getPropertyValue(name).trim()
  const value = own || getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return (parseFloat(value) || 0) * (/\ds$/.test(value) && !value.endsWith('ms') ? 1000 : 1)
}
const curve = () => document.documentElement.style.getPropertyValue('--kb-curve').trim() || getComputedStyle(document.documentElement).getPropertyValue('--kb-curve').trim()
/** The keyboard's own time and curve, for what goes along with it. */
export const keyboardClock = () => ({ duration: px('--kb-duration') || 250, easing: curve() || 'ease' })
/** What the keyboard moves, by the name its moves have. */
export const KB_MOVE = 'kb-move'
/** How far the message box stands lifted over the keyboard, where the keyboard lies over the page:
 *  the keyboard's height less the home bar's room the box already keeps (0 elsewhere). It stands 10px over the keyboard, and
 *  over the drawer in its place, also where it rests nearer to the screen's foot (an iPad with a home button). */
export const liftFor = (foot: Element | null, height: number) => Math.max(0, height + Math.min(height, 10 - homeRoom(foot)))
const footOf = (chat: Element) => chat.querySelector<HTMLElement>(`:scope > ${FOOT}`)
const covered = (chat: Element, height: number) => chat === standFor ? Math.max(height, stand) : height
// With a hardware keyboard the shell reports a shortcut bar as cover only.
// It needs room under the field but must never become the software keyboard
// height remembered for the drawer or change what Return does.
// The shell classifies before rounding. A bar can round to the threshold
// with zero keyboard height. Use the reported cover for placement only.
const overlayCover = (height = px('--kb-height')) =>
  Math.max(height, parseFloat(document.documentElement.style.getPropertyValue('--kb-cover')) || 0)
/** Where the window ends for what floats over a page: at the keyboard's top while that lies over the page. */
export const clearFoot = () => window.innerHeight - (keyboardOverlay() && document.documentElement.dataset['kb'] === 'open' ? overlayCover() : 0)
export function keyboardLift(inside: Element) {
  const chat = inside.closest('.chat')
  return chat && keyboardOverlay() ? liftFor(footOf(chat), covered(chat, overlayCover())) : 0
}
export const KEYBOARD_EVENT = 'vocorum:keyboard'
/** For what stands on the message box without being in it: tells in each picture of a keyboard's move, and once the box stands. */
export function onBoxRides(tell: () => void) {
  let frame = 0
  const next = () => {
    frame = 0
    tell()
    if ([...document.querySelectorAll('.app > .chat')].some((chat) => footOf(chat)?.getAnimations().some((a) => a.id === KB_MOVE && a.playState !== 'finished'))) frame = requestAnimationFrame(next)
  }
  const sets = () => { frame ||= requestAnimationFrame(next) }
  window.addEventListener(KEYBOARD_EVENT, sets)
  return () => { window.removeEventListener(KEYBOARD_EVENT, sets); cancelAnimationFrame(frame) }
}
/** What holds a keyboard up while it has the focus. */
export const FIELD = 'textarea, input:not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]), select, [contenteditable=true]'
// Where a phone's sheets stand over the keyboard, where it lies over the page (installKeyboardOverlay):
// how far a layer drawn now is lifted by the rest rule (written when a keyboard move is over), and
// how far the keyboard is going (what open sheets were last given, as a move set off).
let sheetRest = 0
let sheetUp = 0
// When a field last let go of a keyboard that was up (0: a field has it again).
let fieldLeft = 0
// A blur takes the keyboard down, and the app says so a few frames later, or much later when its
// bridge is busy. Until it does, what set off or opened for the keyboard's going stays where that
// put it. Only a field taking the focus again says the keyboard stayed (the app says nothing then:
// nothing moved), and puts it all back over the keyboard at once. Time says nothing: a sheet, and
// the box, put back over the keyboard after 600 ms of silence rose and then fell with a slow
// announcement. (The app's own view of the keyboard cannot be asked here: where it lies over the
// page WebKit is deaf to it, Keyboard.swift, so the visual viewport never shows it.)
/** A field has let go of the keyboard and the app has not yet said what the keyboard did: it says
 *  so a few frames later, and until then still shows it up. */
export const keyboardLeft = () => fieldLeft > 0 && (Number(document.documentElement.dataset['kbAt']) || 0) < fieldLeft && px('--kb-height') > 0
/** A phone's sheet as it opens, where the keyboard lies over the page (its layer rises with the
 *  keyboard, composer.css). It opens where it will rest, and is put there at once. `going`: the
 *  keyboard is on its way down or is sent down as the sheet opens (viewport.ts keyboardGoing): it
 *  opens from the screen's edge. Drawn over the leaving keyboard first, it showed high, slid down
 *  with the keyboard and only then rose (on an iPhone, the new thread's model picker). A
 *  keyboard that stays (a field keeps the focus) has the sheet over it, at the height the keyboard is
 *  going to, and later keyboard moves move it as before. `atOnce` writes with no transition
 *  (motion.ts settleAtOnce). */
export function sheetOpens(layer: HTMLElement, going: boolean, atOnce: (el: HTMLElement, apply: () => void) => void) {
  if (!keyboardOverlay()) return
  const up = going ? 0 : sheetUp
  const place = () => liftSheet(layer, up, 0)
  if (up || up !== sheetRest) atOnce(layer, place)
  else if (going) place()
}
/** A sheet drawn up from its half, or down to it, while the keyboard is up: what it gives the keyboard is another. */
export const sheetStands = (layer: HTMLElement) => { const up = sheetLift(layer); if (up) liftSheet(layer, up, sheetMotion().move) }

// A sheet in the keyboard's place (the + sheet), where the keyboard lies over the page: it takes no
// room of its own. It hangs under the box, and the box stands lifted over it exactly as it does
// over the keyboard, by the same transform (installKeyboardOverlay). So the sheet rising and going
// is the box's move and nothing is laid out, and a keyboard that goes to leave the sheet in its
// place, or comes back over it, moves nothing at all: the box stays where it is.
let stand = 0
let standFor: Element | null = null
let yielding = 0
let follow = () => {}
let lead = () => false
let pull: (by: number | null) => void = () => {}
let pulled = () => 0
/** How much of the chat list's height is given up to what stands under the box (the keyboard, or
 *  a sheet in its place): the list's own room, with nothing up, is its height and this. Where the
 *  keyboard lies over the page it is the room the list has traded for its lift (its bottom margin,
 *  composer.css); elsewhere the window itself is shorter by the keyboard, and a sheet stands in the
 *  chat's foot: what it takes there now, also on its way in or out. */
export function keyboardTakes(chat: Element) {
  if (keyboardOverlay()) return parseFloat(getComputedStyle(chat).getPropertyValue('--kb-spacer')) || 0
  const sheet = chat.querySelector<HTMLElement>('.attach-sheet'), at = sheet && getComputedStyle(sheet)
  return (keyboardUp() ? keyboardHeight() : 0) + (at ? sheet.offsetHeight + parseFloat(at.marginTop) + parseFloat(at.marginBottom) : 0)
}
/** The page is about to let go of the box itself (dropKeyboard): with the iPhone app's overlay the
 *  box's move is made now, and the blur comes two frames later (the caller), so the move is
 *  already with the screen when the keyboard sets off. Going down, a page frame reached the screen about
 *  three frames after the keyboard had moved (Simulator films, Apps' trace), and the box stood,
 *  then jumped. Until the keyboard goes the box stands still in its move (LED): what it is ahead by,
 *  it is behind the keyboard by. False where nothing moves: blur at once. */
export const keyboardLeads = () => lead()
/** The sheet's height while it is open, 0 when it closes (ignored while it waits for the keyboard). */
export function keyboardStandIn(height: number, drawer?: Element) {
  const chat = drawer?.closest('.chat') ?? null
  if (!keyboardOverlay()) return
  // A sheet open again before the keyboard it was yielding to came keeps its place: the yield is
  // called off even when its height is the one already stood in for. Left waiting, the keyboard's
  // arrival took the stand-in away, and the box went down with that keyboard as it went.
  if (height > 0) { window.clearTimeout(yielding); yielding = 0 }
  if ((!height && (yielding || (chat && chat !== standFor))) || (height === stand && chat === standFor)) return
  standFor = height ? chat : null
  stand = height
  follow()
}
/** A finger draws the sheet down past where it stands, by `by` px: the box comes with it and carries it, as when it
 *  goes by itself, so there is one move and never a gap between them. null: let go of, it goes back up. (Let go of
 *  to close: keyboardStandIn(0), which goes on from where it is.) */
export const keyboardPull = (by: number | null) => pull(by)
/** How far below its place the sheet is drawn now, under a finger or on its way. */
export const keyboardPulled = () => pulled()
/** The keyboard is on its way back over the sheet: the box keeps its lift until it has set off.
 *  If none comes (a hardware keyboard), the box comes down. */
export function keyboardStandInYield() {
  if (!keyboardOverlay() || !stand || yielding) return
  yielding = window.setTimeout(() => { yielding = 0; keyboardStandIn(0) }, 700)
}
// How long before its first move the keyboard's curve, rising, is in effect begun (traces).
const KEYBOARD_LEAD = 28
// A close the page starts itself: how long the box can stand still in its move, and when it goes if the app
// has not said yet when the keyboard went (two frames to the blur, then the app: 15 to 35 ms on an iPhone).
const LED = 100
const LED_GOES = 24

// The iPhone app's overlay keyboard (its app info lists "keyboard-overlay"): asked for with a meta
// the app reads, the web view keeps the whole screen (100dvh and the window stay as they are) and
// before every keyboard move the app sets --kb-height (its final height on screen, 0px when down),
// --kb-duration, --kb-curve and data-kb on the root. The chat's foot (the box with the line above it
// and the jump button) and the chat's list move by transforms on the keyboard's own clock and curve, the box
// covering the same fraction of its travel, from its home inset to 10pt above the keyboard;
// nothing is laid out while the keyboard moves. The list stays lifted while the keyboard is up
// (follow.ts staysLifted), its top under the header, and comes down with the box, wherever it is
// read. It trades its lift for room at its end (a spacer), in one frame with its scroll, so the same
// line stays above the box, once its first rows would stay under the header, or before it is sent
// elsewhere. An iPhone draws that frame in 60 to 130 ms: as the first of the way down, the box
// stood, then jumped. A move that turns halfway carries on from where the box is. Sheets open
// over the chat rise with the keyboard by a transition (composer.css).
//
// The keyboard has already set off when this page hears of it (the app says when: data-kb-at), so
// what the page does first is
// kept small. --kb-height and --kb-cover are registered as not inherited (composer.css), so the app's
// writes style the root alone, and where the parts stand is written on each chat as --kb-lift, --kb-list and
// --kb-spacer, not inherited either: only the chat's foot and list are styled again.
// Inherited from the root, each of these had every element of the page styled again, five times
// over before the box could start. And the box's move is dated from when the app announced the
// keyboard, not from when the page was ready: its first frame drawn is where the keyboard is by
// then, and the two arrive together.
export function installKeyboardOverlay() {
  const root = document.documentElement
  // What the box stands over (the keyboard, or a sheet in its place, whichever is taller), and
  // the keyboard's own height.
  let shown = 0
  let drawerChat: Element | null = null
  let keyboard = 0
  let move = 0
  // The move made ahead of the keyboard, until the app says when that went.
  let led: { runs: Animation[]; goes: number } | null = null
  const chats = () => [...document.querySelectorAll<HTMLElement>('.app .chat')]
  const lifted = (el: HTMLElement | null) => {
    const t = el ? asSeen(el, (style) => style.translate) : 'none'
    return t === 'none' ? 0 : Math.max(0, -(parseFloat(t.split(' ')[1] ?? '0') || 0))
  }
  const place = (el: HTMLElement, lift: number, spacer: number) => {
    // On the chat and on the parts that take them by name (pass-down.ts: WebKit does not style
    // them again otherwise, so the room traded for the lift was never laid out and the box kept
    // an old lift).
    passDown(el, '--kb-lift', `${lift}px`)
    passDown(el, '--kb-list', `${lift - spacer}px`)
    passDown(el, '--kb-spacer', `${spacer}px`)
  }
  // A chat or a sheet drawn later with the keyboard still up (a new thread opened from the box) stands
  // where the others rest: composer.css gives it these, from a rule of their own that holds while the root
  // says so (data-kb-rest). The rule is written once for a keyboard's height, not for each move: written
  // on the root and inherited, or replaced in its sheet, they had the whole page styled again as each
  // keyboard move ended.
  const restRule = new CSSStyleSheet()
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, restRule]
  let restText = ''
  const restAt = (height: number) => {
    const foot = document.querySelector(`.app .chat > ${FOOT}`)
    const text = `html[data-kb-rest] .chat, html[data-kb-rest] .sheet-layer.phone, html[data-kb-rest] .offline-pill, html[data-kb-rest] [data-kb-room] { --kb-rest: ${liftFor(foot, height)}px; --kb-up: ${height}px; }`
    if (text !== restText) restRule.replaceSync((restText = text))
  }
  const rested = () => {
    if (keyboard) restAt(keyboard)
    root.toggleAttribute('data-kb-rest', keyboard > 0)
    sheetRest = keyboard
  }
  // Every other surface that holds the focused field (a page, a dialog's layer, Settings, search)
  // ends at the keyboard's top, as it does in a browser whose window the keyboard makes shorter:
  // what scrolls in it then scrolls to its end above the keyboard, and a dialog centred in it is
  // centred in the room above the keyboard. The surface is the field's ancestor that stands in the
  // app's frame (FRAME), found at focus time and marked data-kb-room; composer.css gives it the
  // keyboard's height at its foot. The chat and a phone's sheets are moved by the keyboard
  // themselves (above) and are not given it twice. Once the keyboard has settled, the field is
  // brought into view above it: the app keeps the whole screen, so WebKit sees nothing to scroll.
  let roomed: HTMLElement | null = null, roomTop = 0
  // The phone's list: the account bar, and what ends the list at it (composer.css). Returns their ways, for go() to
  // run on the keyboard's own clock, and room() where the keyboard stands still.
  const dock = () => {
    const bar = document.querySelector<HTMLElement>('.sidebar > .user-panel')
    const side = bar?.parentElement
    if (!bar || !side) return []
    const open = side.matches('.open')
    const parts = open ? [bar, ...side.querySelectorAll<HTMLElement>(':scope > .list-ground, :scope > .list-ground > i, :scope > .side-main > .list-pill-dock.bottom')] : []
    const from = parts.map((el) => el.matches('i') ? -lifted(el.parentElement) : lifted(el))
    const up = keyboard > 0 && open && side.contains(document.activeElement)
    // Override the old settled height until room() drops its marker. Pass
    // it to both scrollers explicitly for WebKit (pass-down.ts).
    if (open) {
      const height = up ? keyboard : 0
      passDown(side, '--kb-up', up || side === roomed ? `${height}px` : null)
    } else if (side !== roomed && side.style.getPropertyValue('--kb-up')) {
      // The drawer closed before the keyboard finished opening.
      passDown(side, '--kb-up', null)
    }
    if (up) bar.style.setProperty('--kb-over', `${keyboard}px`)
    else bar.style.removeProperty('--kb-over')
    const to = up ? keyboard : 0
    return parts.map((el, i) => ({ el, way: [from[i]!, el.matches('i') ? -to : to] })).filter(({ way: [a, b] }) => a !== b)
  }
  const surfaceOf = (field: Element | null) => {
    if (!(field instanceof HTMLElement) || field === document.body || field.closest(MOVED)) return null
    for (let el: HTMLElement | null = field; el?.parentElement; el = el.parentElement) {
      if (el.parentElement.matches(FRAME)) return el.matches(FRAME) ? null : el
    }
    return null
  }
  const room = (reveal: boolean) => {
    const field = document.activeElement
    const surface = keyboard > 0 ? surfaceOf(field) : null
    if (surface !== roomed) {
      if (surface) roomTop = surface.offsetTop
      if (roomed) passDown(roomed, '--kb-up', null)
      roomed?.removeAttribute('data-kb-room')
      roomed?.removeAttribute(FITS)
      surface?.setAttribute('data-kb-room', '')
      roomed = surface
    }
    if (surface && !surface.matches('.sidebar.open')) {
      passDown(surface, '--kb-up', `${keyboard}px`)
      keepsHead(surface, roomTop, keyboard)
    }
    if (surface && reveal) field!.scrollIntoView({ block: 'nearest' })
    for (const { el, way } of dock()) {
      if (reducedMotion() || el.getAnimations().some((a) => a.id === KB_MOVE)) continue
      const [first, last] = way.map((up) => ({ translate: `0 ${-up!}px` }))
      el.animate([first!, last!], { ...keyboardClock(), id: KB_MOVE })
    }
  }
  // The parts of such a surface that set off with the keyboard: a dialog's card, or what a page marks itself (data-rides), the
  // outer one before what stands in it.
  const riders = (surface: Element | null) => surface && !surface.matches('.sidebar') ? [...surface.querySelectorAll<HTMLElement>(':scope > .modal, [data-rides]')] : []
  // The app takes the home bar's room back as it announces the keyboard: a card that kept it was that much lower until it
  // set off. It keeps what it has while its field is there, until the keyboard has it.
  let footed: HTMLElement | null = null
  const freeFoot = () => { footed?.style.removeProperty('padding-bottom'); footed = null }
  const holdFoot = (field: Element) => {
    freeFoot()
    footed = riders(surfaceOf(field))[0] ?? null
    footed?.style.setProperty('padding-bottom', getComputedStyle(footed).paddingBottom)
  }
  // The field's surface has something that sets off with the keyboard: the channel list's bar, a dialog's card.
  const rides = () => { const s = surfaceOf(document.activeElement); return Boolean(s?.matches('.sidebar.open') || riders(s).length) }
  // What moves with the keyboard on such a surface as it sets off. A dialog's card has its new place at once and is
  // drawn on its way there. A page is given its whole height back as the keyboard leaves, and what the keyboard
  // uncovers is the page; it ends at the keyboard's top once that has come, which hides the change.
  const roomWay = () => {
    const parts = riders(keyboard > 0 ? surfaceOf(document.activeElement) : roomed)
    if (!parts.length) {
      if (!keyboard) room(false)
      return []
    }
    // By its top: the room it keeps for the home bar goes with the keyboard. One still coming in goes on from there.
    const top = (el: Element) => el.getBoundingClientRect().top, runs = parts.flatMap((el) => el.getAnimations()), from = byTheClock(runs, () => parts.map(top))
    for (const a of runs) if (a.id === KB_MOVE || (keyboard && a instanceof CSSAnimation)) a.cancel()
    freeFoot()
    room(false)
    const by = parts.map((el, i) => top(el) - from[i]!)
    // What stands in one that goes is taken along: only the rest is its own way.
    const led = parts.map((el, i) => by[parts.findLastIndex((outer, j) => j < i && outer.contains(el))] ?? 0)
    return parts.map((el, i) => ({ el, way: [by[i]! - led[i]!, 0] })).filter(({ way }) => way[0])
  }
  // A field focused while the keyboard is up (the next field of a form): the keyboard does not move.
  // One focused while the page took the keyboard for going (a field had let go, or the box had set
  // off ahead of its own blur) and the app still shows it up: it stayed. The box goes back up, and
  // every open sheet goes over it.
  const focused = (e: FocusEvent) => {
    if (e.target instanceof Element && e.target.matches(FIELD)) {
      fieldLeft = 0
      if (!keyboard) holdFoot(e.target)
      if (!keyboard && root.dataset['kb'] === 'open' && px('--kb-height') > 0) go()
      else if (keyboard > 0) sheets(keyboard)
    }
    if (keyboard > 0) room(true)
  }
  // A field let go while its keyboard was up, to no other field (a frame may hold one of its own).
  const left = (e: FocusEvent) => {
    const to = e.relatedTarget
    if (!keyboard) freeFoot()
    if (!(keyboard > 0 && e.target instanceof Element && e.target.matches(FIELD)) || (to instanceof Element && to.matches(`${FIELD}, iframe`))) return
    fieldLeft = Date.now()
  }
  // A sheet open over the chat rises with the keyboard (composer.css): its layer is given the height. One that a
  // dialog with the keyboard's field lies over stays where it is.
  const sheets = (height: number) => {
    sheetUp = height
    const up = surfaceOf(document.activeElement)?.matches('.overlay') ? 0 : height
    // Its foot is given up once the keyboard lies there, some frames after its own clock says so.
    for (const el of document.querySelectorAll<HTMLElement>('.sheet-layer.phone')) liftSheet(el, up, reducedMotion() ? 0 : keyboardClock().duration + 50)
  }
  // A message edited where it stands, an answer written in a card: from the screen's upper half it would rise out of view with
  // its list, and in one he reads back in, which stays, the keyboard would lie over it. So its list goes up by what the
  // field needs, `by`, in the keyboard's one move, and comes down by as much, unless he moved it since.
  let writes: { list: HTMLElement; by: number } | null = null
  // What is out of view at rest all the same (the keyboard was on its way already, or grew) is brought in then, and
  // goes back once the keyboard is gone.
  let shownField: { list: HTMLElement; by: number } | null = null
  for (const type of ['touchmove', 'wheel'] as const) listen(document, type, () => { shownField = writes = null }, { passive: true, capture: true })
  const writesIn = (list: HTMLElement | null, to: number) => {
    const field = document.activeElement
    if (!list?.contains(field) || !field!.matches(FIELD)) return null
    const usual = readingList(list) ? 0 : to, more = outOfView(list, field!, usual, to)
    return more ? { list, by: Math.max(0, Math.min(to, usual + more)) } : null
  }
  const writtenIn = () => {
    if (!keyboard) {
      if (shownField) moveList(shownField.list, -shownField.by)
      return void (shownField = null)
    }
    const field = document.activeElement, list = field?.closest<HTMLElement>('.app .chat > .chat-history')
    if (!list || !field!.matches(FIELD)) return
    const by = outOfView(list, field!)
    if (!by) return
    moveList(list, by)
    shownField = { list, by: by + (shownField?.list === list ? shownField.by : 0) }
  }
  // Room at the list's end and the list's own lift, set together; the scroll keeps the reader's
  // place (at the end, at the end). Returns the list's own way: how far above its place it then stands, and is to
  // stand. One he reads back in stays where it is; what its end does not leave it of that goes down with the box
  // (before, a drag that sent the keyboard away had the list drop by the whole of it, at once).
  const trade = (chat: HTMLElement, list: HTMLElement | null, from: number, to: number, spacer: number) => {
    if (list) movesAgain(list)
    const was = lifted(list)
    const top = list?.scrollTop ?? 0
    const own = writes?.list === list ? writes : null
    const end = list && !own && isEnd(list)
    for (const x of list?.getAnimations() ?? []) if (x.id === KB_MOVE) x.cancel()
    if (list && own && from !== to) {
      place(chat, to, 0)
      if (to) passDown(chat, '--kb-list', `${own.by}px`)
      else {
        writes = null
        if (!was) roomTraded(list, top - own.by)
      }
      return [was || (to ? 0 : own.by), to ? own.by : 0]
    }
    const his = list && readingList(list)
    if (his && !was) {
      place(chat, to, to)
      return [Math.max(0, top - roomIn(list)), 0]
    }
    place(chat, to, spacer)
    const at = end && !his ? list.scrollHeight : top + was - (from - spacer)
    if (list && at !== top) roomTraded(list, at)
    return [from - spacer, to - spacer]
  }
  // The chat whose box a finger draws down with its sheet, the box's lift over the whole sheet, and where it rests.
  let held: { chat: HTMLElement; list: HTMLElement | null; full: number; rest: number } | null = null
  pull = (by) => {
    if (by === null) {
      if (!held) return
      held = null
      return go()
    }
    const chat = standFor as HTMLElement | null, foot = chat && footOf(chat)
    if (!chat || !foot) return
    if (held?.chat !== chat) {
      const from = lifted(foot), rest = liftFor(foot, keyboard), list = chat.querySelector<HTMLElement>(':scope > .chat-history')
      for (const a of foot.getAnimations()) if (a.id === KB_MOVE) a.cancel()
      // The list's room is traded for its lift once, as it sets off; from there the finger lays nothing out. One
      // he reads back in stays where it is, and has its room under the box already.
      const moves = !list || lifted(list) > 0 || !readingList(list)
      trade(chat, list, from, from, Math.min(from, rest))
      if (!moves) passDown(chat, '--kb-spacer', `${Math.min(from, rest)}px`)
      held = { chat, list: moves ? list : null, full: liftFor(foot, covered(chat, keyboard)), rest }
      shown = -1
      start = null
      move++
    }
    const lift = Math.max(held.rest, held.full - by)
    passDown(chat, '--kb-lift', `${lift}px`)
    if (held.list) passDown(chat, '--kb-list', `${lift - held.rest}px`)
  }
  pulled = () => {
    const foot = standFor && footOf(standFor)
    return foot ? Math.max(0, liftFor(foot, covered(standFor!, keyboard)) - lifted(foot)) : 0
  }
  const go = (early = false) => {
    // When this page heard of the move, on the clock its animations run on: taken before anything
    // is read, as the first read is what styles the page for the app's own change.
    const heard = performance.now()
    // And on the app's clock, at the same instant: what this page then takes to style itself is
    // not time the keyboard was ahead by.
    const wall = Date.now()
    const soft = early ? 0 : px('--kb-height')
    const kb = early ? 0 : overlayCover(soft)
    // The keyboard has set off back over a sheet that was waiting for it.
    if (kb > 0 && yielding) { window.clearTimeout(yielding); yielding = 0; stand = 0; standFor = null }
    const height = Math.max(kb, stand)
    if (kb === keyboard && (height === shown || (held && stand)) && standFor === drawerChat) {
      const said = Number(root.dataset['kbAt']), ago = wall - said
      if (led && !early && !kb && said > 0 && ago < LED && root.dataset['kb'] === 'closed') {
        const at = heard - Math.max(0, ago)
        if (Math.abs(at - led.goes) > 2) for (const a of led.runs) if (a.playState === 'running') a.startTime = at - LED
        led = null
      }
      return
    }
    held = null
    // The sheet's own move (the keyboard has not changed) runs on the sheet's clock.
    const own = kb === keyboard, rises = kb > keyboard
    if (!own) {
      keyboard = kb
      if (soft >= THRESHOLD) remember(soft)
      sheets(kb)
    }
    window.dispatchEvent(new Event(KEYBOARD_EVENT))
    // The keyboard left a sheet of its height in its place, or came back over one: nothing moves.
    const same = height === shown && standFor === drawerChat
    if (same && chats().length <= 1) return void (rested(), room(false))
    drawerChat = standFor
    shown = height
    const mine = ++move
    start = null
    cursor()
    // Read every starting position before moving anything. A reversal starts
    // at the displayed lift, including a partially completed list trade.
    const moves = chats().map(chat => {
      const foot = footOf(chat), list = chat.querySelector<HTMLElement>(':scope > .chat-history')
      const from = lifted(foot), to = liftFor(foot, covered(chat, kb))
      // The room its end has now, or less: never more of it while the box is on its way.
      return { chat, foot, list, from, to, spacer: Math.min(Math.max(0, from - lifted(list)), to) }
    })
    if (rises || own) writes = null
    if (rises) for (const { list, from, to } of moves) if (!from && to) writes ??= writesIn(list, to)
    const still = reducedMotion()
    const runs: Animation[] = []
    const said = Number(root.dataset['kbAt'])
    // Coming up, the keyboard sets off some time after it is announced: 10 to 30 ms, and about
    // 90 ms the first time after the app starts, then plays its curve as if begun about 28 ms
    // before its first move (Simulator traces). An app that says when it first moved
    // (data-kb-moving) has the box wait for that, still, and set off on the same curve from the
    // same moment, so the box is never ahead of it. Going down the keyboard keeps to its
    // announcement, and so does the box. With no word within 150 ms it goes as announced.
    const waits = !own && (moves.some(m => m.to > m.from) || (rises && rides())) && appCan('keyboard-moving') && said > 0 && !(Number(root.dataset['kbMoving']) >= said)
    const run = (el: HTMLElement, lifts: number[], down = false) => {
      const timing: KeyframeAnimationOptions = { ...(own ? (down ? { duration: sheetMotion().out, easing: sheetMotion().outEase } : { duration: sheetMotion().move, easing: sheetMotion().ease }) : keyboardClock()), fill: 'backwards', id: KB_MOVE }
      const [first, last] = lifts.map(lift => ({ translate: `0 ${-lift}px` }))
      if (!early) return runs.push(el.animate([first!, last!], timing))
      // Standing still is a part of the move: one that has yet to begin (a delay) WebKit keeps for itself until it does.
      const whole = LED + Number(timing.duration)
      runs.push(el.animate([first!, { ...first, offset: LED / whole, easing: timing.easing! }, last!], { ...timing, duration: whole, easing: 'linear' }))
    }
    for (const { chat, foot, list, from, to, spacer } of moves) {
      for (const a of foot?.getAnimations() ?? []) if (a.id === KB_MOVE) a.cancel()
      const way = trade(chat, list, from, to, spacer)
      if (still || from === to) continue
      // The keyboard and the two layers share the fraction of travel, not a
      // constant gap. Their resting insets differ at the two ends.
      if (foot) run(foot, [from, to], to < from)
      if (list && way.some(Boolean)) run(list, way, to < from)
    }
    // The list's parts and a dialog's card are taken from where they are drawn as the keyboard sets off, and their move
    // begins right: of one it has begun to draw, or holds, WebKit keeps the clock it had, and they came late.
    const ride = () => {
      for (const { el, way } of [...dock(), ...roomWay()]) {
        for (const a of el.getAnimations()) if (a.id === KB_MOVE) a.cancel()
        if (!still) run(el, way)
      }
    }
    if (!own && (!waits || still)) ride()
    // (The list's own field stands still.)
    if (rises && (runs.length || waits) && !document.activeElement?.closest('.sidebar')) cursor(document.activeElement)
    // The keyboard set off when the app announced it, some milliseconds before this page heard:
    // the app says when (data-kb-at, in Date.now() terms), and the box's move is dated from then,
    // so it is drawn first where the keyboard already is. An announcement from long ago (the
    // sheet's own move, a page that was held up) dates nothing.
    const late = own || early ? 0 : wall - said
    const began = heard - (late > 0 && late < 150 ? late : 0)
    let gone = () => {}
    const set = waits && !still ? new Promise<void>((resolve) => { gone = resolve }) : Promise.resolve()
    led = null
    if (early) {
      const goes = performance.now() + LED_GOES
      for (const a of runs) a.startTime = goes - LED
      if (runs.length) led = { runs, goes }
    } else if (!waits || still) for (const a of runs) a.startTime = began
    else {
      for (const a of runs) { a.pause(); a.currentTime = 0 }
      const off = (moving: number | null) => {
        if (start !== off) return
        start = null
        window.clearTimeout(timer)
        const since = moving === null ? (late > 0 && late < 150 ? said : wall) : Math.max(said, moving - KEYBOARD_LEAD)
        const at = performance.now() - (Date.now() - since)
        for (const a of runs) if (a.playState === 'paused') a.startTime = at
        const held = runs.length
        ride()
        for (const a of runs.slice(held)) a.startTime = at
        gone()
      }
      start = off
      const timer = window.setTimeout(() => off(null), 150)
    }
    const done = () => {
      if (move !== mine) return
      const soft = stand > 0 || keyboard >= THRESHOLD
      for (const { chat, list, to, spacer } of moves) {
        const room = () => { trade(chat, list, to, to, to) }
        if (to > spacer && chat.isConnected && !(soft && list && writes?.list !== list && staysLifted(list, to - spacer, room))) room()
      }
      cursor()
      rested()
      room(true)
      writtenIn()
    }
    if (!runs.length && (!waits || still)) return done()
    setOff(performance.now() - heard)
    void set.then(() => Promise.all(runs.map((a) => a.finished))).then(done, () => { if (move === mine) cursor() })
  }
  // iOS draws the text cursor itself and places it once, by where the box stands as it sets off: it hung 25 px under
  // the box until the keyboard was up (on an iPhone). The field asks for none on the way. A plain style, never
  // an animation: with one on the field WebKit drew nothing of the box's own move until it was over.
  let bare: HTMLElement | null = null
  function cursor(field: Element | null = null) {
    bare?.style.removeProperty('caret-color')
    bare = field instanceof HTMLElement && field.matches(FIELD) ? field : null
    bare?.style.setProperty('caret-color', 'transparent')
  }
  // A move waiting for the keyboard to be seen moving (go above).
  let start: ((moving: number | null) => void) | null = null
  const watch = new MutationObserver((records) => {
    if (records.some((r) => r.attributeName === 'data-kb-moving')) {
      const moving = Number(root.dataset['kbMoving'])
      if (start && moving >= Number(root.dataset['kbAt'])) start(moving)
    }
    if (records.some((r) => r.attributeName !== 'data-kb-moving')) go()
  })
  void appReady.then(() => {
    if (!appCan('keyboard-overlay') || keyboardOverlay()) return
    const meta = Object.assign(document.createElement('meta'), { name: 'vocorum-keyboard', content: 'overlay' })
    document.head.append(meta)
    root.dataset['kbOverlay'] = ''
    shown = keyboard = sheetUp = overlayCover()
    for (const chat of chats()) {
      const lift = liftFor(footOf(chat), keyboard)
      place(chat, lift, lift)
    }
    // Ready for the keyboard this device had last, while the page is being styled anyway.
    if (chats().length && keyboardHeight()) restAt(keyboardHeight())
    rested()
    follow = go
    lead = () => {
      if (!keyboard || stand || yielding || root.dataset['kb'] !== 'open') return false
      // (A focus that moves on to another field before the blur keeps the keyboard: `focused`
      // brings the box back.)
      go(true)
      return true
    }
    watch.observe(root, { attributes: true, attributeFilter: ['style', 'data-kb', 'data-kb-moving'] })
    document.addEventListener('focusin', focused)
    document.addEventListener('focusout', left)
  })
  return () => { watch.disconnect(); document.removeEventListener('focusin', focused); document.removeEventListener('focusout', left); follow = () => {}; lead = () => false; pull = () => {}; pulled = () => 0; standFor = null; stand = 0; sheetRest = sheetUp = fieldLeft = 0; window.clearTimeout(yielding); yielding = 0 }
}

export function installKeyboardDock() {
  const vv = window.visualViewport
  if (!vv || !fits('(pointer: coarse)')) return () => {}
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
    // Inside the app the app is the one source of the keyboard and the screen: it says the
    // keyboard's height (--kb-height) on every move, rotation and return. Nothing is guessed from
    // window sizes there: on a landscape iPad WebKit reported the portrait height for a moment on
    // return, a baseline kept with Math.max held it, and 344pt of keyboard that was not there
    // put the box below the screen.
    if (shellSizes()) {
      const said = px('--kb-height')
      if (said >= THRESHOLD) remember(said)
      return
    }
    if (window.innerHeight - vv.height < THRESHOLD) {
      const fell = innerBaseline - window.innerHeight
      if (isField(document.activeElement) && fell >= THRESHOLD) remember(fell)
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
      remember(Math.max(0, baseline - vv.height))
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
  // Coming back: what the keyboard left is measured again (no field focused: nothing is docked).
  const resumed = installResume(() => {
    // An app that says the screen and keyboard again on return (feature 'viewport') is believed.
    if (appCan('viewport')) return void (apply(), follow())
    if (!isField(document.activeElement)) {
      baseline = Math.max(baseline, vv.height)
      innerBaseline = Math.max(innerBaseline, window.innerHeight)
      // No field has the focus, so no keyboard is up, whatever the app said last (its word may
      // not have come while the app was away): the box comes down to where it rests.
      if (keyboardOverlay() && overlayCover() > 0) {
        root.style.setProperty('--kb-height', '0px')
        root.style.setProperty('--kb-cover', '0px')
        root.dataset['kb'] = 'closed'
      }
    }
    apply()
    follow()
  })
  // The app's word on the screen and keyboard (feature 'viewport'): on every keyboard move, size
  // change and return it writes them all, then says so.
  const told = () => { apply(); follow() }
  window.addEventListener('vocorum:viewport', told)
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('focusout', onFocusOut)
  vv.addEventListener('resize', onResize)
  const offApply = listen(vv, 'scroll', apply)
  return () => {
    window.removeEventListener('vocorum:viewport', told)
    document.removeEventListener('focusin', onFocusIn)
    document.removeEventListener('focusout', onFocusOut)
    vv.removeEventListener('resize', onResize)
    offApply()
    window.clearInterval(poll)
    resumed()
    settle = () => {}
  }
}

// Coming back to the app (another app was in front, the iPad's Smart Keyboard attached or taken
// off, the screen turned meanwhile): every height and place the keyboard left is measured again.
// On an iPad the box, the chat's header and the user panel were gone after a switch from
// another app: what holds the app's frame had kept a keyboard's height or been scrolled for it.
// The app's frame never scrolls itself (only the lists in it do): the page, its root, the app, a chat and
// the channel list are put back at their origin, and kept there, and so are the chat's foot and
// the message box in it.
const FRAMES = `html, body, #root, .app, .app > .chat, .app > section, .app > .sidebar, .chat > ${FOOT}, ${FOOT} > .footer`
export function installResume(settle: () => void) {
  const pin = (el: Element) => { if (el.scrollTop || (el.scrollLeft && !el.matches('.app'))) { el.scrollTop = 0; if (!el.matches('.app')) el.scrollLeft = 0 } }
  const all = () => {
    if (window.scrollY || window.scrollX) window.scrollTo(0, 0)
    for (const el of document.querySelectorAll(FRAMES)) pin(el)
  }
  const back = () => {
    if (document.visibilityState !== 'visible') return
    settle()
    all()
    // Again once the app has laid its view out for the screen it came back to.
    requestAnimationFrame(() => { settle(); all() })
    window.setTimeout(() => { settle(); all() }, 300)
  }
  // WebKit scrolls even a frame that does not scroll to bring a focused box into view.
  const scrolled = (e: Event) => { const el = e.target; if (el instanceof Element && el.matches(FRAMES)) pin(el) }
  document.addEventListener('visibilitychange', back)
  window.addEventListener('pageshow', back)
  window.addEventListener('focus', back)
  window.addEventListener('orientationchange', back)
  const offScrolled = listen(document, 'scroll', scrolled, { capture: true, passive: true })
  return () => {
    document.removeEventListener('visibilitychange', back)
    window.removeEventListener('pageshow', back)
    window.removeEventListener('focus', back)
    window.removeEventListener('orientationchange', back)
    offScrolled()
  }
}
