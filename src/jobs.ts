// Long jobs of a thread (a download, a copy, a training run) as a card that updates with no model
// turn: a script on the thread's machine tells its hub bot how far the job is, the bot tells the hub,
// and the windows that show the thread get each change as THREAD_JOB (docs/live-jobs.md). Jobs are
// stored, so a hub update loses none. The hub itself calls a job stalled when nothing came for
// stale_after_s, or for a job that sets none, three of its own recent intervals: a dead script or a
// dead machine cannot say so.

import { REMOVED } from './computer-gone.ts'
import type { TodayReply } from './today-types.ts'
import type http from 'node:http'
import { randomUUID } from 'node:crypto'
import { HttpError } from './auth.ts'
import { jobEnds, steadyEnds } from './ends.ts'
import { readBody, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './mask-secrets.ts'

export const JOBS_FEATURE = 'jobs'
export const JOB_CANCEL_FEATURE = 'job-cancel'
export type JobState = 'running' | 'stalled' | 'done' | 'failed'
export type Job = {
  id: string
  thread_id: string
  machine: string
  label: string
  state: JobState
  value: number | null
  max: number | null
  unit: string | null
  detail: string | null
  error: string | null
  message_id: string | null
  stale_after_s: number
  started_at: number
  updated_at: number
  ended_at: number | null
  /** When it is through at the pace of its last reports, by the hub's clock (ends.ts); absent where that is not known. */
  ends_at?: number
  run_id?: string
  cancellable?: boolean
  // Its bot says it is queued (for a lock or a slot), not working yet; absent: not waiting.
  waiting?: boolean
  cancel?: { id: string; state: 'requested' | 'cancelled' | 'failed'; error?: string }
}

const SCHEMA = [
  // bot_at: when the bot measured the state the hub holds (its own clock), to drop a late PUT.
  `CREATE TABLE IF NOT EXISTS jobs (
    thread_id TEXT NOT NULL,
    id TEXT NOT NULL,
    machine TEXT NOT NULL,
    json TEXT NOT NULL,
    ended INTEGER NOT NULL,
    bot_at INTEGER,
    PRIMARY KEY (thread_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS jobs_open ON jobs (ended, machine)`,
  `CREATE TABLE IF NOT EXISTS retired_job_runs (thread_id TEXT NOT NULL, id TEXT NOT NULL, run_id TEXT NOT NULL, PRIMARY KEY(thread_id, id, run_id))`,
]
// stale_set: 1 when the job chose its stale_after_s.

const STATES = new Set<JobState>(['running', 'stalled', 'done', 'failed'])
const ID = /^[A-Za-z0-9_.:-]{1,64}$/
const DEFAULT_STALE_S = 120
const MIN_STALE_S = 10
// A job that sets no stale_after_s is stalled after this many of the longest of its last few gaps
// between reports, so one quick pair from a job that reports unevenly does not stall it.
const PACE_GAPS = 5
const PACE_TIMES = 3
// Runaway guards, not limits on use: a thread with this many unfinished jobs takes no new one, and
// a job's progress reaches the windows at most this often (the last state wins; nothing is refused).
export const MAX_OPEN_PER_THREAD = 50
const EVENT_GAP_MS = 1000
const SWEEP_MS = 2000
// A stalled job is over once nothing came for so long, from a computer that has been here for a while: one that slept goes on.
const GIVE_UP_MS = 12 * 3_600_000
const HERE_MS = 10 * 60_000
const SILENT = 'Nothing more was heard of it.'
// When a job is through is worked out from its own reports of the last while. It is said once it was watched for a moment,
// through more than one step, and never far beyond what was watched. Once said it goes only from farther still: a slow job at
// that very line had its end come and go with its reports.
const WATCHED_MS = 10 * 60_000
const WATCHED_LEAST_MS = 30_000
const BEYOND_TIMES = 20
const BEYOND_SAID_TIMES = 30
const STEP_GAP_MS = 2000

const bad = (message: string): never => {
  throw new HttpError(400, message)
}
const ended = (state: JobState) => state === 'done' || state === 'failed'
const key = (thread: string, id: string) => `${thread}\n${id}`
const staleMs = (entry: Open) => {
  if (entry.set) return entry.job.stale_after_s * 1000
  if (entry.gaps.length === 0) return DEFAULT_STALE_S * 1000
  return Math.min(DEFAULT_STALE_S * 1000, Math.max(MIN_STALE_S * 1000, PACE_TIMES * Math.max(...entry.gaps)))
}

// set: the job chose its stale_after_s. gaps: ms between its last few reports. heard: when its last
// report came, on the monotonic clock, as the gaps are: the wait for a job's next word is a wait,
// and a wall clock set forward (a time sync) must not read as silence.
type Open = { job: Job; botAt: number | null; heard: number; set: boolean; gaps: number[]; steps?: Step[] }
// How far it was, on the monotonic clock.
type Step = { at: number; value: number; max: number }
type Pace = { sent: number; state: JobState; timer: NodeJS.Timeout | null }

/** The steps with this one: those of the last while, and none from before it went back or got another end. */
export function watched(steps: Step[], step: Step): Step[] {
  const last = steps.at(-1)
  if (last && (step.value < last.value || step.max !== last.max)) return [step]
  // A job that reports in quick succession: the first of each pair stands, the newest is always there.
  const kept = steps.length > 1 && last!.at - steps.at(-2)!.at < STEP_GAP_MS ? steps.slice(0, -1) : steps
  const all = [...kept, step]
  // One from before the while stays, so a job of slow steps still has two.
  const from = all.findIndex((s) => step.at - s.at <= WATCHED_MS)
  return all.slice(Math.max(0, Math.min(from - 1, all.length - 3)))
}
/** How long until it is through, in ms: undefined while too little was seen to know, null where it is too far off to say.
 *  `said`: an end stands now. */
export function timeLeft(steps: Step[], said = false): number | null | undefined {
  const first = steps[0], last = steps.at(-1)
  if (!first || !last || last.value >= last.max || new Set(steps.map((s) => s.value)).size < 3) return undefined
  const seen = last.at - first.at
  if (seen < WATCHED_LEAST_MS) return undefined
  const left = ((last.max - last.value) / (last.value - first.value)) * seen
  return left <= seen * (said ? BEYOND_SAID_TIMES : BEYOND_TIMES) ? Math.round(left) : null
}

export class Jobs {
  // Unfinished jobs, for the stall watch; finished ones are read from the store.
  private readonly open = new Map<string, Open>()
  private readonly pace = new Map<string, Pace>()
  private timer: NodeJS.Timeout | null = null
  private started = false
  private writes = new Map<string, Promise<unknown>>()
  private waiters = new Map<string, Set<() => void>>()

  // Serialise mutations, including the read of a finished run. A second device
  // or a terminal report must see the committed result of the first writer.
  private async serial<T>(thread: string, work: () => Promise<T>) {
    const previous = this.writes.get(thread) ?? Promise.resolve()
    const next = previous.then(work, work)
    this.writes.set(thread, next)
    try { return await next } finally {
      if (this.writes.get(thread) === next) this.writes.delete(thread)
    }
  }

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  // A job that ran when the hub stopped is as it was. Before the port opens: a report on one not known here would make it
  // anew, and its thread says when it ends (sessions.ts).
  async init() {
    for (const statement of SCHEMA) await this.db.execute(statement)
    if (!(await this.db.execute('PRAGMA table_info(jobs)')).rows.some((r) => r['name'] === 'stale_set')) await this.db.execute('ALTER TABLE jobs ADD COLUMN stale_set INTEGER NOT NULL DEFAULT 0')
    const rows = await this.db.execute('SELECT json, bot_at, stale_set FROM jobs WHERE ended = 0')
    for (const r of rows.rows) {
      const job = JSON.parse(String(r['json'])) as Job
      this.open.set(key(job.thread_id, job.id), { job, botAt: r['bot_at'] === null ? null : Number(r['bot_at']), heard: performance.now(), set: Number(r['stale_set']) === 1, gaps: [] })
    }
  }

  // Its bot could not reach the hub meanwhile, so the wait for its next word starts now.
  start() {
    this.started = true
    for (const entry of this.open.values()) entry.heard = performance.now()
    this.syncWatch()
  }

  private syncWatch() {
    if (!this.started || !this.open.size) {
      if (this.timer) clearInterval(this.timer)
      this.timer = null
      return
    }
    if (this.timer) return
    this.timer = setInterval(() => void this.sweep().catch((error) => console.warn('[jobs] stall watch failed:', error)), SWEEP_MS)
    this.timer.unref()
  }

  stop() {
    this.started = false
    for (const group of this.waiters.values()) for (const wake of group) wake()
    this.syncWatch()
    for (const p of this.pace.values()) if (p.timer) clearTimeout(p.timer)
    this.pace.clear()
  }

  // Since when each computer with a stalled job is here, on the monotonic clock.
  private here = new Map<string, number>()

  // now: a later time on the monotonic clock, for tests.
  async sweep(now = performance.now()) {
    const stalled = [...this.open.values()].filter((e) => e.job.state === 'stalled'), machines = new Set(stalled.map((e) => e.job.machine))
    for (const machine of new Set([...machines, ...this.here.keys()])) {
      if (!machines.has(machine) || !this.hub.inbox.online(machine)) this.here.delete(machine)
      else if (!this.here.has(machine)) this.here.set(machine, now)
    }
    await this.over((entry) => entry.job.state === 'stalled' && now - (this.here.get(entry.job.machine) ?? now) > HERE_MS && now - entry.heard > HERE_MS &&
      Date.now() - entry.job.updated_at > Math.max(GIVE_UP_MS, 2 * staleMs(entry)), SILENT)
    for (const [k, entry] of this.open) {
      if (entry.job.state !== 'running' || now - entry.heard < staleMs(entry)) continue
      await this.serial(entry.job.thread_id, async () => {
        if (this.open.get(k) !== entry) return
        const stalled: Open = { ...entry, job: { ...entry.job, state: 'stalled' } }
        await this.save(stalled)
        this.open.set(k, stalled)
        this.tell(stalled.job)
      })
    }
  }

  computerGone(name: string) {
    return this.over((entry) => entry.job.machine.toLowerCase() === name, REMOVED)
  }

  // Jobs that end without a word of their own.
  private async over(which: (entry: Open) => boolean, error: string) {
    for (const [k, asked] of this.open) {
      if (!which(asked)) continue
      await this.serial(asked.job.thread_id, async () => {
        const entry = this.open.get(k)
        if (!entry || !which(entry)) return
        const now = Date.now(), { ends_at: _, waiting: __, cancel: ___, ...rest } = entry.job
        const over: Job = { ...rest, state: 'failed', error, updated_at: now, ended_at: now, ...(rest.cancellable && { cancellable: false }) }
        await this.save({ ...entry, job: over })
        this.open.delete(k)
        this.syncWatch()
        this.tell(over, true)
      })
    }
  }

  private retire(job: Job) {
    return { sql: 'INSERT OR IGNORE INTO retired_job_runs VALUES (?, ?, ?)', args: [job.thread_id, job.id, job.run_id!] }
  }

  private async save(entry: Open, previous?: Job) {
    const write = (j: Job, at: number | null, set: boolean) => ({
      sql: 'INSERT INTO jobs (thread_id, id, machine, json, ended, bot_at, stale_set) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (thread_id, id) DO UPDATE SET machine = excluded.machine, json = excluded.json, ended = excluded.ended, bot_at = excluded.bot_at, stale_set = excluded.stale_set',
      args: [j.thread_id, j.id, j.machine, JSON.stringify(j), ended(j.state) ? 1 : 0, at, set ? 1 : 0],
    })
    const current = write(entry.job, entry.botAt, entry.set)
    // The old run must stay fenced even when the replacement is terminal
    // and no longer in memory, including retries that reuse the same card.
    const retired = previous?.run_id ? [this.retire(previous)] : []
    if (previous?.message_id && previous.message_id !== entry.job.message_id) {
      // A compact outcome has no counts in its text. Keep the old message's
      // result under a key outside the bot id alphabet, in the same transaction.
      const history = { ...previous, id: `@${previous.message_id}` }
      await this.db.batch([...retired, write(history, null, false), current], 'write')
      this.tell(history)
    } else if (retired.length) await this.db.batch([...retired, current], 'write')
    else await this.db.execute(current)
  }

  /** When a running job is through at its pace, by the hub's clock. */
  endsAt(thread: string, id: string): number | undefined {
    return jobEnds(this.open.get(key(thread, id))?.job)?.to
  }

  /** From when to when each of a thread's jobs goes on at its pace, by the hub's clock. */
  ends(thread: string) {
    return [...this.open.values()].map(({ job }) => (job.thread_id === thread ? jobEnds(job) : null))
  }

  // A change of state goes at once; progress within the same state at most once a second, the
  // newest last.
  private tell(job: Job, immediate = false) {
    const k = key(job.thread_id, job.id)
    // `sent` is read from the monotonic clock (never sent: before all time), so a wall clock set
    // forward does not let an event out early.
    const p = this.pace.get(k) ?? { sent: Number.NEGATIVE_INFINITY, state: job.state, timer: null }
    this.pace.set(k, p)
    const send = () => {
      if (p.timer) clearTimeout(p.timer)
      p.timer = null
      const current = this.open.get(k)?.job ?? job
      p.sent = performance.now()
      p.state = current.state
      this.hub.events.send('THREAD_JOB', { thread_id: current.thread_id, job: current }, { channelId: current.thread_id, history: true })
      this.hub.sessions.jobTold(current.thread_id)
      if (ended(current.state)) this.pace.delete(k)
    }
    const wait = p.sent + EVENT_GAP_MS - performance.now()
    if (immediate || job.state !== p.state || wait <= 0) return send()
    if (!p.timer) {
      p.timer = setTimeout(send, wait)
      p.timer.unref()
    }
  }

  // Every job of a thread: the unfinished first, then the finished, newest first.
  async read(thread: string): Promise<{ jobs: Job[] }> {
    const rows = await this.db.execute({ sql: 'SELECT json FROM jobs WHERE thread_id = ?', args: [thread] })
    const jobs = rows.rows.map((r) => this.open.get(key(thread, (JSON.parse(String(r['json'])) as Job).id))?.job ?? (JSON.parse(String(r['json'])) as Job))
    const rank = (j: Job) => (ended(j.state) ? 1 : 0)
    return { jobs: jobs.sort((a, b) => rank(a) - rank(b) || (b.ended_at ?? b.started_at) - (a.ended_at ?? a.started_at)) }
  }

  /** How far the work of each of these threads is: its job that said something last, where one runs and counts. */
  running(may: ReadonlySet<string>) {
    const out: TodayReply['jobs'] = {}, at: Record<string, number> = {}
    for (const { job } of this.open.values()) {
      if (job.state !== 'running' || job.value === null || !may.has(job.thread_id) || (at[job.thread_id] ?? 0) > job.updated_at) continue
      at[job.thread_id] = job.updated_at
      out[job.thread_id] = { label: job.label, value: job.value, max: job.max, unit: job.unit }
    }
    return out
  }

  // The thread is gone, or the message a card stood for.
  async removed(thread: string, messageId?: string) {
    await this.serial(thread, async () => {
      const { jobs } = await this.read(thread)
      for (const job of jobs) if (!messageId || job.message_id === messageId) await this.drop(job, messageId !== undefined)
    })
  }

  private async drop(job: Job, tell: boolean) {
    const k = key(job.thread_id, job.id)
    const remove = { sql: 'DELETE FROM jobs WHERE thread_id = ? AND id = ?', args: [job.thread_id, job.id] }
    if (job.run_id && ID.test(job.id)) await this.db.batch([this.retire(job), remove], 'write')
    else await this.db.execute(remove)
    const p = this.pace.get(k)
    if (p?.timer) clearTimeout(p.timer)
    this.pace.delete(k)
    this.open.delete(k)
    this.syncWatch()
    if (!tell) return
    this.hub.events.send('THREAD_JOB', { thread_id: job.thread_id, id: job.id, deleted: true }, { channelId: job.thread_id, history: true })
    this.hub.sessions.jobTold(job.thread_id)
  }

  private async thread(machine: string, id: string) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { id: true, type: true, guildId: true } })
    if (!channel || !this.hub.agentChats.has(channel) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    // Another machine's thread: only the machine whose agent works there reports its jobs.
    const owner = this.hub.sessions.summaryOf(id)?.machine
    if (owner && owner !== machine) throw new HttpError(403, "This thread is another machine's")
  }

  async cancel(thread: string, id: string, run: unknown) {
    return this.serial(thread, async () => {
      const k = key(thread, id)
      const entry = this.open.get(k)
      if (!entry && ID.test(id)) {
        const previous = (await this.read(thread)).jobs.find(j => j.id === id && j.run_id === run)
        if (previous?.cancel?.state === 'cancelled') return { job: previous }
      }
      if (!entry || !run || entry.job.run_id !== run) throw new HttpError(409, 'This run cannot be cancelled')
      if (entry.job.cancel) return { job: entry.job }
      if (!entry.job.cancellable) throw new HttpError(409, 'This run cannot be cancelled')
      const job: Job = { ...entry.job, updated_at: Date.now(), cancel: { id: randomUUID(), state: 'requested' } }
      const next = { ...entry, job }
      await this.save(next)
      this.open.set(k, next)
      // Only a wake. The authenticated pending read remains authoritative.
      this.hub.queues.jobCancelRequested(job.machine, job.cancel!.id)
      for (const wake of this.waiters.get(job.machine) ?? []) wake()
      this.tell(job, true)
      return { job }
    })
  }

  // Reading does not consume a request. A lost response or hub restart must
  // yield the same id until the reporting machine acknowledges the outcome.
  private async cancellations(req: http.IncomingMessage, machine: string) {
    const pending = () => [...this.open.values()].map(e => e.job).filter(j => j.machine === machine && j.cancel?.state === 'requested')
    if (!pending().length && this.started && new URL(req.url!, 'http://localhost').searchParams.get('wait') === '1') {
      const group = this.waiters.get(machine) ?? new Set<() => void>()
      if (group.size >= 4) throw new HttpError(429, 'Too many waiting requests')
      this.waiters.set(machine, group)
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timer)
          req.socket.off('close', wake)
          group.delete(wake)
          if (!group.size) this.waiters.delete(machine)
          resolve()
        }
        const timer = setTimeout(wake, 8000)
        group.add(wake)
        req.socket.once('close', wake)
      })
    }
    if (this.hub.botMachine(req.headers.authorization) !== machine) throw new HttpError(401, 'Bot token required')
    return { jobs: pending() }
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    if (pathname === '/hub/jobs/cancellations' && req.method === 'GET') return this.cancellations(req, machine)
    if (pathname === '/hub/jobs' && req.method === 'GET') {
      return { jobs: [...this.open.values()].filter((e) => e.job.machine === machine).map((e) => e.job) }
    }
    const match = /^\/hub\/jobs\/(\d{1,20})(?:\/([^/]+))?$/.exec(pathname)
    if (!match) throw new HttpError(404, 'Not found')
    const thread = match[1]!
    await this.thread(machine, thread)
    if (match[2] === undefined) {
      if (req.method !== 'GET') throw new HttpError(404, 'Not found')
      return { jobs: (await this.read(thread)).jobs.filter((j) => j.machine === machine && ID.test(j.id)) }
    }
    const id = decodeURIComponent(match[2])
    if (!ID.test(id)) bad('The job id is 1 to 64 of A-Z a-z 0-9 _ . : -')
    if (req.method === 'DELETE') {
      return this.serial(thread, async () => {
        const job = (await this.read(thread)).jobs.find((j) => j.id === id)
        if (job && job.machine !== machine) throw new HttpError(403, "This job is another machine's")
        if (job?.run_id && req.headers['x-job-run'] !== job.run_id) throw new HttpError(409, 'Wrong run')
        if (job) await this.drop(job, true)
        return {}
      })
    }
    if (req.method !== 'PUT') throw new HttpError(404, 'Not found')
    let body: Record<string, unknown>
    try {
      body = JSON.parse((await readBody(req, TEXT_LIMIT)).toString('utf8')) as Record<string, unknown>
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, 'Invalid JSON')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) bad('body must be an object')
    return this.serial(thread, () => this.report(thread, id, machine, body))
  }

  private async report(thread: string, id: string, machine: string, body: Record<string, unknown>) {
    const k = key(thread, id)
    const state = body['state'] === undefined ? 'running' : STATES.has(body['state'] as JobState) ? (body['state'] as JobState) : bad('state is running, stalled, done or failed')
    const text = (name: string, max: number, min = 0) => {
      const v = body[name]
      if (v === undefined) return undefined
      if (v === null) return null
      if (typeof v !== 'string' || v.length > max || v.trim().length < min) bad(`${name} is text of ${min ? `${min} to ` : 'up to '}${max} characters`)
      return maskSecrets(v as string)
    }
    const number = (name: string, positive = false) => {
      const v = body[name]
      if (v === undefined) return undefined
      if (v === null) return null
      if (typeof v !== 'number' || !Number.isFinite(v) || (positive && v <= 0)) bad(`${name} is a number${positive ? ' above 0' : ''}`)
      return v as number
    }
    const label = text('label', 200, 1)
    const value = number('value'), max = number('max', true)
    const unit = text('unit', 16), detail = text('detail', 500), error = text('error', 500)
    const staleAfter = body['stale_after_s'] === undefined ? undefined : Number.isInteger(body['stale_after_s']) && (body['stale_after_s'] as number) >= 10 && (body['stale_after_s'] as number) <= 86_400 ? (body['stale_after_s'] as number) : bad('stale_after_s is a whole number of seconds from 10 to 86400')
    const messageId = body['message_id'] === undefined ? undefined : body['message_id'] === null ? null : typeof body['message_id'] === 'string' && /^\d{1,20}$/.test(body['message_id']) ? body['message_id'] : bad('message_id is a message id')
    const at = body['at'] === undefined || body['at'] === null ? null : Number.isSafeInteger(body['at']) && (body['at'] as number) >= 0 ? (body['at'] as number) : bad('at is a time in ms')

    // now: the stamp that is stored and shown. tick: the same moment on the monotonic clock, for the stall watch.
    const now = Date.now()
    const tick = performance.now()
    let entry = this.open.get(k)
    const run = body['run_id']
    const capable = body['cancellable']
    const waits = body['waiting'] === undefined ? false : typeof body['waiting'] === 'boolean' ? body['waiting'] : bad('waiting is true or false')
    const result = body['cancel_result']
    const request = body['cancel_id']
    if (run !== undefined && (typeof run !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(run) || at === null)) bad('A run needs a unique run_id and at')
    if (capable !== undefined && (typeof capable !== 'boolean' || (capable && !run))) bad('Cancellation requires a run_id')
    if (result !== undefined || request !== undefined) {
      if (!run || typeof request !== 'string' || !((result === 'cancelled' && state === 'failed') || (result === 'failed' && !ended(state)))) bad('Invalid cancellation outcome')
    }
    let previous: Job | undefined
    // Finished jobs leave the open map. Their last measured time must still
    // fence delayed progress and outcomes, even across a hub restart.
    const row = entry ? undefined : (await this.db.execute({ sql: 'SELECT json, bot_at FROM jobs WHERE thread_id = ? AND id = ?', args: [thread, id] })).rows[0]
    const stored = row ? JSON.parse(String(row['json'])) as Job : undefined
    const measured = row?.['bot_at'] == null ? null : Number(row['bot_at'])
    // One that was given up speaks again: it goes on where it was.
    if (stored?.state === 'failed' && stored.error === SILENT && stored.machine === machine && stored.run_id === run && (at === null || measured === null || at > measured)) {
      entry = { job: { ...stored, state: 'stalled', error: null, ended_at: null }, botAt: measured, heard: tick, set: false, gaps: [] }
    }
    if (entry && entry.job.machine !== machine) throw new HttpError(409, 'Another machine reports this job')
    if (entry && entry.job.run_id !== run) throw new HttpError(409, 'Wrong run')
    if (entry && result && entry.job.cancel?.id !== request) throw new HttpError(409, 'Unknown cancellation')
    if (entry && result && entry.job.cancel?.state !== 'requested') {
      if (entry.job.cancel?.state !== result) throw new HttpError(409, 'Cancellation already answered')
      return { job: entry.job }
    }
    // Out of order: the newer state is already there.
    if (entry && at !== null && entry.botAt !== null && at < entry.botAt) return { job: entry.job, stale: true }
    if (!entry) {
      if (stored && stored.machine !== machine) throw new HttpError(409, 'Another machine reports this job')
      // Terminal results are final. A repeated acknowledgement is a read,
      // never permission to reopen a run or apply it to its replacement.
      if (stored?.run_id && stored.run_id === run) {
        if (result && (stored.cancel?.id !== request || stored.cancel?.state !== result)) throw new HttpError(409, 'Run already finished')
        return { job: stored }
      }
      if (result || (stored?.run_id && (!run || measured === null || at === null || at <= measured))) throw new HttpError(409, 'Wrong run')
      if (typeof run === 'string' && (await this.db.execute({ sql: 'SELECT 1 FROM retired_job_runs WHERE thread_id = ? AND id = ? AND run_id = ?', args: [thread, id, run] })).rows.length) throw new HttpError(409, 'Retired run')
      if (stored && at !== null && measured !== null && at < measured) return { job: stored, stale: true }
      // A finished job told done or failed again: the same job. Told to run again: a new one
      // under the old name.
      const anotherCard = stored?.message_id && messageId && stored.message_id !== messageId
      if (stored && !run && ended(state) && !anotherCard) {
        const job: Job = { ...stored, state, label: label ?? stored.label, value: value === undefined ? stored.value : value, max: max === undefined ? stored.max : max, unit: unit === undefined ? stored.unit : unit, detail: detail === undefined ? stored.detail : detail, error: error === undefined ? stored.error : error, message_id: messageId === undefined ? stored.message_id : messageId, updated_at: now }
        delete job.waiting
        await this.save({ job, botAt: at ?? measured, heard: tick, set: false, gaps: [] })
        this.tell(job)
        return { job }
      }
      if (!label && !stored) bad('label is needed for a new job')
      if (stored && ended(stored.state)) previous = stored
      const openHere = [...this.open.values()].filter((e) => e.job.thread_id === thread).length
      if (openHere >= MAX_OPEN_PER_THREAD) throw new HttpError(409, `This thread has ${MAX_OPEN_PER_THREAD} unfinished jobs: finish or delete one first`)
      entry = {
        job: { id, thread_id: thread, machine, label: (label ?? stored?.label)!, state: 'running', value: null, max: null, unit: null, detail: null, error: null, message_id: null, stale_after_s: DEFAULT_STALE_S, started_at: now, updated_at: now, ended_at: null },
        botAt: measured,
        heard: tick,
        set: false,
        gaps: [],
      }
    } else {
      entry = { ...entry, gaps: [...entry.gaps, tick - entry.heard].slice(-PACE_GAPS) }
    }
    const before = entry.job
    entry.job = {
      ...before,
      ...(typeof run === 'string' && { run_id: run, cancellable: !ended(state) && (capable ?? before.cancellable) === true }),
      state,
      label: label ?? before.label,
      value: value === undefined ? before.value : value,
      max: max === undefined ? before.max : max,
      unit: unit === undefined ? before.unit : unit,
      detail: detail === undefined ? before.detail : detail,
      error: result === 'cancelled' ? 'Cancelled' : error === undefined ? before.error : error,
      message_id: messageId === undefined ? before.message_id : messageId,
      stale_after_s: staleAfter ?? before.stale_after_s,
      updated_at: now,
      ended_at: ended(state) ? now : null,
    }
    // One that waits its turn makes no way, and its pace is counted from when it goes on.
    const { value: far, max: end } = entry.job
    entry.steps = state !== 'running' || waits || far === null || end === null ? [] : watched(entry.steps ?? [], { at: tick, value: far, max: end })
    const left = timeLeft(entry.steps, before.ends_at !== undefined)
    if (typeof left === 'number') entry.job.ends_at = steadyEnds({ from: before.started_at, to: now + left }, jobEnds(before)).to
    // A hub that has just started has seen no pace yet: what was known stands until it has.
    else if (left === null || entry.steps.length === 0 || (before.value ?? 0) > (far ?? 0) || !(before.ends_at! > now)) delete entry.job.ends_at
    // Each word says whether the job waits: a later one without it means it does not.
    if (waits && !ended(state)) entry.job.waiting = true
    else delete entry.job.waiting
    if (before.cancel && result === 'cancelled') entry.job.cancel = { id: before.cancel.id, state: 'cancelled' }
    else if (before.cancel && result === 'failed') entry.job.cancel = { id: before.cancel.id, state: 'failed', error: text('cancel_error', 500) || 'Cancellation failed' }
    else if (ended(state)) delete entry.job.cancel
    else if (before.cancel?.state === 'requested' && capable === false) throw new HttpError(409, 'Report a cancellation outcome first')
    entry.botAt = at ?? entry.botAt
    entry.set ||= staleAfter !== undefined
    entry.heard = tick
    await this.save(entry, previous)
    if (ended(state)) this.open.delete(k)
    else this.open.set(k, entry)
    this.syncWatch()
    this.tell(entry.job, !!result || before.cancellable !== entry.job.cancellable)
    return { job: entry.job }
  }
}
