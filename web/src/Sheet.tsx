// Action sheet: a bottom sheet on phones (long press), a menu at the pointer on
// desktop (right click). One history entry, so phone Back closes it; Esc too.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon, Tick, type IconName } from './icons.tsx'
import { useModal } from './layers.ts'
import { beside as placedBeside, dropped, fitX, fitY } from './place.ts'
import { leave } from './text.ts'
import { Switch } from './Switch.tsx'
import { PHONE, useMediaQuery } from './viewport.ts'

/** `toggle`: an on/off row, a switch on phones. `check`: an on/off row with a checkbox, as Discord's. */
export type SheetAction = { label: string; icon?: IconName; run: () => void; red?: boolean; radio?: boolean; toggle?: boolean; check?: boolean; checked?: boolean; sub?: string }
/** Where a menu opens: at a point (right-click, long press) or dropped from a control,
 *  8px below it and aligned to its start or end edge, like Discord's. */
export type SheetAt = { x: number; y: number } | { rect: DOMRect; align: 'start' | 'end'; /** The column to stay over while the window has room. */ pane?: { left: number; right: number } | null } | { rect: DOMRect; side: 'left' | 'right' } | { rect: DOMRect; /** Over the control and held by its bottom edge, so a list that grows or shrinks stays on it. */ above: 'start' | 'end' }
export type SheetSpec = { title: string; subtitle?: string; badge?: ReactNode; groups: SheetAction[][]; /** Phones: a heading over each group, by index. */ headings?: Array<string | undefined>; at?: SheetAt; plain?: boolean; /** A question before an action: the title stays on desktop too. */ confirm?: boolean; /** A card (a profile) in place of the title and actions. Focus starts on its `data-autofocus` element, else on the card. */ card?: (finish: (run: () => void) => void) => ReactNode; cardClass?: string; /** A card that floats at its anchor on phones too (the emoji picker), not a bottom sheet. */ popover?: boolean }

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
export const sessionActions: { rename?: (id: string) => void; pendingRename?: string; links?: (id: string) => void; services?: () => void; settings?: (section?: string) => void; channelSettings?: (channelId: string) => void; openThread?: (id: string) => void; inbox?: () => void; mentions?: (channelId: string) => void; scheduled?: (channelId?: string) => void } = {}

// A sheet's history entry can outlive it: the chat changed under an open menu, and the new
// page went on top of the entry. Going back or forward steps over what is left.
const live = new Set<string>()
if (typeof window !== 'undefined') {
  const nav = (window as { navigation?: EventTarget & { currentEntry: { index: number } | null } }).navigation
  let from = -1
  nav?.addEventListener('currententrychange', (e) => (from = (e as Event & { from?: { index: number } }).from?.index ?? -1))
  window.addEventListener('popstate', () => {
    const id = history.state?.sheet
    if (typeof id !== 'string' || live.has(id)) return
    if (from >= 0 && (nav?.currentEntry?.index ?? -1) > from) history.forward()
    else history.back()
  })
}

type Picker = { trigger: HTMLButtonElement; body: (finish: (run: () => void) => void, cancel: () => void) => ReactNode }

export function Sheet({ spec, onClose, picker }: { spec: SheetSpec; onClose: () => void; picker?: Picker }) {
  const panel = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const sheetId = useId()
  const closing = useRef(false)
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null)
  const [offset, setOffset] = useState(0)
  const [pos, setPos] = useState<{ left: number; top: number } | { left: number; bottom: number } | null>(null)
  // A picked action runs once the Back that closes this sheet has landed, so an action
  // that navigates (or opens another sheet) is not undone by it.
  const after = useRef<(() => void) | null>(null)
  const isPhone = useMediaQuery(PHONE) && !spec.popover

  useEffect(() => {
    const url = location.href
    live.add(sheetId)
    if (history.state?.sheet !== sheetId) history.pushState({ sheet: sheetId }, '')
    const onPop = () => {
      if (history.state?.sheet === sheetId) return
      onClose()
      const run = after.current
      after.current = null
      if (run) window.setTimeout(run, 0)
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      // Unmounted by its parent (a live edit removed the control, the pane was replaced): its
      // history entry goes with it. Also tolerate the dev mount/unmount probe.
      queueMicrotask(() => {
        if (panel.current) return
        live.delete(sheetId)
        if (history.state?.sheet === sheetId && location.href === url) history.back()
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The top layer owns Esc, Tab and the arrows (the stack hears them first, on capture). A
  // right-clicked message stays focused under its menu and takes the same keys for itself:
  // left to bubble, they never reached the menu. Focus returns to what opened the sheet.
  const modal = useModal(panel, () => close(), {
    opener: picker?.trigger,
    key: (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const items = [...(panel.current?.querySelectorAll<HTMLElement>('.sheet-item:not(:disabled)') ?? [])]
      if (!items.length) return
      e.preventDefault()
      e.stopPropagation()
      const i = items.indexOf(document.activeElement as HTMLElement)
      items[i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]!.focus()
    },
  })

  // Start on the current choice. On an action menu only move focus for keyboard input.
  // Once placed: a desktop menu is hidden until then, and hidden buttons take no focus.
  const placed = isPhone || pos !== null
  const focused = useRef(false)
  useEffect(() => {
    if (!placed || focused.current) return
    focused.current = true
    if (!picker && (spec.card || lastInput !== 'key')) {
      if (spec.card) (panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current)?.focus({ preventScroll: true })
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
        const below = window.innerHeight - r.bottom - 16, above = r.top - 16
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
      window.addEventListener('scroll', onScroll, true)
      return () => { observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', onScroll, true); el.style.removeProperty('width'); el.style.removeProperty('max-height') }
    }
    const { width, height } = el.getBoundingClientRect()
    const at = spec.at ?? { x: window.innerWidth / 2 - width / 2, y: window.innerHeight / 3 }
    if ('above' in at) setPos({ left: fitX(at.above === 'end' ? at.rect.right - width : at.rect.left, width), bottom: window.innerHeight - at.rect.top + 8 })
    else if ('side' in at) setPos(placedBeside(at.rect, width, height, at.side))
    else if ('rect' in at) setPos(dropped(at.rect, width, height, at.align, at.pane))
    else setPos({ left: fitX(at.x, width), top: fitY(at.y, height) })
  }, [isPhone, spec.at, trigger])

  const close = () => {
    if (closing.current) return
    closing.current = true
    const go = () => history.state?.sheet === sheetId ? history.back() : onClose()
    // A confirmation leaves as Discord's confirm dialog does (desktop, motion allowed); the
    // keys and focus are back with what is under it as it starts to.
    if (spec.confirm) {
      modal.release()
      leave(layer.current, go, 120)
    } else go()
  }
  const finish = (run: () => void) => {
    if (closing.current) return
    // A confirmed action happens as the question starts to leave, not after it.
    if (spec.confirm) { run(); close(); return }
    if (history.state?.sheet === sheetId) after.current = run
    else window.setTimeout(run, 0)
    close()
  }

  return (
    <div
      ref={layer}
      className={`sheet-layer${isPhone ? ' phone' : ''}`}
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
        className={`sheet${spec.plain && !isPhone ? ' plain' : ''}${spec.confirm ? ' confirm' : ''}${picker ? ' choice-sheet' : ''}${spec.card ? ` ${spec.cardClass ?? 'profile-sheet'}` : ''}`}
        role={picker || spec.card ? 'dialog' : 'menu'} aria-modal={picker || spec.card ? true : undefined} aria-label={picker || spec.card ? spec.title : undefined} tabIndex={picker || spec.card ? -1 : undefined}
        style={isPhone ? { transform: offset ? `translateY(${offset}px)` : undefined, transition: drag.current ? 'none' : undefined } : (pos ?? { visibility: 'hidden' })}
        onPointerDown={(e) => {
          if (!isPhone || (e.target as HTMLElement).closest('button')) return
          if (picker && !(e.target as Element).closest('.grab, .sheet-head')) return
          drag.current = { y: e.clientY, t: performance.now(), dy: 0 }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!drag.current) return
          drag.current.dy = Math.max(0, e.clientY - drag.current.y)
          setOffset(drag.current.dy)
        }}
        onPointerUp={() => {
          const d = drag.current
          drag.current = null
          if (!d) return
          const speed = d.dy / Math.max(1, performance.now() - d.t)
          if (d.dy > 110 || speed > 0.55) close()
          else setOffset(0)
        }}
        onPointerCancel={() => { drag.current = null; setOffset(0) }}
      >
        {isPhone && <div className="grab" />}
        {spec.card?.(finish)}
        {!spec.card && <div className="sheet-head" hidden={spec.plain && !isPhone}>
          {spec.badge && <div className="sheet-badge">{spec.badge}</div>}
          <div className="sheet-titles">
            <div className="sheet-title">{spec.title}</div>
            {spec.subtitle && <div className="sheet-sub">{spec.subtitle}</div>}
          </div>
          {picker && isPhone && <button className="choice-close" aria-label="Close selector" onClick={close}><Icon name="close" size={16} /></button>}
        </div>}
        {picker ? picker.body(finish, close) : spec.groups
          .map((group, i) => ({ group, heading: isPhone ? spec.headings?.[i] : undefined }))
          .filter(({ group }) => group.length)
          .map(({ group, heading }, i) => [
            heading && <div key={`h${i}`} className="sheet-heading" role="presentation">{heading}</div>,
            <div key={i} className="sheet-group" role={heading ? 'group' : undefined} aria-label={heading}>
              {group.map((action) => {
                const toggle = Boolean((action.toggle && isPhone) || action.check)
                return (
                <button key={action.label} className={`sheet-item${action.red ? ' red' : ''}${action.sub ? ' two-line' : ''}`} role={action.radio ? 'menuitemradio' : toggle ? 'menuitemcheckbox' : 'menuitem'} aria-checked={action.radio || toggle ? Boolean(action.checked) : undefined} onClick={() => finish(action.run)}>
                  {action.icon && <Icon name={action.icon} size={isPhone ? 22 : 18} />}
                  <span className="sheet-item-text">
                    {action.label}
                    {action.sub && <span className="sheet-sub-label">{action.sub}</span>}
                  </span>
                  {action.radio && <i className={`sheet-radio${action.checked ? ' on' : ''}`} />}
                  {action.check && <i className={`sheet-check${action.checked ? ' on' : ''}`}>{action.checked && <Tick />}</i>}
                  {toggle && !action.check && <Switch label={action.label} checked={Boolean(action.checked)} decorative />}
                </button>
                )
              })}
            </div>,
          ])}
      </div>
    </div>
  )
}

// Long press (500 ms, cancelled by 10 px of movement or by starting on an inner
// control) on touch, right click on desktop. The click after a long press is eaten.
// The menu opens under the finger, so the tap the browser makes when the finger lifts
// would land on a menu item (Delete, say). Swallow that tap: everything up to its click,
// or until shortly after the lift when no click comes.
function swallowRelease() {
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
  const timer = useRef<number | undefined>(undefined)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const cancel = () => {
    window.clearTimeout(timer.current)
    start.current = null
  }
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      fired.current = false
      if (e.pointerType === 'mouse') return
      const inner = (e.target as HTMLElement).closest('button, a, input, textarea, select')
      if (inner && inner !== e.currentTarget) return
      start.current = { x: e.clientX, y: e.clientY }
      timer.current = window.setTimeout(() => {
        fired.current = true
        swallowRelease()
        navigator.vibrate?.(8)
        onPress(start.current ?? { x: e.clientX, y: e.clientY })
        start.current = null
      }, 500)
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault()
      if (fired.current) return
      cancel()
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
