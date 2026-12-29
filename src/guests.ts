// Guests: people who read only what the owner shared with them, thread by thread, and nothing else here.
//
//   request ─▶ sign-in ─▶ a guest? ─▶ GUEST_ROUTES, answered here ─▶ all else 404
//   event   ─▶ the socket's one write ─▶ a guest's? ─▶ GUEST_EVENTS, written anew here ─▶ all else unsent
//
// Everywhere else a guest's session counts as none at all (HubAuth.device), so a route, a socket or an event made
// later is shut to him until it stands in one of the two lists. What he is given is put together from named fields,
// never passed on, so a field made later is not in it either. In every text, keys and passwords are covered.
//
// Whoever was made a guest stays marked as one, also when his access ended: he can never fall back to being a member.
import { createHash, randomUUID } from 'node:crypto'
import type http from 'node:http'
import path from 'node:path'
import { MessageFlags, MessageReferenceType, MessageType } from 'discord-api-types/v10'
import { P, THREAD_TYPES, type View } from './access.ts'
import { HttpError } from './auth.ts'
import type { ClientMessage, Viewer } from './client-api.ts'
import { snowflakeTime } from './discord/rest.ts'
import type { Hub } from './hub.ts'
import { endJson, match, readJson } from './http.ts'
import { TooDeep, maskJson, maskSecrets } from './mask-secrets.ts'
import { DEFAULT_LEVEL, type PushPayload } from './notifications.ts'
import type { DeviceRow } from './store.ts'
import { withoutSource } from './writers.ts'

/** What the page asks for before it shows anything of guests, the owner's as well as the guest's. */
export const GUESTS_FEATURE = 'guests-v1'
export type ShareKind = 'category' | 'channel' | 'thread'
// `items`: every channel and thread it opens, each named: one made later is not among them.
// `refs`: what was pressed: the area, the channel, the threads. `declined`: what stands in it and stays shut.
// `from`: nothing written before it; null: everything so far.
export type Share = { id: string; userId: string; kind: ShareKind; guildId: string; refs: string[]; from: number | null; files: boolean; madeAt: number; items: string[]; declined: string[] }
export type NewShare = Omit<Share, 'id' | 'userId' | 'madeAt' | 'declined'> & { declined?: string[] }
type Rule = { from: number | null; files: boolean }
type Json = Record<string, any>

const PRIVATE_THREAD = 12
// What a person or an agent said. The rest (who came, what was pinned, a new title) tells of things that are not shared.
const SAID: ReadonlySet<number> = new Set([MessageType.Default, MessageType.Reply, MessageType.ChatInputCommand, MessageType.ContextMenuCommand])
const FLAGS = MessageFlags.SuppressEmbeds | MessageFlags.IsVoiceMessage | MessageFlags.IsComponentsV2 | MessageFlags.HasSnapshot
const FILE_COMPONENTS: ReadonlySet<number> = new Set([11, 12, 13])

const pick = (from: Json, keys: readonly string[]): Json => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]))
// A link to a file opens with his sign-in alone: the signature that opens it for anybody is taken off, wherever it stands.
// In an address written another way (as in escaped JSON) the signature alone goes: without it the address opens nothing.
const unsigned = (text: string) => text.replace(/(\/attachments\/\d{1,20}(?:\/[^\s?#"'<>()[\]]*)?)\?[^\s"'<>()[\]]*/g, '$1').replace(/\bhm(=|%3D)[0-9a-f]{32}(?![0-9a-f])/gi, 'hm$1')
function clean(value: unknown): unknown {
  if (typeof value === 'string') return unsigned(value)
  if (Array.isArray(value)) return value.map(clean)
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)])) : value
}
// Nested deeper than any message is: not given at all.
export const covered = (value: Json): Json | null => {
  try {
    return maskJson(clean(value), false) as Json
  } catch (error) {
    if (error instanceof TooDeep) return null
    throw error
  }
}
const words = (text: unknown) => (typeof text === 'string' ? maskSecrets(unsigned(text)) : null)

const AUTHOR = ['id', 'username', 'discriminator', 'global_name', 'avatar', 'bot'] as const
const FILE = ['id', 'filename', 'title', 'description', 'size', 'content_type', 'url', 'proxy_url', 'width', 'height', 'duration_secs', 'waveform', 'flags', 'tint'] as const
const PICTURE = ['url', 'proxy_url', 'width', 'height', 'content_type'] as const
const author = (user: Json | undefined) => pick(user ?? {}, AUTHOR)

function embed(e: Json, files: boolean) {
  return { ...pick(e, ['type', 'title', 'description', 'url', 'color', 'timestamp']), ...(e['author'] && { author: pick(e['author'], ['name', 'url']) }), ...(e['footer'] && { footer: pick(e['footer'], ['text']) }), ...(e['provider'] && { provider: pick(e['provider'], ['name', 'url']) }),
    ...(Array.isArray(e['fields']) && { fields: e['fields'].map((f: Json) => pick(f, ['name', 'value', 'inline'])) }),
    // A picture the hub keeps for a preview hangs on no message, and so opens to no guest.
    ...(files && Object.fromEntries(['image', 'thumbnail', 'video'].filter((k) => e[k] && !String(e[k]['url']).includes('/attachments/')).map((k) => [k, pick(e[k], PICTURE)]))) }
}
// Buttons and menus are drawn, and lead nowhere: the ids that make a press reach an agent are not in them.
function component(c: Json, files: boolean, next: () => string): Json | null {
  if (FILE_COMPONENTS.has(c['type']) && !files) return null
  const accessory = c['accessory'] ? component(c['accessory'], files, next) : null
  return { ...pick(c, ['type', 'id', 'style', 'label', 'content', 'placeholder', 'accent_color', 'spoiler', 'divider', 'spacing', 'description', 'name', 'size']),
    ...(c['type'] === 2 && c['style'] === 5 && { url: c['url'] }),
    ...(c['custom_id'] !== undefined && { custom_id: next(), disabled: true }),
    ...(c['emoji'] && { emoji: pick(c['emoji'], ['id', 'name', 'animated']) }),
    ...(Array.isArray(c['options']) && { options: c['options'].map((o: Json) => ({ ...pick(o, ['label', 'description', 'default']), value: next() })) }),
    ...(c['media'] && { media: pick(c['media'], PICTURE) }), ...(c['file'] && { file: pick(c['file'], PICTURE) }),
    ...(Array.isArray(c['items']) && { items: c['items'].map((i: Json) => ({ ...pick(i, ['description', 'spoiler']), media: pick(i['media'] ?? {}, PICTURE) })) }),
    ...(accessory && { accessory }), ...(Array.isArray(c['components']) && { components: components(c['components'], files, next) }) }
}
export function components(list: Json[], files: boolean, next: () => string) {
  return list.flatMap((c) => component(c, files, next) ?? [])
}

export class Guests {
  // Everyone who was ever made a guest, and since when his access is ended.
  private people = new Map<string, number | null>()
  private shares = new Map<string, Share>()
  // Per guest: what each channel or thread opens to him.
  private rules = new Map<string, Map<string, Rule>>()
  // One change at a time: each is made from what the one before left.
  private last: Promise<unknown> = Promise.resolve()

  constructor(readonly hub: Hub) {}

  /** config.guests: off, no guest is let in and none is made. */
  get on() {
    return this.hub.options.config.guests === true
  }

  async load() {
    this.people = new Map((await this.hub.store.guests()).map((g) => [g.id, g.endedAt]))
    this.shares = new Map((await this.hub.store.shares()).map((s) => [s.id, s]))
    this.reckon()
  }

  private reckon() {
    this.rules = new Map()
    for (const s of this.shares.values()) {
      const mine = this.rules.get(s.userId) ?? new Map<string, Rule>()
      for (const id of s.items) mine.set(id, { from: s.from, files: s.files })
      this.rules.set(s.userId, mine)
    }
  }

  is(userId: string) {
    return this.people.has(userId)
  }

  /** The guests there are now, the one shared with last first. */
  all() {
    const last = (id: string) => Math.max(0, ...this.of(id).map((s) => s.madeAt))
    return [...this.people].filter(([, ended]) => ended === null).map(([id]) => id).sort((a, b) => last(b) - last(a))
  }

  here(userId: string) {
    return this.people.get(userId) === null
  }

  of(userId: string) {
    return [...this.shares.values()].filter((s) => s.userId === userId)
  }

  share(id: string) {
    return this.shares.get(id)
  }

  opens(userId: string, channelId: string): Rule | null {
    return this.rules.get(userId)?.get(channelId) ?? null
  }

  private turn<T>(act: () => Promise<T>): Promise<T> {
    const done = this.last.then(act)
    this.last = done.catch(() => {})
    return done
  }

  // His shares as they are from now on: kept first, then in force, then told. Nothing of it half way.
  private async put(userId: string, next: Share[], ended?: boolean) {
    const was = this.of(userId)
    const now = next.filter((s) => s.items.length)
    await this.hub.store.putShares(userId, now, ended)
    for (const s of was) this.shares.delete(s.id)
    for (const s of now) this.shares.set(s.id, s)
    if (ended !== undefined) this.people.set(userId, ended ? Date.now() : null)
    if (ended) this.hub.views.end(userId)
    this.reckon()
    this.hub.access.invalidate()
    // His windows read everything again, also when only the start or the files changed.
    for (const guild_id of new Set([...was, ...now].map((s) => s.guildId))) this.hub.events.send('ACCESS_CHANGED', { guild_id }, { userId })
    this.told(userId)
  }

  /** The owner's windows read his page again. */
  told(userId: string) {
    this.hub.events.send('PERSON_SHARES', { user_id: userId }, { hubOwner: true })
  }

  // What another share opens now no longer belongs to these, and is not asked about again in them.
  private without(shares: Share[], taken: Share[]) {
    const items = new Set(taken.flatMap((s) => s.items))
    return shares.map((s) => (s.items.some((id) => items.has(id)) ? { ...s, items: s.items.filter((id) => !items.has(id)), declined: [...new Set([...s.declined, ...s.items.filter((id) => items.has(id))])] } : s))
  }

  /** The only way a guest is made: a new person of this hub, in none of its servers. */
  async make(username: string, name: string) {
    if (!this.on) throw new HttpError(404, 'Not found')
    const id = await this.hub.twin.createUser({ username, globalName: name })
    await this.hub.store.addGuest(id)
    this.people.set(id, null)
    this.hub.access.invalidate()
    return id
  }

  /** Opens channels and threads to a guest, all or none. What was open to him already follows the new share. */
  async add(userId: string, made: NewShare[]): Promise<Share[]> {
    if (!this.on || !this.here(userId)) throw new HttpError(404, 'Unknown guest')
    const items = made.flatMap((s) => s.items.map((id) => [id, s.guildId] as const))
    const rows = new Map((await this.hub.twin.prisma.channel.findMany({ where: { id: { in: items.map(([id]) => id) } }, select: { id: true, type: true, guildId: true } })).map((r) => [r.id, r]))
    if (!items.length || items.some(([id, guild]) => rows.get(id)?.guildId !== guild || !this.hub.guildIds.has(guild))) throw new HttpError(404, 'Unknown channel')
    if ([...rows.values()].some((r) => r.type === PRIVATE_THREAD)) throw new HttpError(400, 'A private thread cannot be shared')
    return this.turn(async () => {
      if (!this.here(userId)) throw new HttpError(404, 'Unknown guest')
      const madeAt = Date.now()
      const shares = made.map((s) => ({ ...s, declined: s.declined ?? [], items: [...new Set(s.items)], id: randomUUID(), userId, madeAt }))
      await this.put(userId, [...this.without(this.of(userId), shares), ...shares])
      return shares
    })
  }

  /** Changes one share: `now` gets it as it is and gives it back, or null to end it. What it was is the answer. */
  async change(id: string, now: (share: Share) => Share | null): Promise<Share> {
    return this.turn(async () => {
      const share = this.shares.get(id)
      if (!share) throw new HttpError(404, 'Unknown share')
      const next = now(share)
      await this.put(share.userId, this.of(share.userId).flatMap((s) => (s.id !== id ? [s] : next ? [next] : [])))
      return share
    })
  }

  /** Opens again what one stop closed, `gone` of the share `was`, and nothing else he stopped since; but for what was shared anew since. */
  async restore(was: Share, gone: string[]) {
    return this.turn(async () => {
      if (!this.here(was.userId)) throw new HttpError(410, 'It is too late to undo this')
      const others = this.of(was.userId).filter((s) => s.id !== was.id), now = this.shares.get(was.id)
      const items = [...new Set([...was.items.filter((id) => gone.includes(id) || now?.items.includes(id)), ...(now?.items ?? [])])]
      const share = { ...was, items, declined: [...new Set([...was.declined, ...was.items, ...(now?.declined ?? [])])].filter((id) => !items.includes(id)) }
      await this.put(was.userId, [...others, ...this.without([share], others)])
    })
  }

  /** End access: every share closed. Answers what there was, for Undo. */
  async end(userId: string): Promise<Share[]> {
    return this.turn(async () => {
      const was = this.of(userId)
      await this.put(userId, [], true)
      return was
    })
  }

  async back(userId: string, was: Share[]) {
    return this.turn(() => this.put(userId, was, false))
  }

  /** What Access answers for a guest: he may view what is shared and holds no other right, not even to read what was
   *  written before. Whatever asks for more than View is refused, so only the answers made here show him words. */
  async view(userId: string, version: number): Promise<View> {
    const view: View = { version, guilds: new Map(), channels: new Map(), listed: new Map() }
    if (!this.on) return view
    const mine = this.rules.get(userId)
    if (mine) for (const c of await this.hub.twin.channels.all()) {
      if (!mine.has(c.id) || !c.guildId || !this.hub.guildIds.has(c.guildId) || c.type === PRIVATE_THREAD) continue
      view.channels.set(c.id, P.VIEW_CHANNEL)
      view.listed.set(c.id, P.VIEW_CHANNEL)
    }
    return view
  }

  // What opens a message to him: its channel or thread, or, for the message a thread was started from, that thread.
  private rule(userId: string, channelId: unknown, messageId?: unknown): Rule | null {
    const mine = this.on ? this.rules.get(userId) : undefined
    return mine?.get(String(channelId)) ?? (messageId === undefined ? undefined : mine?.get(String(messageId))) ?? null
  }

  /** Whether an event about a message is one of his (events.ts asks before it writes). */
  hears(userId: string, event: { channel_id?: unknown; id?: unknown; message_id?: unknown }) {
    return this.rule(userId, event.channel_id, event.message_id ?? event.id) !== null
  }

  /** Its place for a guest: the thread or channel alone. He is told of no level that stands on a channel above it. */
  place<T extends { chain: string[]; name: string; guildName: string | null }>(userId: string, where: T): T {
    return this.is(userId) ? { ...where, chain: where.chain.slice(0, 1), name: '', guildName: null } : where
  }

  // --- what he is given

  /** A message as a guest may have it, or null: not for him. */
  message(userId: string, whole: Json): Json | null {
    const m = withoutSource(whole)
    const rule = this.rule(userId, m['channel_id'], m['id'])
    if (!rule || m['board_carrier'] || (m['flags'] ?? 0) & MessageFlags.Ephemeral || !SAID.has(m['type'] ?? 0)) return null
    const at = typeof m['timestamp'] === 'string' ? Date.parse(m['timestamp']) : NaN
    if (rule.from !== null && !(at >= rule.from)) return null
    const missing: string[] = []
    const reference = m['message_reference'] as Json | undefined
    const forward = reference?.['type'] === MessageReferenceType.Forward || Array.isArray(m['message_snapshots'])
    const target = String(reference?.['message_id'] ?? '')
    const answers = !forward && /^\d{1,20}$/.test(target) && reference!['channel_id'] === m['channel_id'] && this.said(rule, target)
    let n = 0
    const next = () => String(++n)
    const body = (b: Json, files: boolean) => {
      const listed = Array.isArray(b['attachments']) ? b['attachments'] : []
      if (listed.length && !files) missing.push('files')
      return { content: b['content'] ?? '', attachments: files ? listed.map((a: Json) => pick(a, FILE)) : [], embeds: (b['embeds'] ?? []).map((e: Json) => embed(e, files)), components: components(b['components'] ?? [], files, next) }
    }
    // A forward's words were said again here. Older ones than his start stay out, and its files hang on another message.
    const snapshots = (Array.isArray(m['message_snapshots']) ? m['message_snapshots'] : []).flatMap((s: Json) => {
      const said = s['message'] as Json | undefined
      if (!said || (rule.from !== null && !(Date.parse(said['timestamp']) >= rule.from))) {
        missing.push('forward')
        return []
      }
      return [{ message: { ...pick(said, ['type', 'timestamp', 'edited_timestamp']), flags: (said['flags'] ?? 0) & FLAGS, ...body(said, false), mentions: [], mention_roles: [] } }]
    })
    const thread = m['thread'] as Json | undefined
    const known = new Set([userId, this.hub.access.owner, m['author']?.['id']])
    return covered({
      ...pick(m, ['id', 'channel_id', 'guild_id', 'timestamp', 'edited_timestamp']),
      type: answers || m['type'] !== MessageType.Reply ? m['type'] ?? 0 : MessageType.Default,
      flags: (m['flags'] ?? 0) & FLAGS & (snapshots.length ? ~0 : ~MessageFlags.HasSnapshot),
      // Another agent than the chat's own is told apart; which one is not for a guest.
      author: { ...author(m['author']), ...(m['author']?.['writer'] && { writer: {} }) },
      ...body(m, rule.files),
      tts: false, pinned: false, mention_everyone: false, mention_roles: [],
      mentions: (m['mentions'] ?? []).filter((u: Json) => known.has(u['id'])).map(author),
      ...(Array.isArray(m['reactions_summary']) && { reactions_summary: m['reactions_summary'].map((r: Json) => ({ ...pick(r, ['emoji', 'count']), me: false })) }),
      ...(answers && { message_reference: { type: 0, message_id: target, channel_id: m['channel_id'], guild_id: m['guild_id'] } }),
      ...(snapshots.length && { message_snapshots: snapshots }),
      ...(m['poll'] && { poll: { ...pick(m['poll'], ['expiry', 'allow_multiselect', 'layout_type']), question: pick(m['poll']['question'] ?? {}, ['text']), answers: (m['poll']['answers'] ?? []).map((a: Json) => ({ answer_id: a['answer_id'], poll_media: pick(a['poll_media'] ?? {}, ['text', 'emoji']) })), results: { is_finalized: !!m['poll']['results']?.['is_finalized'], answer_counts: (m['poll']['results']?.['answer_counts'] ?? []).map((c: Json) => ({ ...pick(c, ['id', 'count']), me_voted: false })) } } }),
      ...(thread && thread['id'] !== m['channel_id'] && this.rule(userId, thread['id']) && { thread: this.row({ ...thread, guild_id: m['guild_id'] }) }),
      // What stood here and is not given to him, for the page to say so.
      ...(missing.length && { not_shared: [...new Set(missing)] }),
    })
  }

  // Written since his start: by the time its id was made, for what names a message and does not carry it.
  private said(rule: Rule, messageId: unknown) {
    return rule.from === null || (/^\d{1,20}$/.test(String(messageId)) && snowflakeTime(String(messageId)) >= rule.from)
  }

  // A channel or thread by its place and its present name. Not its subject, its earlier names or what an agent is doing.
  private row(c: Json) {
    const thread = THREAD_TYPES.has(c['type'])
    return { ...pick(c, ['id', 'type', 'guild_id', 'parent_id', 'position']), name: words(c['name']) ?? '', topic: null, permission_overwrites: [], permissions: String(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY),
      // agent_name: the computer whose agent works there, for his page to name the bot by. No other computer's is told.
      ...(thread && { agent_name: words(this.hub.sessions.summaryOf(c['id'])?.machine), ...pick(c, ['owner_id']), thread_metadata: pick(c['thread_metadata'] ?? {}, ['archived', 'locked', 'auto_archive_duration', 'archive_timestamp']) }) }
  }

  /** An event as a guest may have it, or null: he hears nothing. */
  event(userId: string, event: string, data: Json): unknown {
    return Object.hasOwn(GUEST_EVENTS, event) ? GUEST_EVENTS[event]!.call(this, userId, data ?? {}) : null
  }

  /** The one frame a guest's window is written for `frame` ({t, d}), or null. */
  frame(userId: string, frame: string): string | null {
    const event = /^\{"t":"([A-Z_]{1,64})"/.exec(frame)?.[1]
    if (!event || !Object.hasOwn(GUEST_EVENTS, event)) return null
    const d = this.event(userId, event, (JSON.parse(frame) as { d: Json }).d)
    return d == null ? null : this.hub.relativize(JSON.stringify({ t: event, d }))
  }

  readonly events = {
    message: (userId: string, d: Json) => this.message(userId, d),
    aboutMessage: (keys: readonly string[], of: string) => (userId: string, d: Json) => {
      const rule = this.rule(userId, d['channel_id'], d[of])
      return rule && this.said(rule, d[of]) ? pick(d, keys) : null
    },
    row: (userId: string, d: Json) => (this.rule(userId, d['id']) ? this.row(d) : null),
    gone: (userId: string, d: Json) => (this.rule(userId, d['id']) ? pick(d, ['id', 'guild_id', 'parent_id', 'type']) : null),
    typing: (userId: string, d: Json) => (this.rule(userId, d['channel_id']) ? pick(d, ['channel_id', 'guild_id', 'user_id', 'timestamp', 'expires_in_ms']) : null),
  }

  // --- alerts: that there is something new, never what, by whom or where

  /** The guests who hear of a message by an alert (notifications.ts asks beside the members). */
  alerted(message: { id: string; channel_id: string }) {
    return this.on ? this.all().filter((id) => this.rules.get(id)?.has(message.channel_id)) : []
  }

  /** Nobody but a guest is asked anything here: is this message one he may read at all? By the time its id was made. */
  tells(userId: string, message: { id: string; channel_id: string }) {
    if (!this.is(userId)) return true
    const rule = this.rule(userId, message.channel_id)
    return rule !== null && this.said(rule, message.id)
  }

  /** An alert to a guest, whichever way it goes out. */
  alert(payload: PushPayload): PushPayload {
    return { kind: payload.kind === 'mention' ? 'mention' : 'message', title: 'New message', body: '', tag: payload.tag, url: payload.url, channel_id: payload.channel_id, guild_id: payload.guild_id, message_id: payload.message_id, ...('alert_id' in payload && { alert_id: payload.alert_id }) } as PushPayload
  }

  // --- his few routes

  /** Every request of a guest's device that is about the app. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, v: Viewer) {
    if (this.on) for (const route of GUEST_ROUTES) {
      const params = route.method === req.method ? match(route.path, pathname) : null
      if (!params) continue
      const answer = await route.answer.call(this, { v, req, res, params, query: new URL(req.url ?? '/', 'http://x').searchParams })
      if (answer === SERVED) return
      // His session or what he may see may have ended while this was read.
      const now = await this.hub.auth.anyone(req)
      if (now?.id !== v.device.id) throw new HttpError(401, 'Not signed in')
      return endJson(res, answer === undefined ? 204 : 200, answer === undefined ? '' : this.hub.relativize(JSON.stringify(answer)))
    }
    throw new HttpError(404, 'Not found')
  }

  async open(userId: string, channelId: string) {
    const channel = await this.hub.access.viewable(userId, channelId)
    const rule = this.rule(userId, channelId)
    if (!rule) throw new HttpError(404, 'Unknown channel')
    return { channel, rule }
  }

  // Reads until it has something for him: a page of rows he may not have is no end of the chat.
  async messages(v: Viewer, channelId: string, query: URLSearchParams) {
    const { channel, rule } = await this.open(v.userId, channelId)
    const prisma = this.hub.twin.prisma
    const id = (name: string) => { const q = query.get(name); if (q && !/^\d{1,20}$/.test(q)) throw new HttpError(400, `${name} must be a message id`); return q || null }
    const before = id('before'), after = before ? null : id('after'), limit = Math.min(Math.max(Number(query.get('limit')) || 50, 1), 100)
    let anchor = before ?? after
    const out: Json[] = []
    let hasMore = true
    while (hasMore && !out.length) {
      const at = anchor ? (await prisma.message.findFirst({ where: { id: anchor, channelId }, select: { timestamp: true } }))?.timestamp ?? new Date(snowflakeTime(anchor)) : null
      const rows = await prisma.message.findMany({
        where: { channelId, type: { in: [...SAID] }, AND: [
          ...(rule.from === null ? [] : [{ timestamp: { gte: new Date(rule.from) } }]),
          ...(at && anchor ? [after ? { timestamp: { gte: at }, NOT: { timestamp: at, id: { lte: anchor } } } : { timestamp: { lte: at }, NOT: { timestamp: at, id: { gte: anchor } } }] : []),
        ] },
        orderBy: after ? [{ timestamp: 'asc' }, { id: 'asc' }] : [{ timestamp: 'desc' }, { id: 'desc' }], take: limit,
      })
      hasMore = rows.length === limit
      anchor = rows.at(-1)?.id ?? anchor
      if (!after) rows.reverse()
      const starter = !after && !hasMore && !rows.some((r) => r.id === channel.starterMessageId) ? await this.hub.api.starterOf(channel) : null
      // By this thread's own start, also when its channel is open to him from before.
      if (starter && (rule.from === null || starter.timestamp.getTime() >= rule.from)) rows.unshift(starter)
      out.push(...(await this.given(v, rows, channel.guildId)))
    }
    await this.open(v.userId, channelId)
    return { messages: out, hasMore, ...(query.get('thread_card') === '1' && THREAD_TYPES.has(channel.type) && { thread_card: { id: channelId, ...(await this.tip(v, channelId, rule)) } }) }
  }

  async one(v: Viewer, channelId: string, messageId: string) {
    const { channel } = await this.open(v.userId, channelId)
    const row = await this.hub.twin.prisma.message.findUnique({ where: { id: messageId } })
    const mine = row && (row.channelId === channelId || (row.id === channel.starterMessageId && (await this.hub.api.starterOf(channel)) !== null))
    const [message] = mine ? await this.given(v, [row], channel.guildId) : []
    if (!message) throw new HttpError(404, 'Unknown message')
    await this.open(v.userId, channelId)
    return message
  }

  private async given(v: Viewer, rows: Parameters<Hub['api']['toClient']>[1], guildId: string | null) {
    const messages: ClientMessage[] = await this.hub.api.toClient(v, rows, () => guildId ?? undefined)
    return messages.flatMap((m) => this.message(v.userId, m as unknown as Json) ?? [])
  }

  // How many messages he may read there, and the newest of them.
  private async tip(v: Viewer, channelId: string, rule: Rule) {
    // The message that carries the thread's board is not given to him: neither counted nor its newest.
    const carrier = await this.hub.boards.carrierOf(channelId)
    const where = { channelId, type: { in: [...SAID] }, ...(carrier && { id: { not: carrier } }), ...(rule.from !== null && { timestamp: { gte: new Date(rule.from) } }) }
    const [count, [last]] = await Promise.all([this.hub.twin.prisma.message.count({ where }), this.hub.twin.prisma.message.findMany({ where, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: 1 })])
    return { message_count: count, last_message_id: last?.id ?? null, last_author_id: last?.authorId }
  }

  // Whoever wrote something he may read, the owner and himself: the only people there are for him.
  private async company(userId: string) {
    const ids = new Set([userId, this.hub.access.owner])
    for (const id of (await this.hub.access.view(userId)).listed.keys()) {
      const rule = this.rule(userId, id)
      if (!rule) continue
      for (const m of await this.hub.twin.prisma.message.findMany({ where: { channelId: id, type: { in: [...SAID] }, ...(rule.from !== null && { timestamp: { gte: new Date(rule.from) } }) }, distinct: ['authorId'], select: { authorId: true } })) ids.add(m.authorId)
      const starter = await this.hub.twin.prisma.message.findUnique({ where: { id }, select: { authorId: true, timestamp: true } })
      if (starter && (rule.from === null || starter.timestamp.getTime() >= rule.from)) ids.add(starter.authorId)
    }
    return ids
  }

  /** What his app starts from. Written out field by field: the whole state is never made for him. */
  async state(v: Viewer) {
    const { userId, device } = v, { config } = this.hub.options
    const view = await this.hub.access.view(userId)
    const all = new Map((await this.hub.twin.channels.all()).map((c) => [c.id, c]))
    const mine = [...view.listed.keys()].map((id) => all.get(id)!).sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
    const rows = await Promise.all(mine.map(async (c) => ({ thread: THREAD_TYPES.has(c.type), ...this.row({ id: c.id, type: c.type, guild_id: c.guildId, parent_id: c.parentId, position: c.position, name: c.name, owner_id: c.ownerId, thread_metadata: { archived: c.archived, locked: c.locked, auto_archive_duration: c.autoArchiveDuration, archive_timestamp: c.archiveTimestamp?.toISOString() } }), ...(await this.tip(v, c.id, this.rule(userId, c.id)!)) })))
    const over = new Set(mine.flatMap((c) => (c.parentId && !view.listed.has(c.parentId) ? [c.parentId, all.get(c.parentId)?.parentId ?? ''] : [])).filter((id) => all.has(id) && !view.listed.has(id)))
    const guilds = this.hub.guilds.filter((g) => mine.some((c) => c.guildId === g.id))
    const company = [...(await this.company(userId))]
    const users = await this.hub.twin.prisma.user.findMany({ where: { id: { in: [...company, config.botUserId] } } })
    const shown = (id: string) => view.listed.has(id)
    const strip = ({ thread: _, ...row }: Json) => row
    const read = await this.hub.store.readState(userId)
    const changed = createHash('sha256').update(JSON.stringify([...(this.rules.get(userId) ?? [])].sort())).digest('base64url').slice(0, 16)
    const history = this.hub.events.history(shown, userId)
    if (!this.hub.access.isCurrent(view)) throw new HttpError(503, 'Channel access is changing. Try again.')
    return {
      guest: true,
      me: { id: userId },
      hub_owner: false,
      // Only that it sleeps, so that he is not left with a fault; what it is stays the owner's.
      hub_computer: { kind: 'computer', sleeps: this.hub.sleep.says().sleeps },
      // In a view the device is the owner's, and none of the guest's.
      device: { id: device.id, name: device.viewedBy ? '' : device.name },
      features: [GUESTS_FEATURE],
      agent: 'connected',
      bot: { id: config.botUserId },
      input_guild_id: config.guildId,
      // Another start or an end of the files is another history: what his device kept is read anew.
      history: { ...history, instance: `${history.instance}.${changed}` },
      guilds: guilds.map((g) => ({ id: g.id, name: words(g.name), icon: null, owner_id: this.hub.access.owner, permissions: '0' })),
      guild: guilds[0] ? { id: guilds[0].id, name: words(guilds[0].name) } : null,
      server_order: { order: guilds.map((g) => g.id), folders: [] },
      channels: rows.filter((r) => !r.thread).map(strip),
      threads: rows.filter((r) => r.thread).map(strip),
      // The channel and the area a shared thread stands in, by name alone.
      frames: [...over].map((id) => all.get(id)!).map((c) => ({ id: c.id, guild_id: c.guildId, type: c.type, name: words(c.name) ?? '' })),
      users: users.map((u) => author({ id: u.id, username: u.username, discriminator: u.discriminator, global_name: u.globalName, avatar: u.avatar, bot: u.bot })),
      members: Object.fromEntries(guilds.map((g) => [g.id, company.map((id) => ({ user_id: id, roles: [], nick: null }))])),
      roles: Object.fromEntries(guilds.map((g) => [g.id, []])),
      commands: [], guildCommands: {}, general_agent: null, link_previews: false,
      read: Object.fromEntries(Object.entries(read).filter(([id]) => shown(id))),
      mentions: {}, mentions_just_counted: [], links: {}, sessionThreads: {}, favourites: [], closed_dms: {}, left_threads: [], presence: {}, voice_states: [], dm_calls: [], talk: null, output: {},
      notifications: await this.levels(v),
      inbox_alerts: { revision: 0, keys: [] },
      machines: [], machine_icons: {}, machine_bots: {}, private_channels: [], user_aliases: {}, forms: [],
      privacy: { show_presence: true, show_activity: true }, user_status: { status: 'online', custom_status: null },
      confirm_on: [], workspace_origin: '',
    }
  }

  async levels(v: Viewer) {
    const { listed } = await this.hub.access.view(v.userId)
    return {
      settings: Object.fromEntries(Object.entries(await this.hub.store.notificationSettings(v.userId)).filter(([id]) => listed.has(id))),
      default_level: DEFAULT_LEVEL, vapid_public_key: this.hub.notifications.keys.publicKey, hide_muted: [],
      push_subscribed: (await this.hub.store.pushSubscriptions()).some((s) => s.deviceId === v.device.id),
    }
  }

  // How far he has read: his own, told to his own windows.
  async read(v: Viewer, body: Json) {
    const pairs = (value: unknown) => Object.entries((value ?? {}) as Json).filter((e): e is [string, string] => this.rule(v.userId, e[0]) !== null && typeof e[1] === 'string' && /^\d{1,20}$/.test(e[1])).slice(0, 5000)
    const read = pairs(body['read']), unread = pairs(body['unread']).map(([id, m]): [string, string] => [id, String(BigInt(m) - 1n)])
    await this.hub.store.markRead(v.userId, read)
    await this.hub.store.setRead(v.userId, unread)
    const position = await this.hub.store.readState(v.userId)
    for (const [id] of read) this.hub.events.send('MESSAGE_ACK', { channel_id: id, message_id: position[id] ?? null, manual: false }, { userId: v.userId })
    // A guest has no red numbers to ask for.
    for (const [id] of unread) this.hub.events.send('MESSAGE_ACK', { channel_id: id, message_id: position[id] ?? null, manual: true, none: true }, { userId: v.userId })
  }

  async avatar(v: Viewer, req: http.IncomingMessage, res: http.ServerResponse, id: string) {
    if (!/^\d{1,20}$/.test(id) || !(await this.company(v.userId)).has(id)) throw new HttpError(404, 'No avatar')
    await this.hub.settings.serveImage(req, res, path.join(this.hub.options.paths.media, `avatar-${id}.png`))
    return SERVED
  }

  /** A file: one that a message he may read carries itself, where files were shared too. A signature opens nothing for him. */
  async mayFile(device: DeviceRow, carriers: Array<{ id: string; channelId: string; timestamp: Date }>) {
    const userId = this.hub.userOf(device)
    const { listed } = await this.hub.access.view(userId)
    const boards = await this.hub.boards.carriers(carriers.map((m) => m.id))
    return carriers.some((m) => {
      if (boards.has(m.id)) return false
      const rule = this.rule(userId, m.channelId, m.id)
      return Boolean(rule?.files && (listed.has(m.channelId) || listed.has(m.id)) && (rule.from === null || m.timestamp.getTime() >= rule.from))
    })
  }
}

const SERVED = Symbol('served')
type Asked = { v: Viewer; req: http.IncomingMessage; res: http.ServerResponse; params: Record<string, string>; query: URLSearchParams }

/** Everything a guest may ask of this hub. `why`: what he needs it for. Sign-in and sign-out (/client/auth/) and the app's
 *  own files stand before it; /attachments/ asks mayFile. */
export const GUEST_ROUTES: ReadonlyArray<{ method: string; path: string; why: string; answer: (this: Guests, asked: Asked) => Promise<unknown> }> = [
  { method: 'GET', path: '/client/state', why: 'start', answer({ v }) { return this.state(v) } },
  { method: 'GET', path: '/client/channels/:id/messages', why: 'reading', answer({ v, params, query }) { return this.messages(v, params['id']!, query) } },
  { method: 'GET', path: '/client/channels/:id/messages/:mid', why: 'answered', answer({ v, params }) { return this.one(v, params['id']!, params['mid']!) } },
  { method: 'PUT', path: '/client/read', why: 'marks', async answer({ v, req }) { return this.read(v, await readJson(req)) } },
  { method: 'GET', path: '/client/notifications', why: 'alerts', answer({ v }) { return this.levels(v) } },
  { method: 'PUT', path: '/client/notifications/:id', why: 'alerts', async answer({ v, req, params }) { await this.open(v.userId, params['id']!); return this.hub.api.setNotification(v, params['id']!, await readJson(req)) } },
  { method: 'PUT', path: '/client/push', why: 'alerts', async answer({ v, req }) { return this.hub.api.subscribe(v, await readJson(req)) } },
  { method: 'DELETE', path: '/client/push', why: 'alerts', answer({ v }) { return this.hub.store.deletePushSubscription(v.device.id) } },
  { method: 'GET', path: '/client/devices', why: 'his devices', answer({ v }) { return this.hub.settings.devices(v) } },
  { method: 'PATCH', path: '/client/devices/:id', why: 'his devices', async answer({ v, req, params }) { return this.hub.settings.renameDevice(params['id']!, await readJson(req), v) } },
  { method: 'DELETE', path: '/client/devices/:id', why: 'his devices', async answer({ v, res, params }) { endJson(res, 200, JSON.stringify(await this.hub.settings.revokeDevice(params['id']!, v))); return SERVED } },
  { method: 'GET', path: '/client/avatars/:id', why: 'faces', answer({ v, req, res, params }) { return this.avatar(v, req, res, params['id']!) } },
]

type Said = (this: Guests, userId: string, data: Json) => unknown
/** Everything the hub tells a guest's window by itself, and how he gets it. */
export const GUEST_EVENTS: Readonly<Record<string, Said>> = {
  // His window's own: who he is here, that the line is alive, that the hub starts again.
  HELLO: (_, d) => pick(d, ['deviceId', 'userId', 'pulse', 'answers']),
  PULSE: (_, d) => pick(d, []),
  HUB_RESTARTING: (_, d) => pick(d, ['update']),
  // What was shared changed: his app reads its state again.
  ACCESS_CHANGED: (_, d) => pick(d, ['guild_id']),
  // As above, for what an import put into it.
  HISTORY_IMPORTED: (_, d) => pick(d, ['guild_id']),
  MESSAGE_ACK: (_, d) => pick(d, ['channel_id', 'message_id', 'manual', 'none']),
  NOTIFICATION_SETTINGS_UPDATE: (_, d) => pick(d, ['scope_id', 'level', 'muted_until']),
  NOTIFY(_, d) { return this.alert(d as PushPayload) },
  // The words.
  MESSAGE_CREATE(userId, d) { return this.events.message(userId, d) },
  MESSAGE_UPDATE(userId, d) { return this.events.message(userId, d) },
  MESSAGE_DELETE(userId, d) { return this.events.aboutMessage(['id', 'channel_id', 'guild_id'], 'id')(userId, d) },
  MESSAGE_REACTION_ADD(userId, d) { return this.events.aboutMessage(['message_id', 'channel_id', 'guild_id', 'user_id', 'emoji', 'count'], 'message_id')(userId, d) },
  MESSAGE_REACTION_REMOVE(userId, d) { return this.events.aboutMessage(['message_id', 'channel_id', 'guild_id', 'user_id', 'emoji', 'count'], 'message_id')(userId, d) },
  TYPING_START(userId, d) { return this.events.typing(userId, d) },
  // Where they stand.
  THREAD_UPDATE(userId, d) { return this.events.row(userId, d) },
  CHANNEL_UPDATE(userId, d) { return this.events.row(userId, d) },
  THREAD_DELETE(userId, d) { return this.events.gone(userId, d) },
  CHANNEL_DELETE(userId, d) { return this.events.gone(userId, d) },
}
