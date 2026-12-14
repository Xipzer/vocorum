// What an agent's runner holds back for a thread: messages sent to wait their turn ("queue") or
// to start a thread of their own ("fork"), what it queued itself, and when it sleeps. The hub
// runs none of it: each machine's bot reports its list per thread, and the hub keeps the last
// report, shows it to the thread's readers and passes their actions back to that bot alone.
//
// Nothing is offered that cannot be honoured: a send that asks for a delivery reaches only a
// thread whose bot said, on its current gateway connection, that it understands it (hello),
// and whose bot is reached through the hub and not through Discord. Otherwise it is refused,
// never turned into an interrupt. A list is vouched for only while the machine's bot is
// connected and has reported it since it connected; before that it is shown as of a time.
//
// Bot routes (machine credential): POST /hub/hello, PUT /hub/queues (all threads, at connect),
// PUT /hub/queues/<thread>. Wire shapes: docs/agent-queues.md.

import type http from 'node:http'
import { messageToAPI } from 'discord-digital-twin/src/serializers'
import { THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { discordAliases } from './config.ts'
import { JSON_LIMIT, readBody } from './http.ts'
import type { Hub } from './hub.ts'
import { botTokenKey } from './store.ts'
import { maskSecrets } from './workspace-board.ts'
import { JOB_CANCEL_FEATURE, JOBS_FEATURE } from './jobs.ts'
import { LOG_FEATURE, STATS_FEATURE } from './machine-live.ts'
import { TERMINAL_FEATURE } from './terminal.ts'
import { LIVE_FEATURE } from './live-runs.ts'
import { ACTIVITY_FEATURE } from './thread-activity.ts'
import { DELIVERY_FEATURE } from './inbox.ts'

export const FEATURE = 'delivery'
// A bot's own send with a nonce and enforce_nonce happens once (the twin's send-once.ts). A bot
// that sends again from an outbox asks for this word at each hello: a hub without it posts twice.
export const SEND_ONCE_FEATURE = 'send-once'
// A bot that asks is told which Discord ids are the hub owner (docs/mention-links.md).
export const MENTION_LINKS_FEATURE = 'mention-links-v1'
export const DELIVERIES = ['queue', 'fork'] as const
export type Delivery = (typeof DELIVERIES)[number]
export const isDelivery = (v: unknown): v is Delivery => typeof v === 'string' && (DELIVERIES as readonly string[]).includes(v)
export const OUTCOMES = ['delivered', 'removed', 'dropped'] as const
export type Outcome = (typeof OUTCOMES)[number]
export const FROM_KINDS = ['person', 'agent', 'routine', 'button'] as const
export const QUEUE_ACTIONS = ['remove', 'first', 'retry', 'merge'] as const
// What merge applies to: every queued message now, or the thread's own setting to do it by itself.
const MERGE_ITEMS = ['all', 'auto-on', 'auto-off'] as const
export type QueueAction = (typeof QUEUE_ACTIONS)[number]
// What the bot answers to an action: done; started (the item had begun, so nothing was done);
// gone (it was no longer in the list).
export const ACTION_RESULTS = ['done', 'started', 'gone'] as const
export const QUEUE_CAPS = { items: 50, parts: 200, id: 64, text: 160, name: 80, undelivered: 80, sleepReason: 300, left: 200, threads: 200 } as const
const SWEEP_LIMIT = 4 * JSON_LIMIT

export type QueueFrom = { kind: (typeof FROM_KINDS)[number]; name: string; userId?: string }
// A part of a merged item: one of the messages that went into it, in order.
export type QueuePart = { id: string; messageId?: string; from?: QueueFrom; text?: string; queuedAt: number }
export type QueueItem = { id: string; messageId?: string; from?: QueueFrom; text?: string; queuedAt: number; undelivered?: string; parts?: QueuePart[] }
export type Sleep = { until: number; reason: string }
type Row = { seq: number; items: QueueItem[]; total: number; sleep: Sleep | null; reportedAt: number; mergeAuto?: boolean }
type Hello = { features: Set<string>; at: number; key: string }
const JOB_CANCEL_HOOK = 'job-cancel-hook'
// One thread's report, read from a bot.
type Report = { seq: number; items: unknown[]; left: unknown[]; sleep: unknown; mergeAuto?: boolean }

const SNOWFLAKE = /^[1-9]\d{0,19}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const bad = (message: string): never => {
  throw new HttpError(400, message)
}
// Plain text from a bot, one line, masked like a board before it is cut, so a cut never leaves half a secret.
const shown = (v: unknown, max: number, name: string) => {
  if (typeof v !== 'string') return bad(`${name} must be text`)
  return [...maskSecrets(v.replace(/[\x00-\x1f\x7f]+/g, ' ').trim())].slice(0, max).join('')
}
const when = (v: unknown, name: string) => {
  const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isSafeInteger(ms) && ms > 0 ? ms : bad(`${name} must be a time (ISO 8601 or epoch milliseconds)`)
}
const itemId = (v: unknown, name = 'id') => (typeof v === 'string' && v.length > 0 && v.length <= QUEUE_CAPS.id && !/[\x00-\x1f\x7f]/.test(v) ? v : bad(`${name} must be 1 to ${QUEUE_CAPS.id} characters`))

export class AgentQueues {
  // thread -> machine (lower case) -> its last report.
  private rows = new Map<string, Map<string, Row>>()
  // machine (lower case) -> what its bot said on its current gateway connection.
  private hellos = new Map<string, Hello>()
  // A queue click on its way: `${thread}\0${customId}` -> the machine it goes to (interactionAudience).
  private clicks = new Map<string, string>()
  // Clicks waiting for the bot's answer, by the same key.
  private waiting = new Set<string>()
  private serials = new Map<string, Promise<unknown>>()
  private unobserve: (() => void) | null = null

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async init() {
    await this.db.execute(`CREATE TABLE IF NOT EXISTS agent_queues(thread TEXT NOT NULL, machine TEXT NOT NULL, seq INTEGER NOT NULL,
      items TEXT NOT NULL, total INTEGER NOT NULL, sleep TEXT, reported_at INTEGER NOT NULL, PRIMARY KEY(thread, machine))`)
    // merge_auto: whether the thread's queued messages are merged into one by themselves (the machine says).
    if (!(await this.db.execute('PRAGMA table_info(agent_queues)')).rows.some((r) => r['name'] === 'merge_auto')) await this.db.execute('ALTER TABLE agent_queues ADD COLUMN merge_auto INTEGER')
    for (const r of (await this.db.execute('SELECT * FROM agent_queues')).rows) {
      this.put(String(r['thread']), String(r['machine']), { seq: Number(r['seq']), items: JSON.parse(String(r['items'])) as QueueItem[], total: Number(r['total']), ...(r['merge_auto'] != null && { mergeAuto: Number(r['merge_auto']) === 1 }), sleep: r['sleep'] == null ? null : (JSON.parse(String(r['sleep'])) as Sleep), reportedAt: Number(r['reported_at']) })
    }
  }

  // After the twin: a hello lasts as long as the gateway connection it was said on.
  start() {
    this.unobserve = this.hub.twin.observeGatewayConnections(() => {
      const connected = this.hub.twin.connectedGatewayTokens()
      for (const [machine, hello] of this.hellos) if (!connected.has(hello.key)) this.forget(machine)
    })
  }

  stop() {
    this.unobserve?.()
    this.unobserve = null
    this.hellos.clear()
  }

  private put(thread: string, machine: string, row: Row) {
    let machines = this.rows.get(thread)
    if (!machines) this.rows.set(thread, (machines = new Map()))
    machines.set(machine, row)
  }

  private forget(machine: string) {
    // Its live runs end with the connection, said hello or not.
    this.hub.liveRuns.machineGone(machine)
    this.hub.sessions.activity.forget(machine)
    if (!this.hellos.delete(machine)) return
    this.changed(this.threadsOf(machine))
  }

  private threadsOf(machine: string) {
    const out = [...this.rows].flatMap(([thread, machines]) => (machines.has(machine) ? [thread] : []))
    for (const s of this.hub.sessions.list()) if (s.machine?.toLowerCase() === machine && !out.includes(s.id)) out.push(s.id)
    return out
  }

  // One thing at a time per key (a thread, or a machine's sweep).
  private serial<T>(key: string, job: () => Promise<T>): Promise<T> {
    const next = (this.serials.get(key) ?? Promise.resolve()).catch(() => {}).then(job)
    const settled = next.catch(() => {})
    this.serials.set(key, settled)
    void settled.then(() => this.serials.get(key) === settled && this.serials.delete(key))
    return next
  }

  // --- what the app is told

  /** The bot of this machine said this feature in its hello on its current connection. */
  hasFeature(machine: string | null | undefined, feature: string) {
    return Boolean(machine && this.hellos.get(machine.toLowerCase())?.features.has(feature))
  }

  jobCancelRequested(machine: string, id: string) {
    const hello = this.hellos.get(machine.toLowerCase())
    if (!hello?.features.has(JOB_CANCEL_HOOK) || !hello.features.has(JOB_CANCEL_FEATURE)) return
    if (this.hub.botTokens.get(hello.key)?.toLowerCase() !== machine.toLowerCase()) return
    this.hub.twin.sendToGatewayToken(hello.key, 'JOB_CANCEL_REQUESTED', { cancel_id: id })
  }

  /** The bot of this machine understands queued and forked sends on its current connection. */
  takes(machine: string | null | undefined) {
    return Boolean(machine && this.hellos.get(machine.toLowerCase())?.features.has(FEATURE))
  }

  private vouched(machine: string, row: Row) {
    const hello = this.hellos.get(machine)
    return Boolean(hello && row.reportedAt >= hello.at)
  }

  /** The one machine that reports a list for this thread on its current connection, if just one does. */
  reporter(thread: string) {
    const machines = [...(this.rows.get(thread)?.keys() ?? [])].filter((m) => this.hellos.has(m))
    return machines.length === 1 ? machines[0]! : null
  }

  /** A session summary's part: whether the choice is offered, and while vouched for, the count and the sleep. */
  summary(thread: string, machine: string | null, viaDiscord: boolean): { sendChoice?: true; queued?: number; sleep?: Sleep } {
    if (!machine) return {}
    const m = machine.toLowerCase()
    const row = this.rows.get(thread)?.get(m)
    const vouched = row && this.vouched(m, row)
    return {
      ...(!viaDiscord && this.takes(m) && { sendChoice: true as const }),
      ...(vouched && row.total > 0 && { queued: row.total }),
      ...(vouched && row.sleep && row.sleep.until > Date.now() && { sleep: row.sleep }),
    }
  }

  /** The thread's list as the machine running its session last reported it. */
  read(thread: string) {
    const machine = this.hub.sessions.summaryOf(thread)?.machine?.toLowerCase() ?? null
    const row = machine ? this.rows.get(thread)?.get(machine) : undefined
    return {
      channel_id: thread,
      machine: this.hub.sessions.summaryOf(thread)?.machine ?? null,
      items: row?.items ?? [],
      total: row?.total ?? 0,
      sleep: row?.sleep ?? null,
      // Whether its queued messages merge by themselves; null when the machine has not said.
      merge_auto: row?.mergeAuto ?? null,
      reportedAt: row?.reportedAt ?? null,
      vouched: Boolean(machine && row && this.vouched(machine, row)),
      // Why not: its bot is not connected (offline), or connected and not reported since (restarted).
      ...(machine && row && !this.vouched(machine, row) && { why: this.hellos.has(machine) ? ('restarted' as const) : ('offline' as const) }),
    }
  }

  // Readers of the threads get their lists; the summaries' fields follow.
  private changed(threads: Iterable<string>) {
    const ids = [...new Set(threads)]
    for (const id of ids) this.hub.events.send('THREAD_QUEUE', this.read(id), { channelId: id })
    this.hub.sessions.queueChanged(ids)
  }

  /** May a person's send in this thread ask for a delivery now: what the summary offers. */
  async offered(thread: string) {
    if (!this.hub.sessions.summaryOf(thread)) await this.hub.sessions.recompute(thread)
    return this.hub.sessions.summaryOf(thread)?.sendChoice === true
  }

  // --- the bot's side

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const m = machine.toLowerCase()
    if (pathname === '/hub/hello' && req.method === 'POST') return this.hello(m, req)
    if (pathname === '/hub/activity' && req.method === 'PUT') {
      const body = await json(req, JSON_LIMIT)
      const hello = this.hellos.get(m)
      if (!hello?.features.has(ACTIVITY_FEATURE) || !this.hub.twin.connectedGatewayTokens().has(hello.key)) throw new HttpError(409, 'Connect and announce activity first')
      return this.hub.sessions.activity.report(m, body)
    }
    if (pathname === '/hub/queues' && req.method === 'PUT') {
      const body = await json(req, SWEEP_LIMIT)
      if (!Array.isArray(body['threads']) || body['threads'].length > QUEUE_CAPS.threads) bad(`threads must be a list of at most ${QUEUE_CAPS.threads}`)
      return this.serial(`machine\0${m}`, () => this.sweep(m, body['threads'] as unknown[]))
    }
    const thread = /^\/hub\/queues\/(\d{1,20})$/.exec(pathname)?.[1]
    if (thread && req.method === 'PUT') {
      const body = await json(req, JSON_LIMIT)
      await this.thread(m, thread)
      const changed = await this.serial(thread, () => this.report(m, thread, reportOf(body)))
      this.changed([thread])
      return changed
    }
    throw new HttpError(404, 'Not found')
  }

  private async hello(machine: string, req: http.IncomingMessage) {
    const body = await json(req, JSON_LIMIT)
    const features = Array.isArray(body['features']) ? body['features'].filter((f): f is string => typeof f === 'string').slice(0, 20) : bad('features must be a list')
    const key = botTokenKey((req.headers.authorization ?? '').replace(/^Bot\s+/i, ''))
    // Said on a connection: a bot with none has nothing to hold it to.
    if (!this.hub.twin.connectedGatewayTokens().has(key)) throw new HttpError(409, 'Connect to the gateway first')
    // Said again on the same connection: what was reported since the first still counts.
    const before = this.hellos.get(machine)
    this.hellos.set(machine, { features: new Set(features), at: before?.key === key ? before.at : Date.now(), key })
    this.changed(this.threadsOf(machine))
    this.hub.machineLive.helloed(machine)
    this.hub.events.send('TERMINAL_UPDATE', { machine: machine.toLowerCase() }, { hubOwner: true })
    // What the machine's bot still owes an answer for is given to this connection now.
    await this.hub.inbox.hello(machine, key, features)
    // limits.message: the longest message text the hub takes from a bot (null: no limit), so a
    // reply goes whole instead of in Discord-sized pieces.
    const activityEpoch = features.includes(ACTIVITY_FEATURE) ? this.hub.sessions.activity.hello(machine) : undefined
    if (!activityEpoch) this.hub.sessions.activity.forget(machine, true)
    const mentionLinks = features.includes(MENTION_LINKS_FEATURE) ? await this.mentionLinks() : undefined
    return { features: [FEATURE, LIVE_FEATURE, JOBS_FEATURE, JOB_CANCEL_FEATURE, ...(features.includes(JOB_CANCEL_FEATURE) ? [JOB_CANCEL_HOOK] : []), TERMINAL_FEATURE, STATS_FEATURE, LOG_FEATURE, ACTIVITY_FEATURE, SEND_ONCE_FEATURE, DELIVERY_FEATURE, MENTION_LINKS_FEATURE].filter((f) => features.includes(f)), limits: { message: null }, activityEpoch, ...(mentionLinks && { mentionLinks }) }
  }

  // The owner's Discord ids, each with the hub user it stands for and that user's name now.
  private async mentionLinks() {
    const aliases = discordAliases(this.hub.options.config)
    const ids = [...new Set(aliases.map((a) => a.hubId))]
    const users = ids.length ? await this.hub.twin.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true } }) : []
    const names = new Map(users.map((u) => [u.id, u.username]))
    return aliases.flatMap((a) => (names.has(a.hubId) ? [{ hubId: a.hubId, discordId: a.discordId, name: names.get(a.hubId)! }] : []))
  }

  // A thread of the hub in one of the machine's servers.
  private async thread(machine: string, id: string) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { type: true, guildId: true } })
    if (!channel || !THREAD_TYPES.has(channel.type) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    return channel.guildId
  }

  // Every thread with a queue or a sleep, at connect. The machine's other lists are empty from now.
  private async sweep(machine: string, threads: unknown[]) {
    // What each thread of the machine had said when the sweep arrived. The sweep is the truth as
    // of then: a thread that says something while the sweep is being taken is newer than it.
    const before = new Map<string, Row>()
    for (const [thread, machines] of this.rows) {
      const row = machines.get(machine)
      if (row) before.set(thread, row)
    }
    const seen = new Set<string>()
    const refused: Array<{ thread: string; status: number; message: string }> = []
    for (const entry of threads) {
      const id = isObj(entry) && typeof entry['thread'] === 'string' && SNOWFLAKE.test(entry['thread']) ? entry['thread'] : bad('each entry needs a thread id')
      if (seen.has(id)) bad('a thread is listed twice')
      seen.add(id)
      try {
        await this.thread(machine, id)
        await this.serial(id, () => this.report(machine, id, reportOf(entry as Record<string, unknown>)))
      } catch (error) {
        if (!(error instanceof HttpError)) throw error
        refused.push({ thread: id, status: error.status, message: error.message })
      }
    }
    const now = Date.now()
    const emptied: string[] = []
    for (const [thread, row] of before) {
      if (seen.has(thread)) continue
      const done = await this.serial(thread, async () => {
        if (this.rows.get(thread)?.get(machine) !== row) return false
        const empty: Row = { seq: row.seq, items: [], total: 0, sleep: null, reportedAt: now }
        await this.store(thread, machine, empty)
        return true
      })
      if (done) emptied.push(thread)
    }
    this.changed([...seen, ...emptied])
    return { threads: seen.size - refused.length, emptied: emptied.length, refused }
  }

  private async report(machine: string, thread: string, report: Report) {
    const before = this.rows.get(thread)?.get(machine)
    if (before && report.seq <= before.seq) throw new HttpError(409, `seq must be above ${before.seq}`)
    const prisma = this.hub.twin.prisma
    const raw = report.items.map((v) => (isObj(v) ? v : bad('items must be objects')))
    // A merged item's parts, as kept: the first of each item (at most as many as items), and at most
    // QUEUE_CAPS.parts in the whole list, in order. Every part is read from the hub's messages, stored
    // and sent to every reader, so a runaway report is cut here, before anything is looked up.
    const partsOf = new Map<Record<string, unknown>, Record<string, unknown>[]>()
    let room: number = QUEUE_CAPS.parts
    for (const v of raw.slice(0, QUEUE_CAPS.items)) {
      if (v['parts'] === undefined) continue
      if (!Array.isArray(v['parts'])) bad('parts must be a list')
      const kept = (v['parts'] as unknown[]).slice(0, Math.min(QUEUE_CAPS.items, room)).map((p) => (isObj(p) ? p : bad('parts must hold objects')))
      room -= kept.length
      partsOf.set(v, kept)
    }
    // The messages named by items, and by the kept parts of a merged item.
    const messageIdsOf = (v: Record<string, unknown>) => [v, ...(partsOf.get(v) ?? [])].flatMap((x) => (typeof x['messageId'] === 'string' && SNOWFLAKE.test(x['messageId']) ? [x['messageId']] : []))
    const named = [...new Set(raw.flatMap(messageIdsOf))]
    const found = named.length ? await prisma.message.findMany({ where: { channelId: thread, id: { in: named } }, select: { id: true, content: true, authorId: true } }) : []
    const authors = new Map(found.length ? (await prisma.user.findMany({ where: { id: { in: [...new Set(found.map((r) => r.authorId))] } }, select: { id: true, username: true, globalName: true, bot: true } })).map((u) => [u.id, u]) : [])
    const inThread = new Map(found.map((r) => [r.id, r]))
    const ids = new Set<string>()
    // An item, or a part of a merged one: a hub message speaks for itself (its author and text come
    // from it, never from the bot), riding on the entry so the list reads right even when the device
    // has not loaded that message; otherwise the bot's `from` and `text`.
    const entry = (v: Record<string, unknown>, what: string): QueuePart => {
      const messageId = v['messageId'] === undefined ? undefined : typeof v['messageId'] === 'string' && SNOWFLAKE.test(v['messageId']) ? v['messageId'] : bad(`${what}messageId must be a message id`)
      const out: QueuePart = { id: itemId(v['id']), queuedAt: when(v['queuedAt'], `${what}queuedAt`) }
      const linked = messageId ? inThread.get(messageId) : undefined
      if (linked) {
        out.messageId = linked.id
        const author = authors.get(linked.authorId)
        if (author) out.from = { kind: author.bot ? 'agent' : 'person', name: shown(author.globalName || author.username, QUEUE_CAPS.name, 'from.name'), ...(!author.bot && { userId: author.id }) }
        out.text = shown(linked.content, QUEUE_CAPS.text, `${what}text`)
      } else if (!messageId) {
        if (v['from'] !== undefined) out.from = fromOf(v['from'])
        if (v['text'] !== undefined) out.text = shown(v['text'], QUEUE_CAPS.text, `${what}text`)
      }
      return out
    }
    const items = raw.slice(0, QUEUE_CAPS.items).map((v): QueueItem => {
      const item: QueueItem = entry(v, '')
      if (ids.has(item.id)) bad('item ids must differ')
      ids.add(item.id)
      if (v['undelivered'] !== undefined && v['undelivered'] !== null) item.undelivered = shown(v['undelivered'], QUEUE_CAPS.undelivered, 'undelivered')
      // A merged item: the messages that went into it, in order. Their ids differ within the item,
      // as items' do in the list.
      const kept = partsOf.get(v)
      if (kept) {
        item.parts = kept.map((p) => entry(p, 'parts.'))
        if (new Set(item.parts.map((p) => p.id)).size !== item.parts.length) bad('part ids must differ')
      }
      return item
    })
    // Ids beyond the cap still count, and must still differ.
    for (const v of raw.slice(QUEUE_CAPS.items)) {
      const id = itemId(v['id'])
      if (ids.has(id)) bad('item ids must differ')
      ids.add(id)
    }
    const sleep = report.sleep === undefined || report.sleep === null ? null : isObj(report.sleep) ? { until: when(report.sleep['until'], 'sleep.until'), reason: shown(report.sleep['reason'] ?? '', QUEUE_CAPS.sleepReason, 'sleep.reason') } : bad('sleep must be an object')
    const left = report.left.slice(0, QUEUE_CAPS.left).map((v) => {
      if (!isObj(v)) return bad('left must hold objects')
      const outcome = OUTCOMES.find((o) => o === v['outcome']) ?? bad(`outcome must be one of ${OUTCOMES.join(', ')}`)
      const fork = v['thread'] === undefined ? undefined : typeof v['thread'] === 'string' && SNOWFLAKE.test(v['thread']) ? v['thread'] : bad('thread must be a thread id')
      const messageId = v['messageId'] === undefined ? undefined : typeof v['messageId'] === 'string' && SNOWFLAKE.test(v['messageId']) ? v['messageId'] : bad('messageId must be a message id')
      // Delivered as a part of a merged item: which one.
      const mergedInto = v['mergedInto'] === undefined ? undefined : outcome === 'delivered' ? itemId(v['mergedInto']) : bad('mergedInto only goes with delivered')
      return { id: itemId(v['id']), messageId, outcome, fork, mergedInto }
    })
    // How each left: kept on its message, the one the bot listed it with or the one it names. Only
    // the machine running the session speaks for its messages.
    const runs = this.hub.sessions.summaryOf(thread)?.machine?.toLowerCase() === machine
    for (const l of runs ? left : []) {
      const messageId = before?.items.find((i) => i.id === l.id)?.messageId ?? l.messageId
      if (messageId) await this.outcome(thread, messageId, l.outcome, l.outcome === 'delivered' ? l.fork : undefined, l.mergedInto)
    }
    const row: Row = { seq: report.seq, items, total: raw.length, sleep, reportedAt: Date.now(), ...(report.mergeAuto !== undefined && { mergeAuto: report.mergeAuto }) }
    await this.store(thread, machine, row)
    return { stored: items.length, total: raw.length }
  }

  private async store(thread: string, machine: string, row: Row) {
    await this.db.execute({
      sql: `INSERT INTO agent_queues(thread, machine, seq, items, total, sleep, reported_at, merge_auto) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread, machine) DO UPDATE SET seq = excluded.seq, items = excluded.items, total = excluded.total, sleep = excluded.sleep, reported_at = excluded.reported_at, merge_auto = excluded.merge_auto`,
      args: [thread, machine, row.seq, JSON.stringify(row.items), row.total, row.sleep ? JSON.stringify(row.sleep) : null, row.reportedAt, row.mergeAuto === undefined ? null : row.mergeAuto ? 1 : 0],
    })
    this.put(thread, machine, row)
  }

  // On the message, only one a person sent with a delivery in this thread. A fork's thread only
  // when it is a thread of the same server. Readers are told; bots are not (to them it is no edit).
  private async outcome(thread: string, messageId: string, outcome: Outcome, fork?: string, mergedInto?: string) {
    const prisma = this.hub.twin.prisma
    const row = await prisma.message.findUnique({ where: { id: messageId } })
    if (!row || row.channelId !== thread) return
    const extra = row.extra ? (JSON.parse(row.extra) as Record<string, unknown>) : {}
    if (!isDelivery(extra['delivery'])) return
    const channel = await prisma.channel.findUnique({ where: { id: thread }, select: { guildId: true } })
    const forked = fork && extra['delivery'] === 'fork' ? await prisma.channel.findUnique({ where: { id: fork }, select: { type: true, guildId: true } }) : null
    const next = { ...extra, delivery_outcome: outcome, ...(forked && THREAD_TYPES.has(forked.type) && forked.guildId === channel?.guildId && { fork_thread: fork }), ...(mergedInto && { delivery_merged: true }) }
    if (JSON.stringify(next) === JSON.stringify(extra)) return
    const saved = await prisma.message.update({ where: { id: messageId }, data: { extra: JSON.stringify(next) } })
    // The whole message: a reader replaces what it holds with it.
    const guildId = channel?.guildId ?? undefined
    const [author, member] = await Promise.all([prisma.user.findUnique({ where: { id: saved.authorId } }), guildId ? prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: saved.authorId } }, include: { user: true } }) : null])
    if (author) this.hub.events.send('MESSAGE_UPDATE', { ...messageToAPI(saved, author, guildId, member ?? undefined), guild_id: guildId }, { channelId: thread })
    // A queued message delivered now starts a turn in the thread's state (sessions.ts deriveState).
    void this.hub.sessions.recompute(thread)
  }

  // --- actions: a click to the machine's bot alone

  /** The machine a queue click goes to, once (twin: interactionAudience). */
  clickAudience(thread: string, customId: string | undefined) {
    if (!customId?.startsWith('queue:')) return undefined
    const key = `${thread}\0${customId}`
    const machine = this.clicks.get(key)
    this.clicks.delete(key)
    return machine
  }

  /** Checks an action and returns what to click: the custom id, the machine, and a message of the hub bot's in the thread. */
  async click(thread: string, body: Record<string, unknown>) {
    const action = QUEUE_ACTIONS.find((a) => a === body['action']) ?? bad(`action must be one of ${QUEUE_ACTIONS.join(', ')}`)
    const id = action === 'merge' ? (MERGE_ITEMS.find((m) => m === body['item']) ?? bad(`a merge is for item ${MERGE_ITEMS.join(', ')}`)) : itemId(body['item'], 'item')
    const machine = this.hub.sessions.summaryOf(thread)?.machine?.toLowerCase()
    const row = machine ? this.rows.get(thread)?.get(machine) : undefined
    if (!machine || !row || !this.vouched(machine, row)) throw new QueueRefused(409, 'The list is not current: its machine is offline or has not reported since it connected', 'not-current')
    if (action !== 'merge' && !row.items.some((i) => i.id === id)) throw new QueueRefused(404, 'No such item in the list', 'gone')
    const customId = `queue:${action}:${id}`
    const key = `${thread}\0${customId}`
    // Merge and reorder depend on the whole list. Reserve before the first
    // lookup, including when another device asks for a different action.
    if (this.waiting.has(thread)) throw new QueueRefused(409, 'Waiting for the agent', 'waiting')
    this.waiting.add(thread)
    const connection = this.hellos.get(machine)
    const done = () => this.waiting.delete(thread)
    try {
      // A component click needs a message; the newest of the hub bot's in the thread that carries no board.
      const recent = await this.hub.twin.prisma.message.findMany({ where: { channelId: thread, authorId: this.hub.options.config.botUserId }, orderBy: { id: 'desc' }, take: 20, select: { id: true } })
      const carriers = await this.hub.boards.carriers(recent.map((r) => r.id))
      const target = recent.find((r) => !carriers.has(r.id))
      if (!target) throw new QueueRefused(409, 'The agent has no message in this thread', 'not-current')
      return {
        customId,
        machine,
        messageId: target.id,
        arm: () => {
          if (this.rows.get(thread)?.get(machine) !== row || this.hellos.get(machine) !== connection || !this.vouched(machine, row) || this.hub.sessions.summaryOf(thread)?.machine?.toLowerCase() !== machine) {
            throw new QueueRefused(409, 'The list changed. Check it and try again.', 'not-current')
          }
          this.clicks.set(key, machine)
        },
        disarm: () => this.clicks.delete(key),
        done,
      }
    } catch (error) {
      done()
      throw error
    }
  }

  /** The tokens a machine's bot is connected with. */
  tokensOf(machine: string, active: ReadonlyMap<string, string>) {
    return new Set([...active].flatMap(([key, m]) => (m.toLowerCase() === machine ? [key] : [])))
  }
}

// An action the hub refuses, with a reason the app reads.
export class QueueRefused extends HttpError {
  constructor(status: number, message: string, readonly reason: 'not-current' | 'gone' | 'waiting') {
    super(status, message)
  }
}

async function json(req: http.IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  let value: unknown
  try {
    value = JSON.parse((await readBody(req, limit)).toString('utf8'))
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'Invalid JSON')
  }
  return isObj(value) ? value : bad('Expected a JSON object')
}

function reportOf(body: Record<string, unknown>): Report {
  const seq = body['seq']
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) bad('seq must be a positive integer that grows with every report')
  const items = body['items'] ?? []
  const left = body['left'] ?? []
  if (!Array.isArray(items) || !Array.isArray(left)) bad('items and left must be lists')
  const mergeAuto: unknown = body['merge_auto']
  if (mergeAuto !== undefined && typeof mergeAuto !== 'boolean') bad('merge_auto must be true or false')
  return { seq: seq as number, items: items as unknown[], left: left as unknown[], sleep: body['sleep'], ...(typeof mergeAuto === 'boolean' && { mergeAuto }) }
}

function fromOf(v: unknown): QueueFrom {
  if (!isObj(v)) return bad('from must be an object')
  const kind = FROM_KINDS.find((k) => k === v['kind']) ?? bad(`from.kind must be one of ${FROM_KINDS.join(', ')}`)
  const userId = kind === 'person' && typeof v['userId'] === 'string' && SNOWFLAKE.test(v['userId']) ? v['userId'] : undefined
  return { kind, name: shown(v['name'] ?? '', QUEUE_CAPS.name, 'from.name'), ...(userId && { userId }) }
}
