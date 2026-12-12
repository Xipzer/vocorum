// Action sheet: a bottom sheet on phones (long press), a menu at the pointer on
// desktop (right click). One history entry, so phone Back closes it; Esc too.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon, Tick, type IconName } from './icons.tsx'
import { useBackEntry, useModal } from './layers.ts'
import { beside as placedBeside, dropped, fitX, fitY } from './place.ts'
import { leave } from './text.ts'
import { Switch } from './Switch.tsx'
import { DESKTOP, PHONE, useMediaQuery } from './viewport.ts'
import { haptic, prepareHaptic } from './haptics.ts'
import { passDown } from './pass-down.ts'
import { handling, listen, mark } from './perf.ts'
import { longPress, SLOP } from './gesture.ts'
import { popSheetMotion, settleAtOnce } from './motion.ts'

/** `toggle`: an on/off row, a switch on phones. `check`: an on/off row with a checkbox, as Discord's. */
/** `more`: the item opens a second menu, with a chevron on desktop. Given the menu, desktop opens it
 *  beside the item and keeps this one open (null: none now, so a click runs `run`); phones run `run`. */
export type SheetAction = { label: string; icon?: IconName; run: () => void; red?: boolean; /** A go action (Add file): the theme's green. */ green?: boolean; radio?: boolean; toggle?: boolean; check?: boolean; checked?: boolean; sub?: string; more?: true | (() => SheetSpec | null | Promise<SheetSpec | null>); /** Shown but not pressable (a list still loading). */ disabled?: boolean; /** A picture in the icon's place (a model maker's mark). */ art?: ReactNode; /** A chevron at its end: it opens something of its own. */ chevron?: boolean; /** An icon at its end (Open Media Link's arrow, as on Discord). */ end?: IconName }
/** Where a menu opens: at a point (right-click, long press) or dropped from a control,
 *  8px below it and aligned to its start or end edge, like Discord's. */
export type SheetAt = { x: number; y: number } | { rect: DOMRect; align: 'start' | 'end'; /** The column to stay over while the window has room. */ pane?: { left: number; right: number } | null } | { rect: DOMRect; side: 'left' | 'right' } | { rect: DOMRect; /** Over the control and held by its bottom edge, so a list that grows or shrinks stays on it. */ above: 'start' | 'end' }
export type SheetSpec = { /** A phone: the sheet has a half height it opens at, showing `shown` of the screen's height with what is under it in view above (0.6: its top 40% down, the message sheet as Discord's); drawn up it stands at its whole height. `from`: the parts a finger moves it by when what is inside scrolls by itself (the emoji picker's head); without it a finger moves it from anywhere on it, a row included. */ half?: { shown: number; from?: string }; /** A touch tablet (an iPad) shows it as a phone does: a sheet from the bottom, centred (a file's options, as Discord's). One opened at a point (a long press) is shown so there without asking. */ tablet?: boolean; title: string; subtitle?: string; badge?: ReactNode; /** Phones: shown under the title, before the actions (a file's picture). */ preview?: ReactNode; /** Phones: one action as a full-width button under the rest (Remove file). */ wide?: SheetAction; groups: SheetAction[][]; /** Phones: a heading over each group, by index. */ headings?: Array<string | undefined>; at?: SheetAt; plain?: boolean; /** A question before an action: the title stays on desktop too. */ confirm?: boolean; /** A card (a profile) in place of the title and actions. Focus starts on its `data-autofocus` element, else on the card. */ card?: (finish: (run: () => void) => void) => ReactNode; cardClass?: string; /** It floats at its anchor on phones too, not a bottom sheet: a card (the emoji picker), or a phone's small menu beside what was held (a server's icon). */ popover?: boolean; /** A row over the items (the message menu's quick reactions); `phone`: in the bottom sheet. */ lead?: (finish: (run: () => void) => void, phone: boolean) => ReactNode; /** Phones: no title over the items (the message is in view, as in Discord's iPhone sheet). */ headless?: boolean; }

/** A menu that drops from the clicked control. */
export const below = (el: Element, align: 'start' | 'end' = 'end'): SheetAt => ({ rect: el.getBoundingClientRect(), align })
/** A popout beside the clicked control, its top level with the control's. */
export const beside = (el: Element, side: 'left' | 'right'): SheetAt => ({ rect: el.getBoundingClientRect(), side })

// Whether the last input was a key or a pointer, to decide where focus goes when a menu opens.
let lastInput: 'key' | 'pointer' = 'pointer'
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => (lastInput = e.key === 'Tab' || e.key === 'Enter' || e.key === ' ' || e.key.startsWith('Arrow') ? 'key' : lastInput), true)
  window.addEventListener('pointerdown', () => (lastInput = 'pointer'), true)
}

// Rename lives in the chat header; a sheet elsewhere asks it to start.
export const sessionActions: { /** A channel's own page (Panels.tsx ChannelPage). */ channelPage?: (id: string) => void; /** The open chat's options, from its header. */ options?: () => void; rename?: (id: string) => void; pendingRename?: string; links?: (id: string) => void; services?: () => void; settings?: (section?: string) => void; channelSettings?: (channelId: string) => void; openThread?: (id: string) => void; inbox?: () => void; mentions?: (channelId: string) => void; scheduled?: (channelId?: string) => void; search?: (channelId?: string) => void; threads?: (channelId: string) => void; members?: (channelId: string) => void; shortcuts?: () => void } = {}

/** Back (a phone's back gesture or button, the browser's Back) closes what is open, as it closes
 *  a sheet: the layers' one Back entry (layers.ts useBackEntry). */
export const useBackCloses = (open: boolean, onBack: () => void) => void useBackEntry(open, onBack)

const TOUCH = '(hover: none) and (pointer: coarse)'

type Picker = { trigger: HTMLButtonElement; body: (finish: (run: () => void) => void, cancel: () => void) => ReactNode }

type SheetProps = { spec: SheetSpec; onClose: () => void; picker?: Picker }

/** One sheet at a time, but one opened while the last still slides away (a quick second tap)
 *  is a new sheet over it: the leaving one ends only itself, and the new one stays open. */
export function Sheet({ spec, onClose, picker }: SheetProps) {
  const [key, setKey] = useState(0)
  const [gone, setGone] = useState<Array<{ key: number; spec: SheetSpec; picker?: Picker }>>([])
  const current = useRef(key)
  const latest = useRef({ spec, picker })
  latest.current = { spec, picker }
  const closed = useRef(onClose)
  closed.current = onClose
  // The open sheet's props from when it started to leave: a new spec after that is a new sheet.
  const leaving = useRef<{ spec: SheetSpec; picker?: Picker } | null>(null)
  useLayoutEffect(() => {
    const was = leaving.current
    if (!was || was.spec === spec) return
    leaving.current = null
    setGone((g) => [...g, { key: current.current, ...was }])
    setKey(++current.current)
  }, [spec])
  const closeOf = (k: number) => () => {
    if (k !== current.current) return setGone((g) => g.filter((s) => s.key !== k))
    leaving.current = null
    closed.current()
  }
  const leavingOf = (k: number) => () => { if (k === current.current) leaving.current = latest.current }
  const shown = leaving.current ?? { spec, picker }
  // One list, so the one that is leaving keeps its place (and its state) when the new one comes.
  return [...gone, { key, ...shown }].map((s) => <SheetCard key={s.key} spec={s.spec} picker={s.picker} onClose={closeOf(s.key)} onLeaving={leavingOf(s.key)} />)
}

function SheetCard({ spec, onClose, picker, onLeaving }: SheetProps & { onLeaving: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const closing = useRef(false)
  const ended = useRef(false)
  const drag = useRef<{ y: number; t: number; dy: number; row?: boolean; moved?: boolean } | null>(null)
  // Where a finger has the sheet (null: let go) is written straight to it, not through a render:
  // what is inside, an emoji grid at its largest, would be rendered again at each move. A sheet
  // with a half height also says how far (--sheet-dy), for what it keeps at the foot of the screen.
  const follow = (dy: number | null) => {
    const el = panel.current
    if (!el) return
    el.classList.toggle('held', dy !== null)
    el.style.transition = dy === null ? '' : 'none'
    el.style.transform = dy ? `translateY(${dy}px)` : ''
    if (spec.half) passDown(el, '--sheet-dy', `${dy ?? 0}px`)
  }
  // A sheet with a half height (spec.half) opens at it and stands there until it is drawn up; one
  // no taller than that half has nothing to draw up. `room`: how far below its whole height it stands.
  const [half, setHalf] = useState(Boolean(spec.half))
  const room = useRef(0)
  // How it felt (perf.ts): from the touch that opened it to its first frame.
  useLayoutEffect(() => mark('sheet-open', { shown: true }), [])
  const [pos, setPos] = useState<{ left: number; top: number } | { left: number; bottom: number } | null>(null)
  // A picked action runs once the Back that closes this sheet has landed, so an action
  // that navigates (or opens another sheet) is not undone by it.
  const after = useRef<(() => void) | null>(null)
  const narrow = useMediaQuery(PHONE)
  const touchWide = !useMediaQuery(DESKTOP) && !narrow
  // A touch tablet (an iPad), as Discord's there: what a long press opens (a sheet at a point, not
  // one dropped from a control) is the phone's sheet, centred and of a fixed width, the page
  // dimmed behind it. So every long press has that shape there, a new one too.
  const pressed = Boolean(spec.at && 'x' in spec.at)
  const isPhone = (narrow || ((Boolean(spec.tablet) || pressed) && touchWide)) && !spec.popover
  // Desktop: the second menu of a `more` item, open beside it while this one stays.
  const [fly, setFly] = useState<{ label: string; spec: SheetSpec; item: HTMLElement; keyed: boolean } | null>(null)
  const flyPanel = useRef<HTMLDivElement>(null)
  const [flyPos, setFlyPos] = useState<{ left: number; top: number } | null>(null)
  const flyTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(flyTimer.current), [])
  const submenu = (action: SheetAction) => (isPhone || picker || typeof action.more !== 'function' ? null : action.more())
  const openFly = (action: SheetAction, item: HTMLElement, keyed: boolean) => {
    window.clearTimeout(flyTimer.current)
    if (fly?.label === action.label) {
      if (keyed) flyPanel.current?.querySelector<HTMLElement>('.sheet-item:not(:disabled)')?.focus({ preventScroll: true })
      return true
    }
    const sub = submenu(action)
    if (!sub) return false
    setFlyPos(null)
    // A second menu whose items load: "Loading…" in its place until they come, if it is still the open one.
    if (sub instanceof Promise) {
      setFly({ label: action.label, spec: { title: action.label, groups: [[{ label: 'Loading…', disabled: true, run: () => {} }]] }, item, keyed })
      void sub.then(
        (spec) => setFly((f) => (f?.label === action.label && f.item === item ? (spec ? { ...f, spec } : null) : f)),
        () => setFly((f) => (f?.label === action.label && f.item === item ? { ...f, spec: { title: action.label, groups: [[{ label: 'Could not load', disabled: true, run: () => {} }]] } } : f)),
      )
      return true
    }
    setFly({ label: action.label, spec: sub, item, keyed })
    return true
  }
  const shutFly = (focus = false) => {
    window.clearTimeout(flyTimer.current)
    if (focus) fly?.item.focus({ preventScroll: true })
    setFly(null)
  }

  // Its Back entry (layers.ts): Back closes it, a phone's bottom sheet sliding down first; closed
  // from inside, it has already slid.
  const entry = useBackEntry(true, () => {
    const el = layer.current
    if (el?.classList.contains('phone') && el.dataset['leaving'] === undefined) {
      onLeaving()
      leave(el, end, popSheetMotion().out, true)
    } else end()
  })
  // The top layer owns Esc, Tab and the arrows (the stack hears them first, on capture). A
  // right-clicked message stays focused under its menu and takes the same keys for itself:
  // left to bubble, they never reached the menu. Focus returns to what opened the sheet.
  // Esc in the second menu goes back to the first; from the first it closes both.
  const modal = useModal(panel, () => (fly && flyPanel.current?.contains(document.activeElement) ? shutFly(true) : close()), {
    opener: picker?.trigger,
    layer,
    key: (e) => {
      const inFly = Boolean(fly && flyPanel.current?.contains(document.activeElement))
      if (inFly && e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); return shutFly(true) }
      if (!inFly && e.key === 'ArrowRight' && fly === null) {
        const el = document.activeElement as HTMLElement | null
        const action = el?.dataset.more !== undefined ? spec.groups.flat().find((a) => a.label === el.dataset.more) : undefined
        if (action && el && openFly(action, el, true)) { e.preventDefault(); e.stopPropagation() }
        return
      }
      if (!inFly && e.key === 'ArrowRight' && fly) { e.preventDefault(); e.stopPropagation(); return void openFly(spec.groups.flat().find((a) => a.label === fly.label)!, fly.item, true) }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const items = [...((inFly ? flyPanel.current : panel.current)?.querySelectorAll<HTMLElement>(inFly ? '.sheet-item:not(:disabled)' : ':scope > .sheet-group > .sheet-item:not(:disabled)') ?? [])]
      if (!items.length) return
      e.preventDefault()
      e.stopPropagation()
      const i = items.indexOf(document.activeElement as HTMLElement)
      items[i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]!.focus()
    },
  })

  // A sheet scrolls under the finger (touch-action: pan-y), so a pull down from its top must
  // hold the scroll for the drag to follow the finger: a move up is left to scroll.
  useEffect(() => {
    const el = panel.current
    if (!isPhone || !el) return
    const hold = (e: TouchEvent) => { if (drag.current && drag.current.dy > 0 && e.cancelable) e.preventDefault() }
    const offHold = listen(el, 'touchmove', hold, { passive: false })
    return () => offHold()
  }, [isPhone])

  // At half height the sheet is laid out whole, once, and stands lower by what does not fit
  // (--half-down), its foot below the screen: drawn up it is slid, not laid out again at each frame.
  const atHalf = half && isPhone
  const shown = spec.half?.shown
  useLayoutEffect(() => {
    const el = panel.current
    if (!atHalf || !el || !shown) return
    const measure = () => {
      room.current = Math.max(0, el.offsetHeight - Math.round(window.innerHeight * shown))
      if (!room.current) return setHalf(false)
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
  }, [atHalf, shown])

  // Start on the current choice. On an action menu only move focus for keyboard input.
  // Once placed: a desktop menu is hidden until then, and hidden buttons take no focus.
  const placed = isPhone || pos !== null
  const focused = useRef(false)
  useEffect(() => {
    if (!placed || focused.current) return
    focused.current = true
    if (!picker && (spec.card || lastInput !== 'key')) {
      // Opened by a finger, a text field is left for the finger: focused, it raises the keyboard over the card.
      const start = panel.current?.querySelector<HTMLElement>('[data-autofocus]')
      const typed = start?.matches('input, textarea') && lastInput !== 'key' && window.matchMedia(TOUCH).matches
      if (spec.card) (typed ? panel.current : start ?? panel.current)?.focus({ preventScroll: true })
      return
    }
    const current = panel.current?.querySelector<HTMLElement>('[aria-selected=true]')
    const first = panel.current?.querySelector<HTMLElement>('.sheet-item:not(:disabled), .choice-cancel')
    ;(current ?? first ?? panel.current)?.focus({ preventScroll: true })
    current?.scrollIntoView({ block: 'nearest' })
  }, [placed])

  // Desktop: open at the pointer, kept inside the window.
  const trigger = picker?.trigger
  useLayoutEffect(() => {
    const el = panel.current
    if (isPhone || !el) return
    // Choices belong to the field. Use its live width in split view, flip on
    // short viewports, and scroll the options rather than covering the field.
    if (trigger) {
      const place = () => {
        const r = trigger.getBoundingClientRect()
        el.style.width = `${Math.min(r.width, window.innerWidth - 16)}px`
        // In a chat the message box is not room below: the list opens upward rather than cover it.
        const floor = Math.min(window.innerHeight, trigger.closest('.chat-history')?.getBoundingClientRect().bottom ?? Infinity)
        const below = floor - r.bottom - 16, above = r.top - 16
        const wants = Math.min(264, (el.querySelector('[role=listbox]')?.scrollHeight ?? 0) + (el.querySelector('.choice-foot')?.clientHeight ?? 0) + el.offsetHeight - el.clientHeight + 2 * parseFloat(getComputedStyle(el).paddingTop))
        const up = below < wants && above > below
        el.style.maxHeight = `${Math.max(0, Math.min(264, up ? above : below))}px`
        const { width, height } = el.getBoundingClientRect()
        const left = fitX(r.left, width)
        const top = Math.max(8, up ? r.top - 8 - height : r.bottom + 8)
        setPos((p) => p && 'top' in p && p.left === left && p.top === top ? p : { left, top })
      }
      place()
      const observer = new ResizeObserver(place)
      observer.observe(trigger); observer.observe(el)
      window.addEventListener('resize', place)
      const onScroll = (e: Event) => { if (!(e.target instanceof Node) || !el.contains(e.target)) place() }
      const offOnScroll = listen(window, 'scroll', onScroll, true)
      return () => { observer.disconnect(); window.removeEventListener('resize', place); offOnScroll(); el.style.removeProperty('width'); el.style.removeProperty('max-height') }
    }
    const { width, height } = el.getBoundingClientRect()
    const at = spec.at ?? { x: window.innerWidth / 2 - width / 2, y: window.innerHeight / 3 }
    if ('above' in at) setPos({ left: fitX(at.above === 'end' ? at.rect.right - width : at.rect.left, width), bottom: window.innerHeight - at.rect.top + 8 })
    else if ('side' in at) setPos(placedBeside(at.rect, width, height, at.side))
    else if ('rect' in at) setPos(dropped(at.rect, width, height, at.align, at.pane))
    else setPos({ left: fitX(at.x, width), top: fitY(at.y, height) })
  }, [isPhone, spec.at, trigger])

  // Beside this menu, its first item level with the item; to the left where the right has
  // no room, and up where the bottom has none.
  useLayoutEffect(() => {
    const el = flyPanel.current
    if (!fly || !el) return
    const r = fly.item.getBoundingClientRect()
    const { width, height } = el.getBoundingClientRect()
    const pad = parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).borderTopWidth)
    const host = panel.current!.getBoundingClientRect()
    const side = host.right + width + 8 <= window.innerWidth - 8 || host.left - width - 8 < 8 ? 'right' : 'left'
    setFlyPos({ left: fitX(side === 'right' ? host.right + 4 : host.left - 4 - width, width), top: fitY(r.top - pad, height) })
  }, [fly])
  useEffect(() => {
    if (!fly || !flyPos || !fly.keyed) return
    flyPanel.current?.querySelector<HTMLElement>('.sheet-item:not(:disabled)')?.focus({ preventScroll: true })
  }, [fly, flyPos])

  // Once: the Back it takes lands, or a sheet opened over it took the top of history.
  function end() {
    if (ended.current) return
    ended.current = true
    onClose()
    const run = after.current
    after.current = null
    if (run) window.setTimeout(run, 0)
  }
  const close = () => {
    if (closing.current) return
    closing.current = true
    const go = () => (entry.isTop() ? history.back() : end())
    // A confirmation leaves as Discord's confirm dialog does (desktop, motion allowed); the
    // keys and focus are back with what is under it as it starts to.
    if (spec.confirm && !isPhone) {
      modal.release()
      onLeaving()
      leave(layer.current, go, 120)
    } else if (isPhone) {
      // A bottom sheet slides back down, from wherever a drag left it, as the backdrop clears.
      modal.release()
      onLeaving()
      leave(layer.current, go, popSheetMotion().out, true)
    } else go()
  }
  const finish = (run: () => void) => {
    if (closing.current) return
    // A confirmed action happens as the question starts to leave, not after it.
    if (spec.confirm) { run(); close(); return }
    if (entry.isTop()) after.current = run
    else window.setTimeout(run, 0)
    close()
  }

  const item = (action: SheetAction, inFly: boolean) => {
    const toggle = Boolean((action.toggle && isPhone) || action.check)
    const more = Boolean(action.more && !isPhone && !picker && !inFly)
    return (
      <button
        key={action.label}
        className={`sheet-item${action.red ? ' red' : ''}${action.sub ? ' two-line' : ''}${more && fly?.label === action.label ? ' open' : ''}`}
        role={action.radio ? 'menuitemradio' : toggle ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={action.radio || toggle ? Boolean(action.checked) : undefined}
        aria-haspopup={more ? 'menu' : undefined}
        aria-expanded={more ? fly?.label === action.label : undefined}
        data-more={more ? action.label : undefined}
        disabled={action.disabled}
        onPointerEnter={inFly || isPhone ? undefined : (e) => {
          if (e.pointerType !== 'mouse') return
          window.clearTimeout(flyTimer.current)
          if (more) openFly(action, e.currentTarget, false)
          else if (fly) flyTimer.current = window.setTimeout(() => setFly(null), 150)
        }}
        onClick={(e) => {
          if (more && openFly(action, e.currentTarget, lastInput === 'key')) return
          finish(action.run)
        }}
      >
        {action.art ?? (action.icon && <Icon name={action.icon} size={isPhone ? 22 : 18} />)}
        <span className="sheet-item-text">
          {action.label}
          {action.sub && <span className="sheet-sub-label">{action.sub}</span>}
        </span>
        {action.radio && <i className={`sheet-radio${action.checked ? ' on' : ''}`} />}
        {action.check && <i className={`sheet-check${action.checked ? ' on' : ''}`}>{action.checked && <Tick />}</i>}
        {toggle && !action.check && <Switch label={action.label} checked={Boolean(action.checked)} decorative />}
        {(more || action.chevron) && <Icon name="chevron" size={18} className="sheet-more" />}
        {action.end && !more && !action.chevron && <Icon name={action.end} size={18} className="sheet-more" />}
      </button>
    )
  }

  return (
    <div
      ref={layer}
      className={`sheet-layer${isPhone ? ' phone' : ''}${isPhone && !narrow ? ' tablet' : ''}${spec.popover && narrow ? ' pop' : ''}`}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return
        // A finger's tap would go on to press whatever the sheet uncovers: that tap ends here.
        if (e.pointerType !== 'mouse') swallowRelease()
        close()
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={panel}
        // At half height, what would be hidden draws it up: a field taking the focus (the keyboard
        // comes over the lower half), or anything that scrolls it (a key's focus on a row below).
        onFocus={atHalf ? (e) => (e.target as Element).matches('input, textarea') && setHalf(false) : undefined}
        onScroll={handling('scroll', atHalf ? (e) => e.currentTarget.scrollTop > 0 && setHalf(false) : undefined)}
        className={`sheet${atHalf ? ` half${spec.half?.from ? '' : ' grip'}` : ''}${spec.plain && !isPhone ? ' plain' : ''}${spec.confirm ? ' confirm' : ''}${picker ? ' choice-sheet' : ''}${spec.card ? ` ${spec.cardClass ?? 'profile-sheet'}` : ''}`}
        role={picker || spec.card ? 'dialog' : 'menu'} aria-modal={picker || spec.card ? true : undefined} aria-label={picker || spec.card ? spec.title : undefined} tabIndex={picker || spec.card ? -1 : undefined}
        style={isPhone ? (shown ? { '--half-rise': `${shown * 100}dvh` } as React.CSSProperties : undefined) : (pos ?? { visibility: 'hidden' })}
        onPointerDown={(e) => {
          if (!isPhone) return
          const at = e.target as Element
          // At half height with nothing of its own to scroll, the whole sheet is the handle, a row
          // included: the row keeps its own press, so a tap on it is still that row.
          const row = at.closest('button')
          const whole = atHalf && !spec.half?.from
          if (row && !whole) return
          if (picker && !at.closest('.grab, .sheet-head')) return
          if (spec.half?.from && !at.closest(`.grab, ${spec.half.from}`)) return
          // Scrolled down, a drag scrolls the sheet back first.
          if (e.currentTarget.scrollTop > 0 && !at.closest('.grab, .sheet-head')) return
          drag.current = { y: e.clientY, t: performance.now(), dy: 0, row: Boolean(row) }
          if (!row) e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={handling('pointermove', (e) => {
          const d = drag.current
          if (!d) return
          const dy = e.clientY - d.y
          // A finger on a row has to mean it: then the lift that ends the drag presses nothing.
          if (d.row && !d.dy) {
            if (Math.abs(dy) < 8) return
            swallowRelease()
          }
          // At half height it follows a finger up too, as far as its whole height.
          d.dy = atHalf ? Math.max(-room.current, dy) : Math.max(0, dy)
          // The first move that takes it: from there to the frame it follows the finger in.
          if (d.dy && !d.moved) {
            d.moved = true
            mark('sheet-drag', { at: e, shown: true })
          }
          follow(d.dy)
        })}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          if (!d) return
          const speed = d.dy / Math.max(1, performance.now() - d.t)
          // A light tap as it settles at its other height (a detent), as iOS's sheets.
          if (atHalf && (d.dy < -60 || speed < -0.55)) { follow(null); haptic('light'); setHalf(false); return }
          if (spec.half && !atHalf && d.dy > 0 && d.dy < 260 && speed < 1) { follow(null); haptic('light'); e.currentTarget.scrollTop = 0; setHalf(true); return }
          // Going, it goes from where the finger left it.
          if (d.dy > 110 || speed > 0.55) { e.currentTarget.classList.remove('held'); close() }
          else follow(null)
        }}
        onPointerCancel={() => { drag.current = null; follow(null) }}
      >
        {isPhone && <div className="grab" />}
        {spec.card?.(finish)}
        {!spec.card && <div className="sheet-head" hidden={(spec.plain && !isPhone) || (spec.headless && isPhone)}>
          {spec.badge && <div className="sheet-badge">{spec.badge}</div>}
          <div className="sheet-titles">
            <div className="sheet-title">{spec.title}</div>
            {spec.subtitle && <div className="sheet-sub">{spec.subtitle}</div>}
          </div>
          {picker && isPhone && <button className="choice-close" aria-label="Close selector" onClick={close}><Icon name="close" size={16} /></button>}
        </div>}
        {!picker && spec.lead && <div className="sheet-lead">{spec.lead(finish, isPhone)}</div>}
        {isPhone && !picker && spec.preview && <div className="sheet-preview">{spec.preview}</div>}
        {picker ? picker.body(finish, close) : spec.groups
          .map((group, i) => ({ group, heading: isPhone ? spec.headings?.[i] : undefined }))
          .filter(({ group }) => group.length)
          .map(({ group, heading }, i) => [
            heading && <div key={`h${i}`} className="sheet-heading" role="presentation">{heading}</div>,
            <div key={i} className="sheet-group" role={heading ? 'group' : undefined} aria-label={heading}>
              {group.map((action) => item(action, false))}
            </div>,
          ])}
        {!picker && spec.wide && (
          <button className={`sheet-wide${spec.wide.red ? ' red' : spec.wide.green ? ' green' : ''}`} role="menuitem" onClick={() => finish(spec.wide!.run)}>
            {spec.wide.icon && <Icon name={spec.wide.icon} size={20} />}
            {spec.wide.label}
          </button>
        )}
        {fly && (
          <div ref={flyPanel} className="sheet plain sheet-fly" role="menu" aria-label={fly.spec.title} style={flyPos ?? { visibility: 'hidden' }} onPointerEnter={() => window.clearTimeout(flyTimer.current)}>
            {fly.spec.groups.filter((group) => group.length).map((group, i) => (
              <div key={i} className="sheet-group">{group.map((action) => item(action, true))}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// Long press (500 ms, cancelled by 10 px of movement or by starting on an inner
// control) on touch, right click on desktop. The click after a long press is eaten.
// One of the gestures a touch can become (gesture.ts): a move that takes the touch first ends
// it, and once it fires nothing else hears that touch.
// The menu opens under the finger, so the tap the browser makes when the finger lifts
// would land on a menu item (Delete, say). Swallow that tap: everything up to its click,
// or until shortly after the lift when no click comes.
export function swallowRelease() {
  const kinds = ['click', 'mousedown', 'mouseup'] as const
  let done = false
  const stop = () => {
    if (done) return
    done = true
    for (const k of kinds) window.removeEventListener(k, swallow, true)
  }
  const swallow = (e: Event) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.type === 'click') stop()
  }
  for (const k of kinds) window.addEventListener(k, swallow, true)
  const lifted = () => window.setTimeout(stop, 400)
  window.addEventListener('pointerup', lifted, { capture: true, once: true })
  window.addEventListener('pointercancel', lifted, { capture: true, once: true })
  window.setTimeout(stop, 5000)
}

export function usePress(onPress: (at: { x: number; y: number }) => void) {
  // The wait for the hold (gesture.ts longPress), and what calls it off.
  const waiting = useRef<(() => void) | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const cancel = () => {
    waiting.current?.()
    waiting.current = null
    start.current = null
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
      const inner = (e.target as HTMLElement).closest('button, a, input, textarea, select, [contenteditable="true"]')
      if (inner && inner !== e.currentTarget) return
      // A second finger on the same thing: a pinch, which the arbiter ends the wait for as well.
      if (start.current) return cancel()
      const at = (start.current = { x: e.clientX, y: e.clientY })
      prepareHaptic('medium')
      // Ended by a move, a second finger, a selection or a layer: gesture.ts, the same for every surface.
      waiting.current = longPress(() => {
        cancel()
        fired.current = true
        swallowRelease()
        haptic('medium')
        mark('press-sheet')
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
      e.preventDefault()
      if (fired.current) return
      cancel()
      // A mouse's right click, or a touch screen's own long press (Android), which the arbiter
      // lets through only while the touch is nobody else's (gesture.ts).
      onPress({ x: e.clientX, y: e.clientY })
    },
    onClickCapture: (e: React.MouseEvent<HTMLElement>) => {
      if (fired.current) {
        e.preventDefault()
        e.stopPropagation()
        fired.current = false
      }
    },
  }
}
