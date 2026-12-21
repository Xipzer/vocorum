// Notification settings and Web Push. Settings are per user and per guild,
// category, channel or thread (Discord's levels: all messages, mentions only,
// nothing; plus mute until). Pushes go to installed PWAs for messages the
// settings allow and for sessions that start waiting on the owner ("needs
// you"). A device reading the destination is quiet; Do Not Disturb covers all devices.

import { getMessageVisibleText } from 'discord-digital-twin/src'
import { P } from './access.ts'
import type { Hub } from './hub.ts'
import { isPushEndpoint, loadVapidKeys, sendPush, type VapidKeys } from './push.ts'
import type { SessionSummary } from './sessions.ts'
import { hideSpoilers } from './spoiler-text.ts'
import type { NotificationLevel, NotificationSetting, PushSubscription } from './store.ts'

export const DEFAULT_LEVEL: NotificationLevel = 'mentions'
const DEFAULT_SUBJECT = 'mailto:hub@vocorum.invalid'
const REPEAT_MS = 3000
const SUPPRESS_NOTIFICATIONS = 1 << 12
const LOADING = 1 << 7
// Discord's deferred reply to an interaction (DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE).
const DEFERRED = 5
// Discord's interaction tokens last 15 minutes: a deferral still thinking by then is never answered.
const THINKING_TTL_MS = 15 * 60_000

export type PushKind = 'message' | 'mention' | 'needs_you' | 'reminder' | 'security'
export type PushPayload = { kind: PushKind; title: string; body: string; tag: string; url: string; channel_id: string; guild_id: string | null; message_id: string | null }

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
  private unobserve: (() => void) | null = null
  private waiting = new Set<string>()
  private started = Date.now()
  // Deferred replies ("is thinking…"): they notify once, when the reply lands, and are
  // forgotten when deleted or when their interaction token expires unanswered.
  private thinking = new Map<string, NodeJS.Timeout>()
  private lastPush = new Map<string, { at: number; kind: PushKind }>()
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly hub: Hub,
    vapidFile: string,
    private readonly options: { subject?: string; allowEndpoint?: (url: URL) => boolean; thinkingTtlMs?: number } = {},
  ) {
    this.keys = loadVapidKeys(vapidFile)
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
    for (const s of this.hub.sessions.list()) if (s.state === 'waiting') this.waiting.add(s.id)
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

  // Hub events: a session that starts waiting on the owner. One whose question was asked before
  // this hub started is not news: the hub that ran then told them. Who waits is known only in
  // memory and is learnt again after a restart, as threads are read and bots say hello, so without
  // this every restart pushed every open question once more.
  hubEvent(event: string, data: unknown) {
    if (event !== 'SESSION_STATE') return
    const summary = data as SessionSummary & { removed?: boolean }
    const was = this.waiting.has(summary.id)
    if (summary.removed || summary.state !== 'waiting') {
      this.waiting.delete(summary.id)
      return
    }
    this.waiting.add(summary.id)
    if (!was && !(Date.parse(summary.since) < this.started)) this.enqueue(() => this.onWaiting(summary))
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
    const text = getMessageVisibleText({ content: message.content ?? '', components: message.components ?? [] })
    const author = message.author.global_name ?? message.author.username ?? 'someone'
    const direct = this.hub.dms.get(message.channel_id) !== null
    const byRole = new Set(await this.holders(message.channel_id, message.mention_roles ?? []))
    for (const userId of await this.readers(message.channel_id)) {
      if (userId === message.author.id) continue
      // A direct message notifies like a mention, as on Discord, unless the person muted it.
      if (direct && effectiveSetting(where.chain, await this.hub.store.notificationSettings(userId)).muted) continue
      const you = new RegExp(`<@!?${userId}>`, 'g')
      const mention = direct || message.mention_everyone || byRole.has(userId) || (message.mentions ?? []).some((u) => u.id === userId) || you.test(`${message.content ?? ''}\n${text}`)
      if (!mention && ![0, 19].includes(message.type ?? 0)) continue
      // A lock screen shows the body to whoever holds the phone: a spoiler's words are not in it.
      const body = clip(hideSpoilers(text).replace(you, '@you').replace(/\s+/g, ' ').trim() || '(attachment)', 180)
      await this.deliver(userId, where, { kind: mention ? 'mention' : 'message', title: direct ? author : `${author} in #${where.name}`, body, message_id: message.id })
    }
  }

  // The owner, and whoever started the thread, if they can see it.
  private async onWaiting(summary: SessionSummary) {
    const where = await this.chain(summary.id)
    if (!where) return
    const thread = await this.hub.twin.prisma.channel.findUnique({ where: { id: summary.id } })
    const starter = thread?.ownerId ? await this.hub.twin.prisma.user.findUnique({ where: { id: thread.ownerId } }) : null
    const people = new Set([this.owner, ...(starter && !starter.bot ? [starter.id] : [])])
    const body = clip((summary.ask?.text ?? 'Waiting for you').replace(/\s+/g, ' ').trim(), 180)
    for (const userId of people) {
      if (!(await this.hub.access.can(userId, summary.id, 0n))) continue
      await this.deliver(userId, where, { kind: 'needs_you', title: `Needs you: ${summary.title}${summary.machine ? ` (${summary.machine})` : ''}`, body, message_id: summary.ask?.messageId ?? summary.lastMessageId })
    }
  }

  // One notice per eligible device, subject to the person's settings.
  async deliver(userId: string, where: NonNullable<Awaited<ReturnType<Notifications['chain']>>>, n: { kind: PushKind; title: string; body: string; message_id: string | null }) {
    const channelId = where.chain[0]!
    // Never about a test fixture (fixtures.ts): a rig's typing is nobody's news.
    if (!(await this.hub.access.listed(userId, channelId))) return
    if (!shouldNotify(n.kind, effectiveSetting(where.chain, await this.hub.store.notificationSettings(userId)))) return
    const key = `${userId}:${channelId}`
    const previous = this.lastPush.get(key)
    const rank = { message: 0, mention: 1, needs_you: 2, reminder: 2, security: 3 }
    // On the monotonic clock: a wall clock set forward must not let the same thing buzz twice.
    if (previous && performance.now() - previous.at < REPEAT_MS && rank[n.kind] <= rank[previous.kind]) return
    const attempt = { at: performance.now(), kind: n.kind }
    this.lastPush.set(key, attempt)
    const payload: PushPayload = {
      ...n,
      title: where.guildName && this.hub.guilds.length > 1 ? `${n.title} · ${where.guildName}` : n.title,
      tag: channelId,
      url: `/?channel=${channelId}${n.message_id ? `&message=${n.message_id}` : ''}`,
      channel_id: channelId,
      guild_id: where.guildId,
    }
    const { sent, failed } = await this.pushAll(payload, { userId, unlessReading: channelId })
    // Suppressing every route must not mute the first notice after leaving the chat.
    if (!sent && !failed && this.lastPush.get(key) === attempt) {
      if (previous) this.lastPush.set(key, previous)
      else this.lastPush.delete(key)
    }
  }

  async pushAll(payload: PushPayload, only: { userId?: string; deviceId?: string; unlessReading?: string; reminderExcerpt?: boolean }) {
    // Do Not Disturb: no notifications at all, like Discord on desktop.
    if (only.userId && this.hub.presence.doNotDisturb(only.userId)) return { sent: 0, failed: 0 }
    const subscriptions = await this.hub.store.pushSubscriptions()
    // Access can change during the lookup. Check both routes together, before either sees the body.
    if (only.userId && payload.kind === 'reminder') {
      const granted = (await this.hub.access.view(only.userId)).listed.get(payload.channel_id)
      if (granted === undefined) throw new Error('The channel is no longer visible')
      if (only.reminderExcerpt && !(granted & P.READ_MESSAGE_HISTORY)) payload = { ...payload, body: 'Reminder' }
    } else if (only.userId && only.unlessReading && !await this.hub.access.listed(only.userId, payload.channel_id)) {
      return { sent: 0, failed: 0 }
    }
    // Decide once for both adapters, after the lookup. One foreground tab quiets its
    // own device, not another reader. Test alerts and reminders remain explicit.
    const quiet = only.userId && only.unlessReading ? this.hub.events.reading(only.userId, only.unlessReading) : new Set<string>()
    const apps = this.hub.events.notifyApps(payload, only, quiet)
    const targets = subscriptions.filter((t) =>
      !quiet.has(t.deviceId) && !apps.has(t.deviceId) &&
      (!only.deviceId || t.deviceId === only.deviceId) && (!only.userId || (t.userId ?? this.owner) === only.userId) &&
      // The read above can be old by now: a revoked, re-paired or re-subscribed browser does not
      // inherit it. Checked with no await before the handoff.
      this.hub.store.currentSubscription(t))
    const results = await Promise.all(targets.map((t) => this.pushOne(t, payload)))
    return { sent: results.filter((r) => r === 'sent').length + apps.size, failed: results.filter((r) => r !== 'sent').length }
  }

  private async pushOne(target: PushSubscription, payload: PushPayload) {
    if (!this.allowEndpoint(target.endpoint)) return 'failed' as const
    const result = await sendPush(target, payload, { keys: this.keys, subject: this.options.subject ?? DEFAULT_SUBJECT, topic: payload.tag, ttl: payload.kind === 'message' ? 3600 : 24 * 3600 })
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
