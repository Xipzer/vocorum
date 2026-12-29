// Action sheet: a bottom sheet on phones (long press), a menu at the pointer on
// desktop (right click). One history entry, so phone Back closes it; Esc too.

import { Outlines } from './Outlines.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { SheetDismiss } from './SheetDismiss.tsx'
import { FormError } from './ErrorNote.tsx'
import { PressButton, usePressed } from './PressButton.tsx'
import { Waits } from './WaitRing.tsx'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useId, useReducer, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { Icon, Tick, type IconName } from './icons.tsx'
import { useBackEntry, useModal } from './layers.ts'
import { beside as placedBeside, dropped, fitX, fitY, safe } from './place.ts'
import { leave } from './text.ts'
import { answersWith, strayPress } from './own-press.ts'
import { byKey, lastPlace, lastPressed } from './last-input.ts'
import { Switch } from './Switch.tsx'
import { DESKTOP, isDesktop, keyboardGoing, onceLetGo, PHONE, useMediaQuery } from './viewport.ts'
import { goesWith, loweredIn } from './follow.ts'
import { sheetOpens, sheetStands } from './keyboard.ts'
import { haptic, prepareHaptic } from './haptics.ts'
import { passDown } from './pass-down.ts'
import { handling, listen, mark, released } from './perf.ts'
import { fingerSpeed } from './finger-speed.ts'
import { dragging, longPress, SLOP, swallowRelease } from './gesture.ts'
import { cardMove, HEIGHT, pullsAway } from './sheet-move.ts'
import { byTheClock, motionAt, popSheetMotion, settleAtOnce } from './motion.ts'
import { grantGuard, store, useGrant } from './store.ts'
import { fits } from './window-fits.ts'
import { every } from './seconds.ts'
import { offTop } from './scroller.ts'
export { sessionActions } from './session-actions.ts'

/** `toggle`: an on/off row, a switch on phones and a checkbox elsewhere. `check`: an on/off row with a checkbox, as Discord's. */
/** `more`: the item opens a second menu, with a chevron on desktop. Given the menu, desktop opens it
 *  beside the item and keeps this one open (null: none now, so a click runs `run`); on a phone the menu takes
 *  this one's place in the same sheet, where it is one of rows too (else `run`). */
export type SheetAction = { /** Same label, different target: never inherit a held key or mouse press. */ itemKey?: string; label: string; icon?: IconName; run: () => void; /** What a press with Shift held does instead: the same, without asking first. */ shift?: () => void; /** Needs the original tap's permission, e.g. the clipboard. */ duringTap?: boolean; /** It opens a dialog or a sheet of its own: on a phone that comes as this one goes. Closed first, the chat flashed bright between the two. */ leads?: boolean; red?: boolean; /** Red among a menu's rows, and as a question's answer in the app's own colour, as Discord's "Yes". */ accent?: boolean; /** A go action (Add file): the theme's green. */ green?: boolean; radio?: boolean; toggle?: boolean; check?: boolean; checked?: boolean | 'mixed'; /** The menu stays when it is pressed: one of several he sets in a row (a filter's). */ stays?: boolean; sub?: string; /** A phone has this in its place: how much of it, drawn. */ subArt?: ReactNode; /** What it is set to (a thread's model): at its end in a computer's menu, under its label on a phone. */ value?: ReactNode; more?: true | (() => SheetSpec | null | Promise<SheetSpec | null>); /** Shown but not pressable (a list still loading). */ disabled?: boolean; /** Whether what it is for goes on (the run it stops), asked for as long as the menu stands: no longer, it keeps its place, faint. */ still?: () => boolean; /** A picture in the icon's place (a model maker's mark). */ art?: ReactNode; /** A chevron at its end: it opens something of its own. */ chevron?: boolean; /** An icon at its end (Open Media Link's arrow, as on Discord). */ end?: IconName; /** It spends money, or acts on a machine or an account in a way this app cannot take back (an API key billed by use, a sign-out on the machines, a service stopped, a job cancelled): its sheet never opens with the keyboard on it. */ costly?: boolean; /** It costs money from then on: Enter on its question does not do it, only a press on itself. */ spends?: boolean; /** What the menu is waiting for: the outline of its rows, its label only heard. */ loading?: boolean; /** Its rows could not be read: `label` says so, with Retry where the sheet can be read `again`. */ failed?: boolean }
/** Where a menu opens: at a point (right-click, long press) or dropped from a control,
 *  8px below it and aligned to its start or end edge, like Discord's. */
export type SheetAt = { x: number; y: number } | ({ rect: DOMRect; align: 'start' | 'end'; /** The column to stay over while the window has room. */ pane?: { left: number; right: number } | null; /** What it does not cover while there is room over the control. */ floor?: () => Element | null | undefined } | { rect: DOMRect; side: 'left' | 'right' } | { rect: DOMRect; /** Over the control and held by its bottom edge, so a list that grows or shrinks stays on it. */ above: 'start' | 'end' }) & {
  /** Where the anchor is now, or null once it is gone: a window resized under an open sheet moves what it opened from. */
  measure?: () => DOMRect | null
}
export type SheetSpec = { /** The chat or server whose menu it is: it closes once his rights there are others than as it opened. */ of?: string; /** What it shows once the rest has loaded: it opens at once on what is known and fills in place (a thread's Model, while its bot answers). Never rejects. */ later?: Promise<SheetSpec>; /** The same sheet read anew, for Retry on a `failed` row. */ again?: () => SheetSpec; /** What it is about can change while it is open: it is drawn anew in place by `put`, until the way back is called. */ follows?: (put: (to: SheetSpec) => void) => () => void; /** What the sheet is, the same each time it is drawn: one that goes for a rotation comes back in its place on the stack and in history (layers.ts). */ place?: string; /** A phone: the sheet has a half height it opens at, showing `shown` of the screen's height with what is under it in view above (0.6: its top 40% down, the message sheet as Discord's); drawn up it stands at its whole height. `from`: the parts a finger moves it by when what is inside scrolls by itself (the emoji picker's head); without it a finger moves it from anywhere on it, a row included. */ half?: { shown: number; from?: string }; /** A touch tablet (an iPad) shows it as a phone does: a sheet from the bottom, centred (a file's options, as Discord's). One opened at a point (a long press) is shown so there without asking. */ tablet?: boolean; /** It is what a chat's name opens (a direct message's person): a touch tablet shows it as a whole page, as any chat's. */ page?: boolean; /** An iPad shows it as a form sheet: a card in the middle of the dimmed app, Discord iPad's 936pt wide and 32pt from the top and the foot (his own profile, from the user bar). */ form?: boolean; title: string; subtitle?: string; badge?: ReactNode; /** Phones: shown under the title, before the actions (a file's picture). */ preview?: ReactNode; /** Phones: one action as a full-width button under the rest (Remove file). */ wide?: SheetAction; groups: SheetAction[][]; /** Phones: a heading over each group, by index. */ headings?: Array<string | undefined>; at?: SheetAt; plain?: boolean; /** A question before an action: its title, a grey line at most, and what it does as a button over its whole width. Leaving it is Cancel, which stands under that. */ confirm?: boolean; /** Of a question: the word that leaves it, under its answer in a drawer. */ no?: string; /** Of a question: why its act did not go, under the line. */ wrong?: ReactNode; /** A card (a profile) in place of the title and actions. Focus starts on its `data-autofocus` element, else on the card. */ card?: (finish: (run: () => void) => void) => ReactNode; /** A bar that stands at a card's foot, which what it holds scrolls under. */ foot?: (finish: (run: () => void) => void) => ReactNode; cardClass?: string; /** The rows a card draws, when it is a list: a touch that began before they changed presses none of them. */ rows?: unknown; /** It floats at its anchor on phones too, not a bottom sheet: a card (the emoji picker), or a phone's small menu beside what was held (a server's icon). */ popover?: boolean; /** A row over the items (the message menu's quick reactions); `phone`: in the bottom sheet. */ lead?: (finish: (run: () => void) => void, phone: boolean) => ReactNode; /** Phones: no title over the items (the message is in view, as in Discord's iPhone sheet). */ headless?: boolean; }

/** A menu that drops from the clicked control. */
/** An anchor's live box, or null while it is gone or not laid out (an element hidden by a layout change). */
export const measured = (rect: () => DOMRect | null) => () => {
  const r = rect()
  return r && (r.width || r.height) ? r : null
}
export const below = (el: Element, align: 'start' | 'end' = 'end'): SheetAt => ({ rect: el.getBoundingClientRect(), align, measure: measured(() => el.isConnected ? el.getBoundingClientRect() : null) })
/** Where a question opens that was given no place: under what was just pressed, or where that was if it has gone (a menu's row). */
export function belowPressed(): SheetAt | undefined {
  const el = byKey() ? document.activeElement : lastPressed()
  if (!el || el === document.body || !el.getClientRects().length) return lastPlace() ?? undefined
  const { left, right } = el.getBoundingClientRect()
  return below(el, left + right < window.innerWidth ? 'start' : 'end')
}
/** One that drops from a control in a chat: up, where down would cover the message box. */
export const belowInChat = (el: Element): SheetAt => ({ rect: el.getBoundingClientRect(), align: 'start', measure: measured(() => el.isConnected ? el.getBoundingClientRect() : null), floor: () => el.closest('.chat-history') })
/** A popout beside the clicked control, its top level with the control's. */
export const beside = (el: Element, side: 'left' | 'right'): SheetAt => ({ rect: el.getBoundingClientRect(), side, measure: measured(() => el.isConnected ? el.getBoundingClientRect() : null) })

// About the height of a filled menu (a thread's Model with its providers), and the width of a wide one, for one that is still loading.
const FILLED = 360, WIDE = 420

/** Back (a phone's back gesture or button, the browser's Back) closes what is open, as it closes
 *  a sheet: the layers' one Back entry (layers.ts useBackEntry). */
export const useBackCloses = (open: boolean, onBack: () => void) => void useBackEntry(open, onBack)

const TOUCH = '(hover: none) and (pointer: coarse)'

/** Where the keyboard comes into a menu: its first row, or the menu itself where a row is costly, with nothing to press under it. */
const firstStop = (menu: HTMLElement | null | undefined) => (menu?.querySelector('[data-costly]') ? menu : menu?.querySelector<HTMLElement>(ACTS))
const ACTS = ':is(.sheet-item, .sheet-answer, .sheet-no):not(:disabled)'
const costs = (spec: SheetSpec) => spec.groups.some((g) => g.some((a) => a.costly || (spec.confirm && a.red)))

/** The rows of an open menu whose cause is gone. By the clock too: a sleep ends with nothing coming in. */
function useOver(spec: SheetSpec) {
  const asks = spec.groups.some((g) => g.some((a) => a.still))
  const subscribe = useCallback((look: () => void) => {
    if (!asks) return () => {}
    const off = store.subscribe(look), stop = every(1000, look)
    return () => { off(); stop() }
  }, [asks])
  const over = useSyncExternalStore(subscribe, () => spec.groups.flat().filter((a) => a.still?.() === false).map((a) => a.label).join('\n'))
  return over.split('\n')
}

/** Whether `from`, or anything holding it up to `top`, has been scrolled down from its top. */
const scrolled = (from: Element, top: Element) => {
  for (let el: Element | null = from; el; el = el === top ? null : el.parentElement) if (offTop(el)) return true
  return false
}

type Picker = { trigger: HTMLButtonElement; body: (finish: (run: () => void) => void, cancel: () => void) => ReactNode }

/** `opening`: what stays the same from an opening to its end. Needed wherever the spec is made anew at each draw: without it
 *  a draw that comes while the sheet leaves counts as the next opening, and the sheet comes back. */
type SheetProps = { spec: SheetSpec & { signal?: AbortSignal }; onClose: () => void; /** It starts to go: `onClose` comes once it is out of sight. */ onLeave?: () => void; picker?: Picker; opening?: object }

/** Inside something that holds fixed layers to its own box: a phone's sheet (a page held in a
 *  drawer, ChannelPage), which a finger moves and which scrolls, or the computer's channel column,
 *  whose layout containment does the same (18-columns.css). A sheet opened from there (a member's
 *  profile, Notifications, the microphone menu under his name) is a sheet of the screen, drawn at the
 *  body. Drawn in place, it was placed in that box and its backdrop covered only the box: a press
 *  beside it reached the page with the menu still open. */
export const HoldsLayers = createContext(false)
/** Inside a chat's own page (ChannelPage), whose menus fill an iPad's screen as it does. */
export const PageMenus = createContext(false)

// A tap target over the drawer's grab. Keep the native button in the tab
// order and accessibility tree; show its text when navigating by keyboard.
export function DrawerClose({ onClick }: { onClick: () => void }) {
  return <button type="button" className="drawer-close" aria-label="Close" onClick={onClick}>Close</button>
}

/** How long a sheet's way out takes from where it stands, and on what curve. */
const wayOut = (el: Element) => motionAt(el, el.matches('.whole') ? '--popsheet-out-whole' : '--popsheet-out', '--popsheet-out-ease')

// A list card is no taller than this, however many rows it has (40-workspace.css .wsl-sheet).
const LIST = 680

/** One sheet at a time, but one opened while the last still slides away (a quick second tap)
 *  is a new sheet over it: the leaving one ends only itself, and the new one stays open. */
export function Sheet({ spec, onClose, onLeave, picker, opening = spec }: SheetProps) {
  const nested = useContext(HoldsLayers)
  const [key, setKey] = useState(0)
  const [gone, setGone] = useState<Array<{ key: number; spec: SheetSpec; picker?: Picker }>>([])
  const current = useRef(key)
  // A phone: the menu one of its rows leads to, in the same sheet.
  const [step, setStep] = useState<{ of: object; spec: SheetSpec } | null>(null)
  const now = step?.of === opening ? step.spec : spec
  // A sheet that fills in later takes what came in place, while it is still the one shown.
  const [filled, setFilled] = useState<{ from: SheetSpec; to: SheetSpec } | null>(null)
  const latest = useRef({ spec: now, picker, opening })
  latest.current = { spec: filled?.from === now ? filled.to : now, picker, opening }
  const closed = useRef(onClose)
  closed.current = onClose
  const grant = useGrant(spec.of)
  const stood = useRef({ opening, of: spec.of, grant })
  useLayoutEffect(() => {
    const was = stood.current
    stood.current = { opening, of: spec.of, grant }
    if (spec.of && was.opening === opening && was.of === spec.of && was.grant !== grant) closed.current()
  }, [opening, spec.of, grant])
  // A live row redraws its actions while its sheet is leaving, and rows it waited for can come: it goes as he left it.
  // Only a new opening can take the old one's place. Static sheets use the spec itself.
  const leaving = useRef<typeof latest.current | null>(null)
  useLayoutEffect(() => {
    const was = leaving.current
    if (!was || was.opening === opening) return
    leaving.current = null
    setGone((g) => [...g, { key: current.current, ...was }])
    setKey(++current.current)
  }, [opening])
  const closeOf = (k: number) => () => {
    if (k !== current.current) return setGone((g) => g.filter((s) => s.key !== k))
    leaving.current = null
    closed.current()
  }
  const fills = useRef<(() => void) | null>(null)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const drawn = useRef(now)
  const leavingOf = (k: number) => (leaves: boolean) => {
    if (k !== current.current) return
    leaving.current = leaves ? latest.current : null
    if (leaves) onLeave?.()
    // Not gone after all: it takes what came meanwhile.
    if (!leaves && drawn.current !== latest.current.spec) { fills.current?.(); redraw() }
  }
  useEffect(() => {
    let live = true
    void now.later?.then((to) => { if (!live) return; fills.current?.(); setFilled({ from: now, to: { ...now, ...to, later: undefined } }) })
    return () => void (live = false)
  }, [now])
  const put = (to: SheetSpec) => { fills.current?.(); setFilled((was) => (was && was.from !== now ? was : { from: now, to: { ...now, ...to, later: undefined } })) }
  useLayoutEffect(() => now.follows?.(put), [now])
  const again = () => {
    const next = now.again?.()
    if (!next) return
    put(next)
    void next.later?.then(put)
  }
  const shown = leaving.current ?? latest.current
  drawn.current = shown.spec
  // One list, so the one that is leaving keeps its place (and its state) when the new one comes.
  const stepTo = (to: SheetSpec) => setStep({ of: opening, spec: { ...to, at: spec.at, of: spec.of, tablet: spec.tablet, ...(spec.signal && { signal: spec.signal }) } })
  const cards = [...gone, { key, ...shown }].map((s) => <SheetCard key={s.key} spec={s.spec} picker={s.picker} onClose={closeOf(s.key)} onLeaving={leavingOf(s.key)} onAgain={again} onStep={stepTo} fills={s.key === key ? fills : undefined} />)
  return nested ? createPortal(cards, document.body) : cards
}

// Where the words a field in a message answers begin: the last lines written over it, when they stand close to it.
const NEAR_WORDS = 132
function wordsOver(field: Element, top: number) {
  const said = [...(field.closest('.message')?.querySelectorAll('.markdown') ?? [])].filter((el) => el.getBoundingClientRect().height && el.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)
  const line = said && ([...said.children].filter((el) => el.getBoundingClientRect().height).at(-1) ?? said)
  const at = line?.getBoundingClientRect()
  return at && at.top < top && top - at.top <= NEAR_WORDS ? at.top : top
}

type Place = { left: number; top: number; maxHeight?: number; transformOrigin?: string } | { left: number; bottom: number; maxHeight?: number } | null
/** A question near an edge moves over the pointer that asked it: there its answer would be under the second press of a double one.
 *  It then stands over the pointer, or beside it. */
function clearOf(pointer: { x: number; y: number } | null, el: HTMLElement, at: Place): Place {
  const acts = el.querySelector<HTMLElement>(':scope > :is(.sheet-answers, .sheet-rows)')
  if (!pointer || !acts || !at) return at
  const { offsetWidth: width, offsetHeight: height } = el, top = 'top' in at ? at.top : window.innerHeight - at.bottom - height
  if (pointer.x < at.left || pointer.x > at.left + width || pointer.y < top + acts.offsetTop || pointer.y > top + height) return at
  const over = pointer.y - 8 - height
  if (over >= 8 + safe().top) return { left: at.left, top: over }
  return { left: pointer.x - 8 - width >= 8 ? pointer.x - 8 - width : fitX(pointer.x + 8, width), top }
}

function SheetCard({ spec, onClose, picker, onLeaving, onAgain, onStep, fills }: Omit<SheetProps, 'onLeave'> & { fills?: RefObject<(() => void) | null>; onLeaving: (leaves: boolean) => void; onAgain: () => void; onStep: (to: SheetSpec) => void }) {
  const panel = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const press = useLayerPress(spec.signal ?? (spec.card ? spec.rows ?? spec.title : spec))
  const closing = useRef(false)
  const ended = useRef(false)
  // A finger come down on the dim, until it lifts.
  const outside = useRef<AbortController | null>(null)
  useEffect(() => () => outside.current?.abort(), [])
  const narrow = useMediaQuery(PHONE)
  const touchWide = !useMediaQuery(DESKTOP) && !narrow
  // A touch tablet (an iPad), as Discord's there: what a long press opens (a sheet at a point, not
  // one dropped from a control) is the phone's sheet, centred and of a fixed width, the page
  // dimmed behind it. So every long press has that shape there, a new one too.
  const pressed = Boolean(spec.at && 'x' in spec.at)
  // That sheet stands as Discord's (its channel's: y 413 of 1032 on an iPad, 382 of 956 on an iPhone):
  // its top 40% down the glass, until it is drawn up. One no taller than that stands whole.
  const resting = spec.half ?? (pressed && (touchWide || narrow) && !spec.popover && !spec.card && !spec.confirm && !picker ? { shown: 0.6 } : undefined)
  // A pen or a mouse on the sheet: where the sheet's drag starts from (`y`: a
  // press on a control is the sheet's from the slop on), how far the sheet follows it, when it last
  // moved (`t`) and its speed. `control`: it came down on a control.
  const drag = useRef<{ x: number; y: number; dy: number; control?: boolean; moved?: boolean; t: number; speed: ReturnType<typeof fingerSpeed>; moves: number } | null>(null)
  // The card under a finger, a pen or a mouse (sheet-move.ts), and how a pen's or a mouse's drag of it ends: at its
  // lift, or at anything else that ends its touch (gesture.ts dragging).
  const drawn = useRef<ReturnType<typeof cardMove> | null>(null)
  const unDrag = useRef<(() => void) | null>(null)
  const letGo = (t: number) => {
    const d = drag.current
    drag.current = null
    unDrag.current?.()
    unDrag.current = null
    if (d?.moved) drawn.current?.end(d.dy, d.speed.at(t), false, { v: d.speed.at(d.t), gap: t - d.t, moves: d.moves })
  }
  useEffect(() => () => unDrag.current?.(), [])
  // A sheet with a half height (resting) opens at it and stands there until it is drawn up; one
  // no taller than that half has nothing to draw up. `room`: how far below its whole height it stands.
  const [half, setHalf] = useState(Boolean(resting))
  const room = useRef(0)
  // How it felt (perf.ts): from the touch that opened it to its first frame.
  useLayoutEffect(() => mark('sheet-open', { shown: true }), [])
  const [pos, setPos] = useState<Place>(null)
  // A picked action runs once the Back that closes this sheet has landed, so an action
  // that navigates (or opens another sheet) is not undone by it.
  const after = useRef<(() => void) | null>(null)
  // A row can change during an open confirmation or while waiting for Back.
  useLayoutEffect(() => {
    const signal = spec.signal
    if (!signal) return
    const retire = () => {
      after.current = null
      // A confirmed delete removes its own row. Once closing, let the exit
      // finish and spend its Back entry once, rather than unmounting mid-frame.
      if (closing.current) return
      closing.current = true
      if (isPhone || pop) slideAway(end)
      else end()
    }
    if (signal.aborted) return retire()
    signal.addEventListener('abort', retire)
    return () => signal.removeEventListener('abort', retire)
  }, [spec.signal])
  // On an iPad a menu opened from a control inside a chat's page fills the screen as the page
  // does, whoever opens it, and so does a card with no shape of its own there (a person's); what a
  // long press opens there is still the sheet card.
  const paged = (useContext(PageMenus) || Boolean(spec.page)) && !pressed && !spec.form && !(spec.card && spec.tablet) && !spec.confirm && !picker
  const isPhone = (narrow || ((Boolean(spec.tablet) || Boolean(spec.confirm) || paged || Boolean(spec.form) || pressed) && touchWide)) && !spec.popover
  // A small menu beside what was held (a server's icon), on a touch screen: it grows from there.
  const pop = Boolean(spec.popover) && (narrow || (touchWide && !spec.card))
  const formCard = Boolean(spec.form) && touchWide && !spec.popover
  const whole = paged && touchWide && !spec.popover
  // Where the keyboard lies over the page, a sheet stands over it only while a field keeps it up. A
  // page or sidebar gave up keyboard space for its own field: an action menu taking over from it
  // takes the keyboard down. And every sheet that opens as the keyboard goes (the message box lets
  // go for it, or nothing has the focus any more) opens from the screen edge at once, even if the
  // native close announcement arrives a few frames later (keyboard.ts sheetOpens). Future keyboard
  // moves still apply.
  useLayoutEffect(() => {
    if (!isPhone || !layer.current) return
    if (!picker && !spec.card) {
      const field = document.activeElement
      if (field instanceof HTMLElement && field.closest('[data-kb-room]') && field.matches('input, textarea, [contenteditable="true"]')) field.blur()
    }
    sheetOpens(layer.current, keyboardGoing(), settleAtOnce)
  }, [isPhone])
  // One branch per depth. Entering a sibling retires its predecessor and all
  // descendants, including late responses from an earlier visit to the same item.
  type Branch = { label: string; spec: SheetSpec; item: HTMLElement; keyed: boolean; /** The side it opened on, which it keeps. */ side?: 'left' | 'right' }
  const [path, setPath] = useState<Branch[]>([])
  const panels = useRef<Array<HTMLDivElement | null>>([])
  // When each question came up, and whether the press on its answer is the Enter of its card.
  const came = useRef(new WeakMap<SheetSpec, number>()), entered = useRef(false)
  useLayoutEffect(() => { for (const one of [spec, ...path.map((fly) => fly.spec)]) if (one.confirm && !came.current.has(one)) came.current.set(one, performance.now()) }, [spec, path])
  // With several answers none is the one, and what spends money is never an Enter too many: the arrows go to them.
  const enters = (one: SheetSpec) => one.confirm ? (e: ReactKeyboardEvent<HTMLElement>) => {
    const all = e.currentTarget.querySelectorAll<HTMLButtonElement>('.sheet-answer')
    if (all.length !== 1 || one.groups.flat()[0]!.spends || !answersWith(e, came.current.get(one) ?? Infinity)) return
    e.preventDefault()
    entered.current = true
    try { all[0]!.click() } finally { entered.current = false }
  } : undefined
  const refocus = useRef(-1)
  const flyTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(flyTimer.current), [])
  const submenu = (action: SheetAction) => (isPhone || picker || typeof action.more !== 'function' ? null : action.more())
  const openFly = (action: SheetAction, item: HTMLElement, keyed: boolean, depth: number) => {
    window.clearTimeout(flyTimer.current)
    if (path[depth]?.item === item && path[depth]?.label === action.label) {
      if (keyed) {
        path[depth]!.keyed = true
        firstStop(panels.current[depth])?.focus({ preventScroll: true })
      }
      return true
    }
    const sub = submenu(action)
    if (!sub) return false
    const info = (label: string, loading = false): SheetSpec => ({ title: action.label, groups: [[{ label, loading, disabled: true, run: () => {} }]] })
    const branch = { label: action.label, spec: sub instanceof Promise ? info('Loading', true) : sub, item, keyed }
    setPath([...path.slice(0, depth), branch])
    const settle = (spec: SheetSpec | null) => setPath(open => open[depth] !== branch ? open :
      spec ? [...open.slice(0, depth), { ...branch, spec }] : open.slice(0, depth))
    if (sub instanceof Promise) void sub.then(settle, () => settle(info("Couldn't load.")))
    // Filled in place, a keyboard in it stays in it: on the first of the rows that came.
    else if (sub.later) void sub.later.then((to) => {
      if (panels.current[depth]?.contains(document.activeElement)) refocus.current = depth
      settle({ ...sub, ...to, later: undefined })
    })
    return true
  }
  /** The menu beside an item, read anew in its place. */
  const flyAgain = (at: number) => {
    const branch = path[at], next = branch?.spec.again?.()
    if (!branch || !next) return
    const put = (to: SheetSpec) => setPath((open) => (open[at]?.item === branch.item ? open.map((b, i) => (i === at ? { ...b, spec: { ...branch.spec, ...to, later: undefined } } : b)) : open))
    put(next)
    void next.later?.then(put)
  }
  const shutFly = (depth: number) => {
    window.clearTimeout(flyTimer.current)
    path[depth]?.item.focus({ preventScroll: true })
    setPath(open => open.slice(0, depth))
  }

  // Its Back entry (layers.ts): Back closes it, a phone's bottom sheet sliding down first; closed
  // from inside, it has already slid.
  const entry = useBackEntry(true, () => {
    const el = layer.current
    if (!el?.matches('.phone, .pop') || el.dataset['leaving'] !== undefined) return end()
    closing.current = true
    slideAway(end)
  }, spec.place)
  // The top layer owns Esc, Tab and the arrows (the stack hears them first, on capture). A
  // right-clicked message stays focused under its menu and takes the same keys for itself:
  // left to bubble, they never reached the menu. Focus returns to what opened the sheet.
  // Esc in the second menu goes back to the first; from the first it closes both.
  const modal = useModal(panel, () => {
    const focused = panels.current.findIndex(menu => menu?.contains(document.activeElement))
    if (focused >= 0) shutFly(focused)
    else close()
  }, {
    opener: picker?.trigger,
    layer,
    light: (then) => {
      after.current = then
      close()
    },
    // A card at the screen's height on a phone stacks over another (layers.ts).
    card: isPhone && narrow && spec.card ? { el: () => panel.current, dismiss: () => close() } : null,
    place: spec.place,
    key: (e) => {
      const el = document.activeElement as HTMLElement | null
      const depth = panels.current.findIndex(menu => menu?.contains(el)) + 1
      if (depth && e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); return shutFly(depth - 1) }
      if (e.key === 'ArrowRight') {
        const parent = depth ? path[depth - 1]?.spec : spec
        const action = el?.dataset.more !== undefined ? parent?.groups.flat().find(a => a.label === el.dataset.more) : undefined
        if (action && el && openFly(action, el, true, depth)) { e.preventDefault(); e.stopPropagation() }
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const items = [...((depth ? panels.current[depth - 1] : panel.current)?.querySelectorAll<HTMLElement>(`:scope > :is(.sheet-group, .sheet-answers) > ${ACTS}`) ?? [])]
      if (!items.length) return
      e.preventDefault()
      e.stopPropagation()
      const i = items.indexOf(document.activeElement as HTMLElement)
      if (path.length > depth) setPath(path.slice(0, depth))
      items[i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]!.focus()
    },
  })

  const atHalf = half && isPhone
  useEffect(() => {
    const el = panel.current
    // A page or a card in the middle (an iPad's whole page or form sheet) is no sheet from the foot: no pull.
    if (!isPhone || whole || formCard || !el) return
    const shows = () => el.offsetHeight - (atHalf ? room.current : 0)
    let to: 'full' | 'half' = 'full'
    const by = cardMove(el, {
      may: (at) => !closing.current && at.closest('.sheet-layer') === layer.current,
      rise: (at) => (atHalf && (!resting?.from || at.closest(`.grab, ${resting.from}`)) ? room.current : 0),
      shows,
      takes: (event) => mark('sheet-drag', { at: event, shown: true }),
      out: () => wayOut(el).ms,
      dim: () => layer.current && { el: layer.current, part: '::before' },
      layer: () => layer.current,
      // A sheet with a half height also says how far it was drawn (--sheet-dy) and on what clock it goes on once let go, for
      // what it keeps at the foot of the screen.
      along(away, clock) {
        modal.draw(away && Math.max(0, away), clock)
        el.toggleAttribute('data-dragging', away !== null)
        if (!resting) return
        passDown(el, '--sheet-dy', `${(away ?? 0) * shows()}px`)
        passDown(el, '--sheet-clock', clock ? `${clock.ms}ms ${clock.ease}` : null)
        // Styled before the next frame (and after React has written the other height), so that it sets off with the sheet:
        // left to that frame, WebKit starts it one later.
        if (clock) queueMicrotask(() => void el.offsetHeight)
      },
      rested: () => passDown(el, '--sheet-clock', null),
      rests(dy, speed, own) {
        const up = atHalf && (own < -60 || speed < -0.55)
        // One that fits whole has no half to go back to: a pull puts it away.
        if (up || (resting && !atHalf && own > 0 && own < 260 && speed > -0.55 && speed < 1 && room.current > 0)) {
          to = up ? 'full' : 'half'
          // A light tap as it settles at its other height (a detent), as iOS's sheets.
          haptic('light')
          if (!up) {
            el.scrollTop = 0
            if (picker) el.querySelector('.choice-options')?.scrollTo({ top: 0 })
          }
          setHalf(!up)
        } else if (dy >= 0 || (own > 0 && speed > 0.5)) return // (Caught above half on its way down and thrown on, it goes.)
        return motionAt(el, '--sheet-move', '--sheet-ease')
      },
      goes(clock) {
        closing.current = true
        el.removeAttribute('data-dragging')
        // Its way out is the finger's: the stylesheet's own (data-leaving with nothing said) stays out of it.
        if (layer.current) layer.current.dataset['leaving'] = 'pulled'
        modal.release(clock)
        onLeaving(true)
      },
      gone: left,
      stays,
      // For his own record: what it did, and on what (perf.ts released).
      did: (out, dy, last) => { if (last) released({ dy, ...last, out: out === 'rests' ? to : out }) },
    })
    drawn.current = by
    return pullsAway(el, by)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhone, atHalf, resting?.from, whole, formCard])

  useLayoutEffect(() => { if (isPhone && layer.current) sheetStands(layer.current) }, [isPhone, atHalf])
  // At half height the sheet is laid out whole, once, and stands lower by what does not fit
  // (--half-down), its foot below the screen: drawn up it is slid, not laid out again at each frame.
  const shown = resting?.shown
  // A row a key's focus is on, below the glass while the sheet stands at half: a sheet that fits whole has no scroll to bring it up.
  const underFoot = (row: Element) => Boolean(shown && panel.current) && row.getBoundingClientRect().bottom - panel.current!.getBoundingClientRect().top > window.innerHeight * shown!
  useLayoutEffect(() => {
    const el = panel.current
    if (!atHalf || !el || !shown) return
    const measure = () => {
      room.current = Math.max(0, el.offsetHeight - Math.round(window.innerHeight * shown))
      if (!room.current) {
        el.style.removeProperty('--half-down')
        return setHalf(false)
      }
      if (el.style.getPropertyValue('--half-down') === `${room.current}px`) return
      // Where it stands is set at once: only a move between its two heights is slid.
      settleAtOnce(el, () => el.style.setProperty('--half-down', `${room.current}px`))
    }
    measure()
    const sized = new ResizeObserver(measure)
    sized.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      sized.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [atHalf, shown, spec])

  // The next menu in this same sheet: its top goes from where it stood to where it stands now, its foot stays at the
  // screen's (of a lower one, the sheet's own colour is under it until it is down). What else moves the sheet just then goes
  // on under it (a row pressed while its menu still comes in), so both places are read as of one and the same moment.
  const stood = useRef<{ top: number; at: number; /** Unsaid: it holds what it held. */ filled?: boolean | undefined } | null>(null)
  const slid = useRef<Animation | null>(null)
  const topAt = (at: number) => byTheClock(panel.current!.getAnimations(), () => panel.current!.getBoundingClientRect().top, at)
  const stands = (filled?: boolean, at = performance.now()) => { stood.current = { top: topAt(at), at, filled } }
  const steps = (action: SheetAction) => {
    const to = isPhone && !picker && typeof action.more === 'function' ? action.more() : null
    if (!to || to instanceof Promise || to.card || to.form || to.confirm || to.popover || to.half) return false
    if (closing.current || ended.current || spec.signal?.aborted) return true
    stands(false)
    focused.current = false
    // One that stood whole for want of rows stands at half again if this one has more; one he drew up stays up.
    if (resting && !room.current) setHalf(true)
    onStep(to)
    return true
  }
  // What it waited for goes in place, and its top goes there the same way.
  useLayoutEffect(() => {
    if (!fills || !isPhone) return
    const note = () => { if (panel.current && !closing.current) stands(true) }
    fills.current = note
    return () => { if (fills.current === note) fills.current = null }
  }, [fills, isPhone])
  // Drawn up on that way (a field in it has the focus), it goes on to its whole height from where he sees it.
  useLayoutEffect(() => { if (!stood.current && slid.current?.playState === 'running') stands() }, [atHalf])
  useLayoutEffect(() => {
    const el = panel.current, from = stood.current
    if (from === null || !el) return
    // Once more where its half height turned out to be its whole.
    queueMicrotask(() => { stood.current = null })
    if (from.filled === false) el.scrollTop = 0
    slid.current?.cancel()
    el.style.boxShadow = ''
    settleAtOnce(el, () => {})
    const by = from.top - topAt(from.at), clock = motionAt(el, '--sheet-move', '--sheet-ease')
    if (!clock.ms) return
    if (from.filled !== undefined) for (const part of el.children) if (from.filled ? part.matches('.sheet-group') : !part.matches('.grab')) part.animate({ opacity: [0, 1] }, { duration: motionAt(el, '--fast', '--ease-out').ms, easing: 'ease-out' })
    if (!by) return
    // In `translate`, where its half height is: all else moves it by transform. As a move added to those (composite), or with the
    // shade below in its frames, only the page could draw it, and it stood still while that was busy with the new rows.
    const rest = atHalf ? 'var(--half-down, 0px)' : '0px'
    const run = slid.current = el.animate([{ translate: `0 calc(${rest} + ${by}px)` }, { translate: `0 ${rest}` }], { id: HEIGHT, duration: clock.ms, easing: clock.ease })
    // Under a lower one, until it is down: laid again and again from its middle, so that no rounded corner of the shade shows,
    // however far it goes. Caught on that way, or closed, it keeps it: its foot is still open there.
    const half = el.offsetHeight / 2, { backgroundColor, boxShadow } = getComputedStyle(el)
    if (by > 0 || !half) return
    el.style.boxShadow = [boxShadow, ...Array.from({ length: Math.ceil(-by / half) }, (_, i) => `0 ${Math.min(-by, (i + 1) * half)}px 0 0 ${backgroundColor}`)].join(', ')
    void run.finished.then(() => { if (slid.current === run && !closing.current) el.style.boxShadow = '' }, () => {})
  }, [atHalf, spec])

  // Start on the current choice. On an action menu only move focus for keyboard input.
  // Once placed: a desktop menu is hidden until then, and hidden buttons take no focus.
  const placed = isPhone || pos !== null
  const focused = useRef(false)
  useEffect(() => {
    if (!placed || focused.current) return
    focused.current = true
    // A question takes the focus itself: it is read out, and nothing in it is under the key that asked.
    if (spec.confirm) return onceLetGo(() => panel.current?.focus({ preventScroll: true }))
    if (!picker && (spec.card || !byKey())) {
      // Opened by a finger, a text field is left for the finger: focused, it raises the keyboard over the card.
      const start = panel.current?.querySelector<HTMLElement>('[data-autofocus]')
      const typed = start?.matches('input, textarea') && !byKey() && fits(TOUCH)
      if (spec.card) onceLetGo(() => (typed ? panel.current : start ?? panel.current)?.focus({ preventScroll: true }))
      return
    }
    // A sheet with a costly action starts on the sheet itself, with nothing to press under the keyboard.
    if (panel.current?.querySelector('[data-costly]')) return panel.current.focus({ preventScroll: true })
    const current = panel.current?.querySelector<HTMLElement>('[aria-selected=true]')
    const first = panel.current?.querySelector<HTMLElement>('.sheet-item:not(:disabled), .choice-cancel')
    ;(current ?? first ?? panel.current)?.focus({ preventScroll: true })
    current?.scrollIntoView({ block: 'nearest' })
  }, [placed, spec])

  // Desktop: open at the pointer, kept inside the window, and still inside it when the menu grows (a list
  // that loads after it opened).
  const trigger = picker?.trigger, again = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    const el = panel.current
    if (isPhone || !el) return
    // Choices belong to the field. Use its live width in split view, flip on
    // short viewports, and scroll the options rather than covering the field.
    if (trigger) {
      const place = () => {
        // Where the field comes to stand: the list may stand there only with what has just come gliding in.
        const low = loweredIn(trigger), at = trigger.getBoundingClientRect(), r = new DOMRect(at.x, at.y - low, at.width, at.height)
        el.style.width = `${Math.min(r.width, window.innerWidth - 16)}px`
        // In a chat the message box is not room below: the list opens upward rather than cover it.
        const floor = Math.min(window.innerHeight, trigger.closest('.chat-history')?.getBoundingClientRect().bottom ?? Infinity)
        const clear = safe().top
        const below = floor - r.bottom - 16, above = r.top - 16 - clear
        const wants = Math.min(264, (el.querySelector('[role=listbox]')?.scrollHeight ?? 0) + (el.querySelector('.choice-foot')?.clientHeight ?? 0) + el.offsetHeight - el.clientHeight + 2 * parseFloat(getComputedStyle(el).paddingTop))
        const up = below < wants && above > below
        // Upward it would lie over the very words it answers: it stands above them where all of it fits there.
        const words = up ? wordsOver(trigger, at.top) - low : r.top
        const over = words - 16 - clear >= wants ? words : r.top
        el.style.maxHeight = `${Math.max(0, Math.min(264, up ? above : below))}px`
        const { width, height } = el.getBoundingClientRect()
        const left = fitX(r.left, width)
        const top = Math.max(8 + clear, up ? over - 8 - height : r.bottom + 8)
        setPos((p) => p && 'top' in p && p.left === left && p.top === top ? p : { left, top })
        goesWith(trigger, el)
      }
      place()
      const observer = new ResizeObserver(() => flushSync(place))
      observer.observe(trigger); observer.observe(el)
      window.addEventListener('resize', place)
      const onScroll = (e: Event) => { if (!(e.target instanceof Node) || !el.contains(e.target)) place() }
      const offOnScroll = listen(window, 'scroll', onScroll, true)
      return () => { observer.disconnect(); window.removeEventListener('resize', place); offOnScroll(); el.style.removeProperty('width'); el.style.removeProperty('max-height') }
    }
    // A confirmation scales in. Position the full layout box, not the
    // smaller first frame, or the last action can grow outside the window.
    const place = () => {
      const { offsetWidth: width, offsetHeight } = el
      // A menu scrolls: its whole height, not the one a place before gave it.
      // So does a card that is a list, inside itself.
      const inner = spec.rows ? el.querySelector('[data-rows]') : null
      const scrolls = el.getAttribute('role') === 'menu' || inner !== null
      const height = inner ? Math.min(LIST, offsetHeight + inner.scrollHeight - inner.clientHeight) : scrolls ? el.scrollHeight + offsetHeight - el.clientHeight : offsetHeight
      const opened = spec.at ?? { x: window.innerWidth / 2 - width / 2, y: window.innerHeight / 3 }
      const at = 'rect' in opened ? { ...opened, rect: opened.measure?.() ?? opened.rect } : opened
      if ('above' in at) setPos({ left: fitX(at.above === 'end' ? at.rect.right - width : at.rect.left, width), bottom: window.innerHeight - at.rect.top + 8 })
      else if ('side' in at) {
        const to = placedBeside(at.rect, width, offsetHeight, at.side)
        // It grows from the edge beside what it hangs from, level with that (`pop`).
        setPos({ ...to, transformOrigin: `${at.side === 'left' ? '100%' : '0'} ${Math.min(offsetHeight, Math.max(0, at.rect.top - to.top))}px` })
      }
      // Still loading, it takes the room it is about to need, and does not change sides once filled.
      else if ('rect' in at) setPos((was) => dropped(at.rect, width, spec.later ? Math.max(height, FILLED) : height, at.align, at.pane, { floor: at.floor?.()?.getBoundingClientRect().bottom, up: Boolean(was && 'bottom' in was), scrolls }))
      else setPos({ left: fitX(at.x, width), top: fitY(at.y, offsetHeight) })
      if (spec.confirm) setPos((was) => clearOf(lastPlace(), el, was))
    }
    place()
    again.current = place
    // In the frame it is drawn with its new size: placed a frame later, one that hangs from its right edge went out to the right first.
    const grown = new ResizeObserver(() => flushSync(place))
    grown.observe(el)
    // A list is as tall as what it stands over lets it be, and that gets shorter for the keyboard and then taller again.
    const floor = spec.rows && spec.at && 'floor' in spec.at ? spec.at.floor?.() : null
    if (floor) grown.observe(floor)
    window.addEventListener('resize', place)
    return () => { again.current = null; grown.disconnect(); window.removeEventListener('resize', place) }
  }, [isPhone, spec.at, spec.later, trigger])
  // Its rows are here: placed as they are drawn.
  useLayoutEffect(() => again.current?.(), [spec.groups])

  // Beside this menu, its first item level with the item; to the left where the right has
  // no room, and up where the bottom has none.
  useLayoutEffect(() => {
    if (!path.length) return
    if (isPhone) { setPath([]); return }
    const place = () => path.forEach((branch, i) => {
      const el = panels.current[i]
      const host = (i ? panels.current[i - 1] : panel.current)?.getBoundingClientRect()
      if (!el || !host) return
      const r = branch.item.getBoundingClientRect()
      const { width, height } = el.getBoundingClientRect()
      const pad = parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).borderTopWidth)
      const right = window.innerWidth - host.right, left = host.left
      // Still loading, it asks for the room it may need, so longer words do not send it to the other side.
      const needs = (branch.spec.later || branch.spec.groups.flat().some((a) => a.loading) ? Math.max(width, WIDE) : width) + 12
      const preferLeft = i > 0 && host.left < panel.current!.getBoundingClientRect().left
      branch.side ??= (preferLeft ? left >= needs || left > right : right < needs && left > right) ? 'left' : 'right'
      el.style.left = `${fitX(branch.side === 'left' ? host.left - 4 - width : host.right + 4, width)}px`
      el.style.top = `${fitY(r.top - pad, height)}px`
    })
    place()
    return listen(panel.current!, 'scroll', place, true)
  }, [path, pos, isPhone])
  useLayoutEffect(() => {
    const branch = path.at(-1)
    const refill = refocus.current === path.length - 1
    refocus.current = -1
    if (branch?.keyed && (document.activeElement === branch.item || refill)) firstStop(panels.current[path.length - 1])?.focus({ preventScroll: true })
  }, [path])

  // Once: the Back it takes lands, or a sheet opened over it took the top of history.
  function end() {
    if (ended.current) return
    ended.current = true
    onClose()
    const run = after.current
    after.current = null
    if (run) window.setTimeout(run, 0)
  }
  // A bottom sheet slides back down, from wherever a drag left it, as the backdrop clears and a card
  // beneath it comes forward; a small menu goes back into what it grew from.
  const slideAway = (then: () => void) => {
    const el = panel.current
    modal.release(el ? wayOut(el) : undefined)
    onLeaving(true)
    leave(layer.current, then, popSheetMotion().out, true, stays)
  }
  // Not closed after all (taken-off.ts): his again, as it was.
  function stays() {
    closing.current = ended.current = false
    after.current = null
    if (layer.current) delete layer.current.dataset['leaving']
    onLeaving(false)
    modal.again()
  }
  // Out of sight. A confirmation may open its successor in this very click. Even with
  // reduced motion, let that commit take its entry before spending Back.
  const left = () => queueMicrotask(() => {
    if (!ended.current) entry.isTop() ? entry.back() : end()
  })
  const close = () => {
    if (closing.current) return
    closing.current = true
    // A confirmation leaves as Discord's confirm dialog does (desktop, motion allowed); the
    // keys and focus are back with what is under it as it starts to.
    if (spec.confirm && !isPhone) {
      modal.release()
      onLeaving(true)
      leave(layer.current, left, 120, false, stays)
    } else if (isPhone || pop) slideAway(left)
    else left()
  }
  const finish = (run: () => void, duringTap = false) => {
    if (closing.current || ended.current || spec.signal?.aborted) return
    // A small menu's happens as it starts to leave, not after: its rows open the next sheet over it as it goes.
    if (pop || duringTap) { run(); close(); return }
    const act = spec.signal ? () => { if (!spec.signal?.aborted) run() } : run
    if (entry.isTop()) after.current = act
    else window.setTimeout(act, 0)
    close()
  }

  // What was asked happens as the question starts to leave. Where it goes to the hub, the question stays until that has
  // answered; after a refusal (`false`), and once he called it off himself (`null`), it stands.
  const answer = (run: () => unknown) => {
    if (closing.current || ended.current || spec.signal?.aborted) return
    const said = run()
    if (!(said instanceof Promise)) return close()
    return said.then((is: unknown) => { if (panel.current && !ended.current && is !== false && is !== null) close(); return is })
  }

  // One column of words: where a group has icons, a row without one keeps its place free. And one of values before the chevrons.
  const items = (group: SheetAction[], depth: number) => {
    const lined = group.some((a) => a.art || a.icon), ends = !isPhone && group.some((a) => a.more || a.chevron)
    return group.map((a) => item(a, depth, lined, ends))
  }
  const over = useOver(spec)
  const item = (action: SheetAction, depth: number, lined: boolean, ends: boolean) => {
    // Rows on their way, or that could not be read: neither is a choice.
    if (action.loading) return <Outlines key={action.label} of="choice" rows={3} label={action.label} />
    if (action.failed) return <NotLoaded line key={action.label} reads={(depth ? path[depth - 1]?.spec : spec)?.again && (() => (depth ? flyAgain(depth - 1) : onAgain()))} meanwhile={<Outlines of="choice" rows={3} label="Loading" />}>{action.label}</NotLoaded>
    const toggle = Boolean(action.toggle || action.check)
    const box = action.check || (action.toggle && !isPhone)
    const more = Boolean(action.more && !isPhone && !picker)
    const under = action.sub ?? (isPhone ? action.value : undefined), value = isPhone ? undefined : action.value
    const fly = path[depth], gone = depth === 0 && over.includes(action.label)
    return (
      <button
        key={action.itemKey ?? action.label}
        className={`sheet-item${action.red ? ' red' : ''}${under ? ' two-line' : ''}${more && fly?.label === action.label ? ' open' : ''}`}
        role={action.radio ? 'menuitemradio' : toggle ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={action.radio || toggle ? action.checked || false : undefined}
        aria-haspopup={more ? 'menu' : undefined}
        aria-expanded={more ? fly?.label === action.label : undefined}
        data-more={more ? action.label : undefined}
        data-costly={action.costly ? '' : undefined}
        disabled={action.disabled}
        aria-disabled={gone || undefined}
        onPointerEnter={isPhone ? undefined : (e) => {
          if (e.pointerType !== 'mouse') return
          window.clearTimeout(flyTimer.current)
          if (more) openFly(action, e.currentTarget, false, depth)
          else if (fly) flyTimer.current = window.setTimeout(() => setPath(open => open.slice(0, depth)), 150)
        }}
        onClick={(e) => {
          // An item answers only a key press that began on it (own-press.ts): the key that opened the
          // sheet, still down, never presses what the sheet holds. A held key repeats on no control.
          if (strayPress(e) || gone) return
          if (more && openFly(action, e.currentTarget, byKey(), depth)) return
          if (isPhone && action.radio && !action.checked) haptic('selection')
          else if (isPhone && toggle) haptic('light')
          if (steps(action)) return
          if (e.shiftKey && action.shift) finish(action.shift)
          else if (!action.stays) finish(action.run, action.duringTap || (isPhone && action.leads))
          else if (!closing.current && !spec.signal?.aborted) action.run()
        }}
      >
        {action.art ?? (action.icon ? <Icon name={action.icon} size={isPhone ? 22 : 18} full={isPhone || pop} /> : lined && <svg aria-hidden="true" />)}
        <span className="sheet-item-text" dir="auto">
          {action.label}
          {isPhone && action.subArt ? <span className="sheet-sub-label" dir="auto">{action.subArt}</span> : under && <span className="sheet-sub-label" dir="auto">{under}</span>}
        </span>
        {value && <span className="sheet-value num" dir="auto">{value}</span>}
        {action.radio && <i className={`sheet-radio${action.checked ? ' on' : ''}`} />}
        {box && <i className={`sheet-check${action.checked ? ' on' : ''}`}>{action.checked === 'mixed' ? <span className="sheet-check-some" /> : action.checked && <Tick />}</i>}
        {toggle && !box && <Switch label={action.label} checked={Boolean(action.checked)} decorative />}
        {more || action.chevron ? <Icon name="chevron" size={18} className="sheet-more" /> : value && ends && <svg className="sheet-more" aria-hidden="true" />}
        {action.end && !more && !action.chevron && <Icon name={action.end} size={18} className="sheet-more" />}
      </button>
    )
  }

  const said = useId()
  const titles = (spec: SheetSpec) => (
    <div className="sheet-titles">
      <div className="sheet-title" dir="auto">{spec.title}</div>
      {spec.subtitle && <div className="sheet-sub" id={spec.confirm ? said : undefined} dir="auto">{spec.subtitle}</div>}
      {spec.wrong && <FormError>{spec.wrong}</FormError>}
    </div>
  )
  // An act that says something of itself is one of a few to pick from: a row, as in a menu.
  const answers = (spec: SheetSpec, depth: number) => {
    const [first] = spec.groups.flat(), row = ANSWERS[isPhone ? 'drawer' : 'card'] === 'row'
    return first && spec.confirm && !first.sub && <div className={row ? 'sheet-group sheet-rows' : 'sheet-answers'}>
      {spec.groups.flat().map((a) => {
        const it = { act: a, gone: depth === 0 && over.includes(a.label), press: () => answer(a.run), stray: (e: ReactMouseEvent) => !entered.current && asked(e) }
        return row ? <AnswerRow key={a.itemKey ?? a.label} {...it} /> : <Answer key={a.itemKey ?? a.label} {...it} first={a === first} />
      })}
      {isPhone ? <button type="button" className="button wide sheet-no" onClick={close}>{spec.no ?? (/^Cancel\b/.test(first.label) ? 'Never Mind' : 'Cancel')}</button> : <button type="button" className="visually-hidden" tabIndex={-1} onClick={close} aria-label="Cancel" />}
    </div>
  }
  const grab = isPhone && !whole && !formCard && <div className="grab" />
  const card = spec.card && <HoldsLayers.Provider value={isPhone}>{spec.card(finish)}</HoldsLayers.Provider>

  // A desktop context menu covers the other rows with its transparent
  // backdrop. A second right click there belongs to the row still under
  // that point after Back has actually closed this menu. Never forward a tap.
  const retarget = pressed && !isPhone && !touchWide && !picker && !spec.card && !spec.confirm
  const context = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    if (!retarget || e.target !== e.currentTarget || e.button !== 2) return
    const { clientX, clientY, currentTarget } = e
    const behind = document.elementsFromPoint(clientX, clientY).find(el => !currentTarget.contains(el))
    const row = behind?.closest<HTMLElement>('.rail button[data-press], .channel-list button[data-press], .sidebar button.side-title, .chat-header button.chat-title')
    if (!row) return close()
    const granted = grantGuard()
    finish(() => {
      if (!granted() || !row.isConnected || !row.contains(document.elementFromPoint(clientX, clientY))) return
      row.focus({ preventScroll: true })
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY }))
    })
  }
  return (
    <div
      ref={layer}
      className={`sheet-layer${isPhone ? ' phone' : ''}${isPhone && !narrow ? ' tablet' : ''}${whole ? ' whole-page' : ''}${formCard ? ' form-card' : ''}${pop ? ' pop' : ''}`}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (retarget && e.pointerType === 'mouse' && e.button === 2) return
        if (e.pointerType === 'mouse') return close()
        // A finger's tap would go on to press whatever the sheet uncovers: that tap ends here. The
        // sheet goes as the finger lifts, as Discord's does, not as it comes down (film 1, X073).
        swallowRelease()
        outside.current?.abort()
        const lift = outside.current = new AbortController()
        const up = (u: PointerEvent) => {
          if (u.pointerId !== e.pointerId) return
          lift.abort()
          if (!ended.current) close()
        }
        window.addEventListener('pointerup', up, { capture: true, signal: lift.signal })
        window.addEventListener('pointercancel', up, { capture: true, signal: lift.signal })
      }}
      onContextMenu={context}
    >
      <div
        ref={panel}
        // At half height, what would be hidden draws it up: a field taking the focus (the keyboard
        // comes over the lower half), or anything that scrolls it (a key's focus on a row below; not the sheet's own, as it opens).
        onFocus={atHalf ? (e) => ((e.target as Element).matches('input, textarea') || (e.target !== e.currentTarget && underFoot(e.target as Element))) && setHalf(false) : undefined}
        onScrollCapture={handling('scroll', atHalf ? (e) => {
          // A selector scrolls its inner list, not the sheet itself. Keep the finger
          // on that list as it rises so the swipe can continue with its own momentum.
          const from = e.target
          if (from instanceof Element && offTop(from) && (from === e.currentTarget || (picker && from.matches('.choice-options')))) setHalf(false)
        } : undefined)}
        // A mouse on a window as narrow as a phone (a page at 200 %) draws it up by its wheel, which then scrolls it.
        onWheel={handling('wheel', atHalf ? (e) => { if (e.deltaY > 0 && !e.ctrlKey && (e.target as Element).closest('.sheet-layer') === layer.current) setHalf(false) } : undefined)}
        className={`sheet${atHalf ? ` half${resting?.from ? '' : ' grip'}` : ''}${spec.plain && !isPhone ? ' plain' : ''}${spec.confirm ? ' confirm' : ''}${picker ? ' choice-sheet' : ''}${spec.card ? ` ${spec.cardClass ?? 'profile-sheet'}` : ''}${spec.foot ? ' footed' : ''}`}
        role={picker || spec.card ? 'dialog' : spec.confirm ? 'alertdialog' : 'menu'} aria-modal={picker || spec.card || spec.confirm ? true : undefined} aria-label={spec.title || undefined} aria-describedby={spec.confirm && spec.subtitle ? said : undefined} tabIndex={picker || spec.card || spec.confirm || costs(spec) ? -1 : undefined}
        onPointerDownCapture={press}
        onKeyDown={enters(spec)}
        style={isPhone ? (shown ? { '--half-rise': `${shown * 100}dvh` } as React.CSSProperties : undefined) : (pos ?? { visibility: 'hidden' })}
        onPointerDown={(e) => {
          if (!isPhone || whole || formCard || e.pointerType === 'touch') return
          const at = e.target as Element
          // A press in a sheet opened from this one (its events still pass through here) is that sheet's.
          if (at.closest('.sheet-layer') !== layer.current) return
          // The sheet is drawn from anywhere on it, as Discord's: a control too (a mute time, a row,
          // a reaction), which keeps its tap. Only a press that moves past the slop is the sheet's
          // (onPointerMove), and from then never the control's: its click is not made. Before this,
          // a finger held on a row and drawn down stood still on the row, lit up as pressed, while
          // the sheet stayed (item 108).
          const control = at.closest('button, a, input, textarea, select, [role=slider]')
          if (resting?.from && !at.closest(`.grab, ${resting.from}`)) return
          // Where what is under the finger has been scrolled (the sheet, or a list in it), a drag
          // scrolls it back first; at its top a drag down draws the sheet.
          if (!at.closest('.grab, .sheet-head') && scrolled(at, e.currentTarget)) return
          // A second finger ends the drag of the first, as its lift would, and starts none.
          if (drag.current) return letGo(e.timeStamp)
          const speed = fingerSpeed()
          speed.start(e.clientY, e.timeStamp)
          drag.current = { x: e.clientX, y: e.clientY, dy: 0, control: Boolean(control), t: e.timeStamp, speed, moves: 0 }
          // Ended by anything other than its lift, it settles as the lift would (gesture.ts).
          unDrag.current = dragging((at) => letGo(at.timeStamp), { goes: () => Boolean(drag.current?.moved), card: e.currentTarget })
          if (!control) e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={handling('pointermove', (e) => {
          const d = drag.current
          if (!d) return
          d.moves++
          d.speed.add(e.clientY, e.timeStamp)
          d.t = e.timeStamp
          // A finger on a control has to mean it: past the slop, and more up or down than across
          // (across, it is a swipe of what is under it, a row of reactions say). It then takes the
          // sheet from where it is, with no jump, and the lift that ends the drag presses nothing.
          if (d.control && !d.moved) {
            const dx = e.clientX - d.x, dy = e.clientY - d.y
            if (Math.hypot(dx, dy) <= SLOP) return
            if (Math.abs(dx) > Math.abs(dy)) return void (drag.current = null)
            swallowRelease()
            d.y = e.clientY
          }
          const dy = e.clientY - d.y
          // At half height it follows a finger up too, as far as its whole height.
          d.dy = atHalf ? Math.max(-room.current, dy) : Math.max(0, dy)
          // The first move that takes it: from there to the frame it follows the finger in. Begun on
          // a control, the sheet is the finger's from here even before it moves (held: nothing in it
          // shows as pressed).
          const first = !d.moved && Boolean(d.dy || d.control)
          if (first) d.moved = true
          if (d.moved) drawn.current?.move(d.dy, first, e.nativeEvent)
        })}
        onPointerUp={(e) => letGo(e.timeStamp)}
        // The touch taken by the system, or the sheet's hold on the pointer lost: settled as a lift.
        onPointerCancel={(e) => letGo(e.timeStamp)}
        onLostPointerCapture={(e) => letGo(e.timeStamp)}
      >
        {whole && spec.card && <div className="sheet-head"><SheetDismiss mode="pushed" className="panel-back" onClick={close} label={`Close ${spec.title}`} /></div>}
        {spec.foot || (whole && spec.card) ? <><div className="sheet-scroll" tabIndex={-1} data-autofocus>{grab}{card}</div>{spec.foot?.(finish)}</> : <>{grab}{card}</>}
        {!spec.card && <div className="sheet-head" hidden={(spec.plain && !isPhone) || (spec.headless && isPhone && !whole)}>
          {whole && <SheetDismiss mode="pushed" className="panel-back" onClick={close} label={`Close ${spec.title}`} />}
          {spec.badge && <div className="sheet-badge">{spec.badge}</div>}
          {titles(spec)}
          {picker && isPhone && <button className="choice-close" aria-label="Close selector" onClick={close}>Close</button>}
        </div>}
        {!picker && spec.lead && <div className="sheet-lead">{spec.lead(finish, isPhone)}</div>}
        {isPhone && !picker && spec.preview && <div className="sheet-preview">{spec.preview}</div>}
        {picker ? picker.body(finish, close) : answers(spec, 0) || spec.groups
          .map((group, i) => ({ group, heading: isPhone ? spec.headings?.[i] : undefined }))
          .filter(({ group }) => group.length)
          .map(({ group, heading }, i) => [
            heading && <div key={`h${i}`} className="sheet-heading" role="presentation">{heading}</div>,
            <div key={i} className="sheet-group" role={heading ? 'group' : undefined} aria-label={heading}>
              {items(group, 0)}
            </div>,
          ])}
        {!picker && spec.wide && (
          <button className={`button wide sheet-wide${spec.wide.red ? ' danger' : spec.wide.green ? ' success' : ''}`} role="menuitem" onClick={() => finish(spec.wide!.run)}>
            {spec.wide.icon && <Icon name={spec.wide.icon} size={20} />}
            {spec.wide.label}
          </button>
        )}
        {path.map((fly, i) => (
          <div key={`${i}:${fly.label}`} ref={el => { panels.current[i] = el }} className="sheet plain sheet-fly" role={fly.spec.confirm ? 'alertdialog' : 'menu'} aria-label={fly.spec.title} tabIndex={costs(fly.spec) ? -1 : undefined} onKeyDown={enters(fly.spec)} onPointerEnter={() => window.clearTimeout(flyTimer.current)}>
            {fly.spec.confirm && <div className="sheet-head">{titles(fly.spec)}</div>}
            {answers(fly.spec, i + 1) || fly.spec.groups.filter((group) => group.length).map((group, g) => (
              <div key={g} className="sheet-group">{items(group, i + 1)}</div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

/** How a question draws what it does: `button`, over its whole width, red where something is lost and green where it only goes
 *  on, with the grey one that leaves it under it, or `row`, as in a menu, with its sign and in red words. For the drawer from below, and for the card on a computer. */
const ANSWERS: Record<'drawer' | 'card', 'button' | 'row'> = { drawer: 'button', card: 'row' }

type Answers = { act: SheetAction; gone: boolean; press: () => unknown; stray: (e: ReactMouseEvent) => boolean }
/** The second press of a double click, which asked, does not answer. A finger comes back to the same place on purpose. */
const asked = (e: ReactMouseEvent) => strayPress(e) || (e.detail > 1 && (e.nativeEvent as PointerEvent).pointerType !== 'touch')

/** The first of several is the full one. */
function Answer({ act, first, gone, press, stray }: Answers & { first: boolean }) {
  const look = act.accent ? 'primary' : act.red ? (first ? 'danger' : 'soft-danger') : first ? 'success' : ''
  return <PressButton className={`button wide sheet-answer ${look}`} data-costly={act.red || act.costly ? '' : undefined} disabled={act.disabled || gone}
    onPress={press} stray={stray}>{act.label}</PressButton>
}

/** While it is under way the ring stands in the place of its sign. */
function AnswerRow({ act, gone, press, stray }: Answers) {
  const { on, failed, press: go } = usePressed()
  return <button type="button" className={`sheet-item sheet-answer${act.red ? ' red' : ''}`} data-costly={act.red || act.costly ? '' : undefined} aria-label={on ? `${act.label}, waiting` : undefined} disabled={act.disabled} aria-disabled={on || gone || undefined}
    onClick={(e) => { if (!stray(e) && !gone) void go(press) }}>
    <Waits icon={act.icon ?? (act.red ? 'warn' : 'check')} size={20} on={on} failed={failed} /><span className="sheet-item-text" dir="auto">{act.label}</span>
  </button>
}

// A touch belongs to the control and layout it began on. If the surface
// is replaced before lift, the browser can send its click to a reused row
// or to the newly uncovered backdrop. Retire just that touch.
export function useLayerPress(subject: unknown) {
  const held = useRef<AbortController | null>(null)
  const retire = () => {
    if (!held.current) return
    held.current.abort()
    held.current = null
    swallowRelease()
  }
  useLayoutEffect(() => retire, [subject])
  return (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse' || !e.isPrimary || !e.currentTarget.contains(e.target as Node)) return
    held.current?.abort()
    const touch = held.current = new AbortController()
    const width = innerWidth
    const options = { capture: true, signal: touch.signal }
    const done = (up: PointerEvent) => {
      if (up.pointerId !== e.pointerId) return
      touch.abort()
      held.current = null
    }
    window.addEventListener('pointerup', done, options)
    window.addEventListener('pointercancel', done, options)
    window.addEventListener('resize', () => { if (innerWidth !== width) retire() }, options)
  }
}

// Long press (500 ms, cancelled by 10 px of movement or by starting on an inner
// control) on touch, right click on desktop. The click after a long press is eaten.
// One of the gestures a touch can become (gesture.ts): a move that takes the touch first ends
// it, and once it fires nothing else hears that touch.
const LIGHT_MS = 230

// A press `within` a row (HoldRow) is held anywhere on it, its buttons and links included, but not
// in what keeps a finger for itself: a field, a player, a drag handle, or a press of its own.
// `[data-own-touch]`: controls on a held row that a tap works and a hold does not (HoldRow's quick buttons).
const OWN_TOUCH = 'input, textarea, select, video[controls], [contenteditable="true"], [data-swipe="off"], [data-drag-handle], [draggable="true"], [data-own-touch]'

/** A right click on a name opens its menu, not the message's under it. */
export const nameMenu = (open: ((at: { x: number; y: number }, el: Element) => void) | undefined) => (e: React.MouseEvent<HTMLElement>) => {
  if (!open || !isDesktop()) return
  e.preventDefault()
  e.stopPropagation()
  open({ x: e.clientX, y: e.clientY }, e.currentTarget)
}

// Where a finger is on what it was given. A browser gives a row also the finger that comes down beside it, between two of
// them, as it does the tap: that one is at the row's nearest place, clear of its round corners.
const ROUND = 12
function placeOn(el: Element, at: { x: number; y: number }) {
  const hit = (p: { x: number; y: number }) => el.contains(document.elementFromPoint(p.x, p.y)) && p
  const r = el.getBoundingClientRect()
  const into = (v: number, from: number, size: number) => { const edge = Math.min(ROUND, size / 2); return Math.min(Math.max(v, from + edge), from + size - edge) }
  return hit(at) || hit({ x: into(at.x, r.left, r.width), y: into(at.y, r.top, r.height) })
}

export function usePress(onPress: (at: { x: number; y: number }) => void, lifetime?: () => AbortSignal, { within = false }: { within?: boolean } = {}) {
  // The wait for the hold (gesture.ts longPress), and what calls it off.
  const waiting = useRef<(() => void) | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  // What is held lights (data-pressing) from LIGHT_MS of the hold, as a message row of Discord's
  // iPhone app does about 270 ms before its sheet comes (X074); a tap, or a touch
  // that becomes a scroll, ends before it. A hold that opens its sheet stays lit until the lift.
  const light = useRef<(() => void) | null>(null)
  const cancel = () => {
    waiting.current?.()
    waiting.current = null
    start.current = null
    light.current?.()
  }
  useEffect(() => cancel, [])
  return {
    // What a long press is on: its text is not selectable on a touch screen (12-status-dots.css).
    'data-press': '',
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      fired.current = false
      if (e.pointerType === 'mouse') return
      // A sheet or picker opened from here is portaled out, but React still passes its presses up to here.
      if (!e.currentTarget.contains(e.target as Node)) return
      const target = e.target as HTMLElement
      if (within) {
        const own = target.closest(`${OWN_TOUCH}, [data-press]`)
        if (own && own !== e.currentTarget && e.currentTarget.contains(own)) return
      } else {
        const inner = target.closest('button, a, input, textarea, select, video[controls], [contenteditable="true"]')
        if (inner && inner !== e.currentTarget) return
      }
      // A second finger on the same thing: a pinch, which the arbiter ends the wait for as well.
      if (start.current) return cancel()
      const at = { x: e.clientX, y: e.clientY }, source = e.currentTarget, on = placeOn(source, at)
      if (!on) return
      start.current = at
      const box = source.getBoundingClientRect(), dx = on.x - box.left, dy = on.y - box.top
      // Timed from this touch: the last input of any kind (perf.ts) can be another finger, or the
      // lift of a tap that closed a sheet, which made a 545 ms press read 72 ms (row X084).
      const touch = { timeStamp: e.timeStamp }
      const granted = grantGuard()
      const held = lifetime?.()
      const lit = window.setTimeout(() => source.setAttribute('data-pressing', ''), LIGHT_MS)
      light.current = () => {
        window.clearTimeout(lit)
        source.removeAttribute('data-pressing')
        light.current = null
      }
      prepareHaptic('medium')
      // Ended by a move, a second finger, a selection or a layer: gesture.ts, the same for every surface.
      waiting.current = longPress(() => {
        const unlight = light.current
        light.current = null
        cancel()
        fired.current = true
        swallowRelease()
        // What he held counts, also where its list has gone on under a still finger. Out of sight, behind something else, or
        // no longer allowed, it opens nothing: the release alone is taken.
        const now = source.getBoundingClientRect()
        if (held?.aborted || !granted() || !source.contains(document.elementFromPoint(now.left + dx, now.top + dy))) return unlight?.()
        if (unlight) {
          const lift = new AbortController()
          const end = () => { lift.abort(); unlight() }
          window.addEventListener('pointerup', end, { capture: true, signal: lift.signal })
          window.addEventListener('pointercancel', end, { capture: true, signal: lift.signal })
        }
        haptic('medium')
        mark('press-sheet', { at: touch })
        onPress(at)
      }, { lost: cancel })
    },
    // A pen's move: the arbiter hears fingers (touch events), and a pen sends none everywhere.
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > SLOP) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      // Within a row, what keeps its own touch keeps its own menu too (a field's, a player's).
      if (within) {
        const own = (e.target as HTMLElement).closest?.(`${OWN_TOUCH}, [data-press]`)
        if (own && own !== e.currentTarget && e.currentTarget.contains(own)) return
      }
      e.preventDefault()
      if (fired.current && !byKey()) return
      cancel()
      // A mouse's right click, or a touch screen's own long press (Android), which the arbiter
      // lets through only while the touch is nobody else's (gesture.ts).
      onPress({ x: e.clientX, y: e.clientY })
    },
    onClickCapture: (e: React.MouseEvent<HTMLElement>) => {
      if (fired.current) {
        fired.current = false
        // The hold may have produced no compatibility click. The next
        // keyboard or assistive activation is its own input, as in swallowRelease.
        if (e.detail === 0) return
        e.preventDefault()
        e.stopPropagation()
      }
    },
  }
}
