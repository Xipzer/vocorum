// Notification settings and Web Push. Settings are per user and per guild,
// category, channel or thread (Discord's levels: all messages, mentions only,
// nothing; plus mute until). Pushes go to installed PWAs for messages the
// settings allow and for sessions that start waiting on the owner ("needs
// you"). A device reading the destination is quiet; Do Not Disturb covers all devices.

import { getMessageVisibleText } from 'discord-digital-twin/src'
import { ChannelType } from 'discord-api-types/v10'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import { snowflake } from './today.ts'
import { P } from './access.ts'
import { machineFace, writerFace, machineTitle, machineTitleOf } from './alert-face.ts'
import { callOf, type CallLine } from './dm-calls.ts'
import type { DeviceConnection } from './events.ts'
import type { IconNumber } from './icon-number.ts'
import type { Hub } from './hub.ts'
import { appleAddress, ApplePush, APPLE_HOSTS, type AppleKeyState, type AppleResult, type AppleService } from './apple-push.ts'
import { ALERT_LIFE_MS, OwedAlerts, RANK, type Owed } from './owed-alerts.ts'
import { isPushEndpoint, loadVapidKeys, sendPush, subscriptionKeys, type VapidKeys } from './push.ts'
import { mentionsUser, mutedNow } from './red-number.ts'
import { rehearsal } from './rehearsal.ts'
import { PLAIN_MAX, plainText, type SessionSummary } from './sessions.ts'
import { ASKS_BARE, askWords } from './ask-words.ts'
import { formAbout, formAsks, formOf, MAIL_KIND, type OpenForm } from './form-types.ts'
import { runWords } from './run-words.ts'
import { displayText } from './hidden-words.ts'
import { coverBoxes, cutText, hideSpoilers } from './spoiler-text.ts'
import type { NotificationLevel, NotificationSetting, PushSubscription } from './store.ts'
import { relativeTimes } from './relative-time.ts'
import { withoutLines, writerIn, type Writer } from './writers.ts'
import { cutTo } from './signs.ts'
import { fileWords } from './file-words.ts'
import { inSentence } from './direction.ts'

export const DEFAULT_LEVEL: NotificationLevel = 'mentions'
const DEFAULT_SUBJECT = 'mailto:hub@vocorum.invalid'
const REPEAT_MS = 3000
// An app that has not answered for an alert by then is asleep, whatever its connection looks like.
const ANSWER_MS = 10_000
// After a start the hub learns again who is waiting, as threads are read and bots say hello.
const LEARNING_MS = 2 * 60_000
// A chat's unread messages are counted up to this many for an alert.
const COUNTED = 100
const SUPPRESS_NOTIFICATIONS = 1 << 12
const LOADING = 1 << 7
// Discord's message type of a call.
const CALL = 3
// Discord's deferred reply to an interaction (DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE).
const DEFERRED = 5
// Discord's interaction tokens last 15 minutes: a deferral still thinking by then is never answered.
const THINKING_TTL_MS = 15 * 60_000

export type PushKind = 'message' | 'mention' | 'needs_you' | 'reminder' | 'security' | 'call'
export type PushPayload = { kind: PushKind; title: string; body: string; tag: string; url: string; channel_id: string; guild_id: string | null; message_id: string | null; picture?: string; /** Of a call: whose, and until when it rings. */ ring?: { name: string; until: number }; alert_id?: string }
// What a notice tells of: whether it still stands, asked just before it is handed over.
export type NoticeSource = { current: () => boolean; check?: () => Promise<boolean> }
// Who an alert is for: one device, the readers of a chat, or the person who set a reminder. about:
// what its words can be made from again (owed-alerts.ts); without it an app that does not answer is
// not told later.
type Audience = { about?: string } & (
  | { deviceId: string; userId?: never; unlessReading?: never }
  | { userId: string; deviceId?: never; unlessReading: string; source: NoticeSource }
  | { userId: string; deviceId?: never; unlessReading?: never; reminderExcerpt: boolean; refreshExcerpt?: () => Promise<string | undefined> }
)
type Where = NonNullable<Awaited<ReturnType<Notifications['chain']>>>
// `face`: the address of its picture, looked up only once it is sure that this person is told.
// `form`: it is about one left beside the thread (form-calls.ts), not about a message in it.
type News = { kind: PushKind; title: string; body: string; message_id: string | null; form?: OpenForm; ring?: PushPayload['ring']; face?: () => Promise<string | null> }

// The first level set along thread, channel, category, guild; muted if any is.
export function effectiveSetting(chain: string[], settings: Record<string, NotificationSetting>, now = Date.now()) {
  const level = chain.map((id) => settings[id]?.level).find((l) => l) ?? DEFAULT_LEVEL
  const muted = chain.some((id) => mutedNow(settings[id], now))
  return { level, muted }
}

// Mentions and "needs you" come through a muted channel, like Discord; plain
// messages only with "all" and no mute; "nothing" silences everything.
export function shouldNotify(kind: PushKind, { level, muted }: { level: NotificationLevel; muted: boolean }) {
  if (level === 'nothing') return false
  return kind !== 'message' || (level === 'all' && !muted)
}

const clip = (text: string, max: number) => (text.length > max ? `${cutTo(text, max - 1).trimEnd()}…` : text)

// What waits to be told, each under the id of what it tells, as it now is: a change replaces it, and
// what is gone or settled is told to nobody. A notice dropped for a mere change would never come.
export class Waiting<T> {
  private readonly entries = new Map<string, { value: T }>()

  get(id: string) {
    return this.entries.get(id)?.value
  }

  ids() {
    return [...this.entries.keys()]
  }

  change(id: string, value: T | null) {
    const entry = this.entries.get(id)
    if (entry && value !== null) entry.value = value
    else this.entries.delete(id)
  }

  clear() {
    this.entries.clear()
  }

  // The job for its turn. `current` ends with every change, also while another notice is being sent;
  // the job then runs again with what is there now, for whoever is not in `told` yet.
  add(id: string, value: T, tell: (value: T, current: () => boolean, told: Set<string>) => Promise<void>): () => Promise<void> {
    const entry = { value }
    const told = new Set<string>()
    const waits = () => this.entries.get(id) === entry
    this.entries.set(id, entry)
    return async () => {
      try {
        for (let round = 0; round < 10 && waits(); round++) {
          const now = entry.value
          await tell(now, () => waits() && entry.value === now, told)
          if (entry.value === now) break
        }
      } finally {
        if (waits()) this.entries.delete(id)
      }
    }
  }
}

export class Notifications {
  readonly keys: ReturnType<typeof loadVapidKeys>
  readonly owed: OwedAlerts
  readonly apple: ApplePush
  private unobserve: (() => void) | null = null
  // Who waits on the owner, the newest question each has asked ('' when its bot named none), and
  // the id its notice has among the questions that wait to be told.
  private waiting = new Map<string, { asks: string; notice: string }>()
  private questions = new Waiting<SessionSummary>()
  private messages = new Waiting<MessageData>()
  // Messages whose words a reminder is being given just now; an edit takes one out.
  private excerpts = new Set<{ id: string }>()
  private started = Date.now()
  // Deferred replies ("is thinking…"): they notify once, when the reply lands, and are
  // forgotten when deleted or when their interaction token expires unanswered.
  private thinking = new Map<string, NodeJS.Timeout>()
  private lastPush = new Map<string, { at: number; kind: PushKind; about: string | null }>()
  // Chats whose last alert was of a person's first words, while more came right behind.
  private rest = new Map<string, NodeJS.Timeout>()
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly hub: Hub,
    vapidFile: string,
    private readonly options: { subject?: string; allowEndpoint?: (url: URL) => boolean; thinkingTtlMs?: number; appleDir?: string; appleHosts?: Record<AppleService, string>; answerMs?: number } = {},
  ) {
    this.keys = loadVapidKeys(vapidFile)
    this.owed = new OwedAlerts(hub)
    this.apple = new ApplePush(options.appleDir ?? '', options.appleHosts)
  }

  get owner() {
    return this.hub.options.config.ownerUserId
  }

  allowEndpoint(endpoint: string) {
    let url: URL
    try {
      url = new URL(endpoint)
    } catch {
      return false
    }
    return (this.options.allowEndpoint ?? isPushEndpoint)(url)
  }

  async start() {
    this.started = Date.now()
    // The key of before is lost (last-good.ts): no alert reaches a browser that took it. Each says again that they are off there.
    if (this.keys.made) await this.hub.store.deleteBrowserSubscriptions((endpoint) => this.apple.serviceOf(endpoint) !== null)
    for (const s of this.hub.sessions.list()) if (s.state === 'waiting') this.asks(s)
    const ttl = this.options.thinkingTtlMs ?? THINKING_TTL_MS
    const think = (id: string, since = Date.now()) => this.thinking.set(id, setTimeout(() => this.thinking.delete(id), since + ttl - Date.now()).unref())
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      const message = data as MessageData
      if (event === 'MESSAGE_UPDATE') this.messageChanged(message.id, message)
      if (event === 'MESSAGE_DELETE') this.messageChanged(message.id, null)
      if (event === 'MESSAGE_DELETE_BULK') for (const id of (data as { ids: string[] }).ids) this.messageChanged(id, null)
      if (event === 'MESSAGE_CREATE' && (message.flags ?? 0) & LOADING) think(message.id)
      else if (event === 'MESSAGE_DELETE') this.answered(message.id)
      else if (event === 'MESSAGE_CREATE' || (event === 'MESSAGE_UPDATE' && !((message.flags ?? 0) & LOADING) && this.answered(message.id))) this.queueMessage(message)
    })
    // Deferrals from before this start (a restart) that are stored as still thinking: their answer notifies too.
    const prisma = this.hub.twin.prisma
    const deferred = await prisma.interactionResponse.findMany({ where: { type: DEFERRED, messageId: { not: null }, createdAt: { gt: new Date(Date.now() - ttl) } }, select: { messageId: true } })
    for (const m of await prisma.message.findMany({ where: { id: { in: deferred.map((d) => d.messageId!) } }, select: { id: true, flags: true, timestamp: true } })) {
      if (m.flags & LOADING && !this.thinking.has(m.id)) think(m.id, m.timestamp.getTime())
    }
  }

  stop() {
    this.unobserve?.()
    this.owed.stop()
    this.apple.close()
    for (const timer of [...this.thinking.values(), ...this.rest.values()]) clearTimeout(timer)
    this.rest.clear()
    this.thinking.clear()
    this.messages.clear()
    this.questions.clear()
    this.excerpts.clear()
  }

  // An edit, a pin or a thread started from it: its notice still goes out, with the message as it is
  // now. Only a message that is gone is told to nobody. A question in it follows its session's state.
  private messageChanged(id: string, now: Partial<MessageData> | null) {
    for (const excerpt of this.excerpts) if (excerpt.id === id) this.excerpts.delete(excerpt)
    const waiting = this.messages.get(id)
    if (waiting) this.messages.change(id, now && { ...waiting, ...now })
  }

  // Deferred replies still waiting for their answer (tests).
  get unanswered() {
    return this.thinking.size
  }

  private answered(id: string) {
    clearTimeout(this.thinking.get(id))
    return this.thinking.delete(id)
  }

  // Resolves when queued pushes have been sent (tests).
  flush() {
    return this.queue
  }

  // Hub events: a session that starts waiting on the owner, or asks another question while it does.
  // One whose question was asked before this hub started is not news: the hub that ran then told
  // them. Who waits is known only in memory and is learnt again after a restart, as threads are
  // read and bots say hello, so without this every restart pushed every open question once more.
  hubEvent(event: string, data: unknown) {
    if (event !== 'SESSION_STATE') return
    const summary = data as SessionSummary & { removed?: boolean }
    if (summary.removed || summary.state !== 'waiting') {
      this.waiting.delete(summary.id)
      for (const id of this.questions.ids()) if (id.startsWith(`${summary.id}:`)) this.questions.change(id, null)
      return
    }
    const was = this.waiting.get(summary.id)
    const asks = summary.ask?.messageId ?? ''
    // An earlier question that is open again behind an answered one was told before.
    if (!was || (was.asks !== '' && asks !== '' && compareSnowflakes(asks, was.asks) > 0)) {
      const notice = this.asks(summary)
      if (!(Date.parse(summary.since) < this.started)) this.enqueue(this.questions.add(notice, summary, (s, current, told) => this.onWaiting(s, current, told)))
      return
    }
    if (was.asks === '') was.asks = asks
    // Still to be told: its words, its buttons or the thread's name came later, and it is told with
    // them. When an earlier question is the open one, the newest was answered.
    const asked = this.questions.get(was.notice)
    const shown = (s: SessionSummary) => JSON.stringify([s.title, s.machine, s.ask?.text, s.ask?.messageId ?? s.lastMessageId])
    if (asks !== '' && asks !== was.asks) this.questions.change(was.notice, null)
    else if (asked && shown(asked) !== shown(summary)) this.questions.change(was.notice, summary)
  }

  private asks(summary: SessionSummary) {
    const asks = summary.ask?.messageId ?? ''
    const notice = `${summary.id}:${asks}`
    this.waiting.set(summary.id, { asks, notice })
    return notice
  }

  // The newest question follows its session's state (hubEvent). An earlier one, still to be told when
  // the next was asked, is looked up.
  private async stillAsked(summary: SessionSummary) {
    await this.hub.sessions.questionSettled(summary.id)
    const asks = summary.ask?.messageId
    return !asks || asks === this.waiting.get(summary.id)?.asks || (await this.hub.sessions.question(summary.id, asks)) !== null
  }

  private queueMessage(message: MessageData) {
    // His turn grown longer (talk-post.ts): told already, unless the first half still waits to be.
    if (message.replaces && !this.messages.get(message.replaces)) return
    this.enqueue(this.messages.add(message.id, message, (m, current, told) => this.onMessage(m, current, told)))
  }

  // Where it failed, not what it said: an error of a push service can name the device's address.
  private enqueue(job: () => Promise<void>) {
    this.queue = this.queue.then(job).catch((error: unknown) => console.error('[push] A notice failed', error instanceof Error ? error.stack?.match(/^ +at .+$/gm)?.slice(0, 4).join('\n') : ''))
  }

  // thread, channel, category, guild
  async chain(channelId: string): Promise<{ chain: string[]; guildId: string | null; name: string; guildName: string | null; machine: string | null } | null> {
    const prisma = this.hub.twin.prisma
    const chain: string[] = []
    let channel = await prisma.channel.findUnique({ where: { id: channelId } })
    if (channel && this.hub.dms.get(channelId)) return { chain: [channelId], guildId: null, name: 'direct message', guildName: null, machine: this.hub.dms.get(channelId)?.machine ?? null }
    if (!channel || !this.hub.guildIds.has(channel.guildId ?? '')) return null
    const name = channel.name ?? ''
    const guildId = channel.guildId
    let machine: string | null = null
    for (let depth = 0; channel && depth < 3; depth++) {
      chain.push(channel.id)
      if (channel.type === ChannelType.GuildCategory) machine = this.hub.sessions.machineOf(channel.name ?? '', guildId)
      channel = channel.parentId ? await prisma.channel.findUnique({ where: { id: channel.parentId } }) : null
    }
    if (guildId) chain.push(guildId)
    machine ??= this.hub.sessions.summaryOf(channelId)?.machine ?? (guildId && this.hub.sessions.onlyMachineIn(guildId)) ?? null
    return { chain, guildId, name, guildName: this.hub.guilds.find((g) => g.id === guildId)?.name ?? null, machine }
  }

  // People (not bots) who can view the channel: a DM's two, or the members of its guild who may. `among`: only of these.
  async readers(channelId: string, among?: ReadonlySet<string>) {
    if (this.hub.dms.get(channelId)) return this.hub.dms.people(channelId)
    const guildId = (await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId }, select: { guildId: true } }))?.guildId
    if (!guildId) return []
    const members = await this.hub.twin.members.list(guildId), users = await this.hub.twin.users.get(members.map((m) => m.userId))
    const out: string[] = []
    for (const { userId } of members) if ((!among || among.has(userId)) && !users.get(userId)?.bot && await this.hub.access.can(userId, channelId, 0n)) out.push(userId)
    return out
  }

  // The readers of a channel who hold one of these roles: whom a role mention reaches.
  async holders(channelId: string, roleIds: string[]) {
    if (roleIds.length === 0) return []
    const guildId = (await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId }, select: { guildId: true } }))?.guildId
    if (!guildId) return []
    const readers = new Set(await this.readers(channelId))
    return (await this.hub.twin.members.list(guildId)).filter((m) => readers.has(m.userId) && (JSON.parse(m.roles) as string[]).some((id) => roleIds.includes(id))).map((m) => m.userId)
  }

  // An edit is in the database before its event arrives, and some changes send none.
  private async sameMessage(m: MessageData) {
    const row = await this.hub.twin.prisma.message.findUnique({ where: { id: m.id },
      select: { channelId: true, authorId: true, content: true, components: true, editedTimestamp: true, flags: true, type: true } })
    if (!row || row.channelId !== m.channel_id || row.authorId !== m.author?.id || row.type !== (m.type ?? 0) || row.flags & (SUPPRESS_NOTIFICATIONS | LOADING)) return false
    const edited = row.editedTimestamp?.getTime() ?? null
    if (edited === (m.edited_timestamp ? Date.parse(m.edited_timestamp) : null) && row.content === (m.content ?? '') && row.components === JSON.stringify(m.components ?? [])) return true
    this.messageChanged(m.id, { content: row.content, components: JSON.parse(row.components) as unknown[], edited_timestamp: row.editedTimestamp?.toISOString() ?? null })
    return false
  }

  private async onMessage(message: MessageData, current: () => boolean, told: Set<string>) {
    // Mirrored from Discord: the Discord app already notified about it.
    if (!message.author || message.origin === 'discord') return
    // @silent (SUPPRESS_NOTIFICATIONS): unread and mention badges only, never a push, like Discord.
    if (((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS) !== 0) return
    const where = await this.chain(message.channel_id)
    if (!where) return
    const news = await this.news(message, where)
    // In a large server most people never had a device here.
    const reachable = new Set((await this.hub.store.listDevices()).filter((d) => !d.revokedAt).map((d) => this.hub.userOf(d)))
    for (const userId of [...(await this.readers(message.channel_id, reachable)), ...this.hub.guests.alerted(message)]) {
      const n = told.has(userId) || !this.hub.guests.tells(userId, message) ? null : await news(userId)
      if (!n) continue
      const { sent, failed } = await this.deliver(userId, where, { ...n, source: { current, check: () => this.sameMessage(message) } })
      if (sent + failed) told.add(userId)
    }
  }

  /** A message's words as an alert has them, for each person: the marks off, as every list has them, a time told from now
   *  (the hub does not know his clock), and people, roles and channels by name, those he may see. Never
   *  `**Done** <@123> <#456>`, nor a spoiler's words: a lock screen shows them to whoever holds the phone. */
  async worded(content: string, now = Date.now()): Promise<(userId: string) => Promise<string>> {
    // A block of code is left out beside other words, as in every list; alone it is what was said.
    const text = relativeTimes(plainText(content) || hideSpoilers(displayText(cutText(content, PLAIN_MAX))).replace(/```(?:\w*\n)?/g, ' ').replace(/\s+/g, ' ').trim(), now).replace(/<a?:(\w+):\d+>/g, ':$1:')
    const named = (tag: RegExp) => ({ id: { in: [...new Set([...text.matchAll(tag)].map((m) => m[1]!))] } })
    const [users, roles, channels] = await Promise.all([
      text.includes('<@') ? this.hub.twin.prisma.user.findMany({ where: named(/<@!?(\d+)>/g), select: { id: true, username: true, globalName: true } }) : [],
      text.includes('<@&') ? this.hub.twin.prisma.role.findMany({ where: named(/<@&(\d+)>/g), select: { id: true, name: true, guildId: true } }) : [],
      text.includes('<#') ? this.hub.twin.prisma.channel.findMany({ where: named(/<#(\d+)>/g), select: { id: true, name: true } }) : [],
    ])
    const people = new Map(users.map((u) => [u.id, u.globalName ?? u.username]))
    return async (userId) => {
      const rooms = new Map<string, string | null>(), groups = new Map<string, string>()
      for (const r of roles) if (await this.hub.access.canGuild(userId, r.guildId, 0n)) groups.set(r.id, r.name)
      for (const c of channels) if (await this.hub.access.can(userId, c.id, 0n)) rooms.set(c.id, c.name)
      return text.replace(/<@!?(\d+)>/g, (_, id: string) => `@${id === userId ? 'you' : people.get(id) ?? 'someone'}`)
        .replace(/<@&(\d+)>/g, (_, id: string) => `@${groups.get(id)?.replace(/^@/, '') ?? 'role'}`)
        .replace(/<#(\d+)>/g, (_, id: string) => `#${rooms.get(id) ?? 'channel'}`)
    }
  }

  // Whose agent a bot's message here is. In a server with one computer any other bot is somebody else's, as in the app (anotherBot).
  private async writes(author: string | undefined, { machine, guildId }: Where) {
    if (!machine || !guildId || author === this.hub.options.config.botUserId || this.hub.sessions.onlyMachineIn(guildId) !== machine) return machine
    return Object.entries(await this.hub.mirror.machineBots()).some(([name, bot]) => name === machine && bot.discord_user_id === author) ? machine : null
  }

  // An agent, by its computer's name for whoever knows that computer, as the app names it (authorName): the chat's own, or another (writers.ts).
  private async speaks(author: MessageData['author'] | undefined, machine: string | null): Promise<(userId: string) => Promise<string | null>> {
    const writer = author?.writer
    if (!writer) return async (userId) => (author?.bot ? machineTitle(this.hub, userId, machine) : null)
    return async (userId) => {
      const { machine } = await this.hub.writers.known(userId, writer)
      return machine ? machineTitleOf(this.hub, machine) : 'Another agent'
    }
  }

  // What a message is to a person, if it is news to them at all.
  private async news(message: MessageData, where: Where): Promise<(userId: string) => Promise<News | null>> {
    // Who is told goes by the message itself; what is told, for a run that stopped, by its cause.
    const words = runWords(message.components, getMessageVisibleText({ content: withoutLines(message.content ?? ''), components: coverBoxes(message.components ?? []) }))
    const worded = await this.worded(words)
    const author = message.author?.global_name ?? message.author?.username ?? 'someone'
    const machine = await this.writes(message.author?.id, where), speaks = await this.speaks(message.author, machine)
    const direct = this.hub.dms.get(message.channel_id) !== null
    const byRole = new Set(await this.holders(message.channel_id, message.mention_roles ?? []))
    return async (userId) => {
      if (userId === message.author?.id) return null
      // A call's line is news once the call is over, to whoever was not in it. Its ringing is `calling`.
      const face = () => writerFace(this.hub, userId, message.author?.id, message.author?.writer, machine)
      if (direct && message.type === CALL) return message.call?.ended_timestamp && !message.call.participants.includes(userId) ? { kind: 'mention', title: `Missed call from ${inSentence(author)}`, body: '', message_id: message.id, face } : null
      const mention = direct || byRole.has(userId) || mentionsUser(message, userId)
      if (!mention && ![0, 19].includes(message.type ?? 0)) return null
      const body = clip((await worded(userId)) || fileWords(message) || 'Sent a message', 180)
      return { kind: mention ? 'mention' : 'message', title: direct ? (await speaks(userId)) ?? author : `${inSentence((await speaks(userId)) ?? author)} in ${inSentence(`#${where.name}`)}`, body, message_id: message.id, face }
    }
  }

  private async question(userId: string, summary: Pick<SessionSummary, 'title' | 'machine' | 'ask' | 'lastMessageId'>): Promise<News> {
    const machine = await machineTitle(this.hub, userId, summary.machine)
    const body = clip(hideSpoilers(displayText(askWords(summary.ask) || ASKS_BARE)).replace(/\s+/g, ' ').trim(), 180)
    return { kind: 'needs_you', title: `Needs you: ${inSentence(summary.title)}${machine ? ` (${machine})` : ''}`, body, message_id: summary.ask?.messageId ?? summary.lastMessageId, face: () => machineFace(this.hub, userId, summary.machine) }
  }

  // Whether this person's settings and access let an alert of this kind through, access last.
  private async wanted(userId: string, where: Where, kind: PushKind) {
    // Never about a test fixture (fixtures.ts): a rig's typing is nobody's news.
    return this.lets(userId, where, kind) && (await this.hub.access.listed(userId, where.chain[0]!))
  }

  private lets(userId: string, where: Where, kind: PushKind) {
    const setting = effectiveSetting(this.hub.guests.place(userId, where).chain, this.hub.store.notificationSettingsNow(userId))
    // A direct message notifies like a mention, as on Discord, unless the person muted it.
    return shouldNotify(kind, setting) && !(where.guildId === null && setting.muted)
  }

  private async payloadOf(where: Where, { face, form, ...n }: News): Promise<PushPayload> {
    const channelId = where.chain[0]!
    // An alert whose picture cannot be looked up comes without one: it is never worth the alert.
    const picture = await face?.().catch(() => null)
    return {
      ...n,
      ...(picture && { picture }),
      title: where.guildName && this.hub.guilds.length > 1 ? `${n.title} · ${inSentence(where.guildName)}` : n.title,
      tag: form ? formAbout(form) : channelId,
      // A form's opens at it (web/src/board-route.ts), whatever version is the newest by then.
      url: form ? `/#/c/${channelId}?w=${form.id}` : `/?channel=${channelId}${n.message_id ? `&message=${n.message_id}` : ''}`,
      channel_id: channelId,
      guild_id: where.guildId,
    }
  }

  // An alert a device is still owed, in the words that fit now. null: there is nothing left to tell.
  // undefined: the hub has just started and cannot say yet.
  async again(owed: Owed): Promise<PushPayload | null | undefined> {
    if (owed.kind === 'security') return this.hub.terminal.notice(owed.key, owed.about)
    if (owed.kind === 'reminder') return this.hub.schedules.reminderAgain(owed.userId, owed.about)
    const where = await this.chain(owed.channelId)
    if (!where) return null
    if (owed.kind === 'call') {
      const call = await this.call(owed.userId, owed.channelId, owed.about)
      return call && (await this.wanted(owed.userId, where, 'call')) ? this.payloadOf(where, call) : null
    }
    const read = (await this.hub.store.readState(owed.userId))[owed.channelId] ?? '0'
    let n: News | null | undefined
    const form = formOf(owed.about)
    if (form) n = await this.form(owed.userId, where, form)
    else if (owed.kind === 'message') n = await this.newsSince(owed, where, read)
    else if (owed.about && compareSnowflakes(owed.about, read) <= 0) n = null
    else if (owed.kind === 'needs_you') n = await this.questionAgain(owed)
    else {
      const row = await this.hub.twin.prisma.message.findUnique({ where: { id: owed.about } })
      n = row && (await (await this.news(await this.asMessage(row), where))(owed.userId))
    }
    if (!n) return n
    return (await this.wanted(owed.userId, where, n.kind)) ? this.payloadOf(where, n) : null
  }

  // It rings for him (dm-calls.ts): one alert, when no window of his is in front to show it.
  calling(userId: string, channelId: string, line: Promise<string | null>, current: () => boolean) {
    this.enqueue(async () => {
      const [messageId, where] = [await line, await this.chain(channelId)]
      const n = where && (await this.call(userId, channelId, messageId))
      if (!n || this.hub.presence.visibleDevices(userId).size) return
      await this.deliver(userId, where, { ...n, source: { current } })
    })
  }

  private async call(userId: string, channelId: string, messageId: string | null): Promise<News | null> {
    if (!this.hub.dmCalls.rings(channelId, userId)) return null
    const caller = this.hub.dms.people(channelId).find((id) => id !== userId), name = await this.named(caller)
    return { kind: 'call', title: `${inSentence(name)} is calling`, body: '', message_id: messageId, ring: { name, until: this.hub.dmCalls.until(channelId) ?? Date.now() }, face: () => writerFace(this.hub, userId, caller, undefined, null) }
  }

  private async named(id: string | undefined) {
    const user = id ? await this.hub.twin.prisma.user.findUnique({ where: { id }, select: { globalName: true, username: true } }) : null
    return user?.globalName ?? user?.username ?? 'Someone'
  }
  /** Who writes to him in a direct chat, for a sentence. */
  other = async (channelId: string, userId: string) => inSentence(await this.named(this.hub.dms.people(channelId).find((id) => id !== userId)))

  /** Somebody took his link (connect.ts): they stand among his messages from now on. */
  connected(userId: string, channelId: string, friend: { id: string; name: string }) {
    this.enqueue(async () => {
      const where = await this.chain(channelId)
      if (where) await this.deliver(userId, where, { kind: 'mention', title: inSentence(friend.name), body: 'You are connected now', message_id: null, face: () => writerFace(this.hub, userId, friend.id, undefined, null), source: { current: () => this.hub.friends.open(channelId) } })
    })
  }

  // The call is over and he was not in it: its line is told as any message to him is.
  async missedCall(messageId: string) {
    const row = await this.hub.twin.prisma.message.findUnique({ where: { id: messageId } })
    if (row) this.queueMessage(await this.asMessage(row))
  }

  private async questionAgain(owed: Owed): Promise<News | null | undefined> {
    const summary = this.hub.sessions.list().find((s) => s.id === owed.channelId)
    if (owed.about) {
      const text = await this.hub.sessions.question(owed.channelId, owed.about)
      return text === null ? null : this.question(owed.userId, { title: summary?.title ?? 'untitled', machine: summary?.machine ?? null, ask: { text, messageId: owed.about }, lastMessageId: null })
    }
    // Its bot said it waits, with no message for it.
    if (summary?.state === 'waiting') return this.question(owed.userId, summary)
    return Date.now() - this.started < LEARNING_MS ? undefined : null
  }

  // The messages of a chat that are still unread, as one: the newest, and how many more.
  private async newsSince(owed: Pick<Owed, 'userId' | 'channelId' | 'about'>, where: Where, read: string, kind: PushKind = 'message'): Promise<News | null> {
    const rows = await this.hub.twin.prisma.message.findMany({
      where: { channelId: owed.channelId, ...(compareSnowflakes(owed.about, read) > 0 ? { id: { gte: owed.about } } : { id: { gt: read } }) }, orderBy: { id: 'desc' }, take: COUNTED,
    })
    const [carriers, origins] = [this.hub.boards.carriers(rows.map((r) => r.id)), await this.hub.mirror.origins(rows.map((r) => r.id))]
    let newest: News | null = null
    let count = 0
    for (const row of rows) {
      const from = origins.get(row.id)
      if (row.flags & SUPPRESS_NOTIFICATIONS || carriers.has(row.id) || (from && 'origin' in from)) continue
      const n = await (await this.news(await this.asMessage(row), where))(owed.userId)
      if (n?.kind !== kind) continue
      newest ??= n
      count++
    }
    return newest && { ...newest, body: count > 1 ? `${newest.body} (and ${count - 1} more)` : newest.body }
  }

  private async asMessage(row: { id: string; channelId: string; authorId: string; type: number; content: string; flags: number; components: string; attachments: string; mentions: string; mentionEveryone: boolean; mentionRoles: string; extra: string | null }): Promise<MessageData> {
    const author = await this.hub.twin.prisma.user.findUnique({ where: { id: row.authorId } })
    return {
      id: row.id, channel_id: row.channelId, type: row.type, content: row.content, flags: row.flags, components: JSON.parse(row.components), attachments: JSON.parse(row.attachments), mentions: JSON.parse(row.mentions),
      mention_everyone: row.mentionEveryone, mention_roles: JSON.parse(row.mentionRoles), author: { id: row.authorId, username: author?.username, global_name: author?.globalName, writer: writerIn(row.extra) },
      ...(row.type === CALL && { call: callOf(row.extra) }),
    }
  }

  // The owner, and whoever started the thread.
  private async asked(threadId: string) {
    const thread = await this.hub.twin.prisma.channel.findUnique({ where: { id: threadId } })
    const starter = thread?.ownerId ? await this.hub.twin.prisma.user.findUnique({ where: { id: thread.ownerId } }) : null
    return new Set([this.owner, ...(starter && !starter.bot ? [starter.id] : [])])
  }

  // A form that waits for this person, as an alert has it. An email's words and people stay out of it.
  private async form(userId: string, where: Where, { thread, id }: { thread: string; id: string }): Promise<News | null> {
    const form = (await this.hub.workspace.forms.open(userId, { thread, id }))[0]
    if (!form) return null
    const summary = this.hub.sessions.summaryOf(thread)
    const news = await this.question(userId, { title: summary?.title ?? where.name, machine: summary?.machine ?? form.machine, ask: undefined, lastMessageId: null })
    return { ...news, body: form.kind === MAIL_KIND ? 'An email draft waits for you' : clip(`${form.title} · ${formAsks(form)}`, 180), form }
  }

  /** An agent left a form beside its thread, `at`, and it had its minute (form-calls.ts). */
  formLeft(thread: string, id: string, at: number) {
    this.enqueue(async () => {
      const where = await this.chain(thread)
      if (!where) return
      // An agent that asked in the chat as well, about as it left this, has called him with that. A question from long before has not.
      const summary = this.hub.sessions.summaryOf(thread)
      if (summary?.state === 'waiting' && Date.parse(summary.since) >= at - this.hub.workspace.calls.waitMs) return
      for (const userId of await this.asked(thread)) {
        const news = await this.form(userId, where, { thread, id })
        if (!news || (await this.hub.workspace.looked(userId, thread, id, news.form!.v)) || (await this.calledSince(userId, where, at))) continue
        await this.deliver(userId, where, { ...news, source: { current: () => true, check: async () => (await this.form(userId, where, { thread, id })) !== null } })
      }
    })
  }

  // Whether a message of this chat has called him since: one that names him, or any where he is told of all.
  private async calledSince(userId: string, where: Where, at: number) {
    const since = { userId, channelId: where.chain[0]!, about: snowflake(at) }
    for (const kind of ['mention', 'message'] as const) if (this.lets(userId, where, kind) && (await this.newsSince(since, where, '0', kind))) return true
    return false
  }

  // If they can see it.
  private async onWaiting(summary: SessionSummary, current: () => boolean, told: Set<string>) {
    const where = await this.chain(summary.id)
    if (!where) return
    for (const userId of await this.asked(summary.id)) {
      if (told.has(userId) || !(await this.hub.access.can(userId, summary.id, 0n))) continue
      const { sent, failed } = await this.deliver(userId, where, { ...(await this.question(userId, summary)), source: { current, check: () => this.stillAsked(summary) } })
      if (sent + failed) told.add(userId)
    }
  }

  // One notice per eligible device, subject to the person's settings.
  async deliver(userId: string, where: Where, { source, ...n }: News & { source: NoticeSource }) {
    if (!(await this.wanted(userId, where, n.kind))) return { sent: 0, failed: 0 }
    return this.pushAll(await this.payloadOf(where, n), { userId, unlessReading: where.chain[0]!, about: n.form ? formAbout(n.form) : n.message_id ?? '', source })
  }

  // An extension's own page, never a substitute for a channel. The caller
  // cannot supply a destination URL, message reference or alternate recipient.
  async pushOwnerPage(userId: string, { extension, title, body, tag, source }: { extension: string; title: string; body: string; tag: string; source: NoticeSource }) {
    const skip = { sent: 0, failed: 0 }
    const eligible = () => !!userId && userId === this.owner && this.hub.access.isHubOwner(userId) &&
      !this.hub.presence.doNotDisturb(userId) && !this.hub.presence.visibleDevices(userId).size && source.current()
    if (!/^[a-z][a-z0-9-]*$/.test(extension) || !eligible()) return skip
    const routes = await this.routes({ userId })
    if ((source.check && !(await source.check())) || !eligible()) return skip
    return this.handoff({ kind: 'needs_you', title, body, tag, url: `/#/x/${extension}`, channel_id: '', guild_id: null, message_id: null }, { userId }, routes)
  }

  // The hub's own word to its owner that something waits for him, about no chat: his Do Not Disturb holds it, and the level he
  // has set for the hub's first server, where the hub itself is at home.
  async tellOwner(notice: Pick<PushPayload, 'title' | 'body' | 'tag' | 'url'>, current: () => boolean) {
    const skip = { sent: 0, failed: 0 }, owner = this.owner
    const lets = () => !this.hub.presence.doNotDisturb(owner) && current()
      && shouldNotify('needs_you', effectiveSetting([this.hub.options.config.guildId], this.hub.store.notificationSettingsNow(owner)))
    if (!lets()) return skip
    const routes = await this.routes({ userId: owner })
    return lets() ? this.handoff({ kind: 'needs_you', ...notice, channel_id: '', guild_id: null, message_id: null }, { userId: owner }, routes) : skip
  }

  async pushAll(payload: PushPayload, only: Audience) {
    const skip = { sent: 0, failed: 0 }
    // Do Not Disturb: no notifications at all, like Discord on desktop.
    if (only.userId && this.hub.presence.doNotDisturb(only.userId)) return skip
    const routes = await this.routes(only)
    // Any channel or role that changes on the hub ends the view: read again what this person may see.
    for (let attempt = 0; only.userId; attempt++) {
      const view = await this.hub.access.view(only.userId)
      const now = await this.eligible(payload, only, view.listed.get(payload.channel_id))
      if (!now) return skip
      // No await between these last checks and the handoff to every route.
      if (this.hub.access.isCurrent(view)) {
        payload = now
        break
      }
      if (attempt === 4) throw new Error('Channel permissions keep changing')
    }
    if (('source' in only && !only.source.current()) || (only.userId && this.hub.presence.doNotDisturb(only.userId))) return skip
    if (!only.unlessReading) return this.handoff(payload, only, routes)
    // Decide once for both adapters. One foreground tab quiets its own device, not another reader.
    const quiet = this.hub.events.reading(only.userId, only.unlessReading)
    const key = `${only.userId}:${only.unlessReading}`
    const previous = this.lastPush.get(key)
    // On the monotonic clock: a wall clock set forward must not let the same thing buzz twice.
    const attempt = { at: performance.now(), kind: payload.kind, about: payload.message_id ?? (only.about || null) }
    // Another question is not the same thing, and neither is a call or what follows it.
    const another = payload.kind === 'call' || previous?.kind === 'call' || (payload.kind === 'needs_you' && attempt.about !== previous?.about)
    // The chat buzzed a moment ago: this one is only kept for the apps that are asleep.
    if (previous && attempt.at - previous.at < REPEAT_MS && RANK[attempt.kind] <= RANK[previous.kind] && !another) {
      if (payload.guild_id === null && attempt.about) this.tellRest(key, only.userId, only.unlessReading, attempt.about, previous.at + REPEAT_MS - attempt.at)
      return this.handoff(payload, only, routes, { quiet, silent: true })
    }
    this.lastPush.set(key, attempt)
    const result = await this.handoff(payload, only, routes, { quiet })
    // Suppressing every route must not mute the first notice after leaving the chat.
    if (!result.sent && !result.failed && this.lastPush.get(key) === attempt) {
      if (previous) this.lastPush.set(key, previous)
      else this.lastPush.delete(key)
    }
    return result
  }

  // Somebody who writes three short lines in a row, or whose hub was away for a night, has said more than the one line that
  // buzzed. Once the chat may buzz again, the newest is told, and how many came with it, unless he has read them by then.
  private tellRest(key: string, userId: string, channelId: string, about: string, wait: number) {
    if (this.rest.has(key)) return
    this.rest.set(key, setTimeout(() => {
      this.rest.delete(key)
      this.enqueue(async () => {
        const where = await this.chain(channelId), read = (await this.hub.store.readState(userId))[channelId] ?? '0'
        const news = where && (await this.newsSince({ userId, channelId, about }, where, read, 'mention'))
        if (news) await this.deliver(userId, where, { ...news, source: { current: () => true, check: async () => (await this.hub.twin.prisma.message.count({ where: { id: news.message_id! } })) > 0 } })
      })
    }, wait + 1).unref())
  }

  // The notice as this person may have it now, or null: not for them.
  private async eligible(payload: PushPayload, only: Exclude<Audience, { deviceId: string }>, granted: bigint | undefined): Promise<PushPayload | null> {
    if ('reminderExcerpt' in only) {
      if (granted === undefined) throw new Error('The channel is no longer visible')
      if (!only.reminderExcerpt) return payload
      const revision = { id: payload.message_id ?? '' }
      this.excerpts.add(revision)
      try {
        const excerpt = granted & P.READ_MESSAGE_HISTORY ? await only.refreshExcerpt?.() : undefined
        return this.excerpts.has(revision) && excerpt === payload.body ? payload : { ...payload, body: 'Reminder' }
      } finally {
        this.excerpts.delete(revision)
      }
    }
    if (granted === undefined) return null
    const where = await this.chain(payload.channel_id)
    if (!where || where.guildId !== payload.guild_id || (only.source.check && !(await only.source.check()))) return null
    return this.lets(only.userId, where, payload.kind) ? payload : null
  }

  // Where a notice can go, as it was when its last checks began. A device paired since does not
  // inherit it; an app that connects again meanwhile is the same device and does.
  private async routes(only: { userId?: string; deviceId?: string }) {
    const devices = await this.owed.devices(only)
    return { devices, subscriptions: await this.hub.store.pushSubscriptions(), numbers: only.userId ? await this.hub.iconNumbers.beside(only.userId) : new Map<string, IconNumber>() }
  }

  private async handoff(payload: PushPayload, only: { userId?: string; deviceId?: string; about?: string }, routes: Awaited<ReturnType<Notifications['routes']>>,
    { quiet = new Set(), silent = false }: { quiet?: ReadonlySet<string>; silent?: boolean } = {}) {
    const owed = only.about === undefined ? null : this.owed.owe(payload, only.about, routes.devices)
    if (owed) payload = { ...payload, alert_id: owed }
    // An app that is not in front is about to sleep, or asleep: Apple wakes it. One in front is told
    // directly, and through Apple after all when it does not answer.
    const mine = routes.subscriptions.filter((t) => (!only.deviceId || t.deviceId === only.deviceId) && (!only.userId || (t.userId ?? this.owner) === only.userId))
    const apple = mine.filter((t) => this.apple.serviceOf(t.endpoint)).map((t) => t.deviceId)
    const viaApple = new Set(apple.filter((id) => !this.hub.events.inFront(id)))
    const devices = new Set(routes.devices.map((d) => d.id))
    const apps = this.hub.events.notifyApps(silent ? null : payload, { userId: only.userId, devices }, quiet, owed, viaApple)
    if (silent) return { sent: 0, failed: 0 }
    for (const id of apps) this.hub.iconNumbers.showed(id, payload.channel_id)
    if (owed) for (const id of apple) if (!viaApple.has(id)) this.owed.throughApple(id, owed, this.options.answerMs ?? ANSWER_MS)
    const targets = mine.filter((t) =>
      !quiet.has(t.deviceId) && !apps.has(t.deviceId) &&
      // The read above can be old by now: a revoked, re-paired or re-subscribed browser does not
      // inherit it. Checked with no await before the handoff.
      this.hub.store.currentSubscription(t))
    const results = await Promise.all(targets.map((t) => this.pushOne(t, payload, routes.numbers.get(t.deviceId))))
    if (owed) targets.forEach((t, i) => { if (results[i] === 'later') this.owed.throughApple(t.deviceId, owed) })
    return { sent: results.filter((r) => r === 'sent').length + apps.size, failed: results.filter((r) => r !== 'sent').length }
  }

  // A reminder as its person may see it now: without the message's words when they may not read its
  // channel's history, null when they no longer see the channel.
  async reminderSeen(payload: PushPayload, userId: string, excerpt: boolean): Promise<PushPayload | null> {
    const granted = (await this.hub.access.view(userId)).listed.get(payload.channel_id)
    if (granted === undefined) return null
    return excerpt && !(granted & P.READ_MESSAGE_HISTORY) ? { ...payload, body: 'Reminder' } : payload
  }

  // What an app says about its alerts. alerts.hello, before its first focus message (`badge: 1`: it shows the red number
  // it is told, icon-number.ts; `numbers`: those it set from Apple since, each [order, when]), and
  // alerts.shown: the ids it has shown, also those that came through Apple. alerts.address: where
  // Apple reaches it and the key its alerts are locked to, or null to take that back; `calls`: the other address, of an app that
  // can ring while it is closed.
  async fromApp(c: DeviceConnection, op: string, d: unknown) {
    const said = (d ?? {}) as { shown?: unknown; badge?: unknown; numbers?: unknown; token?: unknown; calls?: unknown; service?: unknown; p256dh?: unknown; auth?: unknown }
    if (op === 'alerts.hello' || op === 'alerts.shown') {
      const ids = Array.isArray(said.shown) ? said.shown.filter((id): id is string => typeof id === 'string').slice(0, 200) : []
      // What it has shown is taken in whatever becomes of its number.
      if (op === 'alerts.hello') void this.hub.iconNumbers.here(c, said.badge === 1, said.numbers).catch((error) => console.error('[icon number]', error))
      if (ids.length) this.proves(c.deviceId, 'arrived_at')
      return this.owed.given(c.deviceId, ids)
    }
    if (op !== 'alerts.address') return
    if (d === null) return this.hub.store.deletePushSubscription(c.deviceId)
    const { token, service, p256dh, auth } = said, isToken = (t: unknown): t is string => typeof t === 'string' && /^[0-9a-f]{64,200}$/i.test(t)
    if ((service !== 'sandbox' && service !== 'production') || !isToken(token)
      || typeof p256dh !== 'string' || typeof auth !== 'string' || !subscriptionKeys(p256dh, auth)) return
    const at = (t: string) => appleAddress(service, t.toLowerCase(), this.options.appleHosts ?? APPLE_HOSTS), endpoint = at(token), calls = isToken(said.calls) ? at(said.calls) : null
    const known = (await this.hub.store.pushSubscriptions()).find((t) => t.deviceId === c.deviceId)
    // An app says it each time it connects: written only when it is another.
    if (known?.endpoint !== endpoint || known.p256dh !== p256dh || known.auth !== auth || known.calls !== calls) await this.hub.store.setPushSubscription(c.deviceId, { endpoint, p256dh, auth, calls })
  }

  // Of each of Apple's services that a device of the hub's owner is reached through: how its key is.
  async appleHealth(): Promise<AppleKeyState[]> {
    const used = new Set((await this.hub.store.pushSubscriptions()).filter((t) => (t.userId ?? this.owner) === this.owner).map((t) => this.apple.serviceOf(t.endpoint)))
    return [...used].flatMap((service) => (service ? [this.apple.state(service)] : []))
  }

  private proves(deviceId: string, what: 'sent_at' | 'arrived_at' | 'failed_at', at?: number) {
    this.hub.store.proveAlert(deviceId, what, at).catch((error) => console.error('[alerts]', error))
  }

  /** The device says that one came, `at` when it could not say so then. */
  arrived(deviceId: string, at?: number) {
    this.proves(deviceId, 'arrived_at', at === undefined ? undefined : Math.min(at, Date.now()))
  }

  /** Asked for by a person, to see that alerts come there. */
  test(device: { id: string; name: string }) {
    const payload = { kind: 'mention' as const, title: 'Vocorum', body: `Notifications work on ${inSentence(device.name)}.`, tag: 'test', url: '/', channel_id: '', guild_id: null, message_id: null }
    return this.pushAll(payload, { deviceId: device.id })
  }

  // An alert that has waited, to one device's address at Apple.
  async toApple(deviceId: string, payload: PushPayload, lifeMs: number): Promise<AppleResult> {
    if (rehearsal()) return 'gone'
    const target = (await this.hub.store.pushSubscriptions()).find((t) => t.deviceId === deviceId && this.apple.serviceOf(t.endpoint))
    if (!target) return 'gone'
    const number = (await this.hub.iconNumbers.beside(target.userId ?? this.owner)).get(deviceId)
    const result = await this.byApple(target, this.asGiven(target, payload), lifeMs, number)
    this.proves(deviceId, result === 'sent' ? 'sent_at' : 'failed_at')
    return result
  }

  // A call rings where the app can do that while it is closed. Where that address is no good any more it comes as an alert, as it
  // does to any other app.
  private async byApple(target: PushSubscription, payload: PushPayload, lifeMs: number, number?: IconNumber): Promise<AppleResult> {
    const { calls } = target
    if (payload.kind === 'call' && calls) {
      const rang = await this.apple.ring({ ...target, calls }, payload, lifeMs)
      if (rang === 'sent' || rang === 'later') return rang
      if (rang === 'gone') await this.hub.store.dropGoneRing(target)
    }
    const result = await this.apple.send(target, { ...payload, ...this.hub.iconNumbers.words(number) }, lifeMs)
    if (result === 'sent') this.hub.iconNumbers.took(target.deviceId, payload.channel_id, number)
    if (result === 'gone') await this.hub.store.dropGoneSubscription(target)
    return result
  }

  // A guest's lock screen says that there is something new, and nothing of it (guests.ts).
  private asGiven(target: PushSubscription, payload: PushPayload) {
    return target.userId && this.hub.guests.is(target.userId) ? this.hub.guests.alert(payload) : payload
  }

  private async pushOne(target: PushSubscription, payload: PushPayload, number?: IconNumber) {
    if (rehearsal()) return 'failed' as const
    const result = await this.pushTo(target, payload, number)
    this.proves(target.deviceId, result === 'sent' ? 'sent_at' : 'failed_at')
    return result
  }

  private async pushTo(target: PushSubscription, payload: PushPayload, number?: IconNumber) {
    payload = this.asGiven(target, payload)
    if (this.apple.serviceOf(target.endpoint)) return this.byApple(target, payload, ALERT_LIFE_MS[payload.kind], number)
    if (!this.allowEndpoint(target.endpoint)) return 'failed' as const
    const result = await sendPush(target, payload, { keys: this.keys, subject: this.options.subject ?? DEFAULT_SUBJECT, topic: payload.tag, ttl: ALERT_LIFE_MS[payload.kind] / 1000 })
    // The browser dropped the subscription (uninstalled, permission revoked).
    if (result === 'gone') await this.hub.store.dropGoneSubscription(target)
    return result
  }
}

type MessageData = {
  replaces?: string
  id: string
  channel_id: string
  type?: number
  content?: string
  edited_timestamp?: string | null
  components?: unknown[]
  mention_everyone?: boolean
  mention_roles?: string[]
  flags?: number
  mentions?: Array<{ id: string }>
  author?: { id: string; username?: string; global_name?: string | null; bot?: boolean; writer?: Writer }
  origin?: string
  attachments?: Parameters<typeof fileWords>[0]['attachments']
  call?: CallLine
}
