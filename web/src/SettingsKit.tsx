// Building blocks for the settings layers: pages, groups, rows, fields, switches,
// radios and confirms, in one look.

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { ApiError, type HubState } from './api.ts'
import { FormError } from './ErrorNote.tsx'
import { Fold } from './Fold.tsx'
import { Icon, type IconName } from './icons.tsx'
import { accentInk } from './accent.ts'
import { cardGrows } from './card-grows.ts'
import { useRowsGlide } from './rows-glide.ts'
import { otherList, useSeenWhole } from './scroll-anchor.ts'
import { scrollerOf } from './scroller.ts'
import { focusNow, openerNow, useBackEntry } from './layers.ts'
import { away } from './gesture.ts'
import { motionAt } from './motion.ts'
import { listen } from './perf.ts'
import { ItemNote, useItemNote } from './item-note.ts'
import { forever } from './notify.ts'
import { store } from './store.ts'
import { cameBack, pagesOpen } from './update-press.ts'
import { leave, weekdayTime } from './text.ts'
import { haptic } from './haptics.ts'
import { useWish } from './wish.ts'
import { PressButton, usePressed } from './PressButton.tsx'
import { below, Sheet, type SheetAt } from './Sheet.tsx'
import { SheetDismiss } from './SheetDismiss.tsx'
import { StateSign, type Standing } from './state-sign.tsx'
import { StopButton } from './StopButton.tsx'
import { Waits } from './WaitRing.tsx'
export { Switch } from './Switch.tsx'

export const message = (e: unknown) => failureText(e)

export function mutedText(until: number | null) {
  if (!until || until <= hubNow()) return null
  return forever(until) ? 'Muted' : `Muted until ${weekdayTime(until)}`
}

export const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`

import { navigationViewer } from './navigation-viewer.ts'
import { canInvite } from './perms.ts'
import { because, failureText } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { modOf } from './shortcut-keys.ts'
import { AS_TYPED } from './keyboard-asks.ts'

// The server the sidebar shows: the one picked last, else the primary.
const guildKey = (state: HubState) => `guild:${navigationViewer(state)}`
const pickedGuild = (state: HubState) => store.guilds().find((g) => g.id === localStorage.getItem(guildKey(state)))
export const currentGuild = (state: HubState) => pickedGuild(state) ?? store.guilds()[0] ?? { ...state.guild, icon: null }
/** The sidebar shows this one without a press of his: a new device opens on some chat's, and another window picks its own.
 *  `first`: only where none was picked. */
export const showsGuild = (state: HubState, id: string, first = false) => { if (!first || !pickedGuild(state)) localStorage.setItem(guildKey(state), id) }
/** Whether an invite opened away from any server (Messages) has its form: it opens in this one. */
export const invitesHere = (state: HubState | null) => state !== null && canInvite(currentGuild(state).id)

/** A page that opens one of its rows as an editor in its place (a role): Back comes back to the list
 *  where he left it, with focus on what opened the editor. The list is drawn again, so its place is the
 *  scroller's offset, and the opener is found again by what it is (layers.ts). `leave(list)` as the
 *  editor opens, `back()` as it goes. */
export function useEditorReturn() {
  const left = useRef<{ top: number; scroller: HTMLElement | null; opener: HTMLElement | null; back?: boolean } | null>(null)
  useLayoutEffect(() => {
    const at = left.current
    if (!at?.back) return
    left.current = null
    if (at.scroller?.isConnected) {
      at.scroller.scrollTop = at.top
      otherList(at.scroller)
    }
    const opener = at.opener && openerNow(at.opener)
    const active = document.activeElement
    if (opener && (!active || active === document.body || !active.isConnected)) opener.focus({ preventScroll: true })
  })
  return {
    leave: (list: HTMLElement | null) => {
      const scroller = list && scrollerOf(list)
      left.current = { top: scroller?.scrollTop ?? 0, scroller, opener: focusNow() }
    },
    back: () => { if (left.current) left.current.back = true },
  }
}

/** A phone's head over the page, which a page of its own within a section (a role) names while it is open. */
export const PageHead = createContext<((title: string | null) => void) | null>(null)

/** Such a page: on a phone the head has its name, and Back leads to the list it came from. */
export function useInnerPage(title: string, back: () => void) {
  const head = useContext(PageHead)
  useLayoutEffect(() => {
    head?.(title)
    return () => head?.(null)
  }, [head, title])
  useBackEntry(head !== null, back)
}

// `stacked`: its groups stay one under the other at every width, where a wide window would
// otherwise flow a page's groups into columns (settings.css).
export function Page({ title, stacked, children }: { title: string; stacked?: boolean; children: ReactNode }) {
  return (
    <>
      <h2 className="settings-title">{title}</h2>
      {stacked ? <div className="settings-stack">{children}</div> : children}
    </>
  )
}

// `action`: the section's own buttons, at the right edge beside its title and note, as Discord
// puts them (never alone on a line under the note). What an answer or a press adds to it or
// takes from it moves what stands below in one short glide. `made`: what a press has made in it, such as a code: then it is seen whole.
export function Group({ title, note, action, made, children }: { title?: string; note?: ReactNode; action?: ReactNode; made?: unknown; children?: ReactNode }) {
  const box = useRef<HTMLElement>(null)
  useLayoutEffect(() => (box.current ? cardGrows(box.current) : undefined), [])
  useRowsGlide(box)
  useSeenWhole(box, made)
  const head = (
    <>
      {title && <h3 className="settings-heading">{title}</h3>}
      {note && <p className="settings-note">{note}</p>}
    </>
  )
  return (
    <section ref={box} className="settings-group">
      {action ? (
        <div className="settings-group-head">
          <div className="settings-group-head-text">{head}</div>
          <div className="settings-actions">{action}</div>
        </div>
      ) : (
        head
      )}
      {children}
    </section>
  )
}

// One setting: what it is on the left, its control on the right.
// Discord's role colour choice: the default (no colour), a custom colour (the system picker, and its
// hex in a field), then Discord's twenty colours in two rows. A click chooses at once. The colours
// are the person's choice, not the theme's.
export const ROLE_COLOURS = ['#1abc9c', '#2ecc71', '#3498db', '#9b59b6', '#e91e63', '#f1c40f', '#e67e22', '#e74c3c', '#95a5a6', '#607d8b', '#11806a', '#1f8b4c', '#206694', '#71368a', '#ad1457', '#c27c0e', '#a84300', '#992d22', '#979c9f', '#546e7a']

// Follow the choice, not the mounted picker. A name and even its bot can
// return during one phone slide, before a render subscriber sees the loss.
type MachineColour = { name: string; id: string }
function watchMachineColour({ name, id }: MachineColour, retire: () => void) {
  const check = (removed?: ReadonlySet<string>) => {
    const state = store.data.state
    if (removed?.has(name) || !state?.hub_owner || state.machine_bots?.[name]?.discord_user_id !== id) retire()
  }
  const snapshot = store.onMachineSnapshot(check)
  const event = store.onEvent(t => { if (t === 'MACHINE_BOTS_UPDATE') check() })
  check()
  return () => { snapshot(); event() }
}

// A picker can be closed and reopened while a save is in flight. Keep writes
// in order for that target, and show its live value again as soon as they settle.
const colourWrites = new Map<string, { done: Promise<boolean>; grantGuild?: string; cancelled?: boolean }>()
export function ColourChoice({ target, label, value: saved, onSave, disabled, grantGuild, machine }: { target: string; label: string; value: string | null; onSave: (color: number | null, current: () => boolean) => Promise<void>; disabled?: boolean; grantGuild?: string; machine?: MachineColour }) {
  const feedback = useFeedback({ latestOnly: true, target: `colour:${target}` })
  const [pending, setPending] = useState<{ colour: string | null } | null>(null)
  const value = pending ? pending.colour : saved
  const [typed, setTyped] = useState<string | null>(null)
  const onChange = (colour: string | null) => {
    setTyped(null)
    const pick = { colour }
    setPending(pick)
    const viewer = store.viewerGuard()
    let retired = false
    const current = () => !retired && viewer()
    const clear = () => setPending(value => value === pick ? null : value)
    const stop = machine && watchMachineColour(machine, () => {
      if (retired) return
      retired = true
      clear()
    })
    const key = JSON.stringify([store.settingsViewer(), target])
    const previous = colourWrites.get(key)
    const done = feedback.run(async () => {
      if (previous) {
        await previous.done
        // A later choice can supersede this one, or its grant can lapse.
        const latest = colourWrites.get(key)
        if (latest?.done !== done || latest.cancelled) return
      }
      if (!current()) return
      try {
        await onSave(colour === null ? null : parseInt(colour.slice(1), 16), current)
      } catch (error) {
        // The hub's refusal still belongs to whoever chose, after a switch.
        if (current() || (!retired && error instanceof ApiError)) throw error
      }
    })
    colourWrites.set(key, { done, grantGuild })
    void done.then(() => {
      if (colourWrites.get(key)?.done === done) colourWrites.delete(key)
      stop?.()
      clear()
    })
  }
  const custom = value !== null && !ROLE_COLOURS.includes(value)
  const field = typed ?? (value ?? '').replace('#', '')
  const take = (text: string) => {
    setTyped(text)
    const clean = text.replace(/[^0-9a-f]/gi, '').toLowerCase()
    if (/^[0-9a-f]{6}$/.test(clean)) onChange(`#${clean}`)
  }
  return (
    <div className="colour-choice" role="group" aria-label={label} aria-busy={!!pending}>
      <div className="colour-big">
        <button type="button" className="colour-swatch default" style={{ color: accentInk('#99aab5') }} disabled={disabled} aria-pressed={value === null} aria-label="Default colour" title="Default" onClick={() => onChange(null)}>
          {value === null && <Icon name="tick" size={20} />}
        </button>
        <label className={`colour-swatch custom${custom ? ' on' : ''}`} style={custom ? { background: value!, color: accentInk(value!) } : undefined} title="Custom colour">
          <input type="color" disabled={disabled} value={value ?? '#99aab5'} aria-label={`${label}: custom`} onChange={(e) => onChange(e.target.value)} />
          {custom ? <Icon name="tick" size={20} /> : <Icon name="pencil" size={14} className="colour-pen" />}
        </label>
      </div>
      <div className="colour-grid">
        {ROLE_COLOURS.map((c) => (
          <button key={c} type="button" className="colour-swatch small" disabled={disabled} style={{ background: c, color: accentInk(c) }} aria-pressed={value === c} aria-label={c} title={c} onClick={() => onChange(c)}>
            {value === c && <Icon name="tick" size={12} />}
          </button>
        ))}
      </div>
      <label className="colour-hex">
        <span>#</span>
        <input {...AS_TYPED} type="text" inputMode="text" maxLength={7} disabled={disabled} value={field} aria-label={`${label}: hex`} onChange={(e) => take(e.target.value)} onBlur={() => setTyped(null)} />
      </label>
      <Feedback text={feedback.text} />
    </div>
  )
}

/** Whether what a row can do fits beside its words: by the width of the page it stands on, whatever the device. Where it does not, a row
 *  has one thing at its right, and what more there is to do stands on the page behind it (Behind). */
export const PageRoom = createContext(true)
export const useRoomy = () => useContext(PageRoom)
/** What the parts of a page hold (useKept), kept by the settings that page is in (Settings.tsx, Shell). */
export class Held {
  values = new Map<string, unknown>()
  /** How far he was in the pages behind its rows (Behind). */
  places = new Map<string, number>()
  /** It is drawn another way just now: what is open in it comes along, and nobody pressed anything. */
  turned = false
  private way = ''
  private told = new Set<() => void>()
  /** How the page is drawn: in a dialog, a window of its own, or a phone's with room or without. */
  get drawn() { return this.way }
  set drawn(way: string) {
    if (way === this.way) return
    this.turned = this.way !== ''
    this.way = way
    setTimeout(() => { this.turned = false })
  }
  hear = (tell: () => void) => { this.told.add(tell); return () => void this.told.delete(tell) }
  put(id: string, value: unknown) { this.values.set(id, value); for (const tell of [...this.told]) tell() }
}
export const PageHolds = createContext<Held | null>(null)
/** As useState, for what he made, typed or opened in a part of a page. A phone laid on its side has the room, and draws such a part
 *  another way, as does a window made narrow or wide: the one that stands there then goes on with it, and so does the first as he
 *  turns it back. One that goes by itself takes it along. `id`: the same in both, and in no other. */
export function useKept<T>(id: string, first: T | (() => T)): [T, (next: SetStateAction<T>) => void] {
  const page = useContext(PageHolds), roomy = useRoomy(), [own] = useState(() => new Held()), held = page ?? own, [began] = useState(first)
  const read = () => (held.values.has(id) ? held.values.get(id) as T : began), value = useSyncExternalStore(held.hear, read)
  useEffect(() => {
    const drawn = held.drawn
    return () => { if (held.drawn === drawn) held.values.delete(id) }
  }, [held, roomy, id])
  return [value, (next) => held.put(id, next instanceof Function ? next(read()) : next)]
}
/** Keeps the place he had, `want`, on a page that is drawn again: it can be shorter still, as a list that is read again on the way in
 *  comes after it. Kept until it is reached or he moves the page himself: a touch, a wheel, a key, or a scroll from anything else, as a
 *  screen reader's. From then on his own scrolls are his place, which `read` hears. */
export function keepPlace(content: HTMLElement, want: number, read: (top: number) => void) {
  const moves = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const
  let keeping = true, set = -1, wide = content.clientWidth
  const place = () => {
    content.scrollTop = want
    set = content.scrollTop
    if (set >= want - 1) stop()
  }
  const growing = new MutationObserver(place)
  const timer = window.setTimeout(() => stop(), 10_000)
  function stop() {
    if (!keeping) return
    keeping = false
    growing.disconnect()
    clearTimeout(timer)
    for (const type of moves) document.removeEventListener(type, stop, true)
  }
  const unlisten = listen(content, 'scroll', () => {
    // With another width it is the layout that changes under him (the phone is turned), not he who scrolls.
    if (content.clientWidth !== wide) return void (wide = content.clientWidth)
    const top = content.scrollTop
    // The keeping's own move, or the browser holding it to a shorter page.
    if (keeping && (Math.abs(top - set) <= 1 || (top >= content.scrollHeight - content.clientHeight - 1 && set >= top))) return
    stop()
    read(top)
  }, { passive: true })
  growing.observe(content, { childList: true, subtree: true })
  for (const type of moves) document.addEventListener(type, stop, true)
  place()
  return () => { stop(); unlisten() }
}
/** Whether the page behind a row is open: after a turn there and back it is there again, as it is after an update that ended this page. */
export function usePageOpen(id: string): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useKept(`page ${id}`, () => cameBack?.pages?.includes(id) === true)
  useEffect(() => {
    if (!open) return
    pagesOpen.add(id)
    return () => void pagesOpen.delete(id)
  }, [open, id])
  return [open, setOpen]
}

type ItemProps = { label: ReactNode; note?: ReactNode; children?: ReactNode; stack?: boolean; /** A bar for what is under way in it (Fold), along its foot. */ foot?: ReactNode; /** How it stands: its sign, before the words. */ state?: Standing; /** A catch he has to know before he goes on, at most one a page: the card's edge (card-edges.css). */ edge?: 'info' | 'warn'
  /** Its picture or sign, before the words. */ lead?: ReactNode; /** Its time, after the name. */ when?: ReactNode; /** What it is set to, or how much of it there is, at its right. */ value?: ReactNode; /** Said of it to who hears the page, where pictures or a bar say it. */ says?: string
  /** Its own page opens at a press anywhere on it: it ends with the arrow, and its words stay on one line. */ opens?: () => void; /** That page is another's, in the browser: it ends with that sign. */ outside?: boolean; /** Its words stay on one line each, though it opens nothing. */ line?: boolean; /** Which one it is, for what looks for it. */ check?: string; own?: Ref<HTMLElement>; /** What it hears besides its press: a hold, a drag (row-order.ts). */ hears?: HTMLAttributes<HTMLElement> }
export function Item({ label, note, children, stack, foot, state, edge, lead, when, value, says, opens, outside, line, check, own, hears }: ItemProps) {
  const id = useId()
  const inner = (
    <>
      {state && <StateSign state={state} />}
      {lead}
      <div className="settings-item-text">
        <div className="settings-label" dir="auto">{opens || line || when ? <><span className="settings-name">{label}</span>{when && <span className="settings-when num">{when}</span>}</> : label}</div>
        {note && <div className="settings-item-note" id={id}>{note}</div>}
      </div>
      {value != null && <span className="settings-value" dir="auto">{value}</span>}
      {children && <div className="settings-item-control"><ItemNote value={note ? id : undefined}>{children}</ItemNote></div>}
      {opens && <Icon name={outside ? 'external' : 'chevron'} size={18} />}
      {foot && <div className="settings-item-foot">{foot}</div>}
    </>
  )
  const of = `settings-item${stack ? ' stack' : ''}${lead ? ' with-lead' : ''}${line || opens ? ' line' : ''}`
  return opens
    ? <button ref={own as Ref<HTMLButtonElement>} type="button" className={`${of} opens`} data-edge={edge} data-check={check} aria-description={says} onClick={opens} {...hears}>{inner}</button>
    : <div ref={own as Ref<HTMLDivElement>} className={of} data-edge={edge} data-check={check} {...hears}>{inner}</div>
}

/** What more there is on a page with the room for it, folded under a line: a press on that opens it there, the next one folds it back. */
export function Unfolds({ label, open, onOpen, children }: { label: ReactNode; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  const id = useId()
  return <>
    <button type="button" className="settings-unfolds" aria-expanded={open} aria-controls={id} onClick={() => onOpen(!open)}><Icon name="down" size={18} />{label}</button>
    <Fold open={open} id={id}>{children}</Fold>
  </>
}

/** Something he can do about a row: a button in it, or a row on the page behind it where there is no room for all. */
export type Does = { label: string; icon: IconName; press: () => unknown; /** Under way already. */ busy?: boolean; /** The one that is meant to be pressed. */ main?: boolean; /** It ends it. */ last?: boolean }
export const DoesButtons = ({ of }: { of: Does[] }) => of.map((one) => one.icon === 'stop' ? <StopButton key={one.label} onClick={() => void one.press()} /> : <PressButton key={one.label} className={`button${one.main ? ' success' : ''}`} busy={one.busy} onPress={one.press}>{one.label}</PressButton>)
/** On its page: what ends it stands on its own, last. */
export const DoesActs = ({ of }: { of: Does[] }) => {
  const act = (one: Does) => <Act key={one.label} icon={one.icon} last={one.last} disabled={one.busy} onPress={one.press}>{one.label}</Act>
  const most = of.filter((one) => !one.last), ends = of.filter((one) => one.last)
  return <>{most.length > 0 && <Group>{most.map(act)}</Group>}{ends.length > 0 && <Group>{ends.map(act)}</Group>}</>
}

/** What the page behind a row is about: its picture, its name, and at most one short line. */
export function Thing({ picture, name, children }: { picture: ReactNode; name: ReactNode; children?: ReactNode }) {
  return <header className="settings-thing">{picture}<h3 dir="auto">{name}</h3>{children && <p>{children}</p>}</header>
}

/** A sign as large as a picture, on a round ground, for what has none of its own. */
export const ThingSign = ({ name, colour }: { name: IconName; /** It has one of its own. */ colour?: string }) => <span className="settings-thing-sign" style={colour ? { color: colour } : undefined}><Icon name={name} size={34} /></span>

/** What can be done with it, a row: a white sign and its word. `last`: it ends or removes it, so it stands on its own, in red. */
export function Act({ icon, children, onPress, last, opens, disabled, waits }: { icon: IconName; children: ReactNode; onPress: () => unknown; last?: boolean; /** To a page of its own. */ opens?: boolean; disabled?: boolean; /** What it led to is under way: a picture he chose. */ waits?: { on: boolean; failed: boolean | null } }) {
  const own = usePressed(), { on, failed } = waits ?? own, { press } = own
  return (
    <button type="button" className={`settings-item with-lead line opens act${last ? ' red' : ''}`} disabled={!on && disabled} aria-disabled={on || undefined} onClick={() => void press(onPress)}>
      <Icon name={icon} size={26} />
      <span className="settings-item-text"><span className="settings-label"><Waits on={on} failed={failed}>{children}</Waits></span></span>
      {opens && <Icon name="chevron" size={18} />}
    </button>
  )
}

/** Where the pages behind rows are pushed in: over their section, as the section is over the list (Settings.tsx). */
export const BehindAt = createContext<HTMLElement | null>(null)
/** How each is taken off by a finger, which has already moved it to where Back would leave it. */
const taken = new WeakMap<Element, () => void>()
export const takeBehind = (page: Element) => taken.get(page)?.()
/** The page behind a row. What it lies over keeps its place, and gives way beneath it; Back takes it off again. */
export function Behind({ title, of, root, onBack, children }: { title: string; /** Which one it is about, where he can open another while the phone lies on its side. */ of?: string; /** Settings opened on it: it comes with the page it lies over, not after it. */ root?: boolean; onBack: () => void; children: ReactNode }) {
  const at = useContext(BehindAt), held = useContext(PageHolds), which = `${title} ${of ?? ''}`
  // He had it open before: the page before this one ended for an update, or the phone was turned and turned back. It stands there again
  // at once, where he was in it.
  const [again] = useState(() => cameBack?.read ?? (held?.turned ? held.places.get(which) ?? 0 : null)), [came] = useState(root || again !== null)
  const page = useRef<HTMLDivElement>(null)
  // What its own rows have behind them comes after it, also as both come at once (a phone turned back): over it, and one step further.
  const [there, setThere] = useState(false)
  useLayoutEffect(() => setThere(at !== null), [at])
  const uncover = useRef((_still: boolean) => {})
  const swiped = useRef(false)
  const entry = useBackEntry(at !== null, () => {
    uncover.current(swiped.current)
    if (swiped.current) return onBack()
    leave(page.current, onBack, motionAt(page.current!, '--page', '--page-ease').ms, true)
  })
  useLayoutEffect(() => {
    const own = page.current
    const beneath = own && (own.previousElementSibling ?? at!.parentElement!.querySelector(':scope > .settings-push.page')) as HTMLElement | null
    if (!beneath) return
    const opener = focusNow()
    const release = away(beneath)
    let over = false
    uncover.current = (still) => {
      if (over) return
      over = true
      beneath.dataset['uncovered'] = still ? 'still' : ''
      release()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
    own.querySelector('button')?.focus({ preventScroll: true })
    const drawn = held?.drawn, read = (top: number) => held?.places.set(which, top)
    read(again ?? 0)
    const left = keepPlace(own.querySelector<HTMLElement>('.settings-content')!, again ?? 0, read)
    taken.set(own, () => { swiped.current = true; entry.back() })
    return () => {
      left()
      if (held?.drawn === drawn) held?.places.delete(which)
      uncover.current(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at])
  return at && createPortal(
    <div ref={page} className={`settings-push page behind${came ? ' root' : ''}`}>
      <header className="settings-phone-head">
        <SheetDismiss mode="pushed" onClick={entry.back} label="Back" />
        <h1 dir="auto">{title}</h1>
        <span />
      </header>
      <div className="settings-content"><PageHead.Provider value={null}><BehindAt.Provider value={there ? at : null}>{children}</BehindAt.Provider></PageHead.Provider></div>
    </div>,
    at,
  )
}

export function Feedback({ text }: { text: Said | null }) {
  // The status is on the page before its words: one that comes with them is often not read out.
  return (
    <>
      <div className="settings-said" role="status">{text?.ok && <p className={text.heard ? 'visually-hidden' : 'settings-feedback'}>{text.text}</p>}</div>
      {text && !text.ok && <FormError>{text.text}</FormError>}
    </>
  )
}

// A choice saved at once (a switch, a colour, a select) can be refused after
// its page has closed, or while another account or server is open. Keep a
// refusal for the person who made it, on the same target, until they open it.
// Only the hub's own refusal says the change was not made; a later local check
// or a server error leaves the outcome open, so neither is parked as unsaved.
// Each refusal is kept, unless the target is a single choice (`latestOnly`) made again since: an
// older choice's answer says nothing about the newer one, whichever opening of the page it came from.
const EARLIER = 'An earlier change was not saved.'
const parkedRefusals = new Map<string, string[]>()
const newest = new Map<string, number>()
type Said = { ok: boolean; text: string; /** Said to a screen reader only. */ heard?: boolean }
const alsoRefused = (was: Said | null, text: string): Said =>
  !was || was.ok ? { ok: false, text } : was.text.split('\n').includes(text) ? was : { ok: false, text: `${was.text}\n${text}` }
const parkedWatchers = new Set<() => void>()
export function useFeedback({ latestOnly = false, target }: { latestOnly?: boolean; target?: string } = {}) {
  // Each message carries the account and target it is about: the page may be on another by the time
  // it comes (or while it is still shown), and it is never that one's.
  const key = JSON.stringify([store.settingsViewer(), target ?? null])
  const [shown, setShown] = useState<(Said & { of: string }) | null>(null)
  const text = shown?.of === key ? shown : null
  // What this page shows now: nothing once it closed, else its account and target.
  const showing = useRef<string | null>(key)
  useEffect(() => {
    showing.current = key
    return () => { showing.current = null }
  }, [key])
  const say = (of: string, next: (was: Said | null) => Said | null) => setShown(was => {
    if (of !== showing.current) return was
    const said = next(was?.of === of ? was : null)
    return said && { ...said, of }
  })
  // For a single choice an older response must not label its replacement.
  const latest = useRef(0)
  // A page open on the target, now or later, shows the refusal once.
  useEffect(() => {
    if (!target) return
    const take = () => {
      const parked = parkedRefusals.get(key)
      if (!parked) return
      parkedRefusals.delete(key)
      say(key, was => parked.reduce((said, why) => alsoRefused(said, `${EARLIER} ${why}`), was))
    }
    take()
    parkedWatchers.add(take)
    return () => void parkedWatchers.delete(take)
  }, [key])
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    const request = ++latest.current
    const viewer = store.settingsViewer()
    const asked = JSON.stringify([viewer, target ?? null])
    const turn = (newest.get(asked) ?? 0) + 1
    if (target) newest.set(asked, turn)
    if (latestOnly) parkedRefusals.delete(asked)
    const replaced = () => latestOnly && !!target && newest.get(asked) !== turn
    say(asked, () => null)
    try {
      await fn()
      // What was saved does not hide what another change was refused.
      if (done && (!latestOnly || request === latest.current)) say(asked, was => !latestOnly && was && !was.ok ? was : { ok: true, text: done })
      return true
    } catch (e) {
      // With what was not done named (writes.ts notDoneFor), the hub's own is the cause.
      const named = e instanceof Error && e.cause instanceof ApiError, hub = named ? e.cause : e
      const refused = hub instanceof ApiError && hub.status >= 400 && hub.status < 500
      if (target && (showing.current !== asked || viewer !== store.settingsViewer())) {
        if (!replaced() && refused) {
          parkedRefusals.set(asked, [...(parkedRefusals.get(asked) ?? []), message(hub)])
          for (const take of [...parkedWatchers]) take()
        }
      } else if (showing.current === null) {
        // No page of its own to come back to: said where he is now.
        if (refused && viewer === store.settingsViewer() && (!latestOnly || request === latest.current)) store.fail(named ? message(e) : because(EARLIER, e))
      } else if (!latestOnly) say(asked, was => alsoRefused(was, message(e)))
      else if (request === latest.current && !replaced()) say(asked, () => ({ ok: false, text: message(e) }))
      return false
    }
  }
  const set = (value: Said | null) => {
    if (latestOnly) latest.current++
    say(key, () => value)
  }
  return { text, run, set }
}

// With `onClear` the group may be left empty: picking the picked option again clears it.
// `off` on an option: why this one cannot be picked here. It stands in place of its note, and the option still takes the focus.
export function Radios<T extends string>({ name, label, value: kept, options, onChange, onClear, disabled, saving, sure }: { name: string; label: string; value: T | null; options: Array<{ id: T; label: string; /** The sign it carries elsewhere, before its label. */ icon?: IconName; note?: string; swatch?: string; off?: string | null; /** A button of its own at the row's end. */ action?: ReactNode }>; onChange?: (id: T) => unknown; onClear?: () => void; disabled?: boolean; saving?: boolean; /** As the switch's. */ sure?: boolean }) {
  const { value: wish, held, pressed, choose } = useWish<T | null>(kept, onChange && ((id) => onChange(id!)), saving), value = sure ? kept : wish
  return (
    <div className="settings-radios" role="radiogroup" aria-label={label} aria-describedby={useItemNote()}>
      {options.map((o) => (
        <label key={o.id} className={`settings-radio${value === o.id ? ' on' : ''}${disabled ? ' disabled' : o.off ? ' disabled off' : ''}`} data-saving={held ? (sure && pressed ? 'sure' : true) : undefined}>
          <input type="radio" name={name} value={o.id} checked={value === o.id} disabled={disabled} aria-label={o.action ? o.label : undefined} aria-disabled={held || Boolean(o.off) || undefined} onChange={() => { if (held || o.off) return; haptic('selection'); choose(o.id) }} onClick={() => !held && value === o.id && onClear?.()} onKeyDown={(e) => e.key === ' ' && value === o.id && onClear && (e.preventDefault(), onClear())} />
          <i className="settings-dot" aria-hidden="true" />
          {o.swatch && <i className="settings-swatch" style={{ background: o.swatch }} aria-hidden="true" />}
          <span className="settings-radio-text">
            <span>{o.icon && <Icon name={o.icon} size={20} />}{o.label}</span>
            {(o.off || o.note) && <small>{o.off || o.note}</small>}
          </span>
          {o.action}
        </label>
      ))}
    </div>
  )
}

// Discord's marked slider: it stops only on the marks, each labelled above its tick.
export function Slider({ label, value, stops, unit = 'px', onChange }: { label: string; value: number; stops: readonly number[]; unit?: string; onChange: (value: number) => void }) {
  const min = stops[0]!
  const max = stops[stops.length - 1]!
  // The thumb's centre runs 8px in from each end, so marks sit on the same line.
  const at = (v: number) => `calc(8px + (100% - 16px) * ${(v - min) / (max - min)})`
  const nearest = (raw: number) => stops.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a))
  // Arrow keys move one mark; a click or drag lands on the nearest.
  const onKey = (e: React.KeyboardEvent) => {
    const i = stops.indexOf(value)
    const to = ({ ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, Home: 0, End: stops.length - 1 } as Record<string, number>)[e.key]
    if (to === undefined) return
    e.preventDefault()
    const next = stops[Math.max(0, Math.min(stops.length - 1, to))]!
    if (next !== value) onChange(next)
  }
  return (
    <div className="settings-slider" style={{ '--fill': (value - min) / (max - min) } as CSSProperties}>
      {stops.map((s) => (
        <span key={s} className={`settings-slider-mark${s === value ? ' on' : ''}`} style={{ left: at(s) }} aria-hidden="true">
          <span>
            {s}
            <span className="settings-slider-unit">{unit}</span>
          </span>
        </span>
      ))}
      <input type="range" min={min} max={max} step={1} value={value} aria-label={label} aria-describedby={useItemNote()} aria-valuetext={`${value}${unit}`} onKeyDown={onKey} onChange={(e) => { const to = nearest(Number(e.target.value)); if (to !== value) { haptic('selection'); onChange(to) } }} />
    </div>
  )
}

// A text value with its own Save: Enter saves, Esc-free (Esc closes settings).
// A second editor can replace a parked draft only after its own save is
// confirmed. Keep the draft's identity across remounts, even for equal text.
type TextDraft = { value: string }
const interruptedFields = new Map<string, TextDraft>()
type TextProps = { label: string; note?: ReactNode; /** Of a phone's keyboard (keyboard-asks.ts). */ asks?: InputHTMLAttributes<HTMLInputElement> | undefined; value: string; max: number; placeholder?: string; allowEmpty?: boolean; multiline?: boolean; /** Several lines, with what is left of `max` in the corner, as Discord's Bio. */ counted?: boolean; disabled?: boolean; onSave: (value: string) => Promise<unknown>; onSaved?: () => void; target?: string; grantGuild?: string; saveMode?: 'recover' | 'explicit'; latestOnly?: boolean; /** Settings was opened to write in it: it has the cursor, one time. */ first?: { current: boolean } }
type TextWrites = {
  pending: string | null
  queued: { value: string; save: TextProps['onSave']; grantGuild?: string; replaces?: TextDraft } | null
  listeners: Set<(accepted: string | null, error: string | null, replaces?: TextDraft) => void>
}
// Both editors of a target share submitted writes. An explicit editor's
// unsubmitted text stays local, so Cancel cannot consume a recovered draft.
const activeFields = new Map<string, TextWrites>()
// A phone slide can defer rendering past an entire access check. Read the
// new pending set synchronously after the store applies each event. Closed
// editors keep their interrupted draft, but cannot replay it on regrant.
let lastAccessCheck = store.data.pendingAccess
store.onEvent(() => {
  const checking = store.data.pendingAccess
  if (checking === lastAccessCheck) return
  lastAccessCheck = checking
  if (!checking) return
  const affected = (guild?: string) => guild && (checking.has(guild) || checking.has('*'))
  // Keep the promise chain so a fresh choice still waits for the in-flight
  // request. Only a choice waiting to dispatch checks the cancellation.
  for (const choice of colourWrites.values()) {
    if (affected(choice.grantGuild)) choice.cancelled = true
  }
  for (const writes of activeFields.values()) {
    if (!affected(writes.queued?.grantGuild)) continue
    writes.queued = null
    for (const update of writes.listeners) update(null, 'Access changed. Check this edit again.')
  }
})
store.onViewerChange(() => {
  // A hub ownership change can leave the same channel editor mounted.
  // Release it for an explicit save under the new grant.
  for (const writes of activeFields.values()) {
    writes.pending = writes.queued = null
    for (const update of writes.listeners) update(null, 'Access changed. Check this edit again.')
  }
  activeFields.clear()
})
export function TextSetting(props: TextProps) {
  const viewer = store.settingsViewer()
  const field = JSON.stringify([viewer, props.target, props.label])
  return <TextEditor key={field} {...props} viewer={viewer} field={field} />
}

function TextEditor({ label, note, asks, value, max, placeholder, allowEmpty, multiline, counted, disabled, onSave, onSaved, saveMode, latestOnly, first, grantGuild, viewer, field }: TextProps & { viewer: string; field: string }) {
  const recover = saveMode === 'recover'
  const explicit = saveMode === 'explicit'
  const current = store.viewerGuard()
  const [writes] = useState<TextWrites>(() => {
    const active = saveMode && activeFields.get(field)
    return active || { pending: null, queued: null, listeners: new Set() }
  })
  const [edit, setDraft] = useKept<TextDraft | null>(`text ${field}`, () => {
    if (explicit) return null
    const active = writes.queued?.value ?? writes.pending
    return interruptedFields.get(field) ?? (active === null ? null : { value: active })
  })
  const draft = edit?.value ?? value
  const retry = useRef(recover && interruptedFields.has(field))
  const edited = useRef(explicit)
  const [pending, setPending] = useState(writes.pending)
  const feedback = useFeedback()
  useLayoutEffect(() => {
    if (disabled) writes.queued = null
  }, [disabled, writes])
  useLayoutEffect(() => {
    const update = (accepted: string | null, error: string | null, replaces?: TextDraft) => {
      setPending(writes.pending)
      // The account may already have reopened with the earlier draft. A
      // refusal belongs to the list editor, not to that recovered edit.
      if (recover && replaces) {
        if (accepted !== null) setDraft(current => current === replaces ? null : current)
        return
      }
      if (error !== null && (recover || (explicit && !edited.current))) retry.current = true
      // A late reply still settles the request. It cannot label or replace
      // newer typing, even when the trimmed strings happen to match.
      if (edited.current) return
      // Seen by its Save button going; a screen reader has to be told.
      feedback.set(error !== null ? { ok: false, text: error } : accepted !== null && writes.pending === null ? { ok: true, text: 'Saved', heard: true } : null)
      if (accepted !== null && writes.pending === null) {
        retry.current = false
        setDraft(current => current?.value.trim() === accepted ? null : current)
        onSaved?.()
      }
    }
    writes.listeners.add(update)
    return () => { writes.listeners.delete(update) }
  }, [writes, recover, explicit, onSaved])
  const id = useRef(`settings-${Math.random().toString(36).slice(2)}`).current
  useLayoutEffect(() => {
    if (!first?.current) return
    first.current = false
    document.getElementById(id)?.focus({ preventScroll: true })
  }, [])
  // An event with the same name cannot substitute for a rejected receipt.
  const unconfirmed = latestOnly && retry.current && pending === null
  const changed = edit !== null && (unconfirmed || draft.trim() !== (pending ?? value.trim()))
  const valid = allowEmpty || draft.trim().length > 0
  const save = async (automatic = false) => {
    if (automatic && (saveMode === 'explicit' || retry.current)) return
    if (!current() || viewer !== store.settingsViewer()) {
      writes.queued = null
      if (!explicit && edit !== null && draft !== value) interruptedFields.set(field, edit)
      return
    }
    if (disabled || !valid || edit === null) return
    edited.current = false
    const next = draft.trim()
    const replaces = explicit ? interruptedFields.get(field) : undefined
    // Blur, Enter and unmount can all request the same save. Serialise distinct
    // edits so an older response cannot overwrite the next one, even on close.
    if (writes.pending !== null) {
      writes.queued = next === writes.pending ? null : { value: next, save: onSave, grantGuild, replaces }
      return
    }
    if (next === value.trim() && !unconfirmed) {
      setDraft(null)
      return
    }
    if (saveMode) activeFields.set(field, writes)
    let request: TextWrites['queued'] = { value: next, save: onSave, replaces }
    writes.pending = next
    for (const update of writes.listeners) update(null, null)
    while (request) {
      const submitted = request.value
      let error: string | null = null
      try {
        await request.save(submitted)
      } catch (e) {
        error = message(e)
      }
      if (!current() || viewer !== store.settingsViewer()) {
        // A new owner may already have started another save in this editor.
        if (saveMode) return
        writes.queued = null
      }
      const parked = interruptedFields.get(field)
      const prior = request.replaces
      if (saveMode && error === null && (prior ? parked === prior : parked?.value.trim() === submitted)) interruptedFields.delete(field)
      request = writes.queued
      writes.queued = null
      writes.pending = request?.value ?? null
      for (const update of writes.listeners) update(error === null ? submitted : null, request ? null : error, prior)
    }
    if (activeFields.get(field) === writes) activeFields.delete(field)
  }
  // A typed change is kept when the field is left (Tab, a click elsewhere, Esc closing
  // settings), not only by Save or Enter: nothing typed is thrown away without a word.
  const onBlur = (e: React.FocusEvent) => {
    if ((e.relatedTarget as HTMLElement | null)?.dataset['save'] !== id) void save(true)
  }
  // Settings closing (Esc, the close button) unmounts the field before it blurs: keep the
  // last typed value then too.
  const latest = useRef(() => {})
  latest.current = () => {
    if (recover && edit !== null && (draft !== value || writes.pending !== null || unconfirmed)) interruptedFields.set(field, edit)
    void save(true)
  }
  useEffect(() => {
    if (!explicit) interruptedFields.delete(field)
    return () => { void latest.current() }
  }, [])
  const onChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (latestOnly) {
      edited.current = true
      feedback.set(null)
    }
    retry.current = false
    setDraft({ value: e.target.value })
  }
  const props = { id, 'aria-describedby': note ? `${id}-note` : undefined, value: draft, maxLength: max, placeholder, disabled, className: 'settings-input', onBlur, onChange }
  return (
    <div className="settings-field">
      <label className="settings-label" htmlFor={id}>
        {label}
      </label>
      {note && <div className="settings-item-note" id={`${id}-note`}>{note}</div>}
      <div className="settings-field-row">
        {multiline ? (
          <textarea dir="auto" {...props} rows={3} onKeyDown={(e) => ((e.key === 'Enter' && modOf(e)) || e.key === 'Escape') && void save(e.key === 'Escape')} />
        ) : counted ? (
          <span className="settings-counted">
            <textarea {...props} dir="auto" rows={5} onKeyDown={(e) => ((e.key === 'Enter' && modOf(e)) || e.key === 'Escape') && void save(e.key === 'Escape')} />
            <span className="settings-left" aria-label={`${max - draft.length} characters left`}>{max - draft.length}</span>
          </span>
        ) : (
          <input dir="auto" {...asks} enterKeyHint="done" {...props} onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && void save(e.key === 'Escape')} />
        )}
        {(changed || pending !== null) && (
          <button className="button success" data-save={id} disabled={!valid || disabled} onClick={() => void save()}>
            <Waits on={pending !== null && !changed} failed={feedback.text?.ok === false}>Save</Waits>
          </button>
        )}
      </div>
      <Feedback text={feedback.text} />
    </div>
  )
}

export const IMAGE_LIMIT = 4 * 1024 * 1024
export const IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp'
/** A picture he can change, as the pencil on it says. What can be done with it is a small menu where the page has room, else the page
 *  behind it. */
export function PictureEdit({ children, name, word, has, said, disabled, onPick, onRemove }: { children: ReactNode; /** Whose it is. */ name: string; word: 'Avatar' | 'Icon'; /** There is one to remove. */ has: boolean; said: Said | null; disabled?: boolean; onPick: (file: File) => unknown; onRemove: () => unknown }) {
  const roomy = useRoomy(), input = useRef<HTMLInputElement>(null)
  const { on, failed, press } = usePressed()
  const [menu, setMenu] = useState<SheetAt | null>(null), [behind, setBehind] = useState(false)
  const pick = () => input.current?.click()
  return (
    <>
      <button type="button" className="settings-picture" aria-label={`Change ${word}`} aria-haspopup={roomy ? 'menu' : undefined} disabled={!on && disabled} aria-disabled={on || undefined} onClick={(e) => { if (!on) roomy ? setMenu(below(e.currentTarget, 'start')) : setBehind(true) }}>
        {children}
        <span className="settings-picture-pen"><Waits on={on} failed={failed}><Icon name="pencil" size={16} /></Waits></span>
      </button>
      {menu && roomy && !disabled && <Sheet opening={menu} onClose={() => setMenu(null)} spec={{ at: menu, title: word, groups: [[
        { label: `Change ${word}`, icon: 'image', duringTap: true, run: pick },
        ...(has ? [{ label: `Remove ${word}`, icon: 'trash' as const, red: true, run: () => void press(onRemove) }] : []),
      ]] }} />}
      {behind && !roomy && (
        <Behind title="Picture" onBack={() => setBehind(false)}>
          <Thing picture={children} name={name} />
          <Group><Act icon="image" disabled={disabled} waits={{ on, failed }} onPress={pick}>Choose a picture</Act></Group>
          <Feedback text={said} />
          {has && <Group><Act last icon="trash" disabled={disabled || on} onPress={onRemove}>Remove</Act></Group>}
        </Behind>
      )}
      <input ref={input} type="file" accept={IMAGE_TYPES} hidden onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void press(() => onPick(file))
      }} />
    </>
  )
}
