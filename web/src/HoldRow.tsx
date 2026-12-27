import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { RowSays, textItem, type LateWords, type Words } from './clipboard.tsx'
import { Icon, type IconName } from './icons.tsx'
import { below, HoldsLayers, Sheet, usePress, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { parkOnList } from './live-rows.ts'
import { usePressed } from './PressButton.tsx'
import { useDesktop } from './viewport.ts'
import { Waits } from './WaitRing.tsx'

/** One of a row's actions. `confirm`: the question it asks before it runs. */
export type RowAction = {
  id: string
  label: string
  /** Its accessible name on a desktop's button, when the label alone does not say what it acts on. */
  name?: string
  icon?: IconName
  tone?: 'destructive' | 'accent' | 'neutral'
  /** Given the row, to place a menu or sheet it opens. What it asks of the hub, when it gives that back, runs its
   *  ring in the row's quick button (`false`: refused). */
  run: (row: HTMLElement) => unknown
  disabled?: boolean
  /** Why it cannot run now (its title). */
  why?: string
  confirm?: { title: string; label: string }
  /** As a sheet item's `costly` (Sheet.tsx): the menu, or the question, never opens with the keyboard on it. */
  costly?: true
  /** One of the row's most used: on touch it is also a button on the row (the first two so marked). */
  quick?: true
}

type HoldRowProps = {
  children: ReactNode
  actions: ReadonlyArray<RowAction | false | null | undefined> | false | null | undefined
  /** What the row is, for a screen reader ("mention from Ana, 21:29"). */
  label: string
  /** The menu's title on touch (the label when not given). */
  title?: string
  /** Phones: no title over the menu, the row being in view (Discord's Notifications). */
  headless?: boolean
  /** Several lines: its quick buttons stand on the first of them, and what is under them has the whole width (hold-row.css). */
  card?: boolean
  disabled?: boolean
  className?: string
}

// How many of a row's actions stand on it on touch.
const QUICK = 2
// The square that stops something has one look wherever it stands alone (07-buttons-containers.css).
const look = (a: RowAction) => `icon-button${a.icon === 'stop' ? ' soft-danger' : a.tone === 'destructive' ? ' danger' : ''}`

// The size of the row's main line: the largest its words are set in (a title over its smaller lines
// of time and place), words only a screen reader has left out. Read from the row, so no list states it.
function rowText(row: HTMLElement) {
  const content = row.querySelector(':scope > .hold-row-content')
  let size = 0
  if (!content) return size
  const words = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
  for (let node = words.nextNode(); node; node = words.nextNode()) {
    const of = node.parentElement
    if (!of || !node.textContent?.trim() || of.closest('[aria-hidden="true"], [hidden], .visually-hidden, svg')) continue
    size = Math.max(size, parseFloat(getComputedStyle(of).fontSize) || 0)
  }
  return size
}

// The menu of a row's actions: what goes on in a group, what takes something away in its own
// group under it, in red, as Discord's and iOS's context menus. Copy Text leads the first, after what
// takes the row itself off its list (`neutral`: Discord's Remove Notification).
function menu(list: RowAction[], title: string, headless: boolean, at: SheetAt, words: Words | LateWords | null, pick: (a: RowAction) => void): SheetSpec {
  const item = (a: RowAction): SheetAction => ({ label: a.label, icon: a.icon, red: a.tone === 'destructive', disabled: a.disabled, costly: a.costly, run: () => pick(a) })
  const of = (...tones: Array<RowAction['tone']>) => list.filter(a => tones.includes(a.tone)).map(item)
  const groups = [[...of('neutral'), ...textItem(words), ...of(undefined, 'accent')], of('destructive')].filter(g => g.length > 0)
  return { at, title, headless, plain: true, groups }
}

// A row with actions. On touch a hold on the row (anywhere on it but a field) lights it and
// opens its actions, all of them, in the shared menu sheet, with a haptic, as a message does
// (usePress), and a tap still does what the row does. The one or two most used (`quick`) are also
// buttons at the row's end, sized to the row's own text, each 44 px wide to a finger and as tall as
// the row up to 44, on a card's first line (hold-row.css): a tap runs that one
// alone, through its question when it asks first, and a hold begun on one is not the row's. A keyboard or VoiceOver
// opens the same menu from the row's hidden Actions button. On a desktop the actions stand beside
// the row as buttons, each drawn once, with a question in place when one asks first. A disabled
// row (one being edited, a selection under way) has no actions on touch.
export function HoldRow({ children, actions, label, title, headless = false, card, disabled, className }: HoldRowProps) {
  const desktop = useDesktop()
  const list = (actions || []).filter((a): a is RowAction => Boolean(a))
  const hold = !desktop && !disabled && list.length > 0
  const row = useRef<HTMLDivElement>(null)
  // The menu open on touch: where, and the action whose question it asks, if one. What it offers is
  // read from the row's actions as they are now (one in flight turns off), never kept from when it opened.
  const [opened, setOpened] = useState<{ at: SheetAt; words: Words | LateWords | null; asking?: string } | null>(null)
  // A desktop's question, asked in place of the row's buttons: the action's id, read live the same way.
  const [askingId, setAskingId] = useState<string | undefined>(undefined)
  const asking = askingId ? list.find(a => a.id === askingId && a.confirm) : undefined
  // A press that began before the question showed cannot answer it: the pointer that asked may
  // still be over where its answer now stands.
  const pressed = useRef(0), askedAt = useRef(0)
  const fresh = (e: { detail: number }) => !e.detail || pressed.current > askedAt.current

  const { on: waiting, failed: refused, press: ask } = usePressed()
  const [ran, setRan] = useState<string>()
  const run = (a: RowAction) => {
    if (a.disabled || !row.current) return
    const from = row.current
    if (!a.quick) return void a.run(from)
    void ask(() => { setRan(a.id); return a.run(from) })
  }
  // What it says, where it is a message's: read as the menu opens (copy-menu.tsx).
  const says = useContext(RowSays)
  const open = (at: SheetAt) => setOpened({ at, words: says?.(row.current!) ?? null })
  const asked = opened?.asking ? list.find(a => a.id === opened.asking && a.confirm) : undefined
  // A question is asked once the menu has gone, at the same place; one whose action has left the row goes with it.
  const sheet: SheetSpec | null = !opened ? null
    : asked?.confirm ? { at: opened.at, title: asked.confirm.title, confirm: true, groups: [[{ label: asked.confirm.label, icon: asked.icon, red: asked.tone === 'destructive', disabled: asked.disabled, costly: asked.costly, run: () => run(asked) }]] }
      : opened.asking ? null
        : menu(list, title ?? label, headless, opened.at, opened.words, a => { if (a.confirm) setOpened({ ...opened, asking: a.id }); else run(a) })
  // A row that can no longer be held (disabled, no actions left, a desktop now) lets go of its menu, and
  // one no longer on a desktop of its question: neither comes back, as it was, when the row does.
  useLayoutEffect(() => { if (!hold || (opened?.asking && !asked)) setOpened(null) }, [hold, opened, asked])
  useLayoutEffect(() => { if (!desktop || disabled || (askingId && !asking)) setAskingId(undefined) }, [desktop, disabled, askingId, asking])
  // A hold moves the focus to the row before its menu opens: the menu's way back is then the row, or
  // its list once the row has gone (below), never what had the focus before (the bell behind a page).
  const held = (at: SheetAt) => {
    const el = row.current
    if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>(':scope > .hold-row-content :is([tabindex="0"], button:not(:disabled), a[href])') ?? el.querySelector<HTMLElement>(':scope > .hold-row-a11y'))?.focus({ preventScroll: true })
    open(at)
  }
  const press = usePress(held, undefined, { within: true })
  const quick = hold ? list.filter(a => a.quick).slice(0, QUICK) : []
  const tap = (a: RowAction, from: HTMLElement) => { if (a.confirm) setOpened({ at: below(from), words: null, asking: a.id }); else run(a) }
  // Its quick buttons follow the row's own text: their glyph is the size of the row's main line, on
  // whole even px so it and its box stand on whole px in the row's middle (13 px words: 14, 15: 16),
  // and never under 14 (at 12 a glyph loses its shape: a job's Stop was a dot). hold-row.css sizes the
  // rest from that one variable. Read each time the row is drawn, and when its words are laid out anew
  // with nothing drawn (a turn of the phone).
  const marked = quick.length > 0
  const sizeToText = () => {
    const el = row.current, size = el && marked ? rowText(el) : 0
    if (size) el!.style.setProperty('--row-glyph', `${Math.max(14, 2 * Math.ceil(size / 2))}px`)
    else el?.style.removeProperty('--row-glyph')
  }
  useLayoutEffect(sizeToText)
  useLayoutEffect(() => {
    const words = marked && row.current?.querySelector(':scope > .hold-row-content')
    if (!words) return
    const laidOut = new ResizeObserver(sizeToText)
    laidOut.observe(words)
    return () => laidOut.disconnect()
  }, [marked])
  // A row drawn anew while its menu, or its own Actions button, had the focus (a live update: the
  // request answered elsewhere, the queue reordered): the focus goes to its list, as a row control's
  // does (liveRows), never to the page. The menu is not in the list, so the list cannot see it go.
  const menuOpen = useRef(false)
  menuOpen.current = Boolean(sheet)
  useLayoutEffect(() => {
    const el = row.current
    return () => {
      const active = document.activeElement
      const list = el?.closest<HTMLElement>('[data-live-rows]')
      if (!list || !active || !(el?.contains(active) || (menuOpen.current && active.closest('.sheet-layer')))) return
      queueMicrotask(() => parkOnList(list))
    }
  }, [])
  const choose = (a: RowAction) => {
    if (a.disabled) return
    if (a.confirm && askingId !== a.id) {
      askedAt.current = performance.now()
      return setAskingId(a.id)
    }
    setAskingId(undefined)
    run(a)
  }

  const name = `hold-row${className ? ` ${className}` : ''}`
  if (!hold) return <div ref={row} className={name} onPointerDownCapture={() => { pressed.current = performance.now() }}>
    <div className="hold-row-content">{children}</div>
    {desktop && list.length > 0 && <div className="hold-row-inline" data-row-action="" role="group" aria-label={asking?.confirm?.title ?? label}>
      {asking?.confirm ? <>
        <span className="hold-row-question">{asking.confirm.title}</span>
        <button type="button" className="button" onClick={e => fresh(e) && setAskingId(undefined)}>Cancel</button>
        <button type="button" className="button danger" onClick={e => fresh(e) && choose(asking)}>{asking.confirm.label}</button>
      </> : list.map(a => (
        <button key={a.id} type="button" className={look(a)} data-action={a.id} disabled={a.disabled}
          aria-label={a.name ?? a.label} title={a.why ?? a.label} onClick={() => choose(a)}>
          {a.icon ? <Icon name={a.icon} /> : a.label}
        </button>
      ))}
    </div>}
  </div>

  // The menu is the screen's, never the row's: a row may sit in something that clips or fades what
  // it holds (the wait panel's clip-path, a faded old mention's opacity), so it is drawn over the
  // whole screen, and beside the row so its taps are not the row's.
  return <><div ref={row} className={name} data-hold="" data-card={card ? '' : undefined} data-quick={quick.length || undefined} {...press}>
    <div className="hold-row-content">{children}</div>
    {quick.length > 0 && <div className="hold-row-quick" role="group" aria-label={`Quick actions for ${label}`} data-own-touch="">
      {quick.map(a => {
        const on = waiting && ran === a.id
        return <button key={a.id} type="button" className={look(a)} data-action={a.id} disabled={!on && a.disabled} aria-disabled={on || undefined}
          aria-label={a.name ?? a.label} title={a.why ?? a.label} onClick={e => { e.stopPropagation(); if (!on) tap(a, e.currentTarget) }}>
          {a.icon ? <Waits icon={a.icon} on={on} failed={ran === a.id ? refused : false} /> : a.label}
        </button>
      })}
    </div>}
    {/* A keyboard's or VoiceOver's way to the menu a hold opens. Drawn only when focused (hold-row.css). */}
    <button type="button" className="hold-row-a11y visually-hidden" aria-label={`Actions for ${label}`} aria-haspopup="menu" aria-expanded={Boolean(sheet)}
      onClick={e => { e.stopPropagation(); if (row.current) open(below(row.current)) }}><Icon name="more" size={20} /></button>
  </div>
  {sheet && opened && <HoldsLayers.Provider value><Sheet spec={sheet} opening={opened} onClose={() => setOpened(null)} /></HoldsLayers.Provider>}
  </>
}
