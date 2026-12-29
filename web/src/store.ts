// One external store for hub state, message caches and typing, fed by the
// REST API and the event socket.

import type { Job } from './jobs.ts'
import type { ItemForm, ItemMail, OpenForm } from '../../src/form-types.ts'
import { keepSame } from './keep-same.ts'
import { chatsFirst, opens } from './chat-first.ts'
import { keepClicked } from './chosen.ts'
import { bindInput, inputOwner } from './input-owner.ts'
import { lostByReload } from './busy.ts'
import { ApiError, call, lineBack, lineLost, onOutlived, onUnsure, resetWriting, stopWriting } from './api.ts'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { eventApplied, eventsTold, eventsWait } from './perf.ts'
import { afterThoseInLine, behind, draws, onceShown } from './in-line.ts'
import { recentUntil, snowflakeTime } from './thread-list.ts'
import { KEEP_DAYS, lastOwner } from './kept-owner.ts'
import { iosApp } from './native.ts'
import { KEEP_CHATS, editKeptMessage, flushKept, keepOpened, keepPage, keptEmpty, keptPage, keptRead, keptWhole, lendScreen, messagesRead, openMessages, reconcileKeptPage, removeKeptMessages } from './message-cache.ts'
import { takesPlace } from './row-key.ts'
import { botMachine } from './scope.ts'
import { hasStart, keepSince, keepStart, keptStart, isOld, sinceThen, startHere, type KeptStart, type StartHeld, type StartNow } from './kept-start.ts'
import { doing, keepFleet, keptFleet, onlyReadable, unvouched } from './kept-fleet.ts'
import { bits, can, canSend, P } from './perms.ts'
import { frameOf, isGuest } from './guests/frames.ts'
import { unclear } from './guests/unclear.ts'
import { latestReceipt, Receipts } from './receipts.ts'
import { facesRead } from './kept-faces.ts'
import { forgetMissingImages, forgetPicture, retryForbiddenPictures } from './Avatar.tsx'
import { forgetRunClocks, hasRunClock, keepRunClock, sampleRun } from './run-clock.ts'
import { forgetRuns, watchRun } from './run-watch.ts'
import { because, failureText } from './failure.ts'
import { redNote } from './red-notes.ts'
import { notDoneFor, orNotDone } from './writes.ts'
import { categoryMachine } from '../../src/category-machine.ts'
import { previewWords } from '../../src/preview-text.ts'
import { counts, mentionsUser, mutedNow } from '../../src/red-number.ts'
import { sampleReplicas, type ReplicaReports, type ReplicaSamples } from '../../src/replica-health.ts'
import { afterStep, serversOf, shownOrder, withServers, type ServerItem, type ServerOrder, type ServerStep } from '../../src/server-order.ts'
import { activitySummary } from './activity.ts'
import type { Friend, FriendLink } from './friends/connect.ts'
import { displayName, machineLabel, nameWith, onDay, plain } from './text.ts'
import type { OpenList, OpenLists } from '../../src/open-lists.ts'
import { TIP_TIMES, TIPS_OFF, tipDue, type Tip, type TipCounts } from '../../src/tips.ts'
import { forkToOpen, receiveQueue } from './queue.ts'
import { goTo } from './layers.ts'
import { leave as leaveCall } from './voice.ts'
import { forkThreadOf, QUEUE_EVENT, withDelivery, type Delivery } from './busy-contract.ts'
import { sessionActions } from './session-actions.ts'
import { api, connectEvents, reportTyping, type Line, type ServiceOutcome, type ServicesHost, type ServiceVerb, type Bookmark, type GoneChat, type HubRequest, type MachineRoutines, type Reminder, type Schedule, toReminder, type Channel, type ChannelIn, type DmPreview, type ThreadCardSummary, type Stretch, type HubState, type HubStateIn, type Presence, type MachineSummary, type Message, type Command, type Guild, type Service, type SessionLink, type SessionSummary, type User, type Writer, type Role, type GuildMember, type Overwrite, type ChosenStatus, type CustomStatus, type NotifySetting } from './api.ts'
import { hubNow } from './hub-clock.ts'
import { callOff } from './writes.ts'
import { readsAhead, readsForHim } from './waited-for.ts'

// Messages not loaded between two loaded ones: more than a page arrived while this view slept,
// or while the chat was closed and it opened from the page the device kept. Never left for the
// reader to load: an open chat loads it by itself, page by page (useMessageHistory.ts).
export type Gap = { after: string; before: string }
type BeforePrepend = (gap?: Gap) => Promise<void> | undefined
// `staleFrom`: the newest message that was loaded when the event socket closed. Until the
// newest page is fetched again (the catch-up), what lies between it and messages arriving live
// is unknown: those wait in `waiting` and join the list with that page, after the gap if there
// is one. `overdue`: the catch-up failed or is taking too long, so they no longer wait: they
// are in the list behind a gap that stands for what may be missing.
// `sent`: this person's latest send from this window, by the id of its row: the local one, or
// the hub's when it had none until then (a file, a voice note). `filling`: the gap being loaded.
// `through`: the channel's newest message when the newest page was asked for. Everything up to it is
// in the list or no longer exists (deleted, or a Board's carrier): reaching the end reads that far.
// `early`: rows from above the newest page (the stretch round the message he read last) came before the event line first
// spoke, at this count of the chat's changes: what changed in them until then nobody told this page.
export type ChannelMessages = { list: Message[]; hasMore: boolean; loading: boolean; initialPending?: boolean; initialFailed?: boolean; sent?: string; gaps?: Gap[]; filling?: string; staleFrom?: string; waiting?: Message[]; overdue?: true; kept?: true; early?: string; readAt?: string; through?: string }
/** Its newest page is in: only then does what is here say whether a message exists. A read on its way, as a press begins
 * one before he lets go, is not it. */
export const firstPageIn = (page: ChannelMessages | undefined): page is ChannelMessages => Boolean(page && !page.initialPending && !page.initialFailed)
/** The message may have come after what is here, and the read that brings it is still to come: nothing says it is gone. */
export const stillToCome = (page: ChannelMessages | undefined, id: string) => Boolean(page?.staleFrom && snowflakeGt(id, page.staleFrom) &&
  !page.list.some((m) => m.id === id) && !page.gaps?.some((g) => snowflakeGt(id, g.after) && snowflakeGt(g.before, id)))
/** Something is known of it: messages, or that it has none. That stands while it is asked for again (as the app starts, as the
 * line comes back), so only what is not known shows outlines: `loading` alone does not say which. */
export const pageKnown = (page: ChannelMessages | undefined) => Boolean(page && (page.list.length || (firstPageIn(page) && !page.hasMore)))
/** A chat on the page, as the read position asks it (Chat.tsx). */
export type Reader = { open: () => boolean; atEnd: () => boolean }

// A state response alone never certifies the messages already in memory.
// Record the viewer and version known *before* the newest page was requested.
function historyVersion(state: HubState | null, channelId: string) {
  const history = state?.history, version = history?.versions[channelId]
  return state && history && version !== undefined ? `${state.me.id}:${history.instance}:${version}` : undefined
}
const changesOf = (history: HubState['history'], channelId: string) => (history ? `${history.instance}:${history.versions[channelId] ?? 0}` : '')

// After a wake: how long other people's live messages wait for the catch-up before they are
// shown behind a gap, how long one try at the catch-up may take, and how soon a failed one is
// tried again (doubling up to the last).
const HOLD_MS = 5000
const CATCH_UP_MS = 10_000
// How long a chat opened on what the device kept waits with its newest messages for the hub's first state (openKept).
const FIRST_STATE_MS = 5000
// What his agents do is kept on the device so long after it changed, with all that changes until then.
const FLEET_KEPT_MS = 3000
// And how long an app's line, open before the page, waits to hear what the hub calls it (hearLine).
const LINE_NAMED_MS = 1000
const RETRY_MS = [2000, 30_000] as const

// Messages a channel keeps once no view shows it, and once its reader is back at the newest.
const KEEP_HIDDEN = 100
// Where he left it reading further up, it keeps the rows from there on as well, with a few above them, up to this many.
const KEEP_LEFT = 300, KEEP_ABOVE = 20
// Stretches read for chats that nobody has open.
const KEEP_AHEAD = 12
// Discord's IS_VOICE_MESSAGE flag.
const IS_VOICE = 1 << 13

export const KEEP_AT_BOTTOM = 200

// A voice note: alone (voice-outbox.ts), or with files (outbox.ts).
const spoken = (m: { flags?: number; voice?: unknown }) => Boolean(m.voice || (m.flags ?? 0) & IS_VOICE)
const unfinished = (m: Message) => m.local || m.pending || m.local_voice
const laterEdit = (a: Message, b: Message) => !!a.edited_timestamp &&
  Date.parse(a.edited_timestamp) > (b.edited_timestamp ? Date.parse(b.edited_timestamp) : 0)

export function readable(channel: Channel | undefined) {
  if (!channel?.permissions || !/^\d+$/.test(channel.permissions)) return false
  const have = bits(channel.permissions), want = P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY
  return !!(have & P.ADMINISTRATOR) || (have & want) === want
}

/** Listed for him, and what was said there may be shown him again. A chat whose rights are not known yet counts. */
export const givenBack = (channel: Channel | undefined) => !!channel && (channel.permissions === undefined || readable(channel))

// Where a chat nobody shows may be cut: at its last hole. Not at the one a catch-up still has to look at (staleFrom):
// what he sent meanwhile stands behind it, and cut there the chat came back as that one message until the hub answered.
const lastHole = (page: ChannelMessages) => page.gaps?.findLast((g) => g.after !== page.staleFrom)?.before

// A history read needs the original boundary until it settles. Keep one
// continuous stretch: an unfinished send cannot be fetched again by paging.
function retained(page: ChannelMessages, keep: number, cut?: string) {
  if (page.loading) return page
  const { list } = page
  let start = 0
  while (start < list.length && (start < list.length - keep || (cut && snowflakeGt(cut, list[start]!.id)))) {
    if (unfinished(list[start]!)) break
    start++
  }
  if (!start) return page
  const tail = list.slice(start)
  return { ...page, list: tail, hasMore: true, gaps: openGaps(tail, page.gaps) }
}

export type NoticeAction = { label: string; danger?: boolean; run: () => void }
/** Where only a fresh page helps: an app has no reload of its own. */
export const RELOAD: NoticeAction = { label: 'Reload', run: () => location.reload() }
/** `chat`: whose box it stands over, when that chat is on screen. `here`: it goes when he leaves that chat.
 *  `pill`: a word at the head of the window (Copied), with nothing to press. `going`: it is under way, so it has the ring.
 *  `plain`: nothing was done and nothing failed, so it has no mark. */
type NoticeMore = { chat?: string; here?: boolean; pill?: boolean; going?: boolean; plain?: boolean; /** A second thing to press. */ also?: NoticeAction }
export type Notice = NoticeMore & { text: string; bad?: boolean; action?: NoticeAction }

type InboxList = 'bookmarks' | 'reminders' | 'requests'
/** Those that one person has: what waits for his word is the hub owner's alone. */
const inboxOf = (state: HubState): readonly InboxList[] => (state.hub_owner !== false ? ['reminders', 'bookmarks', 'requests'] : ['reminders', 'bookmarks'])
type Data = {
  inboxReads?: Partial<Record<InboxList, 'loading' | 'failed' | 'ready'>>
  state: HubState | null
  /** Opened with no hub in reach, on what this device kept: when that was so (ms). Gone with the hub's own answer. */
  keptAt?: number
  messages: Record<string, ChannelMessages>
  // In conversation order, but never used as a history cursor or counted as unread.
  privateReplies: Record<string, Message[]>
  // channel id -> user id -> typing until (ms)
  typing: Record<string, Record<string, number>>
  online: boolean
  // Private result sets belong to the access and connection that requested them.
  accessVersion?: number
  // Guilds whose old directory cannot supply search results until refreshed.
  pendingAccess?: ReadonlySet<string>
  viewerVersion?: number
  // The last server removed from the hub (GUILD_DELETE) and its chats, so a page open on one leaves it.
  goneGuild?: { id: string; channels: string[] }
  /** A slow first event greeting is not a failed connection. */
  eventsClosed?: boolean
  // A greeting confirms transport, not the presence snapshot for that connection.
  presencePending?: boolean
  /** The hub has answered with the state since the app was last brought to the front, and its event line stayed silent for a moment after it. */
  stateHeard?: boolean
  // The connection went a moment ago (hub-away.ts says for how long that is a moment): what was known stays shown as it
  // was, until the hub has said it again or the moment is over. An update restarts the hub so.
  quiet?: boolean
  seen: Record<string, string>
  sessions: Record<string, SessionSummary>
  /** Whether the hub's list of sessions has been read since the app opened. Until then it is empty, or what this device kept (`sessionsKept`). */
  sessionsRead: boolean
  /** `sessions` begin with what this device kept (kept-fleet.ts): the hub has not said yet what its agents do now. */
  sessionsKept?: true
  /** The last try to read them failed; it is tried again by itself. */
  sessionsFailed?: boolean
  machines: MachineSummary[]
  favourites: string[]
  /** The order of his servers as the hub keeps it, and his own changes it has not answered yet, which are shown
   *  on top of it. Null: this hub keeps none. */
  serverOrder: { kept: ServerOrder; steps: readonly ServerStep[] } | null
  closedDms: Record<string, number>
  mentions: Record<string, number>
  // Channels marked unread by hand, to the message: they stay unread while open.
  held: Record<string, string>
  // How many messages came after the one he had read to, as the hub counted them, where a chat holds not all of them; and the
  // newest there was.
  counted: Record<string, { after: string; through: string; count: number }>
  links: Record<string, number>
  output: Record<string, boolean>
  services: Service[] | null
  /** Where they run, from a hub that says so (one that also takes Clear). */
  servicesHost?: ServicesHost
  replicas?: ReplicaSamples
  // Changes agents asked for, waiting on the hub owner (owner only).
  requests: HubRequest[]
  deciding?: Record<string, symbol>
  privacyDraft?: Partial<NonNullable<HubState['privacy']>>
  // This person's reminders, soonest first; null on a hub without them.
  reminders: Reminder[] | null
  changingReminders?: Record<string, Reminder | 'retired'>
  // The outcome of the last refused action, shown on the row it was about
  // and on identical copies of it. changed: another device acted first.
  reminderNotes?: Record<string, { row: Reminder; text: string; changed: boolean }>
  // Messages waiting to be posted (and ones that failed), soonest first.
  scheduled: Schedule[]
  // This person's bookmarked messages, newest first; null until loaded.
  bookmarks: Bookmark[] | null
  routines: MachineRoutines[]
  // What the app says for a moment (notices.tsx draws it).
  notice: Notice | null
  linked: Record<string, SessionLink[]>
  // Chats opened by their link that no list shows (a test fixture: the hub's src/fixtures.ts);
  // null: asked for, and the hub has none by that id for this person.
  opened: Record<string, Channel | null>
  // One of them for which no answer came: whether there is such a chat is not known.
  unanswered?: string
  // The chats the hub last took from his lists on an access check, each with where a
  // view open on it goes instead: a thread's parent channel while that is listed, else nowhere.
  // Replaced on each withdrawal, so a view reacts to the newest one (App.tsx).
  withdrawn?: Readonly<Record<string, string | null>>
  /** Friends with a Vocorum of their own (friends/connect.ts reads them); undefined until read. */
  friends?: Friend[]
  /** The links he made that still have their day, and who came in with each. */
  friendLinks?: FriendLink[]
}

export const THREAD_TYPES = new Set([10, 11, 12])

// A server's channels in Discord's order: in each category (and among those with none) the text
// channels first, by position, then the voice ones (voice, stage), by position; ties by age.
const VOICE_TYPES = new Set([2, 13])
export const byChannelOrder = (a: Channel, b: Channel) =>
  Number(VOICE_TYPES.has(a.type)) - Number(VOICE_TYPES.has(b.type)) || (a.position ?? 0) - (b.position ?? 0) || (snowflakeGt(a.id, b.id) ? 1 : snowflakeGt(b.id, a.id) ? -1 : 0)

export function snowflakeGt(a: string | null | undefined, b: string | null | undefined) {
  if (!a) return false
  if (!b) return true
  return a.length !== b.length ? a.length > b.length : a > b
}

export const DM_GUILD = '@me'
const NO_COMMANDS: Command[] = []
export const isDm = (c: { type: number } | undefined) => c?.type === 1 || c?.type === 3
// Chats whose newest message the hub says, and that keep it live: a DM's row, a thread's card.
/** An agent talks in a thread, and in a channel that is one conversation: that one has a session. */
export const agentTalks = (c: { id: string; type: number } | null | undefined) => Boolean(c && (THREAD_TYPES.has(c.type) || store.data.sessions[c.id]))
const hasPreview = (c: { type: number } | undefined) => isDm(c) || (c !== undefined && THREAD_TYPES.has(c.type))
const replyPreview = (m: Message): DmPreview => ({
  id: m.id, author_id: m.author.id, ...previewWords(m), ...(m.author.writer && { writer: m.author.writer }), ...(m.call && { call: m.call }),
})
// The other person in a direct message (yourself for a note to self).
export function dmUser(c: Channel, me: string) {
  return c.recipients?.find((u) => u.id !== me) ?? c.recipients?.[0]
}
// A DM is named after the person, or after the machine for one with a machine's agent.
export function dmName(c: Channel, me: string) {
  if (c.machine) return agentName(store.data.state?.machine_bots, c.machine)
  const u = dmUser(c, me)
  return u ? personName(u) : 'Direct Message'
}

/** A chat as a line of words names it: a person with @, a text channel with #, and what has its own picture
 *  in the list (a thread, a voice channel, a forum, announcements) by its name alone. */
export function placeName(c: Channel, me: string) {
  return isDm(c) ? `@${dmName(c, me)}` : `${c.type === 0 ? '#' : ''}${plain(c.name ?? '')}`
}

// What the person did here, or was heard live, to something the hub keeps a copy of (read
// positions, the bookmark list). A copy asked for before the hub had a change may predate it,
// so when the copy lands every change it may predate is made again on top. One change per
// key: a later one takes its place.
// A part of the store that moves many times a minute and is read by key (a channel's newest
// message, a person's presence). It is kept apart from `state` and has listeners of its own, by
// key and for the whole, so a change is told only to the parts that show it. What `all` gave is
// never changed: the next change makes another. A hub keeps thousands of chats, so that copy is made
// only once somebody has taken the whole; `get` reads one of them and takes nothing.
// Changes inside a hub event are told with the rest of it (`tell`).
class Keyed<T> {
  private live: Record<string, T> = {}
  private taken = false
  get all(): Readonly<Record<string, T>> {
    this.taken = true
    return this.live
  }
  get = (key: string): T | undefined => this.live[key]
  private byKey = new Map<string, Set<() => void>>()
  private whole = new Set<() => void>()
  // What has moved and nobody was told of yet, each with what it was.
  readonly untold = new Map<string, T | undefined>()
  /** Moves with each of them. */
  moves = 0
  constructor(private held: () => boolean, private before?: () => void) {}
  on(key: string, listener: () => void) {
    const set = this.byKey.get(key) ?? new Set()
    this.byKey.set(key, set.add(listener))
    return () => {
      set.delete(listener)
      if (!set.size && this.byKey.get(key) === set) this.byKey.delete(key)
    }
  }
  onAll = (listener: () => void) => {
    this.whole.add(listener)
    return () => this.whole.delete(listener)
  }
  tell() {
    if (!this.untold.size) return
    this.before?.()
    const keys = [...this.untold.keys()]
    this.untold.clear()
    for (const key of keys) for (const listener of this.byKey.get(key) ?? []) listener()
    for (const listener of this.whole) listener()
  }
  set(key: string, value: T | null | undefined) {
    const was = this.live[key]
    if ((value ?? undefined) === was) return
    if (this.taken) this.live = { ...this.live }
    this.taken = false
    if (value !== null && value !== undefined) this.live[key] = value
    else delete this.live[key]
    if (!this.untold.has(key)) this.untold.set(key, was)
    this.moves++
    if (!this.held()) this.tell()
  }
  replace(next: Record<string, T>) {
    const before = this.live
    this.live = next
    this.taken = true
    const moved = (key: string) => void (!this.untold.has(key) && this.untold.set(key, before[key]))
    for (const key in next) if (next[key] !== before[key]) moved(key)
    for (const key in before) if (!(key in next)) moved(key)
    this.moves++
    if (!this.held()) this.tell()
  }
}

class Changes<T> {
  clear() { this.made.clear() }
  private made = new Map<string, { change: (value: T) => T; taken: number }>()
  private asked = new Set<number>()
  private clock = 0

  // `pending`: on its way to the hub, until `taken` or `drop`. Otherwise the hub has it already.
  make(key: string, change: (value: T) => T, pending = false) {
    const entry = { change, taken: pending ? Infinity : ++this.clock }
    this.made.delete(key)
    this.made.set(key, entry)
    if (!pending && !this.asked.size) this.made.delete(key)
    return entry
  }
  has(key: string, entry: object) {
    return this.made.get(key) === entry
  }
  // The hub has answered: copies asked for from now on hold the change.
  taken(key: string, entry: { taken: number }) {
    if (!this.has(key, entry)) return
    entry.taken = ++this.clock
    if (!this.asked.size) this.made.delete(key)
  }
  // The hub did not take it, or something else settled the matter.
  drop(key: string, entry?: object) {
    if (!entry || this.has(key, entry)) this.made.delete(key)
  }
  // A copy is asked for: `land` puts on it what it may predate, `fail` is for one that never came.
  ask() {
    this.asked.add(++this.clock)
    return this.clock
  }
  land(asked: number, value: T) {
    this.asked.delete(asked)
    for (const entry of this.made.values()) if (entry.taken > asked) value = entry.change(value)
    this.forget()
    return value
  }
  fail(asked: number) {
    this.asked.delete(asked)
    this.forget()
  }
  // A change the hub had before every copy still on its way was asked for is in all of them.
  private forget() {
    const oldest = Math.min(...this.asked)
    for (const [key, entry] of this.made) if (entry.taken < oldest) this.made.delete(key)
  }
}

type Seen = Record<string, string>
type Counted = { count: number; epoch?: string; revision?: number }
type Lifecycle = NonNullable<ChannelIn['lifecycle']>

type ThreadRepair = {
  thread: Channel
  count: number | undefined
  last: string | undefined
  access: number | undefined
  card: ThreadCardSummary
  preview: DmPreview | null
  intermediate?: Set<number>
}

type ThreadEdit = { thread: Channel; access: number | undefined; before: DmPreview; after: DmPreview }

/** Takes the jobs that come with a page of messages, once; `drop`: the page is over, whether it came or not. */
export type PageCards = { land: (jobs?: Job[]) => void; drop: () => void }
type MessagePage = Awaited<ReturnType<typeof api.messages>>
// An answer with older messages that took longer came over a slow line.
const SLOW_MS = 600
type PageAbove = { before: string; connection: number; gap: number; history: ReturnType<Store['beginHistory']>; answer: Promise<MessagePage>; got?: MessagePage; landing?: boolean }
/** A chat's newest page, asked for with the state after a gap (askBeside). */
type Beside = { page: Promise<MessagePage>; stop: AbortController; history: ReturnType<Store['beginHistory']>; replies?: Message[]; gap: number; connection: number }
type Receipt = { at: string; base?: string; key?: string; member?: string }
/** How long after the hub's answer its event line may still be about to speak. */
const SILENT_AFTER = 1000

/** When he sent what goes under this nonce, which was given out then (a note's as its recording began): one that still waits as
 *  the app is opened again says that, not when it was opened. */
const sentAt = (nonce: string | undefined, secs = 0) => Math.min(hubNow(), nonce && /^\d{15,20}$/.test(nonce) ? snowflakeTime(nonce) + secs * 1000 : Infinity)

class Store {
  data: Data = { state: null, messages: {}, privateReplies: {}, typing: {}, online: false, seen: {}, sessions: {}, sessionsRead: false, machines: [], favourites: [], serverOrder: null, closedDms: {}, mentions: {}, links: {}, output: {}, services: null, linked: {}, requests: [], held: {}, counted: {}, reminders: null, scheduled: [], bookmarks: null, routines: [], notice: null, opened: {} }
  // Reads and bookmarks changed here or heard live: a state or bookmark list asked for before
  // the hub had one does not undo it.
  private reads = new Changes<Seen>()
  private saves = new Changes<Bookmark[]>()
  // Reads waiting to be sent, each with its change in `reads`.
  private unsentRead: Record<string, Receipt> = {}
  // Display positions are not acknowledgements. Keep the intent until the hub confirms it.
  private journals = new Map<string, Record<string, Receipt>>()
  private pending: Record<string, Receipt> = {}
  private delivering = new Set<Receipt>()
  private echoed = new WeakSet<Receipt>()
  private remote: Record<string, string> = {}
  private readChanges = new WeakMap<Receipt, { taken: number }>()
  private accountEpoch = 0
  // A callback created by an older screen cannot act on a reused item id.
  viewerGuard() {
    const epoch = this.accountEpoch
    return () => epoch === this.accountEpoch
  }
  private receiptOwner = ''
  private journal(owner: string) {
    const existing = this.journals.get(owner)
    if (existing) return existing
    const pending: Record<string, Receipt> = {}
    try {
      const legacy = `pendingReads:${owner}`
      const prefix = `${legacy}:`
      const valid = (v: unknown) => typeof v === 'string' && /^\d{1,20}$/.test(v)
      // Import the previous journal before removing it. A failed write leaves the original intact.
      const raw = localStorage.getItem(legacy)
      if (raw) {
        const saved: Record<string, Receipt> = JSON.parse(raw)
        for (const [id, r] of Object.entries(saved)) if (valid(id) && valid(r?.at) && (r.base === undefined || valid(r.base))) {
          localStorage.setItem(`${prefix}${id}:legacy:${r.at}`, JSON.stringify({ at: r.at, base: r.base }))
        }
        if (localStorage.getItem(legacy) === raw) localStorage.removeItem(legacy)
      }
      const keys = new Set(Object.keys(localStorage))
      for (const key of keys) {
        if (!key.startsWith(prefix) || key.includes('/')) continue
        const channel = key.slice(prefix.length).split(':')[0]!
        try {
          const value = JSON.parse(localStorage.getItem(key) ?? 'null')
          const rows: Record<string, Receipt> = channel === 'bulk' ? value : { [channel]: value }
          for (const [id, r] of Object.entries(rows)) {
            if (!valid(id) || !valid(r?.at) || (r.base !== undefined && !valid(r.base))) continue
            const member = channel === 'bulk' ? `${key}/${id}` : undefined
            if (member && keys.has(member)) continue
            const read = { at: r.at, base: r.base, key, member }
            const prior = pending[id]
            if (!prior || snowflakeGt(r.at, prior.at) || (r.at === prior.at && key > prior.key!)) {
              pending[id] = read
              if (prior) this.forgetRead(prior)
            } else this.forgetRead(read)
          }
        } catch { /* one damaged record does not hide the rest */ }
      }
    } catch { /* storage unavailable */ }
    this.journals.set(owner, pending)
    return pending
  }
  // A completion owns only its exact storage key. Never rewrite a whole viewer's journal.
  private storageKeys() {
    try { return new Set(Object.keys(localStorage)) } catch { return undefined }
  }
  private currentRead(read: Receipt, keys?: Set<string>) {
    const has = (key: string) => keys ? keys.has(key) : localStorage.getItem(key) !== null
    try { return !read.key || (has(read.key) && !(read.member && has(read.member))) } catch { return true }
  }
  private forgetRead(read: Receipt) {
    try {
      if (read.member) {
        if (this.currentRead(read)) localStorage.setItem(read.member, '1')
      } else if (read.key) localStorage.removeItem(read.key)
    } catch { /* storage unavailable */ }
  }
  private updateBase(read: Receipt, at: string) {
    read.base = at
    try {
      if (read.key && this.currentRead(read)) {
        if (read.member) {
          const id = read.member.split('/')[1]!
          const rows = JSON.parse(localStorage.getItem(read.key)!)
          rows[id].base = at
          localStorage.setItem(read.key, JSON.stringify(rows))
        } else localStorage.setItem(read.key, JSON.stringify({ at: read.at, base: at }))
      }
    } catch { /* keep the in-memory position */ }
  }
  /** Reads he takes back: also the ones another window of his keeps for the hub. */
  private cancelReads(ids: string[]) {
    const mine = `pendingReads:${this.receiptOwner}:`, these = new Set(ids)
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(mine)) continue
        const kind = key.slice(mine.length).split(':', 1)[0]!
        if (these.has(kind)) localStorage.removeItem(key)
        if (kind !== 'bulk' || key.includes('/')) continue
        const kept = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<string, unknown> | null
        for (const id of ids) if (kept?.[id]) localStorage.setItem(`${key}/${id}`, '1')
      }
    } catch { /* storage unavailable */ }
    for (const id of ids) this.cancelRead(id)
  }
  private cancelRead(id: string) {
    if (!this.pending[id]) return
    this.forgetRead(this.pending[id]!)
    delete this.pending[id]
    delete this.unsentRead[id]
    this.reads.drop(id)
  }
  private readTimer: number | undefined
  private accessTimer: number | undefined
  private listeners = new Set<() => void>()
  private eventListeners = new Set<(t: string, d: any) => void>()
  // Local cache invalidation is not a hub event and is never replayed.
  private viewerCaches = new Set<() => void>()
  // Unlike viewerVersion this is stable across ordinary permission refreshes.
  settingsViewer() {
    const s = this.data.state
    return s ? JSON.stringify([s.bot.id, s.me.id, s.device.id]) : ''
  }
  private privacyWrites = new Map<string, symbol>()
  onViewerChange(reset: () => void) { this.viewerCaches.add(reset) }
  // The jobs whose cards stand on a page of messages come with it (jobs.ts): what takes them, where they are to be asked for.
  private cardsOf: (thread: string) => PageCards | undefined = () => undefined
  onPageCards(ask: (thread: string) => PageCards | undefined) { this.cardsOf = ask }

  // Caches must see each accepted snapshot after replay, even if a phone
  // slide holds render subscriptions across a loss and restoration of access.
  private snapshotListeners = new Set<() => void>()
  onSnapshot(listener: () => void) {
    this.snapshotListeners.add(listener)
    return () => this.snapshotListeners.delete(listener)
  }

  // State lists names. loadOverview and MACHINES_UPDATE carry registrations
  // independently, so either can retire a machine before the next render.
  private fleetListeners = new Set<(removed: ReadonlySet<string>) => void>()
  onMachineSnapshot(listener: (removed: ReadonlySet<string>) => void) {
    let names = this.data.state?.machines ?? []
    const off = this.onSnapshot(() => {
      const removed = new Set(names)
      names = this.data.state?.machines ?? []
      for (const name of names) removed.delete(name)
      listener(removed)
    })
    this.fleetListeners.add(listener)
    return () => { off(); this.fleetListeners.delete(listener) }
  }

  // Every hub event after the store applied it; 'RESYNC' after a reconnect, 'GREETED' for a start that had missed nothing (hearLine).
  onEvent = (listener: (t: string, d: any) => void) => {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  private emit(t: string, d: any) {
    for (const listener of this.eventListeners) {
      try {
        listener(t, d)
      } catch (error) {
        console.error('[events]', error)
      }
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // List reads, directly opened destinations and the start of an access
  // check can interrupt a question even while a slide holds subscribers.
  private scheduleListeners = new Set<() => void>()
  onScheduled(listener: () => void) {
    this.scheduleListeners.add(listener)
    return () => this.scheduleListeners.delete(listener)
  }

  setFriends(friends: Friend[] | undefined) {
    const was = this.data.friends
    this.set({ friends })
    // What he may do in their chat goes and comes with them.
    if (was && friends?.some((f) => was.find((one) => one.user_id === f.user_id)?.state !== f.state)) void this.refreshDms()
  }
  setFriendLinks(friendLinks: FriendLink[] | undefined) { this.set({ friendLinks }) }

  /** What the hub answered. It says mostly what is here already (a return, the second round of a start): that stays the
   *  object it was, and where all of it does, nobody is told. */
  private land(patch: Partial<Data>) {
    const news = Object.entries(patch).map(([key, read]) => [key, keepSame(this.data[key as keyof Data] as unknown, read)] as const).filter(([key, kept]) => kept !== this.data[key as keyof Data])
    if (news.length) this.set(Object.fromEntries(news))
  }
  private set(patch: Partial<Data>) {
    this.data = { ...this.data, ...patch }
    // What was read ahead counts for the access it was asked on: with another one, or another person, none of it stays.
    if (patch.accessVersion !== undefined) this.dropAllAhead()
    if (patch.scheduled || patch.opened || patch.pendingAccess) for (const check of this.scheduleListeners) check()
    if (patch.services !== undefined) for (const check of this.serviceListeners) check()
    if (patch.state) this.listsMoved()
    this.untold = true
    if (this.quietly) return
    if (this.burst) this.endBurst()
    else this.tellAll()
  }
  // One hub event may change several parts (a message: its chat, its thread's last message, a
  // mention count), and thousands of parts listen: they are told once, when the event is applied.
  // What happens is seldom one event (a message, then its thread's count, then the run's state, what was
  // read, who types no more), and each used to draw the page anew. So those that already wait in line behind
  // the first are applied too, and all of it is told at once: a burst. Nothing waits for a frame or a clock but on a page that
  // is behind with its pictures (in-line.ts),
  // and what he does himself meanwhile is told there and then.
  private applying = 0
  private untold = false
  private burst = false
  private get quietly() {
    return this.applying > (this.burst ? 1 : 0)
  }
  // A page nobody sees (its window behind another, the app put away) need not be drawn anew for each message of his
  // agents: the burst stays open, until he sees the page again or UNSEEN_MS. Whatever the app's icon and the tab's title
  // count, and every event not named here, is told as ever; so is what the page changes itself.
  private unseen = 0
  // Not an event of the store's: whoever hears it (an extension's page) tells of it. One that changed something here all the
  // same (his rights) is told as ever.
  private passedOn = false
  private inLine = false
  private endsLater(t: string, before: Data, d: any) {
    if (nobodySees() && (UNSEEN.has(t) || (this.passedOn && this.data === before)) && !iconMoved(before, this.data) && !(t === 'THREAD_UPDATE' && renamed(before, this.data, d.id))) {
      this.unseen ||= window.setTimeout(this.endBurst, UNSEEN_MS)
      return eventsWait()
    }
    if (this.inLine) return
    this.inLine = true
    afterThoseInLine(() => {
      if (!this.burst || !behind()) return this.endBurst()
      onceShown(this.endBurst)
      eventsWait()
    })
  }
  private heldBeside = new Set<() => void>()
  /** For what an extension keeps beside the store: told now, or where nobody sees the page, with all that waits for that. */
  whenSeen(tell: () => void) {
    if (!nobodySees()) return tell()
    this.heldBeside.add(tell)
    this.unseen ||= window.setTimeout(this.endBurst, UNSEEN_MS)
  }
  endBurst = () => {
    this.inLine = false
    if (this.unseen) window.clearTimeout(this.unseen)
    this.unseen = 0
    const held = [...this.heldBeside]
    this.heldBeside.clear()
    for (const tell of held) tell()
    if (!this.burst) return
    this.burst = false
    draws()
    this.settle()
    eventsTold()
  }
  // Which chats are unread and which threads are recent decide what the rail marks and which rows the lists hold. A
  // message seldom changes either (its chat was unread already), so what shows them follows this number, which moves
  // with one of them, and not every message. Only the chats that moved are asked about.
  marks = 0
  /** Those with a message newer than he has read, muted ones too: few of the thousands a hub keeps. */
  readonly unread = new Set<string>()
  private markedSeen: Data['seen'] = {}
  private markedMoves = 0
  // Which chats were read since, where that is known: he reads one or a few of thousands. Else (the hub's own copy) all
  // of them are compared.
  private readIn: { from: Data['seen']; to: Data['seen']; ids: string[] } | null = null
  private setRead(ids: string[], seen: Data['seen'], mentions = this.data.mentions) {
    const since = this.readIn?.to === this.data.seen ? this.readIn : { from: this.data.seen, ids: [] }
    this.readIn = { from: since.from, to: seen, ids: [...since.ids, ...ids] }
    this.keepSeen()
    this.set({ seen, mentions })
  }
  private countMarks() {
    const { seen, state } = this.data, before = this.markedSeen, moved = this.newest.untold, read = this.readIn
    // Asked as all are told, and again as those of each chat are.
    if (seen === before && this.newest.moves === this.markedMoves) return
    this.markedSeen = seen
    this.readIn = null
    this.markedMoves = this.newest.moves
    const now = hubNow()
    let turned = false
    const ask = (id: string) => {
      const last = this.last(id), was = moved.has(id) ? moved.get(id) : last, unread = snowflakeGt(last, seen[id])
      if (unread !== this.unread.has(id)) {
        turned = true
        if (unread) this.unread.add(id)
        else this.unread.delete(id)
      }
      if (turned) return
      const thread = last !== was && state ? byId(state.threads, id) : undefined
      turned = thread !== undefined && recentUntil(thread, last) > now !== recentUntil(thread, was) > now
    }
    for (const id of moved.keys()) ask(id)
    if (read?.from === before && read.to === seen) for (const id of read.ids) ask(id)
    else if (seen !== before) {
      for (const id in seen) if (seen[id] !== before[id]) ask(id)
      for (const id in before) if (!(id in seen)) ask(id)
    }
    if (turned) this.marks++
  }

  private toldSessions: Data['sessions'] = {}
  private tellAll() {
    this.countMarks()
    const { sessions } = this.data, before = this.toldSessions
    this.toldSessions = sessions
    if (sessions !== before) for (const [id, told] of this.sessionListeners) if (sessions[id] !== before[id]) for (const listener of told) listener()
    if (this.untold) {
      this.untold = false
      for (const listener of this.listeners) listener()
    }
  }

  // A thread's session has its own listeners too (useSession): the channel list holds a row for
  // every thread, hundreds of them, and each asked about its session on every hub event.
  private sessionListeners = new Map<string, Set<() => void>>()
  onSession(threadId: string, listener: () => void) {
    const set = this.sessionListeners.get(threadId) ?? new Set()
    this.sessionListeners.set(threadId, set.add(listener))
    return () => {
      set.delete(listener)
      if (!set.size && this.sessionListeners.get(threadId) === set) this.sessionListeners.delete(threadId)
    }
  }

  // Who is typing has its own listeners, by channel: a notice arrives every few seconds for as
  // long as an agent works anywhere, and told to everyone it made every row of the open chat ask
  // the store again. Only the parts that show the channel are told (useTyping).
  private typingListeners = new Map<string, Set<() => void>>()
  onTyping(channelId: string, listener: () => void) {
    const set = this.typingListeners.get(channelId) ?? new Set()
    this.typingListeners.set(channelId, set.add(listener))
    this.typingShown()
    return () => {
      set.delete(listener)
      if (!set.size && this.typingListeners.get(channelId) === set) this.typingListeners.delete(channelId)
      this.typingShown()
    }
  }
  // The hub is told which channels' notices are shown here (none while the page is hidden) and
  // sends those only; once after the parts of a draw have come and gone, not for each.
  private typingTold = false
  typingShown = () => {
    if (this.typingTold) return
    this.typingTold = true
    queueMicrotask(() => {
      this.typingTold = false
      reportTyping(typeof document !== 'undefined' && document.visibilityState !== 'visible' ? [] : [...this.typingListeners.keys()].sort())
    })
  }
  private setTyping(channelId: string, users: Record<string, number>) {
    this.data = { ...this.data, typing: { ...this.data.typing, [channelId]: users } }
    this.typed.add(channelId)
    if (!this.quietly) this.tellTyping()
  }
  private typed = new Set<string>()
  private tellTyping() {
    const typed = [...this.typed]
    this.typed.clear()
    for (const id of typed) for (const listener of this.typingListeners.get(id) ?? []) listener()
  }
  private stopTyping(channel: string, user: string) {
    const typing = this.data.typing[channel]
    if (!typing?.[user]) return
    const { [user]: _, ...rest } = typing
    this.setTyping(channel, rest)
  }

  // The id of each channel's newest message: it moves with every message anywhere. Read it with
  // useLast (one channel), useLasts (a list that orders or marks its rows by it) or store.lasts.
  private newest = new Keyed<string>(() => this.quietly, () => this.countMarks())
  // Only cards for the affected thread subscribe; a reply must not redraw
  // the channel tree, and a card must never borrow a previous reply's author.
  private writers = new Keyed<string>(() => this.quietly)
  onWriter = (id: string, listener: () => void) => this.writers.on(id, listener)
  lastWriter = (id: string) => this.writers.get(id)
  get lasts() {
    return this.newest.all
  }
  last = this.newest.get
  onLast = (channelId: string, listener: () => void) => this.newest.on(channelId, listener)
  onLasts = this.newest.onAll
  // Each thread's message count as the Hub stamped it (thread-counts.ts on the Hub): within one
  // Hub start the highest revision wins, from a state, a history card or a THREAD_COUNT frame.
  // It moves with every message in the thread, so it is kept apart from the thread (useMessageCount).
  private counts = new Keyed<Counted>(() => this.quietly)
  onCount = (threadId: string, listener: () => void) => this.counts.on(threadId, listener)
  messageCount = (threadId: string) => this.counts.get(threadId)?.count
  // `all`: the stamp a state says once, for every row without one of its own.
  private newerCount({ id, count_epoch, count_revision, message_count: count }: ChannelIn, snapshot: boolean, all?: HubStateIn['thread_counts']): Counted | undefined {
    const held = this.counts.get(id), epoch = count_epoch ?? all?.epoch, revision = count_revision ?? all?.revision
    if (typeof epoch !== 'string' || !Number.isSafeInteger(revision) || !Number.isSafeInteger(count)) {
      // A full state from an older Hub is the count again; a gateway update cannot order against a stamp.
      if (!snapshot && (held?.epoch !== undefined || count === undefined)) return held
      return count === undefined ? undefined : { count }
    }
    if (held && held.epoch === epoch && (held.revision! > revision! || (held.revision === revision && held.count === count))) return held
    return { count: count!, epoch, revision }
  }
  // Where a thread is in its life: it goes on and is done with each turn of its agent, and two places say it (useLifecycle).
  private lives = new Keyed<Lifecycle>(() => this.quietly)
  onLifecycle = (threadId: string, listener: () => void) => this.lives.on(threadId, listener)
  lifecycle = (threadId: string) => this.lives.get(threadId)
  // Each direct message's newest message, for its row in the Messages list (useDmPreview).
  private previews = new Keyed<DmPreview>(() => this.quietly)
  onPreview = (channelId: string, listener: () => void) => this.previews.on(channelId, listener)
  preview = (channelId: string) => this.previews.get(channelId)
  // The newest went: the one before it is the hub's to say, and its deletion says it (events.ts). A
  // hub that does not is asked again; an answer counts only when no later deletion of the chat came
  // while it was asked (that one asks again), and a message heard meanwhile wins.
  private previewReads: Record<string, number> = {}
  // A direct message heard during a state read. Thread arrivals replay
  // with their message ID, and thread edits compare the previous preview.
  private liveDmPreview(channelId: string, preview: DmPreview) {
    this.previews.set(channelId, preview)
    if (this.stateLoads.size) this.duringStateLoad('DM_PREVIEW', { channelId, preview })
  }
  private replayPreview({ channelId, preview }: { channelId: string; preview: DmPreview }) {
    const shown = this.previews.get(channelId)
    if (!shown || shown.id === preview.id || snowflakeGt(preview.id, shown.id)) this.previews.set(channelId, preview)
  }
  private previewGone(channelId: string, ids: readonly string[], next?: DmPreview | null) {
    const shown = this.previews.get(channelId)
    const asking = channelId in this.previewReads
    if (next !== undefined) {
      if (asking) delete this.previewReads[channelId]
      if (shown ? ids.includes(shown.id) || (next && snowflakeGt(next.id, shown.id)) : asking || next) this.previews.set(channelId, next)
      return
    }
    if (!(shown && ids.includes(shown.id)) && !(asking && !shown)) return
    this.previews.set(channelId, null)
    // A DM's line before it is asked for; a thread's card waits for the next message or state read.
    if (!isDm(this.channel(channelId))) return
    const read = (this.previewReads[channelId] ?? 0) + 1
    this.previewReads[channelId] = read
    const viewer = this.viewerGuard()
    void api.dms().then(({ channels }) => {
      if (this.previewReads[channelId] !== read) return
      delete this.previewReads[channelId]
      const c = channels.find((x) => x.id === channelId)
      if (viewer() && !this.previews.get(channelId) && c?.last_message) this.previews.set(channelId, c.last_message)
    }, () => { if (this.previewReads[channelId] === read) delete this.previewReads[channelId] })
  }
  // Everyone's presence: it moves whenever anyone's status or activity does. Read it with
  // usePresence (one person), usePresences (a list of people) or store.presences.
  private present = new Keyed<Presence>(() => this.quietly)
  get presences() {
    return this.present.all
  }
  presence = this.present.get
  onPresence = (userId: string, listener: () => void) => this.present.on(userId, listener)
  onPresences = this.present.onAll

  // Each response can predate only events heard since its own request. Sharing
  // the oldest request's events could add a channel back after access was lost.
  private stateLoads = new Map<number, Array<[string, any]>>()
  private acceptedStateRead = 0
  // The mentions the last state taken has counted that may be told only now.
  private justCounted: ReadonlySet<string> = new Set()

  // Only a successfully applied read begun after this point can disprove
  // a committed write. Older in-flight reads and failed reads cannot.
  stateReadAfterNow() {
    const boundary = Math.max(this.acceptedStateRead, ...this.stateLoads.keys())
    return () => this.acceptedStateRead > boundary
  }

  private sinceFront = () => true
  private silence: ReturnType<typeof setTimeout> | undefined
  /** Brought to the front while its event line has not spoken yet: what the hub said before may be old, and is asked again. */
  front() {
    if (this.data.online || this.data.eventsClosed || !this.data.state) return
    this.sinceFront = this.stateReadAfterNow()
    clearTimeout(this.silence)
    this.set({ stateHeard: false })
    void this.loadState(true).catch(() => {})
  }

  private connection = 0
  // Each state that lands, and the last one asked and landed on the open connection.
  private snapshots = 0
  /** Counts the hub's whole answers: a new one is in once this has moved, also when it says the same. */
  get snapshot() { return this.snapshots }
  // Each resync (a reconnect or a missed frame): a catch-up begun before it cannot cover what it missed.
  private gaps = 0
  private resuming?: symbol
  // The open chat owns the request across greetings. While waiting, its
  // loading flag holds the reader's place but no history GET owns it yet.
  private pendingEarlier = new Map<string, {
    waiting: boolean
    scope: ReadonlySet<string>
    deletionVersion?: number
    eligible: () => boolean
    finish: (read?: Promise<void>) => void
  }>()

  // A greeting can clear opened chats before the replacement state arrives.
  // Remember the chat and its ancestors even if only a parent id is listed.
  private earlierScope(id: string) {
    const scope = new Set([id])
    let parent = this.channel(id)?.parent_id
    while (parent && !scope.has(parent)) {
      scope.add(parent)
      parent = this.channel(parent)?.parent_id
    }
    return scope
  }

  private cancelEarlier(id: string) {
    const request = this.pendingEarlier.get(id)
    if (!request) return
    this.pendingEarlier.delete(id)
    request.finish()
    const page = this.data.messages[id]
    if (request.waiting && page?.loading) this.setMessages(id, { ...page, loading: false }, false)
  }

  private settled: { connection: number; snapshot: number } | null = null

  private duringStateLoad(type: string, data: any) {
    for (const changes of this.stateLoads.values()) changes.push([type, data])
  }

  // The fleet can be unchanged when the first machine finally binds Home.
  // Invalidate immediately, then read the owner's own authorised snapshot.
  private generalRead?: AbortController
  private generalCovered?: () => boolean
  private generalChanged() {
    const state = this.data.state
    if (!this.data.online || state?.hub_owner !== true) return
    this.generalRead?.abort()
    this.generalRead = new AbortController()
    const { signal } = this.generalRead
    if (state.general_agent) this.set({ state: { ...state, general_agent: null } })
    // A scheduled access check will start after this signal. A read already
    // in flight cannot cover it, even if it finishes after this point.
    if (this.data.pendingAccess && this.accessTimer !== undefined) return
    const covered = this.generalCovered = this.stateReadAfterNow()
    const refresh = (delay = 2000) => {
      if (signal.aborted || covered()) return
      void this.loadState(true, signal).catch(() => {
        if (!signal.aborted && !covered()) window.setTimeout(() => refresh(Math.min(delay * 2, 30_000)), delay)
      })
    }
    queueMicrotask(refresh)
  }

  hasKept = () => hasStart(lastOwner(), KEEP_DAYS)

  // Opened on what the device kept while the hub's first state is still on its way: a chat's newest messages land once that
  // is in, as they do after a gap (askBeside). Before it they stood beyond a hole, in a chat whose state did not know them.
  private firstState: Promise<void> | undefined
  /** The app opens on what this device kept (kept-start.ts), with no answer from the hub. False: it kept nothing.
   *  `state`: the hub's own, on its way. Asked twice at once, by the clock and by the try the hub refused, it opens once. */
  openKept(state?: Promise<unknown>): Promise<boolean> {
    return this.opening ??= this.openOnKept(state).finally(() => { this.opening = undefined })
  }
  private opening: Promise<boolean> | undefined
  private async openOnKept(state?: Promise<unknown>) {
    const [kept] = await Promise.all([keptStart(lastOwner(), KEEP_DAYS), facesRead()])
    // The hub may have answered while the device was read.
    if (!kept || this.data.state) return false
    if (state) {
      const first: Promise<void> = this.firstState = Promise.race([state.catch(() => {}), new Promise((done) => setTimeout(done, FIRST_STATE_MS))]).then(() => { if (this.firstState === first) this.firstState = undefined })
    }
    await this.loadState(false, undefined, kept)
    // The page stands on it, and a state that takes long does not keep the line's word from it.
    setTimeout(() => this.hearLine(undefined, true), FIRST_STATE_MS)
    return true
  }

  private fleetTimer: ReturnType<typeof setTimeout> | undefined
  /** What his agents do and the computers, as the hub said it last, for a start that has not heard it yet (kept-fleet.ts).
   *  `now`: as it stands, the app is put away or this is about to be asked anew. */
  saveFleet(now = false) {
    clearTimeout(this.fleetTimer)
    this.fleetTimer = undefined
    const { state, sessions, machines, sessionsRead, pendingAccess } = this.data
    const owner = state && `${state.bot.id}:${state.me.id}`
    // Signed out in another window: nothing of him is written again.
    if (owner && sessionsRead && !pendingAccess && lastOwner() === owner) keepFleet(owner, { at: this.heardAt, sessions, machines }, this.mayRead, now)
  }
  private mayRead = (id: string) => readable(this.channel(id))
  private fleetMoved() { this.fleetTimer ??= setTimeout(() => this.saveFleet(), FLEET_KEPT_MS) }
  // The hub's own list of the agents is on the page, also while it is asked again (`sessionsRead`).
  private fleetTold = false
  // Of which the hub has said something before its list came, also that an agent is gone: what was kept of them is over.
  private fleetHeard = new Set<string>()
  /** Until the hub has said what the agents do, it stands as this device kept it: a row opens in its colour and its place.
   *  The computers do not stand here: what is offered there, or said of one that is away, is by the hub's word alone. */
  private openFleet(owner: string) {
    const kept = this.fleetTold || !this.data.state || isGuest(this.data.state) ? undefined : keptFleet(owner)
    if (!kept) return
    const known = Object.values(kept.sessions).filter((s) => !this.fleetHeard.has(s.id) && this.mayRead(s.id)).map((s) => [s.id, { ...unvouched(s, kept.at), kept: true as const }])
    this.set({ sessions: { ...Object.fromEntries(known), ...this.data.sessions }, sessionsKept: true })
  }

  private startDue: { timer: ReturnType<typeof setTimeout>; at: number } | undefined
  private startSaved = -Infinity
  // What the device has whole, once this page has kept it or looked for it, and the lists as they were when what changed since was kept.
  private startKept: StartHeld | undefined
  private startLook: 'due' | 'on' | 'done' = 'due'
  private listsKept: Pick<HubState, 'channels' | 'threads'> | undefined
  // When the hub last told this window something: what is kept is as old as that, not as the moment it is kept.
  private heardAt = 0
  private saveStartIn(ms: number) {
    const at = performance.now() + ms
    if (this.startDue && this.startDue.at <= at) return
    clearTimeout(this.startDue?.timer)
    this.startDue = { at, timer: setTimeout(() => this.saveStart(), ms) }
  }
  private awayAs: { data: Data; at: number } | undefined
  /** The app is put away and may not come back: what is new on the page is kept now. Said twice within one leave. */
  putAway() {
    this.saveSeen()
    const { data } = this, now = performance.now()
    if (this.awayAs?.data !== data || now - this.awayAs.at > 1000) {
      this.saveStart(true)
      this.saveFleet(true)
    }
    this.awayAs = { data, at: now }
    flushKept()
  }
  /** What the app shows now, for a start without the hub (kept-start.ts): all of it, or what changed since the device has that.
   *  `leaving`: the app is being put away. */
  saveStart(leaving = false): void {
    clearTimeout(this.startDue?.timer)
    this.startDue = undefined
    const now = this.startNow()
    // Signed out in another window: nothing of him is written again.
    const still = () => lastOwner() === now?.owner
    if (!now || !still() || this.startLook === 'on') return
    const { channels, threads } = this.data.state!
    const base = this.startKept?.owner === now.owner ? this.startKept : undefined
    // All of it takes its time: not as he leaves.
    const since = base && (leaving || !isOld(base, now)) ? sinceThen(base, now) : undefined
    if (base && since) {
      this.listsKept = { channels, threads }
      void keepSince(now.owner, { write: base.write, ...since }, still, leaving && iosApp()).then((stands) => {
        if (stands !== false || this.startKept !== base) return
        this.startKept = undefined
        this.startLook = 'due'
        this.saveStart(leaving)
      })
      return
    }
    if (!base && this.startLook === 'due') {
      this.startLook = 'on'
      void startHere(now, () => document.hidden, still).then((kept) => {
        this.startKept = kept
        this.startLook = 'done'
        this.saveStart(leaving)
      })
      return
    }
    // Not all of it at each look at another app.
    const wait = this.startSaved + (leaving ? 60_000 : 600_000) - performance.now()
    if (wait > 0) return this.saveStartIn(wait)
    this.startSaved = performance.now()
    void keepStart(now, () => document.hidden, still).then((write) => {
      if (!write) return
      this.startKept = { ...now, write, wholeAt: now.at }
      this.listsKept = { channels, threads }
      this.listsMoved()
    })
  }
  /** Soon after a thread or a channel came or went, and now and then for one that has another name or was closed. */
  private listsMoved() {
    const was = this.listsKept, now = this.data.state
    if (!this.startKept || !was || !now || (now.threads === was.threads && now.channels === was.channels)) return
    this.saveStartIn(now.threads.length !== was.threads.length || now.channels.length !== was.channels.length ? 2_000 : 60_000)
  }
  /** As the hub would tell it. */
  private startNow(): StartNow | undefined {
    const { state, keptAt, pendingAccess, mentions, links, output, favourites, serverOrder, closedDms } = this.data
    if (!state?.guild || keptAt !== undefined || pendingAccess) return
    const { channels, threads, users, ...rest } = state
    const newest = this.newest.all, writers = this.writers.all, previews = this.previews.all
    const counts = this.counts.all, lives = this.lives.all
    // A closed thread is kept by its name and place, so a link to it reads as it should: a hub has thousands, and
    // without the hub only one whose messages this device has can be read. One whose card stands in a chat kept here is
    // whole too: the card says who wrote last in it. A thread has the id of the message it was started from, or is named by
    // the line that says so.
    const started = new Map<string, Set<string | undefined>>()
    const card = ({ id, parent_id: parent }: Channel) => {
      if (!parent) return false
      if (!started.has(parent)) started.set(parent, new Set(keptPage(parent)?.flatMap((m) => [m.id, m.message_reference?.channel_id])))
      return started.get(parent)!.has(id)
    }
    const closed = new Set(threads.filter((c) => c.thread_metadata?.archived && !keptPage(c.id) && !card(c)).map((c) => c.id))
    const row = (c: Channel): ChannelIn => (closed.has(c.id) ? {
      id: c.id, type: c.type, guild_id: c.guild_id, parent_id: c.parent_id, name: c.name, owner_id: c.owner_id, permissions: c.permissions,
      thread_metadata: c.thread_metadata, last_message_id: newest[c.id] ?? null,
    } : { ...c, last_message_id: newest[c.id] ?? null, last_author_id: writers[c.id], last_message: previews[c.id],
      lifecycle: lives[c.id], message_count: counts[c.id]?.count, count_epoch: counts[c.id]?.epoch, count_revision: counts[c.id]?.revision })
    return {
      owner: `${state.bot.id}:${state.me.id}`, at: this.heardAt, lists: { channels, threads, users }, beside: [newest, writers, previews, counts, lives], brief: closed,
      row: (list, one) => (list === 'users' ? one : row(one as Channel)),
      rest: {
        ...rest,
        // Direct messages stand among the channels already (loadState): only that there are any is said here. Who is in a call is not kept: it is over by then.
        private_channels: state.private_channels && [], voice_states: [], dm_calls: [],
        // Only what the hub confirmed: a read it has not had yet is still to be told.
        read: { ...this.remote }, mentions, links, output, favourites, closed_dms: closedDms, server_order: serverOrder?.kept,
      },
    }
  }

  // The row made of each row of the hub's answer. A resumed answer brings the rows that did not change
  // as the same objects (state-reader.ts), so there is nothing of them to compare.
  private ownRows = new WeakMap<ChannelIn, Channel>()
  async loadState(resume = false, signal?: AbortSignal, kept?: KeptStart) {
    const connection = this.connection
    const pending = this.data.pendingAccess
    const general = this.generalRead
    let state: Awaited<ReturnType<typeof api.state>>
    const asked = this.reads.ask()
    this.stateLoads.set(asked, [])
    try {
      state = kept?.state ?? await api.state(resume, signal)
    } catch (error) {
      this.stateLoads.delete(asked)
      this.reads.fail(asked)
      if (this.data.state) this.hearLine(undefined, true)
      throw error
    }
    // Supersede older responses only on success. A failed second request
    // must not prevent the first one from repairing a disconnected chat.
    const changes = this.stateLoads.get(asked)
    if (!changes) return
    // A later revocation replaces the set even for the same guild. Discard
    // this snapshot before it can bind another viewer or replay stale rows.
    if (signal?.aborted || (this.data.pendingAccess && pending !== this.data.pendingAccess)) {
      this.stateLoads.delete(asked)
      this.reads.fail(asked)
      return
    }
    if (typeof window !== 'undefined' && !bindInput(state)) return
    this.stateLoads.delete(asked)
    const lines = state.lines
    delete state.lines
    // What the device kept is no answer: one of the hub still on its way takes its place.
    if (!kept) for (const pending of this.stateLoads.keys()) if (pending < asked) {
      this.stateLoads.delete(pending)
      this.reads.fail(pending)
    }
    // Direct messages live with the channels, under the "@me" server, as Discord routes them. Whom he writes with may be in no server of his.
    if (state.private_channels) {
      state.channels = [...state.channels, ...state.private_channels.map((c) => ({ ...c, guild_id: DM_GUILD }))]
      const known = new Set(state.users.map((u) => u.id)), others = state.private_channels.flatMap((c) => c.recipients ?? []).filter((u) => !known.has(u.id))
      if (others.length) state.users = [...state.users, ...others]
    }
    // Each channel's newest message id is kept apart from the channel (see `lasts`).
    const lasts: Record<string, string> = {}
    const writers: Record<string, string> = {}
    const previews: Record<string, DmPreview> = {}
    const lives: Record<string, Lifecycle> = {}
    const threads = state.threads
    const apart = (list: ChannelIn[]): Channel[] =>
      list.map((row) => {
        const { id, last_message_id, last_author_id, last_message, lifecycle } = row
        if (last_message) previews[id] = last_message
        if (last_message_id) lasts[id] = last_message_id
        if (last_message_id && last_author_id) writers[id] = last_author_id
        if (lifecycle) lives[id] = lifecycle
        let own = this.ownRows.get(row)
        if (!own) this.ownRows.set(row, own = ownRow(row, lifecycle === 'live' ? byId(this.data.state?.threads ?? [], id) : undefined))
        return own
      })
    state.channels = apart(state.channels)
    state.threads = apart(state.threads)
    const presence = state.presence
    delete state.presence
    const justCounted = new Set(state.mentions_just_counted)
    delete state.mentions_just_counted
    const counted = state.thread_counts
    delete state.thread_counts
    // Read state lives on the hub so every device agrees; localStorage is the offline copy.
    // The hub's positions win (one may have moved back: mark unread), except what this person
    // read or marked unread here that the hub may not have had when it answered.
    const owner = `${state.bot.id}:${state.me.id}`
    const switched = this.receiptOwner !== owner
    let local = this.data.seen
    if (switched) {
      if (this.receiptOwner) {
        try { localStorage.setItem(`seen:${this.receiptOwner}`, JSON.stringify(local)) } catch { /* storage unavailable */ }
      }
      this.receiptOwner = owner
      this.pending = this.journal(owner)
      this.unsentRead = {}
      this.reads.clear()
      local = {}
      try { local = JSON.parse(localStorage.getItem(`seen:${owner}`) ?? '{}') ?? {} } catch { /* no usable local copy */ }
      this.seenKept = { owner, seen: local }
    }
    this.remote = { ...state.read }
    // Kept earlier than what the hub confirmed since (a computer that went off): a read made on top of that is not
    // one the hub took back, and is still to be told.
    if (kept) for (const [id, read] of Object.entries(this.pending)) if (read.base && snowflakeGt(read.base, this.remote[id])) this.remote[id] = read.base
    const visible = new Set([...state.channels, ...state.threads].map(c => c.id))
    for (const [id, read] of Object.entries(this.pending)) {
      const at = this.remote[id]
      // A backwards move from the last confirmed position is a manual unread.
      if (!this.currentRead(read) || (at && (!snowflakeGt(read.at, at) || (read.base && snowflakeGt(read.base, at))))) {
        this.cancelRead(id)
        continue
      }
      if (at && at !== read.base) {
        this.updateBase(read, at)
      }
      if (!visible.has(id)) {
        delete this.unsentRead[id]
        this.reads.drop(id)
      } else if (switched || !this.reads.has(id, this.readChanges.get(read) ?? {})) this.trackRead(id, read)
    }
    let seen = this.reads.land(asked, kept ? { ...this.remote, ...local } : { ...local, ...this.remote })
    // First sight is read: an owner who has never read anything starts with nothing unread. What comes after it is news.
    const firstSight = !kept && switched && Object.keys(state.read ?? {}).length === 0 && Object.keys(seen).length === 0
    if (firstSight) {
      seen = { ...lasts }
      // First sight uses the same pending frontier as a later read, so a
      // dropped initial acknowledgement is recoverable on the next greeting.
      this.queueBulk(Object.entries(seen))
    }
    // A read still on its way can already cover the snapshot's last
    // message. Don't restore its older badge. New arrivals, and manual
    // moves back to unread, are replayed below.
    const mentions = { ...state.mentions }
    for (const id in mentions) if (!visible.has(id) || (lasts[id] && !snowflakeGt(lasts[id], seen[id]))) delete mentions[id]
    const previous = this.data.state
    const handoff = previous && (switched || previous.device.id !== state.device.id || previous.hub_owner !== state.hub_owner)
    if (handoff) this.generalRead?.abort()
    else if (general !== this.generalRead) state.general_agent = null
    this.batch(() => {
      if (handoff) {
        resetWriting()
        this.accountEpoch++
        callOff()
        this.dismissDmError?.()
        // A call (a voice channel, a thread's talk) is the viewer's who joined it: it ends with him,
        // and the microphone with it.
        leaveCall()
        forgetMissingImages()
        this.inboxLoads.clear()
        this.saves.clear()
        this.scheduleChanges = null
        this.asking.clear()
        this.dropEarly()
        for (const controller of this.initialPages.values()) controller.abort()
        this.initialPages.clear()
        this.firstReads.clear()
        for (const id of this.pendingEarlier.keys()) this.cancelEarlier(id)
        this.refreshAfter.clear()
        this.withState.clear()
        this.currentReads.clear()
        this.catchUpReads.clear()
        this.above.clear()
        this.readingHistory.clear()
        for (const id of this.catchUps.keys()) this.catchUpOver(id)
        this.hidden.clear()
        this.recentCreates.clear()
        // An unmatched author receipt is private to the previous connection.
        this.receipts = new Receipts()
        this.covered = null
        this.set({ messages: {}, held: {}, counted: {}, typing: {}, bookmarks: null, scheduled: [], reminders: null, changingReminders: {}, reminderNotes: {},
          inboxReads: {}, requests: [], deciding: {}, notice: null })
        this.linkReads.clear()
        this.privacyWrites.clear()
        this.set({ privacyDraft: {} })
        this.loadingOverview = null
        this.startKept = this.listsKept = undefined
        this.startLook = 'due'
        this.startSaved = -Infinity
        this.fleetTold = false
        this.fleetHeard.clear()
        this.servicesHeard++
        this.replicasHeard++
        this.set({ accessVersion: (this.data.accessVersion ?? 0) + 1, viewerVersion: (this.data.viewerVersion ?? 0) + 1,
          linked: {}, opened: {}, privateReplies: {}, sessions: {}, sessionsRead: false, sessionsKept: undefined, machines: [], routines: [], services: null, servicesHost: undefined, replicas: undefined })
      }
      if (previous && (previous.me.id !== state.me.id || previous.device.id !== state.device.id || state.hub_owner === false)) {
        this.inboxLoads.delete('requests')
        this.set({ requests: [], deciding: {} })
      }
      this.snapshots++
      this.newest.replace(lasts)
      this.justCounted = justCounted
      // What was edited while no line was there is not known.
      this.naming.clear()
      this.writers.replace(writers)
      this.previews.replace(previews)
      this.lives.replace(lives)
      const counts = switched ? {} : { ...this.counts.all }
      if (switched) this.counts.replace(counts)
      for (const row of threads) {
        const count = this.newerCount(row, true, counted)
        if (count) counts[row.id] = count
        else delete counts[row.id]
      }
      this.counts.replace(counts)
      const present = keepSame(this.presences, presence ?? {})
      if (present !== this.presences) this.present.replace(present)
      // Navigation replaces the subscription when the viewer changes. Its
      // first greeting must be its own, not the former viewer's.
      if (previous && (switched || previous.device.id !== state.device.id)) {
        this.connection++
        this.first = undefined
        this.set({ online: false, eventsClosed: false, presencePending: true, quiet: false })
      } else if (connection === this.connection && this.data.online) {
        this.settled = { connection, snapshot: this.snapshots }
        this.set({ presencePending: false, quiet: false })
      }
      if (pending && pending === this.data.pendingAccess) this.set({ pendingAccess: undefined })
      this.notificationWrites.clear()
      // A read begun before the last dismissal or Undo can arrive after it.
      const current = this.data.state
      if (current?.me.id === state.me.id && current.bot.id === state.bot.id && current.inbox_alerts && state.inbox_alerts && current.inbox_alerts.revision > state.inbox_alerts.revision) {
        state.inbox_alerts = current.inbox_alerts
      }
      // Nor does a read begun before he moved a server put it back.
      const order = this.data.serverOrder?.kept
      if (!switched && order && state.server_order && order.revision > state.server_order.revision) state.server_order = order
      if (!kept) {
        this.acceptedStateRead = asked
        this.heardAt = hubNow()
        // At a start the answer is there before the greeting, whose snapshot asks all of a chat again: a line that has only
        // not spoken yet is not a silent one.
        if (this.sinceFront() && !this.data.stateHeard) {
          clearTimeout(this.silence)
          // This page's first word from the hub: how far he has read is as new as the line would tell it.
          if (this.first === undefined && !this.data.eventsClosed) this.set({ stateHeard: true })
          else this.silence = setTimeout(() => { if (!this.data.online) this.set({ stateHeard: true }) }, SILENT_AFTER)
        }
      }
      // What says the same stays the same object (keep-same.ts). Two are left as they came: the history, a number
      // for each chat that nothing draws, and his status, whose object says it is the hub's word and no longer
      // the choice shown while it was on its way (setUserStatus).
      const held = this.data.state && !handoff ? this.data.state : undefined, shown = this.data.mentions
      if (held) for (const key of Object.keys(state) as Array<keyof HubState>) if (key !== 'history' && key !== 'user_status') Object.assign(state, { [key]: keepSame(held[key], state[key]) })
      // A hub that has just started leaves the links out and sends them when it knows them.
      this.set({ state, keptAt: kept?.at })
      this.land({ seen, favourites: state.favourites ?? [], serverOrder: state.server_order ? { kept: state.server_order, steps: switched ? [] : this.data.serverOrder?.steps ?? [] } : null, closedDms: state.closed_dms ?? {}, mentions, links: state.links ?? (switched ? {} : this.data.links), output: state.output ?? {} })
      if (handoff) {
        forgetRuns()
        for (const reset of this.viewerCaches) reset()
      }
      if (!kept) onlyReadable(owner, this.mayRead)
      this.openFleet(owner)
      // The chats this device kept for this person on this hub (message-cache.ts): its bot is the hub's own.
      void openMessages(`${state.bot.id}:${state.me.id}`)
      // Repair the snapshot before telling any readers. Compare each arrival
      // to the snapshot's tail, not to another (possibly newer) arrival.
      for (const [type, data] of handoff ? [] : changes) {
        if (type === 'DM_PREVIEW') this.replayPreview(data)
        else if (type === 'THREAD_EDIT') this.replayThreadEdit(data)
        else if (type === 'THREAD_REPAIR') this.repairThread(data)
        else if (type !== 'MESSAGE_CREATE') this.applyEvent(type, data, true)
        else if (this.channel(data.channelId) && snowflakeGt(data.id, lasts[data.channelId])) {
          if (data.mention && snowflakeGt(data.id, this.data.seen[data.channelId])) this.shiftMentions(data.channelId, 1)
          this.bumpLastMessage(data.channelId, data.id, data.authorId)
          // A snapshot that already names this reply owns its metadata,
          // including a withheld preview. Only an actual advance can add it.
          if (data.preview && this.last(data.channelId) === data.id && this.visibleThread(data.thread, data.access))
            this.previews.set(data.channelId, data.preview)
        }
      }
      this.askDisputed(previous && !switched ? shown : undefined)
      // Only an access check takes chats away: a plain read (a reconnect) answers what it can see
      // now. Against the state with what landed during the check put back (a thread made while it
      // was on its way is in no answer to it), and only in the servers it checked.
      if (previous && !handoff && pending && this.data.state) this.withdraw(previous, this.data.state, pending)
      for (const c of previous ? [...previous.channels, ...previous.threads] : []) if (!this.channel(c.id)) this.gone.add(c.id)
      for (const id of Object.keys(this.data.messages)) this.forgetHistory(id)
      // What agents do in a chat goes with the chat: their own list is read apart, and can be long in coming.
      if (previous && this.data.state) {
        const was = new Map([...previous.channels, ...previous.threads].map((c) => [c.id, readable(c)]))
        const sessions = Object.entries(this.data.sessions), left = sessions.filter(([id]) => !was.has(id) || (this.channel(id) && (!was.get(id) || readable(this.channel(id)))))
        if (left.length < sessions.length) this.set({ sessions: Object.fromEntries(left) })
        // Nor do the words of a message he saved or set a reminder on: both lists are read apart too.
        const may = (id: string) => (this.channel(id) ? givenBack(this.channel(id)) : !was.has(id))
        this.forgetSaved(may)
      }
      for (const listener of this.snapshotListeners) listener()
    })
    if (!kept) this.hearLine(lines ?? {})
    if (pending && !this.data.pendingAccess) {
      retryForbiddenPictures()
      if (previous && !handoff && !resume) this.readChanged(previous, state)
    }
    // The offline copy, with what landed during the load applied on top.
    clearTimeout(this.seenTimer ?? undefined)
    this.seenTimer = null
    this.writeSeen(owner)
    // A power cut puts no app away: while it is open it is kept now and then too.
    if (!kept && !this.startKept) this.saveStartIn(5000)
    if (switched || firstSight) this.flushReads()
    if (switched || handoff) {
      for (const id of this.shown.keys()) if (this.channel(id)) void this.loadMessages(id).catch(() => {})
    }
    // Opened on what the device kept, with the hub's own state on its way: that one brings them. Asked for here as well, all of them came twice.
    const coming = kept && this.firstState
    if (!coming) return this.loadBeside(state)
    const { viewerVersion } = this.data
    if (!isGuest(state)) this.set({ inboxReads: { ...this.data.inboxReads, ...Object.fromEntries(inboxOf(state).map((list) => [list, 'loading'])) } })
    void coming.then(() => { if (this.data.state && this.data.keptAt !== undefined && this.data.viewerVersion === viewerVersion) this.loadBeside(this.data.state) })
  }

  /** What the app shows beside the chats, asked for with each state. */
  private loadBeside(state: HubState) {
    // A guest has no machines, sessions, reminders or bookmarks to ask for.
    if (isGuest(state)) return
    void this.loadOverview()
    this.batch(() => { for (const list of inboxOf(state)) void this.loadInboxList(list).catch(() => {}) })
    const viewer = this.data.viewerVersion
    void this.insist(() => api.routines().then(({ machines }) => {
      if (viewer === this.data.viewerVersion) this.land({ routines: machines })
    }))
    // Services and machine health are the hub owner's alone.
    if (state.hub_owner !== false) {
      void this.insist(() => this.loadServices())
    } else {
      this.inboxLoads.delete('requests')
      this.set({ services: null, servicesHost: undefined, replicas: undefined, requests: [], inboxReads: { ...this.data.inboxReads, requests: 'ready' } })
    }
  }

  private forgetSaved(may: (channelId: string) => boolean) {
    const { bookmarks, reminders } = this.data
    if (bookmarks?.some((b) => !may(b.channel.id))) this.set({ bookmarks: bookmarks.filter((b) => may(b.channel.id)) })
    // The reminder itself is his, and the hub keeps it: it only says no more what the message said.
    if (reminders?.some((r) => r.message && !may(r.channel_id)))
      this.set(this.refreshedReminders(reminders.map((r) => (!r.message || may(r.channel_id) ? r : { ...r, message: null, ...(r.source && { source: { ...r.source, message: null } }) }))))
  }

  // The three lists arrive independently of mentions. A failed read is not
  // evidence that the list is empty. Retry only the list that failed.
  private inboxLoads = new Map<InboxList, symbol>()
  private scheduleChanges: Set<string> | null = null
  async loadInboxList(list: InboxList, cancelling?: (row: Schedule | Reminder) => boolean) {
    if (list === 'requests' && this.data.state?.hub_owner === false) return
    const key = Symbol()
    this.inboxLoads.set(list, key)
    this.set({ inboxReads: { ...this.data.inboxReads, [list]: 'loading' } })
    try {
      if (list === 'bookmarks') await this.loadBookmarks(key)
      else if (list === 'requests') {
        const before = new Set(this.data.requests)
        const { requests } = await api.requests()
        if (this.inboxLoads.get(list) === key) {
          // A decision can arrive over the socket while this snapshot is in flight.
          const merged = new Map(requests.map(r => [r.id, r]))
          for (const current of this.data.requests) {
            const row = merged.get(current.id)
            if (!before.has(current) || (row?.status === 'pending' && current.status !== 'pending')) merged.set(current.id, current)
          }
          this.land({ requests: [...merged.values()].sort((a, b) => b.created_at - a.created_at) })
        }
      } else {
        // Preserve changes that arrived after this read began, including removals.
        const changed = this.scheduleChanges = new Set<string>()
        try {
          const { schedules } = await api.schedules()
          // A pending access check will issue its own authorised read.
          if (this.inboxLoads.get(list) !== key || this.data.pendingAccess) return
          const untouched = schedules.filter(s => !changed.has(s.id))
          // A manual check can overlap a confirmed DELETE. Keep its exact
          // target only if the hub still reports the very same occurrence.
          const merge = <T extends Schedule | Reminder>(previous: T[], next: T[]) => {
            const pending = new Map(previous.filter(s => cancelling?.(s)).map(s => [s.id, s]))
            return [...next.map(s => {
              const prior = pending.get(s.id)
              return prior && sameFields(prior, s) ? prior : s
            }), ...previous.filter(s => changed.has(s.id))]
          }
          const reminders = untouched.filter(s => s.kind === 'reminder' && s.status !== 'cancelled' && s.status !== 'dismissed')
          this.land({
            ...this.refreshedReminders(merge(this.data.reminders ?? [], reminders.map(toReminder))),
            scheduled: sortScheduled(merge(this.data.scheduled, untouched.filter(waiting))),
          })
        } finally {
          if (this.scheduleChanges === changed) this.scheduleChanges = null
        }
      }
      if (this.inboxLoads.get(list) === key) this.set({ inboxReads: { ...this.data.inboxReads, [list]: 'ready' } })
    } catch (error) {
      if (this.inboxLoads.get(list) === key) this.set({ inboxReads: { ...this.data.inboxReads, [list]: 'failed' } })
      throw error
    }
  }

  private loadingOverview: Set<string> | null = null
  private overviewRead?: AbortController
  private ownsFleet() {
    return !this.data.pendingAccess && this.data.state != null && this.data.state.hub_owner !== false
  }

  private setFleet(machines: MachineSummary[], sessions?: Data['sessions']) {
    const before = this.data.machines, held = this.data.sessions
    let kept = sessions && keepSame(held, sessions)
    // One of which only a part is new is another object than the one read, and a run's clock is its object's. Read before the
    // line stood, the list has none: a clock that comes after its run is news too, though all else of the session stays, and
    // who shows it goes by the object.
    for (const id in kept) {
      const told = sessions![id]!
      if (kept[id] === told) continue
      if (kept[id] === held[id] && hasRunClock(told) && !hasRunClock(held[id])) kept = { ...kept, [id]: { ...held[id]! } }
      keepRunClock(kept[id]!, told)
    }
    this.batch(() => {
      this.land({ machines, ...(kept && { sessionsRead: true, sessionsKept: undefined, sessionsFailed: false }) })
      if (kept && kept !== this.data.sessions) this.set({ sessions: kept })
      if (kept) { this.fleetTold = true; this.fleetHeard.clear() }
      this.fleetMoved()
      if (machines === before || !this.fleetListeners.size || !this.ownsFleet()) return
      const next = new Map(machines.map(m => [m.name, m.registration_id]))
      const removed = new Set<string>()
      for (const m of before) {
        if (!next.has(m.name) || next.get(m.name) !== m.registration_id) removed.add(m.name)
      }
      if (removed.size) for (const listener of this.fleetListeners) listener(removed)
    })
  }

  private overviewRetry: number | undefined
  async loadOverview(delay = 2000) {
    window.clearTimeout(this.overviewRetry)
    if (this.data.pendingAccess) return
    const access = this.data.accessVersion
    const before = this.data.machines
    const changed = this.loadingOverview = new Set<string>()
    this.overviewRead?.abort() // Its answer would be dropped below.
    const { signal } = this.overviewRead = new AbortController()
    const overview = await api.overview(signal).catch(() => null)
    if (this.loadingOverview !== changed) return
    this.loadingOverview = null
    // Lost, or overtaken by a change of access: without it the app shows no machine and no session, so it is
    // asked for again. Out of reach it is not: the next connection reads all of it.
    if (!overview || !this.stands(access)) {
      if (!overview) this.set({ sessionsFailed: true })
      this.overviewRetry = window.setTimeout(() => { if (this.data.online) void this.loadOverview(Math.min(delay * 2, 30_000)) }, delay)
      return
    }
    const sampleTime = this.data.online ? overview.server_time_ms : undefined
    const sessions = Object.fromEntries(overview.sessions.map((s) => [s.id, sampleRun(activitySummary(s), sampleTime, this.data.sessions[s.id])]))
    // An end/start frame received during reconnect wins over an older response.
    for (const id of changed) {
      const current = this.data.sessions[id]
      if (current) sessions[id] = current
      else delete sessions[id]
    }
    for (const s of Object.values(sessions)) watchRun(s.id, s)
    // Keep the authorised snapshot unless live rows crossed it. An owner's
    // fleet update also carries newer connection status for idle machines.
    const machines = this.data.state?.hub_owner === false
      ? changed.size ? memberMachines(overview.machines, sessions) : overview.machines
      : before === this.data.machines ? overview.machines : this.data.machines
    this.setFleet(machines, sessions)
  }

  private updateSession(id: string, session?: SessionSummary) {
    this.loadingOverview?.add(id)
    if (!this.fleetTold) this.fleetHeard.add(id)
    const prior = this.data.sessions[id]
    if (!session && !prior) return
    watchRun(id, session)
    const sessions = { ...this.data.sessions }
    if (session) sessions[id] = session
    else delete sessions[id]
    const recount = prior?.machine !== session?.machine || prior?.state !== session?.state
    const machines = recount && this.data.state?.hub_owner === false && this.data.sessionsRead
      ? memberMachines(this.data.machines, sessions) : this.data.machines
    this.set({ sessions, machines })
    if (doing(prior) !== doing(session)) this.fleetMoved()
  }

  // A choice shows at once; if the hub does not take it, it is put back and the caller hears why.
  private async choose(show: () => void, putBack: () => void, send: () => Promise<unknown>) {
    show()
    try {
      await send()
    } catch (error) {
      putBack()
      throw error
    }
  }

  // One of his settings (a notification level, hiding muted channels, a thread joined or left, a DM
  // closed): each click shows at once, and the hub ends on his last (writes.ts). Two refused clicks must restore the last real choice, not the first refused one: replay only
  // surviving edits for this setting. A fresh snapshot or a matching hub event replaces the whole batch.
  // A click whose account has gone is not reported.
  private notificationWrites = new Map<string, { restore: () => void; edits: Array<() => void>; pending: number }>()
  private async notificationChoice(key: string, edit: () => void, restore: () => void, send: () => Promise<unknown>) {
    const viewer = this.viewerGuard()
    const writes = this.notificationWrites
    const batch = writes.get(key) ?? { restore, edits: [], pending: 0 }
    writes.set(key, batch)
    batch.edits.push(edit)
    batch.pending++
    try {
      await this.choose(edit, () => {
        if (writes.get(key) !== batch) return
        batch.edits = batch.edits.filter(item => item !== edit)
        this.batch(() => {
          batch.restore()
          for (const apply of batch.edits) apply()
        })
      }, send)
    } catch (error) {
      if (viewer()) throw error
    } finally {
      if (!--batch.pending && writes.get(key) === batch) writes.delete(key)
    }
  }

  private notification(scopeId: string, to: (was: NotifySetting) => NotifySetting) {
    const state = this.data.state
    const n = state?.notifications
    if (state && n) this.set({ state: { ...state, notifications: { ...n, settings: { ...n.settings, [scopeId]: to(n.settings[scopeId] ?? { level: null, muted_until: null }) } } } })
  }

  private mutesTo = hubNow()
  /** A mute ran out (notify.ts): all that shows one is drawn anew, and what a direct chat got meanwhile counts from now. */
  muteEnded() {
    const state = this.data.state, n = state?.notifications, from = this.mutesTo, now = this.mutesTo = hubNow()
    if (!state || !n) return
    this.set({ state: { ...state, notifications: { ...n, settings: { ...n.settings } } } })
    for (const [id, { muted_until: until }] of Object.entries(n.settings)) if (until && until > from && until <= now && isDm(this.channel(id))) this.askMentions(id, this.data.seen[id] ?? '0', true)
  }

  async setNotification(scopeId: string, body: { level?: 'all' | 'mentions' | 'nothing' | null; muted_until?: number | null }) {
    const was = this.data.state?.notifications?.settings[scopeId] ?? { level: null, muted_until: null }
    await this.notificationChoice(scopeId, () => this.notification(scopeId, current => ({ ...current, ...body })),
      () => this.notification(scopeId, () => was),
      () => orNotDone(api.setNotification(scopeId, body), body.muted_until === undefined ? 'The notification setting was not changed.' : body.muted_until === null ? 'Still muted.' : 'Not muted.'))
  }

  private showOpenLists(open_lists: OpenLists) {
    if (this.data.state) this.set({ state: { ...this.data.state, open_lists } })
  }

  /** Folds or opens a part of the list over the message box, on all his devices. One that does not arrive is this page's alone. */
  setOpenList(list: OpenList, open: boolean) {
    const kept = this.data.state?.open_lists
    this.showOpenLists({ ...kept, [list]: open })
    if (kept) void api.setOpenList(list, open).catch(() => {})
  }

  private showTips(tips: TipCounts) {
    if (this.data.state) this.set({ state: { ...this.data.state, tips } })
  }

  /** Counts a tip as shown once more, or as `done`: he did what it teaches. A count that does not arrive is one showing more. */
  countTip(id: Tip, done = false) {
    const tips = this.data.state?.tips
    if (!tips || !tipDue(tips, id)) return
    this.showTips({ ...tips, [id]: done ? TIP_TIMES : (tips[id] ?? 0) + 1 })
    void api.countTip(id, done).catch(() => {})
  }

  /** His tips on or off, on all his devices; on again shows each anew. Rejects with everything as it was. */
  async setTips(on: boolean) {
    const was = this.data.state?.tips
    if (!was) return
    this.showTips(on ? {} : { [TIPS_OFF]: 1 })
    try { await api.setTips(on) } catch (error) {
      this.showTips(was)
      throw error
    }
  }

  /** Kept at once, so that the next start draws the bar as he wants it. */
  private showHelpInBar(help_in_bar: boolean) {
    if (!this.data.state) return
    this.set({ state: { ...this.data.state, help_in_bar } })
    this.saveStartIn(0)
  }

  /** Help in the title bar of all his computers, or not. Rejects with everything as it was. */
  async setHelpInBar(on: boolean) {
    const was = this.data.state?.help_in_bar
    if (was === undefined) return
    this.showHelpInBar(on)
    try { await api.patchMe({ help_in_bar: on }) } catch (error) {
      this.showHelpInBar(was)
      throw error
    }
  }

  async setPrivacy(key: keyof NonNullable<HubState['privacy']>, value: boolean) {
    if (!this.data.state?.privacy || this.privacyWrites.has(key)) return
    const write = Symbol()
    this.privacyWrites.set(key, write)
    this.set({ privacyDraft: { ...this.data.privacyDraft, [key]: value } })
    try {
      await api.patchMe({ [key]: value })
      if (this.privacyWrites.get(key) === write) await this.loadState()
    } finally {
      if (this.privacyWrites.get(key) === write) {
        this.privacyWrites.delete(key)
        const draft = { ...this.data.privacyDraft }
        delete draft[key]
        this.set({ privacyDraft: draft })
      }
    }
  }

  async setHideMuted(guildId: string, on: boolean) {
    const was = Boolean(this.data.state?.notifications?.hide_muted?.includes(guildId))
    await this.notificationChoice(`hide:${guildId}`, () => this.hideMuted(guildId, on),
      () => this.hideMuted(guildId, was), () => orNotDone(api.setGuildSettings(guildId, { hide_muted_channels: on }), `Muted channels ${on ? 'still show' : 'are still hidden'}.`))
  }

  private hideMuted(guildId: string, on: boolean) {
    const state = this.data.state
    const n = state?.notifications
    if (!state || !n) return
    const rest = (n.hide_muted ?? []).filter((id) => id !== guildId)
    this.set({ state: { ...state, notifications: { ...n, hide_muted: on ? [...rest, guildId] : rest } } })
  }

  /** His own words, and until when: gone by one press on the small cross beside them. */
  async clearCustomStatus() {
    const was = this.data.state?.user_status?.custom_status
    await this.setUserStatus({ custom_status: null })
    if (was && !this.data.state?.user_status?.custom_status) this.offerBack('Status cleared', () => this.setUserStatus({ custom_status: was }), 'Your status is not back.')
  }

  // Your status and custom status; your own presence follows from the hub.
  async setUserStatus(body: { status?: ChosenStatus; custom_status?: CustomStatus | null }) {
    const was = this.data.state?.user_status ?? { status: 'online' as const, custom_status: null }
    const show = (status: typeof was) => this.data.state && this.set({ state: { ...this.data.state, user_status: status } })
    const pending = { ...was, ...body }
    // A newer picker choice or remote update supersedes both success and rollback.
    const settle = (status: typeof was) => {
      if (this.data.state?.user_status === pending) show(status)
    }
    await this.choose(() => show(pending), () => settle(was), async () => {
      const me = await orNotDone(api.patchMe(body), 'Your status was not changed.')
      if (me.user_status) settle(me.user_status)
    })
  }

  setPushSubscribed(on: boolean) {
    const state = this.data.state
    if (state?.notifications) this.set({ state: { ...state, notifications: { ...state.notifications, push_subscribed: on } } })
  }

  // When a write commits but its publication fails, sibling tabs get no
  // socket event. Share only an invalidation; each tab checks its own access.
  private pinChannel?: BroadcastChannel
  watchFavourites = () => {
    const { state } = this.data
    if (!state || !window.BroadcastChannel) return
    const viewer = this.viewerGuard()
    let channel: BroadcastChannel
    try { channel = new BroadcastChannel(`vocorum-pins:${inputOwner(state)}`) } catch { return }
    this.pinChannel = channel
    channel.onmessage = () => {
      if (viewer() && this.pinChannel === channel) void this.readFavourites()
    }
    return () => {
      if (this.pinChannel === channel) this.pinChannel = undefined
      channel.close()
    }
  }

  private pinCheck = 0
  private uncertainPin(error: unknown) {
    return error instanceof ApiError && (error.status === 0 || error.status >= 500)
  }

  // Never repeat a mutation on an uncertain acknowledgement. The first
  // read can hit the same permission churn, so allow one read-only retry.
  private async readFavourites() {
    const viewer = this.viewerGuard(), check = ++this.pinCheck
    // A permission snapshot already on the wire can predate this commit.
    // Let it settle before checking, without keeping a listener on failure.
    if (this.data.pendingAccess) await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(limit); off(); resolve() }
      const off = this.subscribe(() => {
        if (!this.data.pendingAccess || !viewer() || check !== this.pinCheck) finish()
      })
      const limit = setTimeout(finish, 2000)
    })
    const { state, favourites, accessVersion, viewerVersion } = this.data
    if (!state) return
    const current = () => viewer() && check === this.pinCheck && !this.data.pendingAccess &&
      this.data.accessVersion === accessVersion && this.data.viewerVersion === viewerVersion && this.data.favourites === favourites
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      let saved: HubState
      try { saved = await api.state() } catch (error) {
        const busy = error instanceof ApiError && error.status === 409
        if (attempt || !(busy || this.uncertainPin(error)) || !current()) return
        await new Promise(resolve => setTimeout(resolve, 250))
        continue
      }
      if (!current() || inputOwner(saved) !== inputOwner(state) || saved.device.id !== state.device.id) return
      const update = { favourites: saved.favourites }
      this.duringStateLoad('FAVOURITES_UPDATE', update)
      this.set(update)
      return saved.favourites
    }
  }

  // A recovered order can arrive while a local request is still on the
  // wire. Keep that choice visible over the new base, without writing again.
  private favouriteBatch?: {
    base: string[]; shown: string[]; edits: Array<{ id: string; on: boolean; settled: boolean }>; pending: number
    current: () => boolean
  }
  private showFavourites(batch: NonNullable<Store['favouriteBatch']>) {
    let ids = batch.base
    for (const { id, on } of batch.edits) {
      if (on === ids.includes(id)) continue
      ids = on ? [id, ...ids] : ids.filter(item => item !== id)
    }
    batch.shown = ids
    this.set({ favourites: ids })
  }
  async toggleFavourite(channelId: string) {
    const viewer = this.viewerGuard(), { accessVersion: access, viewerVersion } = this.data
    const current = this.data.favourites
    const same = () => viewer() && access === this.data.accessVersion && viewerVersion === this.data.viewerVersion
    const batch = this.favouriteBatch?.shown === current && this.favouriteBatch.current() ? this.favouriteBatch :
      (this.favouriteBatch = { base: current, shown: current, edits: [], pending: 0, current: same })
    const edit = { id: channelId, on: !current.includes(channelId), settled: false }
    batch.edits.push(edit)
    batch.pending++
    try {
      await this.choose(() => this.showFavourites(batch), () => {
        if (!same() || this.data.favourites !== batch.shown) return
        batch.edits.splice(batch.edits.indexOf(edit), 1)
        this.showFavourites(batch)
      }, () => api.favourite(channelId, edit.on))
    } catch (error) {
      if (!viewer()) return
      if (this.uncertainPin(error) && (this.data.favourites === batch.shown || access !== this.data.accessVersion)) {
        this.pinChannel?.postMessage(null)
        if (batch.pending === 1) {
          const saved = await this.readFavourites()
          if (!viewer() || saved?.includes(channelId) === edit.on) return
        }
      }
      const place = this.channel(channelId), top = place && !THREAD_TYPES.has(place.type) && !isDm(place)
      throw notDoneFor(error, top ? `The channel was not ${edit.on ? 'pinned' : 'unpinned'}.` : edit.on ? 'Not added to Favorites.' : 'Not removed from Favorites.')
    } finally {
      edit.settled = true
      if (!--batch.pending && this.favouriteBatch === batch) this.favouriteBatch = undefined
    }
  }

  // The whole viewer-visible order is the compare-and-set value. A refresh
  // can finish before the write commits: in that case only a fresh read
  // under the new access is safe, never the old reply or a replayed drag.
  async reorderFavourites(order: string[], previous: string[]) {
    const viewer = this.viewerGuard(), { viewerVersion, accessVersion } = this.data
    const current = () => viewer() && this.data.viewerVersion === viewerVersion && this.data.accessVersion === accessVersion && this.data.favourites === previous
    if (!this.data.state || !current()) return
    const ids = new Set(previous)
    if (order.length !== ids.size || order.some(id => !ids.delete(id))) return
    try {
      const { favourites } = await api.reorderFavourites(order, previous)
      if (current()) this.set({ favourites })
    } catch (error) {
      if (!viewer()) return
      const uncertain = this.uncertainPin(error)
      const conflict = error instanceof ApiError && error.status === 409
      const warn = current()
      if ((warn && (uncertain || conflict)) || (uncertain && accessVersion !== this.data.accessVersion)) {
        if (uncertain) this.pinChannel?.postMessage(null)
        const saved = await this.readFavourites()
        if (saved) {
          const confirmed = saved.length === order.length && saved.every((id, i) => order[i] === id)
          if (warn && !confirmed && this.data.favourites === saved) this.fail(error)
          return
        }
      }
      if (current()) this.fail(error)
    }
  }

  // A server moved, put in a folder, or a folder changed: shown at once, on top of what the hub keeps.
  async moveServer(step: ServerStep) {
    if (!this.data.serverOrder) return
    const viewer = this.viewerGuard()
    const settle = (kept?: ServerOrder) => {
      const now = this.data.serverOrder
      if (viewer() && now) this.set({ serverOrder: { kept: kept && kept.revision >= now.kept.revision ? kept : now.kept, steps: now.steps.filter((s) => s !== step) } })
    }
    await this.choose(() => this.set({ serverOrder: { ...this.data.serverOrder!, steps: [...this.data.serverOrder!.steps, step] } }), settle, async () => settle(await api.moveServer(step)))
  }

  // Close DM (Discord's), or open it again: it leaves his list until a newer message comes.
  async setDmClosed(channelId: string, closed: boolean) {
    const was = this.data.closedDms[channelId]
    const show = (at: number | undefined) => { const next = { ...this.data.closedDms }; if (at !== undefined) next[channelId] = at; else delete next[channelId]; this.set({ closedDms: next }) }
    await this.notificationChoice(`dm:${channelId}`, () => show(closed ? hubNow() : undefined), () => show(was), () => orNotDone(api.closeDm(channelId, closed), `The conversation was not ${closed ? 'closed' : 'opened again'}.`))
  }

  // Join Thread or Leave Thread.
  async setThreadMember(threadId: string, joined: boolean) {
    const was = !this.data.state?.left_threads?.includes(threadId)
    await this.notificationChoice(`thread:${threadId}`, () => this.threadMember(threadId, joined), () => this.threadMember(threadId, was), () => orNotDone(api.threadMember(threadId, joined), `You have not ${joined ? 'joined' : 'left'} the thread.`))
  }

  // Close Thread, or open it again.
  async setThreadClosed(threadId: string, closed: boolean) {
    const now = this.channel(threadId)
    if (!now?.thread_metadata) return
    const was = Boolean(now.thread_metadata.archived)
    const show = (archived: boolean) => {
      const thread = this.channel(threadId)
      if (thread?.thread_metadata) this.upsertChannel({ id: thread.id, type: thread.type, thread_metadata: { ...thread.thread_metadata, archived } })
    }
    await this.notificationChoice(`closed:${threadId}`, () => show(closed), () => show(was),
      () => orNotDone(api.patchThread(threadId, { archived: closed }), closed ? 'The thread was not closed.' : 'The thread was not opened.'))
    // It leaves the list with this; opened again it is as old as it was.
    if (closed && !was && this.channel(threadId)?.thread_metadata?.archived) this.offerBack('Thread closed', async () => { this.upsertChannel(await api.patchThread(threadId, { archived: false, undo: true })) }, 'The thread was not opened.')
  }

  /** The threads he closed or opened again that the hub has not answered for. */
  closing() {
    return [...this.notificationWrites.keys()].flatMap((key) => (key.startsWith('closed:') ? key.slice(7) : []))
  }

  private threadMember(threadId: string, joined: boolean) {
    const state = this.data.state
    if (!state) return
    const left = (state.left_threads ?? []).filter((id) => id !== threadId)
    this.set({ state: { ...state, left_threads: joined ? left : [...left, threadId] } })
  }

  /** The hub has been away for more than a moment: what it said last is no longer shown as so. */
  quietOver() {
    if (!this.data.quiet) return
    this.set({ quiet: false })
    if (!this.data.online) this.forgetRuns()
  }

  /** The app says now that the hub is away: so does each agent that worked when it was last heard of (unheard.ts). Until
   *  the hub speaks of it again, not until the line is back. */
  unheard() { this.forgetRuns(true) }

  // Nobody knows whether they still run.
  private forgetRuns(said = false) {
    const lost: [SessionSummary, SessionSummary][] = []
    const sessions = Object.fromEntries(Object.entries(this.data.sessions).map(([id, s]) => {
      const now = unvouched(s, this.heardAt, said)
      lost.push([now, s])
      return [id, now]
    }))
    forgetRunClocks(lost)
    if (lost.some(([now, s]) => now !== s)) this.set({ sessions })
  }

  // The first greeting of this viewer's connection, with no try before it that failed. Undefined until it comes; true until
  // resync has it.
  private first?: boolean
  // The version of access the app started with, and the one its first greeting made of it.
  private start?: { from?: number; to: number }
  /** Whether what was asked for at this version of access counts. What the app asked for as it started does so past the
   *  first greeting too: no line was lost, and all of it is asked for again (resync). Put away, what he waits for came
   *  a whole answer later. A change of access after that greeting ends it. */
  private stands(access: number | undefined) {
    const now = this.data.accessVersion
    return access === now || (this.start !== undefined && this.start.to === now && this.start.from === access)
  }

  /** What the hub said last is all read, sessions included: not on a line that is only just back, nor on what the device kept. */
  upToDate() {
    return this.stateKnown() && !this.loadingOverview && !this.data.sessionsFailed
  }

  /** The same of its state alone: which chats there are, and how far each goes and is read. */
  stateKnown() {
    const d = this.data
    return d.online && d.keptAt === undefined && !d.presencePending && !d.pendingAccess
  }

  // Opened with the app's first questions. What it says before the hub's first state is in waits here: that state names the
  // lines that were there as it began to be read. Where ours is one, nothing fell between the two, and nothing is asked again.
  private line?: { close: () => void; waits: boolean; /** Each with its number. */ heard: Array<[string, any, number]>; greeted?: { focus?: boolean; line?: Line }; lines?: Record<string, number> }
  /** `first`: before anything is known of the hub. A page that stands opens it only where it is not open. */
  openLine(first = false) {
    if (this.line) return
    const line: NonNullable<Store['line']> = this.line = { close: () => {}, waits: first, heard: [] }
    line.close = connectEvents((t, d) => {
      if (!line.waits) return this.apply(t, d)
      if (!line.greeted) return
      if (t === 'LINE') line.greeted.line = { ...line.greeted.line!, id: d.line }
      else line.heard.push([t, d, line.greeted.line?.last() ?? 0])
      this.hearLine()
    }, (focus, hello) => {
      if (!line.waits) return void this.resync(focus)
      // A greeting, or a hole in what it said since.
      if (hello) line.heard = []
      line.greeted = { focus: focus || line.greeted?.focus, line: hello }
      this.hearLine()
    }, (online) => {
      if (line.waits && online) return
      line.waits = false
      this.setOnline(online)
    }, first)
  }
  closeLine() {
    this.line?.close()
    this.line = undefined
  }
  /** What waited is said, less what that state was read after, once greeting and state are both in. `lines`: as the hub's first state has them. `late`: that
   *  state did not come, or not soon. */
  private hearLine(lines?: Record<string, number>, late = false) {
    const line = this.line
    if (!line?.waits) return
    line.lines ??= lines
    const { greeted, heard } = line, hello = greeted?.line
    if (!late) {
      if (!line.lines || !greeted) return
      // The apps' shell greets a page by itself, and the hub says on that line what it is called.
      if (hello && !hello.id && Object.keys(line.lines).length) return void setTimeout(() => this.hearLine(undefined, true), LINE_NAMED_MS)
      // What the hub kept for this line until it was open comes behind its greeting.
      if (hello && hello.last() < hello.held) return
    }
    line.waits = false
    if (!greeted) return
    const since = hello?.id ? line.lines?.[hello.id] : undefined
    const whole = since !== undefined && hello!.whole(since) && !heard.some(([t]) => RIGHTS.has(t))
    this.setOnline(true)
    if (!whole) void this.resync(greeted.focus)
    else {
      this.first = false
      this.wholeStart = this.connection
      this.settled = { connection: this.connection, snapshot: this.snapshots }
      this.set({ presencePending: false, quiet: false })
      for (const id of this.withState.keys()) {
        this.readWithState(id)
        this.refreshQueued(id)
      }
      this.emit('GREETED', {})
      this.flushReads()
    }
    for (const [t, d, s] of heard) {
      // Who wrote it has stopped typing, also where the state counted it: that says nothing of who types.
      if (whole && t === 'MESSAGE_CREATE') this.stopTyping(d.channel_id, d.author.id)
      // The state counted it. What it does not hold (a job, a run) may be asked for longer ago than that: it is said.
      if (whole && s <= since && (REPLAYED.has(t) || t.startsWith('MESSAGE_'))) continue
      if (whole && REPLAYED.has(t)) this.batch(() => { this.applyEvent(t, d, true); this.askDisputed() })
      // The state counted it. A page of its chat without it is read again (readMessages).
      else if (!whole || t !== 'MESSAGE_CREATE' || snowflakeGt(d.id, this.last(d.channel_id))) this.apply(t, d)
    }
  }
  // The connection on which what the app asked for as it started counts as asked for after the greeting.
  private wholeStart?: number
  // The pages asked for with the first state, by how many changes of their chat the hub had counted. Where nothing is asked
  // again, one holds what the state counts only if both counted as many; any other is read again.
  private withState = new Map<string, string>()
  private readWithState(channelId: string) {
    const counted = this.withState.get(channelId)
    this.withState.delete(channelId)
    if (counted && counted === changesOf(this.data.state?.history, channelId)) return historyVersion(this.data.state, channelId)
    this.refreshAfter.add(channelId)
  }

  /** When the line to the hub last came up. */
  onlineAt = 0
  setOnline(online: boolean) {
    this.connection++
    this.dropAllAhead()
    if (online) {
      this.first = this.first === undefined && !this.data.eventsClosed
      this.onlineAt = performance.now()
      // Asked for before this line spoke, and its chat not open yet: from here on what changes in it is told.
      if (!this.first) this.dropEarly()
      for (const [id, early] of this.early) if (this.channel(id)) early.begun = { history: this.beginHistory(id), access: this.data.accessVersion }
      else this.dropEarly(id)
      this.set({ online, presencePending: true, ...(!this.first && { stateHeard: false }) })
      return lineBack()
    }
    lineLost()
    this.generalRead?.abort()
    this.replicasHeard++ // A pending services read predates this disconnect.
    this.loadingOverview = null
    this.overviewRead?.abort() // Nobody waits for it: the next connection reads all of it.
    // From here on messages can be missed. The first close counts: a later one must not move the mark past a hole.
    const messages = Object.fromEntries(Object.entries(this.data.messages).map(([id, m]) => {
      const staleFrom = m.staleFrom ?? m.list.findLast((x) => !x.local)?.id
      return [id, staleFrom === m.staleFrom ? m : { ...m, staleFrom }]
    }))
    // Access may have changed unseen from the moment live events stop, so what was asked before then
    // is not trusted (accessVersion), and open server menus close. A try that fails while there are
    // none (still connecting, or a retry while out of reach) changes nothing: counted, it closed an
    // open menu at every try (batch390 N1). The next connection's catch-up reads access again.
    const lost = this.data.online
    const quiet = this.data.quiet || (lost && !this.data.presencePending)
    this.set({ online, messages, eventsClosed: true, presencePending: true, quiet, ...(lost && { accessVersion: (this.data.accessVersion ?? 0) + 1 }) })
    if (!quiet) this.forgetRuns()
    // No catch-up is tried while the hub is out of reach: the next connection starts one.
    for (const tries of this.catchUps.values()) {
      window.clearTimeout(tries.retry)
      tries.retry = undefined
      tries.delay = RETRY_MS[0]
    }
  }

  // A catch-up that fails or does not come. Per stale channel: the timer that ends the wait of
  // its held messages, and the next try with its delay.
  private catchUps = new Map<string, { hold?: number; retry?: number; delay: number }>()
  private receipts = new Receipts()

  // Remember changes only for the lifetime of the history request they
  // can overtake. A page may include a starter from its parent channel.
  private readingHistory = new Set<{ channel: string; parent?: string | null; changed: LiveChanges }>()
  private beginHistory(channel: string) {
    const { pendingAccess, accessVersion } = this.data
    const scope = this.channel(channel)
    const read = { channel, parent: scope && THREAD_TYPES.has(scope.type) ? scope.parent_id : undefined, changed: new LiveChanges() }
    this.readingHistory.add(read)
    return {
      changed: read.changed,
      // `start`: one from before the app's first greeting may land (stands), of a chat that was known when it was asked for:
      // of any other there is nothing here to tell that it was taken away since.
      valid: (start = false) => {
        const now = this.channel(channel)
        // Every access change raises the version, so a read begun before one never counts. A read
        // begun while a check is under way was allowed by the hub after that change: the check's
        // own answer may bring new permissions, and the read stands while they allow history.
        return (start && scope ? this.stands(accessVersion) : accessVersion === this.data.accessVersion) && (!this.data.pendingAccess || pendingAccess === this.data.pendingAccess) &&
          (!scope || (scope.type === now?.type && scope.guild_id === now.guild_id &&
            scope.parent_id === now.parent_id && (scope.permissions === now.permissions || (!!pendingAccess && readable(now)))))
      },
      finish: () => this.readingHistory.delete(read),
    }
  }
  private historyChanged(channel: string, id: string, row: Message | null) {
    for (const read of this.readingHistory) {
      if (read.channel !== channel && read.parent !== channel) continue
      const key = `${channel}:${id}`
      const existing = read.changed.get(key)
      if (existing !== null && (!existing || !row || !laterEdit(existing, row))) read.changed.set(key, row)
    }
  }

  // Only a page that still owns its read may confirm a send. Match the hub's
  // rows before mixing in the cache, live arrivals or the rest of the window.
  private acceptHistory(channelId: string, messages: Message[], current: ChannelMessages | undefined, changed: LiveChanges) {
    const viewer = this.data.state?.me.id
    const previous = new Map<string, Message>()
    for (const m of current?.list ?? []) if (m.inbox || m.edited_timestamp || changed.size) previous.set(m.id, m)
    for (const m of current?.waiting ?? []) previous.set(m.id, m)
    const rows: Message[] = []
    for (const message of messages) {
      const live = changed.get(`${message.channel_id}:${message.id}`)
      if (live === null) continue
      const prior = previous.get(message.id)
      const row = this.receipts.row(viewer, message, prior)
      const newest = prior && laterEdit(prior, row) ? prior : live && !laterEdit(row, live) ? live : undefined
      if (newest && newest.channel_id === row.channel_id && newest.author.id === row.author.id &&
          !unfinished(newest) && !newest.private_reply && !newest.board_carrier && !row.board_carrier && !row.private_reply) {
        rows.push(this.receipts.row(viewer, newest, row))
      } else rows.push(row)
    }
    for (const [id, news] of changed.reactions) {
      const at = rows.findIndex((m) => m.id === id)
      if (at >= 0) rows[at] = reactedTo(rows[at]!, news)
    }
    const latest = current?.list ?? []
    const received = new Map<string, Message>()
    for (const m of rows) {
      // A thread can also contain its starter from the parent channel.
      if (m.nonce && viewer && m.author.id === viewer && m.channel_id === channelId && !m.local && !m.private_reply) received.set(m.nonce, m)
    }
    if (!received.size) return { rows, latest }

    // A visible placeholder can outlive another window clearing storage.
    // Conversely, on a first page the sender may not have drawn one yet.
    const confirmed = new Set<string>()
    for (const m of latest) {
      if (!m.local || !m.nonce || m.author.id !== viewer || m.channel_id !== channelId) continue
      const row = received.get(m.nonce)
      if (row && spoken(row) === spoken(m)) confirmed.add(m.nonce)
    }
    for (const sender of this.senders) {
      for (const nonce of confirmed) if (sender.arrived(nonce, received.get(nonce)!) === false) confirmed.delete(nonce)
      if (confirmed.size === received.size) continue
      for (const pending of sender.waitingIn(channelId)) {
        const row = received.get(pending.nonce)
        if (row && !confirmed.has(pending.nonce) && spoken(row) === spoken(pending)) sender.arrived(pending.nonce, row)
      }
    }
    for (const m of latest) if (m.local && m.nonce && confirmed.has(m.nonce)) takesPlace(m.id, received.get(m.nonce)!.id)
    return { rows, latest: confirmed.size ? latest.filter(m => !m.local || !m.nonce || !confirmed.has(m.nonce)) : latest }
  }

  private delivery({ id, channel_id, inbox }: Pick<Message, 'id' | 'channel_id' | 'inbox'>) {
    const viewer = this.data.state?.me.id
    if (!viewer || !inbox) return
    const page = this.data.messages[channel_id]
    const row = page?.list.find(m => m.id === id) ?? page?.waiting?.find(m => m.id === id)
    if (!row) return this.receipts.remember(viewer, channel_id, id, inbox)
    if (row.local || row.author.id !== viewer || row.channel_id !== channel_id) return
    const next = latestReceipt(row.inbox, inbox)
    if (next !== row.inbox) this.patchMessages(channel_id, list => list.map(m => m === row ? { ...m, inbox: next } : m))
  }
  private catchUp(channelId: string) {
    let tries = this.catchUps.get(channelId)
    if (!tries) this.catchUps.set(channelId, (tries = { delay: RETRY_MS[0] }))
    return tries
  }

  // A message is held back for the catch-up: no longer than HOLD_MS from the first one.
  private holdBack(channelId: string) {
    const tries = this.catchUp(channelId)
    tries.hold ??= window.setTimeout(() => this.showHeld(channelId), HOLD_MS)
  }

  // The catch-up is overdue: what was held goes into the list behind a gap, where the hole may
  // be, and later messages join it there. The channel stays stale, so reaching the end still
  // reads nothing across the hole.
  private showHeld(channelId: string) {
    const page = this.data.messages[channelId]
    if (!page?.staleFrom || page.overdue) return
    const list = page.waiting?.length ? mergeById(page.list, page.waiting) : page.list
    this.setMessages(channelId, { ...page, list, waiting: undefined, overdue: true, gaps: hole(page.staleFrom, list, page.gaps) })
  }

  // The catch-up failed: nothing waits for it any longer, and for a channel on screen it is
  // tried again while the hub is in reach. A channel nobody shows loads afresh when opened.
  private catchUpFailed(channelId: string) {
    this.showHeld(channelId)
    const tries = this.catchUp(channelId)
    window.clearTimeout(tries.retry)
    tries.retry = undefined
    if (!this.shown.has(channelId)) return
    tries.retry = window.setTimeout(() => {
      tries.retry = undefined
      if (this.data.online && this.shown.has(channelId) && this.data.messages[channelId]?.staleFrom) void this.loadMessages(channelId, { refresh: true, inPlace: true }).catch(() => {})
    }, tries.delay)
    tries.delay = Math.min(tries.delay * 2, RETRY_MS[1])
  }

  // The newest messages are in, or the chat closed: no timer of the catch-up is left.
  private catchUpOver(channelId: string) {
    const tries = this.catchUps.get(channelId)
    if (!tries) return
    window.clearTimeout(tries.hold)
    window.clearTimeout(tries.retry)
    this.catchUps.delete(channelId)
  }

  /** Shows the page this device kept for a chat, if nothing of the chat shows yet. */
  private showKept(channelId: string) {
    const kept = keptPage(channelId), now = this.data.messages[channelId]
    if (!kept?.length || (now && !((now.initialPending || now.initialFailed) && now.list.every((m) => m.local)))) return false
    // The catch-up that follows asks for the same page.
    this.initialPages.get(channelId)?.abort()
    this.initialPages.delete(channelId)
    this.setMessages(channelId, { list: kept, hasMore: !keptWhole(channelId), loading: false, staleFrom: kept.at(-1)!.id, kept: true })
    // What he wrote and has not gone yet is on this device too: it stands under the kept page from
    // the start, not from the hub's answer (drawn only then, a slow hub showed the chat without
    // it, and a hub out of reach never showed it). The catch-up keeps local rows where they are.
    this.showWaiting(channelId)
    return true
  }

  // The chat in the address, asked for beside the first state, until it opens. And each he opens before that is in.
  private early = new Map<string, { page: ReturnType<typeof api.messages>; stop: AbortController; cards?: PageCards; begun?: { history: ReturnType<Store['beginHistory']>; access?: number } }>()
  private dropEarly(...ids: string[]) {
    for (const id of ids.length ? ids : [...this.early.keys()]) {
      const early = this.early.get(id)
      early?.stop.abort()
      early?.begun?.history.finish()
      early?.cards?.drop()
      this.early.delete(id)
    }
  }
  /** As the app starts: the chat it opens on is asked for with the state, not a whole answer after it. */
  askFirst(channelId: string, state: Promise<unknown>) {
    if (this.data.state) return
    this.dropEarly() // Of a try before, whose state never came.
    let read: string | undefined
    try { read = JSON.parse(localStorage.getItem(`seen:${lastOwner()}`) ?? '{}')?.[channelId] } catch { /* the hub knows */ }
    chatsFirst([channelId], [state, this.askEarly(channelId, read ?? '0')])
  }
  private askEarly(channelId: string, read?: string) {
    const cards = this.cardsOf(channelId), stop = new AbortController(), page = api.messages(channelId, undefined, stop.signal, false, undefined, read, Boolean(cards))
    page.catch(() => {})
    this.early.set(channelId, { page, stop, cards })
    return page
  }
  // After a gap the chats he is looking at are asked for with the state, not a whole answer after it. They land once the
  // state is in, which knows what he read elsewhere meanwhile. Asked for since the line spoke, a page is whole: what
  // follows is told.
  private beside = new Map<string, Beside>()
  private askBeside() {
    this.dropBeside()
    for (const id of this.shown.keys()) {
      const now = this.data.messages[id]
      if (!now?.list.length || now.loading || now.kept || now.initialPending || !readable(this.channel(id))) continue
      const stop = new AbortController(), page = api.messages(id, undefined, stop.signal)
      page.catch(() => {})
      this.beside.set(id, { page, stop, history: this.beginHistory(id), replies: this.data.privateReplies[id], gap: this.gaps, connection: this.connection })
    }
  }
  private dropBeside(asked = [...this.beside]) {
    for (const [id, one] of asked) if (this.beside.get(id) === one) {
      this.beside.delete(id)
      one.stop.abort()
      one.history.finish()
    }
  }
  // The first read of a chat on its way: a press asks for it, and what opens the chat a moment later has its outcome
  // too, a refusal as well.
  private firstReads = new Map<string, Promise<void>>()
  // `inPlace`: a view showing this channel catches up (a reconnect or wake) and keeps what it
  // shows. Only the newest page is fetched, and if it does not reach the loaded messages the
  // space between them is a gap, which the open chat then loads by itself (fillGap).
  loadMessages(channelId: string, options: { older?: boolean; refresh?: boolean; inPlace?: boolean } = {}): Promise<void> {
    const first = !options.older && !options.refresh
    // Asked for once: neither again while its answer is on its way, nor where that is in and has replaced the kept page.
    const now = this.data.messages[channelId], asked = now?.loading || (now?.list.length && !now.kept)
    const waits = first && !asked ? this.firstState : undefined
    if (waits && (this.early.has(channelId) || keptPage(channelId))) {
      if (!this.early.has(channelId)) void this.askEarly(channelId, this.data.seen[channelId])
      // Its kept page is drawn with the chat (Chat.tsx) where it is in memory by then, else as soon as it is. One of which
      // nothing shows, as nothing is kept or not as far as he had read, has nothing to stand beside: it lands as it comes.
      const epoch = this.accountEpoch, still = () => this.firstState === waits && epoch === this.accountEpoch
      const bare = messagesRead(0).then(async (read) => {
        if (!read) await keptRead().then(() => { if (still()) this.showKept(channelId) })
        const kept = keptPage(channelId), seen = this.data.seen[channelId], page = { list: kept ?? [], hasMore: !keptWhole(channelId), loading: false }
        if (!still() || !this.channel(channelId) || (kept?.length && (!seen || !snowflakeGt(this.last(channelId), seen) || reaches(page, seen)))) return waits
      })
      return bare.then(() => this.landMessages(channelId, this.data.messages[channelId]?.kept ? { refresh: true, inPlace: true } : options))
    }
    return this.landMessages(channelId, options)
  }
  private landMessages(channelId: string, options: { older?: boolean; refresh?: boolean; inPlace?: boolean }): Promise<void> {
    const first = !options.older && !options.refresh
    const running = first ? this.firstReads.get(channelId) : undefined
    if (running && !firstPageIn(this.data.messages[channelId])) return running
    const read = this.readMessages(channelId, options)
    if (first && !this.data.messages[channelId]?.list.length) {
      this.firstReads.set(channelId, read)
      const over = () => { if (this.firstReads.get(channelId) === read) this.firstReads.delete(channelId) }
      read.then(over, over)
    }
    return read
  }
  private async readMessages(channelId: string, { older = false, refresh = false, inPlace = false }: { older?: boolean; refresh?: boolean; inPlace?: boolean }): Promise<void> {
    const epoch = this.accountEpoch
    // A chat not in memory that this device kept (message-cache.ts): its kept page shows at once,
    // as a list caught up in place, stale from its newest message, so live ones wait for the
    // catch-up and the hub's newest page takes the kept page's place without a jump.
    if (!this.data.messages[channelId] && !older && !refresh) {
      // What is new since he read here is asked of the hub, with the place he read to, where the last screen does not reach that.
      const seen = this.data.seen[channelId], lent = keptRead().then(() => lendScreen(channelId, (list, whole) => !this.data.online || !seen ||
        !snowflakeGt(this.last(channelId), seen) || reaches({ list, hasMore: !whole, loading: false }, seen)))
      const read = await messagesRead(150, lent)
      if (epoch !== this.accountEpoch) return
      if (this.showKept(channelId)) return this.loadMessages(channelId, { refresh: true, inPlace: true })
      // Nothing is written there, as far as this device was told: that is known without the hub too.
      const last = this.last(channelId)
      if (this.data.keptAt !== undefined && this.channel(channelId) && (!last || keptEmpty(channelId, last))) {
        this.setMessages(channelId, { list: [], hasMore: false, loading: false, staleFrom: '0', kept: true })
        return this.loadMessages(channelId, { refresh: true, inPlace: true })
      }
      // A device slow to read them: the hub is asked meanwhile, and the kept page still shows as soon
      // as it is read, if the hub has not answered by then. Never after the hub said he may not read it.
      if (!read) void lent.then(() => {
        if (this.refusedIn.get(channelId) !== epoch && epoch === this.accountEpoch && this.showKept(channelId)) void this.loadMessages(channelId, { refresh: true, inPlace: true }).catch(() => {})
      })
    }
    const current = this.data.messages[channelId]
    // A cached list older than the channel's last message (opened mid-import, or missed
    // events while away) is refreshed on open instead of shown stale or empty.
    const last = this.last(channelId)
    // Not while a failed catch-up waits for its next try: that comes in its own time.
    if (current && !older && !refresh && !current.loading && !this.catchUps.get(channelId)?.retry && (current.staleFrom || (last && snowflakeGt(last, current.list.at(-1)?.id ?? '0')))) refresh = true
    // A first page asked before the event greeting need not finish before
    // its replacement. Paging and bounded catch-ups still run one at a time.
    const pendingEarlier = this.pendingEarlier.get(channelId)
    const earlier = refresh && !older && !this.resuming && pendingEarlier?.waiting ? pendingEarlier : undefined
    if (current?.loading && !earlier) {
      if (!refresh) return
      // A catch-up begun on this connection after its latest state already covers what the
      // connection missed: wait for it rather than read the same page again after it.
      const running = this.currentReads.get(channelId)
      if (running && running.connection === this.connection && running.snapshot === this.snapshots && running.gap === this.gaps) return running.done
      const pending = this.initialPages.get(channelId), asked = this.catchUpReads.get(channelId)
      if (pending) {
        pending.abort()
        this.initialPages.delete(channelId)
      } else if (asked && asked.connection !== this.connection && !pendingEarlier) {
        // Asked before this connection: its answer can be lost with the line it was asked on (Wi-Fi to 5G).
        this.catchUpReads.delete(channelId)
        asked.abort.abort()
      } else { this.refreshAfter.add(channelId); return }
    } else if (current && !older && !refresh) return
    if (older && (!current || !current.hasMore)) return
    // A greeting can retire the first read while the saved chat still
    // shows. Honour an earlier request now (so the reader holds its place),
    // but wait for the replacement to establish the actual cursor.
    if (older && current?.kept && this.resuming) {
      const { viewerVersion, state } = this.data
      const scope = this.channel(channelId)
      const eligible = () => {
        const now = this.channel(channelId)
        return this.shown.has(channelId) && !this.data.pendingAccess && viewerVersion === this.data.viewerVersion &&
          epoch === this.accountEpoch && state?.me.id === this.data.state?.me.id && state?.bot.id === this.data.state?.bot.id &&
          !!scope && !!now && readable(now) && scope.type === now.type && scope.guild_id === now.guild_id &&
          scope.parent_id === now.parent_id && scope.permissions === now.permissions
      }
      if (!eligible()) return
      const done = new Promise<void>(finish => this.pendingEarlier.set(channelId, {
        waiting: true, scope: this.earlierScope(channelId), eligible, finish,
      }))
      this.setMessages(channelId, { ...current, loading: true }, false)
      return done
    }
    if (earlier) {
      earlier.waiting = false
      earlier.deletionVersion = undefined
    }
    // Live rows can precede the very first history response. They are not a
    // cached page, even when a reconnect or a manual retry takes over.
    const firstPage = !older && (!current || current.initialPending || current.initialFailed)
    const keep = inPlace && !older && !firstPage && Boolean(current?.list.length)
    this.setMessages(channelId, { ...current, list: current?.list ?? [], hasMore: firstPage ? false : current?.hasMore ?? true, loading: true, initialPending: firstPage, initialFailed: undefined })
    // Not from the hub's answer: on a line that swallows the question it never comes, and what he had written was
    // nowhere to be seen after a restart.
    if (firstPage) this.showWaiting(channelId)
    // A refresh that has not answered in CATCH_UP_MS is given up and counts as failed: the
    // channel can load nothing else meanwhile, the gap of an overdue catch-up included.
    const catchUp = !older && (refresh || current?.staleFrom) ? new AbortController() : undefined
    const initial = !older && !catchUp ? new AbortController() : undefined
    if (initial) this.initialPages.set(channelId, initial)
    const givenUp = catchUp && window.setTimeout(() => catchUp.abort(), CATCH_UP_MS)
    const asking = catchUp && { connection: this.connection, abort: catchUp }
    if (asking) this.catchUpReads.set(channelId, asking)
    const replaced = () => Boolean(asking && this.catchUpReads.get(channelId) !== asking)
    const settled = this.settled
    let finish = () => {}
    const reading = catchUp && settled?.connection === this.connection && settled.snapshot === this.snapshots
      ? { connection: settled.connection, snapshot: settled.snapshot, gap: this.gaps, done: new Promise<void>((resolve) => { finish = resolve }) } : null
    if (reading) this.currentReads.set(channelId, reading)
    const above = older && current?.list[0] ? this.pageBefore(channelId, current.list[0].id) : undefined
    // Asked for as the app started, unless the state read at the greeting is in: all was asked for again with that.
    if (this.data.presencePending === false && this.wholeStart !== this.connection) for (const [id, early] of this.early) if (early.begun) this.dropEarly(id)
    const asked = older ? undefined : this.early.get(channelId)
    if (asked) this.early.delete(channelId)
    // Opened with something new in it, it opens at the message he read last. Where that lies above the newest page, the
    // stretch round it comes with that page: asked for after it, it was a second wait. An output feed opens at its end.
    const seen = this.data.seen[channelId], chat = this.channel(channelId)
    const read = !older && (firstPage || current?.kept) && seen && snowflakeGt(last, seen) && !(chat && this.isOutput(chat)) ? seen : undefined
    if (asked || read) this.withPage.set(channelId, seen)
    // Only with an answer that is asked for once: a job changes all the time, and the page asked for at each greeting would
    // never be the one this device has (held-answers.ts).
    const cards = asked ? asked.cards : read ? this.cardsOf(channelId) : undefined
    const stretch = read ? this.beginHistory(channelId) : undefined
    const beside = older || asked || read || (this.resuming && this.data.presencePending !== false) ? undefined : this.beside.get(channelId)
    // A private reply told or closed since is not in `history`: the page would undo it.
    const ready = beside && beside.gap === this.gaps && beside.connection === this.connection && beside.history.valid() && beside.replies === this.data.privateReplies[channelId] ? beside : undefined
    if (ready) this.beside.delete(channelId)
    const history = above?.history ?? asked?.begun?.history ?? ready?.history ?? this.beginHistory(channelId)
    const gap = this.gaps, connection = this.connection, access = asked?.begun ? asked.begun.access : this.data.accessVersion
    // A second HELLO can land on either side of this response. Keep the
    // loading flag for its direct or queued replacement, even on rejection.
    const retired = (failed = false) => {
      if (epoch !== this.accountEpoch || initial?.signal.aborted || replaced()) return true
      if (failed && !earlier) return false
      const owns = earlier && this.pendingEarlier.get(channelId) === earlier
      const eligible = owns && earlier.eligible()
      if (eligible && (gap !== this.gaps || connection !== this.connection)) {
        earlier.waiting = true
        return true
      }
      if ((!owns || eligible) && history.valid(!older)) return false
      const now = this.data.messages[channelId]
      // A separate deletion can invalidate the newest page while it is
      // in flight. Discard it and let one fresh page establish the cursor.
      if (eligible && now?.kept && !failed && !catchUp?.signal.aborted &&
          earlier.deletionVersion !== undefined && earlier.deletionVersion === this.data.accessVersion) {
        earlier.waiting = true
        this.refreshAfter.add(channelId)
        return true
      }
      // An access change overtook the first page of a chat with nothing to show: ask again, now under
      // the new access. A saved page stays up, and is caught up when the check lands (loadState).
      const again = !failed && firstPage && !catchUp?.signal.aborted && !!this.channel(channelId)
      if (again) this.refreshAfter.add(channelId)
      if (now) this.setMessages(channelId, { ...now, loading: false, initialPending: again || undefined, initialFailed: (!again && firstPage) || undefined }, false)
      return true
    }
    try {
      const before = older ? current?.list[0]?.id : undefined
      const priorPrivate = this.data.privateReplies[channelId]
      // The state that lists the chat may know of more than a page asked for beside it (askFirst).
      let readAt = asked ? undefined : historyVersion(this.data.state, channelId)
      const scope = !older ? this.channel(channelId) : undefined
      const saved = readable(scope) ? keptPage(channelId) : undefined
      const { state: account, viewerVersion } = this.data
      let through = older || asked ? undefined : this.last(channelId)
      // Asked for with the first state, and by nothing again (hearLine): what the line told since, before he opened it, is in no page.
      const told = asked && this.wholeStart === this.connection ? this.last(channelId) : ready && through
      // Check the pan at arrival: another may have started since the request.
      // Even a failed read removes the loading rows above the reader.
      const signal = (catchUp ?? initial)?.signal
      const ask = () => api.messages(channelId, before, signal, false, undefined, read, Boolean(read && cards))
      if (asked) signal?.addEventListener('abort', () => asked.stop.abort(), { once: true })
      if (ready) signal?.addEventListener('abort', () => ready.stop.abort(), { once: true })
      let sinceState = !ready && !asked
      let page = above ? await this.landing(channelId, above, epoch) : await (asked ? asked.page.catch(ask) : ready ? ready.page.catch(() => { sinceState = true; return ask() }) : ask())
      // The state names a newer message, and the line has told of none: one that is not in any page, or that this page came
      // too early for. Asked for after the state, the page answers for it.
      const word = told ? history.changed.get(`${channelId}:${told}`) : null, open = this.data.messages[channelId]
      // Told of is not held: a message that also changed (a link's preview) before its chat was open is in no list.
      const held = word && [...open?.list ?? [], ...open?.waiting ?? []].some((m) => m.id === told)
      if (told && snowflakeGt(told, page.messages.at(-1)?.id) && word !== null && !held) {
        sinceState = true
        readAt = historyVersion(this.data.state, channelId)
        through = told
        page = await ask()
      }
      // Native transports may complete a cancelled request. It no longer
      // owns the page, its private replies, or the replacement's loading bit.
      if (retired()) return
      catchUp?.signal.throwIfAborted()
      // Ahead of the hub's state only this answer knows how far he read on another device: that is where he enters.
      const to = page.read?.id ?? page.read_to
      if (this.firstState && asked && to && snowflakeGt(to, this.data.seen[channelId])) this.apply('MESSAGE_ACK', { channel_id: channelId, message_id: to })
      const now = this.data.messages[channelId]
      if (page.privateReplies && this.data.privateReplies[channelId] === priorPrivate) this.land({ privateReplies: { ...this.data.privateReplies, [channelId]: page.privateReplies.map((m) => ({ ...m, private_reply: true })) } })
      // A page cut off by Jump to present cannot acknowledge anything.
      if (older && now?.list[0]?.id !== before) return this.setMessages(channelId, { ...now, list: now?.list ?? [], hasMore: now?.hasMore ?? true, loading: false })
      // Use the actual response boundaries even if every row was deleted
      // in flight. Older history outside a bounded response is still valid.
      const first = page.messages[0]?.id, end = page.messages.at(-1)?.id
      const { rows, latest } = this.acceptHistory(channelId, page.messages, now, history.changed)
      // From before the greeting (stands): messages can be missed after its last, until the read that follows.
      const staleFrom = access === this.data.accessVersion ? undefined : end ?? '0'
      const here = this.channel(channelId), round = 'read' in page && here && !this.isOutput(here) ? page.read : undefined
      // Asked for by a press, or ahead of one: a chat that is not open yet keeps no more than its end. The stretch waits
      // for it as if it had been asked for beside the page (windowAhead).
      if (round && stretch?.valid() && !this.shown.has(channelId) && !this.ahead.has(channelId)) {
        this.ahead.set(channelId, { id: round.id, connection: this.connection, gap: this.gaps, access: this.data.accessVersion, history: stretch, both: Promise.resolve([round.newer, round.older]) })
      }
      if (round?.count !== undefined && end) this.setCounted(channelId, round.id, end, round.count)
      const entered = (value: ChannelMessages) => {
        const laid = round && this.shown.has(channelId) && this.withStretch(channelId, value, round.id, round.newer, round.older, history.changed)
        return laid ? { ...laid.page, early: asked || this.first === undefined ? changesOf(round.history, channelId) : undefined } : value
      }
      if (older) {
        const list = end && !snowflakeGt(latest[0]?.id, end) ? mergeById(latest, rows) : [...rows, ...latest]
        this.setMessages(channelId, { ...now, list, hasMore: page.hasMore, loading: false })
        return
      }
      // An older last id can mean the previous tail was deleted while we
      // slept. Only local sends and rows that arrived during this read can
      // stand beyond its end. A row already cached is not a live arrival.
      const cached = new Set<string>()
      if (!firstPage) for (const m of current?.list ?? []) if (!m.local && snowflakeGt(m.id, end)) cached.add(m.id)
      const returned = new Set(rows.map(m => m.id))
      const newer = [...latest, ...(now?.waiting ?? [])].filter(m => {
        if (m.local) return true
        // A delayed create can sort inside the page. An edit can also
        // overtake a read which did not include that row at all.
        if (history.changed.get(`${m.channel_id}:${m.id}`)) return !returned.has(m.id)
        return snowflakeGt(m.id, end) && !cached.has(m.id)
      })
      // A hidden or empty chat has no whole page to save. Only the raw
      // newest response can establish absence, before any display filters.
      let save = true
      if (saved?.length && scope && account?.me.id && account.bot?.id) {
        const valid = () => epoch === this.accountEpoch && viewerVersion === this.data.viewerVersion &&
          history.valid() && !this.data.pendingAccess && readable(this.channel(channelId)) &&
          this.data.state?.me.id === account.me.id && this.data.state.bot.id === account.bot.id &&
          historyVersion(this.data.state, channelId) === readAt
        const usable = now?.loading && valid() && typeof page.hasMore === 'boolean' && page.messages.every((m, i) =>
          !unfinished(m) && !m.private_reply && /^\d{1,20}$/.test(m.id) && !!m.author?.id && Number.isFinite(Date.parse(m.timestamp)) &&
          (m.channel_id === channelId || (!i && !page.hasMore && THREAD_TYPES.has(scope.type) && m.channel_id === scope.parent_id)))
        // A save queued since this request began owns its new rows. Compare
        // individual revisions instead of replacing that pending page.
        save = !!usable && keptPage(channelId) === saved
        if (usable && !page.hasMore && (!save || !this.shown.has(channelId) || !rows.some(m => !m.board_carrier))) {
          const untouched = saved.filter(m => !history.changed.has(`${m.channel_id}:${m.id}`))
          reconcileKeptPage(`${account.bot.id}:${account.me.id}`, channelId, untouched, page.messages, valid)
        }
      }
      // Asked for beside the state, it may be from before a change the state counts and no event tells (an import).
      let version = sinceState ? readAt : undefined
      if (asked && !sinceState) {
        this.withState.set(channelId, changesOf(page.history ?? page.read?.history, channelId))
        if (this.wholeStart === this.connection) version = this.readWithState(channelId)
      }
      cards?.land(page.jobs)
      if (!keep || !first) this.setMessages(channelId, entered({ list: reuseHistory(latest, mergeById(rows, newer)), hasMore: page.hasMore, loading: false, staleFrom, readAt: version, through }), save)
      else {
        // What is loaded stays; the page replaces its own span (so deletions there show).
        // After a sleep only what was loaded when the socket closed is known to be whole:
        // a message that arrived live since then is in the list and in the page, and says
        // nothing about the ones before it.
        const whole = latest.filter((m) => !snowflakeGt(m.id, end) && !(now?.staleFrom && snowflakeGt(m.id, now.staleFrom)))
        const kept = page.hasMore ? whole.filter((m) => snowflakeGt(first, m.id)) : []
        const list = reuseHistory(latest, mergeById(kept, [...rows, ...newer]))
        // A gap only when the newest page starts after everything whole: it does not overlap.
        const tail = kept.length && kept.length === whole.length ? kept.at(-1)?.id : undefined
        // The gap that stood in for an overdue catch-up goes: this page says where the hole is, if there is one.
        const known = (now?.gaps ?? []).filter((g) => !(now?.overdue && g.after === now.staleFrom))
        const gaps = [...known.map((g) => ({ after: g.after, before: snowflakeGt(g.before, first) ? first : g.before })), ...(tail && !known.some((g) => g.after === tail) ? [{ after: tail, before: first }] : [])]
        this.setMessages(channelId, entered({ ...now, list, hasMore: page.hasMore && (!kept.length || (now?.hasMore ?? true)), loading: false, gaps: openGaps(list, gaps), staleFrom, early: undefined, waiting: undefined, overdue: undefined, kept: undefined, readAt: version, through }), save)
        // What this device kept of before that page may have been edited or deleted while the app was closed, and so may
        // what came before the event line spoke, where the chat has changed since.
        const old = now?.kept || (now?.early !== undefined && now.early !== changesOf(this.data.state?.history, channelId)) ? kept.filter((m) => m.channel_id === channelId) : []
        if (old.length) void this.readKeptAgain(channelId, old, epoch).catch(() => {})
      }
      this.catchUpOver(channelId)
      this.refusedIn.delete(channelId)
      this.showWaiting(channelId)
      // Only the reader waits for earlier history (and sees its errors).
      // Other chats can resume as soon as this newest page is current.
      const installed = this.data.messages[channelId]
      if (earlier && this.pendingEarlier.get(channelId) === earlier && earlier.eligible() && history.valid() &&
          first && installed?.hasMore && installed.list.length) {
        this.pendingEarlier.delete(channelId)
        earlier.finish(this.loadMessages(channelId, { older: true }))
      }
    } catch (error) {
      const refused = error instanceof ApiError && [401, 403, 404].includes(error.status)
      if (refused) this.refusedIn.set(channelId, epoch)
      if (retired(true)) return
      const now = this.data.messages[channelId]
      const list = now?.list ?? current?.list ?? []
      // A cut while the read was out (Jump to present) moved the paging boundary: the rows
      // that survive say whether there is more, not the list as it was when the read began.
      this.setMessages(channelId, { ...now, list, hasMore: firstPage ? false : now?.hasMore ?? current?.hasMore ?? false, loading: false, initialPending: undefined, initialFailed: firstPage || (!older && !list.length && !(now?.kept && pageKnown(now))) })
      // What waits to go is on this device, and stands in the chat though the hub's messages could not
      // be read: a start with no kept page (none for this chat, or read too late to be drawn) and the
      // hub out of reach said "Could not load messages" and showed nothing he had written.
      if (!older) this.showWaiting(channelId)
      if (!older && now?.staleFrom) this.catchUpFailed(channelId)
      if (refused) this.askAccess(channelId)
      throw error
    } finally {
      if (earlier && !earlier.waiting && this.pendingEarlier.get(channelId) === earlier) this.cancelEarlier(channelId)
      history.finish()
      if (asked || read) this.withPage.delete(channelId)
      cards?.drop()
      if (stretch && this.ahead.get(channelId)?.history !== stretch) stretch.finish()
      window.clearTimeout(givenUp)
      if (initial && this.initialPages.get(channelId) === initial) this.initialPages.delete(channelId)
      if (reading && this.currentReads.get(channelId) === reading) this.currentReads.delete(channelId)
      finish()
      const over = initial?.signal.aborted || replaced()
      if (asking && !over) this.catchUpReads.delete(channelId)
      if (epoch === this.accountEpoch && !over) this.refreshQueued(channelId)
    }
  }

  private async readKeptAgain(channelId: string, rows: Message[], epoch: number) {
    // As many at a time as the hub gives, and one after the other: nobody waits for them.
    for (let i = 0; i < rows.length; i += 100) await this.readKeptStretch(channelId, rows.slice(i, i + 100), epoch)
  }
  private async readKeptStretch(channelId: string, old: Message[], epoch: number) {
    const history = this.beginHistory(channelId)
    try {
      const page = await api.messagesAfter(channelId, String(BigInt(old[0]!.id) - 1n), old.length)
      const now = this.data.messages[channelId]
      if (epoch !== this.accountEpoch || !now || !history.valid()) return
      const last = old.at(-1)!.id, end = page.hasMore ? page.messages.at(-1)?.id : last
      if (!end) return
      // Those that left the list meanwhile (Jump to present, a jump elsewhere) stay away: put back, they would stand
      // before the newest page as if nothing lay between.
      const asked = new Set(old.map((m) => m.id)), first = now.list.find((m) => asked.has(m.id))?.id
      if (!first) return
      const { rows, latest } = this.acceptHistory(channelId, page.messages.filter((m) => !snowflakeGt(m.id, last) && !snowflakeGt(first, m.id)), now, history.changed)
      // The hub's word on all of them: what it has no more goes, and one deleted here meanwhile does not come back.
      const told = new Set([...rows, ...old.filter((m) => !snowflakeGt(m.id, end))].map((m) => m.id))
      const list = mergeById(latest.filter((m) => !told.has(m.id)), rows)
      this.setMessages(channelId, { ...now, list: reuseHistory(now.list, list), gaps: openGaps(list, now.gaps ?? []) })
    } finally { history.finish() }
  }

  /** Settles once a chat has messages to show (asking the hub for them if none are here), or
   *  failed to get them, or after `ms`, whichever is first. A phone slides a chat in only then
   *  (App.tsx open), so what slides in is the chat and not its loading skeleton. */
  messagesReady(channelId: string, ms: number): Promise<void> {
    const shows = (m = this.data.messages[channelId]) => Boolean(m && m.list.length && !(m.initialPending && m.list.every((r) => r.local)))
    if (shows()) return Promise.resolve()
    void this.loadMessages(channelId).catch(() => {})
    // Rows (the hub's page, or a page this device kept, read from disk first), or a load that
    // ended without any (failed): either way the wait is over.
    return this.until(() => { const m = this.data.messages[channelId]; return !!m && (shows(m) || !m.loading) }, ms)
  }

  /** Until no page of this chat is being read any more, `ms` at the longest. */
  read(channelId: string, ms: number, id?: string) {
    return this.until(() => this.data.messages[channelId]?.loading === false && !(id && stillToCome(this.data.messages[channelId], id)), ms)
  }

  private until(met: () => boolean, ms: number) {
    return new Promise<void>((resolve) => {
      const check = () => { if (met()) done() }
      const done = () => { off(); window.clearTimeout(timer); resolve() }
      const off = this.subscribe(check)
      const timer = window.setTimeout(done, ms)
      check()
    })
  }


  private initialPages = new Map<string, AbortController>()
  /** The chats the hub refused, and for whom (accountEpoch): whoever else asked for one draws no kept page of it either. */
  private refusedIn = new Map<string, number>()
  private catchUpReads = new Map<string, { connection: number; abort: AbortController }>()
  private refreshAfter = new Set<string>()
  private currentReads = new Map<string, { connection: number; snapshot: number; gap: number; done: Promise<void> }>()
  private refreshQueued(channelId: string) {
    // A catch-up that just failed has its next try set: the queued one is that try.
    if (this.refreshAfter.delete(channelId) && !this.catchUps.get(channelId)?.retry) void this.loadMessages(channelId, { refresh: true, inPlace: this.shown.has(channelId) }).catch(() => {})
  }

  // Loads the next page into a gap; the gap closes when that page reaches the messages on its far
  // side. A reader below the gap has it loaded from its newer side (`older`), the page nearest to
  // him first, as older history loads above him; anyone else from its older side. The gap of an
  // overdue catch-up is only loaded from its older side: what is known to be whole grows from there.
  async fillGap(channelId: string, after: string, older = false) {
    const epoch = this.accountEpoch
    const current = this.data.messages[channelId]
    const gap = current?.gaps?.find((g) => g.after === after)
    if (!current || current.loading || !gap) return
    if (current.staleFrom === after) older = false
    this.setMessages(channelId, { ...current, loading: true, filling: after })
    const above = older ? this.pageBefore(channelId, gap.before) : undefined
    const history = above?.history ?? this.beginHistory(channelId)
    try {
      const page = await (above ? this.landing(channelId, above, epoch, gap) : api.messagesAfter(channelId, after).finally(() => this.beforePrepend(channelId, epoch, gap)))
      if (epoch !== this.accountEpoch) return
      const now = this.data.messages[channelId]!
      if (!history.valid())
        return this.setMessages(channelId, { ...now, loading: false, filling: undefined }, false)
      // The gap went with the stretch above it meanwhile (toPresent): its page has nowhere to go.
      if (!now.gaps?.some((g) => g.after === after && g.before === gap.before)) return this.setMessages(channelId, { ...now, loading: false, filling: undefined })
      const start = page.messages[0]?.id, end = page.messages.at(-1)?.id
      const { rows, latest } = this.acceptHistory(channelId, page.messages, now, history.changed)
      const gaps = (now.gaps ?? []).flatMap((g) => g.after !== after ? [g]
        : older ? (page.hasMore && start && snowflakeGt(start, g.after) && snowflakeGt(g.before, start) ? [{ after: g.after, before: start }] : [])
        : page.hasMore && end && snowflakeGt(g.before, end) ? [{ after: end, before: g.before }] : [])
      const list = mergeById(latest, rows)
      // Filling the gap of an overdue catch-up: what is known to be whole now reaches the end of
      // this page, and a page that reaches the newest message is the catch-up itself.
      const stale = now.staleFrom !== after ? {} : page.hasMore ? { staleFrom: end ?? after } : { staleFrom: undefined, overdue: undefined }
      this.setMessages(channelId, { ...now, list, loading: false, filling: undefined, gaps: openGaps(list, gaps), ...stale })
      if (now.staleFrom === after && !page.hasMore) this.catchUpOver(channelId)
    } catch (error) {
      if (epoch !== this.accountEpoch) return
      const now = this.data.messages[channelId]
      if (now) this.setMessages(channelId, { ...now, loading: false, filling: undefined })
      throw error
    } finally {
      history.finish()
      if (epoch === this.accountEpoch) this.refreshQueued(channelId)
    }
  }

  // The pages above him, each the one before the next: asked for while he moves up (readAhead) and put in once the list
  // rests, a hundred messages at a time (more would hold up the frame he may flick on in). A page is held with what has
  // changed since it was asked. After an answer that was long in coming the next page is asked for twice as large, the
  // most the hub gives: the wait is the line's, and is had half as often.
  private slowHistory = false
  private above = new Map<string, PageAbove[]>()
  private askAbove(channelId: string, before: string) {
    const history = this.beginHistory(channelId), answer = this.slowHistory ? api.messages(channelId, before, undefined, false, 100) : api.messages(channelId, before), asked = performance.now()
    const page: PageAbove = { before, connection: this.connection, gap: this.gaps, history, answer }
    answer.then((got) => { page.got = got; this.slowHistory = performance.now() - asked > SLOW_MS }, () => {})
    return page
  }
  // The pages held from `before` on, if nothing can have been missed since they were asked for.
  private held(channelId: string, before: string) {
    const pages = this.above.get(channelId)
    if (!pages) return []
    if (pages[0]?.before === before && pages.every((p) => p.connection === this.connection && p.gap === this.gaps && p.history.valid())) return pages
    this.dropAbove(channelId)
    return []
  }
  private dropAbove(channelId: string) {
    // One the chat waits for goes on hearing what changes: its load ends that.
    for (const page of this.above.get(channelId) ?? []) if (!page.landing) page.history.finish()
    this.above.delete(channelId)
  }
  private pageBefore(channelId: string, before: string) {
    const held = this.held(channelId, before)
    if (held[0]) return held[0]
    const page = this.askAbove(channelId, before)
    this.above.set(channelId, [page])
    return page
  }
  private async landing(channelId: string, first: PageAbove, epoch: number, gap?: Gap): Promise<MessagePage> {
    first.landing = true
    try { await first.answer }
    catch (error) {
      this.dropAbove(channelId)
      await this.beforePrepend(channelId, epoch, gap)
      throw error
    }
    await this.beforePrepend(channelId, epoch, gap)
    const pages = this.held(channelId, first.before), here: PageAbove[] = []
    if (pages[0] !== first) return first.got!
    let rows = 0
    for (const page of pages) {
      rows += page.got?.messages.length ?? Infinity
      if (here.length && rows > 100) break
      here.push(page)
    }
    const rest = here.length
    if (rest === pages.length) this.above.delete(channelId)
    else this.above.set(channelId, pages.slice(rest))
    // The first was asked for first: it knows every change since, for the others too.
    for (const page of here) page.history.finish()
    return { ...first.got!, messages: here.flatMap((_, i) => here[here.length - 1 - i]!.got!.messages), hasMore: here.at(-1)!.got!.hasMore }
  }
  /** Asks for the page above those held from `before` on, up to `most` messages, and not past `after`. Settles as it is
   *  here, undefined when there is none to ask for or one is on its way. */
  readAhead(channelId: string, before: string, most: number, after?: string) {
    const held = this.held(channelId, before), last = held.at(-1), first = last?.got?.messages[0]?.id
    if (this.heldAhead(channelId, before) >= most || (last && (!last.got?.hasMore || !first || (after && !snowflakeGt(first, after))))) return
    const page = this.askAbove(channelId, first ?? before)
    this.above.set(channelId, [...held, page])
    return page.answer.then(() => {}, (error) => {
      // One the chat itself waits for by now says so there (landing).
      const pages = this.above.get(channelId)
      if (!page.landing && pages?.includes(page)) {
        page.history.finish()
        this.above.set(channelId, pages.filter((p) => p !== page))
      }
      throw error
    })
  }
  /** How many messages are here from `before` up, and not in the list yet. */
  heldAhead(channelId: string, before: string) {
    return this.held(channelId, before).reduce((n, p) => n + (p.got?.messages.length ?? 0), 0)
  }

  // The stretch round the message he read last, or the one a search result or a link leads to, asked for while the chat's
  // newest page is read: it is put in only after that page (loadJumpWindow), and one after the other was a wait more on a
  // slow line.
  // Held with what has changed since it was asked, and only for the connection and the access it was asked on.
  private ahead = new Map<string, { id: string; connection: number; gap: number; access?: number; history: ReturnType<Store['beginHistory']>; both: ReturnType<Store['window']> }>()
  private window(channelId: string, id: string) {
    // Both sides at once: what is before it, and from it on (after the id just under its own).
    return Promise.all([api.messagesAfter(channelId, String(BigInt(id) - 1n)), api.messages(channelId, id)])
  }
  // Chats whose newest page brings the stretch round this message with it: that is not asked for twice.
  private withPage = new Map<string, string | undefined>()
  windowAhead(channelId: string, id: string) {
    if (this.withPage.get(channelId) === id) return
    const now = this.ahead.get(channelId)
    if (now?.id === id && now.connection === this.connection && now.gap === this.gaps && now.access === this.data.accessVersion) return
    this.dropAhead(channelId)
    const history = this.beginHistory(channelId), both = this.window(channelId, id)
    both.catch(() => {})
    this.ahead.set(channelId, { id, connection: this.connection, gap: this.gaps, access: this.data.accessVersion, history, both })
  }
  /** `id`: only the stretch round that one. */
  dropAhead(channelId: string, id?: string) {
    if (id && this.ahead.get(channelId)?.id !== id) return
    this.ahead.get(channelId)?.history.finish()
    this.ahead.delete(channelId)
  }
  private dropAllAhead() {
    for (const id of this.ahead.keys()) this.dropAhead(id)
  }

  // The stretch around a message, never the history between: what is before it, and from it on. Both
  // are asked for at once, so he waits for the hub one time. True: it was put into the list.
  // `after`: what follows the id is wanted, which need not be a message still there (where he read to).
  async loadJumpWindow(channelId: string, id: string, current: () => boolean, deleted: ReadonlySet<string>, landing: () => void, after = false) {
    const viewer = this.viewerGuard(), access = this.data.accessVersion
    const valid = () => viewer() && current() && this.data.accessVersion === access && !this.data.pendingAccess
    if (!valid()) return
    const early = this.ahead.get(channelId)
    const mine = early?.id === id && early.connection === this.connection && early.gap === this.gaps && early.access === access ? early : undefined
    if (mine) this.ahead.delete(channelId)
    else this.dropAhead(channelId)
    const history = mine?.history ?? this.beginHistory(channelId)
    let newer, older
    try {
      ;[newer, older] = await (mine ? mine.both.catch(() => this.window(channelId, id)) : this.window(channelId, id))
      // One timed before its own id (a clock set back between the two) is in neither.
      if (!after && valid() && !newer.messages.some(m => m.id === id)) older = await api.messages(channelId, (await api.messagesAfter(channelId, id, 1)).messages[0]?.id)
      if (!valid() || !history.valid() || (!after && deleted.has(`${channelId}:${id}`))) return
    } finally {
      history.finish()
    }
    const page = this.data.messages[channelId]
    if (!page || (!after && page.list.some(m => m.id === id))) return
    const laid = this.withStretch(channelId, page, id, newer, older, history.changed, deleted)
    if (!laid || (!after && !laid.rows.some(m => m.id === id))) return
    if (laid.holes) landing()
    // Before the event line has spoken: as new as the state that is here.
    this.setMessages(channelId, { ...laid.page, early: page.early ?? (this.first === undefined ? changesOf(this.data.state?.history, channelId) : undefined) })
    return true
  }
  // The stretch round `id` in its place among what is here, with only the holes that remain. Nothing: it adds no message.
  private withStretch(channelId: string, page: ChannelMessages, id: string, newer: Stretch, older: Stretch, changed: LiveChanges, deleted?: ReadonlySet<string>) {
    const gap = page.gaps?.find(g => !snowflakeGt(g.after, id) && snowflakeGt(g.before, id))
    const before = gap?.before ?? page.list[0]?.id
    if (!before || !snowflakeGt(before, id)) return
    const rows = [...older.messages, ...newer.messages].filter(m => m.channel_id === channelId &&
      !deleted?.has(`${channelId}:${m.id}`) && changed.get(`${channelId}:${m.id}`) !== null &&
      snowflakeGt(before, m.id) && (!gap || snowflakeGt(m.id, gap.after)))
    if (!rows.length) return
    // Keep both sides of the existing view and mark only the remaining holes.
    const gaps = (page.gaps ?? []).filter(g => g !== gap)
    if (gap && older.hasMore && snowflakeGt(older.messages[0]?.id ?? id, gap.after)) gaps.push({ after: gap.after, before: rows[0]!.id })
    if (newer.hasMore && !newer.messages.some(m => m.id === before)) gaps.push({ after: rows.at(-1)!.id, before })
    gaps.sort((a, b) => snowflakeGt(a.after, b.after) ? 1 : -1)
    const accepted = this.acceptHistory(channelId, rows, page, changed)
    const list = mergeById(accepted.latest, accepted.rows)
    return { rows, holes: gaps.length > 0, page: { ...page, list, hasMore: gap ? page.hasMore : older.hasMore, gaps: openGaps(list, gaps) } }
  }

  /** The chats that stood in the lists and left them: there are no rights of theirs to look at. One that is back has some. */
  private gone = new Set<string>()
  /** The chat was taken from him, or he may see it but not its history, and no pane shows it (opened again it would show him
   *  none of it) or it shows only what the device kept, which the hub has not given him this time. */
  private closedToHim(channelId: string) {
    const channel = this.channel(channelId)
    if (this.shown.has(channelId) && !(channel && this.data.messages[channelId]?.kept)) return false
    return channel ? !givenBack(channel) : this.gone.has(channelId)
  }
  // What he had read stays while he is in the chat, and goes with it. A read under way keeps its page, empty, until it
  // ends. What he wrote and has not gone stands over a page still to be read (staleFrom), so opening the chat asks for it.
  private withoutHistory(value: ChannelMessages): ChannelMessages | undefined {
    const list = value.list.filter(unfinished), { loading, initialPending, initialFailed } = value
    if (loading || initialPending || initialFailed) return { list, hasMore: value.hasMore, loading, initialPending, initialFailed }
    return list.length ? { list, hasMore: true, loading, staleFrom: '0' } : undefined
  }
  /** A chat the hub refuses, with no word that access changed. The refusal takes nothing away: a hub can refuse in passing.
   *  The state is read anew and decides, once for each connection and access; not where it says already that he may not. */
  private askAccess(channelId: string) {
    const channel = this.channel(channelId)
    if (channel && !givenBack(channel)) return
    const asked = `${this.connection}:${this.data.accessVersion ?? 0}`
    if (this.data.pendingAccess || this.accessAsked.get(channelId) === asked) return
    this.accessAsked.set(channelId, asked)
    const answered = this.stateReadAfterNow()
    void this.loadState(true).catch(() => { if (!answered()) this.retryState() })
  }
  private accessAsked = new Map<string, string>()
  /** The right to read a chat's history can go while he is elsewhere, or be heard of late: each new state is asked. */
  private forgetHistory(channelId: string) {
    const page = this.data.messages[channelId], closed = this.closedToHim(channelId)
    if (closed) this.dropAbove(channelId)
    if (!page || !closed) return
    this.catchUpOver(channelId)
    // A pane that shows it says so and offers Retry, as one opened on it does.
    if (this.shown.has(channelId) && !page.loading) this.set({ messages: { ...this.data.messages, [channelId]: { list: page.list.filter(unfinished), hasMore: false, loading: false, initialFailed: true } } })
    else this.setMessages(channelId, page, false)
  }

  private leftAt = new Map<string, string>()
  /** He leaves a chat reading further up: the message at the top of his view. None: he was at the newest. */
  left(channelId: string, messageId?: string) {
    if (messageId) this.leftAt.set(channelId, messageId)
    else this.leftAt.delete(channelId)
  }
  /** How many of its newest rows a chat keeps that no view shows. */
  private hiddenRows(channelId: string, { list }: ChannelMessages) {
    const at = this.leftAt.get(channelId), from = at ? list.findIndex((m) => !snowflakeGt(at, m.id)) : -1
    const rows = from < 0 ? 0 : list.length - from + KEEP_ABOVE
    return rows > KEEP_LEFT ? KEEP_HIDDEN : Math.max(KEEP_HIDDEN, rows)
  }

  private setMessages(channelId: string, value: ChannelMessages, save = true) {
    if (this.closedToHim(channelId)) {
      const left = this.withoutHistory(value)
      if (left) value = left
      else {
        const { [channelId]: _closed, ...messages } = this.data.messages
        return this.set({ messages })
      }
    }
    // A page (including a failed read) may finish after the final pane closed.
    // Reopening removes the channel from hidden before it needs the older rows.
    if (!this.shown.has(channelId)) {
      const cut = this.hidden.has(channelId) ? lastHole(value) : undefined
      value = retained(value, this.hiddenRows(channelId, value), cut)
    }
    this.set({ messages: { ...this.data.messages, [channelId]: value } })
    // What an open chat shows, once whole, is kept on the device for the next time it opens.
    if (save) this.keepShown(channelId, value)
  }
  private keepShown(channelId: string, value: ChannelMessages, opened = false) {
    if (!this.data.pendingAccess && !value.loading && !value.initialFailed && !value.staleFrom && !value.filling && this.shown.has(channelId) && givenBack(this.channel(channelId))) (opened ? keepOpened : keepPage)(channelId, value.list, !value.hasMore && !value.gaps?.length)
  }

  // The owner's message shows as soon as they press Enter, as on Discord; the hub's copy
  // replaces it when it comes back (the reply to the send or its live event, whichever is first).
  // A voice note (`voice`: its recording here, its length and waveform) shows the same way.
  // `nonce`: a typed message on its way through the outbox (outbox.ts), which the hub's copy is matched by.
  // `attachments`: a message's files, already at the hub, shown in its row while it waits.
  sendLocal(channelId: string, content: string, replyTo?: Message, ping = true, flags?: number, delivery?: Delivery, voice?: Message['local_voice'], nonce?: string, attachments: Message['attachments'] = [], marks?: Message['voice_marks']) {
    const page = this.data.messages[channelId]
    if (!page) return undefined
    const now = (BigInt(hubNow()) - 1420070400000n) << 22n
    const tail = BigInt(page.list.at(-1)?.id ?? '0') + 1n
    const id = String(now > tail ? now : tail)
    const m = this.localRow(channelId, id, new Date(sentAt(nonce, voice?.duration_secs)).toISOString(), content, replyTo, ping, flags, delivery, voice, nonce, attachments, marks)
    if (!m) return undefined
    this.setMessages(channelId, { ...page, list: [...page.list, m], sent: id })
    return id
  }
  private localRow(channelId: string, id: string, timestamp: string, content: string, replyTo?: Message, ping = true, flags?: number, delivery?: Delivery, voice?: Message['local_voice'], nonce?: string, attachments: Message['attachments'] = [], marks?: Message['voice_marks']) {
    const page = this.data.messages[channelId], state = this.data.state
    // The owner's name and picture come from their own last message here, else the user list.
    const me = state && (page?.list.findLast((m) => m.author.id === state.me.id && !m.local)?.author ?? state.users.find((u) => u.id === state.me.id))
    if (!me) return undefined
    return withDelivery({ id, channel_id: channelId, author: me, content, timestamp, edited_timestamp: null, type: replyTo ? 19 : 0, attachments, embeds: [], mentions: replyTo && ping && replyTo.author.id !== me.id ? [replyTo.author] : [], ...((flags || voice) && { flags: (flags ?? 0) | (voice ? IS_VOICE : 0) }), ...(replyTo && { message_reference: { message_id: replyTo.id, channel_id: channelId } }), local: true, ...(voice && { local_voice: voice }), ...(marks && { voice_marks: marks }), ...(nonce && { nonce }) } as Message, delivery)
  }

  // Who sends (outbox.ts for typed messages, voice-outbox.ts for voice notes) says what still waits
  // to go in a chat, and hears that the hub has one.
  senders: Array<{
    waitingIn: (channelId: string) => Array<{ nonce: string; content: string; flags?: number; reply?: { id: string; ping: boolean }; delivery?: Delivery; attachments?: Message['attachments']; voice?: Message['local_voice']; voice_marks?: Message['voice_marks']; failed?: string; final?: boolean; waiting?: boolean }>
    // false: the local row under this nonce is a different send of the sender's (the slot was
    // reused, as after a handoff). The row stays and the hub's copy shows beside it.
    arrived: (nonce: string, m: Message) => boolean | void
  }> = []

  /** The hub took the message the outbox sent with this nonce: its copy takes the sending row's place. */
  confirmNonce(m: Message, nonce: string) {
    const row = this.data.messages[m.channel_id]?.list.find((r) => r.local && r.nonce === nonce)
    if (row) return this.confirmSent(m, row.id)
    const page = this.data.messages[m.channel_id]
    if (page && !page.list.some((r) => r.id === m.id)) this.receiveMessage(m, true)
  }

  /** A send the hub refused (`reason`), or sent again (null): its row stays, marked failed or sending. */
  failNonce(channelId: string, nonce: string, reason: string | null, final = false) {
    const page = this.data.messages[channelId]
    if (!page?.list.some((r) => r.local && r.nonce === nonce)) return
    this.setMessages(channelId, { ...page, list: page.list.map((r) => (r.local && r.nonce === nonce ? { ...r, local_failed: reason ?? undefined, local_final: (reason !== null && final) || undefined } : r)) })
  }

  /** A row kept on this device that the hub has not been reached for: it says it is waiting, or (false) is on its way again. */
  waitNonce(channelId: string, nonce: string, waiting: boolean) {
    const page = this.data.messages[channelId]
    if (!page?.list.some((r) => r.local && r.nonce === nonce && Boolean(r.local_waiting) !== waiting)) return
    this.setMessages(channelId, { ...page, list: page.list.map((r) => (r.local && r.nonce === nonce ? { ...r, local_waiting: waiting || undefined } : r)) })
  }

  /** A send the hub refused: its row goes. */
  // `own`: which local row is the sender's. After a handoff another owner's
  // row can share the channel and nonce, and only the sender can tell them apart.
  dropNonce(channelId: string, nonce: string, own: (r: Message) => boolean = () => true) {
    const row = this.data.messages[channelId]?.list.find((r) => r.local && r.nonce === nonce && own(r))
    if (row) this.dropLocal(channelId, row.id)
  }

  // After a reload the messages still waiting to go show again, sending, under what the hub has;
  // a sender calls it too when one of its own starts to wait in a chat that is loaded.
  showWaiting(channelId: string) {
    for (const o of this.senders.flatMap((s) => s.waitingIn(channelId))) this.showNonce(channelId, o)
  }

  /** One message on its way, shown as its row unless a row has its nonce already. */
  showNonce(channelId: string, o: ReturnType<Store['senders'][number]['waitingIn']>[number]) {
    const page = this.data.messages[channelId]
    const viewer = this.data.state?.me.id
    if (!page || page.list.some(r => r.nonce === o.nonce && r.channel_id === channelId && r.author.id === viewer &&
      !r.private_reply && spoken(r) === spoken(o))) return
    const replied = o.reply ? page.list.find((r) => r.id === o.reply!.id) : undefined
    this.sendLocal(channelId, o.content, replied, o.reply?.ping ?? true, o.flags, o.delivery, o.voice, o.nonce, o.attachments, o.voice_marks)
    this.inTurn(channelId, o.nonce)
    if (o.failed) this.failNonce(channelId, o.nonce, o.failed, o.final)
    if (o.waiting) this.waitNonce(channelId, o.nonce, true)
  }

  // Each sender keeps its own list and is read at its own moment after a start (typed messages at once, voice notes
  // later). What waits stands in the order he sent it: a row put back above later ones takes the first one's place.
  private inTurn(channelId: string, nonce: string) {
    const page = this.data.messages[channelId]
    const later = page?.list.filter((r) => r.local && r.nonce && snowflakeGt(r.nonce, nonce)) ?? []
    const row = page?.list.find((r) => r.local && r.nonce === nonce)
    if (!page || !row || !later.length || !snowflakeGt(row.id, later[0]!.id)) return
    const rows = [row, ...later], places = rows.map((r) => r.id).sort((a, b) => (snowflakeGt(a, b) ? 1 : -1))
    const at = new Map(rows.map((r, i) => [places[i]!, { ...r, id: places[i]! }]))
    this.setMessages(channelId, { ...page, list: page.list.map((r) => at.get(r.id) ?? r) })
  }

  /** The sender's row under this nonce (`own`), drawn again in its place from what it keeps now:
   *  another window changed the send. Shown as new if this window had no row for it. */
  redrawNonce(channelId: string, o: ReturnType<Store['senders'][number]['waitingIn']>[number], own: (r: Message) => boolean) {
    const page = this.data.messages[channelId]
    const row = page?.list.find((r) => r.local && r.nonce === o.nonce && own(r))
    if (!page || !row) return this.showNonce(channelId, o)
    const replied = o.reply ? page.list.find((r) => r.id === o.reply!.id) : undefined
    const m = this.localRow(channelId, row.id, row.timestamp, o.content, replied, o.reply?.ping ?? true, o.flags, o.delivery, o.voice, o.nonce, o.attachments, o.voice_marks)
    if (!m) return
    this.setMessages(channelId, { ...page, list: page.list.map((r) => (r === row ? { ...m, ...(o.failed !== undefined && { local_failed: o.failed, local_final: o.final || undefined }), ...(o.waiting && { local_waiting: true }) } : r)) })
  }

  /** A voice note's row shown before its recording was kept: its recording, length and waveform now. */
  voiceNonce(channelId: string, nonce: string, voice: NonNullable<Message['local_voice']>) {
    const page = this.data.messages[channelId]
    if (!page?.list.some((r) => r.local && r.nonce === nonce)) return
    this.setMessages(channelId, { ...page, list: page.list.map((r) => (r.local && r.nonce === nonce ? { ...r, local_voice: voice } : r)) })
  }

  dropLocal(channelId: string, id: string) {
    const page = this.data.messages[channelId]
    if (page?.list.some((m) => m.id === id && m.local)) this.setMessages(channelId, { ...page, list: page.list.filter((m) => m.id !== id) })
  }

  // The POST and gateway acknowledge the same row in either order. A late
  // HTTP receipt must never overwrite a newer edit or create a second row.
  confirmSent(m: Message, local?: string) {
    if (local) {
      takesPlace(local, m.id)
      this.dropLocal(m.channel_id, local)
    }
    const page = this.data.messages[m.channel_id]
    if (page && !page.list.some(row => row.id === m.id)) this.receiveMessage(m, true)
    else if (m.inbox && m.author.id === this.data.state?.me.id) this.delivery(m)
    // A send that showed no row of its own until now (a file, a voice note) is still the
    // person's own: the chat takes them to it as it does for text, whichever of the reply
    // and the live event came first.
    const now = this.data.messages[m.channel_id]
    if (!local && now?.list.some((row) => row.id === m.id)) this.setMessages(m.channel_id, { ...now, sent: m.id })
  }

  private receiveMessage(m: Message, sent = false) {
    const page = this.data.messages[m.channel_id]
    if (!page) return
    // The hub's copy of a message shown locally takes its place. A copy that is already here
    // (its live event after the reply to the send) is not the copy of a later message with the
    // same words.
    // A strictly newer id cannot already be in this ordered list. Keep the full
    // reconciliation below for a delayed event, an edit or a local send's receipt.
    const append = snowflakeGt(m.id, page.list.at(-1)?.id)
    const known = append ? undefined : page.list.find((row) => row.id === m.id)
    const prior = known ?? page.waiting?.find(row => row.id === m.id)
    if (prior && laterEdit(prior, m)) return
    m = this.receipts.row(this.data.state?.me.id, m, prior)
    if (!unfinished(m) && !m.private_reply && !m.board_carrier) this.historyChanged(m.channel_id, m.id, m)
    // An HTTP confirmation has already removed its own local row. Only the nonce says which one this is:
    // the same words, files and reply can be another send.
    let local = !known && !sent && m.nonce && m.author.id === this.data.state?.me.id ? page.list.find(row => row.local && row.nonce === m.nonce) : undefined
    // It would be a page for him to find when he opens the chat again.
    if (!local && this.closedToHim(m.channel_id)) return
    // Back from a sleep, other people's messages wait for the newest page: shown now, one
    // would stand right under what was loaded, as if nothing had been missed in between.
    // For a bounded time: once the catch-up is overdue they are shown, behind a gap.
    if (page.staleFrom && !page.overdue && !known && !local && !sent) {
      this.setMessages(m.channel_id, { ...page, waiting: mergeById(page.waiting ?? [], [m]) })
      return this.holdBack(m.channel_id)
    }
    if (local && local.nonce) {
      const nonce = local.nonce
      if (this.senders.map(sender => sender.arrived(nonce, m)).includes(false)) local = undefined
    }
    if (local) takesPlace(local.id, m.id)
    // In one step with the row it replaces: that one grows, it does not go and come back.
    const old = m.replaces && page.list.some((row) => row.id === m.replaces && row.author.id === m.author.id)
    const merged = append && !local && !old ? [...page.list, m] : mergeById(local || old ? page.list.filter((row) => row !== local && row.id !== m.replaces) : page.list, [m])
    this.setMessages(m.channel_id, { ...page, list: merged, ...(page.staleFrom ? page.overdue && { gaps: hole(page.staleFrom, merged, page.gaps) } : append && { through: m.id }) })
  }

  dismissPrivateReply(channelId: string, id: string) {
    const here = this.data.privateReplies[channelId]
    if (here?.some((m) => m.id === id)) this.set({ privateReplies: { ...this.data.privateReplies, [channelId]: here.filter((m) => m.id !== id) } })
  }

  // Marks the hub itself has said.
  private markTold = new Set<string>()

  // Discord's Mark Unread: read up to just before the message, here and on every device.
  markUnread(channelId: string, messageId: string) {
    this.markTold.delete(channelId)
    // It stays unread while he has it before him. One he marks from a list is read as any other when he opens it.
    const was = this.data.held[channelId]
    const hold = (at = messageId) => {
      if (this.readers.get(channelId)?.open()) this.set({ held: { ...this.data.held, [channelId]: at } })
      else this.release(channelId)
    }
    this.moveRead(channelId, String(BigInt(messageId) - 1n), 'Not marked as unread.', () => hold(), () => { if (this.data.held[channelId] === messageId) was ? hold(was) : this.release(channelId) })
  }

  // A read position put back where it was (Undo on the Mentions page), here and on every device;
  // unlike Mark Unread it does not hold the chat. No position: nothing in it read.
  restoreSeen(channelId: string, messageId: string | undefined) {
    this.moveRead(channelId, messageId, 'It was not undone.')
  }

  // Shown at once, and back where it was when the hub refuses it: else the chat says here that something is new and
  // nowhere else.
  private moveRead(channelId: string, to: string | undefined, notDone: string, shown?: () => void, back?: () => void) {
    this.moveReads([{ id: channelId, to }], notDone, shown, back)
  }
  // `mentions`: what each counts there, where that is known; else it is counted.
  private moveReads(rows: Array<{ id: string; to: string | undefined; mentions?: number }>, notDone: string, shown?: () => void, back?: () => void) {
    const viewer = this.viewerGuard(), ids = rows.map((r) => r.id)
    const moves = rows.map(({ id, to, mentions }) => ({ id, to, at: to ?? '0', was: this.data.seen[id], untold: id in this.pending, mentions, counted: this.data.mentions[id] ?? 0 }))
    const put = (each: Array<{ id: string; to: string | undefined; mentions?: number }>) => {
      const seen = { ...this.data.seen }, counts = { ...this.data.mentions }
      for (const { id, to, mentions } of each) {
        if (to) seen[id] = to
        else delete seen[id]
        if (mentions) counts[id] = mentions
        else if (mentions === 0) delete counts[id]
      }
      this.setRead(each.map((e) => e.id), seen, counts)
    }
    this.cancelReads(ids)
    // In place of any read of these still on its way.
    const changes = new Map(moves.map(({ id, at }) => [id, this.reads.make(id, (seen) => ({ ...seen, [id]: at }), true)]))
    for (const id of ids) delete this.unsentRead[id]
    put(moves)
    shown?.()
    // The mentions from there on are unread again: counted at once where the messages are loaded.
    for (const m of moves) if (m.mentions === undefined) this.countMentions(m.id, m.at)
    const mine = () => moves.filter((m) => this.reads.has(m.id, changes.get(m.id)!))
    const tell = async () => {
      // PUT /client/read takes 5000 of them.
      for (let i = 0; i < moves.length; i += 5000) await api.markUnread(Object.fromEntries(moves.slice(i, i + 5000).map((m) => [m.id, String(BigInt(m.at) + 1n)])), this.receiptOwner)
    }
    // A read that is on its way now could come after this one, and stand.
    void orNotDone(this.sending.size ? Promise.all(this.sending).then(tell) : tell(), notDone).then(
      () => {
        for (const m of mine()) {
          this.reads.taken(m.id, changes.get(m.id)!)
          if (m.mentions === undefined) this.askMentions(m.id, m.at, true)
        }
      },
      (error) => {
        // Read, marked or given to somebody else meanwhile: that stands.
        const left = mine()
        for (const m of left) this.reads.drop(m.id, changes.get(m.id))
        if (!left.length || !viewer()) return
        put(left.map((m) => ({ id: m.id, to: m.was, ...(m.mentions !== undefined && { mentions: m.counted }) })))
        back?.()
        // The hub was still to hear of that read, and this change took its place.
        const untold = left.flatMap(({ id, was, untold }): [string, string][] => (untold && was ? [[id, was]] : []))
        if (untold.length === 1) this.queueRead(...untold[0]!)
        else if (untold.length) this.queueBulk(untold)
        if (untold.length) this.flushReads()
        for (const m of left) if (m.mentions === undefined && !this.countMentions(m.id, m.was ?? '0')) this.askMentions(m.id, m.was ?? '0')
        this.failed(error)
      },
    )
  }

  /** Unread mentions he dismissed (or took back, `by` above zero) in a chat: its count follows at once. */
  shiftMentions(channelId: string, by: number) {
    this.setMentions(channelId, Math.max(0, (this.data.mentions[channelId] ?? 0) + by))
  }

  // How often the count of a chat was moved: one mention more and one less leave the number as it was.
  private stepped = new Map<string, number>()
  private countSteps(channelId: string) { return `${this.snapshots}:${this.stepped.get(channelId) ?? 0}` }

  private setMentions(channelId: string, count: number) {
    this.stepped.set(channelId, (this.stepped.get(channelId) ?? 0) + 1)
    if ((this.data.mentions[channelId] ?? 0) === count) return
    const { [channelId]: _, ...rest } = this.data.mentions
    this.set({ mentions: count ? { ...rest, [channelId]: count } : rest })
  }

  // The unread mentions of a channel whose read position moved back to `after`, from its loaded
  // messages. Only when those hold everything after it: none older still to load, no gap on the
  // way, the newest in. Says whether it could count.
  private countMentions(channelId: string, after: string) {
    const me = this.data.state?.me.id, page = this.data.messages[channelId]
    if (!me || !page || page.staleFrom || page.loading) return false
    const rows = page.list.filter((m) => m.channel_id === channelId && !m.local)
    const reachesBack = !page.hasMore || rows.some((m) => !snowflakeGt(m.id, after))
    const reachesEnd = !snowflakeGt(this.last(channelId), rows.at(-1)?.id)
    if (!reachesBack || !reachesEnd || page.gaps?.some((g) => snowflakeGt(g.before, after))) return false
    this.setMentions(channelId, rows.filter((m) => snowflakeGt(m.id, after) && raises(m, this.data.state)).length)
    return true
  }

  // The same count from the hub, once it has the new position: its unread mentions here.
  private asking = new Map<string, { after: string }>()
  /** Chats read in part, until the hub has the read and can say what is left. */
  private recount = new Set<string>()
  private askMentions(channelId: string, after: string, changed = false) {
    if (!changed && this.asking.get(channelId)?.after === after) return
    const steps = this.countSteps(channelId)
    const grant = this.data.accessVersion
    const read = { after }
    this.asking.set(channelId, read)
    void api.inbox({ channelId }).then(
      ({ mentions, counted }) => {
        if (this.asking.get(channelId) !== read) return
        this.asking.delete(channelId)
        // Not if the position moved again meanwhile: that move counted for itself.
        if ((this.data.seen[channelId] ?? '0') !== after) return
        // Nor what was asked on other rights, or before a chat was deleted, any chat: asked again, as no new state comes for that.
        if (grant !== this.data.accessVersion) return this.channel(channelId) && this.askMentions(channelId, after)
        // What it counts moved while the answer was on its way, which can be from before that: also where the number is the same.
        if (steps !== this.countSteps(channelId)) return this.askMentions(channelId, after)
        // A hub from before direct chats counted says only which mentions are unread.
        const unread = counted ?? mentions.filter((m) => !m.read).map((m) => m.message.id)
        this.setMentions(channelId, unread.length)
        // One of them may still be on its way over the event line: it is in this count.
        this.justCounted = new Set([...this.justCounted, ...unread])
      },
      () => { if (this.asking.get(channelId) === read) this.asking.delete(channelId) },
    )
  }

  // An unread message that mentions him went, or an edit put his name in one or took it out: no new message says so,
  // and the count of a page opened now is another. Only the hub knows which are dismissed, so the count is its own.
  // A state or a count on its way can be from before it: then it is looked at again after that one. `came`: also where none is known.
  private mentionsChanged(channelId: string, came = false) {
    if (this.stateLoads.size) this.duringStateLoad('MENTIONS_CHANGED', { channel_id: channelId, came })
    if (came || this.data.mentions[channelId] || this.asking.has(channelId)) this.askMentions(channelId, this.data.seen[channelId] ?? '0', true)
  }

  // Whether an unread message named him, as last seen: a long answer edited as it grows asks nothing more.
  private naming = new Map<string, boolean>()
  private named(m: Message, edited: boolean) {
    const me = this.data.state?.me.id
    if (!me || !m.author || typeof m.content !== 'string') return
    const now = raises(m, this.data.state), before = this.naming.get(m.id)
    this.naming.set(m.id, now)
    if (this.naming.size > 500) this.naming.delete(this.naming.keys().next().value!)
    // One he has read is noted all the same: it can be marked unread.
    if (edited && now !== before && snowflakeGt(m.id, this.data.seen[m.channel_id])) this.mentionsChanged(m.channel_id, now)
  }

  // Long history scrolled back through costs memory in every view of it: a channel
  // nobody shows keeps only its newest messages, and loads older ones again on scroll.
  private shown = new Map<string, Set<BeforePrepend>>()
  private hidden = new Set<string>()

  // A page can come from another pane, a jump or a Workspace file lookup.
  // Every open view gets to hold its own place before the shared rows change.
  private async beforePrepend(channelId: string, epoch: number, gap?: Gap) {
    // A different pane may start moving while the first one settles.
    while (epoch === this.accountEpoch) {
      const panes = this.shown.get(channelId)
      if (!panes) return
      const moving = [...panes].map(ready => ready(gap)).filter(Boolean)
      if (!moving.length) return
      await Promise.all(moving)
    }
  }

  /** The newest page of a chat he may open next (next-chats.ts), and the stretch round the message he read last in it
   *  where that lies further up: opened, it begins there. In memory it counts as one he has closed. Settles once the page
   *  is there; what it returns, once the stretch is too. */
  async chatAhead(channelId: string) {
    if (!this.data.online || this.data.pendingAccess || !this.channel(channelId) || this.shown.has(channelId)) return
    readsAhead(channelId)
    // One that could not be read counts as closed too: a kept page that stands there goes with the others.
    await this.loadMessages(channelId).catch(() => {})
    const page = this.data.messages[channelId], read = this.data.seen[channelId]
    if (this.shown.has(channelId) || !page) return
    this.rememberClosed(channelId)
    if (!read || page.loading || page.staleFrom || !firstPageIn(page) || reaches(page, read)) return
    this.windowAhead(channelId, read)
    const spare = [...this.ahead.keys()].filter((id) => !this.shown.has(id))
    for (const id of spare.slice(0, -KEEP_AHEAD)) this.dropAhead(id)
    return { stretch: this.ahead.get(channelId)?.both.then(() => {}, () => {}) }
  }

  // Bound closed histories by recency of use, not by the arrival of new messages.
  // Only evict a page we can load again. In particular, never discard an unfinished send.
  private rememberClosed(channelId: string) {
    this.hidden.add(channelId)
    if (this.hidden.size <= KEEP_CHATS) return
    const messages = { ...this.data.messages }
    const privateReplies = { ...this.data.privateReplies }
    for (const id of this.hidden) {
      const page = messages[id]
      if (page && (page.loading || page.filling || page.waiting?.length || page.list.some(unfinished))) continue
      this.hidden.delete(id)
      delete messages[id]
      delete privateReplies[id]
      if (this.hidden.size <= KEEP_CHATS) break
    }
    this.set({ messages, privateReplies })
  }
  // Chats whose reader is at the newest message with the window in front. A message there is
  // read in the same update that adds it, so nothing (the sidebar above all) draws it as
  // unread for a moment and then as read again.
  // `open`: it is before him, not a phone's chat behind its channel list.
  private readers = new Map<string, Reader>()
  follow(channelId: string, reader: Reader) {
    this.readers.set(channelId, reader)
    return () => { if (this.readers.get(channelId) === reader) this.readers.delete(channelId) }
  }
  /** He sees what comes there now. */
  sees = (channelId: string) => Boolean(this.readers.get(channelId)?.atEnd())
  show(channelId: string, beforePrepend?: BeforePrepend) {
    opens(channelId)
    readsForHim(channelId)
    this.hidden.delete(channelId)
    const ready: BeforePrepend = gap => beforePrepend?.(gap)
    const panes = this.shown.get(channelId) ?? new Set<BeforePrepend>()
    panes.add(ready)
    this.shown.set(channelId, panes)
    // One that was read ahead is whole as he opens it: nothing changes in it that would have it kept.
    const page = this.data.messages[channelId]
    if (page && panes.size === 1) this.keepShown(channelId, page, true)
    return () => {
      if (!panes.delete(ready) || panes.size) return
      this.shown.delete(channelId)
      this.cancelEarlier(channelId)
      this.dropAbove(channelId)
      // Gaps belong to the view that slept: opening the channel again starts from the newest.
      const current = this.data.messages[channelId]
      if (current) {
        const closed = retained(current, this.hiddenRows(channelId, current), lastHole(current))
        if (closed !== current) this.setMessages(channelId, closed)
      }
      this.catchUpOver(channelId)
      this.rememberClosed(channelId)
      // Not at once: a pane that is only drawn anew (Split View) shows it again in the same breath.
      queueMicrotask(() => this.forgetHistory(channelId))
    }
  }

  // Jump to present: the list becomes what it keeps at the newest message, the stretch after its
  // last gap and at most KEEP_AT_BOTTOM of it, as Discord's jump loads its newest page in place of
  // the one shown. Not when that stretch still holds `from`, the message at the top of the view:
  // the list runs on from there to the newest with nothing missing, and the view glides down it.
  // Returns whether the list was cut.
  toPresent(channelId: string, from: string | undefined) {
    const current = this.data.messages[channelId]
    if (!current?.list.length) return false
    const cut = current.gaps?.at(-1)?.before
    const list = (cut ? current.list.filter((m) => !snowflakeGt(cut, m.id)) : current.list).slice(-KEEP_AT_BOTTOM)
    if (list.length === current.list.length || (from && !snowflakeGt(list[0]!.id, from))) return false
    this.setMessages(channelId, { ...current, list, hasMore: true, gaps: undefined })
    return true
  }

  trimMessages(channelId: string, keep: number) {
    const current = this.data.messages[channelId]
    if (!current) return
    const trimmed = retained(current, keep)
    if (trimmed !== current) this.setMessages(channelId, trimmed)
  }

  setCounted(channelId: string, after: string, through: string, count: number) {
    this.set({ counted: { ...this.data.counted, [channelId]: { after, through, count } } })
  }
  async countNew(channelId: string, after: string) {
    const through = this.last(channelId), epoch = this.accountEpoch
    const { count } = await api.newSince(channelId, after)
    if (through && count !== undefined && epoch === this.accountEpoch) this.setCounted(channelId, after, through, count)
  }

  // Leaving a channel marked unread lets reading it count again.
  release(channelId: string) {
    if (!(channelId in this.data.held)) return
    const { [channelId]: _, ...held } = this.data.held
    this.set({ held })
  }

  private setSeen(channelId: string, messageId: string | null) {
    const seen = { ...this.data.seen }
    if (messageId) seen[channelId] = messageId
    else delete seen[channelId]
    this.setRead([channelId], seen)
  }

  // The offline copy of what was read (the hub has the reads themselves): written when the state
  // loads, at most every five minutes after a read, and as the page is hidden. The map holds
  // every chat ever read (85 KB on a hub of 900 threads): written at each read, every message
  // arriving in the chat being read cost a whole rewrite, 13 ms in a background app, and megabytes
  // an hour in WebKit's storage file. Never written back after sign-out emptied the storage.
  private seenTimer: ReturnType<typeof setTimeout> | null = null
  private keepSeen() {
    this.seenTimer ??= setTimeout(this.saveSeen, 300_000)
  }
  saveSeen = () => {
    // On hide the page can go away before the batch is due. The local
    // copy alone would lose to the hub's older position on reopening.
    this.flushReads()
    if (!this.seenTimer) return
    clearTimeout(this.seenTimer)
    this.seenTimer = null
    try {
      if (localStorage.getItem(`seen:${this.receiptOwner}`) !== null) this.writeSeen(this.receiptOwner)
    } catch {
      // Storage full or unavailable: the hub has the reads.
    }
  }
  // A number for each chat of the hub: hundreds of kilobytes, so not again where it says the same, as after most returns.
  private seenKept: { owner: string; seen: Record<string, string> } | undefined
  private writeSeen(owner: string) {
    const { seen } = this.data, had = this.seenKept?.owner === owner ? this.seenKept.seen : undefined
    try {
      const key = `seen:${owner}`
      if (had && localStorage.getItem(key) !== null && keepSame(had, seen) === had) return
      localStorage.setItem(key, JSON.stringify(seen))
      this.seenKept = { owner, seen }
    } catch { /* Storage full or unavailable: the hub still holds its copy. */ }
  }

  // The view reached the end of the list by itself, with this message its newest: a chat he marked
  // unread stays so. He has read what is known to be whole, no further: while the newest page is
  // still to come (staleFrom), messages may be missing after what was loaded.
  reached(channelId: string, messageId: string) {
    const page = this.data.messages[channelId]
    if (channelId in this.data.held || page?.initialPending || page?.initialFailed) return
    const { staleFrom, through } = page ?? {}
    this.markSeen(channelId, staleFrom ? (snowflakeGt(messageId, staleFrom) ? staleFrom : messageId)
      : snowflakeGt(through, messageId) ? through : messageId)
  }

  // He came to this message and has read all that was new up to it; what came after it stays new.
  readTo(channelId: string, messageId: string) {
    const page = this.data.messages[channelId]
    if (!(channelId in this.data.held) && !page?.initialPending && !page?.initialFailed) this.markSeen(channelId, messageId)
  }

  // He chose to have it read: that also ends a Mark Unread, in the open chat too.
  markSeen(channelId: string, messageId?: string) {
    const last = messageId ?? this.last(channelId)
    if (!last || !snowflakeGt(last, this.data.seen[channelId])) return
    const seen = { ...this.data.seen, [channelId]: last }
    // The mention counts stay the same object unless this chat had some: every view of them
    // (the sidebar among them) would be drawn again for nothing.
    const { [channelId]: had, ...mentions } = this.data.mentions
    // Read up to a message with newer ones after it: what those hold for him stays on the badge. Counted here where they are
    // all here, else by the hub once it has this read.
    const part = Boolean(had && snowflakeGt(this.last(channelId), last)), cleared = had && !part
    this.setRead([channelId], seen, cleared ? mentions : undefined)
    this.release(channelId)
    if (part) {
      this.countMentions(channelId, last)
      this.recount.add(channelId)
    }
    // A quick pass through threads costs one request. If a badge went away,
    // send that batch this turn, while the view is still alive. A bulk
    // mark-read finishes adding all its channels before the first flush.
    this.queueRead(channelId, last)
    window.clearTimeout(this.readTimer)
    if (had) queueMicrotask(this.flushReads)
    else this.readTimer = window.setTimeout(this.flushReads, 400)
  }

  private queueBulk(entries: [string, string][]) {
    // Each operation owns its own packs. Individual cancellations never rewrite siblings.
    for (let start = 0; start < entries.length; start += 250) {
      const rows: Record<string, Receipt> = {}
      for (const [id, at] of entries.slice(start, start + 250)) rows[id] = { at, base: this.remote[id] }
      let key: string | undefined
      try {
        key = `pendingReads:${this.receiptOwner}:bulk:${crypto.getRandomValues(new Uint32Array(4)).join('.')}`
        localStorage.setItem(key, JSON.stringify(rows))
      } catch { key = undefined }
      for (const [id, read] of Object.entries(rows)) {
        if (key) {
          read.key = key
          read.member = `${key}/${id}`
          if (this.pending[id]) this.forgetRead(this.pending[id]!)
        }
        this.pending[id] = read
        this.trackRead(id, read)
      }
    }
  }

  private queueRead(id: string, at: string) {
    const prior = this.pending[id]
    const read: Receipt = { at, base: this.remote[id] }
    try {
      const key = `pendingReads:${this.receiptOwner}:${id}:${crypto.getRandomValues(new Uint32Array(4)).join('.')}`
      localStorage.setItem(key, JSON.stringify(read))
      read.key = key
      if (prior) this.forgetRead(prior)
    } catch { /* in-memory delivery still works */ }
    this.pending[id] = read
    this.trackRead(id, read)
  }

  private trackRead(id: string, read: Receipt) {
    this.readChanges.set(read, this.reads.make(id, seen => snowflakeGt(read.at, seen[id]) ? { ...seen, [id]: read.at } : seen, true))
    if (!this.delivering.has(read)) this.unsentRead[id] = read
  }

  private flushReads = () => {
    if (this.readTimer !== undefined) window.clearTimeout(this.readTimer)
    this.readTimer = undefined
    const queued = Object.entries(this.unsentRead)
    if (!queued.length) return
    const keys = queued.length > 1 ? this.storageKeys() : undefined
    const entries = queued.filter(([id, read]) => {
      if (!this.channel(id)) return false
      if (this.currentRead(read, keys)) return true
      this.cancelRead(id)
      return false
    })
    this.unsentRead = {}
    // PUT /client/read accepts only the first 5000 entries, even on success.
    for (let i = 0; i < entries.length; i += 5000) this.sendReads(entries.slice(i, i + 5000))
  }

  private sendReads(batch: [string, Receipt][]) {
    const owner = this.receiptOwner
    const pending = this.pending
    for (const [, read] of batch) this.delivering.add(read)
    // Keep a navigating page's request alive. A bulk read can exceed the
    // browser's 64 KiB limit (two ids of up to 20 digits per entry).
    const finish = (ok: boolean) => {
        const keys = batch.length > 1 || batch[0]?.[1].member ? this.storageKeys() : undefined
        const confirmed = new Map<string, Set<string>>()
        for (const [id, read] of batch) {
          this.delivering.delete(read)
          if (ok && this.recount.delete(id)) this.askMentions(id, this.data.seen[id] ?? read.at)
          if (pending[id] !== read) continue
          if (!ok && !this.echoed.has(read)) {
            if (pending === this.pending && this.reads.has(id, this.readChanges.get(read)!)) this.unsentRead[id] = read
            continue
          }
          if (pending === this.pending && !this.channel(id)) {
            this.reads.drop(id, this.readChanges.get(read))
            continue
          }
          delete pending[id]
          if (!this.currentRead(read, keys)) {
            if (pending === this.pending) this.reads.drop(id, this.readChanges.get(read))
            continue
          }
          if (read.member && read.key) {
            const ids = confirmed.get(read.key) ?? new Set<string>()
            ids.add(id)
            confirmed.set(read.key, ids)
          } else this.forgetRead(read)
          if (pending === this.pending) {
            if (snowflakeGt(read.at, this.remote[id])) this.remote[id] = read.at
            this.reads.taken(id, this.readChanges.get(read)!)
          }
        }
        for (const [key, ids] of confirmed) {
          try {
            const all = Object.keys(JSON.parse(localStorage.getItem(key) ?? '{}'))
            if (all.every(id => ids.has(id) || keys?.has(`${key}/${id}`))) {
              localStorage.removeItem(key)
              for (const id of all) if (keys?.has(`${key}/${id}`)) localStorage.removeItem(`${key}/${id}`)
            } else for (const id of ids) localStorage.setItem(`${key}/${id}`, '1')
          } catch { /* retry unconfirmed records on reload */ }
        }
    }
    const sent: Promise<unknown> = api.markRead(Object.fromEntries(batch.map(([id, read]) => [id, read.at])), batch.length <= 1024, owner).then(() => finish(true), () => finish(false)).finally(() => this.sending.delete(sent))
    this.sending.add(sent)
  }
  private sending = new Set<Promise<unknown>>()

  // `listed`: what was on the page when he chose it. Each chat is read only as far as it was then
  // (`upTo`); a chat with newer messages stays unread, and of its mentions only those counted
  // since (the count less `mentions`, what it was then) are left on its badge.
  // Answers how many it read, and the way to put back exactly those; nothing where none was unread.
  markAllSeen(channelIds: string[], listed?: ListedChats): { chats: number; undo: () => boolean } | undefined {
    const back: Array<{ id: string; at: string; was: string | undefined; mentions: number; held: string | undefined }> = []
    const seen = { ...this.data.seen }, mentions = { ...this.data.mentions }
    const entries: [string, string][] = []
    let cleared = false
    for (const id of channelIds) {
      const last = listed ? listed.upTo[id] : this.last(id)
      if (!last || !snowflakeGt(last, seen[id]) || !this.channel(id)) continue
      const row = { id, at: last, was: seen[id], mentions: 0, held: this.data.held[id] }
      back.push(row)
      seen[id] = last
      entries.push([id, last])
      if (mentions[id]) {
        const left = listed && last !== this.last(id) ? mentions[id] - (listed.mentions[id] ?? 0) : 0
        row.mentions = mentions[id] - Math.max(0, left)
        if (left > 0) mentions[id] = left
        else delete mentions[id]
        cleared = true
      }
    }
    if (!entries.length) return
    this.queueBulk(entries)
    this.setRead(entries.map(([id]) => id), seen, cleared ? mentions : undefined)
    for (const [id] of entries) this.release(id)
    window.clearTimeout(this.readTimer)
    if (cleared) queueMicrotask(this.flushReads)
    else this.readTimer = window.setTimeout(this.flushReads, 400)
    const viewer = this.viewerGuard()
    return { chats: entries.length, undo: () => {
      if (!viewer()) return false
      // One he has read on in since, or that is gone, stays as it is; what came in since is counted there already.
      const still = back.filter((b) => this.channel(b.id) && this.data.seen[b.id] === b.at)
      if (!still.length) return false
      this.moveReads(still.map((b) => ({ id: b.id, to: b.was, mentions: (this.data.mentions[b.id] ?? 0) + b.mentions })), 'It was not undone.', () => {
        const held = still.filter((b) => b.held && this.readers.get(b.id)?.open())
        if (held.length) this.set({ held: { ...this.data.held, ...Object.fromEntries(held.map((b) => [b.id, b.held!])) } })
      })
      return true
    } }
  }

  // By the row it was pressed on, the way back of its last Mark As Read.
  private readHere = new Map<string, { last: string | undefined; undo: () => boolean }>()
  /** Mark Unread of a row: what Mark As Read took there comes back as it was; else, or once more has been written there, it is
   *  unread from its newest message on. */
  unreadAgain(id: string, last: string) {
    const read = this.readHere.get(id)
    this.readHere.delete(id)
    if (read?.last !== last || !read.undo()) this.markUnread(id, last)
  }

  /** Mark As Read of a server, a folder, a category or what he picked: what was unread is his list of things to do, so it can come
   *  back. One chat alone has Mark Unread in the same place for that. `row`: the one row it was pressed on, with its threads. */
  readAll(channelIds: string[], row?: string) {
    const read = this.markAllSeen(channelIds)
    if (!read) return
    if (row) this.readHere.set(row, { last: this.last(row), undo: read.undo })
    if (read.chats > 1) this.notice(chatsRead(read.chats), { label: 'Undo', run: read.undo })
  }

  /** How often this chat was taken from him since the page opened. */
  losses(id: string) { return this.taken.get(id) ?? 0 }
  private taken = new Map<string, number>()
  channel(id: string): Channel | undefined {
    const state = this.data.state
    return state ? (byId(state.channels, id) ?? byId(state.threads, id) ?? this.data.opened[id] ?? undefined) : undefined
  }

  // The chats listed before that the hub no longer lists him: they leave every list with the new
  // state, and a view open on one closes to its parent with a short notice, never left open on a
  // chat he cannot see nor turned into an "unavailable" page.
  private withdraw(before: HubState, after: HubState, checked: ReadonlySet<string>) {
    const listed = new Set<string>()
    for (const c of after.channels) listed.add(c.id)
    for (const c of after.threads) listed.add(c.id)
    const gone: Record<string, string | null> = {}
    let open = false
    for (const c of [...before.channels, ...before.threads]) {
      if (listed.has(c.id) || !(checked.has('*') || (c.guild_id !== undefined && checked.has(c.guild_id)))) continue
      gone[c.id] = c.parent_id && THREAD_TYPES.has(c.type) && listed.has(c.parent_id) ? c.parent_id : null
      if (this.isOn(c.id)) open = true
    }
    if (Object.keys(gone).length) this.leave(gone, isGuest(after) || !open)
  }
  /** It is open before him: its messages, or a forum or a voice channel, which have none. */
  private isOn(id: string) { return this.shown.has(id) || (typeof location !== 'undefined' && /^#\/c\/(\d+)/.exec(location.hash)?.[1] === id) }
  private leave(gone: Record<string, string | null>, quietly: boolean) {
    this.set({ withdrawn: gone })
    if (!quietly) this.fail('That conversation is no longer available to you.')
  }

  /** The message box for what he wrote in a chat that is gone: that of the chat he is taken to from there, or of the first in
   *  its server he may write in. Where it is only taken from him, others read that channel than read the chat: then one with a
   *  `free` box, so that his words stand beside nothing he is about to send. Null while the hub has the chat, or does not say. */
  async boxAfter(id: string, free: (id: string) => boolean): Promise<{ id: string; /** What is there now: "Your message is". */ tell: (what: string) => void } | null> {
    const error = await api.channel(id).then(() => null, (e: unknown) => e)
    if (!(error instanceof ApiError) || error.status !== 404) return null
    const state = this.data.state, gone = (error.body as { deleted?: GoneChat } | undefined)?.deleted
    if (!state) return null
    const next = gone && this.chatAfter({ ...gone, id } as unknown as Channel), home = gone?.guild_id ?? state.guild.id
    const to = state.channels.filter((c) => c.type === 0 && canSend(c) && (gone || free(c.id)) && (c.guild_id ?? state.guild.id) === home)
      .sort((a, b) => Number(b.id === next) - Number(a.id === next) || (a.position ?? 0) - (b.position ?? 0))[0]
    if (!to) return null
    const what = gone ? `The ${THREAD_TYPES.has(gone.type) ? 'thread' : 'channel'} was deleted.` : 'That chat is no longer there.'
    return { id: to.id, tell: (yours) => void this.fail(`${what} ${yours} in the message box of #${to.name}.`, this.isOn(to.id) ? {} : { action: { label: 'Open', run: () => goTo(`#/c/${to.id}`) } }) }
  }

  /** Where he goes from a chat that is deleted: from a thread to its channel, from a channel, or where that went too, to the
   *  first of its server. */
  chatAfter(gone: Channel): string | null {
    const state = this.data.state
    if (!state || isDm(gone)) return null
    const over = THREAD_TYPES.has(gone.type) && byId(state.channels, gone.parent_id ?? '')
    if (over) return over.id
    const home = gone.guild_id ?? state.guild.id
    return state.channels.filter((c) => c.type === 0 && c.id !== gone.id && (c.guild_id ?? state.guild.id) === home)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0]?.id ?? null
  }
  private deleting = new Set<string>()
  /** He deletes a chat, with the threads in it. */
  async deleteChannel(channel: Channel, threads: Channel[]) {
    const ids = [...threads.map((t) => t.id), channel.id]
    for (const id of ids) this.deleting.add(id)
    try {
      await api.deleteChannel(channel.id)
      for (const t of threads) this.apply('THREAD_DELETE', { id: t.id })
      this.apply('CHANNEL_DELETE', { id: channel.id })
    } finally { for (const id of ids) this.deleting.delete(id) }
  }

  // A chat the lists do not have, asked for by id (#/c/<id>): kept apart from them, so it shows
  // where it is opened and nowhere else. Unknown to the hub (or not this person's): nothing.
  async openById(id: string, retry = false) {
    if (!/^\d{1,20}$/.test(id) || this.channel(id) || (!retry && this.data.opened[id] === null)) return
    if (unclear(this.data.state)) return this.set({ opened: { ...this.data.opened, [id]: null } })
    if (retry) {
      const { [id]: failed, ...opened } = this.data.opened
      this.set({ opened })
    }
    const access = this.data.accessVersion
    // Its newest message is not kept in `lasts`: nothing counts it unread.
    if (this.data.unanswered) this.set({ unanswered: undefined })
    let gone: GoneChat | undefined, silent = false
    const heard = await api.channel(id).catch((error: unknown) => {
      silent = !(error instanceof ApiError && [401, 403, 404].includes(error.status))
      gone = error instanceof ApiError ? (error.body as { deleted?: GoneChat } | undefined)?.deleted : undefined
      return { id: '', type: -1 } as ChannelIn
    }), channel = ownRow(heard)
    if (access !== this.data.accessVersion || this.channel(id)) return
    if (silent) return this.set({ unanswered: id })
    // Deleted while he was away: he is taken on as from one that is deleted before his eyes, and told.
    const to = gone && this.isOn(id) ? this.chatAfter({ ...gone, id } as unknown as Channel) : null
    if (gone && to) {
      this.set({ opened: { ...this.data.opened, [id]: null }, withdrawn: { [id]: to } })
      return this.fail(`This ${THREAD_TYPES.has(gone.type) ? 'thread' : 'channel'} was deleted ${onDay(gone.at)}.`, { chat: to, here: true })
    }
    if (channel.id === id) this.lives.set(id, heard.lifecycle)
    this.set({ opened: { ...this.data.opened, [id]: channel.id === id ? channel : null } })
  }

  /** Whether this chat was deleted or taken from him. That the page does not list it says too little: he can have been let
   *  into it a moment ago, or the list is still being read. So the hub is asked, and only its own word for it counts, not an
   *  answer that did not come or was about something else. Undefined: not known. */
  async chatGone(id: string): Promise<boolean | undefined> {
    if (this.channel(id)) return false
    const access = this.data.accessVersion, viewer = this.viewerGuard()
    const gone = await api.channel(id).then(() => false, (error) => (error instanceof ApiError && error.status === 404 && error.message === 'Unknown channel') || undefined)
    return viewer() && access === this.data.accessVersion ? gone : undefined
  }

  /** Whether the hub says that this message is no more; undefined when it could not say. */
  messageGone = (channelId: string, id: string): Promise<boolean | undefined> =>
    api.message(channelId, id).then(() => false, (error) => (error instanceof ApiError && error.status === 404 && error.message === 'Unknown message') || undefined)

  // A direct message: the hub's one if it exists, else a new one; it joins the list at once.
  private openingDms = new Map<string, Promise<Channel>>()
  private dmChoice = 0
  private dismissDmError?: () => void
  // New message, profiles, the switcher and message menus all close before
  // the hub answers. Only the desktop profile field stays to show its error.
  async openDm(to: { recipient_id: string } | { machine: string }, feedback: 'notice' | 'inline' = 'notice') {
    this.dismissDmError?.()
    this.dismissDmError = undefined
    const choice = ++this.dmChoice
    const existing = this.data.state?.channels.find((c) => isDm(c) && ('machine' in to ? c.machine?.toLowerCase() === to.machine.toLowerCase() : !c.machine && c.recipients?.some((u) => u.id === to.recipient_id)))
    if (existing) return existing
    const from = location.hash
    const account = this.data.state?.me.id
    const viewer = this.viewerGuard(), mounted = this.noticeWindow()
    const current = () => viewer() && choice === this.dmChoice && location.hash === from && this.data.state?.me.id === account
    const key = `${this.accountEpoch}:${account}:${'machine' in to ? `machine:${to.machine.toLowerCase()}` : to.recipient_id}`
    const load = this.openingDms.get(key) ?? api.openDm(to).finally(() => this.openingDms.delete(key))
    this.openingDms.set(key, load)
    const c = await load.catch(error => {
      if (feedback === 'notice' && current() && mounted()) this.dismissDmError = this.fail('Could not open the conversation. Try again.', { pill: true })
      throw error
    })
    if (!current()) throw new DOMException('Navigation changed', 'AbortError')
    this.addUsers(c.recipients ?? [])
    this.upsertChannel({ ...c, guild_id: DM_GUILD })
    return c
  }

  async refreshDms() {
    const { channels } = await api.dms().catch(() => ({ channels: [] as ChannelIn[] }))
    for (const c of channels) this.upsertChannel({ ...c, guild_id: DM_GUILD })
  }

  private addUsers(users: User[]) {
    const state = this.data.state
    if (!state) return
    const fresh = users.filter((u) => !state.users.some((x) => x.id === u.id))
    if (fresh.length) this.set({ state: { ...state, users: [...state.users, ...fresh] } })
  }

  // As the hub sends one: with its newest message's id, if it names one, which goes to `lasts`.
  private upsertChannel(heard: ChannelIn) {
    const state = this.data.state
    if (!state) return
    const { last_message_id, last_author_id, last_message, lifecycle } = heard, key = THREAD_TYPES.has(heard.type) ? 'threads' : 'channels', held = byId(state[key], heard.id), channel = ownRow(heard, held)
    const count = this.counts.get(channel.id)
    if (THREAD_TYPES.has(channel.type)) this.counts.set(channel.id, this.newerCount(heard, false))
    if (lifecycle !== undefined) this.lives.set(channel.id, lifecycle)
    // The hub's newest at its answer; a message heard since is newer, and stays.
    const shown = this.previews.get(channel.id)
    if (last_message !== undefined && (!shown || (last_message && !snowflakeGt(shown.id, last_message.id)))) this.previews.set(channel.id, last_message)
    // The same for its last one: a new name can carry the last message from before the one heard since, or from before the
    // state it is told again after. One that goes says so itself (MESSAGE_DELETE).
    if ('last_message_id' in heard && !(held && snowflakeGt(this.last(channel.id), last_message_id ?? undefined))) {
      if (last_message_id !== this.last(channel.id) || last_author_id) this.writers.set(channel.id, last_message_id ? last_author_id : null)
      this.newest.set(channel.id, last_message_id || null)
    }
    // Told again with nothing new in it (an import names every thread): nothing is drawn for it.
    if (held && (Object.keys(channel) as Array<keyof Channel>).every((k) => held[k] === channel[k] || JSON.stringify(held[k]) === JSON.stringify(channel[k])))
      return void (count !== this.counts.get(channel.id) && this.threadRepairs.has(held) ? this.renew(held) : this.toldAgain.add(held))
    this.set({ state: { ...state, [key]: withRow(state[key], { ...held, ...channel }) } })
  }

  removeMessages(channelId: string, ids: readonly string[]) {
    const gone = new Set(ids)
    for (const id of gone) this.historyChanged(channelId, id, null)
    removeKeptMessages(channelId, ids)
    if (gone.has(this.last(channelId) ?? '')) this.writers.set(channelId, null)
    const remove = (list: Message[]) => list.filter((m) => !(m.channel_id === channelId && gone.has(m.id)))
    this.patchMessages(channelId, remove)
    for (const id of ids) if (this.isBookmarked(id)) this.editBookmarks(`saved:${id}`, unsave(id))
    // A loaded thread can also show its parent's starter.
    for (const t of this.data.state?.threads ?? []) if (t.parent_id === channelId && this.data.messages[t.id]?.list.some((m) => gone.has(m.id))) this.patchMessages(t.id, remove)
  }

  private visibleThread(thread: Channel, access: number | undefined) {
    const { state, pendingAccess, accessVersion } = this.data
    const current = state && byId(state.threads, thread.id)
    if (!current || pendingAccess || access !== accessVersion || thread.permissions !== current.permissions ||
        current.guild_id !== thread.guild_id || current.parent_id !== thread.parent_id || current.type !== thread.type) return
    return current
  }

  // A delayed snapshot can already contain a later edit, whether the reply
  // was on the card when the edit arrived or became its tip after a repair.
  private editPreview(message: Message) {
    const { channel_id: id } = message
    const shown = this.preview(id)
    const displayed = shown?.id === message.id
    if (!displayed && !this.stateLoads.size) return
    const thread = this.data.state && byId(this.data.state.threads, id)
    if (thread && this.stateLoads.size && !this.data.pendingAccess &&
        message.author?.id && !message.board_carrier && !message.private_reply && !unfinished(message)) {
      let before = displayed ? shown : undefined
      if (!before) {
        const old = this.data.messages[id]?.list.find(m => m.channel_id === id && m.id === message.id)
        if (old?.author?.id && !old.board_carrier && !old.private_reply && !unfinished(old)) before = replyPreview(old)
      }
      if (before?.author_id === message.author.id)
        this.duringStateLoad('THREAD_EDIT', { thread, access: this.data.accessVersion, before, after: replyPreview(message) })
    }
    if (!displayed) return
    const { carries: _, ...kept } = shown
    const edited = { ...kept, ...previewWords(message), ...(message.call && { call: message.call }) }
    if (isDm(this.channel(id))) this.liveDmPreview(id, edited)
    else if (thread) this.previews.set(id, edited)
  }

  private replayThreadEdit({ thread, access, before, after }: ThreadEdit) {
    const shown = this.preview(thread.id)
    if (!this.visibleThread(thread, access) || this.last(thread.id) !== before.id ||
        this.lastWriter(thread.id) !== before.author_id || shown?.id !== before.id ||
        shown.author_id !== before.author_id || shown.content !== before.content || shown.attachments !== before.attachments) return
    this.previews.set(thread.id, after)
  }

  // An older state in flight can still name the missing reply. Repair only
  // the same visible card, never a later count, grant, writer or new reply.
  private repairThread({ thread, count, last, access, card, preview, intermediate }: ThreadRepair) {
    const current = this.visibleThread(thread, access), now = this.messageCount(thread.id)
    if (!current || this.last(thread.id) !== last) return false
    if (now !== count && (now === undefined || !intermediate?.has(now))) return false
    if (card.last_message_id !== last) {
      this.previews.set(thread.id, preview)
      this.writers.set(thread.id, preview?.author_id)
      this.newest.set(thread.id, card.last_message_id)
    }
    this.upsertChannel({ id: thread.id, type: thread.type, message_count: card.message_count, count_epoch: card.count_epoch, count_revision: card.count_revision })
    if (this.messageCount(thread.id) !== now) this.renew(current)
    return true
  }

  // The same thread as another object: what was read of it before is told from what is read after.
  private renew(thread: Channel) {
    const state = this.data.state!
    this.set({ state: { ...state, threads: state.threads.map((c) => (c === thread ? { ...c } : c)) } })
  }

  // Reads started on the same thread object can finish in either order.
  // A page proving the absence of a row the installed page still contained
  // is newer. Any intervening thread update replaces the installed object, or names it as told again.
  private toldAgain = new WeakSet<Channel>()
  private threadRepairs = new WeakMap<Channel, { installed: Channel; count: number | undefined; change: ThreadRepair; removed: string; present: Set<string> }>()

  // A single-message 404 can also mean a different reader. Only a new,
  // authorised history page spanning this row can establish its absence.
  async recheckHistoryRow(channelId: string, id: string, current: () => boolean) {
    const list = this.data.messages[channelId]?.list
    if (!list || !current()) return
    const index = list.findIndex(m => m.channel_id === channelId && m.id === id)
    if (index < 0) return
    const target = list[index]!
    // The before cursor is exclusive. Leave the next real row inside the
    // page so even an old target can be bracketed without paging to the tail.
    let next = 0, before: string | undefined
    for (let i = index + 1; i < list.length; i++) {
      const row = list[i]!
      if (row.channel_id !== channelId || row.local || row.pending) continue
      if (++next === 2) { before = row.id; break }
    }
    const thread = this.data.state && byId(this.data.state.threads, channelId)
    const last = this.last(channelId), count = this.messageCount(channelId)
    const access = this.data.accessVersion
    const page = await (thread ? api.messages(channelId, before, undefined, true) : api.messages(channelId, before)).catch(() => null)
    if (!current() || !page || !Array.isArray(page.messages) || typeof page.hasMore !== 'boolean') return
    if (page.messages.some(m => !m || m.id === id || !/^\d{1,20}$/.test(m.id) || !Number.isFinite(Date.parse(m.timestamp)))) return
    // History is ordered by timestamp, then id. A thread's borrowed starter
    // is not evidence about the range of messages in the thread itself.
    const channel = this.channel(channelId)
    const starter = channel && THREAD_TYPES.has(channel.type) && !page.hasMore && channel.parent_id && page.messages[0]?.channel_id === channel.parent_id
    const rows = starter ? page.messages.slice(1) : page.messages
    if (rows.some(m => m.channel_id !== channelId)) return
    const time = Date.parse(target.timestamp)
    if (!Number.isFinite(time)) return
    const order = (m: Message) => {
      const at = Date.parse(m.timestamp)
      return at === time ? (m.id < id ? -1 : 1) : at - time
    }
    if (page.hasMore && !(rows.length && order(rows[0]!) < 0)) return
    if (before && !(rows.length && order(rows.at(-1)!) > 0)) return
    const live = this.data.messages[channelId]?.list
    if (!live || live.find(m => m.id === id) !== target) return
    // Reconcile only the old copy, never acknowledge a delete, change read
    // positions, or replace neighbours with an earlier version from this read.
    this.batch(() => {
      this.historyChanged(channelId, id, null)
      this.patchMessages(channelId, messages => messages.filter(m => m !== target))
      removeKeptMessages(channelId, [id])
      // A new state, thread update or live arrival takes precedence. An older
      // hub can prove the row absent without providing a thread summary. The
      // summary counts chat messages, never a board carrier on the page.
      const card = page.thread_card
      if (!thread || card?.id !== channelId ||
          !Number.isSafeInteger(card.message_count) || card.message_count < rows.filter(row => !row.board_carrier).length || card.last_message_id === id) return
      const newest = card.last_message_id
      if (newest !== null && (typeof newest !== 'string' || !/^\d{1,20}$/.test(newest))) return
      const prior = this.threadRepairs.get(thread)
      if (prior && (channel !== prior.installed || this.toldAgain.has(prior.installed))) return
      if (prior && !prior.present.has(id)) {
        // Reverse arrival: this page still names the reply whose absence
        // installed the current card. Its exact count at the same old tip
        // can start that queued repair too. Keep its original replay position
        // so subsequent edits still apply. Disjoint pages prove no order.
        const { change, removed } = prior
        if (this.stateLoads.size && access === change.access && this.visibleThread(thread, access) &&
            this.last(channelId) === (change.card.last_message_id ?? undefined) && newest === change.last &&
            (newest === removed || rows.some(row => row.id === removed))) {
          change.intermediate ??= new Set()
          change.intermediate.add(card.message_count)
        }
        return
      }
      const base = prior ? prior.installed : thread
      const tipId = prior ? prior.change.card.last_message_id ?? undefined : last
      // A bounded page can correct the count, but never identifies a new
      // writer outside its range. Leave an unchanged tip (and any edit) alone.
      let preview: DmPreview | null = null
      if (newest !== tipId) {
        if (before || tipId !== id) return
        const reply = rows.at(-1)
        if (newest === null ? reply || card.message_count !== 0 : reply?.id !== newest) return
        const cached = live.find(m => m.id === newest && m.channel_id === channelId)
        const original = list.find(m => m.id === newest && m.channel_id === channelId)
        const tip = cached !== original ? cached : reply
        if (tip?.author?.id && !tip.board_carrier && !reply?.board_carrier && !tip.private_reply && !unfinished(tip))
          preview = replyPreview(tip)
      }
      const change = { thread: base, count: prior ? prior.count : count, last: tipId, access, card, preview }
      if (!this.repairThread(change)) return
      const installed = this.channel(channelId)!
      this.toldAgain.delete(installed)
      const present = new Set(rows.map(m => m.id))
      if (newest) present.add(newest)
      this.threadRepairs.set(thread, { installed, count: this.messageCount(channelId), change, removed: id, present })
      if (this.stateLoads.size) this.duringStateLoad('THREAD_REPAIR', change)
    })
  }

  // A refused change can reveal an edit we missed. Update only the copies
  // still showing the original, without replacing newer edits or adding rows.
  replaceMessage(message: Message, accept: (row: Message) => boolean = () => true) {
    const matches = (m: Message) => m.id === message.id && m.channel_id === message.channel_id
    const replace = (m: Message) => {
      if (!matches(m) || !accept(m) || laterEdit(m, message)) return m
      const next = { ...this.receipts.row(this.data.state?.me.id, message, m), reactions_summary: m.reactions_summary, ...keepClicked(m, message) }
      if (!unfinished(next) && !next.private_reply && !next.board_carrier) this.historyChanged(m.channel_id, m.id, next)
      return next
    }
    const apply = (id: string) => {
      // A retained page can outlive the store's hidden window.
      const page = this.data.messages[id]
      if (page && (id === message.channel_id || page.list.some(matches))) this.patchMessages(id, list => list.map(replace))
      if (!this.shown.has(id) || page?.loading || page?.staleFrom) {
        const saved = keptPage(id)?.find(matches)
        if (saved && accept(saved) && !laterEdit(saved, message)) this.editSavedRow(id, saved, message)
      }
    }
    apply(message.channel_id)
    // A thread starter is shown inside its thread too. A thread has none of its own, and there most messages are.
    if (!THREAD_TYPES.has(this.channel(message.channel_id)?.type ?? -1)) for (const thread of this.data.state?.threads ?? []) if (thread.parent_id === message.channel_id) apply(thread.id)
  }

  private editSavedRow(channelId: string, before: Message, after: Message) {
    const { state, accessVersion, pendingAccess } = this.data
    const channel = this.channel(channelId)
    if (!state?.bot?.id || !state.me?.id || pendingAccess || !channel || !readable(channel)) return
    const viewer = this.viewerGuard()
    const current = () => {
      const now = this.channel(channelId)
      return viewer() && !this.data.pendingAccess && this.data.accessVersion === accessVersion &&
        now?.type === channel.type && now.guild_id === channel.guild_id && now.parent_id === channel.parent_id &&
        now.permissions === channel.permissions && (before.channel_id === channelId ||
          (before.channel_id === now.parent_id && (readable(this.channel(before.channel_id)) || frameOf(state, before.channel_id) !== undefined)))
    }
    if (!current()) return
    const inbox = after.author.id === state.me.id ? latestReceipt(before.inbox, after.inbox) : undefined
    editKeptMessage(`${state.bot.id}:${state.me.id}`, channelId, before, {
      ...after, inbox, reactions_summary: before.reactions_summary, ...keepClicked(before, after),
    }, current)
  }

  private patchMessages(channelId: string, fn: (list: Message[]) => Message[]) {
    const current = this.data.messages[channelId]
    if (current) this.setMessages(channelId, { ...current, list: fn(current.list), ...(current.waiting && { waiting: fn(current.waiting) }) })
  }

  private bumpLastMessage(channelId: string, messageId: string, authorId: string) {
    const channel = this.channel(channelId)
    if (!channel) return
    if (snowflakeGt(messageId, this.last(channelId))) this.newest.set(channelId, messageId)
    if (THREAD_TYPES.has(channel.type) && messageId === this.last(channelId)) this.writers.set(channelId, authorId)
  }

  // Remember the live dispatch, not the bubble: a POST can put the row here
  // before the first event, and unopened chats have no rows at all. The newest
  // id is no substitute either: two distinct creates can arrive out of order.
  private recentCreates = new Set<string>()
  private repeatedCreate(message: Message) {
    const state = this.data.state
    const key = `${state?.bot.id}:${state?.me.id}:${message.channel_id}:${message.id}`
    if (this.recentCreates.has(key)) return true
    this.recentCreates.add(key)
    if (this.recentCreates.size > 4096) this.recentCreates.delete(this.recentCreates.values().next().value!)
    return false
  }

  // Applies one gateway dispatch from the event socket.
  apply(t: string, d: any) {
    this.heardAt = hubNow()
    if (!this.burst) {
      this.burst = true
      this.applying++
    }
    this.applying++
    const before = this.data
    this.passedOn = false
    try {
      this.applyEvent(t, d)
    } finally {
      this.applying--
      this.endsLater(t, before, d)
    }
  }
  // Several changes, told to the listeners once.
  private batch(change: () => void) {
    this.applying++
    try {
      change()
    } finally {
      this.settle()
      eventsTold()
    }
  }
  private settle() {
    if (--this.applying === 1 && this.burst) this.endBurst()
    else if (this.applying === 0) {
      this.tellAll()
      this.tellTyping()
      this.newest.tell()
      this.counts.tell()
      this.lives.tell()
      this.writers.tell()
      this.previews.tell()
      this.present.tell()
      const later = [...this.later]
      this.later.clear()
      for (const tell of later) tell()
    }
  }
  // Parts kept outside the state (live-run.ts's live runs) tell their listeners through this, so a
  // slide's hold keeps them for its end too: at once when nothing is held, else once, at the end.
  private later = new Set<() => void>()
  whenTold(tell: () => void) {
    if (this.quietly) this.later.add(tell)
    else tell()
  }
  // A phone's slide between the list and a chat, or one chat over another (App.tsx navSlide): what
  // arrives meanwhile (the new chat's messages, its links and queue, a live update) is applied,
  // and the parts are told once it is over, not in the middle of the move. On an iPhone every
  // chat push dropped a frame or two with 85 to 103 ms of drawing inside the 350 ms slide.
  // Never held for more than a second.
  hold(): () => void {
    this.applying++
    let held = true
    const release = () => {
      if (!held) return
      held = false
      window.clearTimeout(cap)
      this.settle()
    }
    const cap = window.setTimeout(release, 1000)
    return release
  }

  // A dismissal or Undo carries the whole map. On replay it can only replace
  // counts for chats listed both when it arrived and in the new state. It can be older than
  // that state: where the two do not agree, the hub is asked (askDisputed).
  // `disputed`: chats a state came for that can be from before what was heard of them since.
  private disputed = new Set<string>()
  private receiveMentions(counts: Data['mentions'], before?: Pick<HubState, 'channels' | 'threads'>) {
    const { state, pendingAccess, mentions: previous } = this.data
    if (!state) return
    const mentions: Data['mentions'] = {}
    for (const id of new Set([...Object.keys(counts), ...Object.keys(previous)])) {
      const chat = byId(state.channels, id) ?? byId(state.threads, id)
      if (!chat) continue
      // Keep the last confirmed count only for servers still being checked.
      const checking = pendingAccess && (pendingAccess.has('*') || pendingAccess.has(chat.guild_id ?? state.guild?.id))
      const newlyListed = before && !byId(before.channels, id) && !byId(before.threads, id)
      // Nor one the hub counted before it had a read that is on its way from here.
      const count = checking || newlyListed || (!before && this.pending[id]) ? previous[id] : counts[id]
      if (count) mentions[id] = count
    }
    this.set({ mentions })
    // Told over the line it holds what was told before it, and no more: what a state or an answer counted ahead of the line is still to come.
    if (!before) this.justCounted = new Set()
    if (before) for (const id of new Set([...Object.keys(previous), ...Object.keys(mentions)])) if (previous[id] !== mentions[id]) this.disputed.add(id)
  }
  // Until the hub has said it, the number that stood there stays: neither of the two is shown for a moment.
  private askDisputed(shown?: Data['mentions']) {
    const ids = [...this.disputed].filter((id) => this.channel(id))
    this.disputed.clear()
    if (!ids.length) return
    if (shown) {
      const mentions = { ...this.data.mentions }
      for (const id of ids) {
        if (shown[id]) mentions[id] = shown[id]
        else delete mentions[id]
      }
      this.set({ mentions })
    }
    for (const id of ids) this.askMentions(id, this.data.seen[id] ?? '0', true)
  }

  /** The hub took his reaction, or had it already: its news then changes nothing, or never comes. */
  reacted(channelId: string, messageId: string, emoji: string, on: boolean) {
    this.batch(() => this.applyEvent(on ? 'MESSAGE_REACTION_ADD' : 'MESSAGE_REACTION_REMOVE', { user_id: this.data.state?.me.id, channel_id: channelId, message_id: messageId, emoji: { id: null, name: emoji } }))
  }

  private applyEvent(t: string, d: any, replay = false) {
    // The removed member can receive their own removal but no longer be in
    // the audience for the server's subsequent ACCESS_CHANGED.
    const selfRemoved = t === 'GUILD_MEMBER_REMOVE' && typeof d.user?.id === 'string' && d.user.id === this.data.state?.me.id
    const refresh = t === 'ACCESS_CHANGED' || t === 'CHANNEL_PERMISSIONS_UPDATE' || selfRemoved
    // While who may see what is asked again, an open list stands as it was a moment ago (fleet.ts), not as it was last written.
    if (refresh && !replay) this.saveFleet(true)
    if (!replay && (refresh || t === 'CHANNEL_DELETE' || t === 'THREAD_DELETE')) {
      const drop = <T,>(all: Record<string, T>) => {
        if (refresh) return {}
        const { [d.id]: removed, ...rest } = all
        return removed ? rest : all
      }
      this.set({
        accessVersion: (this.data.accessVersion ?? 0) + 1,
        opened: drop(this.data.opened), privateReplies: drop(this.data.privateReplies), linked: drop(this.data.linked),
        ...(refresh && { pendingAccess: new Set(this.data.pendingAccess).add(d.guild_id ?? '*') }),
      })
      // A permission check retires the action even if the grant comes back.
      // For deletion, check only this chat's original and current ancestors.
      for (const [id, request] of this.pendingEarlier) {
        if (refresh || request.scope.has(d.id) || this.earlierScope(id).has(d.id)) this.cancelEarlier(id)
        else if (!request.waiting) request.deletionVersion = this.data.accessVersion
      }
      if (refresh) {
        this.generalRead?.abort()
        const pending = this.data.pendingAccess
        window.clearTimeout(this.accessTimer)
        this.accessTimer = window.setTimeout(() => {
          this.accessTimer = undefined
          void this.loadState().catch(() => {
            if (pending === this.data.pendingAccess) this.retryState()
          })
        }, 150)
        this.servicesHeard++
        this.replicasHeard++
        // The hub's owner runs its machines: what they do stands while rights are read again, and the answer replaces it.
        const owns = this.data.state?.hub_owner === true
        this.fleetTold &&= owns
        this.set({ viewerVersion: (this.data.viewerVersion ?? 0) + 1, sessionsRead: false, routines: [], services: null, servicesHost: undefined, replicas: undefined,
          ...(!owns && { links: {}, sessions: {}, sessionsKept: undefined, machines: [] }) })
      }
    }
    // A replay can carry a newer receipt, but must not undo an edit or
    // deletion, announce the message again or start another turn.
    if (t === 'MESSAGE_CREATE' && this.repeatedCreate(d)) {
      if (d.inbox && d.author.id === this.data.state?.me.id) this.delivery(d)
      return
    }
    if (!replay) {
      eventApplied(t)
      if (this.stateLoads.size && REPLAYED.has(t)) this.duringStateLoad(t, d)
    }
    switch (t) {
      case 'HUB_UPDATE':
        window.dispatchEvent(new CustomEvent('vocorum-hub-update', { detail: d }))
        break
      // Mentions he dismissed or took back, on this device or another: the unread counts as the hub has them now.
      case 'MENTIONS_DISMISSED':
      case 'MENTIONS_RESTORED': {
        // What was being asked is asked again: its answer can be from before this.
        const asked = [...this.asking.keys()]
        this.asking.clear()
        if (d?.mentions && typeof d.mentions === 'object') {
          if (!replay && this.stateLoads.size && this.data.state) {
            const { channels, threads } = this.data.state
            this.duringStateLoad(t, { mentions: d.mentions, before: { channels, threads } })
          }
          this.receiveMentions(d.mentions, replay ? d.before : undefined)
        }
        for (const id of asked) if (this.channel(id)) this.askMentions(id, this.data.seen[id] ?? '0')
        break
      }
      // Kept from while a state was read (mentionsChanged).
      case 'MENTIONS_CHANGED':
        if (d.came || this.data.mentions[d.channel_id] || this.asking.has(d.channel_id)) this.disputed.add(d.channel_id)
        break
      case 'ROUTINES_UPDATE': {
        const m = d as MachineRoutines
        this.set({ routines: [...this.data.routines.filter((x) => x.machine !== m.machine), m].sort((a, b) => a.machine.localeCompare(b.machine)) })
        break
      }
      case 'SCHEDULE_UPDATE': {
        const s = d as Schedule
        if (s.kind === 'message') {
          this.upsertScheduled(s)
          break
        }
        if (s.status === 'cancelled' || s.status === 'dismissed') this.dropReminder(s.id)
        else this.upsertReminder(toReminder(s))
        break
      }
      // Another of this person's devices read, or marked unread, a channel.
      case 'MESSAGE_ACK': {
        // `none`: nothing in it counts for him, so the hub need not be asked (hundreds can come back at once).
        const { channel_id: id, message_id: at, manual, none } = d as { channel_id: string; message_id: string | null; manual: boolean; none?: true }
        if (!manual && id in this.data.held) {
          // One from before the mark can still be on its way; after the hub has said the mark it was read elsewhere, and that ends it.
          if (!this.markTold.has(id) || !snowflakeGt(at ?? undefined, this.data.seen[id])) break
          this.release(id)
        }
        const pending = this.pending[id]
        if (!manual && pending?.member && at && !snowflakeGt(pending.at, at) && this.delivering.has(pending)) this.echoed.add(pending)
        else if (manual) this.cancelReads([id])
        else if (at && pending && !snowflakeGt(pending.at, at)) this.cancelRead(id)
        else if (pending && at && snowflakeGt(at, pending.base)) {
          this.updateBase(pending, at)
        }
        if (manual || (at && snowflakeGt(at, this.remote[id]))) this.remote[id] = at ?? '0'
        if (manual) {
          // Marked on another device while it stands open here: held as if marked here, or the next message reads it again.
          if (snowflakeGt(this.data.seen[id], at ?? '0') && this.readers.get(id)?.open()) this.set({ held: { ...this.data.held, [id]: String(BigInt(at ?? '0') + 1n) } })
          this.markTold.add(id)
          this.reads.drop(id)
          delete this.unsentRead[id]
          this.setSeen(id, at)
          // Marked unread, here or on another device: the mentions after it count again.
          if (none) this.setMentions(id, 0)
          else if (replay) this.disputed.add(id)
          else {
            // At once where its messages are here; which of them he dismissed only the hub knows.
            this.countMentions(id, at ?? '0')
            this.askMentions(id, at ?? '0', true)
          }
        // As far as is read here already: a count that came since can be from before the hub had that read.
        } else if (at && !snowflakeGt(this.data.seen[id], at)) {
          if (at !== this.data.seen[id]) this.setSeen(id, at)
          // Read on another device, message by message: without mentions here there is nothing to draw for it (markSeen).
          // One that is being asked for is asked from here on: that answer is of the position before.
          if (!this.data.mentions[id] && !this.asking.has(id)) break
          if (!snowflakeGt(this.last(id), at)) {
            const { [id]: _, ...mentions } = this.data.mentions
            this.set({ mentions })
          } else {
            // Another window read through a submitted cutoff, not the newer
            // tail. Only this channel's undismissed mentions after it count.
            if (replay) this.disputed.add(id)
            else this.askMentions(id, at)
          }
        }
        break
      }
      case 'PRIVATE_REPLY':
      case 'PRIVATE_REPLY_DELETE': {
        const here = this.data.privateReplies[d.channel_id] ?? []
        const list = t === 'PRIVATE_REPLY' ? mergeById(here, [{ ...d, private_reply: true }]) : here.filter((m) => m.id !== d.id)
        this.set({ privateReplies: { ...this.data.privateReplies, [d.channel_id]: list } })
        break
      }
      case 'MESSAGE_DELIVERY':
        this.delivery(d)
        break
      case 'MESSAGE_CREATE': {
        const message = d as Message
        // A Workspace Board's carrier is not chat: never a notice, unread, a mention or a reason to move the thread up.
        const news = !message.board_carrier
        // Only fresh ones: a message older than a minute is history arriving late, not news.
        if (news && !message.replaces && hubNow() - Number((BigInt(message.id) >> 22n) + 1420070400000n) < 60_000) for (const listener of incoming) listener(message)
        const me = this.data.state?.me.id
        const mention = raises(message, this.data.state)
        const channel = news && this.channel(message.channel_id)
        const preview = channel && hasPreview(channel) && snowflakeGt(message.id, this.preview(channel.id)?.id)
          ? replyPreview(message) : undefined
        if (this.stateLoads.size && news) {
          const arrival = { channelId: message.channel_id, id: message.id, authorId: message.author.id, mention }
          this.duringStateLoad(t, channel && preview && !isDm(channel) && !this.data.pendingAccess
            ? { ...arrival, thread: channel, access: this.data.accessVersion, preview } : arrival)
        }
        if (mention && !this.justCounted.has(message.id) && snowflakeGt(message.id, this.data.seen[message.channel_id]))
          this.shiftMentions(message.channel_id, 1)
        this.named(message, false)
        this.receiveMessage(message)
        // His own, sent from elsewhere or for him by the hub: a chat he had read to its end stays read. The hub decides it
        // and says so a moment later (readOwn); drawn unread until then, its row flashed. Not in a chat this page does not know.
        const read = channel && me === message.author.id && !snowflakeGt(this.last(message.channel_id), this.data.seen[message.channel_id])
        if (news) this.bumpLastMessage(message.channel_id, message.id, message.author.id)
        if (news && read) this.setSeen(message.channel_id, message.id)
        if (channel && preview) {
          if (isDm(channel)) this.liveDmPreview(channel.id, preview)
          else this.previews.set(channel.id, preview)
        }
        if (news && this.readers.get(message.channel_id)?.atEnd()) this.reached(message.channel_id, message.id)
        this.stopTyping(message.channel_id, message.author.id)
        if (me === message.author.id) stopWriting(message.channel_id)
        break
      }
      case 'MESSAGE_UPDATE':
        {
          // An edit for an unloaded row can overtake a page containing it.
          if (!unfinished(d) && !d.private_reply && !d.board_carrier) this.historyChanged(d.channel_id, d.id, d)
          // The bot has made the thread a fork asked for, once: it opens if he waited for it in
          // the thread he sent from (queue.ts), else the app says so, with Open.
          const forkThread = forkThreadOf(d as Message)
          if (forkThread && d.author?.id === this.data.state?.me.id && this.data.messages[d.channel_id]?.list.some((m) => m.id === d.id && !forkThreadOf(m))) {
            const here = /^#\/c\/(\d+)/.exec(location.hash)?.[1] ?? null
            if (forkToOpen(d.channel_id, d.id, here)) goTo(`#/c/${forkThread}`)
            else this.notice('Fork started', { label: 'Open', run: () => sessionActions.openThread?.(forkThread) })
          }
          this.editPreview(d)
          this.named(d as Message, true)
          this.replaceMessage(d as Message)
          if (this.isBookmarked(d.id)) this.editBookmarks(`text:${d.id}`, (list) => list.map((b) => (b.message.id === d.id ? { ...b, message: { ...b.message, ...(d as Message) } } : b)))
        }
        break
      // Another of this person's devices bookmarked a message, or one went.
      case 'SAVED_MESSAGE_CREATE':
        this.upsertBookmark(d as Bookmark)
        break
      case 'SAVED_MESSAGE_DELETE':
        this.editBookmarks(`saved:${d.message_id}`, unsave(d.message_id))
        break
      case 'MESSAGE_DELETE':
        if (!replay && this.stateLoads.size) this.duringStateLoad(t, d)
        if (!replay) this.removeMessages(d.channel_id, [d.id])
        this.previewGone(d.channel_id, [d.id], d.last_message)
        if (snowflakeGt(d.id, this.data.seen[d.channel_id])) this.mentionsChanged(d.channel_id)
        if (this.last(d.channel_id) === d.id) {
          this.writers.set(d.channel_id, d.last_author_id)
          if ('last_message_id' in d) this.newest.set(d.channel_id, d.last_message_id)
        }
        break
      case 'MESSAGE_DELETE_BULK':
        this.removeMessages(d.channel_id, d.ids)
        this.previewGone(d.channel_id, d.ids, d.last_message)
        if (d.ids.some((id: string) => snowflakeGt(id, this.data.seen[d.channel_id]))) this.mentionsChanged(d.channel_id)
        break
      case 'MESSAGE_REACTION_ADD':
      case 'MESSAGE_REACTION_REMOVE': {
        const news: ReactionNews = { emoji: d.emoji.name, add: t === 'MESSAGE_REACTION_ADD', me: d.user_id === this.data.state?.me.id, count: d.count }
        const update = (list: Message[]) => list.map((m) => (m.id === d.message_id ? reactedTo(m, news) : m))
        for (const [channelId] of Object.entries(this.data.messages)) this.patchMessages(channelId, update)
        for (const page of [...this.above.values()].flat()) if (page.got) page.got.messages = update(page.got.messages)
        // A page of the chat on its way can be from before it. How many there are now can be said of it again; one more could not.
        if (news.count !== undefined) for (const { changed } of this.readingHistory) changed.reactions.push([d.message_id, news])
        break
      }
      case 'THREAD_CREATE':
      case 'THREAD_UPDATE':
      case 'CHANNEL_CREATE':
      case 'CHANNEL_UPDATE': {
        const c = d as Channel
        if (isDm(c)) this.addUsers(c.recipients ?? [])
        // Opened again: a form left in it waits once more, and the hub says nothing of its own about that.
        if (t === 'THREAD_UPDATE' && c.thread_metadata?.archived === false && this.data.state && byId(this.data.state.threads, c.id)?.thread_metadata?.archived !== false) void this.readForms(c.id)
        if (c.thread_metadata) this.notificationWrites.delete(`closed:${c.id}`)
        this.upsertChannel(isDm(c) ? { ...c, guild_id: DM_GUILD } : c)
        // The gateway's DM lacks the hub's own fields (machine, note): read them back.
        if (isDm(c) && !('machine' in c)) void this.refreshDms()
        break
      }
      // A count alone: never a new thread, a read or any words.
      case 'THREAD_COUNT': {
        const thread = this.data.state && byId(this.data.state.threads, d.id)
        if (!thread || !Number.isSafeInteger(d.message_count) || d.message_count < 0 || typeof d.count_epoch !== 'string' ||
            !Number.isSafeInteger(d.count_revision) || d.count_revision < 0) break
        this.upsertChannel({ id: thread.id, type: thread.type, message_count: d.message_count, count_epoch: d.count_epoch, count_revision: d.count_revision })
        break
      }
      case 'THREAD_DELETE':
      case 'CHANNEL_DELETE': {
        this.taken.set(d.id, this.losses(d.id) + 1)
        const state = this.data.state, gone = this.channel(d.id)
        // His own is left by who deletes it (Settings). Under another's hand, or an agent's, he is taken on as from one withdrawn.
        if (gone && !this.deleting.has(d.id) && this.isOn(d.id)) this.leave({ [d.id]: this.chatAfter(gone) }, isGuest(state!))
        if (state) this.set({ state: {
          ...state,
          channels: state.channels.filter(c => c.id !== d.id),
          threads: state.threads.filter(c => c.id !== d.id),
          ...(state.notifications?.settings[d.id] && { notifications: { ...state.notifications, settings: Object.fromEntries(Object.entries(state.notifications.settings).filter(([id]) => id !== d.id)) } }),
          ...(state.general_agent?.channel_id === d.id && { general_agent: null }),
          ...(state.forms?.some(f => f.thread_id === d.id) && { forms: state.forms.filter(f => f.thread_id !== d.id) }),
        } })
        if (this.data.sessions[d.id]) this.updateSession(d.id)
        this.setMentions(d.id, 0)
        this.forgetSaved((id) => id !== d.id)
        this.newest.set(d.id, null)
        this.writers.set(d.id, null)
        break
      }
      case 'SERVICES': {
        if (!this.ownsFleet()) break
        this.servicesHeard++
        this.replicasHeard++
        const { services, replicas } = d as Awaited<ReturnType<typeof api.services>>
        this.set({ services, replicas: sampleReplicas(this.data.replicas, replicas, performance.now()) })
        break
      }
      // What changed alone (this window said it takes it: api.ts focus `takes`). Without a list yet
      // there is nothing to change: the panel reads the whole list when it opens.
      case 'SERVICES_CHANGED': {
        if (!this.ownsFleet()) break
        this.replicasHeard++
        const { changed, removed, replicas: reports } = d as { changed: Service[]; removed: string[]; replicas?: ReplicaReports }
        const replicas = sampleReplicas(this.data.replicas, reports, performance.now())
        const list = this.data.services
        // A copy can change before the first service list arrives. Keep that GET
        // eligible for services, but never let it overwrite newer copy status.
        if (!list || (!changed.length && !removed.length)) {
          this.set({ replicas })
          break
        }
        this.servicesHeard++
        const next = new Map(list.map((s) => [s.unit, s]))
        for (const unit of removed) next.delete(unit)
        for (const s of changed) next.set(s.unit, s)
        this.set({ services: [...next.values()].sort((a, b) => a.unit.localeCompare(b.unit)), replicas })
        break
      }
      case 'GUILD_CREATE':
        void this.loadState()
        break
      // Nobody's rights changed, so nothing of the page is given up for it, as it is for ACCESS_CHANGED.
      case 'HISTORY_IMPORTED':
        void this.readImported()
        break
      // A bot registered its commands after this page loaded: '/' offers the new list at once.
      case 'GUILD_APPLICATION_COMMANDS_UPDATE': {
        const { guild_id, commands } = d as { guild_id: string; commands: Command[] }
        const state = this.data.state
        if (!state) break
        this.set({ state: { ...state, guildCommands: { ...state.guildCommands, [guild_id]: commands }, ...(state.guild.id === guild_id && { commands }) } })
        break
      }
      // A server removed from the hub: off the rail and out of the lists at once, its chats noted
      // for the page (App leaves an open one for the home server), then the hub's own list.
      case 'GUILD_DELETE': {
        const g = d as { id: string }
        const state = this.data.state
        if (state) {
          const own = new Set(state.channels.filter((c) => c.guild_id === g.id).map((c) => c.id))
          const gone = new Set([...own, ...state.threads.filter((c) => c.guild_id === g.id || (c.parent_id && own.has(c.parent_id))).map((c) => c.id)])
          this.set({
            state: { ...state, guilds: state.guilds?.filter((x) => x.id !== g.id), channels: state.channels.filter((c) => !gone.has(c.id)), threads: state.threads.filter((c) => !gone.has(c.id)),
              ...(state.general_agent && gone.has(state.general_agent.channel_id) && { general_agent: null }) },
            goneGuild: { id: g.id, channels: [...gone] },
          })
        }
        void this.loadState()
        break
      }
      case 'GUILD_UPDATE': {
        const g = d as { id: string; name: string; icon?: string | null }
        const state = this.data.state
        const icon = g.icon === undefined ? {} : { icon: g.icon }
        if (state?.guilds) this.set({ state: { ...state, guilds: state.guilds.map((x) => (x.id === g.id ? { ...x, name: g.name, ...icon } : x)), guild: state.guild.id === g.id ? { ...state.guild, name: g.name } : state.guild } })
        break
      }
      case 'CHANNEL_PERMISSIONS_UPDATE': {
        const channel = this.channel(d.channel_id)
        if (channel) this.upsertChannel({ ...channel, permission_overwrites: d.permission_overwrites as Overwrite[] })
        break
      }
      case 'GUILD_ROLE_CREATE':
      case 'GUILD_ROLE_UPDATE':
      case 'GUILD_ROLE_DELETE': {
        const state = this.data.state
        if (!state) break
        const id = t === 'GUILD_ROLE_DELETE' ? (d.role_id as string) : (d.role as Role).id
        const others = (state.roles?.[d.guild_id] ?? []).filter((r) => r.id !== id)
        const roles = t === 'GUILD_ROLE_DELETE' ? others : [...others, d.role as Role].sort((a, b) => b.position - a.position)
        const members = t === 'GUILD_ROLE_DELETE' ? (state.members?.[d.guild_id] ?? []).map((m) => ({ ...m, roles: m.roles.filter((r) => r !== id) })) : state.members?.[d.guild_id]
        this.set({ state: { ...state, roles: { ...state.roles, [d.guild_id]: roles }, members: members ? { ...state.members, [d.guild_id]: members } : state.members } })
        break
      }
      case 'GUILD_MEMBER_ADD':
      case 'GUILD_MEMBER_UPDATE':
      case 'GUILD_MEMBER_REMOVE': {
        const state = this.data.state
        const user = d.user as User | undefined
        if (!state || !user) break
        const list = (state.members?.[d.guild_id] ?? []).filter((m) => m.user_id !== user.id)
        const previous = state.members?.[d.guild_id]?.find((m) => m.user_id === user.id)
        const member: GuildMember = { user_id: user.id, roles: d.roles ?? previous?.roles ?? [], nick: d.nick ?? previous?.nick ?? null, joined_at: d.joined_at ?? previous?.joined_at ?? new Date().toISOString() }
        const members = t === 'GUILD_MEMBER_REMOVE' ? list : [...list, member]
        // The user as the event has them (a new name or picture), as USER_UPDATE does.
        const users = t === 'GUILD_MEMBER_REMOVE' ? state.users : state.users.some((u) => u.id === user.id) ? state.users.map((u) => (u.id === user.id ? { ...u, ...user } : u)) : [...state.users, user]
        if (t !== 'GUILD_MEMBER_REMOVE') forgetPicture(user.id)
        // A member removal may arrive without a final voice leave. Remove only
        // that server's entry, including older frames which omit guild_id.
        const voice_states = t === 'GUILD_MEMBER_REMOVE' ? state.voice_states?.filter(v =>
          v.user_id !== user.id || (v.guild_id ?? (v.channel_id && this.guildOf(v.channel_id))) !== d.guild_id
        ) : state.voice_states
        this.set({ state: { ...state, users, voice_states, members: { ...state.members, [d.guild_id]: members } } })
        break
      }
      case 'MACHINE_ICONS_UPDATE': {
        const state = this.data.state
        if (state) this.set({ state: { ...state, machine_icons: { ...state.machine_icons, [d.machine]: { avatar: d.avatar, guild_icon: d.guild_icon } } } })
        break
      }
      case 'MACHINE_BOTS_UPDATE': {
        const { machine, ...bot } = d as { machine: string; discord_user_id: string; name: string; color?: number | null }
        const state = this.data.state
        if (state) this.set({ state: { ...state, machine_bots: { ...state.machine_bots, [machine]: bot } } })
        break
      }
      case 'CATEGORY_MACHINES':
        if (this.data.state) this.set({ state: { ...this.data.state, category_machines: d as Record<string, string> } })
        break
      case 'USER_UPDATE': {
        const user = d as User
        forgetPicture(user.id)
        const state = this.data.state
        if (state) this.set({ state: { ...state, users: state.users.some((u) => u.id === user.id) ? state.users.map((u) => (u.id === user.id ? { ...u, ...user } : u)) : [...state.users, user] } })
        break
      }
      case 'OUTPUT_VIEW': {
        const { id, output } = d as { id: string; output: boolean | null }
        const { [id]: _, ...rest } = this.data.output
        this.set({ output: output === null ? rest : { ...rest, [id]: output } })
        break
      }
      case 'OPEN_LISTS':
        this.showOpenLists((d as { open_lists: OpenLists }).open_lists)
        break
      case 'TIPS':
        this.showTips((d as { tips: TipCounts }).tips)
        break
      case 'FAVOURITES_UPDATE': {
        const { favourites } = d as { favourites: string[] }
        const batch = this.favouriteBatch
        if (batch?.shown === this.data.favourites && batch.current() && !this.data.pendingAccess) {
          batch.base = favourites
          // A socket confirmation can beat HTTP. Once the choice is visible
          // in the saved list, a subsequent remote change must win.
          batch.edits = batch.edits.filter(edit => !edit.settled && batch.shown.includes(edit.id) !== favourites.includes(edit.id))
          this.showFavourites(batch)
        } else this.set({ favourites })
        break
      }
      case 'SERVER_ORDER_UPDATE': {
        const kept = d as ServerOrder, now = this.data.serverOrder
        if (now && kept.revision > now.kept.revision) this.set({ serverOrder: { ...now, kept } })
        break
      }
      case 'CLOSED_DMS_UPDATE':
        for (const key of this.notificationWrites.keys()) if (key.startsWith('dm:')) this.notificationWrites.delete(key)
        this.set({ closedDms: (d as { closed_dms: Record<string, number> }).closed_dms })
        break
      case 'SESSION_LINKS': {
        const counts = d as Record<string, number>
        // Only of a chat on screen, or whose own number moved, is the list asked for again; the rest read the counts.
        const stale = Object.entries(this.data.linked).flatMap(([id, list]) => (this.shown.has(id) || list.length !== (counts[id] ?? 0) ? [id] : []))
        this.set({ links: counts })
        for (const id of stale) void this.loadLinks(id).catch(() => {})
        break
      }
      case QUEUE_EVENT:
        receiveQueue(d)
        break
      case 'INBOX_ALERTS_UPDATE':
        this.receiveInboxAlerts(d)
        break
      case 'SESSION_STATE': {
        const state = this.data.state
        if (this.data.pendingAccess || !state) break
        // Late frames can name a thread that is no longer in the member's lists.
        if (!d.removed && state.hub_owner === false && !byId(state.threads, d.id) && !byId(state.channels, d.id)) break
        this.updateSession(d.id, d.removed ? undefined : sampleRun(activitySummary(d as SessionSummary), this.data.online ? d.server_time_ms : undefined, this.data.sessions[d.id]))
        break
      }
      // A form began to wait for him, or was sent, closed or dismissed (open-forms.ts).
      case 'WORKSPACE_FORM': {
        this.receiveForm(d.thread_id, d.id, d.form)
        break
      }
      case 'DM_CALL': {
        const state = this.data.state
        if (!state) break
        const rest = (state.dm_calls ?? []).filter((c) => c.channel_id !== d.channel_id)
        this.set({ state: { ...state, dm_calls: d.people.length ? [...rest, d] : rest } })
        break
      }
      case 'FRIEND_WAITING': {
        this.setFriends(this.data.friends?.map((f) => (f.channel_id === d.channel_id ? { ...f, waiting: d.waiting } : f)))
        break
      }
      case 'COMPUTERS': {
        if (this.data.state) this.set({ state: { ...this.data.state, computers: d.computers } })
        break
      }
      case 'FULL_ACCESS': {
        if (this.data.state) this.set({ state: { ...this.data.state, full_access: d.full_access } })
        break
      }
      case 'VOICE_STATE_UPDATE': {
        const state = this.data.state
        if (!state) break
        const rest = (state.voice_states ?? []).filter((v) => v.user_id !== d.user_id)
        this.set({ state: { ...state, voice_states: d.channel_id ? [...rest, d] : rest } })
        break
      }
      case 'PRESENCE_UPDATE': {
        if (this.data.state) this.present.set(d.user_id, keepSame(this.presence(d.user_id), d))
        break
      }
      case 'USER_SETTINGS_UPDATE': {
        const state = this.data.state
        if (state) this.set({ state: { ...state, user_status: d } })
        break
      }
      // What he set on another of his devices: that part of the state, as the hub has it now.
      case 'STATE_UPDATE': {
        const state = this.data.state, { privacy, link_previews, help_in_bar } = d as Pick<HubState, 'privacy' | 'link_previews' | 'help_in_bar'>
        if (state) this.set({ state: { ...state, ...(privacy && { privacy }), ...(link_previews !== undefined && { link_previews }) } })
        if (help_in_bar !== undefined) this.showHelpInBar(help_in_bar)
        break
      }
      case 'LOGIN_NEWS':
        if (this.data.state) this.set({ state: { ...this.data.state, login_news: d.news } })
        break
      // The hub's owner turned recording of how he uses the app on or off (telemetry.ts).
      case 'TELEMETRY': {
        const state = this.data.state
        if (state) this.set({ state: { ...state, telemetry: d.on === true, ...(typeof d.gen === 'number' && { telemetry_gen: d.gen }) } })
        break
      }
      case 'NOTIFICATION_SETTINGS_UPDATE': {
        this.notificationWrites.delete(d.scope_id)
        const state = this.data.state
        const n = state?.notifications
        if (state && n) this.set({ state: { ...state, notifications: { ...n, settings: { ...n.settings, [d.scope_id]: { level: d.level, muted_until: d.muted_until } } } } })
        // A direct chat counts only while it is not muted.
        if (isDm(this.channel(d.scope_id))) this.askMentions(d.scope_id, this.data.seen[d.scope_id] ?? '0', true)
        break
      }
      case 'THREAD_MEMBER_UPDATE':
        this.notificationWrites.delete(`thread:${d.id}`)
        this.threadMember(d.id, d.joined)
        break
      case 'USER_GUILD_SETTINGS_UPDATE':
        this.notificationWrites.delete(`hide:${d.guild_id}`)
        this.hideMuted(d.guild_id, d.hide_muted_channels)
        break
      case 'REQUEST_CREATE':
      case 'REQUEST_UPDATE':
        this.upsertRequest(d as HubRequest)
        break
      case 'CONFIRM_ON':
        if (this.data.state && Array.isArray(d?.devices)) this.set({ state: { ...this.data.state, confirm_on: d.devices } })
        break
      case 'GENERAL_AGENT_CHANGED':
        this.generalChanged()
        break
      case 'HOME_AGENT':
        // The first agent of Home comes with the read on its way, which also says where it answers. Without that
        // #general would be a channel with neither the first steps nor an agent for a moment, and leap twice.
        if (!replay && this.data.online && this.generalCovered?.() === false) break
        if (this.data.state) this.set({ state: { ...this.data.state, agent: d.agent } })
        break
      case 'GUILD_AGENTS': {
        const state = this.data.state
        if (!state?.unattended_guilds) break
        const others = state.unattended_guilds.filter((id) => id !== d.guild_id)
        this.set({ state: { ...state, unattended_guilds: d.attended ? others : [...others, d.guild_id] } })
        break
      }
      // Talk was set up, or taken away.
      case 'TALK_BOT':
        if (this.data.state) this.set({ state: { ...this.data.state, talk: d.user_id } })
        break
      case 'MACHINES_UPDATE':
        if (this.ownsFleet()) this.setFleet(d as MachineSummary[])
        break
      case 'TYPING_STOP':
        this.stopTyping(d.channel_id, d.user_id)
        break
      case 'TYPING_START': {
        // A notice lasts ten seconds; one from before this window showed the channel says what is left.
        const lasts = typeof d.expires_in_ms === 'number' ? Math.max(0, Math.min(10_000, d.expires_in_ms)) : 10_000
        const known = this.data.typing[d.channel_id]?.[d.user_id] ?? 0
        this.setTyping(d.channel_id, { ...(this.data.typing[d.channel_id] ?? {}), [d.user_id]: Math.max(known, performance.now() + lasts) })
        break
      }
      default:
        this.passedOn = true
    }
    if (replay) return
    this.emit(t, d)
  }

  // After a reconnect: refetch state and every loaded channel.
  // His servers in his own order, wherever they are listed (the rail, Jump, Search); the admin server keeps the
  // last place. Older hubs only send the one.
  private orderedGuilds?: { from: Guild[] | undefined; by: Data['serverOrder']; list: Guild[] }
  guilds(): Guild[] {
    const { state, serverOrder } = this.data
    if (!state) return []
    const from = state.guilds
    if (!from?.length) return [{ ...state.guild, icon: null }]
    if (this.orderedGuilds?.from !== from || this.orderedGuilds.by !== serverOrder) {
      const byId = new Map(from.map((g) => [g.id, g]))
      const list = serversOf(this.serverItems()).map((id) => byId.get(id)!)
      const admin = from.find((g) => g.id === state.admin_guild_id)
      this.orderedGuilds = { from, by: serverOrder, list: admin ? [...list, admin] : list }
    }
    return this.orderedGuilds.list
  }

  /** His servers and folders as they stand in the rail, the admin server apart. */
  serverItems(): ServerItem[] {
    const { state, serverOrder } = this.data
    const ids = (state?.guilds ?? []).map((g) => g.id)
    const steps = serverOrder?.steps ?? []
    const items = steps.reduce<readonly ServerItem[]>(afterStep, withServers(serverOrder?.kept.items ?? [], ids))
    return shownOrder(items, ids.filter((id) => id !== state?.admin_guild_id))
  }

  guildOf(channelId: string): string | undefined {
    const channel = this.channel(channelId)
    // The viewer may have no primary guild. Direct messages belong to @me
    // even when a channel arrives without the snapshot's guild_id.
    return isDm(channel) ? DM_GUILD : channel?.guild_id ?? this.data.state?.guild?.id
  }

  // The slash commands he can run in the channel: its server's, where the hub takes one from him (checkCommand in the
  // hub's client-api.ts). Agents take no direct messages. The same list each time, until it or his rights change.
  commandsFor(channelId: string): Command[] {
    const state = this.data.state
    // A guest gives an agent no word, by no way.
    if (isGuest(state)) return NO_COMMANDS
    const channel = this.channel(channelId)
    if (channel && (isDm(channel) || !can(P.USE_APPLICATION_COMMANDS, channel))) return NO_COMMANDS
    const guild = this.guildOf(channelId)
    const all = (guild ? state?.guildCommands?.[guild] : undefined) ?? state?.commands ?? NO_COMMANDS
    const may = (c: Command) => c.default_member_permissions == null || can(BigInt(c.default_member_permissions) || P.ADMINISTRATOR, channel)
    if (all.every(may)) return all
    const mine = all.filter(may), kept = this.myCommands.get(all) ?? []
    const same = kept.find((list) => list.length === mine.length && list.every((c, i) => c === mine[i]))
    if (!same) this.myCommands.set(all, [...kept, mine])
    return same ?? mine
  }
  // Each choice once: two chats that stand side by side may allow him different ones.
  private myCommands = new WeakMap<Command[], Command[][]>()

  // Output-only view: the viewer's own choice, or else what the thread's bot says it is. A locked thread is not a feed by itself: it stays a chat, with the
  // box for who may manage threads and the locked banner alone for everyone else (perms.ts canSend).
  isOutput(channel: Channel): boolean {
    return this.data.output[channel.id] ?? channel.output ?? false
  }

  private outputWrites = new Map<string, boolean>()
  async setOutput(channel: Channel, output: boolean) {
    const id = channel.id
    const viewer = this.data.viewerVersion
    // Returning to the same account starts a fresh queue. The old request
    // must not claim the new selection or surface its failure here.
    const key = `${viewer ?? 0}:${id}`
    const pending = this.outputWrites.has(key)
    this.outputWrites.set(key, output)
    if (pending) return
    const user = this.data.state?.me.id
    try {
      while (viewer === this.data.viewerVersion && this.data.state?.me.id === user && this.channel(id)) {
        const next = this.outputWrites.get(key)!
        try {
          // Kept only where it differs from what the thread is by itself.
          const chosen = next === (this.channel(id)?.output ?? false) ? null : next
          await orNotDone(api.setOutput(id, chosen), 'The view was not changed.')
          if (viewer !== this.data.viewerVersion || this.data.state?.me.id !== user || !this.channel(id)) return
          this.apply('OUTPUT_VIEW', { id, output: chosen })
        } catch (error) {
          if (viewer === this.data.viewerVersion && this.data.state?.me.id === user && this.channel(id)) this.fail(error)
        }
        if (this.outputWrites.get(key) === next) break
      }
    } finally { this.outputWrites.delete(key) }
  }

  // The forms that wait in one thread, from its Workspace's list.
  private async readForms(thread: string) {
    if (!this.data.state?.features?.includes('workspace-forms')) return
    const same = this.viewerGuard()
    const { items } = await call<{ items: Array<{ id: string; title: string; machine: string; updated_at: string; form?: ItemForm; mail?: ItemMail }> }>(`/client/threads/${thread}/workspace`).catch(() => ({ items: [] }))
    const channel = this.channel(thread)
    if (!same() || !channel || !canSend(channel)) return
    for (const { id, title, machine, updated_at: at, form, mail } of items) if (mail && this.data.state?.hub_owner && (mail.state === 'waiting' || mail.state === 'unsure')) this.receiveForm(thread, id, { thread_id: thread, id, title, machine, v: mail.v, asks: 1, owed: 1, at, kind: 'email', ...(mail.state === 'unsure' && { unsure: true }) })
    else if (form?.state === 'open' && form.owed && !form.dismissed) this.receiveForm(thread, id, { thread_id: thread, id, title, machine, v: form.v, asks: form.asks, owed: form.owed, at })
  }
  /** Whether this item's form waits for him: its row, or null. */
  receiveForm(thread: string, id: string, form: OpenForm | null) {
    const state = this.data.state
    if (!state) return
    const rest = (state.forms ?? []).filter((f) => f.thread_id !== thread || f.id !== id)
    if (form || rest.length !== (state.forms?.length ?? 0)) this.set({ state: { ...state, forms: form ? [...rest, form].sort((a, b) => a.at.localeCompare(b.at)) : rest } })
  }
  receiveInboxAlerts(receipt: { viewer: string; revision: number; keys: string[] }) {
    const state = this.data.state
    if (!state?.inbox_alerts || receipt.viewer !== `${state.bot.id}:${state.me.id}` || receipt.revision <= state.inbox_alerts.revision) return
    this.set({ state: { ...state, inbox_alerts: { revision: receipt.revision, keys: receipt.keys } } })
  }

  // What a press did, or that it failed and why. The last one said is the one shown; the call's answer
  // takes back its own and no other. A failure that offers something to press comes back after it.
  private covered: Notice | null = null
  /** What one press took away, said with the way back. `notDone`: what a refusal of that means. */
  offerBack(text: string, back: () => Promise<unknown>, notDone: string) {
    const viewer = this.viewerGuard()
    this.notice(text, { label: 'Undo', run: () => { if (viewer()) void orNotDone(back(), notDone).catch((e) => { if (viewer()) this.failed(e) }) } })
  }

  notice(text: string, action?: NoticeAction, more?: NoticeMore) {
    return this.tell({ text, ...(action && { action }), ...more })
  }
  fail(why: unknown, { action, ...more }: NoticeMore & { action?: NoticeAction } = {}) {
    const text = failureText(why)
    // He called it off himself: there is nothing to say.
    if (!text) return () => {}
    return this.tell({ text, bad: true, ...(action && { action }), ...more })
  }
  // Several end together with the line they went out on: one read is for them all.
  private unsureRead: ReturnType<typeof setTimeout> | undefined
  private unsure = onUnsure(() => {
    this.unsureRead ??= setTimeout(() => {
      this.unsureRead = undefined
      // Without the hub all is read anyway, once it is back.
      if (!this.data.online || !this.data.state) return
      void this.insist(() => this.loadState(true))
      for (const id of this.shown.keys()) void this.loadMessages(id, { refresh: true, inPlace: true }).catch(() => {})
    }, 1000)
  })
  private outlived = onOutlived((words) => {
    if (![this.covered, this.data.notice].some((n) => n?.action === RELOAD)) this.fail(words, { action: RELOAD })
  })
  /** For a .catch(), with nothing to add. */
  readonly failed = (why: unknown) => void this.fail(why)
  private tell(notice: Notice) {
    const last = this.data.notice
    if (last?.bad && last.action) this.covered = last
    this.set({ notice })
    if (notice.bad) redNote(notice.text)
    return () => this.clearNotice(notice)
  }
  /** What failed in this chat is done after all. */
  madeGood(chat: string) { for (const n of [this.covered, this.data.notice]) if (n?.bad && n.chat === chat) this.clearNotice(n) }
  /** He left this chat: what was said for it alone goes. */
  leftChat(chat: string) { for (const n of [this.covered, this.data.notice]) if (n?.here && n.chat === chat) this.clearNotice(n) }
  clearNotice(notice: Notice) {
    if (this.covered === notice) this.covered = null
    if (this.data.notice !== notice) return
    this.set({ notice: this.covered })
    this.covered = null
  }

  // A result belongs to the window that asked for it: with that one closed there is nowhere to say it.
  private noticeOwner = 0
  private noticesDrawn = 0
  ownNotices() {
    this.noticeOwner++
    this.noticesDrawn++
    return () => { this.noticeOwner++; this.noticesDrawn--; this.dropNotices() }
  }
  /** Something to press stands before him. Said while nothing draws it (a card in the app's place), it neither shows nor goes by itself. */
  noticeStands = () => this.noticesDrawn > 0 && this.data.notice !== null && this.data.notice.action !== RELOAD
  private dropNotices() { this.covered = null; if (this.data.notice) this.set({ notice: null }) }
  noticeWindow() {
    const owner = this.noticeOwner
    return () => owner === this.noticeOwner
  }

  upsertScheduled(s: Schedule) {
    this.scheduleChanges?.add(s.id)
    const rest = this.data.scheduled.filter((x) => x.id !== s.id)
    this.set({ scheduled: waiting(s) ? sortScheduled([...rest, s]) : rest })
  }

  upsertReminder(reminder: Reminder) {
    this.scheduleChanges?.add(reminder.id)
    this.set({ reminders: sortReminders([reminder, ...(this.data.reminders ?? []).filter((r) => r.id !== reminder.id)]) })
  }

  // The bookmarked message ids, built once per change of the list: every message row asks.
  private saved: { of: Bookmark[] | null; ids: Set<string> } = { of: null, ids: new Set() }
  isBookmarked(messageId: string) {
    const list = this.data.bookmarks
    if (this.saved.of !== list) this.saved = { of: list, ids: new Set(list?.map((b) => b.message.id)) }
    return this.saved.ids.has(messageId)
  }

  // A change to the bookmark list, made here or heard live. `pending`: on its way to the hub.
  private editBookmarks(key: string, change: (list: Bookmark[]) => Bookmark[], pending = false) {
    const made = this.saves.make(key, change, pending)
    if (this.data.bookmarks) this.set({ bookmarks: change(this.data.bookmarks) })
    return made
  }

  private async loadBookmarks(key: symbol) {
    const asked = this.saves.ask()
    let list: Bookmark[]
    try {
      list = (await api.bookmarks()).bookmarks
    } catch (error) {
      this.saves.fail(asked)
      throw error
    }
    if (this.inboxLoads.get('bookmarks') !== key) return this.saves.fail(asked)
    this.bookmarkReads++
    this.land({ bookmarks: this.saves.land(asked, list) })
  }
  private bookmarkReads = 0

  upsertBookmark(bookmark: Bookmark) {
    this.editBookmarks(`saved:${bookmark.message.id}`, save(bookmark))
    if (!this.data.bookmarks) this.set({ bookmarks: [bookmark] })
  }

  /** Taken off his list, where the message itself is not at hand to be saved again: it can come back to its place. */
  async removeBookmark(row: Bookmark) {
    const viewer = this.viewerGuard(), channel = row.channel.id, message = row.message.id
    await this.toggleBookmark(channel, message)
    if (!viewer() || this.data.bookmarks?.some((b) => b.message.id === message)) return
    this.notice('Bookmark removed', { label: 'Undo', run: () => {
      if (!viewer()) return
      void orNotDone(api.bookmark(channel, message, true, row.saved_at), 'The bookmark is not back.')
        .then((saved) => { if (viewer() && saved) this.upsertBookmark(saved) }, (e) => { if (viewer()) this.failed(e) })
    } })
  }

  /** `done` once the hub has it. Where it stood it can come back to, with nothing said in the chat. */
  async unpin(channelId: string, messageId: string, done?: () => void) {
    const viewer = this.viewerGuard()
    await orNotDone(api.pin(channelId, messageId, false), 'The message was not unpinned.')
    done?.()
    if (viewer()) this.notice('Message unpinned', { label: 'Undo', run: () => {
      if (viewer()) void orNotDone(api.pin(channelId, messageId, true, true), 'The message is not pinned again.').catch((e) => { if (viewer()) this.failed(e) })
    } })
  }

  async toggleBookmark(channelId: string, messageId: string) {
    const epoch = this.accountEpoch
    const was = this.data.bookmarks?.find((b) => b.message.id === messageId)
    const key = `saved:${messageId}`
    if (!was) {
      // It shows at once with what this device has of the message; the hub's own row takes its place.
      const message = this.data.bookmarks && this.data.messages[channelId]?.list.find((m) => m.id === messageId), place = this.channel(channelId)
      const shown = message && place ? this.editBookmarks(key, save({ message, channel: { id: place.id, name: place.name ?? null, type: place.type, parent_id: place.parent_id ?? null }, saved_at: new Date().toISOString() }), true) : undefined
      try {
        const saved = await orNotDone(api.bookmark(channelId, messageId, true), 'The message was not bookmarked.')
        // Taken away again meanwhile, or told live: that is newer than this answer.
        if (epoch !== this.accountEpoch || shown && !this.saves.has(key, shown)) return
        if (saved) this.upsertBookmark(saved)
        else if (shown) this.saves.taken(key, shown)
      } catch (error) {
        if (epoch === this.accountEpoch && shown && this.saves.has(key, shown)) {
          this.saves.drop(key, shown)
          if (this.data.bookmarks) this.set({ bookmarks: unsave(messageId)(this.data.bookmarks) })
        }
        throw error
      }
      return
    }
    const reads = this.bookmarkReads
    let made: { taken: number } | undefined
    await this.choose(
      () => { made = this.editBookmarks(key, unsave(messageId), true) },
      () => {
        if (!made || !this.saves.has(key, made)) return
        this.saves.drop(key, made)
        // A list read since the click is newer than the row it took away: whether the hub still has
        // the row (or still shows it to him) is for a new read to say, not for the old copy.
        if (reads !== this.bookmarkReads || !givenBack(this.channel(channelId))) void this.loadInboxList('bookmarks').catch(() => {})
        else if (this.data.bookmarks) this.set({ bookmarks: save(was)(this.data.bookmarks) })
      },
      () => orNotDone(api.bookmark(channelId, messageId, false), 'The bookmark was not removed.'),
    )
    if (made) this.saves.taken(key, made)
  }

  // Only an accepted list read can carry a pending action to an identical
  // copy. A socket replacement or an omission breaks the chain permanently.
  private refreshedReminders(rows: Reminder[]) {
    const changingReminders = { ...this.data.changingReminders }
    for (const [id, prior] of Object.entries(changingReminders)) {
      if (prior === 'retired') continue
      const matches = rows.filter(r => r.id === id)
      const next = matches[0]
      changingReminders[id] = this.data.reminders?.includes(prior) && matches.length === 1 && next && sameFields(prior, next)
        ? next : 'retired'
    }
    const reminderNotes: NonNullable<Data['reminderNotes']> = {}
    for (const [id, note] of Object.entries(this.data.reminderNotes ?? {})) {
      const matches = rows.filter(r => r.id === id)
      if (this.data.reminders?.includes(note.row) && matches.length === 1 && sameFields(note.row, matches[0])) reminderNotes[id] = { ...note, row: matches[0]! }
    }
    return { reminders: sortReminders(rows), changingReminders, reminderNotes }
  }

  // Cancel, Done and Later share one outstanding write across both panels.
  // The outcome follows identical refreshed copies of the row, success or
  // refusal. The hub refuses an occurrence another device changed first.
  /** Ends in false when it was not done: the row says why. */
  async changeReminder(asked: Reminder, at?: number): Promise<false | void> {
    const { id } = asked
    const row = this.data.reminders?.find(r => sameThing(r, asked))
    if (this.data.changingReminders?.[id] || !row || !this.data.reminders) return
    if (this.data.reminders.some(r => r !== row && r.id === id)) return
    const viewer = this.viewerGuard()
    const { [id]: _note, ...notes } = this.data.reminderNotes ?? {}
    this.set({ changingReminders: { ...this.data.changingReminders, [id]: row }, reminderNotes: notes })
    const expect = row.source && { status: row.source.status, next_at: row.source.next_at, last_run_at: row.source.last_run_at }
    const current = () => {
      const target = this.data.changingReminders?.[id]
      return viewer() && target && target !== 'retired' && this.data.reminders?.includes(target)
    }
    try {
      if (at === undefined) {
        const reply = await api.forget(id, 200, expect)
        if (!viewer()) return
        const confirmed = !!reply && typeof reply === 'object' && 'cancelled' in reply && reply.cancelled === id
        // The hub's event may have taken the row already.
        if (confirmed && row.source) this.notice(row.source.status === 'pending' ? 'Reminder cancelled' : 'Reminder done', { label: 'Undo', run: () => {
          if (!viewer()) return
          const back = row.source!.status !== 'pending' ? api.undismiss(id) : api.remind({ channel_id: row.channel_id, message_id: row.message_id, at: row.at, ...(row.note && { content: row.note }) })
          back.then(s => { if (viewer()) this.upsertReminder(toReminder(s)) }, e => { if (viewer()) this.fail(because('The reminder is not back.', e)) })
        } })
        if (!current()) return
        if (!confirmed) throw new Error('The hub did not confirm this removal.')
        this.dropReminder(id)
      } else {
        const reply = await api.snooze(id, at, 200, expect)
        if (!current()) return
        if (!matchesSnooze(row, at, reply)) {
          throw new Error('The hub did not confirm this reminder.')
        }
        this.upsertReminder(toReminder(reply))
      }
    } catch (error) {
      if (!viewer()) return
      const now = error instanceof ApiError && error.status === 409 ? changedReminder(row, error.body) : undefined
      if (now !== undefined) {
        if (current()) {
          if (now) this.upsertReminder(toReminder(now))
          else this.dropReminder(id)
        }
        const shown = this.data.reminders?.filter(r => r.id === id) ?? []
        if (shown.length === 1) this.noteReminder(shown[0]!, reminderChanged, true)
      } else if (current()) {
        // An answer that did not confirm it says so itself: whether it was done is not known then.
        const notDone = at !== undefined ? 'Not moved.' : row.source?.status === 'pending' ? 'Not cancelled.' : 'Not marked done.'
        this.noteReminder(this.data.changingReminders![id] as Reminder, failureText(error instanceof ApiError ? notDoneFor(error, notDone) : error), false)
        return false
      }
    } finally {
      if (viewer()) {
        const { [id]: _, ...rest } = this.data.changingReminders ?? {}
        this.set({ changingReminders: rest })
      }
    }
  }

  private noteReminder(row: Reminder, text: string, changed: boolean) {
    this.set({ reminderNotes: { ...this.data.reminderNotes, [row.id]: { row, text, changed } } })
  }

  dropReminder(id: string) {
    this.scheduleChanges?.add(id)
    this.set({ reminders: (this.data.reminders ?? []).filter((r) => r.id !== id) })
  }



  // Inbox and the chat can both show the same action, and either can remount.
  async decide(id: string, send: (active: () => boolean) => Promise<void>) {
    if (this.data.deciding?.[id] || this.data.state?.hub_owner === false) return
    const key = Symbol()
    const active = () => this.data.deciding?.[id] === key
    this.set({ deciding: { ...this.data.deciding, [id]: key } })
    try {
      await send(active)
    } finally {
      if (active()) {
        const { [id]: _, ...rest } = this.data.deciding ?? {}
        this.set({ deciding: rest })
      }
    }
  }

  upsertRequest(request: HubRequest) {
    if (this.data.state?.hub_owner === false) return
    if (request.status === 'pending' && this.data.requests.some(r => r.id === request.id && r.status !== 'pending')) return
    this.set({ requests: [request, ...this.data.requests.filter((r) => r.id !== request.id)].sort((a, b) => b.created_at - a.created_at) })
  }

  // The hub sends the whole list again whenever it changes. A list asked for crosses such an
  // update on a busy machine: one that comes back after an update is older than it, and is left.
  private servicesHeard = 0
  private replicasHeard = 0

  // An accepted list, delta or access reset can interrupt a confirmation
  // even when the next render will see the original unit again.
  private serviceListeners = new Set<() => void>()
  onServices(check: () => void) {
    this.serviceListeners.add(check)
    return () => { this.serviceListeners.delete(check) }
  }

  private serviceRead = 0
  private serviceLanded = 0
  async loadServices(again = true): Promise<void> {
    if (!this.ownsFleet()) return
    const viewer = this.data.viewerVersion
    const read = ++this.serviceRead
    const heard = this.servicesHeard
    const copies = this.replicasHeard
    const current = () => viewer === this.data.viewerVersion && this.ownsFleet() && read >= this.serviceLanded
    let reply: Awaited<ReturnType<typeof api.services>>
    try {
      reply = await api.services()
    } catch (error) {
      // A superseded failure must not put an error above a newer list.
      if (current() && heard === this.servicesHeard) throw error
      return
    }
    if (!current()) return
    const { services, host, replicas } = reply
    this.serviceLanded = read
    if (heard === this.servicesHeard) this.land({ services, servicesHost: host, ...(copies === this.replicasHeard && { replicas: sampleReplicas(this.data.replicas, replicas, performance.now()) }) })
    else {
      this.set({ servicesHost: host })
      // What it heard meanwhile was of a few of them: the rest is as old as before.
      if (again) return this.loadServices(false)
    }
  }

  // The action's answer is a list like any read's, ordered with them by when it was asked for: a read
  // sent before it is older, one sent after it (a reconnect) is newer. Neither the answer nor the read
  // outranks the other by arriving last.
  async controlService(unit: string, verb: ServiceVerb): Promise<ServiceOutcome | undefined> {
    if (!this.ownsFleet() || !this.data.services?.some(s => s.unit === unit)) return
    const viewer = this.data.viewerVersion
    const read = ++this.serviceRead
    const heard = this.servicesHeard
    const { services, outcome } = await api.serviceControl(unit, verb)
    if (viewer !== this.data.viewerVersion || !this.ownsFleet()) return
    if (read < this.serviceLanded) return outcome
    this.serviceLanded = read
    if (heard === this.servicesHeard) this.set({ services })
    return outcome
  }

  private linkReads = new Map<string, symbol>()
  async loadLinks(channelId: string) {
    if (isGuest(this.data.state)) return
    const access = this.data.accessVersion
    const read = Symbol()
    this.linkReads.set(channelId, read)
    try {
      const { links } = await api.links(channelId)
      if (!this.stands(access) || (access !== this.data.accessVersion && !this.channel(channelId)) || this.linkReads.get(channelId) !== read) return
      const counts = { ...this.data.links, [channelId]: links.length }
      this.land({ linked: { ...this.data.linked, [channelId]: links }, links: counts })
    } finally {
      if (this.linkReads.get(channelId) === read) this.linkReads.delete(channelId)
    }
  }


  private stateRetry: number | undefined
  // A later live arrival can hide a suppressed message behind a current
  // tail. Reconcile only changed, still-readable histories on screen.
  private readChanged(previous: HubState, state: HubState) {
    for (const id of this.shown.keys()) {
      const page = this.data.messages[id]
      const version = historyVersion(state, id)
      if (!this.channel(id) || !page) continue
      // The change can also have overtaken a saved page's catch-up, which would stay behind. One
      // still on its way is followed by another. A chat refused while access was away may open now.
      const behind = !!(page.staleFrom || page.initialFailed) && !this.catchUps.get(id)?.retry
      if (!behind && (page.loading || !version || version === historyVersion(previous, id) || page.readAt === version)) continue
      void this.loadMessages(id, { refresh: true, inPlace: true }).catch(() => {})
    }
  }

  // An import put messages in without an event for each: the state names the chats. Without the hub it is read again
  // with everything else, once the hub is back.
  private async readImported(before = this.data.state, delay: number = RETRY_MS[0]): Promise<void> {
    try {
      await this.loadState()
    } catch {
      window.setTimeout(() => { if (this.data.online) void this.readImported(before, Math.min(delay * 2, RETRY_MS[1])) }, delay)
      return
    }
    if (before && this.data.state) this.readChanged(before, this.data.state)
  }

  private retryState(delay = 2000) {
    window.clearTimeout(this.stateRetry)
    this.stateRetry = window.setTimeout(() => {
      if (this.data.online) void this.loadState().catch(() => this.retryState(Math.min(delay * 2, 30_000)))
    }, delay)
  }

  // What stands on the screen as true until it is read again, and has no Retry of its own: read until an answer comes.
  private async insist(read: () => Promise<unknown>, delay = 2000) {
    const viewer = this.data.viewerVersion
    await read().catch(() => window.setTimeout(() => { if (viewer === this.data.viewerVersion && this.data.online) void this.insist(read, Math.min(delay * 2, 30_000)) }, delay))
  }

  /** After a reconnect (`focus`: a new hub connection, whose focus reply carries the live runs) or a missed frame. */
  async resync(focus = false) {
    const start = this.first
    this.first = false
    this.wholeStart = undefined
    this.withState.clear()
    this.gaps++
    // HELLO can invalidate the first link read before a row has ever been
    // cached. Its mounted view won't run its channel-change effect again.
    const links = new Set(this.linkReads.keys())
    for (const id of this.shown.keys()) if (this.data.linked[id] || this.data.links[id]) links.add(id)
    const from = this.data.accessVersion, to = (from ?? 0) + 1
    if (start) this.start = { from, to }
    this.set({ accessVersion: to, ...(Object.keys(this.data.opened).length && { opened: {} }) })
    if (!start) this.askBeside()
    const beside = [...this.beside]
    forgetMissingImages()
    let stateIn = () => {}
    if (beside.length) chatsFirst(beside.map(([id]) => id), [new Promise<void>((done) => { stateIn = done }), ...beside.map(([, one]) => one.page)])
    this.emit('RESYNC', { focus })
    const previous = this.data.state, answered = this.stateReadAfterNow()
    // A state load that fails is tried again, and does not hold back the messages.
    window.clearTimeout(this.stateRetry)
    const resuming = this.resuming = Symbol()
    await this.loadState(true).catch(() => this.retryState())
    stateIn()
    for (const id of links) if (this.channel(id)) void this.loadLinks(id).catch(() => {})
    // A failed read batch may be the last action in the old chat. No new
    // read in the current chat should be needed to send it again.
    this.flushReads()
    const next = this.data.state
    const prior = previous?.history, current = next?.history
    // By an answer asked for since, not by the object: one in which nothing changed brings the history it had
    // (state-reader.ts), and one asked for before the gap knows nothing of what came in it.
    const comparable = prior && current && answered() && prior.instance === current.instance && previous?.me.id === next?.me.id
    const first: string[] = [], rest: string[] = []
    for (const [id, page] of Object.entries(this.data.messages)) {
      if (this.shown.has(id)) first.push(id)
      // Keep the stale marker until the next open. A history checkpoint covers
      // ordinary message mutations, not private replies or pending local sends.
      else if (!(comparable && page.staleFrom && !page.loading && !page.waiting?.length && !page.overdue && !page.list.some((m) => m.local) &&
        !this.data.privateReplies[id]?.length && page.readAt && page.readAt === historyVersion(next, id))) rest.push(id)
    }
    const refresh = async (id: string) => {
      // Its first page is still on the way: it shows, and then the page is read again.
      if (this.stands(from) && (this.initialPages.has(id) || this.catchUpReads.has(id))) return void this.refreshAfter.add(id)
      try { await this.loadMessages(id, { refresh: true, inPlace: this.shown.has(id) }) }
      catch { /* The chat owns its retry. */ }
    }
    // Release only the loads this resync inherited. A new greeting takes
    // their ownership too. Show no idle frame before the visible refresh.
    const started: Promise<void>[] = []
    this.batch(() => {
      if (this.resuming === resuming) {
        this.resuming = undefined
        for (const [id, request] of this.pendingEarlier) {
          if (request.waiting) this.refreshAfter.delete(id)
          if (!this.data.messages[id]?.kept || !request.eligible()) this.cancelEarlier(id)
        }
      }
      for (const id of first) started.push(refresh(id))
    })
    await Promise.all(started)
    this.dropBeside(beside)
    let at = 0
    const worker = async () => {
      while (at < rest.length && this.data.online) {
        const id = rest[at++]!
        if (this.data.messages[id]) await refresh(id)
      }
    }
    await Promise.all(Array.from({ length: Math.min(rest.length, 3) }, worker))
  }
}

// Events that only set something in the state, so applying one twice changes nothing.
// New messages as they arrive, for the in-app notification.
const incoming = new Set<(message: Message) => void>()
export const onIncoming = (listener: (message: Message) => void) => {
  incoming.add(listener)
  return () => void incoming.delete(listener)
}

// What may change what he may read: then everything is asked for again.
const RIGHTS = new Set(['ACCESS_CHANGED', 'CHANNEL_PERMISSIONS_UPDATE', 'GUILD_MEMBER_REMOVE'])
const REPLAYED = new Set(['WORKSPACE_FORM', 'LOGIN_NEWS', 'HOME_AGENT', 'GUILD_AGENTS', 'TALK_BOT', 'MESSAGE_ACK', 'THREAD_CREATE', 'THREAD_UPDATE', 'THREAD_COUNT', 'THREAD_DELETE', 'CHANNEL_CREATE', 'CHANNEL_UPDATE', 'CHANNEL_DELETE', 'CHANNEL_PERMISSIONS_UPDATE', 'GUILD_UPDATE', 'GUILD_ROLE_CREATE', 'GUILD_ROLE_UPDATE', 'GUILD_ROLE_DELETE', 'GUILD_MEMBER_ADD', 'GUILD_MEMBER_UPDATE', 'GUILD_MEMBER_REMOVE', 'MACHINE_ICONS_UPDATE', 'USER_UPDATE', 'OUTPUT_VIEW', 'OPEN_LISTS', 'TIPS', 'FAVOURITES_UPDATE', 'CLOSED_DMS_UPDATE', 'SESSION_LINKS', 'NOTIFICATION_SETTINGS_UPDATE', 'USER_GUILD_SETTINGS_UPDATE', 'USER_SETTINGS_UPDATE', 'STATE_UPDATE', 'TELEMETRY', 'PRESENCE_UPDATE', 'VOICE_STATE_UPDATE', 'DM_CALL', 'FULL_ACCESS'])

const sortReminders = (list: Reminder[]) => [...list].sort((a, b) => a.at - b.at)
// A scheduled message still to post, or one that failed and should be seen.
const waiting = (s: Schedule) => s.kind === 'message' && (s.status === 'pending' || s.status === 'failed')
const sortScheduled = (list: Schedule[]) => [...list].sort((a, b) => (a.next_at ?? Infinity) - (b.next_at ?? Infinity))

export { mentionsUser }
// Whether a message raises the red number (src/red-number.ts), for the live count and the Mark unread recount.
function raises(m: Message, state: HubState | null | undefined) {
  const chat = byId(state?.channels ?? [], m.channel_id)
  return Boolean(state && counts(m, state.me.id, rolesHere(state, m.channel_id), isDm(chat) ? { muted: mutedNow(state.notifications?.settings[m.channel_id]) } : null))
}

// The roles this person holds in the server a chat is in.
const NO_ROLES: string[] = []
export function rolesHere(state: HubState | null | undefined, channelId: string): string[] {
  if (!state) return NO_ROLES
  const chat = byId(state.channels, channelId) ?? byId(state.threads, channelId)
  // The same list while nothing changed, so a view that reads it is not drawn again for nothing.
  return state.members?.[chat?.guild_id ?? state.guild.id]?.find((m) => m.user_id === state.me.id)?.roles ?? NO_ROLES
}

// The two changes to a bookmark list: a message saved (newest first) and one no longer saved.
const save = (bookmark: Bookmark) => (list: Bookmark[]) => [bookmark, ...list.filter((b) => b.message.id !== bookmark.message.id)].sort((a, b) => b.saved_at.localeCompare(a.saved_at))
const unsave = (messageId: string) => (list: Bookmark[]) => (list.some((b) => b.message.id === messageId) ? list.filter((b) => b.message.id !== messageId) : list)

// The gap of an overdue catch-up: from the last message known to be whole to the first one
// shown after it (a row still being sent has no id of its own yet).
function hole(after: string, list: Message[], gaps: Gap[] | undefined) {
  const before = list.find((m) => !m.local && snowflakeGt(m.id, after))?.id
  if (!before || gaps?.some((g) => g.after === after)) return gaps
  return openGaps(list, [...(gaps ?? []), { after, before }])
}

// Whether the place of this message is among what is loaded: not before it, not past it, not in a hole; and, unless
// `alone`, no hole right after it. (The message itself can be deleted.)
export function reaches(page: ChannelMessages, id: string, alone = false) {
  return !(page.hasMore && snowflakeGt(page.list[0]?.id, id)) && !snowflakeGt(id, page.list.findLast((m) => !m.local)?.id) &&
    !page.gaps?.some((g) => (alone ? snowflakeGt(id, g.after) : !snowflakeGt(g.after, id)) && snowflakeGt(g.before, id))
}

// Gaps whose earlier side is still loaded and whose later side is not reached yet. The message
// a gap was recorded after may itself be gone (deleted): what is loaded before it still counts.
function openGaps(list: Message[], gaps: Gap[] | undefined) {
  if (!gaps?.length) return undefined
  const open = gaps.filter((g) => list.some((m) => !snowflakeGt(m.id, g.after)) && snowflakeGt(g.before, g.after) && !list.some((m) => snowflakeGt(m.id, g.after) && snowflakeGt(g.before, m.id)))
  return open.length ? open : undefined
}

// The row the state holds of a channel as the hub sends it: without what the store keeps apart, and without the
// library's own count of what was ever sent, which nothing here shows and every message moves.
// (Nothing is deleted from it: an object a field was deleted from takes three times the room, and there are thousands.)
function ownRow(row: ChannelIn, held?: Channel): Channel {
  const { last_message_id: _, last_author_id: __, last_message: ___, message_count: ____, count_epoch: _____, count_revision: ______, lifecycle, total_message_sent: _______, ...own } = row as ChannelIn & { total_message_sent?: number }
  // Started on a schedule: that stays as its agent works and rests, so the lists have it with the row and follow nothing else of its life.
  if (lifecycle !== undefined) own.routine = lifecycle === 'live' ? held?.routine ?? false : lifecycle === 'routine'
  return own
}

// A page from the hub is authoritative, including fields that disappeared. Compare the
// final rows in snowflake order so an insertion or deletion doesn't invalidate its neighbours.
function reuseHistory(previous: Message[], next: Message[]) {
  if (!previous.length) return next
  let old = 0
  for (let i = 0; i < next.length; i++) {
    const row = next[i]!
    while (old < previous.length && snowflakeGt(row.id, previous[old]!.id)) old++
    const prior = previous[old]
    if (prior?.id === row.id) {
      if (prior === row || (!prior.local && !row.local && sameFields(prior, row))) next[i] = prior
      old++
    }
  }
  return previous.length === next.length && next.every((m, i) => m === previous[i]) ? previous : next
}

// Later changes only the status and requested time. The Hub separately
// fetches the linked message excerpt, which can change or lose visibility.
const owner = (s: Schedule) => (s as Schedule & { user_id?: unknown }).user_id

// A 409 names the occurrence as the hub has it now: the same reminder (live,
// or null when it has gone), or undefined when the answer is not one.
// Every 409: another device, or the hub firing it first. Says what happened, not who.
const reminderChanged = 'This reminder changed before your action. Here is the latest.'
function changedReminder(row: Reminder, body: unknown): Schedule | null | undefined {
  const source = row.source
  const now = body && typeof body === 'object' && 'schedule' in body ? (body as { schedule: unknown }).schedule : undefined
  if (!source || now === undefined) return undefined
  if (now === null) return null
  if (typeof now !== 'object') return undefined
  const s = now as Schedule
  if (s.id !== row.id || s.kind !== 'reminder' || s.cron !== null || owner(s) !== owner(source) || s.channel_id !== row.channel_id ||
      s.message_id !== row.message_id || s.created_at !== source.created_at) return undefined
  if (s.status !== 'pending' && s.status !== 'done' && s.status !== 'failed') return null
  return Number.isSafeInteger(s.next_at ?? s.last_run_at ?? s.created_at) ? s : undefined
}

function matchesSnooze(row: Reminder, at: number, reply: Schedule) {
  const source = row.source
  if (!source || source.kind !== 'reminder' || (source.status !== 'done' && source.status !== 'failed') || source.id !== row.id ||
      !Number.isSafeInteger(at) || !reply || typeof reply !== 'object') return false
  const { message, ...stored } = reply
  if (message != null) {
    if (!source.message_id || typeof message.content !== 'string') return false
    const author = message.author
    if (author !== null && (typeof author?.id !== 'string' || typeof author.username !== 'string' ||
        (author.global_name !== null && typeof author.global_name !== 'string'))) return false
  }
  const { message: _, ...original } = source
  return sameFields({ ...original, status: 'pending', next_at: at }, stored)
}

function sameFields(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameFields(Reflect.get(a, key), Reflect.get(b, key)))
}

function mergeById(base: Message[], incoming: Message[]) {
  const map = new Map(base.map((m) => [m.id, m]))
  for (const m of incoming) map.set(m.id, { ...map.get(m.id), ...m })
  return [...map.values()].sort((a, b) => (snowflakeGt(a.id, b.id) ? 1 : a.id === b.id ? 0 : -1))
}

export const store = new Store()
lostByReload(store.noticeStands)

/** A person an id in a message's words names, or null. A Discord id the mirror maps to a hub user
 *  (state.user_aliases) is that user. Read live: a view that draws the name follows the state. */
export const nameOfUser = (raw: string) => {
  const state = store.data.state, user = state && userById(state.users, state.user_aliases?.[raw] ?? raw)
  if (!user) return null
  // A computer's own bot is named as its messages are.
  const machine = user.bot ? botMachine(state, user.id) : undefined
  return machine ? agentName(state!.machine_bots, machine) : displayName(user)
}
/** What a person is called now: a message, a reply, an alert and a direct message carry the name they had then. */
export const personName = (user: { id?: string; username: string; global_name?: string | null } | undefined) =>
  displayName((user?.id && store.data.state && userById(store.data.state.users, user.id)) || user)
/** Who is in a voice channel of this server, each once. */
export const callersIn = (state: HubState, guild: string) => [...new Set((state.voice_states ?? []).filter((v) => v.channel_id && (v.guild_id ?? byId(state.channels, v.channel_id)?.guild_id ?? state.guild.id) === guild).map((v) => v.user_id))]
/** A channel or thread an id in a message's words names, or null when he cannot see it. By the index:
 *  a long message can mention hundreds, and each search of the lists passed over every chat. */
export const nameOfChannel = (id: string) => said.name(id)
/** A role of any server here. */
export const roleById = (id: string) => Object.values(store.data.state?.roles ?? {}).flat().find((r) => r.id === id) ?? null
/** Every chat, for a menu to choose one from by its name (nameOfChannel): one made or gone is another menu. */
export const allChats = (state: HubState) => said.chats(state)
const nameIn = (state: HubState | null, id: string) => (state && (byId(state.channels, id) ?? byId(state.threads, id))?.name) ?? null
/** A friend's thread, by his pass. */
const passIn = (state: HubState | null, id: string) => state?.passes?.[id]?.name ?? null
nameWith({ user: nameOfUser, channel: (id) => nameOfChannel(id) ?? passIn(store.data.state, id) })
if (typeof document !== 'undefined') {
  // First of all that hear of it: he sees the page as it is now.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) store.endBurst() })
  document.addEventListener('visibilitychange', () => { if (document.hidden) store.putAway() })
  document.addEventListener('visibilitychange', store.typingShown)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) store.front() })
  window.addEventListener('pagehide', () => store.putAway())
  // An iPhone takes the focus from the app some milliseconds before it hides it, and stops the storage as few after that.
  window.addEventListener('blur', () => { if (iosApp()) store.putAway() })
}

// The names of chats something was told, and a number that changes only when one of them is another now, or gone: whoever
// says them is drawn again with it. Agents rename their threads all day, and a name nobody was told changes nothing.
// Whoever draws again asks again, so what was told is forgotten with each change, and a name that has left the page counts
// no more. Asked for every change of the lists: it makes nothing.
const sameChats = (a: Channel[], b: Channel[]) => a === b || (a.length === b.length && a.every((c, i) => c.id === b[i]!.id))
class ToldNames {
  private told = new Map<string, string | null>()
  private all = false
  private channels: Channel[] = []
  private threads: Channel[] = []
  private passes: HubState['passes']
  private moved = 0
  name = (id: string) => {
    const name = nameIn(store.data.state, id)
    if (!this.told.has(id)) this.told.set(id, name ?? passIn(store.data.state, id))
    return name
  }
  chats(state: HubState) {
    this.all = true
    return [...state.channels, ...state.threads]
  }
  version(state: HubState | null) {
    if (!state || (state.channels === this.channels && state.threads === this.threads && state.passes === this.passes)) return this.moved
    let changed = this.all && !(sameChats(this.channels, state.channels) && sameChats(this.threads, state.threads))
    if (!changed) for (const [id, was] of this.told) if ((nameIn(state, id) ?? passIn(state, id)) !== was) { changed = true; break }
    if (changed) {
      this.moved++
      this.told.clear()
      this.all = false
    }
    this.channels = state.channels
    this.threads = state.threads
    this.passes = state.passes
    return this.moved
  }
}
const said = new ToldNames()
export const nameVersion = (state: HubState | null) => said.version(state)
// A long chat has dozens of parts that say names, and hardly anything a hub tells moves a name: they are asked only once a
// list of chats is another.
const sayers = new Set<() => void>()
let listed: Partial<Pick<HubState, 'channels' | 'threads' | 'passes'>> | null = null
store.subscribe(() => {
  const { state } = store.data
  if (state?.channels === listed?.channels && state?.threads === listed?.threads && state?.passes === listed?.passes) return
  listed = state && { channels: state.channels, threads: state.threads, passes: state.passes }
  for (const tell of sayers) tell()
})
const onLists = (tell: () => void) => { sayers.add(tell); return () => void sayers.delete(tell) }
/** The names of chats for one part of many on the page (a message among a chat's): it alone is drawn again when a name it
 *  says is another now, and not all that says a name. */
export function useOwnNames<C extends { channelName: (id: string) => string | null }>(ctx: C): C {
  const [own] = useState(() => new ToldNames())
  const version = useSyncExternalStore(onLists, () => own.version(store.data.state))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the names are read live; the version says when one changed
  return useMemo(() => ({ ...ctx, channelName: own.name }), [ctx, own, version])
}

// Members get thread events, never the owner's fleet totals. Use the same
// projected sessions as Agents, retaining the hub's order, spelling and status.
function memberMachines(machines: MachineSummary[], sessions: Data['sessions']): MachineSummary[] {
  const totals = new Map<string, MachineSummary>()
  for (const id in sessions) {
    const { machine, state } = sessions[id]!
    if (!machine) continue
    const key = machine.toLowerCase()
    let row = totals.get(key)
    if (!row) {
      row = { name: machine, online: null, running: 0, waiting: 0, failed: 0 }
      totals.set(key, row)
    }
    if (state === 'busy') row.running++
    else if (state === 'waiting' || state === 'failed') row[state]++
  }
  const rows: MachineSummary[] = []
  for (const m of machines) {
    const key = m.name.toLowerCase(), row = totals.get(key)
    if (!row) continue
    totals.delete(key)
    rows.push({ ...m, running: row.running, waiting: row.waiting, failed: row.failed })
  }
  // First visible thread on another machine since the snapshot.
  return rows.concat([...totals.values()])
}

type ReactionNews = { emoji: string; add: boolean; me: boolean; /** How many there are now; a hub of before does not say. */ count?: number }
/** The message once a reaction came or went. */
function reactedTo(m: Message, { emoji, add, me, count }: ReactionNews): Message {
  const reactions = [...(m.reactions_summary ?? [])]
  const index = reactions.findIndex((r) => r.emoji === emoji)
  const current = index >= 0 ? reactions[index]! : { emoji, count: 0, me: false }
  if (me && current.me === add && (count === undefined || count === current.count)) return m
  const next = { ...current, count: count ?? current.count + (add ? 1 : -1), me: me ? add : current.me }
  if (index >= 0) reactions[index] = next
  else reactions.push(next)
  return { ...m, reactions_summary: reactions.filter((r) => r.count > 0) }
}
/** What happened to messages while a page of them was on its way: the later row, or null for one that went. */
class LiveChanges extends Map<string, Message | null> {
  reactions: Array<[id: string, news: ReactionNews]> = []
}

// Counts over every session and every mention, which the rail, the inbox button and the open chat
// ask on each change of the store: worked out once for each map (the maps are replaced, never
// changed in place). Asked from each of them, a pass over hundreds of sessions ran several times an
// event, and on a Mac one of those passes showed in a stall.
// `needs` holds the sessions waiting on him or failed.
type Counts = { waiting: number; failed: number; busy: number; needs: Set<string> }
const sessionCounted = new WeakMap<Record<string, SessionSummary>, Counts>()
export function sessionCounts(sessions: Record<string, SessionSummary>): Counts {
  let c = sessionCounted.get(sessions)
  if (!c) {
    c = { waiting: 0, failed: 0, busy: 0, needs: new Set() }
    for (const id in sessions) {
      const state = sessions[id]!.state
      if (state === 'waiting' || state === 'failed') { c[state]++; c.needs.add(id) }
      else if (state === 'busy') c.busy++
    }
    sessionCounted.set(sessions, c)
  }
  return c
}
/** He has read as far as its last message. */
export const runRead = (s: Pick<SessionSummary, 'id' | 'lastMessageId'>, seen: Record<string, string>) => Boolean(s.lastMessageId && seen[s.id]) && !snowflakeGt(s.lastMessageId, seen[s.id])
// What his agents' work brings all day, and nothing but the page shows (Store.endsLater).
const UNSEEN_MS = 60_000
const UNSEEN = new Set(['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_ACK', 'MESSAGE_DELIVERY', 'SERVICES_CHANGED', 'SESSION_STATE', 'THREAD_QUEUE', 'THREAD_COUNT',
  'THREAD_JOB', 'THREAD_LIVE', 'THREAD_UPDATE', 'MACHINES_UPDATE', 'PRESENCE_UPDATE', 'USAGE_PLANS', 'ROUTINES_UPDATE', 'TYPING_START'])
const nobodySees = () => typeof document !== 'undefined' && document.hidden
// The tab's title names the chat he has open, and a tab behind another still shows it.
const renamed = (before: Data, now: Data, id: string) => byId(before.state?.threads ?? [], id)?.name !== byId(now.state?.threads ?? [], id)?.name
const needsHim = (s: SessionSummary | undefined) => s?.state === 'waiting' || s?.state === 'failed'
const failedRead = (d: Data, id: string) => d.sessions[id]?.state === 'failed' && runRead(d.sessions[id]!, d.seen)
function iconMoved(before: Data, now: Data) {
  if (before.mentions !== now.mentions && mentionTotal(before.mentions) !== mentionTotal(now.mentions)) return true
  if (before.requests !== now.requests || before.reminders !== now.reminders || before.state?.inbox_alerts !== now.state?.inbox_alerts) return true
  if (before.seen !== now.seen) for (const id of sessionCounts(now.sessions).needs) if (failedRead(before, id) !== failedRead(now, id)) return true
  if (before.sessions === now.sessions) return false
  for (const id in now.sessions) if (now.sessions[id] !== before.sessions[id] && (needsHim(now.sessions[id]) || needsHim(before.sessions[id]))) return true
  for (const id in before.sessions) if (!now.sessions[id] && needsHim(before.sessions[id])) return true
  return false
}
const mentionCounted = new WeakMap<Record<string, number>, number>()
/** Of those, what stands in direct chats. */
export const directTotal = (d: Data) => Object.keys(d.mentions).reduce((n, id) => (isDm(byId(d.state?.channels ?? [], id)) ? n + d.mentions[id]! : n), 0)
export function mentionTotal(mentions: Record<string, number>): number {
  let n = mentionCounted.get(mentions)
  if (n === undefined) {
    n = 0
    for (const id in mentions) n += mentions[id]!
    mentionCounted.set(mentions, n)
  }
  return n
}

// A channel or thread by id. A workspace has hundreds, and rows ask on every event: each list
// is indexed once, when first asked (the lists are replaced, never changed in place). The index
// holds places, so a list that differs in one row alone (`withRow`) keeps it: a thread's count
// moves with every message, and thousands of threads were indexed anew for each.
const indexes = new WeakMap<Channel[], Map<string, number>>()
function placeIn(list: Channel[], id: string): number | undefined {
  let index = indexes.get(list)
  if (!index) {
    index = new Map()
    for (let i = 0; i < list.length; i++) index.set(list[i]!.id, i)
    indexes.set(list, index)
  }
  return index.get(id)
}
export function byId(list: Channel[], id: string): Channel | undefined {
  const at = placeIn(list, id)
  return at === undefined ? undefined : list[at]
}
/** The list with this channel in the place of the one it was, or at the end if it was not in it. */
function withRow(list: Channel[], row: Channel): Channel[] {
  const at = placeIn(list, row.id), next = list.slice()
  if (at === undefined) return [...next, row]
  next[at] = row
  indexes.set(next, indexes.get(list)!)
  return next
}
// A user by id, indexed the same way: every picture on screen asks (Avatar.tsx).
const userIndexes = new WeakMap<User[], Map<string, User>>()
export function userById(list: User[], id: string): User | undefined {
  let index = userIndexes.get(list)
  if (!index) userIndexes.set(list, (index = new Map(list.map((u) => [u.id, u]))))
  return index.get(id)
}
/** Setup asks nobody's name: until the owner of a new hub gives one, he is "owner" to everyone he invites. */
export const unnamed = (state: HubState) => {
  const me = userById(state.users, state.me.id)
  return !!me && me.username === 'owner' && (me.global_name ?? 'owner') === 'owner'
}

// Only search and pickers need to hide these rows while a refresh is in
// flight. Keep the mounted reader, its draft and other servers in place.
export function useSearchState() {
  const state = useStore(d => d.state)
  const pending = useStore(d => d.pendingAccess)
  return useMemo(() => {
    if (!state || !pending) return state
    const listed = (c: Channel) => !pending.has('*') && !pending.has(c.guild_id ?? state.guild.id)
    return { ...state, channels: state.channels.filter(listed), threads: state.threads.filter(listed) }
  }, [state, pending])
}

// What a view last showed with the hub's answer in hand. While a read that can change it is in
// flight (a reconnect's catch-up, an access check after ACCESS_CHANGED) it keeps showing that, so
// nothing blinks out and back; it takes the new answer once the read settles, which is also when a
// row whose access was dropped goes. `read` runs only when settled; `empty` is shown before then.
export function useConfirmed<T>(settled: boolean, read: () => T, empty: T): T {
  const last = useRef(empty)
  if (settled) last.current = read()
  return last.current
}

// The chat a message row belongs to, for the media inside it (Chat.tsx MessageItem).
export const ScopeChannel = createContext<string | null>(null)

/** The same thing, though read again since: another object, of which nothing need have changed. */
export const sameThing = (a: object | undefined, b: object) => a === b || JSON.stringify(a) === JSON.stringify(b)

// What an open menu or picker stands on: this account, the access it was last told of and, in the chat or
// server `id`, his rights there. A lost connection and the check after it change none of it (accessVersion
// counts both, and retires what was asked before them): a menu stays open under his finger, and closes only
// once the answer is another. What it runs asks `grantGuard`, taken as it opens. A chat that went and is back is another
// one, whatever he may do there: what was begun before does not settle into it.
export const grantOf = ({ viewerVersion, state }: Data, id = '') =>
  `${viewerVersion ?? 0}:${store.losses(id)}:${(id && (store.channel(id) ?? (state?.guilds ?? []).find((g) => g.id === id))?.permissions) ?? ''}`
export const useGrant = (id?: string) => useStore((d) => grantOf(d, id))
export function grantGuard(id?: string) {
  const viewer = store.viewerGuard(), grant = grantOf(store.data, id)
  return () => viewer() && grant === grantOf(store.data, id)
}

// The mount key of a view holding what was fetched under the viewer's access (an open lightbox,
// a player, a poll's results), or null while it must not show. An access check in flight keeps
// it shown and mounted as it is; only a settled answer that drops it (`allowed` false) or another
// account (store.viewerGuard) retires it, and showing it again mounts it afresh.
export function useAccessScope(allowed: () => boolean = () => true): string | null {
  const channel = useContext(ScopeChannel)
  const listed = useStore(() => !channel || !!store.channel(channel))
  const pending = useStore(d => !!d.pendingAccess)
  const viewer = useStore(d => d.viewerVersion ?? 0)
  const last = useRef<{ key: string; account: () => boolean } | null>(null)
  return useConfirmed(!pending, () => {
    const kept = last.current?.account() ? last.current : null
    last.current = listed && allowed() ? kept ?? { key: String(viewer), account: store.viewerGuard() } : null
    return last.current?.key ?? null
  }, null)
}

// `same` keeps the earlier value while it holds, for a component that shows less of a part of
// the store than changes in it: it is drawn again only for what it shows.
export function useStore<T>(select: (data: Data) => T, same?: (a: T, b: T) => boolean): T {
  const kept = useRef<{ value: T } | null>(null)
  return useSyncExternalStore(store.subscribe, () => {
    const value = select(store.data)
    if (!same) return value
    if (!kept.current || !same(kept.current.value, value)) kept.current = { value }
    return kept.current.value
  })
}
/** Runs `run` each time `is` comes to hold, and now if it does. For what is done and not shown: asked beside the page, which
 *  is not drawn for it. What comes to hold is often the end of a read, and `run` was made before what that brought is drawn:
 *  it waits for that, and where an effect that hangs on it makes another meanwhile, only the new one runs. */
export function onceHeld(is: (data: Data) => boolean, run: () => void) {
  let was = is(store.data), soon: ReturnType<typeof setTimeout> | undefined
  if (was) run()
  const off = store.subscribe(() => {
    const now = is(store.data), came = now && !was
    was = now
    if (!now) clearTimeout(soon)
    else if (came) soon = setTimeout(run)
  })
  return () => { off(); clearTimeout(soon) }
}
// `history` is the store's own, and his status another object each time the hub says it.
export function sameShown(a: HubState | null, b: HubState | null) {
  if (a === b) return true
  if (!a || !b) return false
  for (const key of Object.keys(b) as Array<keyof HubState>) if (key !== 'history' && a[key] !== b[key] && !(key === 'user_status' && keepSame(a[key], b[key]) === a[key])) return false
  for (const key in a) if (!(key in b)) return false
  return true
}
// One thread's message count and where it is in its life, drawn again only when that one moves.
export function useMessageCount(threadId: string): number | undefined {
  const subscribe = useCallback((listener: () => void) => store.onCount(threadId, listener), [threadId])
  return useSyncExternalStore(subscribe, () => store.messageCount(threadId))
}
export function useLifecycle(threadId: string) {
  const subscribe = useCallback((listener: () => void) => store.onLifecycle(threadId, listener), [threadId])
  return useSyncExternalStore(subscribe, () => store.lifecycle(threadId))
}
// One thread's session, drawn again only when it changes, and asked about only then.
export function useSession(threadId: string): SessionSummary | undefined {
  const subscribe = useCallback((listener: () => void) => store.onSession(threadId, listener), [threadId])
  return useSyncExternalStore(subscribe, () => store.data.sessions[threadId])
}
// Only the starter cards for this thread need to know who replied.
export function useLastWriter(id: string) {
  const subscribe = useCallback((listener: () => void) => store.onWriter(id, listener), [id])
  return useSyncExternalStore(subscribe, () => store.lastWriter(id))
}

// The id of one channel's newest message, drawn again only when that one moves.
export function useLast(channelId: string | null | undefined): string | undefined {
  const subscribe = useCallback((listener: () => void) => (channelId ? store.onLast(channelId, listener) : () => {}), [channelId])
  return useSyncExternalStore(subscribe, () => (channelId ? store.last(channelId) : undefined))
}
// Every channel's newest message id, for a list that orders or marks its rows by them: it is
// drawn again for each message anywhere, so a part that shows one channel uses useLast.
export const chatsRead = (n: number) => `${n} ${n === 1 ? 'chat' : 'chats'} marked as read`
/** What a page listed when "Mark All as Read" was offered: each chat's newest message and mention count then. */
export type ListedChats = { upTo: Record<string, string>; mentions: Record<string, number> }

export function useDmPreview(channelId: string): DmPreview | undefined {
  const subscribe = useCallback((listener: () => void) => store.onPreview(channelId, listener), [channelId])
  return useSyncExternalStore(subscribe, () => store.preview(channelId))
}
export function useLasts(): Record<string, string> {
  return useSyncExternalStore(store.onLasts, () => store.lasts)
}
// What a part shows of the newest messages and the rest of the store together (which chats are unread): asked on
// every message anywhere, drawn again only when that changes.
const withLasts = (listener: () => void) => {
  const off = [store.subscribe(listener), store.onLasts(listener)]
  return () => off.forEach((stop) => stop())
}
export function useWithLasts<T>(read: (data: Data) => T, same: (a: T, b: T) => boolean = Object.is): T {
  const kept = useRef<{ value: T } | null>(null)
  return useSyncExternalStore(withLasts, () => {
    const value = read(store.data)
    if (!kept.current || !same(kept.current.value, value)) kept.current = { value }
    return kept.current.value
  })
}
/** For a part that shows which chats are unread or recent: drawn again when that changes, not for every message. */
export const useMarks = () => useWithLasts(() => store.marks)
// One person's presence, drawn again only when theirs moves.
export function usePresence(userId: string | null | undefined): Presence | undefined {
  const subscribe = useCallback((listener: () => void) => (userId ? store.onPresence(userId, listener) : () => {}), [userId])
  return useSyncExternalStore(subscribe, () => (userId ? store.presence(userId) : undefined))
}
// Whether the agent of this chat's project is connected to the hub; undefined where the chat names no machine.
export function useAgentOnline(channelId: string): boolean | undefined {
  return useSyncExternalStore(store.onPresences, () => {
    const machine = machineOf(store.data.state, store.channel(channelId))
    if (!machine) return undefined
    for (const p of Object.values(store.presences)) for (const m of p.machines ?? []) if (m.machine === machine) return m.online
    return undefined
  })
}
// The machine that would have to answer a press on this bot's message, when it is not connected to the hub. Null: it is,
// or nobody knows (no machine named, or this page itself is still finding out). One that has just gone is mostly back in a
// moment (its Kimaki starts anew, its line drops): that is not said, and nothing goes off and on again.
// `bot` left out: the machine that answers in this chat, whichever bot writes for it.
const AWAY_AFTER_MS = 15_000
export function useAwayMachine(channelId: string, bot?: string | null): string | null {
  const away = useSyncExternalStore(store.onPresences, () => {
    const machine = bot !== null && !store.data.presencePending ? machineOf(store.data.state, store.channel(channelId)) : null
    const known = !machine ? [] : bot ? [store.presence(bot)] : Object.values(store.presences)
    return known.some((p) => p?.machines?.some((m) => m.machine === machine && !m.online)) ? machine : null
  })
  const [gone, setGone] = useState(away)
  useEffect(() => {
    const timer = window.setTimeout(() => setGone(away), away ? AWAY_AFTER_MS : 0)
    return () => window.clearTimeout(timer)
  }, [away])
  return away !== null && gone === away ? away : null
}
// Everyone's presence, for a list of people: drawn again whenever anyone's moves.
export function usePresences(): Record<string, Presence> {
  return useSyncExternalStore(store.onPresences, () => store.presences)
}
// Who is typing in one channel (user id to the time it lapses), drawn again only for that channel.
export function useTyping(channelId: string | null | undefined): Record<string, number> | undefined {
  const subscribe = useCallback((listener: () => void) => (channelId ? store.onTyping(channelId, listener) : () => {}), [channelId])
  return useSyncExternalStore(subscribe, () => (channelId ? store.data.typing[channelId] : undefined))
}
// The sessions of one thread's linked threads, drawn again only when one of those changes
// (the whole session map changes with every agent message anywhere).
export function useLinkedSessions(channelId: string): Record<string, SessionSummary | undefined> {
  return useStore((d) => Object.fromEntries((d.linked[channelId] ?? []).map((l) => [l.id, d.sessions[l.id]])), sameValues)
}
// The name a machine's agent posts under in a channel, or null where no machine's agent does.
export function useAgentName(channelId: string): string | null {
  return useStore((d) => {
    const channel = d.state && (byId(d.state.threads, channelId) ?? byId(d.state.channels, channelId))
    const machine = channel ? machineOf(d.state!, channel) : null
    return machine ? agentName(d.state!.machine_bots, machine) : null
  })
}
export function sameValues<T>(a: Record<string, T>, b: Record<string, T>) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

// The machine whose agent posts in a channel: its project's category names it (Discord's
// "Kimaki <machine>" categories). Bots there are shown by that name everywhere. A thread under
// no machine's category is its session's machine, as the hub knows it, and what says nothing itself is the
// server's only computer's: the agents' bot there is that one.
export function machineOf(state: HubState | null | undefined, channel: Channel | null | undefined): string | null {
  return agentIn(state, channel) ?? (state && channel && !isDm(channel) ? state.guild_machines?.[channel.guild_id ?? state.guild?.id ?? ''] : null) ?? null
}

// The machine whose agent works in this very channel or thread, and answers what is written there. Null where only people
// write, also in a server with one computer.
export function agentIn(state: HubState | null | undefined, channel: Channel | null | undefined): string | null {
  if (!state || !channel) return null
  if (channel.agent_name) return channel.agent_name
  // Home #general is under no machine's category: the hub says whose agent answers there.
  if (channel.id === state.general_agent?.channel_id) return state.general_agent.machine
  const thread = THREAD_TYPES.has(channel.type)
  const project = thread ? ((channel.parent_id ? byId(state.channels, channel.parent_id) : undefined) ?? channel) : channel
  const category = project.parent_id ? byId(state.channels, project.parent_id) : undefined
  return (category ? machineNamed(state, category.name ?? '') ?? state.category_machines?.[category.id] : null) ?? (thread ? store.data.sessions[channel.id]?.machine : null) ?? newestAgents(state.threads, store.data.sessions).get(project.id) ?? null
}

// By channel, the machine of the newest thread there that has one. Asked by every row that names an agent: worked out once for each list.
let newest: { threads: Channel[]; sessions: Data['sessions']; by: Map<string, string> } | null = null
function newestAgents(threads: Channel[], sessions: Data['sessions']): Map<string, string> {
  if (newest?.threads === threads && newest.sessions === sessions) return newest.by
  const found = new Map<string, { id: string; machine: string }>()
  for (const { id, parent_id } of threads) {
    const machine = parent_id ? sessions[id]?.machine : null
    if (machine && snowflakeGt(id, found.get(parent_id!)?.id)) found.set(parent_id!, { id, machine })
  }
  newest = { threads, sessions, by: new Map([...found].map(([channel, { machine }]) => [channel, machine])) }
  return newest.by
}

// The machine a category stands for: "<machine>" or "Kimaki <machine>", where a mirrored
// server names the machine by its Discord bot ("Kimaki Desk PC" for "desk-pc").
export function machineNamed(state: HubState, category: string): string | null {
  return categoryMachine(category, state.machines, Object.fromEntries(Object.entries(state.machine_bots ?? {}).map(([machine, bot]) => [bot.name.toLowerCase(), machine])))
}

/** Which computer a name stands for now: another one can take the name over. Undefined where that is not known (yet, or an older hub). */
export const registrationOf = (machine: string | null | undefined) => store.data.machines.find((m) => m.name === machine)?.registration_id ?? undefined

// How a machine's agent is named: its Discord bot's name ("Desk PC"), else the machine's.
// Some lists keep a machine in small letters ("home pc"): it is shown as the hub names it.
const asNamed = (machine: string) => {
  const machines = store.data.state?.machines
  return !machines || machines.includes(machine) ? machine : (machines.find((m) => m.toLowerCase() === machine.toLowerCase()) ?? machine)
}
export const agentName = (bots: HubState['machine_bots'], machine: string) => { const own = asNamed(machine); return bots?.[own]?.name ?? machineLabel(own) }
// Who wrote something, as shown: a bot by the name of the machine it posts for, anyone else by their own.
// The caller knows the machine: a message row has its chat's, a list resolves it from the channel (machineOf).
// `writer` on the author goes before it: another agent wrote that message.
export const authorName = (bots: HubState['machine_bots'] | undefined, user: { id?: string; bot?: boolean; username: string; global_name?: string | null; writer?: Writer } | undefined, machine: string | null | undefined) => {
  const by = writerMachine(user, machine)
  return by ? agentName(bots, by) : user?.writer ? 'Another agent' : personName(user)
}
/** The machine whose agent an author is, in a place that is for `machine`; null for a person. For the picture and the colour beside authorName. */
export const writerMachine = (user: { id?: string; bot?: boolean; writer?: Writer } | undefined, machine: string | null | undefined): string | null => {
  if (!user?.bot) return null
  if (user.writer) return user.writer.machine ?? null
  return machine && !anotherBot(user.id, machine) ? machine : null
}
// The only computer of a server posts as the shared bot, or as its own on Discord. Any other bot there is somebody else's, of a
// computer that is no longer connected: it keeps its own name.
function anotherBot(id: string | undefined, machine: string) {
  const { state } = store.data
  return Boolean(id && state && id !== state.bot.id && id !== state.machine_bots?.[machine]?.discord_user_id && Object.values(state.guild_machines ?? {}).includes(machine))
}
/** Whether one person, or one agent, wrote both. */
export const sameWriter = ({ author: a }: Message, { author: b }: Message) => a.id === b.id && !a.writer === !b.writer && a.writer?.machine === b.writer?.machine && a.writer?.thread === b.writer?.thread && a.writer?.friend?.id === b.writer?.friend?.id
/** The name of the thread an agent wrote from, where it is not the chat's own. */
export const writerThread = (state: HubState | null | undefined, writer: Writer | undefined) => (writer?.thread && state ? byId(state.threads, writer.thread)?.name ?? null : null)
/** A message's author as the chat names it, wherever the message is shown or named outside its row
 *  (search, pins, the inbox, the reply bar): a machine's bot by the machine's name. */
export const shownAuthor = (state: HubState | null | undefined, channelId: string, author: Message['author']) => authorName(state?.machine_bots, author, machineOf(state, store.channel(channelId)))
// A machine named as its messages show it: once, from the loaded state, or in a component that follows changes.
export const machineName = (machine: string) => agentName(store.data.state?.machine_bots, machine)
export function useMachineName() {
  const bots = useStore((d) => d.state?.machine_bots)
  useStore((d) => d.state?.machines)
  return (machine: string) => agentName(bots, machine)
}
