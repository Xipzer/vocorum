// Long jobs of a thread (a download, a copy, a training run) as a card that updates with no model
// turn: a script on the thread's machine tells its hub bot how far the job is, the bot tells the hub,
// and the windows that show the thread get each change as THREAD_JOB (docs/live-jobs.md). Jobs are
// stored, so a hub update loses none. The hub itself calls a job stalled when nothing came for
// stale_after_s, or for a job that sets none, three of its own recent intervals: a dead script or a
// dead machine cannot say so.

import type http from 'node:http'
import { THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { readBody, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './workspace-board.ts'

export const JOBS_FEATURE = 'jobs'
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

// set: the job chose its stale_after_s. gaps: ms between its last few reports.
type Open = { job: Job; botAt: number | null; heard: number; set: boolean; gaps: number[] }
type Pace = { sent: number; state: JobState; timer: NodeJS.Timeout | null }

export class Jobs {
  // Unfinished jobs, for the stall watch; finished ones are read from the store.
  private readonly open = new Map<string, Open>()
  private readonly pace = new Map<string, Pace>()
  private timer: NodeJS.Timeout | null = null
  private started = false

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  // A job that ran when the hub stopped is as it was. Its bot could not reach the hub meanwhile, so
  // the wait for its next word starts now.
  async start() {
    this.started = true
    for (const statement of SCHEMA) await this.db.execute(statement)
    if (!(await this.db.execute('PRAGMA table_info(jobs)')).rows.some((r) => r['name'] === 'stale_set')) await this.db.execute('ALTER TABLE jobs ADD COLUMN stale_set INTEGER NOT NULL DEFAULT 0')
    const now = Date.now()
    const rows = await this.db.execute('SELECT json, bot_at, stale_set FROM jobs WHERE ended = 0')
    for (const r of rows.rows) {
      const job = JSON.parse(String(r['json'])) as Job
      this.open.set(key(job.thread_id, job.id), { job, botAt: r['bot_at'] === null ? null : Number(r['bot_at']), heard: now, set: Number(r['stale_set']) === 1, gaps: [] })
    }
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
    this.syncWatch()
    for (const p of this.pace.values()) if (p.timer) clearTimeout(p.timer)
    this.pace.clear()
  }

  // now: a later time, for tests.
  async sweep(now = Date.now()) {
    for (const entry of this.open.values()) {
      if (entry.job.state !== 'running' || now - entry.heard < staleMs(entry)) continue
      entry.job = { ...entry.job, state: 'stalled' }
      await this.save(entry)
      this.tell(entry.job)
    }
  }

  private async save(entry: Open, previous?: Job) {
    const write = (j: Job, at: number | null, set: boolean) => ({
      sql: 'INSERT INTO jobs (thread_id, id, machine, json, ended, bot_at, stale_set) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (thread_id, id) DO UPDATE SET machine = excluded.machine, json = excluded.json, ended = excluded.ended, bot_at = excluded.bot_at, stale_set = excluded.stale_set',
      args: [j.thread_id, j.id, j.machine, JSON.stringify(j), ended(j.state) ? 1 : 0, at, set ? 1 : 0],
    })
    const current = write(entry.job, entry.botAt, entry.set)
    if (previous?.message_id && previous.message_id !== entry.job.message_id) {
      // A compact outcome has no counts in its text. Keep the old message's
      // result under a key outside the bot id alphabet, in the same transaction.
      const history = { ...previous, id: `@${previous.message_id}` }
      await this.db.batch([write(history, null, false), current], 'write')
      this.tell(history)
    } else await this.db.execute(current)
  }

  // A change of state goes at once; progress within the same state at most once a second, the
  // newest last.
  private tell(job: Job) {
    const k = key(job.thread_id, job.id)
    const p = this.pace.get(k) ?? { sent: 0, state: job.state, timer: null }
    this.pace.set(k, p)
    const send = () => {
      if (p.timer) clearTimeout(p.timer)
      p.timer = null
      const current = this.open.get(k)?.job ?? job
      p.sent = Date.now()
      p.state = current.state
      this.hub.events.send('THREAD_JOB', { thread_id: current.thread_id, job: current }, { channelId: current.thread_id })
      if (ended(current.state)) this.pace.delete(k)
    }
    const wait = p.sent + EVENT_GAP_MS - Date.now()
    if (job.state !== p.state || wait <= 0) return send()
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

  // The thread is gone, or the message a card stood for.
  async removed(thread: string, messageId?: string) {
    const { jobs } = await this.read(thread)
    for (const job of jobs) if (!messageId || job.message_id === messageId) await this.drop(job, messageId !== undefined)
  }

  private async drop(job: Job, tell: boolean) {
    const k = key(job.thread_id, job.id)
    const p = this.pace.get(k)
    if (p?.timer) clearTimeout(p.timer)
    this.pace.delete(k)
    this.open.delete(k)
    this.syncWatch()
    await this.db.execute({ sql: 'DELETE FROM jobs WHERE thread_id = ? AND id = ?', args: [job.thread_id, job.id] })
    if (tell) this.hub.events.send('THREAD_JOB', { thread_id: job.thread_id, id: job.id, deleted: true }, { channelId: job.thread_id })
  }

  private async thread(machine: string, id: string) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { type: true, guildId: true } })
    if (!channel || !THREAD_TYPES.has(channel.type) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    // Another machine's thread: only the machine whose agent works there reports its jobs.
    const owner = this.hub.sessions.summaryOf(id)?.machine
    if (owner && owner !== machine) throw new HttpError(403, "This thread is another machine's")
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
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
    const k = key(thread, id)
    if (req.method === 'DELETE') {
      const job = (await this.read(thread)).jobs.find((j) => j.id === id)
      if (job && job.machine !== machine) throw new HttpError(403, "This job is another machine's")
      if (job) await this.drop(job, true)
      return {}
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

    const now = Date.now()
    let entry = this.open.get(k)
    let previous: Job | undefined
    if (entry && entry.job.machine !== machine) throw new HttpError(409, 'Another machine reports this job')
    // Out of order: the newer state is already there.
    if (entry && at !== null && entry.botAt !== null && at < entry.botAt) return { job: entry.job, stale: true }
    if (!entry) {
      // Finished jobs leave the open map. Their last measured time must still
      // fence delayed progress and outcomes, even across a hub restart.
      const row = (await this.db.execute({ sql: 'SELECT json, bot_at FROM jobs WHERE thread_id = ? AND id = ?', args: [thread, id] })).rows[0]
      const stored = row ? JSON.parse(String(row['json'])) as Job : undefined
      const measured = row?.['bot_at'] == null ? null : Number(row['bot_at'])
      if (stored && stored.machine !== machine) throw new HttpError(409, 'Another machine reports this job')
      if (stored && at !== null && measured !== null && at < measured) return { job: stored, stale: true }
      // A finished job told done or failed again: the same job. Told to run again: a new one
      // under the old name.
      const anotherCard = stored?.message_id && messageId && stored.message_id !== messageId
      if (stored && ended(state) && !anotherCard) {
        const job: Job = { ...stored, state, label: label ?? stored.label, value: value === undefined ? stored.value : value, max: max === undefined ? stored.max : max, unit: unit === undefined ? stored.unit : unit, detail: detail === undefined ? stored.detail : detail, error: error === undefined ? stored.error : error, message_id: messageId === undefined ? stored.message_id : messageId, updated_at: now }
        await this.save({ job, botAt: at ?? measured, heard: now, set: false, gaps: [] })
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
        heard: now,
        set: false,
        gaps: [],
      }
      this.open.set(k, entry)
      this.syncWatch()
    } else {
      entry.gaps = [...entry.gaps, now - entry.heard].slice(-PACE_GAPS)
    }
    const before = entry.job
    entry.job = {
      ...before,
      state,
      label: label ?? before.label,
      value: value === undefined ? before.value : value,
      max: max === undefined ? before.max : max,
      unit: unit === undefined ? before.unit : unit,
      detail: detail === undefined ? before.detail : detail,
      error: error === undefined ? before.error : error,
      message_id: messageId === undefined ? before.message_id : messageId,
      stale_after_s: staleAfter ?? before.stale_after_s,
      updated_at: now,
      ended_at: ended(state) ? now : null,
    }
    entry.botAt = at ?? entry.botAt
    entry.set ||= staleAfter !== undefined
    entry.heard = now
    await this.save(entry, previous)
    this.tell(entry.job)
    if (ended(state)) {
      this.open.delete(k)
      this.syncWatch()
    }
    return { job: entry.job }
  }
}
