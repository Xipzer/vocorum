// One external store for hub state, message caches and typing, fed by the
// REST API and the event socket.

import { keepClicked } from './chosen.ts'
import { useCallback, useRef, useSyncExternalStore } from 'react'
import { eventApplied, eventSettled } from './perf.ts'
import { KEEP_CHATS, keepPage, keptPage, messagesRead, openMessages } from './message-cache.ts'
import { latestReceipt, Receipts } from './receipts.ts'
import { BOARD_UPDATED } from './board-document.ts'
import { patchLive } from './board-live.ts'
import { BOARD_AUTO_OPEN, nextTurn } from './board-route.ts'
import { forgetMissingImages, forgetPicture } from './Avatar.tsx'
import { forgetRunClocks, sampleRun } from './run-clock.ts'
import { activitySummary } from './activity.ts'
import { displayName, machineLabel } from './text.ts'
import { forkToOpen, receiveQueue } from './queue.ts'
import { forkThreadOf, QUEUE_EVENT, withDelivery, type Delivery } from './busy-contract.ts'
import { sessionActions } from './Sheet.tsx'
import { api, reportTyping, type Bookmark, type HubRequest, type MachineRoutines, type Reminder, type Schedule, toReminder, type Channel, type ChannelIn, type HubState, type Presence, type MachineSummary, type Message, type Command, type Guild, type Service, type SessionLink, type SessionSummary, type User, type Role, type GuildMember, type Overwrite, type ChosenStatus, type CustomStatus, type NotifySetting } from './api.ts'

// Messages not loaded between two loaded ones: more than a page arrived while this view slept,
// or while the chat was closed and it opened from the page the device kept. Never left for the
// reader to load: an open chat loads it by itself, page by page (useMessageHistory.ts).
export type Gap = { after: string; before: string }
// `staleFrom`: the newest message that was loaded when the event socket closed. Until the
// newest page is fetched again (the catch-up), what lies between it and messages arriving live
// is unknown: those wait in `waiting` and join the list with that page, after the gap if there
// is one. `overdue`: the catch-up failed or is taking too long, so they no longer wait: they
// are in the list behind a gap that stands for what may be missing.
// `sent`: this person's latest send from this window, by the id of its row: the local one, or
// the hub's when it had none until then (a file, a voice note). `filling`: the gap being loaded.
export type ChannelMessages = { list: Message[]; hasMore: boolean; loading: boolean; sent?: string; gaps?: Gap[]; filling?: string; staleFrom?: string; waiting?: Message[]; overdue?: true; kept?: true; readAt?: string }

// A state response alone never certifies the messages already in memory.
// Record the viewer and version known *before* the newest page was requested.
function historyVersion(state: HubState | null, channelId: string) {
  const history = state?.history, version = history?.versions[channelId]
  return state && history && version !== undefined ? `${state.me.id}:${history.instance}:${version}` : undefined
}

// After a wake: how long other people's live messages wait for the catch-up before they are
// shown behind a gap, how long one try at the catch-up may take, and how soon a failed one is
// tried again (doubling up to the last).
const HOLD_MS = 5000
const CATCH_UP_MS = 10_000
const RETRY_MS = [2000, 30_000] as const

// Messages a channel keeps once no view shows it, and once its reader is back at the newest.
const KEEP_HIDDEN = 100
// Discord's IS_VOICE_MESSAGE flag.
const IS_VOICE = 1 << 13
export const KEEP_AT_BOTTOM = 200

type Data = {
  state: HubState | null
  messages: Record<string, ChannelMessages>
  // In conversation order, but never used as a history cursor or counted as unread.
  privateReplies: Record<string, Message[]>
  // channel id -> user id -> typing until (ms)
  typing: Record<string, Record<string, number>>
  online: boolean
  /** A slow first event greeting is not a failed connection. */
  eventsClosed?: boolean
  seen: Record<string, string>
  sessions: Record<string, SessionSummary>
  /** Whether the hub's list of sessions has been read since the app opened (it is empty until then). */
  sessionsRead: boolean
  machines: MachineSummary[]
  favourites: string[]
  closedDms: Record<string, number>
  mentions: Record<string, number>
  // Channels marked unread by hand, to the message: they stay unread while open.
  held: Record<string, string>
  links: Record<string, number>
  output: Record<string, boolean>
  services: Service[] | null
  replicas?: Awaited<ReturnType<typeof api.services>>['replicas']
  // Changes agents asked for, waiting on the hub owner (owner only).
  requests: HubRequest[]
  // This person's reminders, soonest first; null on a hub without them.
  reminders: Reminder[] | null
  // Messages waiting to be posted (and ones that failed), soonest first.
  scheduled: Schedule[]
  // This person's bookmarked messages, newest first; null until loaded.
  bookmarks: Bookmark[] | null
  routines: MachineRoutines[]
  // A short confirmation ("Reminder set for 15:40"), shown for a few seconds.
  notice: string | null
  // What the notice offers to do ("Open"), when it offers something.
  noticeAction: { label: string; run: () => void } | null
  linked: Record<string, SessionLink[]>
  // Chats opened by their link that no list shows (a test fixture: the hub's src/fixtures.ts);
  // null: asked for, and the hub has none by that id for this person.
  opened: Record<string, Channel | null>
}

export const THREAD_TYPES = new Set([10, 11, 12])

export function snowflakeGt(a: string | null | undefined, b: string | null | undefined) {
  if (!a) return false
  if (!b) return true
  return a.length !== b.length ? a.length > b.length : a > b
}

export const DM_GUILD = '@me'
export const isDm = (c: { type: number } | undefined) => c?.type === 1 || c?.type === 3
// The other person in a direct message (yourself for a note to self).
export function dmUser(c: Channel, me: string) {
  return c.recipients?.find((u) => u.id !== me) ?? c.recipients?.[0]
}
// A DM is named after the person, or after the machine for one with a machine's agent.
export function dmName(c: Channel, me: string) {
  if (c.machine) return agentName(store.data.state?.machine_bots, c.machine)
  const u = dmUser(c, me)
  return u ? displayName(u) : 'Direct message'
}

// What the person did here, or was heard live, to something the hub keeps a copy of (read
// positions, the bookmark list). A copy asked for before the hub had a change may predate it,
// so when the copy lands every change it may predate is made again on top. One change per
// key: a later one takes its place.
// A part of the store that moves many times a minute and is read by key (a channel's newest
// message, a person's presence). It is kept apart from `state` and has listeners of its own, by
// key and for the whole, so a change is told only to the parts that show it. `all` is replaced,
// never changed. Changes inside a hub event are told with the rest of it (`tell`).
class Keyed<T> {
  all: Record<string, T> = {}
  private byKey = new Map<string, Set<() => void>>()
  private whole = new Set<() => void>()
  private untold = new Set<string>()
  constructor(private held: () => boolean) {}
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
    const keys = [...this.untold]
    this.untold.clear()
    for (const key of keys) for (const listener of this.byKey.get(key) ?? []) listener()
    for (const listener of this.whole) listener()
  }
  set(key: string, value: T | null | undefined) {
    if ((value ?? undefined) === this.all[key]) return
    if (value !== null && value !== undefined) this.all = { ...this.all, [key]: value }
    else {
      const { [key]: _, ...rest } = this.all
      this.all = rest
    }
    this.untold.add(key)
    if (!this.held()) this.tell()
  }
  replace(next: Record<string, T>) {
    const before = this.all
    this.all = next
    for (const key in next) if (next[key] !== before[key]) this.untold.add(key)
    for (const key in before) if (!(key in next)) this.untold.add(key)
    if (!this.held()) this.tell()
  }
}

class Changes<T> {
  private made = new Map<string, { change: (value: T) => T; taken: number }>()
  private asked = new Set<number>()
  private clock = 0

  // `pending`: on its way to the hub, until `taken` or `drop`. Otherwise the hub has it already.
  make(key: string, change: (value: T) => T, pending = false) {
    const entry = { change, taken: pending ? Infinity : ++this.clock }
    this.made.delete(key)
    this.made.set(key, entry)
    this.forget()
    return entry
  }
  has(key: string, entry: object) {
    return this.made.get(key) === entry
  }
  // The hub has answered: copies asked for from now on hold the change.
  taken(key: string, entry: { taken: number }) {
    if (!this.has(key, entry)) return
    entry.taken = ++this.clock
    this.forget()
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

class Store {
  data: Data = { state: null, messages: {}, privateReplies: {}, typing: {}, online: false, seen: typeof localStorage === 'undefined' ? {} : JSON.parse(localStorage.getItem('seen') ?? '{}'), sessions: {}, sessionsRead: false, machines: [], favourites: [], closedDms: {}, mentions: {}, links: {}, output: {}, services: null, linked: {}, requests: [], held: {}, reminders: null, scheduled: [], bookmarks: null, routines: [], notice: null, noticeAction: null, opened: {} }
  // Reads and bookmarks changed here or heard live: a state or bookmark list asked for before
  // the hub had one does not undo it.
  private reads = new Changes<Seen>()
  private saves = new Changes<Bookmark[]>()
  // Reads waiting to be sent, each with its change in `reads`.
  private unsentRead: Record<string, { at: string; change: { taken: number } }> = {}
  private readTimer: number | undefined
  private accessTimer: number | undefined
  private listeners = new Set<() => void>()
  private eventListeners = new Set<(t: string, d: any) => void>()

  // Every hub event after the store applied it; 'RESYNC' after a reconnect.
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

  private set(patch: Partial<Data>) {
    const sessions = this.data.sessions
    this.data = { ...this.data, ...patch }
    if (patch.sessions && patch.sessions !== sessions) for (const [id, told] of this.sessionListeners) if (sessions[id] !== patch.sessions[id]) for (const listener of told) listener()
    if (this.applying) this.untold = true
    else for (const listener of this.listeners) listener()
  }
  // One hub event may change several parts (a message: its chat, its thread's last message, a
  // mention count), and thousands of parts listen: they are told once, when the event is applied.
  private applying = 0
  private untold = false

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
    for (const listener of this.typingListeners.get(channelId) ?? []) listener()
  }

  // The id of each channel's newest message: it moves with every message anywhere. Read it with
  // useLast (one channel), useLasts (a list that orders or marks its rows by it) or store.lasts.
  private newest = new Keyed<string>(() => this.applying > 0)
  get lasts() {
    return this.newest.all
  }
  onLast = (channelId: string, listener: () => void) => this.newest.on(channelId, listener)
  onLasts = this.newest.onAll
  // Everyone's presence: it moves whenever anyone's status or activity does. Read it with
  // usePresence (one person), usePresences (a list of people) or store.presences.
  private present = new Keyed<Presence>(() => this.applying > 0)
  get presences() {
    return this.present.all
  }
  onPresence = (userId: string, listener: () => void) => this.present.on(userId, listener)
  onPresences = this.present.onAll

  // Each response can predate only events heard since its own request. Sharing
  // the oldest request's events could add a channel back after access was lost.
  private stateLoads = new Map<number, Array<[string, any]>>()

  private duringStateLoad(type: string, data: any) {
    for (const changes of this.stateLoads.values()) changes.push([type, data])
  }

  async loadState(resume = false) {
    let state: Awaited<ReturnType<typeof api.state>>
    const asked = this.reads.ask()
    this.stateLoads.set(asked, [])
    try {
      state = await api.state(resume)
    } catch (error) {
      this.stateLoads.delete(asked)
      this.reads.fail(asked)
      throw error
    }
    // Supersede older responses only on success. A failed second request
    // must not prevent the first one from repairing a disconnected chat.
    const changes = this.stateLoads.get(asked)
    if (!changes) return
    this.stateLoads.delete(asked)
    for (const pending of this.stateLoads.keys()) if (pending < asked) {
      this.stateLoads.delete(pending)
      this.reads.fail(pending)
    }
    // Direct messages live with the channels, under the "@me" server, as Discord routes them.
    if (state.private_channels) state.channels = [...state.channels, ...state.private_channels.map((c) => ({ ...c, guild_id: DM_GUILD }))]
    // Each channel's newest message id is kept apart from the channel (see `lasts`).
    const lasts: Record<string, string> = {}
    const apart = (list: ChannelIn[]): Channel[] =>
      list.map(({ last_message_id, ...c }) => {
        if (last_message_id) lasts[c.id] = last_message_id
        return c
      })
    state.channels = apart(state.channels)
    state.threads = apart(state.threads)
    const presence = state.presence
    delete state.presence
    // Read state lives on the hub so every device agrees; localStorage is the offline copy.
    // The hub's positions win (one may have moved back: mark unread), except what this person
    // read or marked unread here that the hub may not have had when it answered.
    let seen = this.reads.land(asked, { ...this.data.seen, ...(state.read ?? {}) })
    // First sight is read: an owner who has never read anything starts with nothing unread.
    if (Object.keys(state.read ?? {}).length === 0 && Object.keys(this.data.seen).length === 0) {
      seen = { ...lasts }
      void api.markRead(seen).catch(() => {})
    }
    this.batch(() => {
      this.newest.replace(lasts)
      this.present.replace(presence ?? {})
      this.set({ state, seen, favourites: state.favourites ?? [], closedDms: state.closed_dms ?? {}, mentions: state.mentions ?? {}, links: state.links ?? {}, output: state.output ?? {} })
      // The chats this device kept for this person on this hub (message-cache.ts): its bot is the hub's own.
      void openMessages(`${state.bot.id}:${state.me.id}`)
      // Repair the snapshot before telling any readers. Compare each arrival
      // to the snapshot's tail, not to another (possibly newer) arrival.
      for (const [type, data] of changes) {
        if (type !== 'MESSAGE_CREATE') this.applyEvent(type, data, true)
        else if (this.channel(data.channelId) && snowflakeGt(data.id, lasts[data.channelId])) {
          if (data.mention && snowflakeGt(data.id, this.data.seen[data.channelId])) this.shiftMentions(data.channelId, 1)
          this.bumpLastMessage(data.channelId, data.id)
        }
      }
    })
    // The offline copy, with what landed during the load applied on top.
    clearTimeout(this.seenTimer ?? undefined)
    this.seenTimer = null
    localStorage.setItem('seen', JSON.stringify(this.data.seen))
    void this.loadOverview()
    void api.schedules().then(
      ({ schedules }) =>
        this.set({
          reminders: sortReminders(schedules.filter((x) => x.kind === 'reminder' && x.status !== 'cancelled' && x.status !== 'dismissed').map(toReminder)),
          scheduled: sortScheduled(schedules.filter(waiting)),
        }),
      () => this.set({ reminders: null, scheduled: [] }),
    )
    void this.loadBookmarks().catch(() => {})
    void api.routines().then(({ machines }) => this.set({ routines: machines }), () => this.set({ routines: [] }))
    // Services and machine health are the hub owner's alone.
    if (state.hub_owner !== false) {
      void this.loadServices().catch(() => {})
      void this.loadRequests().catch(() => {})
    } else this.set({ services: null, replicas: undefined, requests: [] })
  }

  private loadingOverview: Set<string> | null = null

  async loadOverview() {
    const changed = this.loadingOverview = new Set<string>()
    const overview = await api.overview().catch(() => null)
    if (this.loadingOverview !== changed) return
    this.loadingOverview = null
    if (!overview) return
    const sampleTime = this.data.online ? overview.server_time_ms : undefined
    const sessions = Object.fromEntries(overview.sessions.map((s) => [s.id, sampleRun(activitySummary(s), sampleTime)]))
    // An end/start frame received during reconnect wins over an older response.
    for (const id of changed) {
      const current = this.data.sessions[id]
      if (current) sessions[id] = current
      else delete sessions[id]
    }
    this.set({ sessions, sessionsRead: true, machines: overview.machines })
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

  private notification(scopeId: string, to: (was: NotifySetting) => NotifySetting) {
    const state = this.data.state
    const n = state?.notifications
    if (state && n) this.set({ state: { ...state, notifications: { ...n, settings: { ...n.settings, [scopeId]: to(n.settings[scopeId] ?? { level: null, muted_until: null }) } } } })
  }

  async setNotification(scopeId: string, body: { level?: 'all' | 'mentions' | 'nothing' | null; muted_until?: number | null }) {
    const was = this.data.state?.notifications?.settings[scopeId] ?? { level: null, muted_until: null }
    await this.choose(() => this.notification(scopeId, (now) => ({ ...now, ...body })), () => this.notification(scopeId, () => was), () => api.setNotification(scopeId, body))
  }

  async setHideMuted(guildId: string, on: boolean) {
    await this.choose(() => this.hideMuted(guildId, on), () => this.hideMuted(guildId, !on), () => api.setGuildSettings(guildId, { hide_muted_channels: on }))
  }

  private hideMuted(guildId: string, on: boolean) {
    const state = this.data.state
    const n = state?.notifications
    if (!state || !n) return
    const rest = (n.hide_muted ?? []).filter((id) => id !== guildId)
    this.set({ state: { ...state, notifications: { ...n, hide_muted: on ? [...rest, guildId] : rest } } })
  }

  // Your status and custom status; your own presence follows from the hub.
  async setUserStatus(body: { status?: ChosenStatus; custom_status?: CustomStatus | null }) {
    const was = this.data.state?.user_status ?? { status: 'online' as const, custom_status: null }
    const show = (status: typeof was) => this.data.state && this.set({ state: { ...this.data.state, user_status: status } })
    await this.choose(() => show({ ...was, ...body }), () => show(was), async () => {
      const me = await api.patchMe(body)
      if (me.user_status) show(me.user_status)
    })
  }

  setPushSubscribed(on: boolean) {
    const state = this.data.state
    if (state?.notifications) this.set({ state: { ...state, notifications: { ...state.notifications, push_subscribed: on } } })
  }

  async toggleFavourite(channelId: string) {
    const on = !this.data.favourites.includes(channelId)
    const show = (listed: boolean) => this.set({ favourites: [...this.data.favourites.filter((id) => id !== channelId), ...(listed ? [channelId] : [])] })
    await this.choose(() => show(on), () => show(!on), () => api.favourite(channelId, on))
  }

  // Close DM (Discord's), or open it again: it leaves his list until a newer message comes.
  async setDmClosed(channelId: string, closed: boolean) {
    const was = this.data.closedDms
    const show = (on: boolean) => { const next = { ...this.data.closedDms }; if (on) next[channelId] = Date.now(); else delete next[channelId]; this.set({ closedDms: next }) }
    await this.choose(() => show(closed), () => this.set({ closedDms: was }), () => api.closeDm(channelId, closed))
  }

  // Join Thread or Leave Thread.
  async setThreadMember(threadId: string, joined: boolean) {
    await this.choose(() => this.threadMember(threadId, joined), () => this.threadMember(threadId, !joined), () => api.threadMember(threadId, joined))
  }

  private threadMember(threadId: string, joined: boolean) {
    const state = this.data.state
    if (!state) return
    const left = (state.left_threads ?? []).filter((id) => id !== threadId)
    this.set({ state: { ...state, left_threads: joined ? left : [...left, threadId] } })
  }

  setOnline(online: boolean) {
    if (online) return this.set({ online })
    this.loadingOverview = null
    forgetRunClocks()
    const sessions = Object.fromEntries(Object.entries(this.data.sessions).map(([id, s]) => [id, s.runStartedAt == null ? s : { ...s, runStartedAt: null }]))
    // From here on messages can be missed. The first close counts: a later one must not move the mark past a hole.
    const messages = Object.fromEntries(Object.entries(this.data.messages).map(([id, m]) => {
      const staleFrom = m.staleFrom ?? m.list.findLast((x) => !x.local)?.id
      return [id, staleFrom === m.staleFrom ? m : { ...m, staleFrom }]
    }))
    this.set({ online, sessions, messages, eventsClosed: true })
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

  private historyReceipts(messages: Message[], current?: ChannelMessages) {
    const viewer = this.data.state?.me.id
    const previous = new Map<string, Message>()
    for (const m of current?.list ?? []) if (m.inbox) previous.set(m.id, m)
    for (const m of current?.waiting ?? []) if (m.inbox) previous.set(m.id, m)
    return messages.map(m => this.receipts.row(viewer, m, previous.get(m.id)))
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

  // `inPlace`: a view showing this channel catches up (a reconnect or wake) and keeps what it
  // shows. Only the newest page is fetched, and if it does not reach the loaded messages the
  // space between them is a gap, which the open chat then loads by itself (fillGap).
  async loadMessages(channelId: string, { older = false, refresh = false, inPlace = false } = {}): Promise<void> {
    // A chat not in memory that this device kept (message-cache.ts): its kept page shows at once,
    // as a list caught up in place, stale from its newest message, so live ones wait for the
    // catch-up and the hub's newest page takes the kept page's place without a jump.
    if (!this.data.messages[channelId] && !older && !refresh) {
      await messagesRead()
      const kept = keptPage(channelId)
      if (kept?.length && !this.data.messages[channelId]) {
        this.setMessages(channelId, { list: kept, hasMore: true, loading: false, staleFrom: kept.at(-1)!.id, kept: true })
        return this.loadMessages(channelId, { refresh: true, inPlace: true })
      }
    }
    const current = this.data.messages[channelId]
    // A cached list older than the channel's last message (opened mid-import, or missed
    // events while away) is refreshed on open instead of shown stale or empty.
    const last = this.lasts[channelId]
    // Not while a failed catch-up waits for its next try: that comes in its own time.
    if (current && !older && !refresh && !current.loading && !this.catchUps.get(channelId)?.retry && (current.staleFrom || (last && snowflakeGt(last, current.list.at(-1)?.id ?? '0')))) refresh = true
    // One load at a time for a channel. A refresh asked for meanwhile (a reconnect) runs when it ends.
    if (current?.loading && refresh) this.refreshAfter.add(channelId)
    if (current?.loading || (current && !older && !refresh)) return
    if (older && (!current || !current.hasMore)) return
    const keep = inPlace && !older && Boolean(current?.list.length)
    this.setMessages(channelId, { ...current, list: current?.list ?? [], hasMore: current?.hasMore ?? true, loading: true })
    // A refresh that has not answered in CATCH_UP_MS is given up and counts as failed: the
    // channel can load nothing else meanwhile, the gap of an overdue catch-up included.
    const catchUp = !older && (refresh || current?.staleFrom) ? new AbortController() : undefined
    const givenUp = catchUp && window.setTimeout(() => catchUp.abort(), CATCH_UP_MS)
    try {
      const before = older ? current?.list[0]?.id : undefined
      const priorPrivate = this.data.privateReplies[channelId]
      const readAt = historyVersion(this.data.state, channelId)
      const page = await api.messages(channelId, before, catchUp?.signal)
      if (page.privateReplies && this.data.privateReplies[channelId] === priorPrivate) this.set({ privateReplies: { ...this.data.privateReplies, [channelId]: page.privateReplies.map((m) => ({ ...m, private_reply: true })) } })
      const now = this.data.messages[channelId]
      page.messages = this.historyReceipts(page.messages, now)
      const latest = now?.list ?? []
      if (older) {
        this.setMessages(channelId, { ...now, list: [...page.messages, ...latest], hasMore: page.hasMore, loading: false })
        return
      }
      const first = page.messages[0]?.id, end = page.messages.at(-1)?.id
      // An older last id can mean the previous tail was deleted while we
      // slept. Only local sends and rows that arrived during this read can
      // stand beyond its end. A row already cached is not a live arrival.
      const cached = new Set<string>()
      for (const m of current?.list ?? []) if (!m.local && snowflakeGt(m.id, end)) cached.add(m.id)
      const newer = [...latest, ...(now?.waiting ?? [])].filter(m => {
        if (m.local) return !m.nonce || !page.messages.some(row => row.author.id === m.author.id && row.nonce === m.nonce)
        return snowflakeGt(m.id, end) && !cached.has(m.id)
      })
      if (!keep || !first) this.setMessages(channelId, { list: mergeById(page.messages, newer), hasMore: page.hasMore, loading: false, readAt })
      else {
        // What is loaded stays; the page replaces its own span (so deletions there show).
        // After a sleep only what was loaded when the socket closed is known to be whole:
        // a message that arrived live since then is in the list and in the page, and says
        // nothing about the ones before it.
        const whole = latest.filter((m) => !snowflakeGt(m.id, end) && !(now?.staleFrom && snowflakeGt(m.id, now.staleFrom)))
        const kept = page.hasMore ? whole.filter((m) => snowflakeGt(first, m.id)) : []
        const list = mergeById(kept, [...page.messages, ...newer])
        // A gap only when the newest page starts after everything whole: it does not overlap.
        const tail = kept.length && kept.length === whole.length ? kept.at(-1)?.id : undefined
        // The gap that stood in for an overdue catch-up goes: this page says where the hole is, if there is one.
        const known = (now?.gaps ?? []).filter((g) => !(now?.overdue && g.after === now.staleFrom))
        const gaps = [...known.map((g) => ({ after: g.after, before: snowflakeGt(g.before, first) ? first : g.before })), ...(tail && !known.some((g) => g.after === tail) ? [{ after: tail, before: first }] : [])]
        this.setMessages(channelId, { ...now, list, hasMore: page.hasMore && (now?.hasMore ?? true), loading: false, gaps: openGaps(list, gaps), staleFrom: undefined, waiting: undefined, overdue: undefined, kept: undefined, readAt })
      }
      this.catchUpOver(channelId)
      this.showWaiting(channelId)
    } catch (error) {
      const now = this.data.messages[channelId]
      this.setMessages(channelId, { ...now, list: now?.list ?? current?.list ?? [], hasMore: current?.hasMore ?? false, loading: false })
      if (!older && now?.staleFrom) this.catchUpFailed(channelId)
      throw error
    } finally {
      window.clearTimeout(givenUp)
      this.refreshQueued(channelId)
    }
  }

  /** Settles once a chat has messages to show (asking the hub for them if none are here), or
   *  failed to get them, or after `ms`, whichever is first. A phone slides a chat in only then
   *  (App.tsx open), so what slides in is the chat and not its loading skeleton. */
  messagesReady(channelId: string, ms: number): Promise<void> {
    if (this.data.messages[channelId]?.list.length) return Promise.resolve()
    void this.loadMessages(channelId).catch(() => {})
    // Rows (the hub's page, or a page this device kept, read from disk first), or a load that
    // ended without any (failed): either way the wait is over.
    return new Promise<void>((resolve) => {
      const check = () => { const m = this.data.messages[channelId]; if (m && (m.list.length || !m.loading)) done() }
      const done = () => { off(); window.clearTimeout(timer); resolve() }
      const off = this.subscribe(check)
      const timer = window.setTimeout(done, ms)
      check()
    })
  }


  private refreshAfter = new Set<string>()
  private refreshQueued(channelId: string) {
    // A catch-up that just failed has its next try set: the queued one is that try.
    if (this.refreshAfter.delete(channelId) && !this.catchUps.get(channelId)?.retry) void this.loadMessages(channelId, { refresh: true, inPlace: this.shown.has(channelId) }).catch(() => {})
  }

  // Loads the next page into a gap; the gap closes when that page reaches the messages on its far
  // side. A reader below the gap has it loaded from its newer side (`older`), the page nearest to
  // him first, as older history loads above him; anyone else from its older side. The gap of an
  // overdue catch-up is only loaded from its older side: what is known to be whole grows from there.
  async fillGap(channelId: string, after: string, older = false) {
    const current = this.data.messages[channelId]
    const gap = current?.gaps?.find((g) => g.after === after)
    if (!current || current.loading || !gap) return
    if (current.staleFrom === after) older = false
    this.setMessages(channelId, { ...current, loading: true, filling: after })
    try {
      const page = older ? await api.messages(channelId, gap.before) : await api.messagesAfter(channelId, after)
      const now = this.data.messages[channelId]!
      page.messages = this.historyReceipts(page.messages, now)
      const start = page.messages[0]?.id, end = page.messages.at(-1)?.id
      const gaps = (now.gaps ?? []).flatMap((g) => g.after !== after ? [g]
        : older ? (page.hasMore && start && snowflakeGt(start, g.after) && snowflakeGt(g.before, start) ? [{ after: g.after, before: start }] : [])
        : page.hasMore && end && snowflakeGt(g.before, end) ? [{ after: end, before: g.before }] : [])
      const list = mergeById(now.list, page.messages)
      // Filling the gap of an overdue catch-up: what is known to be whole now reaches the end of
      // this page, and a page that reaches the newest message is the catch-up itself.
      const stale = now.staleFrom !== after ? {} : page.hasMore ? { staleFrom: end ?? after } : { staleFrom: undefined, overdue: undefined }
      this.setMessages(channelId, { ...now, list, loading: false, filling: undefined, gaps: openGaps(list, gaps), ...stale })
      if (now.staleFrom === after && !page.hasMore) this.catchUpOver(channelId)
    } catch (error) {
      const now = this.data.messages[channelId]
      if (now) this.setMessages(channelId, { ...now, loading: false, filling: undefined })
      throw error
    } finally {
      this.refreshQueued(channelId)
    }
  }

  private setMessages(channelId: string, value: ChannelMessages) {
    this.set({ messages: { ...this.data.messages, [channelId]: value } })
    // What an open chat shows, once whole, is kept on the device for the next time it opens.
    if (!value.loading && !value.staleFrom && !value.filling && this.shown.has(channelId)) keepPage(channelId, value.list)
  }

  // The owner's message shows as soon as they press Enter, as on Discord; the hub's copy
  // replaces it when it comes back (the reply to the send or its live event, whichever is first).
  // A voice note (`voice`: its recording here, its length and waveform) shows the same way.
  // `nonce`: a typed message on its way through the outbox (outbox.ts), which the hub's copy is matched by.
  // `attachments`: a message's files, already at the hub, shown in its row while it waits.
  sendLocal(channelId: string, content: string, replyTo?: Message, ping = true, flags?: number, delivery?: Delivery, voice?: Message['local_voice'], nonce?: string, attachments: Message['attachments'] = []) {
    const page = this.data.messages[channelId], state = this.data.state
    // The owner's name and picture come from their own last message here, else the user list.
    const me = state && (page?.list.findLast((m) => m.author.id === state.me.id && !m.local)?.author ?? state.users.find((u) => u.id === state.me.id))
    if (!page || !me) return undefined
    const now = (BigInt(Date.now()) - 1420070400000n) << 22n
    const tail = BigInt(page.list.at(-1)?.id ?? '0') + 1n
    const id = String(now > tail ? now : tail)
    const m: Message = withDelivery({ id, channel_id: channelId, author: me, content, timestamp: new Date().toISOString(), edited_timestamp: null, type: replyTo ? 19 : 0, attachments, embeds: [], mentions: replyTo && ping && replyTo.author.id !== me.id ? [replyTo.author] : [], ...((flags || voice) && { flags: (flags ?? 0) | (voice ? IS_VOICE : 0) }), ...(replyTo && { message_reference: { message_id: replyTo.id, channel_id: channelId } }), local: true, ...(voice && { local_voice: voice }), ...(nonce && { nonce }) }, delivery)
    this.setMessages(channelId, { ...page, list: [...page.list, m], sent: id })
    return id
  }

  // Who sends (outbox.ts for typed messages, voice-outbox.ts for voice notes) says what still waits
  // to go in a chat, and hears that the hub has one.
  senders: Array<{
    waitingIn: (channelId: string) => Array<{ nonce: string; content: string; flags?: number; reply?: { id: string; ping: boolean }; delivery?: Delivery; attachments?: Message['attachments']; voice?: Message['local_voice']; failed?: string; final?: boolean; waiting?: boolean }>
    arrived: (nonce: string, m: Message) => void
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
  dropNonce(channelId: string, nonce: string) {
    const row = this.data.messages[channelId]?.list.find((r) => r.local && r.nonce === nonce)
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
    if (!page || page.list.some((r) => r.nonce === o.nonce)) return
    const replied = o.reply ? page.list.find((r) => r.id === o.reply!.id) : undefined
    this.sendLocal(channelId, o.content, replied, o.reply?.ping ?? true, o.flags, o.delivery, o.voice, o.nonce, o.attachments)
    if (o.failed) this.failNonce(channelId, o.nonce, o.failed, o.final)
    if (o.waiting) this.waitNonce(channelId, o.nonce, true)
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
    if (local) this.dropLocal(m.channel_id, local)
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
    const known = page.list.find((row) => row.id === m.id)
    m = this.receipts.row(this.data.state?.me.id, m, known ?? page.waiting?.find(row => row.id === m.id))
    const local = !known && m.author.id === this.data.state?.me.id ? m.nonce ? page.list.find((row) => row.local && row.nonce === m.nonce) : page.list.find((row) => row.local && row.content === m.content && Boolean(row.local_voice) === Boolean((m.flags ?? 0) & IS_VOICE)) : undefined
    // Back from a sleep, other people's messages wait for the newest page: shown now, one
    // would stand right under what was loaded, as if nothing had been missed in between.
    // For a bounded time: once the catch-up is overdue they are shown, behind a gap.
    if (page.staleFrom && !page.overdue && !known && !local && !sent) {
      this.setMessages(m.channel_id, { ...page, waiting: mergeById(page.waiting ?? [], [m]) })
      return this.holdBack(m.channel_id)
    }
    if (local && local.nonce) for (const sender of this.senders) sender.arrived(local.nonce, m)
    const merged = mergeById(local ? page.list.filter((row) => row !== local) : page.list, [m])
    // A chat nobody shows keeps only its newest messages, as when it was left: one an agent keeps
    // posting to grew without end, and every message re-sorted the whole list.
    const hidden = !this.shown.has(m.channel_id) && !page.loading && merged.length > KEEP_HIDDEN
    const list = hidden ? merged.slice(-KEEP_HIDDEN) : merged
    this.setMessages(m.channel_id, { ...page, list, ...(hidden && { hasMore: true, gaps: openGaps(list, page.gaps) }), ...(page.staleFrom && page.overdue && { gaps: hole(page.staleFrom, list, hidden ? openGaps(list, page.gaps) : page.gaps) }) })
  }

  dismissPrivateReply(channelId: string, id: string) {
    const here = this.data.privateReplies[channelId]
    if (here?.some((m) => m.id === id)) this.set({ privateReplies: { ...this.data.privateReplies, [channelId]: here.filter((m) => m.id !== id) } })
  }

  // Discord's Mark Unread: read up to just before the message, here and on every device.
  markUnread(channelId: string, messageId: string) {
    const before = String(BigInt(messageId) - 1n)
    // In place of any read of this channel still on its way.
    const change = this.reads.make(channelId, (seen) => ({ ...seen, [channelId]: before }), true)
    delete this.unsentRead[channelId]
    this.setSeen(channelId, before)
    this.set({ held: { ...this.data.held, [channelId]: messageId } })
    // The mentions from there on are unread again: counted at once where the messages are loaded.
    const counted = this.countMentions(channelId, before)
    void api.markUnread(channelId, messageId).then(
      () => {
        this.reads.taken(channelId, change)
        if (!counted) this.askMentions(channelId, before)
      },
      () => this.reads.drop(channelId, change),
    )
  }

  // A read position put back where it was (Undo on the Mentions page), here and on every device;
  // unlike Mark Unread it does not hold the chat. No position: nothing in it read.
  restoreSeen(channelId: string, messageId: string | undefined) {
    const at = messageId ?? '0'
    const change = this.reads.make(channelId, (seen) => ({ ...seen, [channelId]: at }), true)
    delete this.unsentRead[channelId]
    this.setSeen(channelId, messageId ?? null)
    const counted = this.countMentions(channelId, at)
    void api.markUnread(channelId, String(BigInt(at) + 1n)).then(
      () => {
        this.reads.taken(channelId, change)
        if (!counted) this.askMentions(channelId, at)
      },
      () => this.reads.drop(channelId, change),
    )
  }

  /** Unread mentions he dismissed (or took back, `by` above zero) in a chat: its count follows at once. */
  shiftMentions(channelId: string, by: number) {
    this.setMentions(channelId, Math.max(0, (this.data.mentions[channelId] ?? 0) + by))
  }

  private setMentions(channelId: string, count: number) {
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
    const reachesEnd = !snowflakeGt(this.lasts[channelId], rows.at(-1)?.id)
    if (!reachesBack || !reachesEnd || page.gaps?.some((g) => snowflakeGt(g.before, after))) return false
    const roles = rolesHere(this.data.state, channelId)
    this.setMentions(channelId, rows.filter((m) => snowflakeGt(m.id, after) && mentionsUser(m, me, roles)).length)
    return true
  }

  // The same count from the hub, once it has the new position: its unread mentions here.
  private asking = new Set<string>()
  private askMentions(channelId: string, after: string) {
    if (this.asking.has(channelId)) return
    this.asking.add(channelId)
    void api.inbox({ channelId }).then(
      ({ mentions }) => {
        this.asking.delete(channelId)
        // Not if the position moved again meanwhile: that move counted for itself.
        if ((this.data.seen[channelId] ?? '0') === after) this.setMentions(channelId, mentions.filter((m) => !m.read).length)
      },
      () => void this.asking.delete(channelId),
    )
  }

  // Long history scrolled back through costs memory in every view of it: a channel
  // nobody shows keeps only its newest messages, and loads older ones again on scroll.
  private shown = new Map<string, number>()
  private hidden = new Set<string>()

  // Bound closed histories by recency of use, not by the arrival of new messages.
  // Only evict a page we can load again. In particular, never discard an unfinished send.
  private rememberClosed(channelId: string) {
    this.hidden.add(channelId)
    if (this.hidden.size <= KEEP_CHATS) return
    const messages = { ...this.data.messages }
    const privateReplies = { ...this.data.privateReplies }
    for (const id of this.hidden) {
      const page = messages[id]
      if (page && (page.loading || page.filling || page.waiting?.length || page.list.some(m => m.local || m.pending || m.local_voice))) continue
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
  private readers = new Map<string, () => boolean>()
  follow(channelId: string, atEnd: () => boolean) {
    this.readers.set(channelId, atEnd)
    return () => { if (this.readers.get(channelId) === atEnd) this.readers.delete(channelId) }
  }
  show(channelId: string) {
    this.hidden.delete(channelId)
    this.shown.set(channelId, (this.shown.get(channelId) ?? 0) + 1)
    return () => {
      const left = (this.shown.get(channelId) ?? 1) - 1
      if (left > 0) return void this.shown.set(channelId, left)
      this.shown.delete(channelId)
      // Gaps belong to the view that slept: opening the channel again starts from the newest.
      const current = this.data.messages[channelId]
      const cut = current?.gaps?.at(-1)?.before
      if (current && cut && !current.loading) this.setMessages(channelId, { ...current, list: current.list.filter((m) => !snowflakeGt(cut, m.id)), hasMore: true, gaps: undefined })
      this.trimMessages(channelId, KEEP_HIDDEN)
      this.catchUpOver(channelId)
      this.rememberClosed(channelId)
    }
  }

  trimMessages(channelId: string, keep: number) {
    const current = this.data.messages[channelId]
    if (!current || current.loading || current.list.length <= keep) return
    const list = current.list.slice(-keep)
    this.setMessages(channelId, { ...current, list, hasMore: true, gaps: openGaps(list, current.gaps) })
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
    this.keepSeen()
    this.set({ seen })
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
    if (!this.seenTimer) return
    clearTimeout(this.seenTimer)
    this.seenTimer = null
    try {
      if (localStorage.getItem('seen') !== null) localStorage.setItem('seen', JSON.stringify(this.data.seen))
    } catch {
      // Storage full or unavailable: the hub has the reads.
    }
  }

  markSeen(channelId: string, messageId?: string) {
    if (channelId in this.data.held) return
    const last = messageId ?? this.lasts[channelId]
    if (!last || !snowflakeGt(last, this.data.seen[channelId])) return
    const seen = { ...this.data.seen, [channelId]: last }
    this.keepSeen()
    // The mention counts stay the same object unless this chat had some: every view of them
    // (the sidebar among them) would be drawn again for nothing.
    const { [channelId]: _, ...mentions } = this.data.mentions
    this.set(channelId in this.data.mentions ? { seen, mentions } : { seen })
    // Sent 400 ms later, batched, so a quick pass through threads costs one request.
    this.unsentRead[channelId] = { at: last, change: this.reads.make(channelId, (seen) => (snowflakeGt(last, seen[channelId]) ? { ...seen, [channelId]: last } : seen), true) }
    window.clearTimeout(this.readTimer)
    this.readTimer = window.setTimeout(() => {
      const batch = Object.entries(this.unsentRead)
      this.unsentRead = {}
      void api.markRead(Object.fromEntries(batch.map(([id, read]) => [id, read.at]))).then(
        () => {
          for (const [id, read] of batch) this.reads.taken(id, read.change)
        },
        // Not taken: each goes with the next batch, unless the channel was read further or marked unread since.
        () => {
          for (const [id, read] of batch) if (this.reads.has(id, read.change)) this.unsentRead[id] = read
        },
      )
    }, 400)
  }

  markAllSeen(channelIds: string[]) {
    for (const id of channelIds) this.markSeen(id)
  }

  channel(id: string): Channel | undefined {
    const state = this.data.state
    return state ? (byId(state.channels, id) ?? byId(state.threads, id) ?? this.data.opened[id] ?? undefined) : undefined
  }

  // A chat the lists do not have, asked for by id (#/c/<id>): kept apart from them, so it shows
  // where it is opened and nowhere else. Unknown to the hub (or not this person's): nothing.
  async openById(id: string) {
    if (!/^\d{1,20}$/.test(id) || this.channel(id) || this.data.opened[id] === null) return
    // Its newest message is not kept in `lasts`: nothing counts it unread.
    const { last_message_id: _newest, ...channel } = await api.channel(id).catch(() => ({ id: '', type: -1 }) as ChannelIn)
    if (this.channel(id)) return
    this.set({ opened: { ...this.data.opened, [id]: channel.id === id ? channel : null } })
  }

  // A direct message: the hub's one if it exists, else a new one; it joins the list at once.
  async openDm(to: { recipient_id: string } | { machine: string }) {
    const existing = this.data.state?.channels.find((c) => isDm(c) && ('machine' in to ? c.machine?.toLowerCase() === to.machine.toLowerCase() : !c.machine && c.recipients?.some((u) => u.id === to.recipient_id)))
    if (existing) return existing
    const c = await api.openDm(to)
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
    const { last_message_id, ...channel } = heard
    if ('last_message_id' in heard) this.newest.set(channel.id, last_message_id || null)
    const key = THREAD_TYPES.has(channel.type) ? 'threads' : 'channels'
    const list = state[key]
    const index = list.findIndex((c) => c.id === channel.id)
    const merged = index >= 0 ? { ...list[index], ...channel } : channel
    const next = index >= 0 ? list.map((c, i) => (i === index ? merged : c)) : [...list, merged]
    this.set({ state: { ...state, [key]: next } })
  }

  removeMessages(channelId: string, ids: readonly string[]) {
    const gone = new Set(ids)
    const remove = (list: Message[]) => list.filter((m) => !(m.channel_id === channelId && gone.has(m.id)))
    this.patchMessages(channelId, remove)
    for (const id of ids) if (this.isBookmarked(id)) this.editBookmarks(`saved:${id}`, unsave(id))
    // A loaded thread can also show its parent's starter.
    for (const t of this.data.state?.threads ?? []) if (t.parent_id === channelId && this.data.messages[t.id]?.list.some((m) => gone.has(m.id))) this.patchMessages(t.id, remove)
  }

  private patchMessages(channelId: string, fn: (list: Message[]) => Message[]) {
    const current = this.data.messages[channelId]
    if (current) this.setMessages(channelId, { ...current, list: fn(current.list), ...(current.waiting && { waiting: fn(current.waiting) }) })
  }

  private bumpLastMessage(channelId: string, messageId: string) {
    if (this.channel(channelId) && snowflakeGt(messageId, this.lasts[channelId])) this.newest.set(channelId, messageId)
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
    this.batch(() => this.applyEvent(t, d))
  }
  // Several changes, told to the listeners once.
  private batch(change: () => void) {
    this.applying++
    try {
      change()
    } finally {
      this.settle()
    }
  }
  private settle() {
    if (--this.applying === 0) {
      if (this.untold) {
        this.untold = false
        for (const listener of this.listeners) listener()
      }
      this.newest.tell()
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
    if (this.applying > 0) this.later.add(tell)
    else tell()
  }
  // A phone's slide between the list and a chat, or one chat over another (App.tsx navSlide): what
  // arrives meanwhile (the new chat's messages, its links and queue, a live update) is applied,
  // and the parts are told once it is over, not in the middle of the move. On his iPhone every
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

  private applyEvent(t: string, d: any, replay = false) {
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
      case 'MENTIONS_RESTORED':
        if (d?.mentions && typeof d.mentions === 'object') this.set({ mentions: d.mentions })
        break
      case 'PANEL_UPDATE':
        if (d?.slot === 'board' && typeof d.thread_id === 'string') {
          window.dispatchEvent(new CustomEvent(BOARD_UPDATED, { detail: d.thread_id }))
          if (d.open === true && typeof d.v === 'number') window.dispatchEvent(new CustomEvent(BOARD_AUTO_OPEN, { detail: { thread: d.thread_id, v: d.v } }))
        }
        break
      // One live block of the latest version, straight into the block that shows it.
      case 'PANEL_BLOCK':
        if (d?.slot === 'board' && typeof d.thread_id === 'string' && typeof d.v === 'number' && typeof d.id === 'string' && typeof d.text === 'string') patchLive(d.thread_id, d.v, d.id, d.text, typeof d.updated_at === 'string' ? d.updated_at : undefined)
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
        const { channel_id: id, message_id: at, manual } = d as { channel_id: string; message_id: string | null; manual: boolean }
        if (manual) {
          this.reads.drop(id)
          this.setSeen(id, at)
          // Marked unread, here or on another device: the mentions after it count again.
          if (!this.countMentions(id, at ?? '0')) this.askMentions(id, at ?? '0')
        } else if (at && snowflakeGt(at, this.data.seen[id])) {
          this.setSeen(id, at)
          if (!snowflakeGt(this.lasts[id], at)) {
            const { [id]: _, ...mentions } = this.data.mentions
            this.set({ mentions })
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
        if (news && Date.now() - Number((BigInt(message.id) >> 22n) + 1420070400000n) < 60_000) for (const listener of incoming) listener(message)
        const me = this.data.state?.me.id
        // The person's own message is their next turn: an agent may open the board again.
        if (me && message.author.id === me) nextTurn(message.channel_id)
        const mention = Boolean(me && mentionsUser(message, me, rolesHere(this.data.state, message.channel_id)))
        if (this.stateLoads.size && news) this.duringStateLoad(t, { channelId: message.channel_id, id: message.id, mention })
        if (mention && snowflakeGt(message.id, this.data.seen[message.channel_id]))
          this.set({ mentions: { ...this.data.mentions, [message.channel_id]: (this.data.mentions[message.channel_id] ?? 0) + 1 } })
        this.receiveMessage(message)
        if (news) this.bumpLastMessage(message.channel_id, message.id)
        if (news && this.readers.get(message.channel_id)?.()) this.markSeen(message.channel_id, message.id)
        const typing = this.data.typing[message.channel_id]
        if (typing?.[message.author.id]) {
          const { [message.author.id]: _, ...rest } = typing
          this.setTyping(message.channel_id, rest)
        }
        break
      }
      case 'MESSAGE_UPDATE':
        {
          // Full replacement: Discord omits empty fields (components: []).
          const replace = (list: Message[]) => list.map((m) => (m.id === d.id ? { ...this.receipts.row(this.data.state?.me.id, d as Message, m), reactions_summary: m.reactions_summary, ...keepClicked(m, d as Message) } : m))
          // The bot has made the thread a fork asked for, once: it opens if he waited for it in
          // the thread he sent from (queue.ts), else the app says so, with Open.
          const forkThread = forkThreadOf(d as Message)
          if (forkThread && d.author?.id === this.data.state?.me.id && this.data.messages[d.channel_id]?.list.some((m) => m.id === d.id && !forkThreadOf(m))) {
            const here = /^#\/c\/(\d+)/.exec(location.hash)?.[1] ?? null
            if (forkToOpen(d.channel_id, d.id, here)) location.hash = `#/c/${forkThread}`
            else this.notice('Fork started', { label: 'Open', run: () => sessionActions.openThread?.(forkThread) })
          }
          this.patchMessages(d.channel_id, replace)
          if (this.isBookmarked(d.id)) this.editBookmarks(`text:${d.id}`, (list) => list.map((b) => (b.message.id === d.id ? { ...b, message: { ...b.message, ...(d as Message) } } : b)))
          // A thread starter is shown inside its thread too.
          for (const thread of this.data.state?.threads ?? []) if (thread.parent_id === d.channel_id && this.data.messages[thread.id]?.list.some(m => m.id === d.id)) this.patchMessages(thread.id, replace)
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
        this.removeMessages(d.channel_id, [d.id])
        break
      case 'MESSAGE_DELETE_BULK':
        this.removeMessages(d.channel_id, d.ids)
        break
      case 'MESSAGE_REACTION_ADD':
      case 'MESSAGE_REACTION_REMOVE': {
        const add = t === 'MESSAGE_REACTION_ADD'
        const me = d.user_id === this.data.state?.me.id
        const update = (list: Message[]) =>
          list.map((m) => {
            if (m.id !== d.message_id) return m
            const reactions = [...(m.reactions_summary ?? [])]
            const index = reactions.findIndex((r) => r.emoji === d.emoji.name)
            const current = index >= 0 ? reactions[index]! : { emoji: d.emoji.name as string, count: 0, me: false }
            if (add && me && current.me) return m
            const next = { ...current, count: current.count + (add ? 1 : -1), me: me ? add : current.me }
            if (index >= 0) reactions[index] = next
            else reactions.push(next)
            return { ...m, reactions_summary: reactions.filter((r) => r.count > 0) }
          })
        for (const [channelId] of Object.entries(this.data.messages)) this.patchMessages(channelId, update)
        break
      }
      case 'THREAD_CREATE':
      case 'THREAD_UPDATE':
      case 'CHANNEL_CREATE':
      case 'CHANNEL_UPDATE': {
        const c = d as Channel
        if (isDm(c)) this.addUsers(c.recipients ?? [])
        this.upsertChannel(isDm(c) ? { ...c, guild_id: DM_GUILD } : c)
        // The gateway's DM lacks the hub's own fields (machine, note): read them back.
        if (isDm(c) && !('machine' in c)) void this.refreshDms()
        break
      }
      case 'THREAD_DELETE':
      case 'CHANNEL_DELETE': {
        const state = this.data.state
        if (state) this.set({ state: { ...state, channels: state.channels.filter((c) => c.id !== d.id), threads: state.threads.filter((c) => c.id !== d.id) } })
        this.newest.set(d.id, null)
        break
      }
      case 'SERVICES': {
        this.servicesHeard++
        this.replicasHeard++
        const { services, replicas } = d as Pick<Data, 'services' | 'replicas'>
        this.set({ services, replicas })
        break
      }
      // What changed alone (this window said it takes it: api.ts focus `takes`). Without a list yet
      // there is nothing to change: the panel reads the whole list when it opens.
      case 'SERVICES_CHANGED': {
        this.replicasHeard++
        const { changed, removed, replicas } = d as { changed: Service[]; removed: string[]; replicas?: Data['replicas'] }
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
      case 'GUILD_UPDATE': {
        const g = d as { id: string; name: string; icon?: string | null }
        const state = this.data.state
        const icon = g.icon === undefined ? {} : { icon: g.icon }
        if (state?.guilds) this.set({ state: { ...state, guilds: state.guilds.map((x) => (x.id === g.id ? { ...x, name: g.name, ...icon } : x)), guild: state.guild.id === g.id ? { ...state.guild, name: g.name } : state.guild } })
        break
      }
      // Who may see what changed: refetch, once for a burst.
      case 'ACCESS_CHANGED':
        window.clearTimeout(this.accessTimer)
        this.accessTimer = window.setTimeout(() => void this.loadState().catch(() => {}), 150)
        break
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
        this.set({ state: { ...state, users, members: { ...state.members, [d.guild_id]: members } } })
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
      case 'FAVOURITES_UPDATE':
        this.set({ favourites: (d as { favourites: string[] }).favourites })
        break
      case 'CLOSED_DMS_UPDATE':
        this.set({ closedDms: (d as { closed_dms: Record<string, number> }).closed_dms })
        break
      case 'SESSION_LINKS': {
        const counts = d as Record<string, number>
        // Only views that are showing links refetch; the rest read the counts.
        const stale = Object.keys(this.data.linked)
        this.set({ links: counts })
        for (const id of stale) void this.loadLinks(id).catch(() => {})
        break
      }
      case QUEUE_EVENT:
        receiveQueue(d)
        break
      case 'SESSION_STATE': {
        this.loadingOverview?.add(d.id)
        const { [d.id]: _, ...rest } = this.data.sessions
        this.set({ sessions: d.removed ? rest : { ...this.data.sessions, [d.id]: sampleRun(activitySummary(d as SessionSummary), this.data.online ? d.server_time_ms : undefined) } })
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
        if (this.data.state) this.present.set(d.user_id, d)
        break
      }
      case 'USER_SETTINGS_UPDATE': {
        const state = this.data.state
        if (state) this.set({ state: { ...state, user_status: d } })
        break
      }
      // The hub's owner turned recording of how he uses the app on or off (telemetry.ts).
      case 'TELEMETRY': {
        const state = this.data.state
        if (state) this.set({ state: { ...state, telemetry: d.on === true, ...(typeof d.gen === 'number' && { telemetry_gen: d.gen }) } })
        break
      }
      case 'NOTIFICATION_SETTINGS_UPDATE': {
        const state = this.data.state
        const n = state?.notifications
        if (state && n) this.set({ state: { ...state, notifications: { ...n, settings: { ...n.settings, [d.scope_id]: { level: d.level, muted_until: d.muted_until } } } } })
        break
      }
      case 'THREAD_MEMBER_UPDATE':
        this.threadMember(d.id, d.joined)
        break
      case 'USER_GUILD_SETTINGS_UPDATE':
        this.hideMuted(d.guild_id, d.hide_muted_channels)
        break
      case 'REQUEST_CREATE':
      case 'REQUEST_UPDATE':
        this.upsertRequest(d as HubRequest)
        break
      case 'MACHINES_UPDATE':
        this.set({ machines: d as MachineSummary[] })
        break
      case 'TYPING_START': {
        // A notice lasts ten seconds; one from before this window showed the channel says what is left.
        const lasts = typeof d.expires_in_ms === 'number' ? Math.max(0, Math.min(10_000, d.expires_in_ms)) : 10_000
        const known = this.data.typing[d.channel_id]?.[d.user_id] ?? 0
        this.setTyping(d.channel_id, { ...(this.data.typing[d.channel_id] ?? {}), [d.user_id]: Math.max(known, Date.now() + lasts) })
        break
      }
    }
    if (replay) return
    this.emit(t, d)
    eventSettled()
  }

  // After a reconnect: refetch state and every loaded channel.
  // Every guild on the hub, primary first; older hubs only send the one.
  guilds(): Guild[] {
    const state = this.data.state
    return state ? (state.guilds?.length ? state.guilds : [{ ...state.guild, icon: null }]) : []
  }

  guildOf(channelId: string): string | undefined {
    const state = this.data.state
    return [...(state?.channels ?? []), ...(state?.threads ?? [])].find((c) => c.id === channelId)?.guild_id ?? state?.guild.id
  }

  // Slash commands registered in the channel's guild.
  commandsFor(channelId: string): Command[] {
    const state = this.data.state
    const guild = this.guildOf(channelId)
    return (guild ? state?.guildCommands?.[guild] : undefined) ?? state?.commands ?? []
  }

  // Output-only view: the owner's choice, else Discord-locked threads (read-only feeds).
  isOutput(channel: Channel): boolean {
    return this.data.output[channel.id] ?? Boolean(channel.thread_metadata?.locked)
  }

  async setOutput(channel: Channel, output: boolean) {
    const auto = Boolean(channel.thread_metadata?.locked)
    const value = output === auto ? null : output
    const { [channel.id]: _, ...rest } = this.data.output
    this.set({ output: value === null ? rest : { ...rest, [channel.id]: value } })
    await api.setOutput(channel.id, value)
  }

  private noticeTimer = 0
  // For a choice made from a menu, which has nowhere else to say why it failed.
  readonly say = (error: Error) => this.notice(error.message)

  notice(text: string, action?: { label: string; run: () => void }) {
    window.clearTimeout(this.noticeTimer)
    this.set({ notice: text, noticeAction: action ?? null })
    this.noticeTimer = window.setTimeout(() => this.set({ notice: null, noticeAction: null }), 3000)
  }

  upsertScheduled(s: Schedule) {
    const rest = this.data.scheduled.filter((x) => x.id !== s.id)
    this.set({ scheduled: waiting(s) ? sortScheduled([...rest, s]) : rest })
  }

  upsertReminder(reminder: Reminder) {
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

  private async loadBookmarks() {
    const asked = this.saves.ask()
    let list: Bookmark[]
    try {
      list = (await api.bookmarks()).bookmarks
    } catch (error) {
      this.saves.fail(asked)
      throw error
    }
    this.set({ bookmarks: this.saves.land(asked, list) })
  }

  upsertBookmark(bookmark: Bookmark) {
    this.editBookmarks(`saved:${bookmark.message.id}`, save(bookmark))
    if (!this.data.bookmarks) this.set({ bookmarks: [bookmark] })
  }

  async toggleBookmark(channelId: string, messageId: string) {
    const was = this.data.bookmarks?.find((b) => b.message.id === messageId)
    if (!was) {
      const saved = await api.bookmark(channelId, messageId, true)
      if (saved) this.upsertBookmark(saved)
      return
    }
    const key = `saved:${messageId}`
    let made: { taken: number } | undefined
    await this.choose(
      () => { made = this.editBookmarks(key, unsave(messageId), true) },
      () => {
        this.saves.drop(key, made)
        if (this.data.bookmarks) this.set({ bookmarks: save(was)(this.data.bookmarks) })
      },
      () => api.bookmark(channelId, messageId, false),
    )
    if (made) this.saves.taken(key, made)
  }

  dropReminder(id: string) {
    this.set({ reminders: (this.data.reminders ?? []).filter((r) => r.id !== id) })
  }



  async loadRequests() {
    const { requests } = await api.requests()
    this.set({ requests })
  }

  upsertRequest(request: HubRequest) {
    this.set({ requests: [request, ...this.data.requests.filter((r) => r.id !== request.id)].sort((a, b) => b.created_at - a.created_at) })
  }

  // The hub sends the whole list again whenever it changes. A list asked for crosses such an
  // update on a busy machine: one that comes back after an update is older than it, and is left.
  private servicesHeard = 0
  private replicasHeard = 0

  async loadServices() {
    const heard = this.servicesHeard
    const copies = this.replicasHeard
    const { services, replicas } = await api.services()
    if (this.data.state?.hub_owner === false) return
    if (heard === this.servicesHeard) this.set(copies === this.replicasHeard ? { services, replicas } : { services })
  }

  async controlService(unit: string, verb: 'start' | 'stop' | 'restart') {
    const heard = this.servicesHeard
    const { services } = await api.serviceControl(unit, verb)
    if (heard === this.servicesHeard) this.set({ services })
  }

  async loadLinks(channelId: string) {
    const { links } = await api.links(channelId)
    const counts = { ...this.data.links, [channelId]: links.length }
    this.set({ linked: { ...this.data.linked, [channelId]: links }, links: counts })
  }


  private stateRetry: number | undefined
  private retryState(delay = 2000) {
    window.clearTimeout(this.stateRetry)
    this.stateRetry = window.setTimeout(() => {
      if (this.data.online) void this.loadState().catch(() => this.retryState(Math.min(delay * 2, 30_000)))
    }, delay)
  }

  async resync() {
    forgetMissingImages()
    this.emit('RESYNC', null)
    const previous = this.data.state
    // A state load that fails is tried again, and does not hold back the messages.
    window.clearTimeout(this.stateRetry)
    await this.loadState(true).catch(() => this.retryState())
    if (this.data.services) void this.loadServices().catch(() => {})
    const next = this.data.state
    const prior = previous?.history, current = next?.history
    const comparable = prior && current && prior !== current && prior.instance === current.instance && previous?.me.id === next?.me.id
    const first: string[] = [], rest: string[] = []
    for (const [id, page] of Object.entries(this.data.messages)) {
      if (this.shown.has(id)) first.push(id)
      // Keep the stale marker until the next open. A history checkpoint covers
      // ordinary message mutations, not private replies or pending local sends.
      else if (!(comparable && page.staleFrom && !page.loading && !page.waiting?.length && !page.overdue && !page.list.some((m) => m.local) &&
        !this.data.privateReplies[id]?.length && page.readAt && page.readAt === historyVersion(next, id))) rest.push(id)
    }
    const refresh = async (id: string) => this.loadMessages(id, { refresh: true, inPlace: this.shown.has(id) }).catch(() => {})
    await Promise.all(first.map(refresh))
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

const REPLAYED = new Set(['MESSAGE_ACK', 'THREAD_CREATE', 'THREAD_UPDATE', 'THREAD_DELETE', 'CHANNEL_CREATE', 'CHANNEL_UPDATE', 'CHANNEL_DELETE', 'CHANNEL_PERMISSIONS_UPDATE', 'GUILD_UPDATE', 'GUILD_ROLE_CREATE', 'GUILD_ROLE_UPDATE', 'GUILD_ROLE_DELETE', 'GUILD_MEMBER_ADD', 'GUILD_MEMBER_UPDATE', 'GUILD_MEMBER_REMOVE', 'MACHINE_ICONS_UPDATE', 'USER_UPDATE', 'OUTPUT_VIEW', 'FAVOURITES_UPDATE', 'CLOSED_DMS_UPDATE', 'SESSION_LINKS', 'NOTIFICATION_SETTINGS_UPDATE', 'USER_SETTINGS_UPDATE', 'PRESENCE_UPDATE', 'VOICE_STATE_UPDATE'])

const sortReminders = (list: Reminder[]) => [...list].sort((a, b) => a.at - b.at)
// A scheduled message still to post, or one that failed and should be seen.
const waiting = (s: Schedule) => s.kind === 'message' && (s.status === 'pending' || s.status === 'failed')
const sortScheduled = (list: Schedule[]) => [...list].sort((a, b) => (a.next_at ?? Infinity) - (b.next_at ?? Infinity))

// A message that mentions this person, as the hub counts it: it mentions everyone or a role of
// theirs, or names them in the text or lists them; not their own, and not the carrier of a board.
// The one rule for the live count, the Mark unread recount and the in-app notice.
export const mentionsUser = (m: Message, me: string, roles: string[] = []) =>
  !m.board_carrier && m.author.id !== me && (Boolean(m.mention_everyone) || Boolean(m.mention_roles?.some((id) => roles.includes(id))) || (m.content ?? '').includes(`<@${me}>`) || (m.content ?? '').includes(`<@!${me}>`) || Boolean(m.mentions?.some((u) => u.id === me)))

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

// Gaps whose earlier side is still loaded and whose later side is not reached yet. The message
// a gap was recorded after may itself be gone (deleted): what is loaded before it still counts.
function openGaps(list: Message[], gaps: Gap[] | undefined) {
  if (!gaps?.length) return undefined
  const open = gaps.filter((g) => list.some((m) => !snowflakeGt(m.id, g.after)) && snowflakeGt(g.before, g.after) && !list.some((m) => snowflakeGt(m.id, g.after) && snowflakeGt(g.before, m.id)))
  return open.length ? open : undefined
}

function mergeById(base: Message[], incoming: Message[]) {
  const map = new Map(base.map((m) => [m.id, m]))
  for (const m of incoming) map.set(m.id, { ...map.get(m.id), ...m })
  return [...map.values()].sort((a, b) => (snowflakeGt(a.id, b.id) ? 1 : a.id === b.id ? 0 : -1))
}

export const store = new Store()
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.hidden) store.saveSeen() })
  document.addEventListener('visibilitychange', store.typingShown)
  window.addEventListener('pagehide', store.saveSeen)
}

// A number that changes only when a channel or thread is added, removed or renamed. Asked on
// every message (each replaces the lists), so it compares the lists entry by entry and makes
// nothing: joining every name into one text made about 100 KB of strings a message for the
// garbage collector, whose sweeps of them showed up as a 1.3 s stall on the Mac.
const named = { channels: [] as Channel[], threads: [] as Channel[], version: 0 }
const sameNames = (a: Channel[], b: Channel[]) => a === b || (a.length === b.length && a.every((c, i) => c === b[i] || (c.id === b[i]!.id && c.name === b[i]!.name)))
export function nameVersion(state: HubState | null): number {
  if (!state || (state.channels === named.channels && state.threads === named.threads)) return named.version
  if (!sameNames(named.channels, state.channels) || !sameNames(named.threads, state.threads)) named.version++
  named.channels = state.channels
  named.threads = state.threads
  return named.version
}

// Counts over every session and every mention, which the rail, the inbox button and the open chat
// ask on each change of the store: worked out once for each map (the maps are replaced, never
// changed in place). Asked from each of them, a pass over his 900 sessions ran several times an
// event, and on his Mac one of those passes showed in a stall.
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
const mentionCounted = new WeakMap<Record<string, number>, number>()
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
// is indexed once, when first asked (the lists are replaced, never changed in place).
const indexes = new WeakMap<Channel[], Map<string, Channel>>()
export function byId(list: Channel[], id: string): Channel | undefined {
  let index = indexes.get(list)
  if (!index) indexes.set(list, (index = new Map(list.map((c) => [c.id, c]))))
  return index.get(id)
}
// A user by id, indexed the same way: every picture on screen asks (Avatar.tsx).
const userIndexes = new WeakMap<User[], Map<string, User>>()
export function userById(list: User[], id: string): User | undefined {
  let index = userIndexes.get(list)
  if (!index) userIndexes.set(list, (index = new Map(list.map((u) => [u.id, u]))))
  return index.get(id)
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
// One thread's session, drawn again only when it changes, and asked about only then.
export function useSession(threadId: string): SessionSummary | undefined {
  const subscribe = useCallback((listener: () => void) => store.onSession(threadId, listener), [threadId])
  return useSyncExternalStore(subscribe, () => store.data.sessions[threadId])
}
// The id of one channel's newest message, drawn again only when that one moves.
export function useLast(channelId: string | null | undefined): string | undefined {
  const subscribe = useCallback((listener: () => void) => (channelId ? store.onLast(channelId, listener) : () => {}), [channelId])
  return useSyncExternalStore(subscribe, () => (channelId ? store.lasts[channelId] : undefined))
}
// Every channel's newest message id, for a list that orders or marks its rows by them: it is
// drawn again for each message anywhere, so a part that shows one channel uses useLast.
export function useLasts(): Record<string, string> {
  return useSyncExternalStore(store.onLasts, () => store.lasts)
}
// One person's presence, drawn again only when theirs moves.
export function usePresence(userId: string | null | undefined): Presence | undefined {
  const subscribe = useCallback((listener: () => void) => (userId ? store.onPresence(userId, listener) : () => {}), [userId])
  return useSyncExternalStore(subscribe, () => (userId ? store.presences[userId] : undefined))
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
// The same for those linked threads themselves (their names and state marks).
export function useLinkedThreads(channelId: string): Record<string, Channel | undefined> {
  return useStore((d) => Object.fromEntries((d.linked[channelId] ?? []).map((l) => [l.id, d.state ? byId(d.state.threads, l.id) : undefined])), sameValues)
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
// no machine's category (a server several machines share) is its session's machine, as the hub knows it.
export function machineOf(state: HubState | null | undefined, channel: Channel | null | undefined): string | null {
  if (!state || !channel) return null
  const thread = THREAD_TYPES.has(channel.type)
  const project = thread ? ((channel.parent_id ? byId(state.channels, channel.parent_id) : undefined) ?? channel) : channel
  const category = project.parent_id ? byId(state.channels, project.parent_id) : undefined
  return (category ? machineNamed(state, category.name ?? '') : null) ?? (thread ? (store.data.sessions[channel.id]?.machine ?? null) : null)
}

// The machine a category stands for: "<machine>" or "Kimaki <machine>", where a mirrored
// server names the machine by its Discord bot ("Kimaki Desk PC" for "desk-pc").
export function machineNamed(state: HubState, category: string): string | null {
  const name = category.toLowerCase()
  const names = (m: string) => m.toLowerCase() === name || `kimaki ${m.toLowerCase()}` === name
  return state.machines.find(names) ?? Object.entries(state.machine_bots ?? {}).find(([, bot]) => names(bot.name))?.[0] ?? null
}

// How a machine's agent is named: its Discord bot's name ("Desk PC"), else the machine's.
export const agentName = (bots: HubState['machine_bots'], machine: string) => bots?.[machine]?.name ?? machineLabel(machine)
// Who wrote something, as shown: a bot by the name of the machine it posts for, anyone else by their own.
// The caller knows the machine: a message row has its chat's, a list resolves it from the channel (machineOf).
export const authorName = (bots: HubState['machine_bots'] | undefined, user: { bot?: boolean; username: string; global_name?: string | null } | undefined, machine: string | null | undefined) => (user?.bot && machine ? agentName(bots, machine) : displayName(user))
/** A message's author as the chat names it, wherever the message is shown or named outside its row
 *  (search, pins, the inbox, the reply bar): a machine's bot by the machine's name. */
export const shownAuthor = (state: HubState | null | undefined, channelId: string, author: Message['author']) => authorName(state?.machine_bots, author, machineOf(state, store.channel(channelId)))
// A machine named as its messages show it: once, from the loaded state, or in a component that follows changes.
export const machineName = (machine: string) => agentName(store.data.state?.machine_bots, machine)
export function useMachineName() {
  const bots = useStore((d) => d.state?.machine_bots)
  return (machine: string) => agentName(bots, machine)
}
