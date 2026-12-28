// Side panels beside the thread (docked on desktop, full screen on phones):
// message search and a channel's pins. Plus the mentions inbox view.

import { lasted } from './expected.ts'
import { keptTab, useKeepTab } from './tab-memory.ts'
import { useFirstRows } from './late-rows.ts'
import { keepFrom, keepPlace, placeFor, restorePlace, takePlace, usePlaceBack, type ListPlace } from './list-place.ts'
import { BotTag, GuestTag } from './BotTag.tsx'
import { usePins, usePinNews } from './pin-news.ts'
import { isMac } from './columns.ts'
import { extensions } from './extensions.tsx'
import { acknowledge, needAt, useInboxAlerts, type Need } from './inbox-alerts.ts'
import { formAsks, formDid, formThread } from './open-forms.ts'
import type { OpenForm } from '../../src/form-types.ts'
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { cancellingSchedule, staysWhenRead, useScheduledCancellation, useScheduledEdits, type ScheduledWords } from './scheduled-cancel.ts'
import { EditBox } from './EditBox.tsx'
import { anchorScroll } from './scroll-anchor.ts'
import { cardGrows } from './card-grows.ts'
import { useRowsGlide } from './rows-glide.ts'
import { below, measured, nameMenu, sessionActions, Sheet, useLayerPress, usePress, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { goes } from './gesture.ts'
import { pullsAway } from './sheet-move.ts'
import { goesFromHere, takenOff } from './taken-off.ts'
import { HoldRow, type RowAction } from './HoldRow.tsx'
import { copyItem, justText, TextRow, wholeWords, wordsIn, wordsOf, type Says } from './copy-menu.tsx'
import { focusHome, liveRows, placeOnly, rowControl } from './live-rows.ts'
import { StillRows } from './StillRows.tsx'
import { profileSheet, userMenu, type ProfileOf } from './Profile.tsx'
import { liveCustom, ownStatus, STATUS_TEXT } from './Status.tsx'
import { startAuthentication } from '@simplewebauthn/browser'
import { type MachineSummary, api, ApiError, call, type Bookmark, type Channel, type CodeWays, type Presence, type PresenceStatus, type HubRequest, type HubState, type Reminder, type Schedule, type FoundChannel, type LinkKind, type Mention, type Message, type SearchResult, type SessionLink, type SessionSummary } from './api.ts'
import { AuthorAvatar, Avatar, GuildPicture, StatusDot } from './Avatar.tsx'
import { PanelNotice } from './notices.tsx'
import { useOffer } from './offer.ts'
import { usePreviewedMessage } from './Notice.tsx'
import { Icon, type IconName } from './icons.tsx'
import { SheetDismiss, SheetWayOut } from './SheetDismiss.tsx'
import { focusWhenBack, MentionNotification, NotificationItem, Previewed, readOrNot } from './Notifications.tsx'
import { focusBack, focusNow, holdAround, keepTab, leadsAway, marked, openerNow, pressesKept, underShields, useBackEntry, useLayer, useFocusKept } from './layers.ts'
import { Dialog } from './Dialog.tsx'
import { fitX } from './place.ts'
import { useLineGlide } from './line-glide.ts'
import { AgentCards } from './AgentCards.tsx'
import { E } from './emoji.tsx'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { Attachments, Embeds } from './Media.tsx'
import { mayShare } from './guests/guests.ts'
import { awayState } from './computer-away.ts'
import { STATE_WORDS, type StateWord } from './state-words.ts'
import { agentIn, authorName, type ListedChats, DM_GUILD, dmName, grantGuard, grantOf, isDm, machineOf, mentionsUser, nameOfChannel, nameOfUser, nameVersion, placeName, readable, rolesHere, sameShown, sameThing, shownAuthor, snowflakeGt, store, useGrant, useLast, useLasts, useLifecycle, useLinkedSessions, useMachineName, useMessageCount, usePresences, useSearchState, useStore, useTyping } from './store.ts'
import { because, couldNotRead, failureText } from './failure.ts'
import { runWords } from '../../src/run-words.ts'
import { MENTIONS_AT_MOST } from '../../src/mention-limit.ts'
import { onBack, orNotDone, useAwaySaid } from './hub-away.ts'
import { LIFECYCLE_NOTE, LIFECYCLE_TEXT, matchesTitle } from './thread-names.ts'
import { cronLabel, isDue, remindSaid, remindTime, remindSheet, timesSheet } from './remind.ts'
import { authorColor, machineBotId, messageAuthorColor, nameColor, ownerOf, peopleIn, rolesOf } from './scope.ts'
import { can, canInvite, P } from './perms.ts'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { useUnreadFailed, useUnreadLines } from './unread-lines.ts'
import { CountBadge } from './CountBadge.tsx'
import { permissionWords } from '../../src/permission-ask.ts'
import { useStable } from './stable.ts'
import { ageIn, askWords, clock, saidIn, dateTime, dayLine, dayMonth, dayYear, lineOf, messageWords, plain, relative, sessionLine, stampWords, summary, useTimeFormat } from './text.ts'
import { displayText } from '../../src/hidden-words.ts'
import { approveInApp, native } from './native.ts'
import { ConfirmElsewhere, useConfirmers } from './elsewhere.tsx'
import { approvalError } from './login.ts'
import { CodeCard } from './SettingsPeople.tsx'
import { goingShield, pageDrawn, pageLeaves, pageRests, pageSlide } from './nav-slide.ts'
import { readFleetAgain, useFleetFailed } from './fleet.ts'
import { STYLE } from './Overview.tsx'
import { elapsedRun } from './run-clock.ts'
import { useMessageAge, useRunAge } from './message-age.ts'
import { lifeOf, placedAs, shownState } from './background.ts'
import { Said } from './Unheard.tsx'
import { isUnheard, unheardWords, workedLast } from './unheard.ts'
import { ALL_MARKS, markBit, ThreadFilter, useThreadFilter } from './ThreadFilter.tsx'
import { isPhone, PHONE, useDesktop, useMediaQuery, useTablet, WIDE } from './viewport.ts'
import { cadence } from './schedule-words.ts'
import { keyOf, writes } from './shortcut-keys.ts'
import { allLines, clearPlan, DENSITIES, firstLine, isError, isOld, mentionsOf, needsYou, OLD_DAYS, showing, splitNeeds, type Density, type Fold, type Group } from './mention-fold.ts'
import { queuedOf, sleepOf } from './busy-contract.ts'
import { failureLine, waitsToRetry } from './retrying.ts'
import { bellSheet, effective } from './notify.ts'
import { agentless } from './ConnectComputer.tsx'
import { Empty } from './Empty.tsx'
import { Outline, Unread } from './LoadingRows.tsx'
import { HeadUnread, Outlines, type OutlineOf } from './Outlines.tsx'
import { known, refused } from './known.ts'
import { readItem, W } from './menu-words.ts'
import { haptic } from './haptics.ts'
import { pressControl } from './press.ts'
import { PressesWaiting } from './Waits.tsx'
import { FormError } from './ErrorNote.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { ANSWER_AFTER, Waits } from './WaitRing.tsx'
import { Tally, Wakes } from './Tally.tsx'
import { PressButton, usePressed } from './PressButton.tsx'
import { useTip } from './tips.tsx'
import { fits } from './window-fits.ts'
import { cutTo, firstSign } from '../../src/signs.ts'
import { directionOf, inSentence, sideBySide } from './direction.ts'

export type Jump = (channelId: string, messageId: string) => void

export function when(iso: string) {
  const date = new Date(iso)
  const today = new Date().toDateString() === date.toDateString()
  return today ? clock(date) : date.getFullYear() === new Date().getFullYear() ? dayMonth(date) : dayYear(date)
}

// "#project › session" for a result's channel.

export function useWhere() {
  const state = useStore((d) => d.state)
  return (found: FoundChannel) => {
    // A found or saved message carries the name its chat had then.
    const channel = store.channel(found.id) ?? found
    const parent = channel.parent_id ? state?.channels.find((c) => c.id === channel.parent_id) : undefined
    const name = plain(channel.name ?? '')
    return parent && parent.type !== 4 ? sideBySide([`#${parent.name}`, name], ' › ') : `#${name}`
  }
}

// Server snippets mark hits with **…**; shown as highlights, everything else as text.
// Mentions arrive as ids (<@id>, <#id>) and read as the names the chat shows.
export function Snippet({ text, source, userName, channelName }: { text: string; source: string; userName: (id: string) => string | null; channelName: (id: string) => string | null }) {
  // Older hubs stripped backticks even around examples. Recover their
  // literal ranges only when the masked source matches the hit exactly.
  const marked = displayText(text)
  const parts: string[] = []
  let start = 0
  // Consume escapes before testing for a delimiter. A literal star can
  // touch the opening or closing ** of a hit inside code.
  for (const m of marked.matchAll(/\\(?:_|[^\w\s])|\*\*/gu)) {
    if (m[0] !== '**') continue
    parts.push(marked.slice(start, m.index))
    start = m.index + 2
  }
  parts.push(marked.slice(start))
  const literal = new Set<number>()
  if (source.includes('`') && text.includes('<')) {
    const raw = displayText(source).replace(/\*\*|__|~~/g, '')
    const bare = raw.replace(/`+/g, '')
    if (bare === parts.join('')) {
      let at = 0
      for (const piece of raw.split(/(\\(?:_|[^\w\s])|```[\s\S]*?```|``[^`]*``|`[^`]*`)/gu)) {
        const value = piece.replace(/`+/g, '')
        if (piece.startsWith('`')) for (const m of value.matchAll(/</g)) literal.add(at + m.index)
        at += value.length
      }
    }
  }
  // Consume escapes and references in one pass. Names are display text,
  // never another chance to find a tag or introduce a highlight.
  let offset = 0
  const render = (part: string, i: number) => {
    const value = part.replace(/\\([^\w\s]|_)|<@!?(\d+)>|<#(\d+)>|<@&\d+>|<a?:(\w+):\d+>|<t:(-?\d+)(?::[tTdDfFR])?>|^#{1,6}\s+|^>\s?|^-#\s+|[*_~`]/gmu,
      (tag, escaped, user, channel, emoji, seconds, index) => {
        if (escaped) return escaped
        if (literal.has(offset + index)) return tag
        if (user) return `@${userName(user) ?? 'someone'}`
        if (channel) return `#${channelName(channel) ?? 'channel'}`
        if (emoji) return `:${emoji}:`
        if (seconds) return stampWords(tag, seconds)
        if (tag.startsWith('<@&')) return '@role'
        return i % 2 ? tag : ''
      })
    offset += part.length
    return i % 2 ? <mark key={i}>{value}</mark> : value
  }
  return (
    <span className="snippet" dir="auto">
      {parts.map(render)}
    </span>
  )
}

const useDesk = () => useMediaQuery(WIDE)

// How a panel is presented, one rule for every panel (PanelFrame):
// - a phone: a page pushed in from the side, or a sheet risen from the foot (`sheet`, Agents, Machines);
// - an iPad, as Discord's iPad app presents there: a panel that is a whole page on it (`whole`: the
//   channel and thread page, Notifications) is the phone's page over the whole window, with its Back;
//   else a popover hung from the button that opened it while that button is on the screen (Agents and
//   Machines from the user bar), else a form sheet, a card in the middle of the dimmed app (Search,
//   Threads from a channel's menu). Settings keeps its own (Settings.tsx Shell: the whole page with its
//   ringed close);
// - a computer: a popout hung from its trigger, else a column beside the chat.
export type PanelForm = 'page' | 'sheet' | 'popover' | 'form' | 'column'
export function panelForm(at: { phone: boolean; tablet: boolean; hung: boolean; sheet: boolean; whole?: boolean }): PanelForm {
  if (at.phone) return at.sheet ? 'sheet' : 'page'
  if (at.tablet && at.whole) return 'page'
  if (at.hung) return 'popover'
  return at.tablet ? 'form' : 'column'
}

// Discord's popout on desktop: it hangs from its trigger, right edge on the trigger's right edge,
// under the header; a trigger low on the screen (the inbox bell) opens it upward from the user
// panel's left edge. Height follows the content; a click outside closes it. On an iPad a trigger
// that is not on the screen (Threads from a channel's menu) leaves nothing to hang from: no popout.
function usePopout(anchor: string | undefined, box: React.RefObject<HTMLElement | null>, onClose: () => void) {
  const desk = useDesk()
  const tablet = useTablet()
  const trigger = () => (anchor ? [...document.querySelectorAll<HTMLElement>(anchor)].find((el) => !el.closest('.side-panel') && el.getBoundingClientRect().width > 0) : undefined)
  const [shown, setShown] = useState(() => !tablet || Boolean(trigger()))
  // Decided again whenever the trigger comes or goes, not once as the panel opens: an iPad turned,
  // or its columns unfolded, can show the button that was off the screen (the Inbox opened by a link
  // with the user bar folded away), and the panel hangs from it only while it is there. The window's
  // size tells of a turn; the trigger's own box tells of the rest.
  useLayoutEffect(() => {
    if (!anchor) return
    const decide = () => setShown(!tablet || Boolean(trigger()))
    decide()
    window.addEventListener('resize', decide)
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(decide)
    for (const el of document.querySelectorAll(anchor)) if (!el.closest('.side-panel')) watch?.observe(el)
    return () => {
      window.removeEventListener('resize', decide)
      watch?.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, tablet])
  const [at, setAt] = useState<CSSProperties | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const on = Boolean(anchor && desk && shown)
  useLayoutEffect(() => {
    if (!anchor || !on) return setAt(null)
    const place = () => {
      const trigger = [...document.querySelectorAll<HTMLElement>(anchor)].find((el) => !el.closest('.side-panel') && el.getBoundingClientRect().width > 0)
      const width = box.current?.offsetWidth ?? 0
      const fit = (left: number) => Math.round(fitX(left, width))
      const r = trigger?.getBoundingClientRect()
      if (trigger && r && r.top > innerHeight / 2) {
        const foot = (trigger.closest('.user-panel') ?? trigger).getBoundingClientRect()
        return setAt({ left: fit(foot.left), top: 'auto', bottom: Math.round(innerHeight - foot.top + 8), '--pop-room': `${Math.round(foot.top - 16)}px` } as CSSProperties)
      }
      const head = trigger?.closest<HTMLElement>('.chat-header, .titlebar') ?? document.querySelector<HTMLElement>('.app > .chat > .chat-header')
      // The title bar leaves a small gap. At the channel header the two borders share one line.
      const edge = head?.getBoundingClientRect()
      const top = !head || !edge ? 48 : Math.round(head.matches('.titlebar') ? edge.bottom + 3 : edge.top + head.clientTop + head.clientHeight)
      setAt({ left: fit((r ? r.right : innerWidth - 8) - width), top, bottom: 'auto', '--pop-room': `${innerHeight - top - 16}px` } as CSSProperties)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor, on, box])
  useEffect(() => {
    if (!anchor || !on) return
    const down = (e: PointerEvent) => {
      const target = e.target as Element
      if (box.current?.contains(target) || target.closest?.(`${anchor}, .panel-shield, .sheet-layer, .overlay, .lightbox, .snackbar, .error-pill, .offline-pill`)) return
      close.current()
    }
    document.addEventListener('pointerdown', down)
    return () => document.removeEventListener('pointerdown', down)
  }, [anchor, on, box])
  return on ? (at ?? { visibility: 'hidden' }) : null
}

// Side panel shell: icon and title like Discord's popouts, a count only when there's something.
// With an anchor (a CSS selector for its trigger) it floats as a popout on desktop.
// Phones, and an iPad's whole pages: a panel with Back pushes in from the right, and what it was opened
// from goes with it (nav-slide.ts); a phone's sheet (Threads, Agents, Machines) rises from the bottom.
// Back plays it the other way. None of it with reduced motion.
function panelMotion(el: HTMLElement, shield: HTMLElement | null, modal: boolean, out: boolean, child: boolean, stays?: () => void): Promise<void> | null {
  if (!modal) return pageSlide(el, out, child, stays)
  const style = getComputedStyle(document.documentElement)
  const token = style.getPropertyValue('--nav').trim()
  const ms = (parseFloat(token) || 0) * (token.endsWith('ms') ? 1 : 1000)
  if (!(ms > 0)) return null
  const timing = { duration: ms, easing: style.getPropertyValue('--nav-ease').trim() || 'ease-out', fill: 'both' as const }
  const away = { transform: 'translateY(100%)' }
  const here = { transform: 'none' }
  const runs: Animation[] = []
  goesFromHere(() => {
    runs.push(el.animate(out ? [here, away] : [away, here], { ...timing, id: 'panel-move' }))
    if (shield) runs.push(shield.animate({ opacity: out ? [1, 0] : [0, 1] }, timing))
  })
  const rest = () => { for (const run of runs) run.cancel() }
  return runs[0]!.finished.then(
    () => {
      if (!out) return rest()
      takenOff(() => !el.isConnected, () => {
        stays?.()
        void panelMotion(el, shield, modal, false, child)
        rest()
      })
    },
    () => {},
  )
}

// How a swipe (App.tsx) shuts a panel it has already moved off screen: straight away, no motion.
export const panelShut = new WeakMap<Element, () => void>()
// What first opened a panel that is going in this moment, for its own kind drawn again in its place
// (PanelFrame: a re-keyed panel keeps its first opener).
let handing: { kind: string; origin: HTMLElement | null } | null = null
// The panels open now that lie over the chat (a phone's page or sheet, an iPad's whole page or form
// sheet), by their form: a jump to a message closes them, so the message is what he sees (App reveal).
const covering = new Set<HTMLElement>()
export const panelCoversChat = () => [...covering].some((el) => el.isConnected)
/** The page over the whole window (a phone's Search, Notifications), if there is one. */
export const pageOverAll = () => [...covering].reverse().find((el) => {
  const box = el.isConnected && el.getBoundingClientRect()
  return box && box.left <= 0 && box.top <= 0 && box.right >= innerWidth && box.bottom >= document.documentElement.clientHeight
})

// A panel's tabs, as Discord's: the words, and under the chosen one a line that slides to the next
// (on the compositor; at once with reduced motion). Arrow keys, Home and End move between them.
/** Scrolls a strip of tabs (or the scroller it is in) just enough that its chosen tab is wholly in view. */
export function revealTab(strip: HTMLElement) {
  const on = strip.querySelector<HTMLElement>('[aria-selected="true"]')
  for (let el = on?.parentElement; on && el && el !== strip.parentElement; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth) continue
    // With the strip's own room beside it: flush at the edge it looks cut off, and as if nothing came after it.
    // Where it stands in the strip, not where it is drawn: it may be on its way there (line-glide.ts).
    let left = 0
    for (let at: Element | null = on; at instanceof HTMLElement && at !== el; at = at.offsetParent) {
      left += at.offsetLeft
      if (at.offsetParent === el.offsetParent) { left -= el.offsetLeft; break }
    }
    const room = parseFloat(getComputedStyle(el).paddingInlineStart) || 0
    if (left - room < el.scrollLeft) el.scrollLeft = left - room
    else if (left + on.offsetWidth + room > el.scrollLeft + el.clientWidth) el.scrollLeft = left + on.offsetWidth + room - el.clientWidth
    return
  }
}

export function PanelTabs<T extends string>({ tabs, value, onChange, label, instant = false }: { tabs: Array<{ id: T; label: ReactNode }>; value: T; onChange: (id: T) => void; label: string; instant?: boolean }) {
  const list = useRef<HTMLSpanElement>(null)
  const [placed, setPlaced] = useState(false)
  useLayoutEffect(() => { if (list.current) revealTab(list.current) }, [value, tabs.length])
  // A count that comes or goes, or gets wider, moves the tabs beside it on to their new places.
  useLineGlide(list, '.tab')
  useLayoutEffect(() => {
    if (instant) return
    const el = list.current
    const on = el?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!el || !on) return
    const place = () => {
      // Measure both before writing either. A layout read between writes starts a
      // slide at the old width, then cancels it to start another at the new width.
      const { offsetLeft, offsetWidth } = on
      el.style.setProperty('--beam-x', `${offsetLeft}px`)
      el.style.setProperty('--beam-w', `${offsetWidth}`)
    }
    place()
    setPlaced(true)
    const observer = new ResizeObserver(place)
    // The row too: its gaps follow the window, and move a tab that keeps its own width.
    for (const part of [el, ...el.querySelectorAll('[role=tab]')]) observer.observe(part)
    return () => observer.disconnect()
  }, [value, tabs.length, instant])
  const key = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
    if (next === null) return
    e.preventDefault()
    const t = tabs[(next + tabs.length) % tabs.length]!
    onChange(t.id)
    list.current?.querySelectorAll<HTMLElement>('[role=tab]')[tabs.indexOf(t)]?.focus()
  }
  return (
    <span ref={list} className="panel-tabs" role="tablist" aria-label={label} data-instant={instant || undefined} data-placed={(!instant && placed) || undefined}>
      {tabs.map((t, i) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} className={`tab${value === t.id ? ' on' : ''}`} onClick={() => onChange(t.id)} onKeyDown={(e) => key(e, i)}>
          {t.label}
          <i className="reach" aria-hidden="true" />
        </button>
      ))}
      {!instant && <i className="panel-tab-beam" aria-hidden="true" />}
    </span>
  )
}

// A panel shown as a tab of a page (ChannelPage): only what it holds. The page is its frame, its
// head, its way in and out and its place on the layer stack, so Members, Pins and Threads are the
// same lists in a panel of their own and under a tab, with no second copy of any of them.
const Embedded = createContext(false)
export const EmbeddedPanels = Embedded.Provider
// One thing opened from such a list (`back`) is not named by the tab above it: its name and the way
// back to the list stand over it there, and in the head of a panel of its own.
export function Panel({ back, ...rest }: Parameters<typeof PanelFrame>[0] & { back?: { label: string; run: () => void } }) {
  const drawer = useContext(InDrawer)
  const title = back ? (
    <span className="panel-here">
      <button type="button" className="icon-button" onClick={back.run} aria-label={back.label} title={back.label}>
        <Icon name="back" />
      </button>
      <span className="panel-here-name" dir="auto" title={typeof rest.title === 'string' ? rest.title : undefined}>{rest.title}</span>
    </span>
  ) : rest.title
  const props = { ...rest, title }
  if (useContext(Embedded)) return <>{back ? <div className="panel-subhead">{title}{props.extra}</div> : props.extra && <div className="panel-tools">{props.extra}</div>}{props.children}</>
  return drawer ? <DrawerPanel {...props} close={drawer} /> : <PanelFrame {...props} />
}

// A phone's channel page and member list, as Discord's iPhone app: a
// drawer that comes up from the foot of the screen at its whole height over the chat, which stays
// under it, dimmed. It is the shared sheet (Sheet.tsx: its motion, its drag down, Back and Esc);
// the panel in it keeps its head (Back and its actions) and its lists, as on a page.
export const InDrawer = createContext<(() => void) | null>(null)
/** A panel opened from such a page, and lying over it. */
export const OverPage = createContext(false)

// The panel moves, its hit surface stays put. A tablet popout dismisses
// on the outside tap's click, never on the press that starts it.
// It stays until the panel is gone: the app knows one panel at a time, and has this one for open until then. What he presses
// behind it meanwhile is pressed at that moment. (Not one it stayed open after.) Over a page that goes lies another (nav-slide.ts).
function PanelShield({ dashboard, close, at }: { dashboard?: boolean; /** Sends the panel off. False: it was on its way already. */ close?: () => boolean; at?: Ref<HTMLDivElement> }) {
  const [presses] = useState(pressesKept)
  useEffect(() => presses.made, [])
  return <div ref={at} className={`panel-shield${dashboard ? ' dashboard-scrim' : ''}`} data-swipe="off" aria-hidden="true" onClick={e => {
    e.stopPropagation()
    const on = underShields(e.clientX, e.clientY)
    if (!close?.()) return presses.keep(e.nativeEvent, () => on)
    presses.drop()
    leadsAway()
  }} />
}
const drawers = new Set<() => void>()
/** Sends the sheet a panel stands in on its way, as its own Back does. Whether there is one. */
export const drawerGoes = () => { for (const goes of drawers) goes(); return drawers.size > 0 }
export function PanelDrawer({ title, place, under, onClose, children }: { title: string; /** See SheetSpec.place. */ place: string; /** A panel it opened lies over it. */ under?: boolean; onClose: () => void; children: ReactNode }) {
  const close = useRef(() => {})
  const spec: SheetSpec = { title, place, groups: [], cardClass: `panel-sheet whole${under ? ' under-panel' : ''}`, card: (finish) => {
    close.current = () => finish(() => {})
    return <InDrawer.Provider value={close.current}>{children}</InDrawer.Provider>
  } }
  useLayoutEffect(() => {
    const goes = () => close.current()
    drawers.add(goes)
    return () => void drawers.delete(goes)
  }, [])
  // The app drawn again while it goes is no other page: another one would come up over it.
  const opening = useRef(spec)
  return <><PanelShield /><Sheet spec={spec} opening={opening.current} onClose={onClose} /></>
}

// A page's way back at the start of its head (SheetDismiss). The same in a drawer as on a page.
function PanelBack({ onClick }: { onClick: () => void }) {
  return <SheetDismiss mode="pushed" className="panel-back" onClick={onClick} label="Close panel" />
}

// Live lists (Services, Scheduled, the inbox, threads): rows that change by themselves keep
// what he is looking at where it is, on every engine and in every form a panel has.
// A body is held from when it appears until it goes, not redone on every draw.
function useHeldBodies(box: React.RefObject<HTMLElement | null>) {
  const held = useRef(new Map<HTMLElement, () => void>())
  useEffect(() => {
    const bodies = new Set(box.current?.querySelectorAll<HTMLElement>(':scope > .panel-body') ?? [])
    for (const [body, stop] of held.current) if (!bodies.has(body)) (stop(), held.current.delete(body))
    for (const body of bodies) if (!held.current.has(body)) held.current.set(body, anchorScroll(body))
  })
  useEffect(() => () => held.current.forEach((stop) => stop()), [])
}

function DrawerPanel({ title, icon, count, children, extra, kind, close }: Parameters<typeof PanelFrame>[0] & { close: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useHeldBodies(box)
  return (
    <div ref={box} className={`side-panel${kind ? ` ${kind}-panel` : ''}`}>
      <header className="panel-head">
        <PanelBack onClick={close} />
        {icon && <Icon name={icon} size={20} className="panel-icon" />}
        <div className="panel-title" role="heading" aria-level={2}>
          {title}
          {count ? <> <span className="panel-count num">{count}</span></> : null}
        </div>
        {extra}
      </header>
      {children}
    </div>
  )
}

function PanelFrame({ title, icon, count, children, onClose, extra, kind, action, sheet, anchor, pushed, whole }: { /** A page opened inside the panel (the Inbox's Bookmarks), over it and left to it again. */ pushed?: boolean; /** A whole page on an iPad, as Discord's iPad app shows it (panelForm). */ whole?: boolean; title: ReactNode; icon?: IconName; count?: number; children: ReactNode; onClose: () => void; extra?: ReactNode; /** Names the panel for its own type sizes (`pins-panel`). */ kind?: 'threads' | 'pins' | 'inbox' | 'members' | 'search' | 'channel' | 'agents' | 'machines'; /** On a phone: a close X at the left and this button at the right, around a centred title. */ action?: { label: string; icon: IconName; run: () => void }; /** On a phone: a sheet from the foot of the screen, which a pull down dismisses, not a page pushed from the side. */ sheet?: boolean; anchor?: string }) {
  const box = useRef<HTMLElement>(null)
  const over = useContext(OverPage)
  const tablet = useTablet()
  const popout = usePopout(tablet && whole ? undefined : anchor, box, onClose)
  const press = useLayerPress(kind)
  const dashboard = kind === 'agents' || kind === 'machines'
  const desktop = useDesktop()
  const phone = useMediaQuery(PHONE)
  // Its form (panelForm): the panel's own, never what the viewer may do in it (Threads without Create
  // Thread is still the same sheet).
  const form = panelForm({ phone, tablet, hung: Boolean(popout), sheet: dashboard || Boolean(sheet), whole })
  // Closed by the X at its head's end (SheetDismiss), never Back: a sheet, and an iPad's form sheet.
  const modal = dashboard || Boolean(sheet) || form === 'form'
  // On a touch layout a sheet, an iPad's form sheet and a popover lie over the app, which is dimmed
  // or shielded behind them: each is a dialog, to a keyboard and a screen reader as to a finger. It
  // has a name, the app behind takes no focus or reading, focus comes in and Tab stays in, Escape
  // and Back close it alone, and it keeps a named way out where no X is drawn (SheetWayOut). A
  // phone's page fills the screen and has its Back arrow; a computer's column or popout lies beside.
  const dialog = !desktop && (form === 'sheet' || form === 'form' || form === 'popover')
  const label = typeof title === 'string' ? title : kind ? kind[0]!.toUpperCase() + kind.slice(1) : 'Panel'
  const shield = useRef<HTMLDivElement>(null)
  const moving = (out: boolean) => (box.current && !popout && (isPhone() || form === 'page') && !('pull' in document.documentElement.dataset) ? panelMotion(box.current, shield.current, modal, out, Boolean(pushed), stays) : null)
  const leaving = useRef(false)
  // Not closed after all (taken-off.ts): his again, as it was.
  const [round, setRound] = useState(0)
  const stays = () => {
    leaving.current = false
    if (box.current) panelShut.set(box.current, onClose)
    setGone(false)
    setRound((n) => n + 1)
  }
  // Remember the actual trigger before a field can autofocus. Switching
  // dashboard tabs can reuse this frame with a different trigger.
  const opened = useMemo(() => focusNow(), [anchor])
  // A panel drawn again under a new key in the same moment (back from a page pushed inside it: the
  // Inbox from its Bookmarks) is the same panel: it keeps what first opened it, not the pushed page's
  // control that had the focus as it came back (focus then went to the page, not the bell). A pushed
  // page keeps its own opener (its Back gives focus to what it was opened by) and passes the first on.
  const handed = useRef<{ origin: HTMLElement | null } | null>(null)
  const openerOf = () => (!pushed && handed.current ? handed.current.origin : opened)
  useLayoutEffect(() => {
    if (kind && handing?.kind === kind) handed.current = { origin: handing.origin }
    return () => {
      if (!kind) return
      const passed = handing = { kind, origin: handed.current ? handed.current.origin : opened }
      queueMicrotask(() => { if (handing === passed) handing = null })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Every way out (its X, Escape, Back, a pull, a tap outside) gives focus back to what opened it
  // (focusBack: only when focus is still in the panel or nowhere). A jump owns its own focus.
  const held = useRef<(() => void) | null>(null)
  // A dialog on its way out is no longer over the app: it leaves the layers, the app behind is let
  // go (what opened the panel is in it) and focus goes back, at once, as a modal that slides out
  // does (layers.ts useModal release). The keys are the app's again while it is still sliding away:
  // a shortcut then opens what it names, and is not swallowed by a sheet that is going.
  const offLayers = useRef<(() => void) | undefined>(undefined)
  const leave = () => {
    if (dialog) offLayers.current?.()
    held.current?.()
  }
  const shut = () => {
    leave()
    focusBack(openerOf(), box.current)
    onClose()
  }
  // As a dialog starts to slide away (its close, or a pull that flings it down). Having let go of
  // the keys it lets go of the rest too: no tap runs a control of a sheet that is going (a tap on
  // "Open to answer" in the sliding sheet ran it, after focus had been given back), and a screen
  // reader no longer reads it.
  const [gone, setGone] = useState(false)
  useLayoutEffect(() => { if (gone && box.current) return goes(box.current) }, [gone])
  const going = useRef(() => {})
  going.current = () => {
    if (!dialog) return
    leave()
    focusBack(openerOf(), box.current)
    setGone(true)
  }
  const close = () => {
    if (leaving.current) return
    const gone = moving(true)
    if (!gone) return shut()
    leaving.current = true
    if (box.current) panelShut.delete(box.current)
    going.current()
    // Another command can replace this panel while it is sliding out.
    void gone.then(() => { if (box.current) shut() })
  }
  useLayoutEffect(() => void moving(false), [])
  // The keyboard stays in the panel when a control of its head that had focus goes (layers.ts useFocusKept).
  const kept = useFocusKept(box, ':scope > .panel-head', ':scope > .panel-head > .panel-close, :scope > .panel-head > .panel-back')
  // On a phone a side panel is a page over the chat: Back (the browser's, or the iOS edge swipe)
  // closes it before it changes the channel, as the nested layers do. A computer keeps it beside.
  useBackEntry(((phone || form === 'page') && !popout) || dialog, close)
  // A dialog: the app beside it is held (its own dim is not, a tap there closes it), and focus comes
  // in, to what asked for it (Search's field) or else to the card, so no keyboard comes up by itself.
  // A page (a phone's, an iPad's whole page) covers the app: what is under it is held too, so Tab and a
  // screen reader stay on the page, though it is no dialog.
  const covers = dialog || (form === 'page' && !popout)
  useLayoutEffect(() => {
    const el = box.current
    if (!covers || !el) return
    const free = (held.current = holdAround(el, (beside) => beside.classList.contains('panel-shield')))
    return () => {
      free()
      if (held.current === free) held.current = null
    }
  }, [covers, round])
  // (A popover is not shown until it is placed, and what is not shown takes no focus.)
  const placed = !popout || !('visibility' in popout)
  useEffect(() => {
    const el = box.current
    if (covers && placed && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  }, [covers, placed])
  // A computer's popout lies far from its button in the page's order: opened with the keyboard, the next Tab is in it.
  // With the mouse the focus stays, and so does one in a field he writes in (a shortcut opened it).
  const byKeys = useMemo(() => Boolean(opened?.matches('button:focus-visible')), [opened])
  useEffect(() => {
    const el = box.current
    if (covers || !popout || !placed || !byKeys || !el || el.contains(document.activeElement)) return
    el.tabIndex = -1
    el.focus({ preventScroll: true })
    // To the mouse it is no place to put the focus.
    el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true })
  }, [covers, placed, byKeys, !popout])
  useHeldBodies(box)
  // As tall as what it holds: a list that arrives, or another tab, takes it there in one glide.
  useLayoutEffect(() => (popout && placed && box.current ? cardGrows(box.current) : undefined), [!popout, placed])
  // It hangs from its foot, so whatever made it lower took its tabs and rows from under the press: from a press on it keeps
  // at least the height it had, for as long as it is open.
  useEffect(() => {
    const el = box.current
    if (!popout || !el) return
    const heard = new AbortController(), keep = () => el.style.setProperty('--held', `${el.offsetHeight}px`)
    el.addEventListener('pointerdown', keep, { capture: true, signal: heard.signal })
    el.addEventListener('keydown', keep, { capture: true, signal: heard.signal })
    return () => { heard.abort(); el.style.removeProperty('--held') }
  }, [!popout])
  useLayoutEffect(() => {
    const el = box.current
    if (!el || leaving.current) return
    panelShut.set(el, onClose)
    return () => void panelShut.delete(el)
  }, [onClose])
  useLayoutEffect(() => {
    const el = box.current
    if (!el || form === 'column' || form === 'popover') return
    covering.add(el)
    return () => {
      covering.delete(el)
      if (form === 'page') pageLeaves(el)
    }
  }, [form])
  // Escape reaches a panel last. A dialog is a layer like any other over the app: Escape is its own
  // before anything behind it hears the key, and Tab stays inside it. So is one over a phone's page.
  offLayers.current = useLayer(true, close, { round, late: !dialog && !over, box: () => box.current, key: covers ? (e) => keepTab(e, box.current) : undefined }).drop
  const dismiss = useRef({ shut, stays })
  dismiss.current = { shut, stays }
  // The Inbox is the one page that a pull also puts away (nested-drawer holds its side entrance).
  const pulls = (modal || kind === 'inbox') && !popout
  useEffect(() => {
    const el = box.current
    if (!pulls || !el) return
    return pullsAway(el, {
      may: () => isPhone() && !leaving.current,
      takes: () => pageDrawn(el),
      rested: () => pageRests(el),
      dim: () => shield.current && { el: shield.current },
      goes() {
        leaving.current = true
        panelShut.delete(el)
        going.current()
      },
      gone: () => { if (box.current === el) dismiss.current.shut() },
      stays: () => dismiss.current.stays(),
      ...(!modal && { waits: () => goingShield(el) }),
    })
  }, [pulls])
  // Keep the backdrop until the drawer has finished leaving. Dismiss on
  // click, so the lift cannot activate the page underneath.
  return <>
    {!desktop && (form !== 'column') && <PanelShield at={shield} dashboard={form === 'form' || (dashboard && form === 'sheet')} close={() => !leaving.current && (close(), true)} />}
    <aside ref={box} data-column={form === 'column' ? '' : undefined} onPointerDownCapture={press} onFocusCapture={kept} {...(dialog ? { role: 'dialog', 'aria-modal': true, 'aria-label': label, tabIndex: -1 } : { role: 'complementary', 'aria-label': label, ...(covers && { tabIndex: -1 }) })} className={`side-panel${kind ? ` ${kind}-panel` : ''}${dashboard ? ' dashboard-panel' : ''}${modal ? ' sheet-panel' : ''}${form === 'form' ? ' form-sheet' : ''}${tablet && form === 'page' ? ' whole-page' : ''}${action ? ' with-action' : ''}${popout ? ' popout' : ''}${pushed ? ' pushed' : ''}`} style={popout ?? undefined}>
      <header className="panel-head">
        {!modal && <PanelBack onClick={close} />}
        {icon && <Icon name={icon} size={20} className="panel-icon" />}
        <div className="panel-title" role="heading" aria-level={2}>
          {title}
          {count ? <> <span className="panel-count num">{count}</span></> : null}
        </div>
        {extra}
        {action && (
          <button className="icon-button panel-action" onClick={action.run} aria-label={action.label} title={action.label}>
            <Icon name={action.icon} />
          </button>
        )}
        <SheetDismiss mode="modal" className="panel-close" onClick={close} label={kind === 'search' ? 'Close search' : 'Close'} />
      </header>
      {children}
      {dialog && <SheetWayOut onClick={close} label={kind === 'search' ? 'Close search' : 'Close'} />}
    </aside>
  </>
}

// A lone picture in the pins popout: whole, within the popout's 420px and a phone's width.
const PIN_PICTURE = { maxW: 340, maxH: 300 }

export function PinsPanel({ channelId, ctx, onClose, onJump }: { channelId: string; ctx: MarkdownContext; onClose: () => void; onJump: Jump }) {
  const list = useStore((d) => d.messages[channelId]?.list)
  // A new pin can be much older than the chat's loaded window.
  const news = usePinNews(channelId)
  const pinnedKey = [...new Set([...(list ?? []).filter((m) => m.pinned).map((m) => m.id), ...(news ?? [])])].join(',')
  const desk = useDesk(), touch = useTablet()
  const state = useStore((d) => d.state)
  const { pins, error, remove, retry } = usePins(channelId, pinnedKey, true)
  const desktop = useDesktop()
  const canUnpin = can(P.PIN_MESSAGES, channelId) || can(P.MANAGE_MESSAGES, channelId)
  const body = useRef<HTMLDivElement>(null)
  usePlaceBack('pins', body, Boolean(pins?.length))
  useRowsGlide(body, Boolean(pins))
  const noPins = desk && pins?.length === 0, protip = useTip('pin', noPins)
  return (
    <Panel title={W.pinnedMessages} icon="pin" kind="pins" count={pins?.length} onClose={onClose} anchor={`.chat-header [aria-label='${W.pinnedMessages}']`}>
      <div ref={body} className="panel-body" {...liveRows}>
        {error && <NotLoaded line={Boolean(pins?.length)} retry={retry} meanwhile={pins?.length ? null : <Outlines of="pin" label="Loading pinned messages" />}>{error}</NotLoaded>}
        {!error && !pins && <Outlines of="pin" label="Loading pinned messages" />}
        {pins?.length === 0 && !error && <Empty icon="pin" title="No pinned messages">Pin a message to keep it here.</Empty>}
        {pins?.map((m) => {
          const author = shownAuthor(state, channelId, m.author)
          const unpinIt = () => void orNotDone(api.pin(channelId, m.id, false), 'The message was not unpinned.').then(() => remove([m.id]), store.failed)
          const unpin = canUnpin && <button className="icon-button" data-row-action="" aria-label="Unpin" title="Unpin" onClick={unpinIt}>
            <Icon name="close" />
          </button>
          const jump = (e: { currentTarget: Element }) => { keepFrom('pins', e.currentTarget, m.id); onJump(channelId, m.id) }
          // A finger opens it anywhere on the row, as it does in every other list; what the message carries keeps its own press.
          return <TextRow key={m.id} says={() => wordsOf(m)} className="pin" data-card={desktop ? '' : undefined} data-place={m.id} onClick={desktop ? undefined : (e) => { if (e.currentTarget.contains(e.target as Node) && !(e.target as Element).closest('a, button, [role=button], video, audio, summary')) jump(e) }}>
            <NotificationRow label={`pin by ${author}, ${when(m.timestamp)}`} title="Pinned message" held={[canUnpin && { id: 'unpin', label: 'Unpin', icon: 'pin', tone: 'destructive', run: unpinIt }]}>
              <div className="result-head">
                <AuthorAvatar author={m.author} channel={store.channel(channelId)} name={author} size="inline" />
                <span className="pin-by">
                  <b dir="auto" style={{ color: messageAuthorColor(state, store.channel(channelId), m.author) }}>{author}</b>
                  <span className="num">{when(m.timestamp)}</span>
                </span>
                <span className="pin-actions">
                  <button className="icon-button" onClick={jump} aria-label="Jump to message" title="Jump">
                    <Icon name="chevron" />
                  </button>
                  {desktop && unpin}
                </span>
              </div>
              {/* As Discord's: the words, then what the message carries, shown and not named. */}
              <div className="pin-body">
                {m.content && <div className="pin-text"><Markdown text={m.content} limit={600} ctx={ctx} /></div>}
                {!m.content && (messageWords(m) || !(m.attachments?.length || m.embeds?.length)) && <span className="muted" dir="auto">{summary(m)}</span>}
                {Boolean(m.attachments?.length || m.embeds?.length) && (
                  <div className="pin-media">
                    <Attachments attachments={listedFiles(m)} flags={m.flags} ctx={ctx} single={PIN_PICTURE} />
                    <Embeds embeds={m.embeds ?? []} ctx={ctx} />
                  </div>
                )}
              </div>
            </NotificationRow>
          </TextRow>
        })}
      </div>
      {noPins && (
        <p className={protip ? 'pins-protip' : 'visually-hidden'}>
          <b>Protip:</b> Users with the Pin Messages permission can pin a message {touch ? 'by holding it' : 'from its context menu'}.
        </p>
      )}
    </Panel>
  )
}

// One mention or needs-you item as a row; shared by a server's Mentions page and the inbox.
// A hub that keeps what he dismissed (mentions leave his list and counts for good, on every device).
const DISMISS_FEATURE = 'mentions-dismiss'
// Dismiss all asks before it takes more than this many.
const DISMISS_ASKS = 20
// Each place's list as it was last, for the next opening. What happened to a row since is taken from it.
const mentionLists = known<Mention[]>()
store.onEvent((type, data) => {
  const gone: string[] = type === 'MENTIONS_DISMISSED' ? data.message_ids ?? [] : type === 'MESSAGE_DELETE_BULK' ? data.ids : type === 'MESSAGE_DELETE' || type === 'MESSAGE_UPDATE' ? [data.id] : []
  if (gone.length) mentionLists.revise(list => list.some(m => gone.includes(m.message.id)) ? list.filter(m => !gone.includes(m.message.id)) : list)
  // A list that lacks a row is let go of: shown again it would move down when that row comes.
  const { state } = store.data
  if (type === 'MENTIONS_RESTORED' || (type === 'MESSAGE_CREATE' && state && mentionsUser(data, state.me.id, rolesHere(state, data.channel_id)))) mentionLists.revise(() => undefined)
})

// Read again, a mention that says the same is the one he has: its row is not drawn again.
const asHad = (had: Mention[] | null, read: Mention[]) => {
  const old = new Map(had?.map(m => [m.message.id, m]))
  return read.map(m => { const was = old.get(m.message.id); return was && sameThing(was, m) ? was : m })
}

function useMentions(guildId?: string, channelId?: string) {
  // The list is asked for again by the one; what he dismisses, and its Undo, stands on the other.
  const access = useStore(d => d.accessVersion), grant = useGrant(channelId ?? guildId), granted = grantGuard(channelId ?? guildId)
  const place = `${channelId ?? ''}/${guildId ?? ''}`
  const [read, setMentions] = useState<Mention[] | null>(() => mentionLists.get(place) ?? null)
  // The rows stand while they are read again, without those of a chat the hub no longer lets him read.
  const chats = useStore((d) => (d.keptAt === undefined ? d.state : null), sameShown)
  const mentions = useMemo(() => (read && chats && !read.every(m => readable(store.channel(m.channel.id))) ? read.filter(m => readable(store.channel(m.channel.id))) : read), [read, chats])
  useEffect(() => { if (mentions) mentionLists.set(place, mentions, [...new Set(mentions.map((m) => m.channel.id))]) }, [mentions])
  const [failure, setError] = useState<string | null>(null)
  // The rows he has say enough while the app itself says that the hub is away.
  const away = useAwaySaid(), error = away && mentions?.length ? null : failure
  const seen = useStore((d) => d.seen)
  const canDismiss = useStore((d) => d.state?.features?.includes(DISMISS_FEATURE) === true)
  const [again, setAgain] = useState(0)
  const dismissedDuringRead = useRef<Set<string> | null>(null)
  const writes = useRef(Promise.resolve())
  // An Undo belongs to the exact rows this window dismissed. A later
  // dismissal elsewhere can have the same IDs but is not ours to undo.
  const targets = useRef(new Map<string, Mention>())
  const queued = useRef(new Map<string, Mention>())
  // Dismissals on their way to the hub.
  const sending = useRef(new Set<string>())
  // Rows whose badge this window has taken away and not given back: a refusal gives back only these,
  // once, whatever an Undo did while it was out.
  const lowered = useRef(new Set<Mention>())
  const mine = (m: Mention) => targets.current.get(m.message.id) === m
  const canUndo = (m: Mention) => mine(m) && readable(store.channel(m.channel.id))
  const forget = (items: Mention[]) => {
    for (const m of items) if (mine(m)) targets.current.delete(m.message.id)
  }
  const listed = useRef(mentions)
  useLayoutEffect(() => { listed.current = mentions }, [mentions])
  // The listing is his, for this place: another person or place starts from none, before painting.
  // A new grant for him (a reconnect) reads it again with the rows kept, as Discord's inbox does,
  // so a list being read again is never blanked to Loading nor drawn anew under his finger.
  const viewer = useStore(d => d.viewerVersion)
  useLayoutEffect(() => {
    setMentions(mentionLists.get(place) ?? null)
    setError(null)
  }, [viewer, place])
  // Its retry and any outstanding Undo belong to this grant.
  // Clear them before painting, even after a previous retry or restore.
  useLayoutEffect(() => {
    setError(null)
    writes.current = Promise.resolve()
    targets.current.clear()
    queued.current.clear()
    lowered.current.clear()
    sending.current.clear()
  }, [grant, guildId, channelId])
  useEffect(() => {
    let live = true
    // What the hub has not taken yet, a list read now still holds.
    const dismissed = dismissedDuringRead.current = new Set([...queued.current.keys(), ...sending.current])
    if (!listed.current) setError(null)
    const current = () => live && access === store.data.accessVersion
    api.inbox(channelId ? { channelId } : guildId ? { guildId } : undefined).then(r => {
      if (!current()) return
      setMentions(had => asHad(had, r.mentions.filter(m => !dismissed.has(m.message.id))))
      setError(null)
    }, (e: Error) => { if (current()) setError(couldNotRead("Couldn't load your mentions.", e)) }).finally(() => {
      if (dismissedDuringRead.current === dismissed) dismissedDuringRead.current = null
    })
    return () => { live = false }
  }, [access, guildId, channelId, again])
  // Dismissed on another of his devices: gone here too. Taken back there: read again.
  useEffect(() => {
    let arrived: ReturnType<typeof setTimeout> | undefined
    const off = store.onEvent((type, data) => {
      if (type === 'RESYNC' || type === 'MENTIONS_RESTORED') {
        // The chats' counts are read anew too: they hold what this window had taken off them.
        if (type === 'RESYNC') lowered.current.clear()
        else for (const id of data.message_ids ?? []) {
          targets.current.delete(id)
          queued.current.delete(id)
        }
        return setAgain(n => n + 1)
      }
      // A new one while the list is open. Several at once are one read.
      if (type === 'MESSAGE_CREATE') {
        const m = data as Message, { state } = store.data
        if (state && !m.board_carrier && (!channelId || m.channel_id === channelId) && mentionsUser(m, state.me.id, rolesHere(state, m.channel_id)))
          arrived ??= setTimeout(() => { arrived = undefined; setAgain(n => n + 1) }, 200)
        return
      }
      if (type === 'MESSAGE_UPDATE' || type === 'MESSAGE_DELETE' || type === 'MESSAGE_DELETE_BULK') {
        const ids = new Set<string>(type === 'MESSAGE_DELETE_BULK' ? data.ids : [data.id])
        let changed = false
        for (const id of ids) {
          dismissedDuringRead.current?.add(id)
          queued.current.delete(id)
          if (targets.current.delete(id)) changed = true
        }
        if (changed || listed.current?.some(m => ids.has(m.message.id))) {
          setMentions(all => all && all.filter(m => !ids.has(m.message.id)))
          if (type === 'MESSAGE_UPDATE') setAgain(n => n + 1)
        }
        return
      }
      if (type !== 'MENTIONS_DISMISSED') return
      const gone = new Set((data as { message_ids?: string[] }).message_ids ?? [])
      for (const id of gone) {
        dismissedDuringRead.current?.add(id)
        if (queued.current.delete(id)) targets.current.delete(id)
      }
      setMentions((list) => list && list.filter((m) => !gone.has(m.message.id)))
    })
    return () => { clearTimeout(arrived); off() }
  }, [channelId])
  const unread = (m: Mention) => !m.read && !(seen[m.channel.id] && (seen[m.channel.id]!.length > m.message.id.length || (seen[m.channel.id]!.length === m.message.id.length && seen[m.channel.id]! >= m.message.id)))
  const list = channelId ? mentions?.filter(m => m.channel.id === channelId) : guildId ? mentions?.filter((m) => store.guildOf(m.channel.id) === guildId) : mentions
  // Unread ones stop counting on their chats at once; the hub's own counts follow.
  const count = (gone: Mention[], by: 1 | -1) => {
    const per = new Map<string, number>()
    for (const m of gone) {
      if (by < 0 ? lowered.current.has(m) : !lowered.current.has(m)) continue
      if (by < 0) lowered.current.add(m)
      else lowered.current.delete(m)
      if (unread(m)) per.set(m.channel.id, (per.get(m.channel.id) ?? 0) + by)
    }
    for (const [id, n] of per) store.shiftMentions(id, n)
  }
  // What the hub did not take is put back as it was: a refused dismissal counts again, a refused Undo not.
  const settle = (items: Mention[], restoring: boolean) => count(items, restoring ? -1 : 1)
  // Keep the UI optimistic, but send Undo after the dismissal it reverses.
  // The panel may already have closed by the time the first write finishes.
  // What the hub did with a write: took all of it, refused some, failed, or nothing was sent
  // (access changed, or the rows were already taken elsewhere).
  const write = (items: Mention[], restoring: boolean): Promise<'done' | 'refused' | 'failed' | 'unsent'> => {
    const run = writes.current.then(async (): Promise<'done' | 'refused' | 'failed' | 'unsent'> => {
      if (!granted()) return 'unsent'
      const active = restoring ? items.filter(canUndo) : items.filter(m => queued.current.get(m.message.id) === m)
      if (!active.length) return 'unsent'
      const ids = active.map(m => m.message.id)
      if (!restoring) for (const id of ids) {
        queued.current.delete(id)
        sending.current.add(id)
      }
      const result = await api.dismissMentions(ids, restoring).finally(() => { for (const id of ids) sending.current.delete(id) })
      if (!granted()) return 'unsent'
      const accepted = new Set(result.message_ids)
      const refused = active.filter(m => !accepted.has(m.message.id))
      forget(restoring ? active : refused)
      // Empty/partial success emits no event for the missing rows. Drop any
      // optimistic copies and reconcile against what the reader can see now.
      if (refused.length) {
        settle(refused, restoring)
        if (restoring) setMentions(all => all && all.filter(m => !refused.includes(m)))
        setAgain(n => n + 1)
      }
      return refused.length ? 'refused' : 'done'
    }).catch((e: Error) => {
      if (!granted()) return 'unsent'
      forget(items)
      // Not the list's own words: it is read again now, and those go as it comes.
      store.failed(e)
      settle(items, restoring)
      setAgain(n => n + 1)
      return 'failed'
    })
    writes.current = run.then(() => {})
    return run
  }
  /** They leave the page at once and the hub is told; refused, they come back with why. The
   *  promise says what the hub did; none when nothing was dismissed. */
  const dismiss = (requested: Mention[], offerUndo = false) => {
    if (!canDismiss || !granted()) return null
    const visible = new Set(listed.current)
    const gone = requested.filter(m => visible.has(m))
    if (!gone.length) return null
    for (const m of gone) {
      dismissedDuringRead.current?.add(m.message.id)
      queued.current.set(m.message.id, m)
      if (offerUndo) targets.current.set(m.message.id, m)
    }
    const ids = new Set(gone.map((m) => m.message.id))
    setMentions((all) => all && all.filter((m) => !ids.has(m.message.id)))
    count(gone, -1)
    return write(gone, false)
  }
  /** Undo: back where they were, by their time. */
  const restore = (items: Mention[]) => {
    if (!canDismiss || !granted()) return
    const back = items.filter(canUndo)
    if (!back.length) return
    for (const m of back) sending.current.delete(m.message.id)
    setMentions((all) => all && [...all, ...back.filter((m) => !all.some((x) => x.message.id === m.message.id))].sort((a, b) => (snowflakeGt(a.message.id, b.message.id) ? -1 : 1)))
    count(back, 1)
    write(back, true)
  }
  return { list, error, unread, canDismiss, dismiss, restore, canUndo, forget, retry: () => setAgain(n => n + 1) }
}

// A mention's right-click menu, as Discord's: Copy Text, Mark As Read or Mark Unread, Jump, and Dismiss
// where mentions can be dismissed.
function mentionMenu(m: Mention, unread: boolean, at: SheetAt, jump: () => void, dismiss?: () => void): SheetSpec {
  return {
    at,
    title: 'Mention',
    plain: true,
    groups: [
      [
        ...copyItem(m.message),
        unread
          ? readItem(() => store.markSeen(m.channel.id, m.message.id))
          : { label: W.markUnread, icon: 'markUnread' as const, run: () => store.markUnread(m.channel.id, m.message.id) },
        { label: 'Jump', icon: 'arrowDown' as const, run: jump },
      ],
      ...(dismiss ? [[{ label: 'Dismiss', icon: 'close' as const, red: true, run: dismiss }]] : []),
    ],
  }
}

// A desktop keeps its inline columns and hover actions (`desk`). On touch the row's own tap stays
// on the row and its other actions (`held`) open in the menu a hold on it brings, drawn nowhere
// else. A channel or schedule can outlive the action that was shown: the row's controls (and
// keyboard focus) are retired when their target changes.
function NotificationRow({ label, title, target, desk, held, children }: { label: string; title?: string; target?: string; desk?: ReactNode; held?: ReadonlyArray<RowAction | false | null | undefined>; children: ReactNode }) {
  const desktop = useDesktop()
  return desktop || !held?.some(Boolean) ? <>{children}{desktop && desk}</> : (
    <HoldRow key={target} card className="notification-hold" label={label} title={title} actions={held}>{children}</HoldRow>
  )
}

// A mention in the inbox: the whole row opens it.
function MentionRow({ m, unread, onJump, showServer, onDismiss }: { m: Mention; unread: boolean; onJump: Jump; showServer?: boolean; onDismiss?: (gone: Mention[]) => void }) {
  const where = useWhere()
  const state = useStore((d) => d.state)
  const guilds = store.guilds()
  const server = showServer && !isDm(m.channel) ? guilds.find((g) => g.id === store.guildOf(m.channel.id))?.name : null
  const jump = () => onJump(m.channel.id, m.message.id)
  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const showMenu = (at: SheetAt) => setMenu(mentionMenu(m, unread, at, jump, onDismiss && (() => onDismiss([m]))))
  // A desktop's right click; on touch the row's hold (HoldRow) opens the same actions.
  const desktop = useDesktop()
  const press = usePress(showMenu)
  const author = shownAuthor(state, m.channel.id, m.message.author)
  const actions = (
    <span className="mention-actions">
      <button className="button cm-jump" onClick={jump}>Jump</button>
      {onDismiss && (
        <button className="icon-button cm-act cm-dismiss" onClick={() => onDismiss([m])} aria-label="Dismiss" title="Dismiss: it leaves Mentions for good">
          <Icon name="close" />
        </button>
      )}
    </span>
  )
  return (
    <TextRow says={() => wordsOf(m.message)} data-mention={m.message.id} className={`ov-item mention-row${unread ? ' unread' : ''}`} onContextMenu={e => {
      if (e.defaultPrevented) return
      e.preventDefault()
      showMenu({ x: e.clientX, y: e.clientY })
    }}>
      {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
      <NotificationRow label={`mention from ${author}, ${when(m.message.timestamp)}`} title="Mention" desk={actions} held={[
        unread
          ? { id: 'read', ...readItem(() => store.markSeen(m.channel.id, m.message.id)) }
          : { id: 'unread', label: W.markUnread, icon: 'markUnread', run: () => store.markUnread(m.channel.id, m.message.id) },
        { id: 'jump', label: 'Jump', icon: 'arrowDown', run: jump },
        onDismiss && { id: 'dismiss', label: 'Dismiss', icon: 'close', tone: 'destructive', why: 'It leaves Mentions for good', run: () => onDismiss([m]) },
      ]}>
        <button className="mention-open" data-opens={m.channel.id} {...(desktop ? press : {})} onClick={jump}>
          <span className="ov-main">
            <i className={`st ${unread ? 'waiting' : 'idle'}`} />
            <span className="ov-title">
              <span className="mention-by">
                <span className="ov-author" dir="auto" style={{ color: messageAuthorColor(state, store.channel(m.channel.id), m.message.author) }}>{author}</span>
                <time className="ov-age title-age num" dateTime={m.message.timestamp}>{when(m.message.timestamp)}</time>
              </span>
              <span className="ov-where">{sideBySide([server, where(m.channel)])}</span>
            </span>
          </span>
          <span className="ov-line" dir="auto">{summary(m.message)}</span>
        </button>
      </NotificationRow>
    </TextRow>
  )
}

export function ChatMentions({ channelId, onClose, onJump }: { channelId: string; onClose: () => void; onJump: Jump }) {
  const { list, error, unread, retry } = useMentions(undefined, channelId)
  const body = useRef<HTMLDivElement>(null)
  useRowsGlide(body)
  return <Panel title="Mentions here" icon="at" count={list?.length} onClose={onClose}>
    <div ref={body} className="panel-body">{error && <NotLoaded line={Boolean(list?.length)} reads={retry} meanwhile={list?.length ? null : <Outlines of="mention" label="Loading mentions" />}>{error}</NotLoaded>}{!list ? !error && <Outlines of="mention" label="Loading mentions" /> : !list.length ? !error && <Empty icon="at" title="No mentions in this chat"/> : list.map(m => <MentionRow key={m.message.id} m={m} unread={unread(m)} onJump={onJump}/>)}</div>
  </Panel>
}

// A mention opened on the Mentions page: its lines as plain text, the way they were written.
const fullText = (m: Message) => allLines(messageWords(m)) || summary(m)

// One mention on the Mentions page, on one line: who, what it says first, when. Repeats of it
// are counted on the line. Opened, it shows the whole text, and the repeats with their times.
function MentionLine({ fold, unread, asking, onJump, onDismiss }: { fold: Fold; unread: (m: Mention) => boolean; asking?: boolean; onJump: Jump; onDismiss?: (gone: Mention[]) => void }) {
  const [open, setOpen] = useState(false)
  const state = useStore((d) => d.state)
  const m = fold.latest
  const fresh = [m, ...fold.rest].some(unread)
  const failed = isError(m)
  // Older than 2 days and asking nothing: out of date, so quieter than one he has read.
  const old = isOld(m)
  const jump = (x: Mention) => onJump(x.channel.id, x.message.id)
  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const menuOf = (x: Mention, news: boolean) => (e: React.MouseEvent) => {
    if (e.defaultPrevented) return
    e.preventDefault()
    setMenu(mentionMenu(x, news, { x: e.clientX, y: e.clientY }, () => jump(x), onDismiss && (() => onDismiss(mentionsOf([fold])))))
  }
  const desktop = useDesktop()
  const author = shownAuthor(state, m.channel.id, m.message.author)
  const meta = (
    <span className="cm-meta">
      {fold.rest.length > 0 && <span className="cm-count num" title={`${fold.rest.length + 1} times, the latest ${when(m.message.timestamp)}`}>{fold.rest.length + 1}×</span>}
      <time className="cm-time num" dateTime={m.message.timestamp}>{when(m.message.timestamp)}</time>
    </span>
  )
  const actions = (
    <span className="cm-actions">
      {fresh && (
        <button className="icon-button cm-act" onClick={() => store.markSeen(m.channel.id, m.message.id)} aria-label="Mark read" title="Mark read">
          <Icon name="check" />
        </button>
      )}
      <button className="button cm-jump" onClick={() => jump(m)}>
        Jump
      </button>
      {onDismiss && (
        <button className="icon-button cm-act cm-dismiss" onClick={() => onDismiss(mentionsOf([fold]))} aria-label="Dismiss" title={fold.rest.length ? `Dismiss all ${fold.rest.length + 1}: they leave Mentions for good` : 'Dismiss: it leaves Mentions for good'}>
          <Icon name="close" />
        </button>
      )}
    </span>
  )
  return (
    <TextRow says={() => wordsOf(m.message)} data-mention={m.message.id} data-row-action="" className={`cm-row${fresh ? ' unread' : ''}${open ? ' open' : ''}${failed ? ' failed' : ''}${old ? ' old' : ''}`} onContextMenu={menuOf(m, fresh)}>
      {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
      <NotificationRow label={`mention from ${author}, ${when(m.message.timestamp)}`} title="Mention" desk={actions} held={[
        fresh && { id: 'read', ...readItem(() => store.markSeen(m.channel.id, m.message.id)) },
        { id: 'jump', label: 'Jump', icon: 'arrowDown', run: () => jump(m) },
        onDismiss && { id: 'dismiss', label: fold.rest.length ? `Dismiss ${fold.rest.length + 1}` : 'Dismiss', icon: 'close', tone: 'destructive', run: () => onDismiss(mentionsOf([fold])) },
      ]}>
        <button className="cm-main" aria-expanded={open} onClick={() => setOpen(!open)}>
          <i className={`cm-dot${fresh ? ' on' : ''}`} aria-label={failed ? 'Failed' : fresh ? 'Unread' : undefined} />
          <b className="cm-author" dir="auto" style={{ color: messageAuthorColor(state, store.channel(m.channel.id), m.message.author) }}>{author}</b>
          {!desktop && meta}
          <span className="cm-text" dir="auto">{lineOf(firstLine(m.message.content) || summary(m.message))}</span>
        </button>
        {desktop && meta}
      </NotificationRow>
      {open && (
        <div className="cm-full">
          <p className="cm-body" dir="auto">{fullText(m.message)}</p>
          {fold.rest.length > 0 && (
            <ul className="cm-repeats" aria-label="Earlier">
              {fold.rest.map((x) => (
                <li key={x.message.id}>
                  <TextRow as="button" says={() => wordsOf(x.message)} className="cm-repeat" onClick={() => jump(x)} onContextMenu={menuOf(x, unread(x))}>
                    <time className="num" dateTime={x.message.timestamp}>{when(x.message.timestamp)} {clock(x.message.timestamp)}</time>
                    <span dir="auto">{firstLine(x.message.content)}</span>
                  </TextRow>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </TextRow>
  )
}

// One chat's mentions: where they are (the server when every server shows), then a line each.
// Mark read reads the chat up to its newest mention here.
function MentionGroup({ group, unread, showServer, asking, onJump, onDismiss }: { group: Group; unread: (m: Mention) => boolean; showServer: boolean; asking?: boolean; onJump: Jump; onDismiss?: (gone: Mention[]) => void }) {
  const where = useWhere()
  const channel = group.newest.channel
  const server = showServer ? (isDm(channel) ? 'Direct Messages' : store.guilds().find((g) => g.id === store.guildOf(channel.id))?.name) : null
  const fresh = group.folds.some((f) => [f.latest, ...f.rest].some(unread))
  // Its tick leaves an empty place while the chat stands here: Dismiss all would slide under a second press.
  const [ticked, setTicked] = useState(fresh)
  if (fresh && !ticked) setTicked(true)
  const items = mentionsOf(group.folds)
  const desktop = useDesktop()
  const dismiss = desktop && onDismiss && (
    <button className="icon-button cm-act cm-dismiss cm-dismiss-group" onClick={() => onDismiss(items)} aria-label="Dismiss all here" title="Dismiss all here: they leave Mentions for good">
      <Icon name="close" />
    </button>
  )
  return (
    <section className="cm-group" data-row-action="" aria-label={where(channel)}>
      <header className="cm-group-head">
        <NotificationRow label={`mentions in ${where(channel)}`} title={where(channel)} target={items.map(m => m.message.id).join(',')} held={[
          onDismiss && { id: 'dismiss', label: 'Dismiss All', icon: 'close', tone: 'destructive', run: () => onDismiss(items) },
        ]}>
          <span className="cm-where">
            <span className="cm-place" dir="auto">{isDm(channel) ? `@${dmName(store.channel(channel.id) ?? (channel as Channel), store.data.state?.me.id ?? '')}` : where(channel)}</span>
            {server && <span className="cm-server" dir="auto">{server}</span>}
          </span>
          {/* Before Mark read, which stands at the end also while this one is hidden. */}
          {dismiss}
          {fresh && (
            <button className="icon-button cm-read" onClick={() => store.markSeen(channel.id, group.newest.message.id)} aria-label="Mark read" title="Mark all here read">
              <Icon name="check" />
            </button>
          )}
          {!fresh && ticked && dismiss && <span className="icon-button" aria-hidden="true" style={{ visibility: 'hidden' }} />}
        </NotificationRow>
      </header>
      {group.folds.map((f) => (
        <MentionLine key={f.latest.message.id} fold={f} unread={unread} asking={asking} onJump={onJump} onDismiss={onDismiss} />
      ))}
    </section>
  )
}

// How much the Mentions page shows, kept on this device: Hide routine until he picks another.
const DENSITY_KEY = 'mentionsDensity'
function useDensity(): [Density, (d: Density) => void] {
  const [d, set] = useState<Density>(() => {
    const saved = localStorage.getItem(DENSITY_KEY)
    return DENSITIES.some((x) => x.id === saved) ? (saved as Density) : 'quiet'
  })
  return [d, (next) => { localStorage.setItem(DENSITY_KEY, next); set(next) }]
}

// All · Hide routine · Focus, as a radio group the arrows move along.
function DensitySwitch({ value, onChange }: { value: Density; onChange: (d: Density) => void }) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const step = (e: React.KeyboardEvent, i: number) => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!by) return
    e.preventDefault()
    const to = (i + by + DENSITIES.length) % DENSITIES.length
    onChange(DENSITIES[to]!.id)
    buttons.current[to]?.focus()
  }
  return (
    <div className="segmented cm-density" role="radiogroup" aria-label="Show">
      {DENSITIES.map((d, i) => (
        <button key={d.id} ref={(el) => { buttons.current[i] = el }} type="button" role="radio" aria-checked={d.id === value} tabIndex={d.id === value ? 0 : -1} className="segment" onClick={() => { if (d.id !== value) haptic('selection'); onChange(d.id) }} onKeyDown={(e) => step(e, i)}>
          {d.label}
        </button>
      ))}
    </div>
  )
}

// The places the grouped view can be limited to: his servers, and his DMs when he has any.
const mentionPlaces = (dms: boolean) => [...store.guilds().map((g) => ({ id: g.id, name: g.name })), ...(dms ? [{ id: DM_GUILD, name: 'Direct Messages' }] : [])]

// The Inbox's compact view keeps the server chooser, folding, triage and undo of old links.
function CompactMentions({ source, onJump, only, setOnly, hidden: filteredOut }: { source: ReturnType<typeof useMentions>; onJump: Jump; only: string | null; setOnly: (id: string | null) => void; hidden?: boolean }) {
  const scroller = useRef<HTMLDivElement>(null)
  const { list: every, error, unread, canDismiss, dismiss, restore } = source
  const sessions = useStore((d) => d.sessions)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const guilds = store.guilds()
  const dms = useStore((d) => Boolean(d.state?.private_channels))
  const places = mentionPlaces(dms)
  const picked = places.find((g) => g.id === only)
  const list = every
  // The agent still waits on this very message: answered or not, it has been read.
  const needs = list ? needsYou(list, unread, (m) => sessions[m.channel.id]?.state === 'waiting' && saidIn(sessions[m.channel.id]?.ask) === m.message.id) : new Set<string>()
  const [density, setDensity] = useDensity()
  const split = splitNeeds(list ?? [], needs)
  const asking = showing(split.asking, density, needs)
  const others = showing(split.others, density, needs)
  const lines = (gs: Group[]) => gs.reduce((n, g) => n + g.folds.length, 0)
  const askingCount = lines(asking)
  const hidden = lines(split.asking) + lines(split.others) - askingCount - lines(others)
  const plan = clearPlan(list ?? [], unread)
  // Reads every old FYI in the servers shown. Undo (on the toast for 8 s, then on the bar until he
  // leaves the page) puts each chat back where it was.
  const [undo, setUndo] = useState<{ before: Record<string, string | undefined>; count: number; toast: boolean } | null>(null)
  const undoOffer = useOffer(undo?.toast && undo, () => setUndo((u) => (u ? { ...u, toast: false } : u)))
  const clearOld = () => {
    const before = Object.fromEntries(Object.keys(plan.to).map((id) => [id, store.data.seen[id]]))
    for (const [id, to] of Object.entries(plan.to)) store.markSeen(id, to)
    setUndo({ before, count: plan.cleared.length, toast: true })
  }
  const back = () => {
    for (const [id, at] of Object.entries(undo?.before ?? {})) store.restoreSeen(id, at)
    setUndo(null)
  }
  // Dismissed mentions are gone for good; for 8 s the toast can still bring the last ones back.
  const [batch, setGone] = useState<Mention[] | null>(null)
  const undoPlace = useRef<{ id: string; granted: () => boolean; y: number; restoring: boolean } | null>(null)
  const mentionRow = (id: string) => scroller.current?.querySelector<HTMLElement>(`[data-mention="${CSS.escape(id)}"] .cm-main`)
  useLayoutEffect(() => {
    const at = undoPlace.current, body = scroller.current
    if (!body || !at?.restoring) return
    const row = mentionRow(at.id)
    if (!at.granted() || (!placeOnly() && document.activeElement !== row)) {
      undoPlace.current = null
      return
    }
    // The optimistic row can be replaced once by the server's receipt.
    if (row && document.activeElement !== row) {
      body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - at.y
      row.focus({ preventScroll: true })
    }
  }, [every])
  useLayoutEffect(() => { undoPlace.current = null }, [only])
  const gone = batch?.filter(source.canUndo)
  const goneOffer = useOffer(batch, () => { if (batch) source.forget(batch); setGone(null) })
  const onDismiss = canDismiss
    ? (ms: Mention[]) => {
        if (batch) source.forget(batch)
        const id = ms[0]?.message.id, row = id && mentionRow(id)
        undoPlace.current = row && scroller.current ? { id, granted: grantGuard(),
          y: row.getBoundingClientRect().top - scroller.current.getBoundingClientRect().top, restoring: false } : null
        dismiss(ms, true)
        setUndo((u) => (u ? { ...u, toast: false } : u))
        setGone(ms)
      }
    : undefined
  const takeBack = () => {
    const at = undoPlace.current
    if (at && gone?.some(m => m.message.id === at.id)) at.restoring = true
    restore(gone ?? [])
    setGone(null)
  }
  // Everything that does not need him, in the servers shown: the lines this mode hides too.
  const rest = mentionsOf(split.others.flatMap((g) => g.folds))
  // More than a screenful asks first: Undo is offered for a few seconds only.
  const dismissAll = (at: SheetAt) =>
    rest.length > DISMISS_ASKS
      ? setSheet({
          at,
          title: `Dismiss ${rest.length} mentions?`,
          confirm: true,
          subtitle: 'They leave Mentions for good. The messages stay.',
          groups: [[{ label: 'Dismiss All', icon: 'close', run: () => onDismiss?.(rest) }]],
        })
      : onDismiss?.(rest)
  return (
    <>
          <div className="panel-meta compact-scope">
            {places.length > 1 ? (
              <button
                className="mention-scope"
                aria-haspopup="menu"
                aria-label={`Server: ${picked?.name ?? 'All Servers'}`}
                onClick={(e) => setSheet({
                  at: below(e.currentTarget, 'start'),
                  plain: true,
                  title: 'Show mentions from',
                  groups: [[{ label: 'All Servers', radio: true, checked: !picked, run: () => setOnly(null) }], places.map((g) => ({ label: g.name, radio: true, checked: picked?.id === g.id, run: () => setOnly(g.id) }))],
                })}
              >
                <bdi>{picked?.name ?? 'All Servers'}</bdi>
                <Icon name="down" size={14} />
              </button>
            ) : (
              <bdi>{picked?.name ?? guilds[0]?.name}</bdi>
            )}
            {' · last 14 days'}
          </div>
      <StillRows className="panel-body" ref={scroller} {...liveRows}>
        <div className="ov mentions-page">
          {error && <InboxRead line error={error} retry={source.retry} />}
          {(list?.length ?? 0) > 0 && (
            <div className="cm-bar">
              <DensitySwitch value={density} onChange={setDensity} />
              {plan.cleared.length > 0 ? (
                <button className="button cm-clear" onClick={clearOld} title={`Mark read every mention older than ${OLD_DAYS} days that asks nothing; questions and failures stay`}>
                  Clear old FYI <span className="num">{plan.cleared.length}</span>
                </button>
              ) : undo ? (
                <button className="button cm-clear" onClick={back}>
                  Undo clear
                </button>
              ) : null}
            </div>
          )}
          {list?.length === 0 && filteredOut && <Empty icon="at" title="No mentions match your filters" />}
          {list?.length === 0 && !filteredOut && <Empty icon="at" title="No mentions">{picked ? `Mentions in ${inSentence(picked.name)} from the last 14 days show here.` : 'Mentions from the last 14 days show here.'}</Empty>}
          {asking.length > 0 && (
            <section className="cm-section needs" aria-label={STATE_WORDS.waiting}>
              <h3 className="cm-section-head">
                {STATE_WORDS.waiting} <span className="num">{askingCount}</span>
              </h3>
              {asking.map((g) => <MentionGroup key={g.channelId} group={g} unread={unread} showServer={!picked} asking onJump={onJump} onDismiss={onDismiss} />)}
            </section>
          )}
          {others.length > 0 && (
            <section className="cm-section" data-row-action="" aria-label="Mentions">
              {(asking.length > 0 || onDismiss) && (
                <h3 className="cm-section-head">
                  {asking.length > 0 ? 'Everything else' : 'Mentions'}
                  {onDismiss && (
                    <button className="cm-dismiss-all" onClick={(e) => dismissAll(below(e.currentTarget))} title="Dismiss all that need nothing from you, in the servers shown, for good">
                      Dismiss all
                    </button>
                  )}
                </h3>
              )}
              {others.map((g) => <MentionGroup key={g.channelId} group={g} unread={unread} showServer={!picked} onJump={onJump} onDismiss={onDismiss} />)}
            </section>
          )}
          {hidden > 0 && (
            <p className="cm-hidden">
              {density === 'focus' ? `${hidden} more ${hidden === 1 ? 'line' : 'lines'} that ask nothing` : `${hidden} routine ${hidden === 1 ? 'alert' : 'alerts'} hidden`}
              {' · '}
              <button className="link-button" onClick={() => setDensity('all')}>
                Show all
              </button>
            </p>
          )}
        </div>
      </StillRows>
      {undo?.toast && <PanelNotice text={`Cleared ${undo.count} old FYI ${undo.count === 1 ? 'mention' : 'mentions'}`} undo={back} offer={undoOffer} />}
      {gone && gone.length > 0 && <PanelNotice text={`Dismissed ${gone.length} ${gone.length === 1 ? 'mention' : 'mentions'}`} undo={takeBack} offer={goneOffer} />}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </>
  )
}

// Discord's Unreads: every chat with messages he has not read, newest first, each with its
// newest unread lines and a tick that reads it. Muted chats stay out, as in the channel list.
const UNREAD_CHATS = 25
const UNREAD_LINES = 3
function useUnreadChats() {
  const state = useSearchState()
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  if (!state) return []
  return [...state.channels, ...state.threads]
    .filter((c) => lasts[c.id] && snowflakeGt(lasts[c.id], seen[c.id]) && !effective(state, c).mutedUntil)
    .sort((a, b) => (snowflakeGt(lasts[a.id], lasts[b.id]) ? -1 : 1))
}

// The lowest card of a chat, in px: its head and one line.
const CARD_LOW = 160
type CardMentions = { mentions?: Mention[]; unread?: (m: Mention) => boolean; onDismiss?: (gone: Mention[]) => void }
function UnreadChat({ channel, onJump, mentions, unread, onDismiss }: { channel: Channel; onJump: Jump } & CardMentions) {
  const desktop = useDesktop()
  const [collapsed, setCollapsed] = useState(false)
  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const where = useWhere()
  const seen = useStore((d) => d.seen[channel.id])
  const last = useLast(channel.id)
  const state = useStore((d) => d.state)
  const lines = useUnreadLines(channel.id, seen, UNREAD_LINES, Boolean(mentions))
  const words = useInboxWords(onJump)
  const guild = store.guilds().find((g) => g.id === store.guildOf(channel.id))
  const server = isDm(channel) ? 'Direct Messages' : guild?.name
  const first = mentions?.at(-1)?.message.id ?? lines?.first ?? last ?? channel.id
  const messages = mentions ? mentions.slice(0, UNREAD_LINES).map(m => m.message) : lines?.lines ?? []
  const total = mentions ? mentions.length : lines?.count ?? 0
  const more = total - messages.length
  const capped = !mentions && lines?.capped === true
  const parent = state?.channels.find(c => c.id === channel.parent_id)
  const path = sideBySide([server, parent && (parent.type === 4 ? parent.name : `#${parent.name}`)], ' › ')
  const count = mentions ? mentions.filter(m => unread?.(m)).length : total + Number(capped)
  const found = { id: channel.id, name: channel.name ?? null, type: channel.type, parent_id: channel.parent_id ?? null }
  const readTo = mentions?.[0]?.message.id ?? last
  // A chat's mentions stay here once read: then there is nothing left to mark.
  const read = mentions !== undefined && !count
  const actions = (
    <>
      {state && <button className="icon-button" title="Notifications" aria-label="Notifications" onClick={(e) => setMenu(bellSheet(state, channel, below(e.currentTarget), setMenu))}><Icon name="bell" /></button>}
      <button className="icon-button cm-read" disabled={read} onClick={() => store.markSeen(channel.id, readTo)} aria-label="Mark read" title={read ? undefined : 'Mark read'}>
        <Icon name="check" />
      </button>
    </>
  )
  const name = isDm(channel) ? `@${dmName(channel, state?.me.id ?? '')}` : channel.type === 0 ? `#${channel.name}` : channel.name || where(found)
  return (
    <section className="cm-group unread-chat inbox-card" aria-label={where(found)}>
      <header className="cm-group-head">
        <NotificationRow target={readTo} label={where(found)} desk={actions} held={[
          state && { id: 'bell', label: 'Notifications', icon: 'bell', run: (at) => setMenu(bellSheet(state, channel, below(at), setMenu)) },
          !read && { id: 'read', ...readItem(() => store.markSeen(channel.id, readTo)) },
        ]}>
          <button className="inbox-place" data-opens={channel.id} onClick={() => onJump(channel.id, first)}>
          <span className="inbox-server"><GuildPicture guild={guild}><E>{firstSign(server ?? '')}</E></GuildPicture></span>
          {desktop && <Icon name="chevron" size={12} />}
          <span className="cm-where">
            <span className="inbox-title"><span className="inbox-name" dir="auto" title={name}>{name}</span>
              <CountBadge count={count} />
            </span>
            {path && <span className="cm-server" dir="auto">{path}</span>}
          </span>
          </button>
        </NotificationRow>
        <button className="icon-button" aria-label={collapsed ? 'Expand card' : 'Collapse card'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}><Icon name={collapsed ? 'chevron' : 'down'} /></button>
      </header>
      {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
      {!collapsed && messages.map((m, i) => (
        <TextRow key={m.id} says={() => wordsOf(m)} data-mention={mentions ? m.id : undefined} className={`cm-row aged${mentions ? ' mention-row' : ''}${!mentions || unread?.(mentions[i]!) ? ' unread' : ''}`}
          onContextMenu={mentions ? e => {
            if (e.defaultPrevented) return
            e.preventDefault()
            const item = mentions[i]!
            setMenu(mentionMenu(item, !!unread?.(item), { x: e.clientX, y: e.clientY }, () => onJump(channel.id, m.id), onDismiss && (() => onDismiss([item]))))
          } : undefined}>
          {(!i || new Date(messages[i - 1]!.timestamp).toDateString() !== new Date(m.timestamp).toDateString()) && <div className="day-divider"><span>{dayLine(m.timestamp)}</span></div>}
          <div className="cm-main" data-opens={channel.id} role={desktop ? undefined : 'button'} tabIndex={desktop ? undefined : 0} onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') onJump(channel.id, m.id) }} onClick={(e) => { if (!(e.target as Element).closest('button,a')) onJump(channel.id, m.id) }}>
            <AuthorAvatar author={m.author} channel={channel} name={shownAuthor(state, channel.id, m.author)} size="inline" />
            <span className="inbox-by"><b className="cm-author" dir="auto" style={{ color: messageAuthorColor(state, channel, m.author) }}>{shownAuthor(state, channel.id, m.author)}</b>
            {desktop && m.author.bot && <BotTag />}
            <time className="ov-age title-age num" dateTime={m.timestamp}>{when(m.timestamp)}</time>
            {desktop && <button className="button cm-jump" onClick={() => onJump(channel.id, m.id)}>Jump</button>}
            {desktop && mentions && onDismiss && <button className="icon-button" aria-label="Dismiss" title="Dismiss" onClick={() => onDismiss([mentions[i]!])}><Icon name="close" /></button>}
            </span>
            <InboxBody message={m} ctx={words} />
          </div>
        </TextRow>
      ))}
      {!collapsed && !mentions && !lines && <Outlines of="card" label="Loading unread messages" rows={UNREAD_LINES} />}
      {!collapsed && more > 0 && (
        <button className="link-button unread-more" data-opens={channel.id} onClick={() => onJump(channel.id, first)}>
          {`${more}${capped ? '+' : ''} more ${mentions ? 'mention' : 'unread message'}${more === 1 && !capped ? '' : 's'}`}
        </button>
      )}
    </section>
  )
}

/** What the messages in the Inbox are read with. Another only once a name it resolves can be (as App's own): each
 *  message is read as Markdown again with it. */
function useInboxWords(onJump: Jump): MarkdownContext {
  const names = useStore(d => nameVersion(d.state)), users = useStore(d => d.state?.users), aliases = useStore(d => d.state?.user_aliases)
  const timeFormat = useTimeFormat()
  const { openMessage } = useStable({ openMessage: onJump })
  return useMemo(() => ({ userName: nameOfUser, channelName: nameOfChannel, openMessage }), [names, users, aliases, timeFormat, openMessage])
}

function InboxBody({ message, ctx }: { message: Message; ctx: MarkdownContext }) {
  const desktop = useDesktop()
  usePreviewedMessage(message.id)
  const body = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    if (desktop) return
    const el = body.current!
    const measure = () => setLong(el.scrollHeight > 640)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [message, desktop])
  return <div className="inbox-words">
    <div className="cm-text" ref={body} data-expanded={desktop || expanded}>
      <Markdown text={message.content} ctx={ctx} />
      {!message.content && (messageWords(message) || !message.attachments?.length) && summary(message, ctx.userName)}
      {listedFiles(message).map(a => <div className="inbox-file" dir="auto" key={a.id}>{shownFileName(a)}</div>)}
    </div>
    {!desktop && long && <button className="link-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show more'}</button>}
  </div>
}

// A jump closes Inbox. The picked row and its position are kept for the next opening (list-place.ts),
// on Mentions cards (a phone's Notifications page: its rows), and only while he has not moved on: a
// later opening or tab never gets it.

function MentionCards({ list, onJump, unread, onDismiss, place }: { list: Mention[]; onJump: Jump; /** The mention he comes back to: drawn at once, with a screen below it. */ place?: string } & CardMentions) {
  const state = useStore((d) => d.state)
  const groups = new Map<string, Mention[]>()
  for (const item of list) {
    const messages = groups.get(item.channel.id) ?? []
    messages.push(item)
    groups.set(item.channel.id, messages)
  }
  const kept = place === undefined ? 0 : Array.from(groups.values()).findIndex(messages => messages.some(m => m.message.id === place))
  const cards = useFirstRows(true, groups.size, place === undefined ? 0 : kept < 0 ? Infinity : kept + 1 + Math.ceil(innerHeight / CARD_LOW), CARD_LOW)
  if (!groups.size) return <Empty icon="bell" title="No mentions" />
  return <>{Array.from(groups).slice(0, cards).map(([id, messages]) => {
    const channel = state?.channels.find(c => c.id === id) ?? state?.threads.find(c => c.id === id)
    return channel ? <UnreadChat key={id} channel={channel} mentions={messages} onJump={onJump} unread={unread} onDismiss={onDismiss} /> : messages.map(m => <MentionRow key={m.message.id} m={m} unread={!!unread?.(m)} onJump={onJump} showServer onDismiss={onDismiss} />)
  })}</>
}

function Unreads({ chats, onJump }: { chats: Channel[]; onJump: Jump }) {
  const { failed, retry } = useUnreadFailed()
  const cards = useFirstRows(true, Math.min(chats.length, UNREAD_CHATS), 0, CARD_LOW)
  if (!chats.length) return <Empty done icon="check" title="No unread messages">Chats with messages you have not read show here.</Empty>
  return (
    <>
      {failed && <NotLoaded line reads={retry} meanwhile={null}>Couldn't load the unread messages.</NotLoaded>}
      {chats.slice(0, Math.min(cards, UNREAD_CHATS)).map((c) => (
        <UnreadChat key={c.id} channel={c} onJump={onJump} />
      ))}
      {chats.length > UNREAD_CHATS && cards >= UNREAD_CHATS && <p className="panel-note">{`${chats.length - UNREAD_CHATS} more ${chats.length - UNREAD_CHATS === 1 ? 'chat' : 'chats'} with unread messages`}</p>}
    </>
  )
}

/** A list in a panel that is still read, or could not be. */
export function InboxRead({ error, retry, line, of = 'inbox', wait = <Outlines of={of} label="Loading inbox" /> }: { error: string | null; retry: () => void; /** Others stand beside it (NotLoaded.tsx). */ line?: boolean; of?: OutlineOf; /** What stands here while it is read, where that is no list of the Inbox. */ wait?: ReactNode }) {
  return error ? <NotLoaded line={line} reads={retry} meanwhile={line ? null : wait}>{error}</NotLoaded> : wait
}

/** A tab the Inbox was opened for (a link): it wins over the tab the Inbox was left on (tab-memory.ts). */
export type InboxStart = 'you' | 'mentions'
// The inbox (bell in the user panel): everything that wants you, across every server:
// sessions waiting on you or failed, then mentions.
export function InboxPanel({ onClose, onJump, onOpen, onForm, guildId, start, opened }: { onClose: () => void; onJump: Jump; onOpen: (id: string) => void; onForm: (form: OpenForm) => void; guildId?: string; start?: InboxStart; opened?: number }) {
  const source = useMentions()
  const { list, error, unread, canDismiss, dismiss } = source
  const machineName = useMachineName()
  const alerts = useInboxAlerts()
  const { needs } = alerts
  const [marking, setMarking] = useState(false)
  const [feedback, setFeedback] = useState<{ viewer: string; text: string; undo?: () => void; error?: boolean } | null>(null)
  const feedbackOffer = useOffer(feedback, () => setFeedback(null))
  // `row`: the phone's notification row these keys remove, which takes focus when Undo brings it back.
  // `mention`: the mention that same row stands for, removed and brought back with it.
  const write = async (keys: string[], undo?: number, row?: string, mention?: Mention) => {
    const { viewer } = alerts
    setMarking(true)
    const result = await acknowledge(viewer, keys, undo)
    setMarking(false)
    if (!result) return
    if (mention && !result.error) undo ? source.restore([mention]) : void dismiss([mention], true)
    if (result.error) setFeedback({ viewer, text: result.error, error: true })
    else setFeedback(undo ? null : { viewer, text: row ? 'Notification removed' : keys.length === 1 ? 'Alert dismissed' : `${keys.length} alerts dismissed`, undo: () => { if (row) focusWhenBack(row); void write(keys, result.revision, row, mention) } })
  }
  const mark = (ids: string[], row?: string, mention?: Mention) => {
    if (marking || !ids.length || !ids.every(id => alerts.digests.has(id))) return
    void write(ids.map(id => alerts.digests.get(id)!), undefined, row, mention)
  }
  const alertRow = (identity: string, title: string, says: Says, content: ReactNode) => {
    if (!alerts.supported) return <Fragment key={identity}>{content}</Fragment>
    const action = <button type="button" className="icon-button alert-dismiss" disabled={marking || !alerts.digests.has(identity)}
      aria-label={`Dismiss ${title} from Inbox`} title="Dismiss from Inbox" onClick={() => void mark([identity])}>
      <Icon name="close" />
    </button>
    return <TextRow says={says} className="inbox-alert" key={`${alerts.viewer}:${identity}`}>
      <NotificationRow label={title} desk={action} held={[
        { id: 'dismiss', label: 'Dismiss', icon: 'close', tone: 'destructive', disabled: marking || !alerts.digests.has(identity), run: () => void mark([identity]) },
      ]}>{content}</NotificationRow>
    </TextRow>
  }
  const unreadCount = list?.filter(unread).length ?? 0
  // Agents' requests: pending first, then what was decided in the last 15 minutes.
  const allRequests = useStore((d) => d.requests)
  const now = Date.now()
  // An approved invite stays while its pairing code can still be sent.
  const requests = allRequests.filter((r) => (r.status === 'pending' && r.expires_at > now) || (r.decided_at ?? 0) > now - 15 * 60_000 || inviteOf(r)?.code)
  const pendingCount = requests.filter((r) => r.status === 'pending').length
  const reminders = useStore((d) => d.reminders) ?? []
  const due = reminders.filter(isDue).reverse()
  const upcoming = reminders.filter((r) => !isDue(r))
  const more = alerts.count - needs.length
  const bookmarks = useStore((d) => d.bookmarks) ?? []
  const reads = useStore(d => d.inboxReads)
  const lists = ['bookmarks', 'reminders', 'requests'] as const
  const listStatus = (key: typeof lists[number], line = false) => {
    const status = reads?.[key]
    if (!status || status === 'ready') return null
    return <InboxRead line={line} of="saved" error={status === 'failed' ? `Couldn't load ${key}.` : null} retry={() => void store.loadInboxList(key).catch(() => {})} />
  }
  const failed = lists.find(key => reads?.[key] === 'failed')
  const pending = lists.some(key => reads?.[key] === 'loading')
  // One cause, one note: with the mentions unread too, their Retry reads every list that failed.
  const retryAll = () => {
    source.retry()
    for (const key of lists) if (reads?.[key] === 'failed') void store.loadInboxList(key).catch(() => {})
  }
  // For you is drawn from the top as far as it is known, with one outline where it goes on: what is still
  // read never comes in above a row that stands. Once drawn a part stays, also while it is read again.
  const online = useStore(d => d.online)
  const agentsRead = useStore(d => d.sessionsRead)
  const agentsFailed = useFleetFailed()
  const read = (key: typeof lists[number], rows: number) => reads?.[key] !== 'loading' || rows > 0
  const agentsKnown = !alerts.loading && (agentsRead || agentsFailed || !online)
  const parts = { reminders: read('reminders', reminders.length), requests: read('requests', requests.length), agents: agentsKnown, mentions: !!list || !!error }
  const stood = useRef<{ viewer: string; parts: Set<string> }>({ viewer: alerts.viewer, parts: new Set() })
  if (stood.current.viewer !== alerts.viewer) stood.current = { viewer: alerts.viewer, parts: new Set() }
  let reached = true
  const drawn = Object.fromEntries(Object.entries(parts).map(([part, ready]) => {
    reached &&= ready || stood.current.parts.has(part)
    if (reached && online) stood.current.parts.add(part)
    return [part, reached]
  })) as Record<keyof typeof parts, boolean>
  const reading = !drawn.mentions || (!list && !error)
  // For you (what wants him) or Unreads (every chat he has not read), as Discord's inbox.
  const desktop = useDesktop()
  type Destination = 'bookmarks' | 'reminders' | 'scheduled'
  type InboxTab = 'you' | 'unreads' | 'mentions' | Destination
  // Bookmarks and Reminders are tabs on a computer. A phone's and a touch tablet's Inbox is one page,
  // Discord's iPhone Notifications (a tablet's in its popover from the bell):
  // Bookmarks and Reminders open from its head, the rest from More.
  const page = !desktop
  const offered: InboxTab[] = desktop ? ['you', 'unreads', 'mentions', 'bookmarks', 'reminders'] : ['you']
  // What waits for him in For you, by id. The bell counts these, so the tab he left gives way to For
  // you while one arrived since he last had the Inbox open (as Agents gives way to Waiting).
  const waiting = useStore(d => [
    ...d.requests.filter(r => r.status === 'pending' && r.expires_at > Date.now()).map(r => `request:${r.id}`),
    ...(d.reminders ?? []).filter(r => r.due).map(r => `reminder:${r.id}`),
  ].join('\n'))
  const waits = [...(waiting ? waiting.split('\n') : []), ...alerts.keys.map(k => `alert:${k}`)]
  // A bookmark he opened from a phone's or a tablet's Bookmarks page: that page comes back with the Inbox.
  const [tab, setTab] = useState<InboxTab>(() => (page ? (placeFor('bookmarks') ? 'bookmarks' : undefined) : start) ?? keptTab('inbox', offered, waits) ?? 'you')
  const savedBody = useRef<HTMLDivElement>(null)
  usePlaceBack('bookmarks', savedBody, tab === 'bookmarks' && bookmarks.length > 0)
  // A tab a link or the Mentions entry opened is the app's pick, not his: only a tab chosen in the Inbox is kept.
  const [chosen, setChosen] = useState(!start)
  const choose = (next: InboxTab) => { setChosen(true); setTab(next) }
  // Phone More opens a child of For you. Its Back belongs to this Inbox,
  // not the page behind it. Keep the reading anchor local to this opening.
  const notificationsBody = useRef<HTMLDivElement>(null)
  const place = useRef<{ top: number; id?: string; y?: number; granted: () => boolean } | null>(null)
  // The child is a new panel (its own key), so what he went in by (More, or a phone head's Bookmarks
  // or Reminders) is drawn again on the way back.
  const moreButton = useRef<HTMLButtonElement>(null)
  const wentIn = useRef<HTMLElement | null>(null)
  const enter = (target: Destination, opener: HTMLElement | null = moreButton.current) => {
    wentIn.current = marked(opener)
    const body = notificationsBody.current
    if (body) {
      const { top, bottom } = body.getBoundingClientRect()
      const row = [...body.querySelectorAll<HTMLElement>('[data-mention]')].find(el => {
        const rect = el.getBoundingClientRect()
        return rect.bottom > top && rect.top < bottom
      })
      place.current = { top: body.scrollTop, id: row?.dataset.mention, y: row && row.getBoundingClientRect().top - top, granted: grantGuard() }
    }
    choose(target)
  }
  // Back closes it as any panel (PanelFrame), and it goes off as it came.
  const child = !desktop && (tab === 'bookmarks' || tab === 'reminders' || tab === 'scheduled')
  const goBack = () => choose('you')
  useKeepTab('inbox', offered.includes(tab) ? tab : 'you', chosen, waits)
  useLayoutEffect(() => {
    if (child) return
    const from = wentIn.current && openerNow(wentIn.current)
    wentIn.current = null
    const active = document.activeElement
    if (from && (!active || active === document.body || !active.isConnected)) from.focus({ preventScroll: true })
    const body = notificationsBody.current, at = place.current
    place.current = null
    if (!body || !at?.granted()) return
    const row = at.id && body.querySelector<HTMLElement>(`[data-mention="${CSS.escape(at.id)}"]`)
    if (row && at.y !== undefined) body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - at.y
    else body.scrollTop = at.top
  }, [child])
  const [compact, setCompact] = useState(start === 'mentions')
  // A link while the Inbox is open (a new `opened`) moves it to the link's tab, as a fresh opening
  // would; his filters and chosen place are not the tab's, so they stay.
  const linked = useRef(opened)
  useEffect(() => {
    if (opened === linked.current) return
    linked.current = opened
    if (!start || page) return
    setChosen(false)
    setTab(start)
    if (start === 'mentions') setCompact(true)
  }, [opened, start])
  const [chosenPlace, setOnly] = useState<string | null>(null)
  // A place he chose that is not offered now (left, access gone, a read that lacks it for a moment) stops
  // limiting the list, as the chip says; his choice stays, so a place that comes back is limited to again.
  const placesNow = useStore((d) => mentionPlaces(Boolean(d.state?.private_channels)).map((g) => g.id).join())
  const only = chosenPlace && placesNow.split(',').includes(chosenPlace) ? chosenPlace : null
  const mentionBody = useRef<HTMLDivElement>(null)
  // The list the place is kept for: Mentions' cards, or a phone's one page.
  const placeBody = page ? notificationsBody : mentionBody
  const jumpFromCard: Jump = (channelId, id) => {
    const body = placeBody.current
    const row = body?.querySelector(`[data-mention="${CSS.escape(id)}"]`)
    keepPlace('mentions', body, row, id)
    onJump(channelId, id)
  }
  const returning = useRef<ListPlace | undefined | null>(null)
  const [placed, setPlaced] = useState(false)
  if (returning.current === null) returning.current = takePlace('mentions')
  // A key or a press before the list is back is him moving on: the anchor goes.
  useEffect(() => {
    if (!returning.current) return
    const moved = () => { returning.current = undefined }
    document.addEventListener('keydown', moved, true)
    document.addEventListener('pointerdown', moved, true)
    return () => {
      document.removeEventListener('keydown', moved, true)
      document.removeEventListener('pointerdown', moved, true)
    }
  }, [])
  useLayoutEffect(() => {
    const at = returning.current
    if (!at) return
    if (page ? tab !== 'you' : tab !== 'mentions' || compact) { returning.current = undefined; return }
    const body = placeBody.current
    if (!body || !list) return
    // A list kept from last time is here before the panel has its place: hidden until then, it has not its
    // height yet and takes no focus. The panel is placed in the pass that follows this one.
    if (!placed && getComputedStyle(body).visibility === 'hidden') return setPlaced(true)
    returning.current = undefined
    if (at.grant !== grantOf(store.data)) return
    const row = body.querySelector(`[data-mention="${CSS.escape(at.id)}"]`)
    restorePlace(body, at, row)
    if (!row) return
    row.querySelector<HTMLElement>('.cm-jump, .cm-main[tabindex], .notif-open')?.focus({ preventScroll: true })
  }, [tab, compact, list, placed])
  const messageTab = tab === 'you' || tab === 'unreads' || tab === 'mentions'
  // A disappearing card (or an access refresh replacing the entire list)
  // must not give the next Enter to another action or typing to the chat.
  const inboxTabs = useRef<HTMLDivElement>(null)
  const inboxAction = useRef<{ action: Element; list: Element; row: boolean } | null>(null)
  const inboxRows = {
    ...liveRows,
    onFocus: (e: React.FocusEvent<HTMLDivElement>) => {
      const list = e.currentTarget
      if (list.contains(e.target)) inboxAction.current = { action: e.target, list, row: rowControl(e.target, list) }
    },
    onBlur: (e: React.FocusEvent<HTMLDivElement>) => { if (e.relatedTarget) inboxAction.current = null },
  }
  useLayoutEffect(() => {
    const lost = inboxAction.current
    if (!lost || lost.action.isConnected) return
    inboxAction.current = null
    // A sliding row's control on a list that stays goes to that list, as in every other list (liveRows).
    if (lost.row && lost.list.isConnected) return
    if (messageTab && document.activeElement === document.body) inboxTabs.current?.focus({ preventScroll: true })
  })
  const [include, setInclude] = useState({ everyone: true, roles: true, servers: true })
  const [filters, setFilters] = useState<SheetAt | null>(null)
  const filter = (key: keyof typeof include, label: string) => ({ label, check: desktop, toggle: !desktop, checked: include[key], run: () => setInclude(prev => ({ ...prev, [key]: !prev[key] })) })
  const state = useStore(d => d.state)
  const notifications = !desktop && tab === 'you'
  // A phone's Inbox keeps one head on every tab: More at its end, with the pages it leads to; the
  // mention filters in it where they filter (For you). Mentions' grouping is a mark beside it.
  const headMore = !desktop
  const restrictServer = desktop && guildId && !include.servers
  const filtered = (notifications || (desktop && tab === 'mentions')) && (!include.everyone || !include.roles || !!restrictServer)
  // An explicit @user still counts when the same post also pings a role or everyone.
  const scoped = tab === 'mentions' && compact && only ? list?.filter(m => (isDm(m.channel) ? DM_GUILD : store.guildOf(m.channel.id)) === only) : list
  const visible = filtered && state ? scoped?.filter(({ channel, message }) => {
    if (restrictServer && (isDm(channel) || store.guildOf(channel.id) !== guildId)) return false
    if (!message.mention_everyone && !message.mention_roles?.length) return true
    return mentionsUser({ ...message, mention_everyone: include.everyone && message.mention_everyone }, state.me.id, include.roles ? rolesHere(state, channel.id) : [])
  }) : scoped
  // Every mention there is, hidden by his filters: the empty state says so, not that there are none.
  const hidden = filtered && !!scoped?.length && !visible?.length
  const chats = useUnreadChats()
  // The header counts the shown tab, as its own label does: what waits in For you, the chats in
  // Unreads, the unread mentions, the due reminders. Never every tab at once.
  const shownCount = tab === 'you' ? due.length + pendingCount + needs.length + more
    : tab === 'unreads' ? chats.length
      : tab === 'mentions' ? unreadCount
        : tab === 'reminders' ? due.length : 0
  const readAll = tab === 'unreads' ? chats.map((c) => c.id) : [...new Set((visible ?? []).filter(unread).map((m) => m.channel.id))]
  const readAlerts = tab === 'you' && alerts.supported ? alerts.keys : []
  const hasUnread = readAll.length > 0 || readAlerts.length > 0
  const markAll = () => {
    if (readAlerts.length) void mark(readAlerts)
    if (readAll.length) store.markAllSeen(readAll)
  }
  // A phone's Mark All as Read is in More's sheet, over the list: it reads what was listed when the
  // sheet opened (its alerts, and each chat as far as it was), never what came in under it.
  const [listedAtMore, setListedAtMore] = useState<{ alerts: string[]; chats: string[]; listed: ListedChats } | null>(null)
  const openMore = (at: SheetAt) => {
    // Only chats with a newest message then: one with none had nothing listed to read.
    const chats = readAll.filter(id => store.last(id))
    setListedAtMore(page ? { alerts: readAlerts, chats, listed: { upTo: Object.fromEntries(chats.map(id => [id, store.last(id)!])), mentions: Object.fromEntries(chats.map(id => [id, store.data.mentions[id] ?? 0])) } } : null)
    setFilters(at)
  }
  const markListed = () => {
    if (!listedAtMore) return
    const still = listedAtMore.alerts.filter(id => alerts.digests.has(id))
    if (still.length) void mark(still)
    if (listedAtMore.chats.length) store.markAllSeen(listedAtMore.chats, listedAtMore.listed)
  }
  // Ctrl+Shift+E (Cmd on a Mac) while it is open: its top entry read, as Discord's. The top unread
  // chat on Unreads; the first alert on For you, then the newest unread mention.
  const top = useRef<() => void>(() => {})
  top.current = () => {
    if (!messageTab) return
    if (tab === 'unreads') return chats[0] && store.markSeen(chats[0].id)
    if (readAlerts.length) return void mark([readAlerts[0]!])
    const m = visible?.find(unread)
    if (m) store.markSeen(m.channel.id, m.message.id)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || keyOf(e) !== 'e') return
      e.preventDefault()
      if (!e.repeat) top.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // A phone: Discord's Notifications page. What asks for him first (requests he answers in place,
  // reminders due), then Recent Activity, newest first: mentions and agents waiting on him or failed,
  // each a notification row (Notifications.tsx); a hold has Remove Notification and the rest.
  const ctx = useInboxWords(onJump)
  const { openMention, removeMention } = useStable({
    openMention: (m: Mention) => jumpFromCard(m.channel.id, m.message.id),
    // Undone from the Undo line, as an agent's alert is: a slip costs nothing (Discord has no Undo).
    removeMention: (m: Mention) => {
      // Said once the hub has answered, as it is: removed (with Undo), or not.
      const viewer = alerts.viewer
      void dismiss([m], true)?.then(done => {
        if (done === 'done') setFeedback({ viewer, text: 'Notification removed', undo: () => { focusWhenBack(m.message.id); setFeedback(null); source.restore([m]) } })
        else if (done !== 'unsent') setFeedback({ viewer, text: 'Could not remove the notification', error: true })
      })
    },
  })
  const remove = (identity: string, row: string, mention?: Mention): RowAction[] => alerts.supported ? [{ id: 'remove', label: 'Remove Notification', icon: 'trash', tone: 'neutral', run: () => void mark([identity], row, mention), disabled: marking || !alerts.digests.has(identity) }] : []
  // An agent that asks him by name sends a message which waits for him and is a mention (its buttons may follow in one
  // of their own): one row,
  // the waiting one, with the message whole. Removing it removes both.
  const asked = new Map(!page ? [] : needs.flatMap((need) => {
    const s = need.kind === 'session' && need.session.state === 'waiting' ? need.session : null
    const m = s?.ask && list?.find(m => m.message.id === saidIn(s.ask))
    return m ? [[s!.id, m] as const] : []
  }))
  const askedIds = new Set([...asked.values()].map(m => m.message.id))
  const whereOf = (project: string | null | undefined, machine: string | null | undefined) => sideBySide([project && `#${project}`, machine && machineName(machine)])
  const needRow = (need: Need): { title: string; state: SessionSummary['state']; asks: string; says: Says; failed?: boolean; where: string; opens?: string; open: () => void } => {
    switch (need.kind) {
    case 'session': {
      const s = need.session
      return { title: plain(s.title), state: s.state, asks: askWords(s.ask) || s.error ? plain(askWords(s.ask) || failureLine(s, s.error) || '') : '', says: () => wordsIn(askWords(s.ask) || failureLine(s, s.error)), failed: !s.ask, where: whereOf(s.project, s.machine), opens: s.id, open: () => onOpen(s.id) }
    }
    case 'form': {
      const { form } = need, asks = [form.title, formAsks(form)]
      return { title: plain(formThread(store.data, form)), state: 'waiting', asks: sideBySide(asks), says: () => justText(asks.join(' · ')), where: whereOf(store.data.sessions[form.thread_id]?.project, form.machine), open: () => onForm(form) }
    }
    }
  }
  const machineFace = (machine: string | undefined | null, name: string, id: string) => <Avatar id={(state && machineBotId(state, machine)) ?? id} name={name} size="panel" machine={machine} />
  const needNotice = (need: Need & { identity: string }): { at: number; id: string; node: ReactNode } => {
    const { identity } = need
    switch (need.kind) {
    case 'session': {
      const s = need.session
      const m = asked.get(s.id)
      const who = s.machine ? machineName(s.machine) : 'An agent'
      // Keyed by what it asks (its occurrence) and whose it is, as the alert rows: a new question is a
      // new row, so a sheet held open on the old one goes with it and cannot remove the new one.
      return { at: Date.parse(s.since) || 0, id: s.ask?.messageId ?? `session:${s.id}`, node: <NotificationItem key={`s:${alerts.viewer}:${identity}`} id={s.ask?.messageId ?? `session:${s.id}`} opens={m?.channel.id ?? s.id} who={who}
        avatar={machineFace(s.machine, who, s.id)}
        did={s.state === 'failed' ? 'failed in' : 'is waiting for you in'} where={plain(s.title)} at={s.since} wordless={!(m?.message.content || askWords(s.ask) || s.error)} onOpen={() => m ? jumpFromCard(m.channel.id, m.message.id) : onOpen(s.id)}
        says={() => (m && wordsOf(m.message)) || wordsIn(askWords(s.ask) || failureLine(s, s.error))}
        actions={[...remove(identity, s.ask?.messageId ?? `session:${s.id}`, m), ...(m ? [readOrNot(m, unread(m))] : [{ id: 'open', label: 'Open', icon: 'chat', run: () => onOpen(s.id) } satisfies RowAction])]}>
        {m && <Previewed id={m.message.id} />}
        {m?.message.content || s.ask?.text || s.ask?.before ? <Markdown text={(m && (permissionWords(m.message.content) ?? m.message.content)) || s.ask!.text || s.ask!.before!} ctx={ctx} /> : askWords(s.ask) || failureLine(s, s.error)}
      </NotificationItem> }
    }
    case 'form': {
      const { form } = need, id = `form:${form.thread_id}:${form.id}`, who = machineName(form.machine), open = () => onForm(form)
      return { at: Date.parse(form.at) || 0, id, node: <NotificationItem key={`f:${alerts.viewer}:${identity}`} id={id} who={who} avatar={machineFace(form.machine, who, form.thread_id)}
        did={formDid(form)} where={plain(formThread(store.data, form))} at={form.at} onOpen={open} says={() => justText(form.title)} actions={[...remove(identity, id), { id: 'open', label: 'Open', icon: 'chat', run: open }]}>
        {form.title}
      </NotificationItem> }
    }
    }
  }
  const activity = page && tab === 'you' && drawn.mentions ? [
    ...needs.map(needNotice),
    ...(visible ?? []).filter(m => !askedIds.has(m.message.id)).map((m) => ({ at: Date.parse(m.message.timestamp) || 0, id: m.message.id, node: <MentionNotification key={m.message.id} m={m} ctx={ctx} unread={unread(m)} onOpen={openMention} onRemove={canDismiss ? removeMention : undefined} /> })),
  ].sort((a, b) => b.at - a.at).concat(alerts.sections.flatMap(section => section.rows.map(a => ({ at: 0, id: a.identity, node: (
    <NotificationItem key={`x:${alerts.viewer}:${a.identity}`} id={a.identity} who={a.says?.who ?? section.title ?? section.id} avatar={<span className="notif-glyph"><Icon name={a.says ? 'key' : 'apps'} size={24} /></span>}
      did={a.says?.did ?? (a.failed ? 'flagged a failed run in' : 'flagged a question in')} where={a.says?.where ?? a.title} onOpen={() => onOpen(`x:${section.id}`)}
      says={() => (a.text ? justText(a.text) : null)}
      actions={[...remove(a.identity, a.identity), { id: 'open', label: 'Open', icon: 'chat', run: () => onOpen(`x:${section.id}`) }]}>
      {a.text}
    </NotificationItem>
  ) })))) : []
  // The place he comes back to is drawn at once, with a screen below it; gone from the list, all of it is.
  const kept = returning.current ? activity.findIndex(a => a.id === returning.current!.id) : undefined
  const rows = useFirstRows(page, activity.length, kept === undefined ? 0 : kept < 0 ? Infinity : kept + 14)
  const held = rows < activity.length
  if (tab === 'scheduled') return <ScheduledPanel onClose={goBack} onJump={onJump} onOpen={onOpen} />
  // One note for all that failed: in the middle of the panel where nothing is known of what waits for him, else a line.
  const blank = !requests.length && !needs.length && !more && !due.length && !list?.length && (page ? !activity.length : !reminders.length && !bookmarks.length)
  const allFailed = agentsFailed && Boolean(error || failed)
  const agentsNote = agentsFailed && !allFailed && <NotLoaded line={!blank} reads={readFleetAgain} meanwhile={blank ? <Outlines of="card" label="Loading agents" /> : null}>Couldn't load the agents that wait for you.</NotLoaded>
  const readNote = allFailed ? <InboxRead line={!blank} error={blank ? "Couldn't load your Inbox." : "Couldn't load all of your Inbox."} retry={() => { retryAll(); readFleetAgain() }} />
    : error ? <InboxRead line={!blank} error={error} retry={retryAll} /> : null
  const phoneBody = (
    <StillRows className="panel-body notifications" ref={notificationsBody} {...inboxRows}>
      {alerts.failed && <NotLoaded line meanwhile={null}>Couldn't check dismissed alerts.</NotLoaded>}
      {drawn.requests && <>
        {requests.map((r) => <RequestCard key={r.id} request={r} />)}
        {due.map((r) => <ReminderRow key={r.id} reminder={r} due onJump={onJump} onOpen={onOpen} />)}
        {extensions.map((e) => e.InboxSection && <e.InboxSection key={e.id} onOpen={onOpen} />)}
      </>}
      {activity.length > 0 && <div className="panel-section notif-section">Recent Activity</div>}
      {activity.slice(0, rows).map(a => a.node)}
      {drawn.mentions && !!list?.length && !visible?.length && <p className="panel-note">No mentions match your filters.</p>}
      {held ? null : reading ? <>
        <Outlines of="notice" bare={activity.length > 0} label="Loading inbox" />
      </> : <>
        {readNote}
        {agentsNote}
        {!readNote && failed && listStatus(failed, !blank)}
      </>}
      {!reading && !failed && !error && !agentsNote && due.length === 0 && requests.length === 0 && activity.length === 0 && !list?.length && (
        !pending ? <Empty done icon="bell" title="You're all caught up">Mentions and whatever waits for you show here.</Empty> : <Outlines of="notice" label="Loading inbox" />
      )}
    </StillRows>
  )
  return (
    <Panel
      key={child ? tab : 'inbox'}
      // A phone's is Discord's Notifications page: its name, no icon, no count (Recent Activity says it).
      title={!page ? 'Inbox' : tab === 'bookmarks' ? 'Bookmarks' : tab === 'reminders' ? 'Reminders' : 'Notifications'}
      icon={page ? undefined : 'inbox'}
      kind="inbox"
      whole
      count={page ? undefined : shownCount}
      onClose={child ? goBack : onClose}
      pushed={child}
      anchor=".inbox-button, .user-panel-more"
      extra={
        messageTab ? <>
          {tab === 'mentions' && <button className={desktop ? 'icon-button inbox-read-all' : 'icon-button'} aria-label={compact ? 'Show mention cards' : 'Group mentions'} title={compact ? 'Show mention cards' : 'Group mentions'} onClick={() => setCompact(v => !v)}><Icon name={compact ? 'inbox' : 'feed'} /></button>}
          {desktop && tab === 'mentions' && <button className="icon-button inbox-read-all" aria-label="Filter mentions" title="Filter mentions" aria-pressed={filtered} aria-haspopup="menu" aria-expanded={!!filters} onClick={e => setFilters(below(e.currentTarget))}><Icon name="filter" /></button>}
          {page && tab === 'you' && <>
            <button className="icon-button" aria-label="Bookmarks" title="Bookmarks" onClick={(e) => enter('bookmarks', e.currentTarget)}><Icon name="bookmark" /></button>
            <button className="icon-button" aria-label="Reminders" title="Reminders" onClick={(e) => enter('reminders', e.currentTarget)}><Icon name="clock" /></button>
          </>}
          {(desktop || (!page && hasUnread)) && <button key={JSON.stringify(readAlerts)} className={`${desktop ? 'icon-button' : 'button'} inbox-read-all cm-read-all`} aria-label="Mark all read" title="Mark all read" disabled={!hasUnread || marking || (tab === 'you' && alerts.loading) || readAlerts.some(id => !alerts.digests.has(id))} onClick={markAll}>
          {desktop ? <Icon name={tab === 'unreads' ? 'doubleTick' : 'check'} /> : 'Mark all read'}
        </button>}
        {headMore && <button ref={moreButton} className="icon-button" aria-label="More" aria-haspopup="menu" aria-expanded={!!filters} onClick={e => openMore(below(e.currentTarget))}>
          <Icon name="more" />
        </button>}
        </> : undefined
      }
    >
      {filters && <Sheet opening={filters} spec={headMore ? { title: 'Notifications', at: filters, groups: [...(notifications ? [[
        { ...filter('roles', 'Show Role Mentions'), icon: 'at' as const },
        { ...filter('everyone', 'Show Indirect Mentions'), icon: 'bell' as const, sub: '@here and @everyone' },
      ]] : []), [
        ...(page && listedAtMore && (listedAtMore.alerts.length || listedAtMore.chats.length) ? [{ ...readItem(markListed, W.markAllAsRead), disabled: marking || alerts.loading }] : []),
        { label: 'Bookmarks', icon: 'bookmark', run: () => enter('bookmarks') },
        { label: 'Reminders', icon: 'clock', run: () => enter('reminders') },
        { label: 'Scheduled Messages', icon: 'calendar', run: () => enter('scheduled'), disabled: store.data.reminders === null },
        { label: W.notificationSettings, icon: 'bell', leads: true, run: () => sessionActions.settings?.('notifications') },
      ]] } : { title: 'Filter mentions', at: filters, groups: [[
        filter('everyone', 'Include @everyone Mentions'),
        filter('roles', 'Include @role Mentions'),
        ...(guildId ? [filter('servers', 'Include All Servers')] : []),
      ]] }} onClose={() => setFilters(null)} />}
      {!page && <div className="panel-meta inbox-tabs" ref={inboxTabs} tabIndex={-1} onKeyDown={e => {
        // Suppress type-anywhere only while focus is parked here.
        if (e.target === e.currentTarget && writes(e) && !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault()
      }}>
        <PanelTabs instant={desktop} label="Inbox" value={tab} onChange={choose} tabs={[
          { id: 'you', label: 'For you' },
          { id: 'unreads', label: <>Unreads{chats.length > 0 && <span className="num"> {chats.length}</span>}</> },
          { id: 'mentions', label: <span title={unreadCount ? `${unreadCount} unread ${unreadCount === 1 ? 'mention' : 'mentions'}` : undefined}>Mentions</span> },
          ...(desktop || tab === 'bookmarks' ? [{ id: 'bookmarks' as const, label: 'Bookmarks' }] : []),
          ...(desktop || tab === 'reminders' ? [{ id: 'reminders' as const, label: 'Reminders' }] : []),
        ]} />
      </div>}
      {tab === 'bookmarks' ? <StillRows ref={savedBody} className="panel-body" {...inboxRows}>{bookmarks.length ? bookmarks.map(b => <BookmarkRow key={b.message.id} bookmark={b} onJump={onJump} />) : listStatus('bookmarks') ?? <Empty icon="bookmark" title="No bookmarks" />}</StillRows>
      : tab === 'reminders' ? <StillRows className="panel-body" {...inboxRows}>{reminders.length ? [...due, ...upcoming].map(r => <ReminderRow key={r.id} reminder={r} due={isDue(r)} fullText onJump={onJump} onOpen={onOpen} />) : listStatus('reminders') ?? <Empty icon="clock" title="No reminders" />}</StillRows>
      : tab === 'mentions' && !visible ? <div className="panel-body" {...liveRows}><InboxRead error={error} retry={source.retry} /></div>
      : tab === 'mentions' && compact ? <CompactMentions source={{ ...source, list: visible }} only={only} setOnly={setOnly} onJump={onJump} hidden={hidden} />
        : tab === 'mentions' ? <StillRows className="panel-body" ref={mentionBody} {...inboxRows}>{error && <InboxRead line error={error} retry={source.retry} />}{hidden ? <Empty icon="at" title="No mentions match your filters" /> : <MentionCards list={visible ?? []} place={returning.current?.id} onJump={jumpFromCard} unread={unread} onDismiss={canDismiss ? dismiss : undefined} />}</StillRows> : tab === 'unreads' ? (
          <StillRows className="panel-body" {...inboxRows}>
          <Unreads chats={chats} onJump={onJump} />
        </StillRows>
      ) : page ? phoneBody : (
        <StillRows className="panel-body" ref={notificationsBody} {...inboxRows}>
          {alerts.failed && <NotLoaded line meanwhile={null}>Couldn't check dismissed alerts.</NotLoaded>}
        {drawn.reminders && reminders.length > 0 && (
          <div className="panel-section">
            Reminders {due.length > 0 && <span className="num">{due.length}</span>}
          </div>
        )}
        {drawn.reminders && [...due, ...upcoming].map((r) => (
          <ReminderRow key={r.id} reminder={r} due={isDue(r)} onJump={onJump} onOpen={onOpen} />
        ))}
        {drawn.requests && requests.length > 0 && (
          <div className="panel-section">
            Requests {pendingCount > 0 && <span className="num">{pendingCount}</span>}
          </div>
        )}
        {drawn.requests && requests.map((r) => (
          <RequestCard key={r.id} request={r} />
        ))}
        {drawn.agents && <>
        {agentsNote}
        {needs.length > 0 && (
          <div className="panel-section">
            {STATE_WORDS.waiting} <span className="num">{needs.length}</span>
          </div>
        )}
        {needs.map((need) => { const n = needRow(need); return alertRow(need.identity, n.title, n.says,
          <button className="result thread-row" data-opens={n.opens} onClick={n.open}>
            <span className="link-title">
              <i className={`st ${n.state}`} />
              <b dir="auto">{n.title}</b>
              <span className="ov-age title-age num">{ageIn(Date.now() - Date.parse(needAt(need)))}</span>
            </span>
            {/* What it needs of him comes first, in up to two lines; where it is, under that. */}
            {n.asks && <span className={`needs-ask${n.failed ? ' failed' : ''}`} dir={directionOf(n.asks)}>{n.asks}</span>}
            <span className="result-where" dir="auto">{n.where}</span>
          </button>
        ) })}
        {alerts.sections.map(section => section.rows.length > 0 && <Fragment key={section.id}>
          <div className="panel-section">{section.title} <span className="num">{section.rows.length}</span></div>
          {section.rows.map(a => alertRow(a.identity, a.title, () => (a.text ? justText(a.text) : null),
            <button className="result thread-row" onClick={() => onOpen(`x:${section.id}`)}>
              <span className="link-title"><i className={`st ${a.failed ? 'failed' : 'waiting'}`} /><b dir="auto">{a.title}</b></span>
              <span className="result-where" dir="auto">{a.text}</span>
            </button>
          ))}
        </Fragment>)}
          {extensions.map((e) => e.InboxSection && <e.InboxSection key={e.id} onOpen={onOpen} />)}
        </>}
        {reading ? <InboxRead of="inbox mentions" error={null} retry={source.retry} /> : <>
          {notifications && !!list?.length && !visible?.length && <p className="panel-note">No mentions match your filters.</p>}
          {(visible?.length ?? 0) > 0 && (
            <div className="panel-section">
              Mentions <span className="num">{visible!.length}{(list?.length ?? 0) >= MENTIONS_AT_MOST ? '+' : ''}</span>
          </div>
        )}
          {desktop && visible?.length ? <MentionCards list={visible} onJump={onJump} unread={unread} onDismiss={canDismiss ? dismiss : undefined} /> : visible?.map((m) => <MentionRow key={m.message.id} m={m} unread={unread(m)} onJump={onJump} showServer {...(canDismiss && { onDismiss: dismiss })} />)}
          {readNote}
        {bookmarks.length > 0 && (
          <div className="panel-section">
            Bookmarks <span className="num">{bookmarks.length}</span>
          </div>
        )}
        {bookmarks.map((b) => (
          <BookmarkRow key={b.message.id} bookmark={b} onJump={onJump} />
        ))}
        {!readNote && failed && listStatus(failed, !blank)}
        {!failed && !error && !agentsNote && reminders.length === 0 && requests.length === 0 && needs.length === 0 && more === 0 && !list?.length && bookmarks.length === 0 && (
          !pending ? <Empty done icon="bell" title="You're all caught up">Mentions and whatever waits for you show here.</Empty> : <InboxRead of="inbox mentions" error={null} retry={source.retry} />
        )}
        </>}
      </StillRows>
      )}
      {tab === 'you' && feedback?.viewer === alerts.viewer && <PanelNotice text={feedback.text} bad={feedback.error} undo={feedback.undo} busy={marking} offer={feedbackOffer} />}
    </Panel>
  )
}

// A bookmarked message: who said what, when and where; the cross removes it on every device.
// A saved row can be replaced under an open picker or a delayed response.
// The id alone does not say that this is still the same action target.
function useSavedRow(target: Bookmark | Reminder) {
  const row = useRef<HTMLDivElement>(null)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const [error, setError] = useState<string | null>(null)
  const chat = 'saved_at' in target ? target.channel.id : target.channel_id
  const grant = useGrant(chat), granted = grantGuard(chat)
  // By what it says: read again after a lost connection it is another object.
  const says = useMemo(() => JSON.stringify(target), [target])
  const current = () => granted() && Boolean(('saved_at' in target ? store.data.bookmarks : store.data.reminders)?.some((t) => sameThing(t, target)))
  // A row that goes while it holds the keyboard gives the focus to its list (live-rows.ts), never to
  // the next row's control: a key still down would open that one.
  useLayoutEffect(() => { setSheet(null); setError(null) }, [says, grant])
  return { row, current, sheet, setSheet, error, setError }
}

function BookmarkRow({ bookmark: b, onJump }: { bookmark: Bookmark; onJump: Jump }) {
  const where = useWhere()
  const { row, current, sheet, setSheet, error, setError } = useSavedRow(b)
  const reminders = useStore((d) => d.reminders !== null)
  const text = summary(b.message)
  const state = useStore((d) => d.state)
  // A bot is named as the chat names it: by its machine.
  const name = authorName(state?.machine_bots, b.message.author, machineOf(state, store.channel(b.channel.id) ?? ({ ...b.channel, name: b.channel.name ?? undefined } as Channel)))
  // Its row above reads the message's words at once: the bookmark has them, the chat may not be loaded.
  const remindSet = (r: Reminder) => {
    store.upsertReminder({ ...r, message: r.message ?? { content: runWords(b.message.components, b.message.content), author: { id: b.message.author.id, username: b.message.author.username, global_name: b.message.author.global_name ?? null, bot: b.message.author.bot ?? false, writer: b.message.author.writer } } })
    store.notice(`Reminder set for ${remindSaid(r.at)}.`)
  }
  const removeBookmark = () => current() && void store.toggleBookmark(b.channel.id, b.message.id).catch((e: Error) => { if (current()) setError(failureText(e)) })
  const actions = (
    <>
      {/* Remind me: a reminder about this message, as the message's own menu makes. */}
      {reminders && (
        <button className="icon-button reminder-cancel" onClick={(e) => current() && setSheet(remindSheet(below(e.currentTarget), { channelId: b.channel.id, messageId: b.message.id, current }, setError, remindSet))} aria-label="Remind me" title="Remind me">
          <Icon name="clock" />
        </button>
      )}
      <button className="icon-button reminder-cancel" onClick={removeBookmark} aria-label="Remove bookmark" title="Remove bookmark">
        <Icon name="close" />
      </button>
    </>
  )
  return (
    <TextRow ref={row} says={() => wordsOf(b.message)} className="reminder-row" data-row-action="" data-place={b.message.id}>
      <NotificationRow label={`bookmark from ${name}, ${when(b.message.timestamp)}`} title="Bookmark" desk={actions} held={[
        reminders && { id: 'remind', label: 'Remind Me', icon: 'clock', quick: true, run: (at) => current() && setSheet(remindSheet(below(at), { channelId: b.channel.id, messageId: b.message.id, current }, setError, remindSet)) },
        { id: 'remove', label: 'Remove Bookmark', icon: 'bookmarked', tone: 'destructive', quick: true, run: removeBookmark },
      ]}>
        <button className="reminder-main" data-opens={b.channel.id} onClick={(e) => { if (!current()) return; keepFrom('bookmarks', e.currentTarget, b.message.id); onJump(b.channel.id, b.message.id) }}>
          <span className="reminder-text" dir="auto">
            <b>{inSentence(name)}: </b>
            {cutTo(text, 140)}
          </span>
          <span className="reminder-when num">
            <Icon name="bookmark" size={14} />
            <time dateTime={b.message.timestamp}>{when(b.message.timestamp)}</time>
            <span className="reminder-where" dir="auto">{isDm(b.channel) ? `@${dmName(store.channel(b.channel.id) ?? (b.channel as Channel), store.data.state?.me.id ?? '')}` : where(b.channel)}</span>
          </span>
          {error && <span className="reminder-error">{error}</span>}
        </button>
      </NotificationRow>
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </TextRow>
  )
}

// A reminder: due ones lead with Done and Later; upcoming ones say when, and can go.
function ReminderRow({ reminder: r, due, onJump, onOpen, fullText = false }: { reminder: Reminder; due: boolean; onJump: Jump; onOpen: (id: string) => void; fullText?: boolean }) {
  const { row, current, sheet, setSheet, setError } = useSavedRow(r)
  const busy = useStore(d => !!d.changingReminders?.[r.id])
  const note = useStore(d => d.reminderNotes?.[r.id]?.row === r ? d.reminderNotes[r.id]! : null)
  const channel = useStore(() => store.channel(r.channel_id))
  useStore(d => nameVersion(d.state)); useStore(d => d.state?.users) // The names in its words.
  const where = channel ? placeName(channel, store.data.state?.me.id ?? '') : 'a channel you can no longer see'
  const loaded = r.message_id ? store.data.messages[r.channel_id]?.list.find((m) => m.id === r.message_id) : undefined
  const message = r.message ?? (loaded ? { content: runWords(loaded.components, loaded.content), author: loaded.author } : null)
  const text = r.note != null ? displayText(r.note) : message ? plain(message.content) : ''
  const go = () => current() && (r.message_id ? onJump(r.channel_id, r.message_id) : onOpen(r.channel_id))
  // Done dismisses a fired one on every device; the cross cancels an upcoming one.
  const done = () => {
    if (!current() || busy) return
    return store.changeReminder(r)
  }
  const later = usePressed()
  const cancel = !due && (
    <PressButton className="icon-button reminder-cancel" icon="close" busy={busy} onPress={done} aria-label="Cancel reminder" title="Cancel reminder" />
  )
  return (
    <TextRow ref={row} says={() => (r.note === null && r.message_id ? wholeWords(r.channel_id, r.message_id, text) : wordsIn(r.note))} className={`reminder-row${due ? ' due' : ''}`} data-row-action="" data-edge={due ? 'info' : undefined}>
      <NotificationRow target={JSON.stringify([r.channel_id, r.message_id, r.at, r.note])} label={`reminder ${remindSaid(r.at)} in ${where}`} title="Reminder" desk={cancel} held={[
        !due && { id: 'cancel', label: 'Cancel Reminder', icon: 'close', tone: 'destructive', quick: true, confirm: { title: 'Cancel this reminder?', label: 'Cancel Reminder' }, disabled: busy, run: done },
      ]}>
        <button className="reminder-main" data-opens={r.channel_id} disabled={!channel} onClick={go}>
          {text && <span className="reminder-text" dir={directionOf(text)}>{message?.author && !r.note ? <b>{inSentence(authorName(store.data.state?.machine_bots, message.author, machineOf(store.data.state, channel)))}: </b> : null}{fullText ? text : cutTo(text, 140)}</span>}
          <span className="reminder-when num">
            <Icon name="bell" size={14} />
            <time dateTime={new Date(r.at).toISOString()}>{remindTime(r.at)}</time>
            <span className="reminder-where" dir="auto">{where}</span>
          </span>
          {note && (note.changed ? <span className="reminder-note" role="status">{note.text}</span> : <span className="reminder-error">{note.text}</span>)}
        </button>
      </NotificationRow>
      {due && (
        <span className="reminder-actions">
          <button className="button" disabled={busy && !later.on} aria-disabled={later.on || undefined} onClick={(e) => current() && !busy && setSheet(remindSheet(below(e.currentTarget), { reminder: r, move: (when) => later.press(() => store.changeReminder(r, when)), current }, setError))}>
            <Waits on={later.on} failed={later.failed}>Later</Waits>
          </button>
          <PressButton className="button" busy={busy} onPress={done}>Done</PressButton>
        </span>
      )}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </TextRow>
  )
}

// Messages waiting to be posted: in one channel, or everywhere. Each says when (in local
// time, or its repeat), where, and what; a failed one says why. The cross cancels it.
// A repeat goes on after a time it could not post: that one is said until the next is sent.
const missed = (s: Schedule) => s.status === 'pending' && s.cron !== null && s.last_run_at !== null && !!s.last_result && !/^posted\b/.test(s.last_result)
const USUAL_ROUTINE = new Set(['active', 'planned', 'pending'])

// While it is typed in, Escape and Back leave the words and not the panel they are in.
function ScheduledEdit({ edit: { id: _id, channel: _channel, error: _error, ...edit }, canSave }: { edit: ScheduledWords; canSave: boolean }) {
  const [typing, setTyping] = useState(true)
  useLayer(typing, edit.onCancel)
  return <div onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}><EditBox {...edit} canSave={canSave} /></div>
}

export function ScheduledPanel({ channelId, opening, onClose, onOpen, onJump }: { channelId?: string; opening?: object; onClose: () => void; onOpen: (id: string) => void; onJump: Jump }) {
  const machineName = useMachineName()
  // The viewer's messages and reminders come from one GET. Its store entry
  // owns event replay, newer reads and viewer changes, including Inbox retry.
  const read = useStore(d => d.inboxReads?.reminders)
  const checkingAccess = useStore(d => !!d.pendingAccess)
  const viewer = store.viewerGuard()
  const refresh = () => {
    if (!viewer() || !store.data.state || store.data.pendingAccess) return
    // A reminder success can follow a fresh copy through refreshedReminders.
    // Keeping its old object here would also carry over a stale refusal.
    void store.loadInboxList('reminders', row => 'kind' in row && staysWhenRead(row)).catch(() => {})
  }
  const opened = useRef<object | null | undefined>(null)
  useLayoutEffect(() => {
    if (opened.current === opening) return
    opened.current = opening
    // A scoped Check Scheduled always reads. Returning to the all-channels
    // tab during a DELETE keeps its original row and pending receipt.
    if (channelId || !cancellingSchedule()) refresh()
  }, [opening])
  const body = useRef<HTMLDivElement>(null)
  useRowsGlide(body)
  const all = useStore((d) => d.scheduled)
  useStore(d => d.state?.channels)
  useStore(d => d.state?.threads)
  useStore(d => d.state?.users)
  const reminders = (useStore((d) => d.reminders) ?? []).filter((r) => !r.due && (!channelId || r.channel_id === channelId))
  const list = channelId ? all.filter((s) => s.channel_id === channelId) : all
  const cancellation = useScheduledCancellation()
  const desktop = useDesktop()
  const edits = useScheduledEdits(), editable = useStore(d => d.state?.features?.includes('schedule-edit') === true)
  const [times, setTimes] = useState<SheetSpec | null>(null)
  const routines = useStore((d) => d.routines)
    .map((m) => ({ ...m, routines: m.routines.filter((r) => !channelId || r.channel_id === channelId || r.thread_id === channelId) }))
    .filter((m) => m.routines.length)
  const fleet = useStore((d) => d.machines), off = fleet.filter((m) => m.online === false).map((m) => m.name.toLowerCase())
  const routineCount = routines.reduce((n, m) => n + m.routines.length, 0)
  const cached = list.length + reminders.length > 0
  // What a row has at its end, the others keep room for as long as the list is open: taking the last one away moves no words.
  const ends = useRef({ cross: false, pencil: false }).current
  ends.cross ||= cached
  ends.pencil ||= desktop && editable && list.length > 0
  const status = checkingAccess ? 'loading' : read
  const never = useStore((d) => d.reminders === null)
  const first = never && !cached && status !== 'ready' && status !== 'failed'
  const where = (id: string) => {
    const c = store.channel(id)
    return c ? placeName(c, store.data.state?.me.id ?? '') : 'a channel you can no longer see'
  }
  return (
    <Panel title="Scheduled" icon="calendar" count={list.length + reminders.length + routineCount} onClose={onClose}>
      <div ref={body} className={`panel-body scheduled-list${ends.cross ? ' crossed' : ''}${ends.pencil ? ' edits' : ''}`} {...liveRows}>
        {channelId && <div className="panel-section schedule-scope">{where(channelId)}<button className="link-button" onClick={() => sessionActions.scheduled?.()}>All scheduled</button></div>}
        {status === 'failed' ? <InboxRead line={cached || routineCount > 0} wait={<Outlines of="scheduled" label="Loading scheduled messages and reminders" />}
          error={`Couldn't load scheduled messages and reminders.${cached ? ' Showing previously loaded items.' : ''}`}
          retry={() => { if (store.data.inboxReads?.reminders === 'failed') refresh() }}
        /> : status !== 'ready' && (first || !cached && !routineCount
          ? <Outlines of="scheduled" label="Loading scheduled messages and reminders" />
          // Read again under what stands: heard, and it takes no room that the rows would then give back.
          : <span role="status" className="visually-hidden">{cached ? 'Updating' : 'Loading'} scheduled messages and reminders</span>)}
        {list.length > 0 && (
          <div className="panel-section">
            Messages <span className="num">{list.length}</span>
          </div>
        )}
        {/* Sent or cancelled while he was typing: his words stay until he puts them away. */}
        {status === 'ready' && edits.gone().filter(e => !channelId || e.channel === channelId).map(e => <div key={e.id} className="reminder-row scheduled">
          <div className="reminder-main">
            <span className="reminder-when">No longer scheduled{!channelId && <span className="reminder-where" dir="auto">{where(e.channel)}</span>}</span>
            <ScheduledEdit edit={e} canSave={false} />
          </div>
        </div>)}
        {list.map((s) => {
          const action = cancellation(s), edit = edits.of(s.id)
          const head = <span className="reminder-when num">
            <Icon name={s.cron ? 'repeat' : 'clock'} size={14} />
            {s.status === 'failed' ? 'Not sent' : s.cron ? cronLabel(s.cron, s.next_at) : s.next_at ? <time dateTime={new Date(s.next_at).toISOString()}>{remindTime(s.next_at)}</time> : ''}
            {!channelId && <span className="reminder-where" dir="auto">{where(s.channel_id)}</span>}
          </span>
          if (edit) return <div key={s.id} className="reminder-row scheduled">
            <div className="reminder-main">
              {head}
              <ScheduledEdit edit={edit} canSave={!!(edit.text.trim() || s.files)} />
              {edit.error && <span className="reminder-error" role="alert">{edit.error}</span>}
            </div>
          </div>
          return <TextRow key={s.id} says={() => wordsIn(s.content) ?? (s.files?.length ? justText(s.files.map(shownFileName).join('\n')) : null)} className={`reminder-row scheduled${s.status === 'failed' ? ' failed' : ''}`} data-row-action="" data-edge={s.status === 'failed' ? 'failed' : undefined}>
            <NotificationRow key={action.key} label={`scheduled message in ${where(s.channel_id)}`} title="Scheduled message" desk={<>
              {editable && <button className="icon-button" disabled={action.busy} onClick={() => edits.start(s)} aria-label="Edit scheduled message" title="Edit">
                <Icon name="pencil" />
              </button>}
              <PressButton icon="close" className="icon-button reminder-cancel" busy={action.busy} onPress={action.cancel} aria-label={s.status === 'failed' ? 'Dismiss' : 'Cancel scheduled message'} title={s.status === 'failed' ? 'Dismiss' : 'Cancel'} />
            </>} held={[
              editable && { id: 'edit', label: W.editMessage, icon: 'pencil', disabled: action.busy, run: () => edits.start(s) },
              s.status === 'failed' ? { id: 'cancel', label: 'Dismiss', icon: 'close', quick: true, disabled: action.busy, run: action.cancel }
                : { id: 'cancel', label: 'Cancel Message', icon: 'close', tone: 'destructive', quick: true, confirm: { title: 'Cancel this message?', label: 'Cancel Message' }, disabled: action.busy, run: action.cancel },
            ]}>
              <button className="reminder-main" data-opens={s.channel_id} disabled={!store.channel(s.channel_id)} onClick={() => onOpen(s.channel_id)}>
                {head}
                {s.content && <span className="reminder-text" dir="auto">{plain(s.content)}</span>}
                {s.files?.map((f) => <span key={f.id} className="scheduled-file"><Icon name="paperclip" size={14} /><span dir="auto">{f.filename.replace(/^SPOILER_/, '')}</span></span>)}
                {s.status === 'failed' && s.last_result && <span className="reminder-error">{s.last_result}</span>}
                {missed(s) && <span className="reminder-error">Not sent {remindSaid(s.last_run_at!)}: {inSentence(s.last_result)}</span>}
                {action.error && <span className="reminder-error" role="alert">{action.error}</span>}
              </button>
            </NotificationRow>
            {/* It goes again only when he says so; where it may be in the chat already, that opens first. */}
            {s.status === 'failed' && store.channel(s.channel_id) && <span className="reminder-actions">
              <button className="button" disabled={action.busy} onClick={() => void action.resend('now', () => onOpen(s.channel_id))}><Waits on={action.sending} failed={!!action.error}>{action.asked ? 'Send again' : 'Send now'}</Waits></button>
              <button className="button" disabled={action.busy} onClick={(e) => setTimes(timesSheet(below(e.currentTarget), { pick: async ({ at }) => action.resend(at, () => onOpen(s.channel_id)), onError: () => {} }))}>Send later</button>
            </span>}
          </TextRow>
        })}
        {reminders.length > 0 && (
          <div className="panel-section">
            Reminders <span className="num">{reminders.length}</span>
          </div>
        )}
        {reminders.map((r) => (
          <ReminderRow key={r.id} reminder={r} due={false} fullText onJump={onJump} onOpen={onOpen} />
        ))}
        {/* Below what is read for the first time, they would jump to where that ends. */}
        {!first && routines.map((m) => (
          <Fragment key={m.machine}>
            <div className="panel-section">
              Routines on {machineName(m.machine)}<AwayAside machine={m.machine} fleet={fleet} /> <span className="num">{m.routines.length}</span>
            </div>
            {m.routines.map((r) => {
              const target = r.thread_id ?? r.channel_id
              const next = r.next_run ? Date.parse(r.next_run) : NaN
              // Kimaki's usual states say nothing; any other (paused, failed…) is said on the row.
              const state = r.status && !USUAL_ROUTINE.has(r.status) ? r.status : null
              // What a computer that is off said last is no alarm.
              const broken = state !== null && state !== 'paused' && !off.includes(m.machine.toLowerCase())
              return (
                <TextRow key={r.id} says={() => justText(r.prompt)} className={`reminder-row routine${state === 'paused' ? ' paused' : broken ? ' flagged' : ''}`} data-edge={broken ? 'failed' : undefined}>
                  <button className="reminder-main" data-opens={target} onClick={() => target && onOpen(target)} disabled={!target}>
                    <span className="reminder-when num">
                      <Icon name={r.schedule.startsWith('at ') ? 'clock' : 'repeat'} size={14} />
                      {Number.isFinite(next) ? <time dateTime={new Date(next).toISOString()}>{remindTime(next)}</time> : cadence(r.schedule)}
                      {!channelId && target && <span className="reminder-where" dir="auto">{where(target)}</span>}
                    </span>
                    <span className="reminder-text" dir="auto">{r.prompt}</span>
                    <span className="routine-meta" title={r.schedule}>
                      {Number.isFinite(next) && cadence(r.schedule, undefined, next)}
                      {state && (
                        <span className="routine-state">
                          {state === 'paused' && <Icon name="pause" size={10} />}
                          {state}
                        </span>
                      )}
                    </span>
                  </button>
                </TextRow>
              )
            })}
          </Fragment>
        ))}
        {!first && routineCount > 0 && <p className="panel-note">Routines are edited in Kimaki.</p>}
        {status === 'ready' && !cached && routineCount === 0 && (
          <Empty icon="calendar" title="Nothing scheduled">Messages you schedule show here.</Empty>
        )}
        {times && <Sheet spec={times} onClose={() => setTimes(null)} />}
      </div>
    </Panel>
  )
}

// One change an agent asked for. The summary is shown verbatim (it says when a role can
// give a shell); approving takes a fresh passkey on this device.
const DECIDED: Record<HubRequest['status'], string> = { pending: '', approved: 'Approved', denied: 'Denied', failed: 'Failed', expired: 'Expired' }
// "at 14:05", "tomorrow 09:00", "Mon 09:00": when a request lapses, inside a sentence.
const expiry = (ms: number) => {
  const t = remindSaid(ms)
  return /^\d\d?:/.test(t) ? `at ${t}` : t
}

// An approved "invite a person": the new person's first pairing code, for the owner to send.
// The hub gives the code only to the owner's own devices, and only while it can be used.
type InviteResult = { user?: { username: string; global_name?: string | null }; code?: string | null; expires_at?: number; ways?: CodeWays | null; pairing?: 'ready' | 'used' | 'expired' }
function inviteOf(request: HubRequest) {
  if (request.status !== 'approved' || !/^\/client\/guilds\/\d+\/invites$/.test(request.route ?? '')) return null
  return (request.result as InviteResult | null) ?? null
}

function InviteOutcome({ request, invite }: { request: HubRequest; invite: InviteResult }) {
  const guilds = useStore((d) => d.state?.guilds)
  const name = invite.user ? (invite.user.global_name ?? invite.user.username) : 'They'
  const guild = guilds?.find((g) => request.route?.includes(`/guilds/${g.id}/`))?.name ?? 'the server'
  if (invite.code && invite.expires_at) return <CodeCard code={invite.code} expires={invite.expires_at} ways={invite.ways} to={name} />
  return (
    <div className="request-outcome">
      {invite.pairing === 'used' ? `${inSentence(name)} has joined.` : invite.pairing === 'expired' ? 'This code expired. Make a new one in Members.' : `${inSentence(name)} was added to ${inSentence(guild)}. Nothing to send.`}
    </div>
  )
}

export function RequestCard({ request: given }: { request: HubRequest }) {
  // The hub notes that a request ran out when it is next asked: the card itself stops at its hour.
  const left = given.status === 'pending' ? given.expires_at - Date.now() : null
  const request: HubRequest = left !== null && left <= 0 ? { ...given, status: 'expired' } : given
  const [, runsOut] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (left === null || left <= 0) return
    const timer = setTimeout(runsOut, Math.min(left + 50, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [given.status, given.expires_at])
  const busy = useStore(d => Boolean(d.deciding?.[request.id]))
  const [error, setError] = useState<string | null>(null)
  const [asked, setAsked] = useState<'approve' | 'deny' | 'undo' | null>(null)
  const { here } = useConfirmers()
  const viewer = store.viewerGuard()
  const act = (kind: 'approve' | 'deny' | 'undo') => {
    if (!viewer()) return
    setAsked(kind)
    setError(null)
    const current = () => {
      const r = store.data.requests.find(r => r.id === request.id)
      return kind === 'undo' ? r?.status === 'approved' && r.undoable : r?.status === 'pending' && r.expires_at > Date.now()
    }
    const send = async (active: () => boolean) => {
      if (!current()) return store.loadInboxList('requests')
      if (kind === 'deny') {
        await api.deny(request.id)
        if (active() && current()) store.upsertRequest({ ...request, status: 'denied', decided_at: Date.now() })
      } else if (kind === 'undo') {
        const result = await api.undo(request.id)
        if (active()) store.upsertRequest(result)
      }
      else if (native) await approveInApp(request.id)
      else {
        const { challengeId, options } = await api.approveOptions(request.id)
        if (!active() || !current()) return
        const proof = await startAuthentication({ optionsJSON: options })
        if (!active() || !current()) return
        const { result } = await api.approve(request.id, challengeId, proof)
        if (active() && current()) store.upsertRequest({ ...request, status: 'approved', result, decided_at: Date.now() })
      }
      if (active()) await store.loadInboxList('requests')
    }
    void store.decide(request.id, async active => {
      try {
        await send(active)
      } catch (e) {
        if (!active()) return
        // Keep both surfaces locked until the other device's decision arrives.
        if (e instanceof ApiError && e.status === 409) await store.loadInboxList('requests')
        throw e
      }
    }).catch((e: unknown) => {
      if (current()) setError(approvalError(e))
    })
  }
  const pending = request.status === 'pending'
  const invite = inviteOf(request)
  const failure = request.status !== 'failed' ? null : typeof request.result === 'string' ? request.result : ((request.result as { error?: string } | null)?.error ?? null)
  return (
    <div className={`request-card ${request.status}`} {...focusHome} data-row-action="" data-edge={pending ? 'waiting' : request.status === 'failed' ? 'failed' : undefined}>
      <div className="request-summary">{request.summary}</div>
      {/* The summary above is the hub's own account of the change; the reason is the asker's. */}
      {request.reason && (
        <div className="request-reason">
          <span className="request-reason-label">In their words</span>
          <bdi>{request.reason}</bdi>
        </div>
      )}
      <div className="request-meta">
        from {request.origin}
        {pending ? ` · expires ${expiry(request.expires_at)}` : failure ? <> · <span className="request-failure">{DECIDED[request.status]}: {failure}</span></> : ` · ${DECIDED[request.status]}`}
      </div>
      <FormError>{error}</FormError>
      {invite && <InviteOutcome request={request} invite={invite} />}
      {pending && (
        <div className="request-actions">
          <button className="button" disabled={busy} onClick={() => act('deny')}>
            <Waits on={busy && asked === 'deny'} failed={!!error}>Deny</Waits>
          </button>
          {here ? <button className="button success" disabled={busy} onClick={() => act('approve')}>
            <Waits icon="key" on={busy && asked === 'approve'} failed={!!error}>Approve</Waits>
          </button> : <ConfirmElsewhere url={`#/requests/${request.id}`} verb="Approve" />}
        </div>
      )}
      {request.status === 'approved' && request.undoable && (
        <div className="request-actions">
          <button className="button" disabled={busy} onClick={() => act('undo')}>
            <Waits on={busy && asked === 'undo'} failed={!!error}>Undo</Waits>
          </button>
        </div>
      )}
    </div>
  )
}

// The relation, in a word or two, beside each linked session.
const KIND_TEXT: Record<LinkKind, string> = {
  liaison: 'liaison',
  friend: 'a friend’s agent',
  parent: 'started this session',
  spawned: 'started from here',
  mentions: 'named here',
  mentioned: 'names this session',
}

type LinkGroup = 'you' | 'each' | 'active' | 'unheard' | 'quiet'
const LINK_GROUPS: Array<{ id: LinkGroup; title: string }> = [
  { id: 'you', title: STATE_WORDS.waiting },
  { id: 'each', title: 'Waiting on each other' },
  { id: 'active', title: STATE_WORDS.busy },
  { id: 'unheard', title: STATE_WORDS.unheard },
  { id: 'quiet', title: 'Quiet' },
]
const msOf = (iso?: string) => (iso ? Date.parse(iso) : 0)
const spent = (iso: string) => lasted(Date.now() - Date.parse(iso))
const bare = (text: string) => text.replace(/^(question|error):\s*/i, '')
const sentAt = (id?: string | null) => (id ? Number((BigInt(id) >> 22n) + 1420070400000n) : 0)

// What a person wants from a linked session: whether it, or the two of them, wait on someone,
// since when and on what, and the last thing that passed between them, with a way to open it.
// Who waits on whom comes from the sessions' states and the threads' own messages today; an
// agent's request ledger, once it publishes one, adds what each side asked of the other.
function linkStatus(link: SessionLink, session: SessionSummary | undefined, mine: SessionSummary | undefined, other: Channel | undefined, own: Channel | undefined, name: string, lasts: Record<string, string>) {
  if (session?.state === 'waiting') return { group: 'you' as const, tone: 'waiting', text: `Waiting on you for ${spent(session.since)}${askWords(session.ask) ? `: ${bare(askWords(session.ask)!)}` : ''}`, jump: session.ask ? { channelId: link.id, messageId: session.ask.messageId, label: 'Open to answer' } : undefined }
  if (session?.state === 'failed') return { group: 'you' as const, tone: 'failed', text: `${waitsToRetry(session) ? 'Waiting to retry since' : 'Failed'} ${relative(session.since)}${session.error ? `: ${bare(session.error)}` : ''}`, jump: undefined }
  const wait = link.waits?.[0]
  if (wait) return { group: 'each' as const, tone: 'each', text: wait.side === 'here' ? `This session has waited on ${name} for ${spent(wait.since)}: ${wait.text}` : `${name} has waited on this session for ${spent(wait.since)}: ${wait.text}`, ledger: true }
  if (isUnheard(session) && workedLast(session)) return { group: 'unheard' as const, tone: 'unheard' as const, text: unheardWords(session) }
  if (session?.state === 'busy') {
    const run = elapsedRun(session)
    return { group: 'active' as const, tone: 'busy', text: [`Working${run !== null ? ` for ${lasted(run)}` : ''}`, session.lastStep].filter(Boolean).join(': ') }
  }
  const out = msOf(link.out), back = msOf(link.in)
  // This session wrote to it last, and it has not posted anything since.
  if (out > back && sentAt(other && lasts[other.id]) <= out) return { group: 'each' as const, tone: 'each', text: `No reply yet: this session wrote to it ${relative(link.out!)}, and it has not posted since` }
  // It wrote here last, and nothing has been posted here since.
  if (back > out && mine?.state !== 'busy' && sentAt(own && lasts[own.id]) <= back) return { group: 'each' as const, tone: 'each', text: `Not answered here: it wrote to this session ${relative(link.in!)}, and nothing has been posted here since` }
  return { group: 'quiet' as const, tone: '', text: '' }
}

// Sessions this one works with, grouped by who waits on whom: the ones waiting on you first,
// then the pairs waiting on each other, then those at work, then quiet ones.
export function LinksPanel({ channelId, onClose, onOpen, onJump }: { channelId: string; onClose: () => void; onOpen: (id: string) => void; onJump: Jump }) {
  const links = useStore((d) => d.linked[channelId])
  const machineName = useMachineName()
  const threads = useStore((d) => d.state?.threads)
  const channels = useStore((d) => d.state?.channels)
  useStore((d) => d.state?.users) // The names in what was said.
  const me = useStore((d) => d.state?.me.id)
  const mine = useStore((d) => d.sessions[channelId])
  const sessions = useLinkedSessions(channelId)
  const [error, setError] = useState<string | null>(null)
  // The last exchange and who answered move with every message in these threads: read again then.
  const lasts = useLasts()
  const activity = [channelId, ...(links ?? []).map((l) => l.id)].map((id) => (threads?.some((t) => t.id === id) && lasts[id]) || '').join()
  const load = () => store.loadLinks(channelId).then(() => setError(null), (e: Error) => setError(couldNotRead("Couldn't load the linked sessions.", e)))
  useEffect(() => void load(), [channelId, activity])
  const body = useRef<HTMLDivElement>(null)
  useRowsGlide(body)
  const own = threads?.find((t) => t.id === channelId)
  const names = (text: string) =>
    sessionLine(
      text,
      channelId,
      nameOfUser,
      (id) => (threads?.find((t) => t.id === id) ?? channels?.find((c) => c.id === id))?.name ?? null,
    )
  const items = (links ?? []).map((link) => {
    const thread = threads?.find((t) => t.id === link.id)
    const name = thread ? plain(thread.name ?? '') : link.name ?? 'A thread not on this hub'
    const session = sessions[link.id]
    return { link, thread, name, session, status: linkStatus(link, session, mine, thread, own, name, lasts) }
  })
  const order = (a: (typeof items)[number], b: (typeof items)[number]) => (a.status.group === 'you' ? msOf(a.session?.since) - msOf(b.session?.since) : msOf(b.link.last) - msOf(a.link.last))
  return (
    <Panel title="Linked sessions" icon="linked" count={links?.length} onClose={onClose}>
      <div ref={body} className="panel-body links-body">
        {error && <NotLoaded line={Boolean(links?.length)} reads={load} meanwhile={links?.length ? null : <Outlines of="linked" label="Loading linked sessions" />}>{error}</NotLoaded>}
        {!links && !error && <Outlines of="linked" label="Loading linked sessions" />}
        {links?.length === 0 && !error && <Empty icon="linked" title="No linked sessions">Sessions that name this one show here.</Empty>}
        {LINK_GROUPS.map(({ id, title }) => {
          const group = items.filter((i) => i.status.group === id).sort(order)
          if (!group.length) return null
          return (
            <Fragment key={id}>
              <div className="panel-section">
                {title} <span className="num">{group.length}</span>
              </div>
              {group.map(({ link, thread, name, session, status }) => {
                const project = thread?.parent_id ? channels?.find((c) => c.id === thread.parent_id)?.name : null
                const x = link.exchange
                const who = x && (x.authorId === me ? 'You' : x.channelId === channelId ? 'This session' : 'It')
                // A question or an error is itself the last message: said once, in the status.
                const said = x && !(status.group === 'you' && x.channelId === link.id && x.at === session?.since)
                const jump = status.jump ?? (x && { channelId: x.channelId, messageId: x.messageId, label: said ? 'Open at this message' : 'Open at the error' })
                return (
                  <div key={link.id} className="result link-item" data-tone={status.tone || undefined}>
                    <button className="link-open" data-opens={link.id} onClick={() => onOpen(link.id)}>
                      <span className="link-title">
                        {link.kind === 'friend' ? <Icon name="linked-friend" size={14} /> : <i className={`st ${shownState(session)}`} />}
                        <b dir="auto">{name}</b>
                      </span>
                      <span className="link-where">{[project && inSentence(`#${project}`), session?.machine && machineName(session.machine), KIND_TEXT[link.kind], queuedOf(session) ? <Tally of="queued" n={queuedOf(session)!} /> : null, (sleepOf(session)?.until ?? 0) > Date.now() ? <Wakes sleep={sleepOf(session)!} /> : null].filter(Boolean).map((part, i) => <Fragment key={i}>{i > 0 && ' · '}{part}</Fragment>)}</span>
                      {status.text && (
                        <span className="link-status" dir={directionOf(names(status.text))}>
                          <Said state={status.tone === 'unheard' ? status.tone : undefined}>{names(status.text)}</Said>
                          {'ledger' in status && <span className="link-source"> · from its request ledger</span>}
                        </span>
                      )}
                      {x ? (
                        said && (
                          <span className="link-last" dir={directionOf(names(bare(x.text)))}>
                            <span className="link-who">{inSentence(who)} wrote, {relative(x.at)}:</span> <span className="link-said">{names(bare(x.text))}</span>
                          </span>
                        )
                      ) : (
                        <span className="link-last">Linked in Kimaki; no message between them on this hub.</span>
                      )}
                    </button>
                    {jump && (
                      <button className="link-button link-jump" onClick={() => onJump(jump.channelId, jump.messageId)}>
                        {jump.label}
                      </button>
                    )}
                  </div>
                )
              })}
            </Fragment>
          )
        })}
      </div>
    </Panel>
  )
}


// A thread's first prompt, when the channel isn't loaded that far back: one small request,
// a few at a time, asked for only once its card is near the screen.
const starters = new Map<string, Promise<Message | null>>()
if (typeof window !== 'undefined') store.onViewerChange(() => starters.clear())
const starterQueue: Array<() => void> = []
let starterSlots = 4
function fetchStarter(threadId: string, channelId: string) {
  let job = starters.get(threadId)
  if (!job) {
    job = new Promise<void>((go) => (starterSlots > 0 ? (starterSlots--, go()) : starterQueue.push(go)))
      .then(() => call<{ messages: Message[] }>(`/client/channels/${channelId}/messages?limit=1&before=${BigInt(threadId) + 1n}`))
      .then(
        (page) => page.messages.find((m) => m.id === threadId) ?? null,
        () => (starters.delete(threadId), null),
      )
      .finally(() => {
        const next = starterQueue.shift()
        if (next) next()
        else starterSlots++
      })
    starters.set(threadId, job)
  }
  return job
}
function useStarter(card: React.RefObject<HTMLElement | null>, threadId: string, loaded: Message | undefined, from: string | null) {
  const [fetched, setFetched] = useState<Message | null | 'missed'>()
  const wanted = !loaded && from
  useEffect(() => {
    const el = card.current
    if (!wanted || !el) return
    let live = true
    let missed = false
    const load = () => void fetchStarter(threadId, wanted).then((m) => {
      if (!live) return
      // Not kept: it could not be read, which is not a thread without one.
      missed = !starters.has(threadId)
      setFetched(missed ? 'missed' : m)
    })
    const off = onBack(() => { if (missed) load() })
    const near = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && (near?.disconnect(), load()), { rootMargin: '400px' })
    if (near) near.observe(el)
    else load()
    return () => {
      live = false
      off()
      near?.disconnect()
    }
  }, [card, threadId, wanted])
  // Still undefined: its words are to come. 'missed': they could not be read, and their line stays empty.
  return loaded ?? (wanted ? fetched : null)
}

// The buttons of a mirrored question, as in Agents: the answer goes without opening.
function ThreadAnswer({ session, onOpen }: { session: SessionSummary; onOpen: (id: string) => void }) {
  const [chose, setChose] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [pressed, setPressed] = useState<string | null>(null)
  const ask = session.ask
  if (chose) return <span className="ov-line num">{chose}</span>
  if (!ask?.choices) return null
  const choose = async (customId: string, label: string) => {
    if (busy) return
    setBusy(true)
    setPressed(customId)
    setFailed(null)
    try {
      const result = await pressControl({ type: 'button', customId, channelId: session.id, messageId: ask.messageId })
      if (result.type === 9) onOpen(session.id)
      else if (!result.acknowledged) setFailed("The bot didn't answer. Try again, or type your reply.")
      else setChose(`Chose ${label} · ${clock(new Date().toISOString())}`)
    } catch (e) {
      setFailed(failureText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="action-row">
        {ask.choices.map((c) => (
          <button key={c.customId} className={`button${STYLE[c.style] ?? ''}`} disabled={busy} onClick={() => void choose(c.customId, c.label)}>
            <Waits on={busy && pressed === c.customId} failed={!!failed} after={ANSWER_AFTER}>{c.label}</Waits>
          </button>
        ))}
      </div>
      <PressesWaiting channelId={session.id} messageId={ask.messageId} />
      {failed && <span className="ov-line error">{failed}</span>}
    </>
  )
}

const RANK: Partial<Record<StateWord, number>> = { waiting: 0, failed: 1, busy: 2 }

// One thread as a card (on phones a row of one grouped list per section). Its left edge is the status: working, waiting for you, failed, or white
// for unread when nothing is active. The title is bright only when unread.
function ThreadCard({ thread, session, unread, starter, from, names, onOpen }: { thread: Channel; session?: SessionSummary; unread: boolean; starter?: Message; from: string | null; names: (text: string) => string; onOpen: (id: string) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const starts = useStarter(root, thread.id, starter, from), first = starts === 'missed' ? null : starts
  const newest = useLast(thread.id), count = useMessageCount(thread.id), life = lifeOf(useLifecycle(thread.id), session)
  const state = session?.state
  const shown = shownState(session), rests = shown === 'idle' || shown === 'done'
  const edge = rests ? (unread ? 'unread' : undefined) : shown
  const raw = shown === 'unheard' ? unheardWords(session!) : state === 'waiting' ? askWords(session?.ask) : state === 'failed' ? session?.error : state === 'busy' ? session?.lastStep : undefined
  const bareLine = names(raw || (first ? messageWords(first) : '')).replace(/^(question|error):\s*/i, '')
  const line = state === 'failed' ? (failureLine(session, bareLine) ?? '') : bareLine
  const run = useRunAge(shown === 'busy' ? session : undefined, ageIn)
  const at = Number((BigInt(newest ?? thread.id) >> 22n) + 1420070400000n)
  const age = useMessageAge(at, (time) => ageIn(Date.now() - time))
  const mark = [!rests && (waitsToRetry(session) ? 'Waiting to retry' : shown === 'unheard' ? unheardWords(session!) : STATE_WORDS[shown]), unread && 'Unread messages'].filter(Boolean).join(', ')
  return (
    <TextRow ref={root} says={() => (raw ? justText(line) : first ? wordsOf(first) : null)} className="result thread-row panel-thread" data-thread={thread.id} data-place={thread.id} data-edge={edge} data-unread={unread || undefined}>
      <button className="link-title thread-open" data-opens={thread.id} aria-description={mark || undefined} onClick={() => onOpen(thread.id)}>
        <b dir="auto">{plain(thread.name ?? '')}</b>
        {life && <span className={`life ${life}`} title={LIFECYCLE_NOTE[life]}>{LIFECYCLE_TEXT[life]}</span>}
      </button>
      {thread.role_line && <span className="ov-line thread-role" dir="auto">{thread.role_line}</span>}
      {line ? <span className="ov-line" dir="auto"><Said state={shown}>{line}</Said></span> : !raw && first === undefined && <Outline label="Loading its first message" className="ov-line"><Unread of="What it was asked to do at first" /></Outline>}
      {!line && !raw && starts === 'missed' && <span className="ov-line" aria-hidden="true">{'\u00a0'}</span>}
      {session?.state === 'waiting' && <ThreadAnswer key={session.ask?.messageId} session={session} onOpen={onOpen} />}
      <span className="result-where">
        <span className="thread-count num">
          <Icon name="chat" size={14} />
          {count ?? 0}
        </span>
        <span className="num">{run || age}</span>
      </span>
      <Icon name="chevron" size={20} className="thread-chevron" />
    </TextRow>
  )
}

// Up and Down walk the cards, from the search field too; Enter on one opens it.
function threadKeys(e: React.KeyboardEvent<HTMLElement>) {
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
  const target = e.target as HTMLElement
  const panel = target.closest('.side-panel, .threads-modal')
  const field = panel?.querySelector<HTMLElement>('.thread-search-tools .search input')
  const cards = [...(panel?.querySelectorAll<HTMLElement>('.thread-open') ?? [])]
  const at = cards.indexOf(target.closest('.panel-thread')?.querySelector<HTMLElement>('.thread-open') as HTMLElement)
  if (at < 0 && target !== field) return
  const next = at < 0 ? (e.key === 'ArrowDown' ? cards[0] : undefined) : (cards[at + (e.key === 'ArrowDown' ? 1 : -1)] ?? (e.key === 'ArrowUp' ? field : undefined))
  if (!next) return
  e.preventDefault()
  next.focus()
}

// The threads of a channel, newest activity first, like Discord's Threads popout.
// The same list as a centred dialog over the darkened app (See all in the channel list), as
// Discord's thread browser: the header holds the search, the filter, Create and the close button.
export function ThreadsPanel({ channelId, modal, onClose, onOpen, onCreate }: { channelId: string; modal?: boolean; onClose: () => void; onOpen: (id: string) => void; onCreate: () => void }) {
  const state = useSearchState()
  const sessions = useStore((d) => d.sessions)
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const entry = useStore((d) => d.messages[channelId])
  const noAgents = useStore(agentless)
  const list = `threads:${channelId}`
  const [query, setQuery] = useState(() => placeFor<string>(list)?.extra ?? '')
  // Arrow navigation gives a card real focus. If a refresh removes it,
  // send typing back to this search before the chat can take the keys.
  const threadField = useRef<HTMLInputElement>(null)
  const focusedThread = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (!focusedThread.current || focusedThread.current.isConnected) return
    focusedThread.current = null
    if (document.activeElement === document.body) threadField.current?.focus({ preventScroll: true })
  })
  // The same status filter as the channel list, kept for this channel's panel alone.
  const [mask, setMask] = useThreadFilter(state?.me.id ?? '', `panel:${channelId}`)
  const channel = state?.channels.find((c) => c.id === channelId)
  // Threads start from a message in an agent's project channel, so that is where Create Thread goes.
  const creates = Boolean(state && channel && channel.type === 0 && agentIn(state, channel) && can(P.SEND_MESSAGES, channel) && can(P.CREATE_PUBLIC_THREADS, channel))
  const q = query.trim().toLowerCase()
  const unread = (t: Channel) => snowflakeGt(lasts[t.id], seen[t.id])
  const named = (state?.threads ?? []).filter((t) => t.parent_id === channelId && matchesTitle(t, q))
  const threads = named
    .filter((t) => mask & markBit(placedAs(sessions[t.id]), unread(t)))
    .sort((a, b) => (BigInt(lasts[b.id] ?? b.id) > BigInt(lasts[a.id] ?? a.id) ? 1 : -1))
  const rank = (t: Channel) => RANK[placedAs(sessions[t.id])] ?? 3
  const open = threads.filter((t) => !t.thread_metadata?.archived).sort((a, b) => rank(a) - rank(b))
  const older = threads.filter((t) => t.thread_metadata?.archived)
  // From the state a search may show, as `threads` is.
  const names = (text: string) => plain(text, nameOfUser, (id) => state?.channels.find((c) => c.id === id)?.name ?? null)
  // A thread's first prompt is the channel message it was started from.
  const loaded = new Map<string, Message>()
  for (const m of entry?.list ?? []) loaded.set((m as Message & { thread?: { id: string } }).thread?.id ?? m.id, m)
  const from = entry?.loading || (entry && !entry.hasMore) ? null : channelId
  // An iPad's list is a phone's.
  const wide = useDesk(), tablet = useTablet(), desk = wide && !tablet
  const search = (
    <div className="thread-search-tools">
      <label className="search">
        <Icon name="search" size={18} />
        <input dir="auto" ref={threadField} autoFocus={!fits('(pointer: coarse)')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search thread names" aria-label="Search thread names" />
      </label>
      <ThreadFilter mask={mask} change={setMask} />
    </div>
  )
  const rows = useRef<HTMLDivElement>(null)
  usePlaceBack(list, rows, threads.length > 0)
  // A card's line comes once its thread is read, and those under it make room.
  useRowsGlide(rows, `${q}:${mask}:${threads.length > 0}`)
  const openFrom = (id: string) => {
    const card = rows.current?.querySelector(`[data-place="${CSS.escape(id)}"]`)
    if (card) keepFrom(list, card, id, query)
    onOpen(id)
  }
  const row = (t: Channel) => <ThreadCard key={t.id} thread={t} session={sessions[t.id]} unread={unread(t)} starter={loaded.get(t.id)} from={from} names={names} onOpen={openFrom} />
  const body = (
    <div ref={rows} className="panel-body" onKeyDown={threadKeys}
      onFocusCapture={e => { focusedThread.current = e.target.closest('.thread-open') }}
      onBlurCapture={e => { if (e.relatedTarget) focusedThread.current = null }}
      onMouseDownCapture={e => {
        if (e.button === 0 && document.activeElement === threadField.current && e.target instanceof Element && e.target.closest('.thread-open')) e.preventDefault()
      }}>
      {threads.length === 0 &&
        (named.length > 0 ? (
          <div className="mark-empty" role="status">
            No matching threads. <button onClick={() => setMask(ALL_MARKS)}>Show all statuses</button>
          </div>
        ) : q ? (
          <Empty icon="search" title="No matching threads" />
        ) : (
          <Empty icon="threads" title="No threads yet">{noAgents ? 'Threads in this channel show here.' : `A message in ${channel ? inSentence(`#${channel.name}`) : 'this channel'} starts one.`}</Empty>
        ))}
      {open.length > 0 && (
        <div className="panel-section">
          Active <span className="num">{open.length}</span>
        </div>
      )}
      {open.length > 0 && <div className="thread-group">{open.map(row)}</div>}
      {older.length > 0 && (
        <div className="panel-section">
          Archived <span className="num">{older.length}</span>
        </div>
      )}
      {older.length > 0 && <div className="thread-group">{older.map(row)}</div>}
    </div>
  )
  if (modal)
    return (
      <Dialog title="Threads" className="modal threads-modal" bare onClose={onClose}>
        {(close) => (
          <>
            <header className="threads-modal-head">
              <Icon name="threads" size={24} />
              <h2>Threads</h2>
              <div className="panel-search" onKeyDown={threadKeys}>
                {search}
              </div>
              {creates && (
                <button className="button success thread-create" onClick={onCreate}>
                  Create
                </button>
              )}
              <button type="button" className="icon-button" onClick={close} aria-label="Close">
                <Icon name="close" />
              </button>
            </header>
            {body}
          </>
        )}
      </Dialog>
    )
  return (
    <Panel
      title="Threads"
      icon="threads"
      kind="threads"
      sheet
      onClose={onClose}
      action={creates ? { label: W.createThread, icon: 'plus', run: onCreate } : undefined}
      anchor=".chat-header [aria-label='Threads']"
      extra={
        desk ? (
          <>
            <div className="panel-search" onKeyDown={threadKeys}>
              {search}
            </div>
            {creates && (
              <button className="button success thread-create" onClick={onCreate}>
                Create
              </button>
            )}
          </>
        ) : undefined
      }
    >
      {creates && !desk && (
        <button className="create-thread" onClick={onCreate}>
          <Icon name="threads" size={24} />
          <span>Create Thread</span>
          <Icon name="chevron" size={20} />
        </button>
      )}
      {!desk && (
        <div className="panel-search" onKeyDown={threadKeys}>
          {search}
        </div>
      )}
      {body}
    </Panel>
  )
}

// Who is in a channel, as its member list shows them: the shared bot as one member per machine,
// each with its own Discord picture (a machine is the Discord bot its agent posts as there,
// machine_bots: that bot is not listed again); and who of them is online. The list and the phone
// header's "N Online" both count from here.
export type MemberRow = { key: string; user: HubState['users'][number]; machine?: { machine: string; online: boolean; activity?: string | null } }
const memberOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
/** The name every list of people gives a row: a machine's own bot is that machine. */
export const memberName = (r: MemberRow, machineName: (machine: string) => string) => (r.machine ? machineName(r.machine.machine) : (r.user.global_name ?? r.user.username))
export function memberRows(state: HubState, channel: Channel | undefined, presence: Record<string, Presence>, participants?: ReadonlySet<string>) {
  const rows = withMachines(state, peopleIn(state, channel).filter(u => !participants || participants.has(u.id)), presence, participants && channel)
  const onDiscord = (r: MemberRow) => !r.machine && shownStatus(state, r.user, presence) === undefined
  const isOn = (r: MemberRow) => r.machine ? r.machine.online : memberGroup(shownStatus(state, r.user, presence)) === 'Online'
  return { rows, isOn, onDiscord }
}
/** Only a reported Discord presence can put a mirrored person in Online or Offline (X057). */
function shownStatus(state: HubState, u: HubState['users'][number], presence: Record<string, Presence>): PresenceStatus | undefined {
  if (u.id === state.me.id) return ownStatus(state, presence[u.id])
  return u.discord ? presence[u.id]?.discord_status : presence[u.id]?.status ?? 'offline'
}
export function memberGroup(status: PresenceStatus | undefined) {
  if (!status) return 'On Discord'
  return status === 'offline' || status === 'invisible' ? 'Offline' : 'Online'
}
export function memberStatus(state: HubState, r: MemberRow, presence: Record<string, Presence>): PresenceStatus | undefined {
  if (!r.machine) return shownStatus(state, r.user, presence)
  if (!r.machine.online) return 'offline'
  const ownId = machineBotId(state, r.machine.machine)
  const status = ownId && presence[ownId]?.status
  return status && status !== 'offline' && status !== 'invisible' ? status : 'online'
}
/** These people as rows: a shared bot as each of its machines, a machine's own bot only as its machine. In a
 *  `thread` either is the one machine that works there: its Discord bot is not online by itself, the machine is. */
export function withMachines(state: HubState, people: HubState['users'], presence: Record<string, Presence>, thread?: Channel): MemberRow[] {
  const asMachine = (shared: HubState['users'][number], m: NonNullable<Presence['machines']>[number]): MemberRow => ({ key: `${shared.id}:${m.machine}`, user: shared, machine: m })
  const working = thread && machineOf(state, thread)?.toLowerCase()
  const expanded: MemberRow[] = people.flatMap((u): MemberRow[] => {
    const machines = u.bot ? presence[u.id]?.machines : undefined
    if (machines?.length && !thread) return machines.map((m) => asMachine(u, m))
    const here = machines?.find((m) => m.machine.toLowerCase() === working)
    if (here) return [asMachine(u, here)]
    const own = u.bot ? Object.keys(state.machine_bots ?? {}).find((machine) => machineBotId(state, machine) === u.id)?.toLowerCase() : undefined
    for (const shared of own ? state.users : []) {
      const m = presence[shared.id]?.machines?.find((m) => m.machine.toLowerCase() === own)
      if (m) return [asMachine(shared, m)]
    }
    return [{ key: u.id, user: u }]
  })
  return [...new Map(expanded.map((r) => [r.key, r])).values()]
}

function AwayAside({ machine, fleet }: { machine: string; fleet: readonly MachineSummary[] }) {
  const m = fleet.find((f) => f.name.toLowerCase() === machine.toLowerCase())
  return m?.online === false ? ` (${awayState(m).toLowerCase()})` : null
}

/** Where a thread's members would be listed, while they are read or cannot be. */
export function RosterNote({ read, retry }: { read: boolean; retry?: () => void }) {
  const wait = <Outlines of="member" label="Loading members" />
  if (retry) return <NotLoaded reads={retry} meanwhile={wait}>Couldn't load the members.</NotLoaded>
  return read ? <p className="member-empty">Member list unavailable</p> : wait
}
const rosters = known<Set<string>>()

// Keep identities only for the currently open, authorised roster. Never
// substitute the server list while loading or if an older hub lacks the read.
export function useThreadRoster(id: string | undefined, left: boolean) {
  const viewer = useStore(d => d.viewerVersion)
  const [result, setResult] = useState<{ id: string; viewer: typeof viewer; ids: Set<string>; retry?: () => void } | null>(null)
  useEffect(() => {
    setResult(null)
    if (!id || left) return
    let revision = 0
    const read = (changed = false) => {
      const request = ++revision
      // Someone came or went: the rows stay until the new list is there.
      if (!changed) setResult(null)
      void call<{ user_ids: string[] }>(`/client/channels/${id}/thread-members`).then(({ user_ids }) => {
        if (request !== revision || viewer !== store.data.viewerVersion) return
        const ids = new Set(user_ids)
        rosters.set(id, ids, id)
        setResult({ id, viewer, ids })
      }, (e: unknown) => {
        if (request !== revision) return
        if (refused(e)) rosters.drop(id)
        // Whom it held last stays in sight while the hub is away.
        const kept = rosters.get(id)
        setResult({ id, viewer, ids: kept ?? new Set(), ...(!refused(e) && !kept && { retry: () => read() }) })
      })
    }
    read()
    const off = store.onEvent((type, data) => {
      if (type === 'RESYNC') read()
      else if ((type === 'THREAD_ROSTER_CHANGED' && data.id === id) || (type === 'THREAD_MEMBER_UPDATE' && data.id === id && data.joined)) read(true)
    })
    return () => { revision++; off() }
  }, [id, left, viewer])
  const now = !left && result && result.id === id && result.viewer === viewer ? result : null
  return { ids: now?.ids ?? (!left && id ? rosters.get(id) : undefined) ?? null, retry: now?.retry }
}

/** A thread's agent (AgentCards.tsx), the first tab of the thread's page. */
export function AgentTab({ channelId, onOpen }: { channelId: string; /** A thread its agent works with. */ onOpen: (id: string) => void }) {
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const viewer = store.settingsViewer()
  useEffect(() => setSheet(null), [viewer])
  return (
    <>
      <div className="panel-body">
        <AgentCards key={channelId} id={channelId} onOpen={onOpen} onSheet={setSheet} />
      </div>
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </>
  )
}

export function MembersPanel({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const state = useSearchState()
  const fleet = useStore((d) => d.machines)
  const thread = state?.threads.find(t => t.id === channelId)
  const here = thread ?? state?.channels.find(c => c.id === channelId)
  const left = !!state?.left_threads?.includes(channelId)
  const { ids: participants, retry } = useThreadRoster(thread?.id, left)
  const typing = useTyping(channelId)
  const machineName = useMachineName()
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const viewer = store.settingsViewer()
  useEffect(() => {
    setOpened(null)
    setSheet(null)
  }, [viewer])
  const presence = usePresences()
  const page = useContext(Embedded)
  // A phone and an iPad, as Discord's iOS member lists: each group is a card of rows. A computer's
  // column keeps its plain rows.
  const cards = !useDesktop()
  const compact = !useDesk()
  const checking = useStore((d) => Boolean(d.pendingAccess))
  if (!state) return null
  // While his access is checked again the list is held back, but the panel and a profile open from it
  // stay: what he opened, and the way back to it, outlast the check. A channel that is gone closes it.
  if (!here) return checking ? (
    <Panel title="Members" icon="members" kind="members" onClose={onClose}>
      <div className="panel-body" aria-busy="true" />
      {sheet && <Sheet spec={sheet} onClose={() => (setSheet(null), setOpened(null))} />}
    </Panel>
  ) : null
  // Not read yet: two groups, as those online and offline come, their heads not yet said.
  if (thread && !left && !participants && !retry) return (
    <Panel title="Members" icon="members" kind="members" onClose={onClose}>
      <div className="panel-body">
        {[3, 2].map((rows, i) => {
          const people = <Outlines of="member" rows={rows} label={i ? undefined : 'Loading members'} />
          return <Fragment key={rows}>
            <HeadUnread />
            {cards ? <div className="member-card">{people}</div> : people}
          </Fragment>
        })}
      </div>
    </Panel>
  )
  if (thread && !participants?.size) return (
    <Panel title="Members" icon="members" kind="members" onClose={onClose}>
      <div className="panel-body">
        <div className="panel-section">Thread members</div>
        {/* Most threads: one he has not joined shows no roster. The line stands where the rows would, in their card. */}
        {cards ? (
          <div className="member-card">
            <RosterNote read={left || Boolean(participants)} retry={retry} />
          </div>
        ) : (
          <RosterNote read={left || Boolean(participants)} retry={retry} />
        )}
      </div>
    </Panel>
  )
  // A member's profile card, beside the list as Discord's; the row stays lit while it is open.
  const cardAt = (el: Element): SheetAt => {
    const box = () => {
      const row = el.getBoundingClientRect()
      const edge = el.closest('.side-panel')?.getBoundingClientRect().left ?? row.left
      return new DOMRect(edge, row.top, row.right - edge, row.height)
    }
    return { rect: box(), side: 'left', measure: measured(() => el.isConnected ? box() : null) }
  }
  const press = (key: string, of: ProfileOf) => ({
    onClick: (e: React.MouseEvent) => {
      setOpened(key)
      setSheet(profileSheet(of, cardAt(e.currentTarget), channelId))
    },
    onContextMenu: nameMenu((at, el) => {
      setOpened(key)
      setSheet(userMenu(of, at, cardAt(el), channelId, (spec) => { setOpened(key); setSheet(spec) }))
    }),
  })
  const all = [...state.channels, ...state.threads]
  const where = (id: string | null) => {
    if (!id) return ''
    if (id === channelId) return 'here'
    const c = all.find((x) => x.id === id)
    return c ? (state.threads.some((t) => t.id === id) ? plain(c.name ?? '') : `#${c.name}`) : 'elsewhere'
  }
  const now = performance.now()
  const isTyping = (id: string) => (typing?.[id] ?? 0) > now
  const status = (id: string) => (id === state.me.id ? ownStatus(state, presence[id]) : (presence[id]?.status ?? 'offline'))
  // What a member's line says under the name: one rule for a person, the shared bot and a
  // machine's own bot, so a row that stands for two (a machine and its bot) says what both did.
  const notesOf = (u: (typeof state.users)[number]) => {
    const p = presence[u.id]
    const notes: string[] = []
    if (u.pending) notes.push(u.discord ? 'On Discord' : 'Not yet on Vocorum')
    const custom = !u.bot && liveCustom(u.id === state.me.id ? state.user_status?.custom_status : p?.custom_status)
    if (custom && !isTyping(u.id)) notes.push(custom.text)
    if (isTyping(u.id)) notes.push(u.bot ? 'working here' : 'typing here')
    // Keep explicit status and live typing in the phone drawer. A device or
    // machine's passive activity belongs in the expanded profile there.
    if (compact) return notes
    if (u.bot && p?.activity && !p.machines?.length) notes.push(p.activity)
    for (const d of p?.devices ?? []) notes.push(sideBySide([`${d.name}${d.visible ? '' : ' (away)'}`, where(d.channel_id)]))
    if (u.bot && p?.machines?.length) notes.push(p.machines.map((m) => `${machineName(m.machine)}${m.online ? '' : ' (offline)'}`).join(', '))
    return notes
  }
  const row = (u: (typeof state.users)[number]) => {
    const st = shownStatus(state, u, presence)
    const notes = notesOf(u)
    return (
      <button key={u.id} data-key={u.id} className={`member${memberGroup(st) === 'Offline' ? ' away' : ''}${opened === u.id ? ' open' : ''}`} {...press(u.id, { user: u })}>
        <span className="member-avatar">
          <Avatar id={u.id} name={u.global_name ?? u.username} size="panel" version={u.avatar} />
          {st && <StatusDot status={st} typing={isTyping(u.id)} label={STATUS_TEXT[st]} />}
        </span>
        <span className="member-name">
          <span className="member-line">
            <b dir="auto" style={{ color: nameColor(state, here, u.id) }}><E>{u.global_name ?? u.username}</E></b>
            {u.bot && <BotTag />}
            {u.guest && mayShare() && <GuestTag />}
            {u.id === owner && (
              <span className="owner-crown" role="img" aria-label="Server Owner" title="Server Owner">
                <Icon name="crown" size={14} />
              </span>
            )}
          </span>
          {notes.length > 0 && <span className="member-note" dir="auto">{notes[0]}{notes.length > 1 ? `, +${notes.length - 1}` : ''}</span>}
        </span>
      </button>
    )
  }
  const { rows, isOn, onDiscord } = memberRows(state, here, presence, thread ? participants! : undefined)
  if (opened && !rows.some(row => row.key === opened)) {
    setOpened(null)
    setSheet(null)
  }
  // Sort the names actually shown, after merging each machine with its bot.
  // The role and online groups below inherit this order without changing counts.
  const label = (r: MemberRow) => memberName(r, machineName)
  rows.sort((a, b) => memberOrder.compare(label(a), label(b)))
  const render = (r: MemberRow) => {
    if (!r.machine) return row(r.user)
    const u = r.user
    // The machine's own Discord bot, merged into this row: its picture when the machine has no
    // icon of its own, and its status and line (Idle, what it is doing, its devices) kept.
    const ownId = machineBotId(state, r.machine.machine)
    const own = ownId ? state.users.find((x) => x.id === ownId) : undefined
    const st = memberStatus(state, r, presence)
    const working = isTyping(u.id) || (own !== undefined && isTyping(own.id))
    const off = r.machine.online ? undefined : fleet.find((m) => m.name.toLowerCase() === r.machine!.machine.toLowerCase())
    // Under "Offline" it says what that is, where the hub knows.
    const notes = working ? ['working here'] : off?.away?.why ? [awayState(off)] : compact ? [] : [...(r.machine.activity ? [r.machine.activity] : []), ...(own ? notesOf(own) : [])]
    return (
      <button key={r.key} data-key={r.key} className={`member${r.machine.online ? '' : ' away'}${opened === r.key ? ' open' : ''}`} {...press(r.key, { user: u, machine: r.machine.machine })}>
        <span className="member-avatar">
          <Avatar id={u.id} name={machineName(r.machine.machine)} size="panel" machine={r.machine.machine} />
          {st && <StatusDot status={st} typing={working} label={STATUS_TEXT[st]} />}
        </span>
        <span className="member-name">
          <span className="member-line">
            <b style={{ color: authorColor(state, here, u.id, r.machine.machine) }}>{machineName(r.machine.machine)}</b>
            <BotTag />
          </span>
          {notes.length > 0 && <span className="member-note" dir="auto">{notes[0]}{notes.length > 1 ? `, +${notes.length - 1}` : ''}</span>}
        </span>
      </button>
    )
  }
  const discord = rows.filter(onDiscord)
  const offline = rows.filter((r) => !isOn(r) && !onDiscord(r))
  // As Discord: a role shown separately heads the online people whose highest such role it is;
  // everyone else online follows under Online. Machines stay with Online.
  // As Discord's: a channel's list crowns the server's owner and, as a page, opens with Invite
  // Members; a thread's list does neither.
  const owner = thread ? undefined : ownerOf(state, here)
  const invite = page && !thread && here !== undefined && !isDm(here) && canInvite(here.guild_id)
  const groupOf = (r: MemberRow) => (r.machine ? undefined : rolesOf(state, here, r.user.id).find((role) => role.hoist))
  const grouped = rows.filter(isOn).map((r) => ({ r, role: groupOf(r) }))
  const hoisted = [...new Map(grouped.flatMap((g) => (g.role ? [[g.role.id, g.role] as const] : []))).values()].sort((a, b) => b.position - a.position)
  const online = grouped.filter((g) => !g.role).map((g) => g.r)
  const group = (members: MemberRow[]) => (cards ? <div className="member-card">{members.map(render)}</div> : members.map(render))
  return (
    <Panel title="Members" icon="members" kind="members" onClose={onClose}>
      <div className="panel-body">
        {invite && (
          <button className="invite-row" onClick={() => sessionActions.settings?.('invite')}>
            <Icon name="invite" size={24} full />
            <span>Invite Members</span>
            <Icon name="chevron" size={24} />
          </button>
        )}
        {hoisted.map((role) => {
          const held = grouped.filter((g) => g.role?.id === role.id).map((g) => g.r)
          return (
            <Fragment key={role.id}>
              <div className="panel-section">
                {/* Discord's member group heads: "Online — 2". */}
                <bdi>{role.name}</bdi> — <span className="num">{held.length}</span>
              </div>
              {group(held)}
            </Fragment>
          )
        })}
        {online.length > 0 && (
          <div className="panel-section">
            Online — <span className="num">{online.length}</span>
          </div>
        )}
        {online.length > 0 && group(online)}
        {discord.length > 0 && (
          <>
            <div className="panel-section">
              On Discord — <span className="num">{discord.length}</span>
            </div>
            {group(discord)}
          </>
        )}
        {offline.length > 0 && (
          <>
            <div className="panel-section">
              Offline — <span className="num">{offline.length}</span>
            </div>
            {group(offline)}
          </>
        )}
      </div>
      {sheet && <Sheet spec={sheet} onClose={() => (setSheet(null), setOpened(null))} />}
    </Panel>
  )
}
