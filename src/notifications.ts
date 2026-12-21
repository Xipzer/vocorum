// Notification settings and Web Push. Settings are per user and per guild,
// category, channel or thread (Discord's levels: all messages, mentions only,
// nothing; plus mute until). Pushes go to installed PWAs for messages the
// settings allow and for sessions that start waiting on the owner ("needs
// you"). A device reading the destination is quiet; Do Not Disturb covers all devices.

import { getMessageVisibleText } from 'discord-digital-twin/src'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import { P } from './access.ts'
import type { DeviceConnection } from './events.ts'
import type { Hub } from './hub.ts'
import { appleAddress, ApplePush, APPLE_HOSTS, type AppleKeyState, type AppleResult, type AppleService } from './apple-push.ts'
import { ALERT_LIFE_MS, OwedAlerts, RANK, type Owed } from './owed-alerts.ts'
import { isPushEndpoint, loadVapidKeys, sendPush, subscriptionKeys, type VapidKeys } from './push.ts'
import type { SessionSummary } from './sessions.ts'
import { hideSpoilers } from './spoiler-text.ts'
import type { NotificationLevel, NotificationSetting, PushSubscription } from './store.ts'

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
// Discord's deferred reply to an interaction (DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE).
const DEFERRED = 5
// Discord's interaction tokens last 15 minutes: a deferral still thinking by then is never answered.
const THINKING_TTL_MS = 15 * 60_000

export type PushKind = 'message' | 'mention' | 'needs_you' | 'reminder' | 'security'
export type PushPayload = { kind: PushKind; title: string; body: string; tag: string; url: string; channel_id: string; guild_id: string | null; message_id: string | null; alert_id?: string }
// Who an alert is for, and what its words can be made from again (owed-alerts.ts): without that an
// app that does not answer is not told later. quietly: the chat buzzed a moment ago, so this one is
// only kept for the apps that are asleep.
export type PushAudience = { userId?: string; deviceId?: string; unlessReading?: string; reminderExcerpt?: boolean; about?: string; quietly?: boolean }
type Where = NonNullable<Awaited<ReturnType<Notifications['chain']>>>
type News = { kind: PushKind; title: string; body: string; message_id: string | null }

// The first level set along thread, channel, category, guild; muted if any is.
export function effectiveSetting(chain: string[], settings: Record<string, NotificationSetting>, now = Date.now()) {
  const level = chain.map((id) => settings[id]?.level).find((l) => l) ?? DEFAULT_LEVEL
  const muted = chain.some((id) => (settings[id]?.muted_until ?? 0) > now)
  return { level, muted }
}

// Mentions and "needs you" come through a muted channel, like Discord; plain
// messages only with "all" and no mute; "nothing" silences everything.
export function shouldNotify(kind: PushKind, { level, muted }: { level: NotificationLevel; muted: boolean }) {
  if (level === 'nothing') return false
  return kind !== 'message' || (level === 'all' && !muted)
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)

export class Notifications {
  readonly keys: VapidKeys
  readonly owed: OwedAlerts
  readonly apple: ApplePush
  private unobserve: (() => void) | null = null
  // Who waits on the owner, and the newest question each has asked ('' when its bot named none).
  private waiting = new Map<string, string>()
  private started = Date.now()
  // Deferred replies ("is thinking…"): they notify once, when the reply lands, and are
  // forgotten when deleted or when their interaction token expires unanswered.
  private thinking = new Map<string, NodeJS.Timeout>()
  private lastPush = new Map<string, { at: number; kind: PushKind; about: string | null }>()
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
    for (const s of this.hub.sessions.list()) if (s.state === 'waiting') this.waiting.set(s.id, s.ask?.messageId ?? '')
    const ttl = this.options.thinkingTtlMs ?? THINKING_TTL_MS
    const think = (id: string, since = Date.now()) => this.thinking.set(id, setTimeout(() => this.thinking.delete(id), since + ttl - Date.now()).unref())
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      const message = data as MessageData
      if (event === 'MESSAGE_CREATE' && (message.flags ?? 0) & LOADING) think(message.id)
      else if (event === 'MESSAGE_DELETE') this.answered(message.id)
      else if (event === 'MESSAGE_CREATE' || (event === 'MESSAGE_UPDATE' && !((message.flags ?? 0) & LOADING) && this.answered(message.id))) this.enqueue(() => this.onMessage(message))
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
    for (const timer of this.thinking.values()) clearTimeout(timer)
    this.thinking.clear()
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
    const was = this.waiting.get(summary.id)
    if (summary.removed || summary.state !== 'waiting') {
      this.waiting.delete(summary.id)
      return
    }
    const asks = summary.ask?.messageId ?? ''
    // An earlier question that is open again behind an answered one was told before.
    const news = was === undefined || (was !== '' && asks !== '' && compareSnowflakes(asks, was) > 0)
    if (news || was === '') this.waiting.set(summary.id, asks)
    if (news && !(Date.parse(summary.since) < this.started)) this.enqueue(() => this.onWaiting(summary))
  }

  private enqueue(job: () => Promise<void>) {
    this.queue = this.queue.then(job).catch((error) => console.error('[push]', error))
  }

  // thread, channel, category, guild
  async chain(channelId: string): Promise<{ chain: string[]; guildId: string | null; name: string; guildName: string | null } | null> {
    const prisma = this.hub.twin.prisma
    const chain: string[] = []
    let channel = await prisma.channel.findUnique({ where: { id: channelId } })
    if (channel && this.hub.dms.get(channelId)) return { chain: [channelId], guildId: null, name: 'direct message', guildName: null }
    if (!channel || !this.hub.guildIds.has(channel.guildId ?? '')) return null
    const name = channel.name ?? ''
    const guildId = channel.guildId
    for (let depth = 0; channel && depth < 3; depth++) {
      chain.push(channel.id)
      channel = channel.parentId ? await prisma.channel.findUnique({ where: { id: channel.parentId } }) : null
    }
    if (guildId) chain.push(guildId)
    return { chain, guildId, name, guildName: this.hub.guilds.find((g) => g.id === guildId)?.name ?? null }
  }

  // People (not bots) who can view the channel: a DM's two, or the members of its guild who may.
  async readers(channelId: string) {
    if (this.hub.dms.get(channelId)) return this.hub.dms.people(channelId)
    const guildId = (await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId }, select: { guildId: true } }))?.guildId
    if (!guildId) return []
    const members = await this.hub.twin.prisma.guildMember.findMany({ where: { guildId, user: { bot: false } }, select: { userId: true } })
    const out: string[] = []
    for (const { userId } of members) if (await this.hub.access.can(userId, channelId, 0n)) out.push(userId)
    return out
  }

  // The readers of a channel who hold one of these roles: whom a role mention reaches.
  async holders(channelId: string, roleIds: string[]) {
    if (roleIds.length === 0) return []
    const guildId = (await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId }, select: { guildId: true } }))?.guildId
    if (!guildId) return []
    const readers = new Set(await this.readers(channelId))
    const members = await this.hub.twin.prisma.guildMember.findMany({ where: { guildId, userId: { in: [...readers] } }, select: { userId: true, roles: true } })
    return members.filter((m) => (JSON.parse(m.roles) as string[]).some((id) => roleIds.includes(id))).map((m) => m.userId)
  }

  private async onMessage(message: MessageData) {
    // Mirrored from Discord: the Discord app already notified about it.
    if (!message.author || message.origin === 'discord') return
    // @silent (SUPPRESS_NOTIFICATIONS): unread and mention badges only, never a push, like Discord.
    if (((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS) !== 0) return
    // The message carrying a Workspace Board is shown there, not in the chat: no push.
    if (await this.hub.boards.isCarrier(message)) return
    const where = await this.chain(message.channel_id)
    if (!where) return
    const news = await this.news(message, where)
    for (const userId of await this.readers(message.channel_id)) {
      const n = news(userId)
      if (n) await this.deliver(userId, where, n)
    }
  }

  // What a message is to a person, if it is news to them at all.
  private async news(message: MessageData, where: Where): Promise<(userId: string) => News | null> {
    const text = getMessageVisibleText({ content: message.content ?? '', components: message.components ?? [] })
    const author = message.author?.global_name ?? message.author?.username ?? 'someone'
    const direct = this.hub.dms.get(message.channel_id) !== null
    const byRole = new Set(await this.holders(message.channel_id, message.mention_roles ?? []))
    return (userId) => {
      if (userId === message.author?.id) return null
      const you = new RegExp(`<@!?${userId}>`, 'g')
      const mention = direct || message.mention_everyone || byRole.has(userId) || (message.mentions ?? []).some((u) => u.id === userId) || you.test(`${message.content ?? ''}\n${text}`)
      if (!mention && ![0, 19].includes(message.type ?? 0)) return null
      // A lock screen shows the body to whoever holds the phone: a spoiler's words are not in it.
      const body = clip(hideSpoilers(text).replace(you, '@you').replace(/\s+/g, ' ').trim() || '(attachment)', 180)
      return { kind: mention ? 'mention' : 'message', title: direct ? author : `${author} in #${where.name}`, body, message_id: message.id }
    }
  }

  private question(summary: Pick<SessionSummary, 'title' | 'machine' | 'ask' | 'lastMessageId'>): News {
    const body = clip((summary.ask?.text ?? 'Waiting for you').replace(/\s+/g, ' ').trim(), 180)
    return { kind: 'needs_you', title: `Needs you: ${summary.title}${summary.machine ? ` (${summary.machine})` : ''}`, body, message_id: summary.ask?.messageId ?? summary.lastMessageId }
  }

  // Whether this person's settings and access let an alert of this kind through, access last.
  private async wanted(userId: string, where: Where, kind: PushKind) {
    const channelId = where.chain[0]!
    const setting = effectiveSetting(where.chain, await this.hub.store.notificationSettings(userId))
    if (!shouldNotify(kind, setting)) return false
    // A direct message notifies like a mention, as on Discord, unless the person muted it.
    if (kind === 'mention' && setting.muted && this.hub.dms.get(channelId) !== null) return false
    // Never about a test fixture (fixtures.ts): a rig's typing is nobody's news.
    return this.hub.access.listed(userId, channelId)
  }

  private payloadOf(where: Where, n: News): PushPayload {
    const channelId = where.chain[0]!
    return {
      ...n,
      title: where.guildName && this.hub.guilds.length > 1 ? `${n.title} · ${where.guildName}` : n.title,
      tag: channelId,
      url: `/?channel=${channelId}${n.message_id ? `&message=${n.message_id}` : ''}`,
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
    const read = (await this.hub.store.readState(owed.userId))[owed.channelId] ?? '0'
    let n: News | null | undefined
    if (owed.kind === 'message') n = await this.newsSince(owed, where, read)
    else if (owed.about && compareSnowflakes(owed.about, read) <= 0) n = null
    else if (owed.kind === 'needs_you') n = await this.questionAgain(owed)
    else {
      const row = await this.hub.twin.prisma.message.findUnique({ where: { id: owed.about } })
      n = row && (await this.news(await this.asMessage(row), where))(owed.userId)
    }
    if (!n) return n
    return (await this.wanted(owed.userId, where, n.kind)) ? this.payloadOf(where, n) : null
  }

  private async questionAgain(owed: Owed): Promise<News | null | undefined> {
    const summary = this.hub.sessions.list().find((s) => s.id === owed.channelId)
    if (owed.about) {
      const text = await this.hub.sessions.question(owed.channelId, owed.about)
      return text === null ? null : this.question({ title: summary?.title ?? 'untitled', machine: summary?.machine ?? null, ask: { text, messageId: owed.about }, lastMessageId: null })
    }
    // Its bot said it waits, with no message for it.
    if (summary?.state === 'waiting') return this.question(summary)
    return Date.now() - this.started < LEARNING_MS ? undefined : null
  }

  // The ordinary messages of a chat that are still unread, as one: the newest, and how many more.
  private async newsSince(owed: Owed, where: Where, read: string): Promise<News | null> {
    const rows = await this.hub.twin.prisma.message.findMany({
      where: { channelId: owed.channelId, ...(compareSnowflakes(owed.about, read) > 0 ? { id: { gte: owed.about } } : { id: { gt: read } }) }, orderBy: { id: 'desc' }, take: COUNTED,
    })
    const [carriers, origins] = [await this.hub.boards.carriers(rows.map((r) => r.id)), await this.hub.mirror.origins(rows.map((r) => r.id))]
    let newest: News | null = null
    let count = 0
    for (const row of rows) {
      const from = origins.get(row.id)
      if (row.flags & SUPPRESS_NOTIFICATIONS || carriers.has(row.id) || (from && 'origin' in from)) continue
      const n = (await this.news(await this.asMessage(row), where))(owed.userId)
      if (n?.kind !== 'message') continue
      newest ??= n
      count++
    }
    return newest && { ...newest, body: count > 1 ? `${newest.body} (and ${count - 1} more)` : newest.body }
  }

  private async asMessage(row: { id: string; channelId: string; authorId: string; type: number; content: string; flags: number; components: string; mentions: string; mentionEveryone: boolean; mentionRoles: string }): Promise<MessageData> {
    const author = await this.hub.twin.prisma.user.findUnique({ where: { id: row.authorId } })
    return {
      id: row.id, channel_id: row.channelId, type: row.type, content: row.content, flags: row.flags, components: JSON.parse(row.components), mentions: JSON.parse(row.mentions),
      mention_everyone: row.mentionEveryone, mention_roles: JSON.parse(row.mentionRoles), author: { id: row.authorId, username: author?.username, global_name: author?.globalName },
    }
  }

  // The owner, and whoever started the thread, if they can see it.
  private async onWaiting(summary: SessionSummary) {
    const where = await this.chain(summary.id)
    if (!where) return
    const thread = await this.hub.twin.prisma.channel.findUnique({ where: { id: summary.id } })
    const starter = thread?.ownerId ? await this.hub.twin.prisma.user.findUnique({ where: { id: thread.ownerId } }) : null
    const people = new Set([this.owner, ...(starter && !starter.bot ? [starter.id] : [])])
    for (const userId of people) {
      if (!(await this.hub.access.can(userId, summary.id, 0n))) continue
      await this.deliver(userId, where, this.question(summary))
    }
  }

  // One notice per eligible device, subject to the person's settings.
  async deliver(userId: string, where: Where, n: News) {
    const channelId = where.chain[0]!
    if (!(await this.wanted(userId, where, n.kind))) return
    const key = `${userId}:${channelId}`
    const previous = this.lastPush.get(key)
    // On the monotonic clock: a wall clock set forward must not let the same thing buzz twice.
    // Another question is not the same thing.
    const another = n.kind === 'needs_you' && n.message_id !== previous?.about
    if (previous && performance.now() - previous.at < REPEAT_MS && RANK[n.kind] <= RANK[previous.kind] && !another) {
      await this.pushAll(this.payloadOf(where, n), { userId, unlessReading: channelId, about: n.message_id ?? '', quietly: true })
      return
    }
    const attempt = { at: performance.now(), kind: n.kind, about: n.message_id }
    this.lastPush.set(key, attempt)
    const { sent, failed } = await this.pushAll(this.payloadOf(where, n), { userId, unlessReading: channelId, about: n.message_id ?? '' })
    // Suppressing every route must not mute the first notice after leaving the chat.
    if (!sent && !failed && this.lastPush.get(key) === attempt) {
      if (previous) this.lastPush.set(key, previous)
      else this.lastPush.delete(key)
    }
  }

  async pushAll(payload: PushPayload, only: PushAudience) {
    // Do Not Disturb: no notifications at all, like Discord on desktop.
    if (only.userId && this.hub.presence.doNotDisturb(only.userId)) return { sent: 0, failed: 0 }
    const subscriptions = await this.hub.store.pushSubscriptions()
    const devices = only.about === undefined ? [] : await this.owed.devices(only)
    // Access can change during the lookup. Check both routes together, before either sees the body.
    if (only.userId && payload.kind === 'reminder') {
      const seen = await this.reminderSeen(payload, only.userId, !!only.reminderExcerpt)
      if (!seen) throw new Error('The channel is no longer visible')
      payload = seen
    } else if (only.userId && only.unlessReading && !await this.hub.access.listed(only.userId, payload.channel_id)) {
      return { sent: 0, failed: 0 }
    }
    // Decide once for both adapters, after the lookup. One foreground tab quiets its
    // own device, not another reader. Test alerts and reminders remain explicit.
    const quiet = only.userId && only.unlessReading ? this.hub.events.reading(only.userId, only.unlessReading) : new Set<string>()
    const owed = only.about === undefined ? null : this.owed.owe(payload, only.about, devices)
    if (owed) payload = { ...payload, alert_id: owed }
    // An app that is not in front is about to sleep, or asleep: Apple wakes it. One in front is told
    // directly, and through Apple after all when it does not answer.
    const mine = subscriptions.filter((t) => (!only.deviceId || t.deviceId === only.deviceId) && (!only.userId || (t.userId ?? this.owner) === only.userId))
    const apple = mine.filter((t) => this.apple.serviceOf(t.endpoint)).map((t) => t.deviceId)
    const viaApple = new Set(apple.filter((id) => !this.hub.events.inFront(id)))
    const apps = this.hub.events.notifyApps(only.quietly ? null : payload, only, quiet, owed, viaApple)
    if (only.quietly) return { sent: 0, failed: 0 }
    if (owed) for (const id of apple) if (!viaApple.has(id)) this.owed.throughApple(id, owed, this.options.answerMs ?? ANSWER_MS)
    const targets = mine.filter((t) =>
      !quiet.has(t.deviceId) && !apps.has(t.deviceId) &&
      // The read above can be old by now: a revoked, re-paired or re-subscribed browser does not
      // inherit it. Checked with no await before the handoff.
      this.hub.store.currentSubscription(t))
    const results = await Promise.all(targets.map((t) => this.pushOne(t, payload)))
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

  // What an app says about its alerts. alerts.hello, before its first focus message, and
  // alerts.shown: the ids it has shown, also those that came through Apple. alerts.address: where
  // Apple reaches it and the key its alerts are locked to, or null to take that back.
  async fromApp(c: DeviceConnection, op: string, d: unknown) {
    const said = (d ?? {}) as { shown?: unknown; token?: unknown; service?: unknown; p256dh?: unknown; auth?: unknown }
    if (op === 'alerts.hello' || op === 'alerts.shown') {
      const ids = Array.isArray(said.shown) ? said.shown.filter((id): id is string => typeof id === 'string').slice(0, 200) : []
      return this.owed.given(c.deviceId, ids)
    }
    if (op !== 'alerts.address') return
    if (d === null) return this.hub.store.deletePushSubscription(c.deviceId)
    const { token, service, p256dh, auth } = said
    if ((service !== 'sandbox' && service !== 'production') || typeof token !== 'string' || !/^[0-9a-f]{64,200}$/i.test(token)
      || typeof p256dh !== 'string' || typeof auth !== 'string' || !subscriptionKeys(p256dh, auth)) return
    const endpoint = appleAddress(service, token.toLowerCase(), this.options.appleHosts ?? APPLE_HOSTS)
    const known = (await this.hub.store.pushSubscriptions()).find((t) => t.deviceId === c.deviceId)
    // An app says it each time it connects: written only when it is another.
    if (known?.endpoint !== endpoint || known.p256dh !== p256dh || known.auth !== auth) await this.hub.store.setPushSubscription(c.deviceId, { endpoint, p256dh, auth })
  }

  // Of each of Apple's services that a device of the hub's owner is reached through: how its key is.
  async appleHealth(): Promise<AppleKeyState[]> {
    const used = new Set((await this.hub.store.pushSubscriptions()).filter((t) => (t.userId ?? this.owner) === this.owner).map((t) => this.apple.serviceOf(t.endpoint)))
    return [...used].flatMap((service) => (service ? [this.apple.state(service)] : []))
  }

  // An alert that has waited, to one device's address at Apple.
  async toApple(deviceId: string, payload: PushPayload, lifeMs: number): Promise<AppleResult> {
    const target = (await this.hub.store.pushSubscriptions()).find((t) => t.deviceId === deviceId && this.apple.serviceOf(t.endpoint))
    if (!target) return 'gone'
    const result = await this.apple.send(target, payload, lifeMs)
    if (result === 'gone') await this.hub.store.dropGoneSubscription(target)
    return result
  }

  private async pushOne(target: PushSubscription, payload: PushPayload) {
    if (this.apple.serviceOf(target.endpoint)) {
      const result = await this.apple.send(target, payload, ALERT_LIFE_MS[payload.kind])
      if (result === 'gone') await this.hub.store.dropGoneSubscription(target)
      return result
    }
    if (!this.allowEndpoint(target.endpoint)) return 'failed' as const
    const result = await sendPush(target, payload, { keys: this.keys, subject: this.options.subject ?? DEFAULT_SUBJECT, topic: payload.tag, ttl: ALERT_LIFE_MS[payload.kind] / 1000 })
    // The browser dropped the subscription (uninstalled, permission revoked).
    if (result === 'gone') await this.hub.store.dropGoneSubscription(target)
    return result
  }
}

type MessageData = {
  id: string
  channel_id: string
  type?: number
  content?: string
  components?: unknown[]
  mention_everyone?: boolean
  mention_roles?: string[]
  flags?: number
  mentions?: Array<{ id: string }>
  author?: { id: string; username?: string; global_name?: string | null; bot?: boolean }
  origin?: string
  attachments?: Array<{ filename?: string }>
}
