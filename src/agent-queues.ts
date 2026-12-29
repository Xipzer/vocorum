// What an agent's runner holds back for a thread: messages sent to wait their turn ("queue"), to
// start a thread of their own ("fork") or to be read after the current step ("add"), what it queued
// itself, and when it sleeps. The hub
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

import { createHash, randomUUID } from 'node:crypto'
import type http from 'node:http'
import { THREAD_TYPES } from './access.ts'
import { withoutLines, writerIn, type Source, type Writer } from './writers.ts'
import { HttpError } from './auth.ts'
import { discordAliases } from './config.ts'
import { JSON_LIMIT, readBody } from './http.ts'
import type { Hub } from './hub.ts'
import { botTokenKey } from './store.ts'
import { maskSecrets } from './mask-secrets.ts'
import { JOB_CANCEL_FEATURE, JOBS_FEATURE } from './jobs.ts'
import { LOG_FEATURE, STATS_FEATURE } from './machine-live.ts'
import { JOBS_OF_FRIENDS } from './connect-jobs.ts'
import { ROOMS_FEATURE } from './rooms.ts'
import { LENT_FEATURE } from './passes.ts'
import { SECRET_ASK_FEATURE } from './secret-asks.ts'
import { ASKS_FEATURE } from './asks.ts'
import { BACKGROUND_FEATURE } from './thread-background.ts'
import { SOON_FEATURE } from './agent-soon.ts'
import { STEPS_FEATURE } from './thread-steps.ts'
import { OWN_LIMIT_FEATURE, PLAN_ACCOUNT_FEATURE } from './plan-usage.ts'
import { SIGN_IN_ALL_FEATURE, SIGN_IN_FEATURE } from './sign-ins.ts'
import { TERMINAL_FEATURE } from './terminal.ts'
import { LIVE_FEATURE } from './live-runs.ts'
import { ACTIVITY_FEATURE, AGENT_NOW_FEATURE } from './thread-activity.ts'
import { DELIVERY_FEATURE, RELAY_FEATURE } from './inbox.ts'
import { MAY_FEATURE, QUESTIONS_FEATURE } from './questions.ts'

export const FEATURE = 'delivery'
// A bot that can hand its agent a message without stopping it; a hub that can join messages (client-api.ts joined).
export const ADD_FEATURE = 'delivery-add'
const QUEUE_EPOCH = 'queue-epoch-v1'
const QUEUE_ORDER = 'queue-order-v1'
// A bot's own send with a nonce and enforce_nonce happens once (the twin's send-once.ts). A bot
// that sends again from an outbox asks for this word at each hello: a hub without it posts twice.
export const SEND_ONCE_FEATURE = 'send-once'
// A bot that asks is told which Discord ids are the hub owner (docs/mention-links.md).
export const MENTION_LINKS_FEATURE = 'mention-links-v1'
export const DELIVERIES = ['queue', 'fork', 'add'] as const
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

// `writer`: another agent than the thread's own, as with a message (writers.ts).
export type QueueFrom = { kind: (typeof FROM_KINDS)[number]; name: string; userId?: string; writer?: Writer }
// A part of a merged item: one of the messages that went into it, in order.
export type QueuePart = { id: string; messageId?: string; from?: QueueFrom; text?: string; queuedAt: number }
export type QueueItem = { id: string; messageId?: string; from?: QueueFrom; text?: string; queuedAt: number; undelivered?: string; parts?: QueuePart[]; add?: true }
export type Sleep = { until: number; reason: string }
type Row = { seq: number; items: QueueItem[]; total: number; sleep: Sleep | null; reportedAt: number; mergeAuto?: boolean; connection?: symbol; revision?: string; mergeSource?: string }
type Publication = { order: number; digest: string; answer?: unknown }
type Hello = { features: Set<string>; system?: string; connection: symbol; key: string; queueEpoch?: string; lane?: { latest?: Publication } }
const JOB_CANCEL_HOOK = 'job-cancel-hook'
// How far behind "last seen" may be after a hub that ended without a word.
const NOTE_MS = 5 * 60_000
// A line that is taken up again is back within this.
const BLINK_MS = 1_500
const SPOKEN_MS = 10_000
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

// Re-announcing a list after a restart does not make another edit safe. Removal
// follows its item, first follows whether it is at the front, merge the whole
// ordered source (including the entries beyond the display cap).
function editSources(row: Row, overflow: string[] = []): Record<string, string> {
  const sources: Record<string, string> = {}
  if (row.mergeSource) sources['queue:merge:all'] = row.mergeSource
  row.items.forEach((item, index) => {
    const source = `${item.queuedAt}:${item.messageId ?? ''}`
    sources[`queue:remove:${item.id}`] = source
    sources[`queue:first:${item.id}`] = `${source}:${index === 0}`
  })
  // Unseen entries are never actionable. Retain their receipts until the
  // target leaves or its generation is visible for comparison again.
  for (const id of overflow) {
    sources[`queue:remove:${id}`] = '*'
    sources[`queue:first:${id}`] = '*'
  }
  return sources
}

export function queueAnswer(data: unknown) {
  const said = (data as { outcome?: unknown } | null)?.outcome
  return ACTION_RESULTS.find(r => r === said) ?? 'done'
}

export class AgentQueues {
  // thread -> machine (lower case) -> its last report.
  private rows = new Map<string, Map<string, Row>>()
  // machine (lower case) -> what its bot said on its current gateway connection.
  private hellos = new Map<string, Hello>()
  // The computer each machine's bot runs on, as its hello says (machineNodes), and when each machine was heard last. Kept
  // on disk too: of one that is away nothing says it again after a restart.
  private nodes = new Map<string, Omit<MachineNode, 'machine' | 'last_seen'> & { at: string }>()
  private last = new Map<string, number>()
  private noting: NodeJS.Timeout | null = null
  private telling: NodeJS.Timeout | undefined
  // Machine (lower case) -> what its bot had said to the hub before this one, and the threads whose list it vouched for
  // (carried.ts). Drawn as it was until it says it again; no feature is used and no action taken by it.
  private drawn = new Map<string, { features: Set<string>; threads: Set<string> }>()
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
    await this.db.execute(`CREATE TABLE IF NOT EXISTS agent_queue_edits(thread TEXT NOT NULL, machine TEXT NOT NULL,
      custom_id TEXT NOT NULL, source TEXT NOT NULL, interaction TEXT NOT NULL UNIQUE, result TEXT, PRIMARY KEY(thread, machine, custom_id))`)
    await this.db.execute(`CREATE TABLE IF NOT EXISTS agent_queues(thread TEXT NOT NULL, machine TEXT NOT NULL, seq INTEGER NOT NULL,
      items TEXT NOT NULL, total INTEGER NOT NULL, sleep TEXT, reported_at INTEGER NOT NULL, PRIMARY KEY(thread, machine))`)
    // merge_auto: whether the thread's queued messages are merged into one by themselves (the machine says).
    if (!(await this.db.execute('PRAGMA table_info(agent_queues)')).rows.some((r) => r['name'] === 'merge_auto')) await this.db.execute('ALTER TABLE agent_queues ADD COLUMN merge_auto INTEGER')
    await this.db.execute('CREATE TABLE IF NOT EXISTS machines_heard(machine TEXT PRIMARY KEY, node TEXT, at INTEGER NOT NULL)')
    for (const r of (await this.db.execute('SELECT machine, node, at FROM machines_heard')).rows) {
      const [machine, at] = [String(r['machine']), Number(r['at'])], node = r['node'] == null ? null : nodeOf(JSON.parse(String(r['node'])))
      this.last.set(machine, at)
      if (node) this.nodes.set(machine, { ...node, at: new Date(at).toISOString() })
    }
    for (const r of (await this.db.execute('SELECT * FROM agent_queues')).rows) {
      this.put(String(r['thread']), String(r['machine']), { seq: Number(r['seq']), items: JSON.parse(String(r['items'])) as QueueItem[], total: Number(r['total']), ...(r['merge_auto'] != null && { mergeAuto: Number(r['merge_auto']) === 1 }), sleep: r['sleep'] == null ? null : (JSON.parse(String(r['sleep'])) as Sleep), reportedAt: Number(r['reported_at']) })
    }
  }

  // The twin owns the callback. Resolve only interrupted hand-offs before the
  // listener opens. Never manufacture another interaction during recovery.
  async start() {
    for (const r of (await this.db.execute('SELECT interaction FROM agent_queue_edits WHERE result IS NULL')).rows) {
      await this.resolveEdit(String(r['interaction']))
    }
    this.unobserve = this.hub.twin.observeGatewayConnections(() => {
      const connected = this.hub.twin.connectedGatewayTokens()
      for (const [machine, hello] of this.hellos) if (!connected.has(hello.key)) this.forget(machine)
      this.hub.computerStates.changed()
      // The lists of computers say it with the lists of people. One that is back within a moment was never away.
      clearTimeout(this.telling)
      this.telling = setTimeout(() => this.hub.sessions.checkMachines(), BLINK_MS).unref()
    })
    // For a hub that ends without a word, with its computer.
    this.noting = setInterval(() => void this.noteHeard().catch((error) => console.error('[machines]', error)), NOTE_MS)
    this.noting.unref()
  }

  stop() {
    clearTimeout(this.telling)
    this.unobserve?.()
    this.unobserve = null
    if (this.noting) clearInterval(this.noting)
    this.noting = null
    this.hellos.clear()
    this.drawn.clear()
    this.heard()
  }

  /** Of every agent connected now, that it was heard now. A hub that starts again finds some of them gone. */
  async noteHeard() {
    const now = [...this.hellos.keys()], at = Date.now()
    for (const machine of now) this.last.set(machine, at)
    if (now.length) await this.db.execute({ sql: 'UPDATE machines_heard SET at = ? WHERE machine IN (SELECT value FROM json_each(?))', args: [at, JSON.stringify(now)] })
  }

  /** The computers there are: of one that was removed nothing is kept, and another may take its name. */
  async keepOnly(machines: string[]) {
    const known = new Set(machines.map((machine) => machine.toLowerCase())), over = [...this.last.keys()].filter((machine) => !known.has(machine))
    for (const machine of over) (this.last.delete(machine), this.nodes.delete(machine))
    if (over.length) await this.db.execute({ sql: 'DELETE FROM machines_heard WHERE machine IN (SELECT value FROM json_each(?))', args: [JSON.stringify(over)] })
  }

  leave() {
    const nodes = [...this.nodes]
    return { nodes, machines: [...this.hellos].map(([machine, hello]) => ({ machine, features: [...hello.features], threads: [...this.rows].flatMap(([thread, rows]) => { const row = rows.get(machine); return row && this.vouched(machine, row) ? [thread] : [] }) })) }
  }
  hold({ nodes, machines }: ReturnType<AgentQueues['leave']>) {
    for (const [machine, node] of nodes) this.nodes.set(machine, node)
    for (const { machine, features, threads } of machines) this.drawn.set(machine, { features: new Set(features), threads: new Set(threads) })
  }
  /** Who has not spoken by now is as he is. */
  over() {
    const threads = [...this.drawn.keys()].flatMap((machine) => this.threadsOf(machine))
    this.drawn.clear()
    this.heard()
    if (threads.length) this.changed(threads)
  }
  private listening = new Set<() => void>()
  private heard() {
    for (const look of [...this.listening]) look()
  }
  // An action offered while its bot is on its way back waits for the bot, and is then judged by what it says.
  private spoken(machine: string | null | undefined, has: (machine: string) => boolean): Promise<void> {
    const m = machine?.toLowerCase()
    return new Promise((done) => {
      const end = () => { clearTimeout(timer); this.listening.delete(look); done() }
      const look = () => { if (!m || !this.drawn.has(m) || has(m)) end() }
      const timer = setTimeout(end, SPOKEN_MS)
      this.listening.add(look)
      look()
    })
  }
  /** Before a machine is asked something: right after a restart its bot is on its way back, and is asked once it has said hello. */
  back(machine: string | null | undefined) {
    return this.spoken(machine, (m) => this.hellos.has(m))
  }
  // Shown as offered: what its bot said on this connection, or before the restart until it has.
  shows(machine: string, feature: string) {
    const hello = this.hellos.get(machine)
    return (hello ? hello.features : this.drawn.get(machine)?.features)?.has(feature) ?? false
  }
  /** Every machine that is shown with this feature. */
  showing(feature: string) {
    return [...new Set([...this.hellos.keys(), ...this.drawn.keys()])].filter((m) => this.shows(m, feature))
  }
  private stands(machine: string, thread: string, row: Row) {
    return this.vouched(machine, row) || (this.drawn.get(machine)?.threads.has(thread) ?? false)
  }

  private put(thread: string, machine: string, row: Row) {
    let machines = this.rows.get(thread)
    if (!machines) this.rows.set(thread, (machines = new Map()))
    machines.set(machine, row)
  }

  private forget(machine: string) {
    // Its live runs end with the connection, said hello or not.
    this.hub.liveRuns.machineGone(machine)
    this.hub.sessions.activity.cut(machine)
    if (!this.hellos.delete(machine)) return
    void this.heardNow(machine).catch((error) => console.error('[machines]', error))
    this.changed(this.threadsOf(machine))
  }

  private async heardNow(machine: string, node = this.nodes.get(machine)) {
    const at = Date.now()
    this.last.set(machine, at)
    if (node) this.nodes.set(machine, { ...node, at: new Date(at).toISOString() })
    const said = node && { hostname: node.hostname, tailnet: { host_name: node.tailnet_host, dns_name: node.tailnet_dns } }
    await this.db.execute({ sql: 'INSERT INTO machines_heard(machine, node, at) VALUES (?, ?, ?) ON CONFLICT(machine) DO UPDATE SET node = excluded.node, at = excluded.at', args: [machine, said ? JSON.stringify(said) : null, at] })
  }

  /** When this machine's agent was heard last, in milliseconds; null: never. */
  lastHeard(machine: string): number | null {
    return this.last.get(machine.toLowerCase()) ?? null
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
  hasFeature(machine: string | null | undefined, feature: string, key?: string) {
    const hello = machine ? this.hellos.get(machine.toLowerCase()) : undefined
    return Boolean(hello?.features.has(feature) && (key === undefined || hello.key === key))
  }

  /** The machines whose bots said this feature on their current connections. */
  saying(feature: string) {
    return [...this.hellos].flatMap(([machine, hello]) => (hello.features.has(feature) ? [machine] : []))
  }

  /** The bot of this machine is connected (said hello on its current connection). */
  connected(machine: string) {
    return this.hellos.has(machine.toLowerCase())
  }

  /** The system its bot runs on, as Node names it. An older bot does not say. */
  system(machine: string) {
    return this.hellos.get(machine.toLowerCase())?.system
  }

  /** Sends a gateway event to the bots that said `feature` (one machine's, or every machine's). How many got it. */
  dispatch(machine: string | null, t: string, d: Record<string, unknown>, feature: string, key?: string) {
    let sent = 0
    for (const [token, m] of this.hub.botTokens) {
      if (key !== undefined && token !== key) continue
      const name = m.toLowerCase()
      if (machine && name !== machine.toLowerCase()) continue
      if (!this.hasFeature(name, feature, key)) continue
      sent += this.hub.twin.sendToGatewayToken(token, t, d)
    }
    return sent
  }

  jobCancelRequested(machine: string, id: string) {
    const hello = this.hellos.get(machine.toLowerCase())
    if (!hello?.features.has(JOB_CANCEL_HOOK) || !hello.features.has(JOB_CANCEL_FEATURE)) return
    if (this.hub.botTokens.get(hello.key)?.toLowerCase() !== machine.toLowerCase()) return
    this.hub.twin.sendToGatewayToken(hello.key, 'JOB_CANCEL_REQUESTED', { cancel_id: id })
  }

  /** The bot of this machine understands queued and forked sends on its current connection. */
  takes(machine: string | null | undefined) {
    return this.hasFeature(machine, FEATURE)
  }

  private vouched(machine: string, row: Row) {
    return row.connection !== undefined && row.connection === this.hellos.get(machine)?.connection
  }

  /** The one machine that reports a list for this thread on its current connection, if just one does. */
  reporter(thread: string) {
    const machines = [...(this.rows.get(thread)?.keys() ?? [])].filter((m) => this.hellos.has(m) || this.drawn.has(m))
    return machines.length === 1 ? machines[0]! : null
  }

  /** A session summary's part: whether the choice is offered, and while vouched for, the count and the sleep. */
  summary(thread: string, machine: string | null, viaDiscord: boolean): { sendChoice?: true; sendAdd?: true; queued?: number; sleep?: Sleep } {
    if (!machine) return {}
    const m = machine.toLowerCase()
    const row = this.rows.get(thread)?.get(m)
    const vouched = row && this.stands(m, thread, row)
    return {
      ...(!viaDiscord && this.shows(m, FEATURE) && { sendChoice: true as const, ...(this.shows(m, ADD_FEATURE) && { sendAdd: true as const }) }),
      ...(vouched && row.total > 0 && { queued: row.total }),
      ...(vouched && row.sleep && row.sleep.until > Date.now() && { sleep: row.sleep }),
    }
  }

  /** What waits in any thread and has words of this person in it, merged with others' or not. */
  from(userId: string): Array<[thread: string, items: QueueItem[]]> {
    return [...this.rows.keys()].flatMap((thread): Array<[string, QueueItem[]]> => {
      const items = this.read(thread).items.filter((i) => [i, ...(i.parts ?? [])].some((x) => x.from?.userId === userId))
      return items.length ? [[thread, items]] : []
    })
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
      revision: row?.revision,
      vouched: Boolean(machine && row && this.stands(machine, thread, row)),
      // Why not: its bot is not connected (offline), or connected and not reported since (restarted).
      ...(machine && row && !this.stands(machine, thread, row) && { why: this.hellos.has(machine) ? ('restarted' as const) : ('offline' as const) }),
    }
  }

  /** The same, as this person may have it. */
  async readFor(userId: string, thread: string, list = this.read(thread)) {
    const own = async <T extends QueuePart>(part: T): Promise<T> => part.from?.writer ? { ...part, from: { ...part.from, writer: await this.hub.writers.known(userId, part.from.writer) } } : part
    return { ...list, items: await Promise.all(list.items.map(async (item) => ({ ...(await own(item)), ...(item.parts && { parts: await Promise.all(item.parts.map(own)) }) }))) }
  }

  // Readers of the threads get their lists; the summaries' fields follow.
  private changed(threads: Iterable<string>, read: (id: string) => boolean = () => true) {
    const ids = [...new Set(threads)]
    for (const id of ids) if (read(id)) {
      const list = this.read(id), named = list.items.some((item) => [item, ...(item.parts ?? [])].some((part) => part.from?.writer))
      this.hub.events.send('THREAD_QUEUE', list, { channelId: id, history: true, ...(named && { shape: (userId: string) => this.readFor(userId, id, list) }) })
    }
    this.hub.sessions.queueChanged(ids)
  }

  /** May a person's send in this thread ask for this delivery now: what the summary offers. */
  async offered(thread: string, delivery: Delivery) {
    if (!this.hub.sessions.summaryOf(thread)) await this.hub.sessions.recompute(thread)
    await this.back(this.hub.sessions.summaryOf(thread)?.machine)
    const now = this.hub.sessions.summaryOf(thread), machine = now?.machine?.toLowerCase()
    if (now?.[delivery === 'add' ? 'sendAdd' : 'sendChoice'] !== true) return false
    // Back already: by what it says now, the summary may still be drawn from before. Not back yet: the message waits for it.
    return !machine || !this.hellos.has(machine) || (this.takes(machine) && (delivery !== 'add' || this.hasFeature(machine, ADD_FEATURE)))
  }

  // --- the bot's side

  // A request may first reach this hub after the sender's connection has
  // gone. Sequence numbers order reports, but cannot identify that sender.
  private async queueBody(req: http.IncomingMessage, limit: number, machine: string) {
    const source = this.hellos.get(machine)
    const body = await json(req, limit)
    if (source?.connection !== this.hellos.get(machine)?.connection || body['queueEpoch'] !== source?.queueEpoch ||
        (!source && (await this.db.execute({ sql: 'SELECT 1 FROM agent_queue_edits WHERE machine = ? LIMIT 1', args: [machine] })).rows.length)) {
      throw new HttpError(409, 'Renew the queue hello')
    }
    return { body, connection: source?.connection, lane: source?.lane }
  }

  private snapshot(machine: string) {
    const before = new Map<string, Row>()
    for (const [thread, machines] of this.rows) {
      const row = machines.get(machine)
      if (row) before.set(thread, row)
    }
    return before
  }

  // Both routes share one admission order. An empty sweep has no thread seq
  // and can clear every queue, so a per-thread lock alone cannot fence it.
  private publish(machine: string, thread: string | undefined, body: Record<string, unknown>, lane: Hello['lane'], apply: () => Promise<unknown>) {
    const key = `machine\0${machine}`
    const order = body['queueOrder']
    if (!lane) {
      if (order !== undefined) throw new HttpError(409, 'Negotiate queue ordering first')
      return thread ? apply() : this.serial(key, apply)
    }
    if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 1) return bad('queueOrder must be a positive safe integer')
    return this.serial(key, async () => {
      if (this.hellos.get(machine)?.lane !== lane) throw new HttpError(409, 'Queue connection changed')
      const digest = createHash('sha256').update(JSON.stringify([thread, body])).digest('hex')
      const last = lane.latest
      if (last && order <= last.order) {
        if (order === last.order && digest === last.digest && last.answer !== undefined) return last.answer
        throw new HttpError(409, `queueOrder must be above ${last.order}`)
      }
      // Reserve before the first write, even if processing stops part way.
      // Only the latest successful envelope has a retryable answer.
      const publication: Publication = { order, digest }
      lane.latest = publication
      publication.answer = await apply()
      return publication.answer
    })
  }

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
      // Legacy requests use arrival time. Ordered sweeps see every earlier
      // publication, including a single still committing at arrival.
      const before = this.hellos.get(m)?.lane ? undefined : this.snapshot(m)
      const { body, connection, lane } = await this.queueBody(req, SWEEP_LIMIT, m)
      if (!Array.isArray(body['threads']) || body['threads'].length > QUEUE_CAPS.threads) bad(`threads must be a list of at most ${QUEUE_CAPS.threads}`)
      return this.publish(m, undefined, body, lane, () => this.sweep(m, body['threads'] as unknown[], before ?? this.snapshot(m), connection))
    }
    const thread = /^\/hub\/queues\/(\d{1,20})$/.exec(pathname)?.[1]
    if (thread && req.method === 'PUT') {
      const { body, connection, lane } = await this.queueBody(req, JSON_LIMIT, m)
      return this.publish(m, thread, body, lane, async () => {
        await this.thread(m, thread)
        const changed = await this.serial(thread, () => this.report(m, thread, reportOf(body), connection))
        this.drawn.get(m)?.threads.delete(thread)
        this.heard()
        this.changed([thread])
        return changed
      })
    }
    throw new HttpError(404, 'Not found')
  }

  // Which computer each machine's bot runs on (its own hostname and Tailscale node), for matching
  // the computers on his tailnet to machines. last_seen: now while its bot is connected, else as it
  // went. Only machines whose Kimaki reports it are listed.
  // Whether the machine's Kimaki said hello since the hub started.
  helloed(machine: string): boolean {
    const name = machine.toLowerCase()
    return [...this.hellos.keys(), ...this.drawn.keys()].some((m) => m.toLowerCase() === name)
  }

  machineNodes(): MachineNode[] {
    const connected = this.hub.twin.connectedGatewayTokens()
    const now = new Date().toISOString()
    return [...this.nodes].map(([machine, n]) => ({
      machine, hostname: n.hostname, tailnet_host: n.tailnet_host, tailnet_dns: n.tailnet_dns,
      last_seen: connected.has(this.hellos.get(machine)?.key ?? '') ? now : n.at,
    }))
  }

  private async hello(machine: string, req: http.IncomingMessage) {
    const body = await json(req, JSON_LIMIT)
    const features = Array.isArray(body['features']) ? body['features'].filter((f): f is string => typeof f === 'string').slice(0, 100) : bad('features must be a list')
    const key = botTokenKey((req.headers.authorization ?? '').replace(/^Bot\s+/i, ''))
    // Said on a connection: a bot with none has nothing to hold it to. 503 is "ask again": after a restart of this hub a
    // bot often says hello before its connection is back. Bots of before 23 December 2026 read any other no as "this hub
    // knows no nonces" and gave up what the restart had cut off.
    if (!this.hub.twin.connectedGatewayTokens().has(key)) throw new HttpError(503, 'Connect to the gateway first')
    // Said again on the same connection: what was reported since the first still counts.
    const before = this.hellos.get(machine)
    const previous = before?.key === key ? before : undefined
    const ordered = features.includes(QUEUE_ORDER)
    if (ordered && !features.includes(QUEUE_EPOCH)) return bad('Queue ordering requires queue epochs')
    if (previous?.lane && !ordered) throw new HttpError(409, 'Keep queue ordering on this connection')
    const lane = ordered ? previous?.lane ?? {} : undefined
    const queueEpoch = previous?.lane === lane && previous?.queueEpoch ? previous.queueEpoch : features.includes(QUEUE_EPOCH) ? randomUUID() : undefined
    const connection = previous && previous.queueEpoch === queueEpoch ? previous.connection : Symbol()
    const threads = this.threadsOf(machine), was = new Map(threads.map((id) => [id, JSON.stringify(this.read(id))]))
    this.hellos.set(machine, { features: new Set(features), system: typeof body['system'] === 'string' ? body['system'].slice(0, 20) : undefined, connection, key, queueEpoch, lane })
    this.heard()
    const node = nodeOf(body['node'])
    await this.heardNow(machine, node ? { ...node, at: '' } : undefined)
    // Only the lists that read otherwise now: it was all its threads, thousands, at every hello.
    this.changed(threads, (id) => JSON.stringify(this.read(id)) !== was.get(id))
    this.hub.machineLive.helloed(machine)
    this.hub.events.send('TERMINAL_UPDATE', { machine: machine.toLowerCase() }, { hubOwner: true })
    // What the machine's bot still owes an answer for is given to this connection now.
    await this.hub.inbox.hello(machine, key, features, body['projects'])
    await this.hub.questions.hello(machine, features)
    await this.hub.channelAgents.hello(key, features)
    await this.hub.sessions.botSays(key, features)
    await this.hub.agentChats.hello(machine, body['chats'])
    await this.hub.sessions.learnCategories()
    this.hub.planUsage.tellOwnLimits(machine, true)
    // limits.message: the longest message text the hub takes from a bot (null: no limit), so a
    // reply goes whole instead of in Discord-sized pieces.
    const activityEpoch = features.includes(ACTIVITY_FEATURE) ? this.hub.sessions.activity.hello(machine) : undefined
    if (!activityEpoch) this.hub.sessions.activity.forget(machine, true)
    if (!activityEpoch || !features.includes(AGENT_NOW_FEATURE)) this.hub.sessions.activity.untold(machine)
    this.hub.carried.spoke(machine)
    this.hub.sessions.checkMachines()
    const mentionLinks = features.includes(MENTION_LINKS_FEATURE) ? await this.mentionLinks() : undefined
    return { features: [FEATURE, ADD_FEATURE, LIVE_FEATURE, JOBS_FEATURE, JOB_CANCEL_FEATURE, ...(features.includes(JOB_CANCEL_FEATURE) ? [JOB_CANCEL_HOOK] : []), TERMINAL_FEATURE, STATS_FEATURE, LOG_FEATURE, ...(this.hub.friends.jobs.on ? [ROOMS_FEATURE, JOBS_OF_FRIENDS] : []), STEPS_FEATURE, SOON_FEATURE, BACKGROUND_FEATURE, AGENT_NOW_FEATURE, ASKS_FEATURE, SECRET_ASK_FEATURE, LENT_FEATURE, PLAN_ACCOUNT_FEATURE, SIGN_IN_FEATURE, SIGN_IN_ALL_FEATURE, OWN_LIMIT_FEATURE, ACTIVITY_FEATURE, SEND_ONCE_FEATURE, DELIVERY_FEATURE, RELAY_FEATURE, QUESTIONS_FEATURE, MAY_FEATURE, MENTION_LINKS_FEATURE, QUEUE_EPOCH, QUEUE_ORDER].filter((f) => features.includes(f)), limits: { message: null }, activityEpoch, queueEpoch, ...(mentionLinks && { mentionLinks }) }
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
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { id: true, type: true, guildId: true } })
    if (!channel || !this.hub.agentChats.has(channel) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    return channel.guildId
  }

  // Every thread with a queue or a sleep, at connect. The machine's other lists are empty from now.
  private async sweep(machine: string, threads: unknown[], before: Map<string, Row>, connection?: symbol) {
    // Validate the envelope before committing any of its reports. Otherwise
    // a duplicate at the end can retire another attempt despite a 400.
    const seen = new Map<string, Record<string, unknown>>()
    const refused: Array<{ thread: string; status: number; message: string }> = []
    for (const entry of threads) {
      const id = isObj(entry) && typeof entry['thread'] === 'string' && SNOWFLAKE.test(entry['thread']) ? entry['thread'] : bad('each entry needs a thread id')
      if (seen.has(id)) bad('a thread is listed twice')
      seen.set(id, entry as Record<string, unknown>)
    }
    // Each thread commits separately. A later failure must still publish the
    // committed prefix without acknowledging an unfinished sweep.
    const committed: string[] = []
    try {
      for (const [id, entry] of seen) {
        try {
          await this.thread(machine, id)
          await this.serial(id, () => this.report(machine, id, reportOf(entry), connection))
          committed.push(id)
        } catch (error) {
          if (!(error instanceof HttpError)) throw error
          refused.push({ thread: id, status: error.status, message: error.message })
        }
      }
      const threads = committed.length
      const now = Date.now()
      for (const [thread, row] of before) {
        if (seen.has(thread)) continue
        const done = await this.serial(thread, async () => {
          if (this.rows.get(thread)?.get(machine) !== row) return false
          const empty: Row = { seq: row.seq, items: [], total: 0, sleep: null, reportedAt: now, connection }
          await this.store(thread, machine, empty)
          return true
        })
        if (done) committed.push(thread)
      }
      return { threads, emptied: committed.length - threads, refused }
    } finally {
      // The whole list: what it leaves out is no longer as it was drawn.
      const drawn = this.drawn.get(machine)?.threads ?? []
      this.drawn.delete(machine)
      this.heard()
      const told = new Set([...committed, ...drawn])
      if (told.size) this.changed(told)
    }
  }

  private async report(machine: string, thread: string, report: Report, connection?: symbol) {
    if (this.hellos.get(machine)?.connection !== connection) throw new HttpError(409, 'Queue connection changed')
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
    const found = named.length ? await prisma.message.findMany({ where: { channelId: thread, id: { in: named } }, select: { id: true, content: true, authorId: true, extra: true } }) : []
    const authors = new Map(found.length ? (await prisma.user.findMany({ where: { id: { in: [...new Set(found.map((r) => r.authorId))] } }, select: { id: true, username: true, globalName: true, bot: true } })).map((u) => [u.id, u]) : [])
    const inThread = new Map(found.map((r) => [r.id, r]))
    const ids = new Set<string>(), sources = new Map<QueueFrom, Source>()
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
        const writer = author?.bot ? writerIn(linked.extra) : undefined
        if (writer) out.from!.writer = writer
        out.text = shown(withoutLines(linked.content), QUEUE_CAPS.text, `${what}text`)
      } else if (!messageId) {
        if (v['from'] !== undefined) {
          out.from = fromOf(v['from'])
          if (out.from.kind === 'agent') sources.set(out.from, sourceOf(v['from']))
        }
        if (v['text'] !== undefined) out.text = shown(v['text'], QUEUE_CAPS.text, `${what}text`)
      }
      return out
    }
    const items = raw.slice(0, QUEUE_CAPS.items).map((v): QueueItem => {
      const item: QueueItem = entry(v, '')
      if (ids.has(item.id)) bad('item ids must differ')
      ids.add(item.id)
      if (v['add'] === true) item.add = true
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
    for (const [from, source] of sources) {
      const writer = await this.hub.writers.from(this.hub.sessions.registered(machine) ?? machine, thread, source)
      if (writer) from.writer = writer
    }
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
    const ordered = raw.map(v => [v['id'], typeof v['queuedAt'] === 'string' ? Date.parse(v['queuedAt']) : v['queuedAt'], v['messageId']])
    const mergeSource = createHash('sha256').update(JSON.stringify(ordered)).digest('hex')
    const row: Row = { seq: report.seq, items, total: raw.length, sleep, reportedAt: Date.now(), connection, mergeSource, ...(report.mergeAuto !== undefined && { mergeAuto: report.mergeAuto }) }
    await this.store(thread, machine, row, raw.slice(QUEUE_CAPS.items).map(v => String(v['id'])))
    return { stored: items.length, total: raw.length }
  }

  private async store(thread: string, machine: string, row: Row, overflow?: string[]) {
    if (row.connection !== this.hellos.get(machine)?.connection) throw new HttpError(409, 'Queue connection changed')
    row.reportedAt = Math.max(row.reportedAt, (this.rows.get(thread)?.get(machine)?.reportedAt ?? 0) + 1)
    row.revision = randomUUID()
    // Retire only superseded edits in the same transaction as the report.
    await this.db.batch([{
      sql: `INSERT INTO agent_queues(thread, machine, seq, items, total, sleep, reported_at, merge_auto) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread, machine) DO UPDATE SET seq = excluded.seq, items = excluded.items, total = excluded.total, sleep = excluded.sleep, reported_at = excluded.reported_at, merge_auto = excluded.merge_auto`,
      args: [thread, machine, row.seq, JSON.stringify(row.items), row.total, row.sleep ? JSON.stringify(row.sleep) : null, row.reportedAt, row.mergeAuto === undefined ? null : row.mergeAuto ? 1 : 0],
    }, {
      sql: `DELETE FROM agent_queue_edits WHERE thread = ? AND machine = ? AND (result = 'unanswered' OR NOT EXISTS
        (SELECT 1 FROM json_each(?) WHERE key = custom_id AND (value = source OR value = '*')))`,
      args: [thread, machine, JSON.stringify(editSources(row, overflow))],
    }], 'write')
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
    await prisma.message.update({ where: { id: messageId }, data: { extra: JSON.stringify(next) } })
    await this.hub.events.messageChanged(messageId)
    // A queued message delivered now starts a turn in the thread's state (sessions.ts deriveState).
    void this.hub.sessions.recompute(thread)
  }

  // --- actions: a click to the machine's bot alone

  async answerEdit(interaction: string, result: string) {
    // The next report may already have retired this edit. A late return must
    // never finish a new attempt on an item with the same name.
    await this.db.execute({ sql: 'UPDATE agent_queue_edits SET result = ? WHERE interaction = ? AND result IS NULL', args: [result, interaction] })
  }

  private async resolveEdit(interaction: string) {
    const expired = await this.hub.twin.expireInteraction(interaction)
    const ack = expired ? null : await this.hub.twin.prisma.interactionResponse.findUnique({ where: { interactionId: interaction } })
    const result = ack?.acknowledged ? queueAnswer(JSON.parse(ack.data ?? 'null')) : 'unanswered'
    await this.answerEdit(interaction, result)
    return result
  }

  /** The machine a queue click goes to, once (twin: interactionAudience). */
  clickAudience(thread: string, customId: string | undefined) {
    if (!customId?.startsWith('queue:')) return undefined
    const key = `${thread}\0${customId}`
    const machine = this.clicks.get(key)
    this.clicks.delete(key)
    return machine
  }

  /** Checks an action and returns what to click: the custom id, the machine, and a message of the hub bot's in the thread. */
  async click(thread: string, body: Record<string, unknown>, revision?: string) {
    const action = QUEUE_ACTIONS.find((a) => a === body['action']) ?? bad(`action must be one of ${QUEUE_ACTIONS.join(', ')}`)
    const id = action === 'merge' ? (MERGE_ITEMS.find((m) => m === body['item']) ?? bad(`a merge is for item ${MERGE_ITEMS.join(', ')}`)) : itemId(body['item'], 'item')
    const machine = this.hub.sessions.summaryOf(thread)?.machine?.toLowerCase()
    await this.spoken(machine, (m) => { const row = this.rows.get(thread)?.get(m); return Boolean(row && this.vouched(m, row)) })
    const row = machine ? this.rows.get(thread)?.get(machine) : undefined
    if (!machine || !row || !this.vouched(machine, row)) throw new QueueRefused(409, 'The list is not current: its machine is offline or has not reported since it connected', 'not-current')
    if (revision !== undefined && revision !== row.revision) throw new QueueRefused(409, 'The list changed. Check it and try again.', 'not-current')
    if (action !== 'merge' && !row.items.some((i) => i.id === id)) throw new QueueRefused(404, 'No such item in the list', 'gone')
    const customId = `queue:${action}:${id}`
    const source = editSources(row)[customId]
    if (action === 'merge' && id === 'all' && !row.total) throw new QueueRefused(409, 'The list is empty', 'not-current')
    const key = `${thread}\0${customId}`
    // Merge and reorder depend on the whole list. Reserve before the first
    // lookup, including when another device asks for a different action.
    if (this.waiting.has(thread)) throw new QueueRefused(409, 'Waiting for the agent', 'waiting')
    this.waiting.add(thread)
    const done = () => this.waiting.delete(thread)
    const check = () => {
      if (this.rows.get(thread)?.get(machine) !== row || !this.vouched(machine, row) || this.hub.sessions.summaryOf(thread)?.machine?.toLowerCase() !== machine) {
        throw new QueueRefused(409, 'The list changed. Check it and try again.', 'not-current')
      }
    }
    try {
      if (source) {
        const prior = (await this.db.execute({ sql: 'SELECT interaction, result FROM agent_queue_edits WHERE thread = ? AND machine = ? AND custom_id = ?', args: [thread, machine, customId] })).rows[0]
        if (prior) {
          const result = prior['result'] ?? await this.resolveEdit(String(prior['interaction']))
          check()
          done()
          return { customId, result: String(result) }
        }
      }
      const target = await this.hub.boards.pressedOn(thread)
      if (!target) throw new QueueRefused(409, 'The agent has no message in this thread', 'not-current')
      return {
        customId,
        machine,
        messageId: target.id,
        arm: () => { check(); this.clicks.set(key, machine) },
        beforeDispatch: source ? (interaction: string) => this.serial(thread, async () => {
          check()
          await this.db.execute({
            sql: 'INSERT INTO agent_queue_edits(thread, machine, custom_id, source, interaction) VALUES (?, ?, ?, ?, ?)',
            args: [thread, machine, customId, source, interaction],
          })
          check()
        }) : undefined,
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

// The thread and the computer that a prompt of another agent came from.
function sourceOf(v: unknown): Source {
  const { thread, machine } = v as Record<string, unknown>
  return { ...(typeof thread === 'string' && SNOWFLAKE.test(thread) && { thread }), ...(typeof machine === 'string' && { machine }) }
}

function fromOf(v: unknown): QueueFrom {
  if (!isObj(v)) return bad('from must be an object')
  const kind = FROM_KINDS.find((k) => k === v['kind']) ?? bad(`from.kind must be one of ${FROM_KINDS.join(', ')}`)
  const userId = kind === 'person' && typeof v['userId'] === 'string' && SNOWFLAKE.test(v['userId']) ? v['userId'] : undefined
  return { kind, name: shown(v['name'] ?? '', QUEUE_CAPS.name, 'from.name'), ...(userId && { userId }) }
}

export type MachineNode = { machine: string; hostname: string; tailnet_host: string | null; tailnet_dns: string | null; last_seen: string }

const HOST = /^[\w.-]{1,253}$/
// A hello's node: { hostname, tailnet: { host_name, dns_name } | null }. Anything else is left out;
// a hello is never refused for it.
function nodeOf(value: unknown): Omit<MachineNode, 'machine' | 'last_seen'> | null {
  const v = value as { hostname?: unknown; tailnet?: { host_name?: unknown; dns_name?: unknown } | null } | null
  if (!v || typeof v.hostname !== 'string' || !HOST.test(v.hostname)) return null
  const t = v.tailnet
  const name = (x: unknown) => (typeof x === 'string' && x.length <= 253 && /^[^\s/]+$/.test(x) ? x : null)
  return { hostname: v.hostname, tailnet_host: t ? name(t.host_name) : null, tailnet_dns: t ? name(t.dns_name) : null }
}
