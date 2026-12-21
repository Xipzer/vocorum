// Scheduled messages and reminders, per person.
// - A scheduled message is posted as its author at the set time (once, or on a
//   cron schedule in UTC), through the same checks as sending it by hand. In a
//   machine's channel or thread the agent takes it as a prompt, the way Kimaki's
//   own --send-at routines do.
// - A reminder notifies its owner about a message (or with a note) at the set
//   time, through the normal notification path.

import crypto from 'node:crypto'
import type http from 'node:http'
import { MessageFlags } from 'discord-api-types/v10'
import { HttpError } from './auth.ts'
import type { InStatement, ResultSet } from './sqlite.ts'
import { JSON_LIMIT, match, readBody, readJson, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'
import { messageText, type Viewer } from './client-api.ts'
import { isDelivery, type Delivery } from './agent-queues.ts'
import { P, THREAD_TYPES } from './access.ts'
import { hideSpoilers } from './spoiler-text.ts'

export type ScheduleKind = 'message' | 'reminder'
export type Schedule = {
  id: string
  user_id: string
  kind: ScheduleKind
  channel_id: string
  message_id: string | null
  content: string
  /** The IANA time zone the cron is read in; null is UTC. */
  zone: string | null
  /** Discord's message flags the message is sent with; only SuppressNotifications (@silent) is kept. */
  flags: number
  /** queue or fork: checked again when it is sent, and refused then rather than sent as an interrupt. */
  delivery: Delivery | null
  cron: string | null
  next_at: number | null
  status: 'pending' | 'done' | 'failed' | 'cancelled'
  last_run_at: number | null
  last_result: string | null
  created_at: number
}

const MAX_PER_PERSON = 100

// The occurrence a device saw when it acted on a schedule. Another device can snooze, dismiss or
// fire it first; then the write is refused, not redirected.
type Occurrence = { status: Schedule['status']; next_at: number | null; last_run_at: number | null }
const STATUSES = new Set(['pending', 'done', 'failed', 'cancelled'])
const instant = (v: unknown) => v === null || Number.isSafeInteger(v)
function expectation(value: unknown): Occurrence | null {
  if (value === undefined) return null
  const v = value as Record<string, unknown>
  if (!v || typeof v !== 'object' || !STATUSES.has(v['status'] as string) || !instant(v['next_at']) || !instant(v['last_run_at'])) {
    throw new HttpError(400, 'expect must name status, next_at and last_run_at')
  }
  return { status: v['status'] as Occurrence['status'], next_at: v['next_at'] as number | null, last_run_at: v['last_run_at'] as number | null }
}
const occurs = (row: Record<string, unknown>, e: Occurrence) =>
  row['status'] === e.status && (row['next_at'] == null ? null : Number(row['next_at'])) === e.next_at &&
  (row['last_run_at'] == null ? null : Number(row['last_run_at'])) === e.last_run_at
// A DELETE names its occurrence in an optional JSON body. Older clients send none, or a body that
// is not JSON: both keep the earlier behaviour, whatever its content type says. A request has a
// body only when it declares a length or a transfer encoding.
async function deleteExpectation(req: http.IncomingMessage) {
  const headers = req.headers ?? {}
  if (!(Number(headers['content-length'] ?? 0) > 0) && headers['transfer-encoding'] === undefined) return null
  const body = (await readBody(req, JSON_LIMIT)).toString('utf8')
  let value: unknown
  try {
    value = body.trim() ? JSON.parse(body) : undefined
  } catch {
    return null
  }
  return value && typeof value === 'object' ? expectation((value as Record<string, unknown>)['expect']) : null
}

// Answered as 409 with the viewer's row as it is now (client-api.ts).
export class ScheduleChanged extends Error {
  constructor(readonly schedule: unknown = null) {
    super('This reminder changed before your action. Here is the latest.')
  }
}
// What its person can still act on: a pending one, a reminder that fired, and one that failed.
const OPEN = "(status IN ('pending', 'failed') OR (kind = 'reminder' AND status = 'done'))"
// Compared under the write lock: a row that is gone or finished is left to the write, which then
// changes nothing and answers 404 as before.
const unchanged = (userId: string, id: string, expect: Occurrence | null) => (read: (input: InStatement) => ResultSet) => {
  if (!expect) return true
  const [row] = read({ sql: `SELECT status, next_at, last_run_at FROM schedules WHERE id = ? AND user_id = ? AND ${OPEN}`, args: [id, userId] }).rows
  if (row && !occurs(row, expect)) throw new ScheduleChanged()
  return true
}
const MAX_WAIT_MS = 60 * 60_000
const RETRY_MS = 5_000

// The receipt written with the message identifies this occurrence, not the
// whole series. Cancellation and retry must look for exactly the same key.
const occurrence = (s: Schedule) => ({
  channelId: s.channel_id, authorId: s.user_id,
  nonce: crypto.createHash('sha256').update(`${s.id}\0${s.next_at}`).digest('base64url').slice(0, 25),
})

// --- cron (minute hour day-of-month month day-of-week; UTC like Kimaki routines, or in a time zone)

// Day of week 0-7, where 7 is Sunday again.
const FIELDS: Array<[min: number, max: number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]

export function parseCron(expression: string): Array<Set<number>> | null {
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const sets: Array<Set<number>> = []
  for (const [index, part] of parts.entries()) {
    const [min, max] = FIELDS[index]!
    const set = new Set<number>()
    for (const item of part.split(',')) {
      const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(item)
      if (!m) return null
      const start = m[1] === '*' ? min : Number(m[1])
      const end = m[2] !== undefined ? Number(m[2]) : m[1] === '*' || m[3] !== undefined ? max : start
      const step = m[3] !== undefined ? Number(m[3]) : 1
      if (start < min || end > max || start > end || step < 1) return null
      for (let v = start; v <= end; v += step) set.add(index === 4 && v === 7 ? 0 : v)
    }
    sets.push(set)
  }
  return sets
}

const CLOCKS = new Map<string, Intl.DateTimeFormat>()

// A zone's wall clock at an instant, as the UTC timestamp that reads the same. Throws on an unknown zone.
function wallClock(at: number, zone: string) {
  let clock = CLOCKS.get(zone)
  if (!clock) CLOCKS.set(zone, (clock = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })))
  const part = Object.fromEntries(clock.formatToParts(at).map((p) => [p.type, Number(p.value)]))
  return Date.UTC(part['year']!, part['month']! - 1, part['day'], part['hour'], part['minute'], part['second'])
}

export function knownZone(zone: string) {
  try {
    wallClock(0, zone)
    return true
  } catch {
    return false
  }
}

// The first minute strictly after `after` that the expression matches, on the zone's clock when
// one is given. A local time the clocks skip runs an hour on; one they repeat runs once.
export function nextCron(expression: string, after: number, zone?: string | null): number | null {
  if (!zone) return nextMatch(expression, after)
  // Inside a repeated stretch every match up to its end has already run: at most a few hours of minutes.
  for (let wall = wallClock(after, zone), tries = 0; tries < 240; tries++) {
    const match = nextMatch(expression, wall)
    if (match === null) return null
    // The instants that could read `match` on the zone's clock, by its offset a day before and a
    // day after: the earlier one that does, or for a skipped time the one by the old offset.
    const [before, later] = [-86_400_000, 86_400_000].map((d) => match - (wallClock(match + d, zone) - (match + d))) as [number, number]
    const at = [before, later].filter((c) => wallClock(c, zone) === match).sort((x, y) => x - y)[0] ?? before
    if (at > after) return at
    wall = match
  }
  return null
}

function nextMatch(expression: string, after: number): number | null {
  const sets = parseCron(expression)
  if (!sets) return null
  const [minutes, hours, days, months, weekdays] = sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>]
  const anyDay = days.size === 31
  const anyWeekday = [0, 1, 2, 3, 4, 5, 6].every((d) => weekdays.has(d))
  const t = new Date(Math.floor(after / 60_000) * 60_000 + 60_000)
  // Within five years: an impossible date (30 February) ends the search quickly.
  const limit = after + 5 * 366 * 86_400_000
  for (let i = 0; i < 366 * 24 * 60 && t.getTime() <= limit; i++) {
    if (!months.has(t.getUTCMonth() + 1)) {
      t.setUTCMonth(t.getUTCMonth() + 1, 1)
      t.setUTCHours(0, 0, 0, 0)
      continue
    }
    // Like cron: with both day fields restricted, either one matching is enough.
    const dayOk = anyDay && anyWeekday ? true : anyDay ? weekdays.has(t.getUTCDay()) : anyWeekday ? days.has(t.getUTCDate()) : days.has(t.getUTCDate()) || weekdays.has(t.getUTCDay())
    if (!dayOk) {
      t.setUTCDate(t.getUTCDate() + 1)
      t.setUTCHours(0, 0, 0, 0)
      continue
    }
    if (!hours.has(t.getUTCHours())) {
      t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0)
      continue
    }
    if (minutes.has(t.getUTCMinutes())) return t.getTime()
    t.setTime(t.getTime() + 60_000)
  }
  return null
}

// A reminder as the client sees it.
function reminderOf(s: Schedule) {
  return { id: s.id, channel_id: s.channel_id, message_id: s.message_id, at: s.next_at ?? s.last_run_at, note: s.content || null, created_at: s.created_at }
}

// --- the scheduler

// A person's schedule revision: one count per person, raised in the same write as every change to
// their rows, so a list and a create can be ordered against each other. It holds no schedule data.
// Its epoch is new at every start: a restore, rollback or older Hub in between can lower or skip
// the count, and a client compares revisions only within one epoch.
const REVISIONS = 'CREATE TABLE IF NOT EXISTS schedule_revisions (user_id TEXT PRIMARY KEY, revision INTEGER NOT NULL)'
// Raised only when the statement before it in the batch changed a row.
const bump = (userId: string): InStatement => ({
  sql: 'INSERT INTO schedule_revisions (user_id, revision) SELECT ?, 1 WHERE changes() > 0 ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1 RETURNING revision',
  args: [userId],
})
const toSchedules = (result: ResultSet): Schedule[] => result.rows.map((r) => ({
    id: String(r['id']),
    user_id: String(r['user_id']),
    kind: String(r['kind']) as ScheduleKind,
    channel_id: String(r['channel_id']),
    message_id: r['message_id'] == null ? null : String(r['message_id']),
    content: String(r['content']),
    flags: Number(r['flags'] ?? 0),
    delivery: isDelivery(r['delivery']) ? r['delivery'] : null,
    cron: r['cron'] == null ? null : String(r['cron']),
    zone: r['zone'] == null ? null : String(r['zone']),
    next_at: r['next_at'] == null ? null : Number(r['next_at']),
    status: String(r['status']) as Schedule['status'],
    last_run_at: r['last_run_at'] == null ? null : Number(r['last_run_at']),
    last_result: r['last_result'] == null ? null : String(r['last_result']),
    created_at: Number(r['created_at']),
}))
const revisionOf = (result: ResultSet | undefined) => Number(result?.rows[0]?.['revision'] ?? 0)

export class Schedules {
  private timer: NodeJS.Timeout | null = null
  private look = 0
  private stopped = false
  private running: Promise<void> = Promise.resolve()
  private readonly changes = new Map<string, Promise<void>>()
  // What came of one that ran and could not be recorded: only the recording is tried again.
  private readonly unrecorded = new Map<string, { result: string; failed: boolean }>()

  readonly epoch = crypto.randomUUID()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  // Only the same person's same schedule waits for an in-flight post and its
  // result. Never hold a database transaction across a message send.
  private async inOrder<T>(userId: string, id: string, change: () => Promise<T>): Promise<T> {
    const key = `${userId}:${id}`
    const earlier = this.changes.get(key)
    const next = Promise.withResolvers<void>()
    this.changes.set(key, next.promise)
    try {
      await earlier
      return await change()
    } finally {
      next.resolve()
      if (this.changes.get(key) === next.promise) this.changes.delete(key)
    }
  }

  async start() {
    this.stopped = false
    await this.db.execute(`CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, channel_id TEXT NOT NULL,
      message_id TEXT, content TEXT NOT NULL DEFAULT '', cron TEXT, next_at INTEGER,
      status TEXT NOT NULL, last_run_at INTEGER, last_result TEXT, created_at INTEGER NOT NULL
    )`)
    await this.hub.store.addColumn('schedules', 'flags', 'INTEGER NOT NULL DEFAULT 0')
    await this.hub.store.addColumn('schedules', 'zone', 'TEXT')
    await this.hub.store.addColumn('schedules', 'delivery', 'TEXT')
    // When a failed one was due: its send's receipt is kept by that time (occurrence).
    await this.hub.store.addColumn('schedules', 'due_at', 'INTEGER')
    await this.db.execute(REVISIONS)
    this.arm()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stopped = true
  }

  private async rows(where: string, args: Array<string | number>) {
    return toSchedules(await this.db.execute({ sql: `SELECT * FROM schedules WHERE ${where}`, args }))
  }

  // The person's rows and their revision, read in one transaction.
  private async listed(userId: string, where: string, args: Array<string | number>) {
    const [revision, rows] = await this.db.batch([
      { sql: 'SELECT revision FROM schedule_revisions WHERE user_id = ?', args: [userId] },
      { sql: `SELECT * FROM schedules WHERE ${where}`, args },
    ], 'read')
    return { rows: toSchedules(rows!), revision: this.revision(revision) }
  }

  private revision(result: ResultSet | undefined) {
    return { revision: revisionOf(result), revision_epoch: this.epoch }
  }


  // Wakes at the next due time (at most an hour away, so clock changes are caught). After a look
  // or a run that failed it wakes again soon, so one failure neither ends the wakes nor repeats
  // without a pause.
  private arm(pause = 0) {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const look = ++this.look
    void this.db.execute("SELECT MIN(next_at) AS next FROM schedules WHERE status = 'pending'").then((r) => {
      const next = r.rows[0]?.['next'] == null ? null : Number(r.rows[0]!['next'])
      return next === null ? MAX_WAIT_MS : Math.max(pause, Math.min(MAX_WAIT_MS, next - Date.now()))
    }, (error) => {
      console.error('[schedules]', error)
      return RETRY_MS
    }).then((wait) => {
      // A later look has the newer answer.
      if (this.stopped || look !== this.look) return
      this.timer = setTimeout(() => {
        this.running = this.running.then(() => this.runDue()).then(() => this.arm(), (error) => {
          console.error('[schedules]', error)
          this.arm(RETRY_MS)
        })
      }, wait)
      this.timer.unref()
    })
  }

  // Runs everything due now (also used by tests). One that cannot be run or recorded does not keep
  // the others waiting; it is still due, and told of at the end.
  async runDue(now = Date.now()) {
    const pending = await this.rows("status = 'pending' AND next_at <= ? ORDER BY next_at", [now])
    if (!pending.length) return this.unrecorded.clear()
    // Take eligibility once for the sweep, outside the per-schedule lock.
    // Cancellation can still win while this snapshot is being collected.
    const eligible = new Set((await this.hub.store.listDevices()).filter(d => !d.revokedAt).map(d => this.hub.userOf(d)))
    const failures: unknown[] = []
    for (const due of pending) {
      const at = due.next_at
      if (at === null) continue
      await this.inOrder(due.user_id, due.id, async () => {
        // The sweep is a snapshot. Cancellation, a move or a previous sweep
        // can have retired this precise time while eligibility was checked.
        const [s] = await this.rows("id = ? AND user_id = ? AND status = 'pending' AND next_at = ?", [due.id, due.user_id, at])
        if (!s) return
        // The last device can be revoked after selection, including while
        // another post is finishing. Recheck this owner at dispatch.
        if (!eligible.has(s.user_id) || !await this.hasDevice(s.user_id)) {
          if (await this.settled(s)) return
          await this.db.batch([{ sql: "UPDATE schedules SET status = 'failed', due_at = next_at, next_at = NULL, last_run_at = ?, last_result = ? WHERE id = ? AND status = 'pending' AND next_at = ?", args: [now, 'No signed-in device', s.id, at] }, bump(s.user_id)], 'write')
          this.changed(s.user_id, s.id)
          return
        }
        const run = `${s.id} ${at}`
        let ran = this.unrecorded.get(run)
        if (!ran) {
          try {
            ran = { result: await this.fire(s), failed: false }
          } catch (error) {
            // The message can be in the chat although what followed it failed: then it was sent.
            const sent = s.kind === 'message' ? await this.hub.twin.sentBefore(occurrence(s)) : null
            ran = { result: sent ? `posted ${sent}` : error instanceof Error ? error.message : String(error), failed: !sent }
          }
          this.unrecorded.set(run, ran)
        }
        const { result, failed } = ran
        const next = s.cron ? nextCron(s.cron, Math.max(now, at), s.zone) : null
        const status = next !== null ? 'pending' : failed ? 'failed' : 'done'
        await this.db.batch([{ sql: "UPDATE schedules SET status = ?, due_at = ?, next_at = ?, last_run_at = ?, last_result = ? WHERE id = ? AND status = 'pending' AND next_at = ?", args: [status, status === 'failed' ? at : null, next, now, result.slice(0, 500), s.id, at] }, bump(s.user_id)], 'write')
        this.unrecorded.delete(run)
        this.changed(s.user_id, s.id)
      }).catch((error) => failures.push(error))
    }
    if (failures.length) throw new AggregateError(failures, `${failures.length} of ${pending.length} due could not be run or recorded: ${failures[0] instanceof Error ? failures[0].message : failures[0]}`)
  }

  // A one-off whose message is already in the chat (the hub stopped before it wrote that down) is
  // done, never sent again under another time.
  private async settled(s: Schedule) {
    if (s.kind !== 'message' || s.cron || s.next_at === null) return false
    const sent = await this.hub.twin.sentBefore(occurrence(s))
    if (!sent) return false
    await this.db.batch([{ sql: "UPDATE schedules SET status = 'done', next_at = NULL, last_run_at = next_at, last_result = ? WHERE id = ? AND status = 'pending' AND next_at = ?", args: [`posted ${sent}`, s.id, s.next_at] }, bump(s.user_id)], 'write')
    this.changed(s.user_id, s.id)
    return true
  }

  // Whether a failed message is in the chat after all: its own send's receipt, by the time it was
  // due. Null when the row is from before that time was kept.
  private async arrived(s: Schedule): Promise<boolean | null> {
    const [row] = (await this.db.execute({ sql: 'SELECT due_at FROM schedules WHERE id = ?', args: [s.id] })).rows
    if (row?.['due_at'] == null) return null
    return await this.hub.twin.sentBefore(occurrence({ ...s, next_at: Number(row['due_at']) })) !== null
  }

  private async hasDevice(userId: string) {
    return (await this.hub.store.listDevices()).some((d) => !d.revokedAt && this.hub.userOf(d) === userId)
  }

  private async fire(s: Schedule): Promise<string> {
    const viewer: Viewer = { userId: s.user_id, device: { id: 'schedule', name: 'schedule', userId: s.user_id, kind: 'web', createdAt: 0, lastSeenAt: null, revokedAt: null, local: false } }
    if (s.kind === 'message') {
      // One message per occurrence. Its send carries an id made of the schedule and the time it
      // was due, so the same due time run again (the hub stopped after posting and before the
      // schedule moved on) posts nothing new.
      const { nonce } = occurrence(s)
      try {
        const message = await this.hub.api.postMessage(viewer, s.channel_id, { content: s.content, flags: s.flags, nonce, enforce_nonce: true, ...(s.delivery && { delivery: s.delivery }) })
        return `posted ${message.id}`
      } catch (error) {
        if (error instanceof HttpError && error.status === 410) return 'posted, and deleted since'
        throw error
      }
    }
    // A reminder: only about something the person can still see.
    if (!(await this.hub.access.listed(s.user_id, s.channel_id))) throw new Error('The channel is no longer visible')
    const { payload, excerpt } = await this.reminder(s)
    await this.hub.notifications.pushAll(payload, { userId: s.user_id, reminderExcerpt: excerpt, about: s.id })
    this.hub.events.send('REMINDER_DUE', { reminder: { ...reminderOf(s), due: true } }, { userId: s.user_id })
    return 'reminded'
  }

  private async reminder(s: Schedule) {
    const where = await this.hub.notifications.chain(s.channel_id)
    // The excerpt the list shows, under the same checks: a note the person wrote wins.
    const [row] = !s.content && s.message_id ? await this.withMessages(s.user_id, [s]) : []
    const body = s.content || row?.message?.content || 'Reminder'
    const payload = { kind: 'reminder' as const, title: 'Reminder', body, tag: `reminder-${s.id}`, url: `/?channel=${s.channel_id}${s.message_id ? `&message=${s.message_id}` : ''}`, channel_id: s.channel_id, guild_id: where?.guildId ?? null, message_id: s.message_id }
    return { payload, excerpt: !!row?.message }
  }

  // The alert of a reminder for a device that was away when it was due (owed-alerts.ts): none once
  // it was dismissed or put off. One that is due this moment is still pending.
  async reminderAgain(userId: string, id: string) {
    const [s] = await this.rows("id = ? AND user_id = ? AND kind = 'reminder' AND (status = 'done' OR (status = 'pending' AND next_at <= ?))", [id, userId, Date.now()])
    if (!s) return null
    const { payload, excerpt } = await this.reminder(s)
    return this.hub.notifications.reminderSeen(payload, userId, excerpt)
  }

  private changed(userId: string, id: string) {
    // A late pending update must not put a cancelled repeat back in Agents.
    void this.inOrder(userId, id, async () => {
      const [s] = await this.withMessages(userId, await this.rows('id = ? AND user_id = ?', [id, userId]))
      if (s) this.hub.events.send('SCHEDULE_UPDATE', s, { userId })
    })
  }

  private async cancel(userId: string, id: string, expect: Occurrence | null = null) {
    const [s] = await this.rows("id = ? AND user_id = ? AND kind = 'message'", [id, userId])
    // A restart can leave a committed send whose schedule still looks pending.
    // Keep that occurrence's receipt even if the user stops all future ones.
    const posted = s?.status === 'pending' && s.next_at !== null ? await this.hub.twin.sentBefore(occurrence(s)) : null
    const update: InStatement = posted && s
      ? { sql: "UPDATE schedules SET status = ?, next_at = NULL, last_run_at = next_at, last_result = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND next_at = ?", args: [s.cron ? 'cancelled' : 'done', `posted ${posted}`, id, userId, s.next_at] }
      : { sql: `UPDATE schedules SET status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE 'dismissed' END, next_at = NULL WHERE id = ? AND user_id = ? AND ${OPEN}`, args: [id, userId] }
    const [result] = await this.db.batch([update, bump(userId)], 'write', unchanged(userId, id, expect)) as [ResultSet, ResultSet]
    if (result.rowsAffected) {
      this.arm()
      this.changed(userId, id)
    }
    if (s?.status === 'done' || (posted && !s?.cron)) throw new HttpError(404, 'This message has already been posted.')
    if (!result.rowsAffected) throw new HttpError(404, 'Unknown schedule')
    return { cancelled: id }
  }

  // A refused occurrence answers with the viewer's row as it is now, read after the rollback.
  private async current<T>(userId: string, id: string, change: () => Promise<T>): Promise<T> {
    try {
      return await change()
    } catch (error) {
      if (!(error instanceof ScheduleChanged)) throw error
      const [now] = await this.withMessages(userId, await this.rows('id = ? AND user_id = ?', [id, userId]))
      throw new ScheduleChanged(now ?? null)
    }
  }

  // The message a reminder is about, as a short excerpt, when the person can still see it.
  private async withMessages(userId: string, rows: Schedule[]) {
    const ids = [...new Set(rows.flatMap((r) => (r.message_id ? [r.message_id] : [])))]
    if (!ids.length) return rows.map((r) => ({ ...r, message: null }))
    const messages = await this.hub.twin.prisma.message.findMany({ where: { id: { in: ids } }, select: { id: true, channelId: true, authorId: true, content: true } })
    const authors = new Map((await this.hub.twin.prisma.user.findMany({ where: { id: { in: [...new Set(messages.map((m) => m.authorId))] } },
      select: { id: true, username: true, globalName: true } })).map((u) => [u.id, u]))
    const byId = new Map(messages.map((m) => [m.id, m]))
    // Only the message in the reminder's own channel, and only while the person may read its
    // history now: checked after both reads, for reminders saved before this version too.
    const view = await this.hub.access.view(userId)
    return rows.map((r) => {
      const m = r.message_id ? byId.get(r.message_id) : undefined
      if (!m || m.channelId !== r.channel_id || !((view.listed.get(m.channelId) ?? 0n) & P.READ_MESSAGE_HISTORY)) return { ...r, message: null }
      const author = authors.get(m.authorId)
      // A closing spoiler mark can lie beyond the excerpt: hide spoilers on the whole text first.
      return { ...r, message: { content: hideSpoilers(m.content).replace(/\s+/g, ' ').trim().slice(0, 160), author: author ? { id: author.id, username: author.username, global_name: author.globalName ?? null } : null } }
    })
  }

  // A new schedule and a fired reminder returning to pending both take a slot.
  // Decide from the row under the write lock: it may have fired or been dismissed
  // while the request body was being read. A pending row already has its slot.
  private async writePending(userId: string, change: { insert: InStatement } | { id: string; at: number; reminderOnly: boolean; expect: Occurrence | null }) {
    const statement = 'insert' in change ? change.insert : {
      sql: "UPDATE schedules SET status = 'pending', next_at = ?, due_at = NULL WHERE id = ? AND user_id = ?",
      args: [change.at, change.id, userId],
    }
    const [, revision] = await this.db.batch([statement, bump(userId)], 'write', read => {
      if ('id' in change) {
        const [row] = read({
          sql: `SELECT kind, cron, status, next_at, last_run_at FROM schedules WHERE id = ? AND user_id = ?
                AND ${OPEN}`,
          args: [change.id, userId],
        }).rows
        if (!row || (change.reminderOnly ? row['kind'] !== 'reminder' : row['cron'] !== null)) {
          throw new HttpError(404, change.reminderOnly ? 'Unknown reminder' : 'Unknown schedule')
        }
        if (change.expect && !occurs(row, change.expect)) throw new ScheduleChanged()
        if (row['status'] === 'pending') return true
      }
      const count = read({ sql: "SELECT COUNT(*) AS n FROM schedules WHERE user_id = ? AND status = 'pending'", args: [userId] }).rows[0]!
      if (Number(count['n']) >= MAX_PER_PERSON) throw new HttpError(429, `At most ${MAX_PER_PERSON} pending schedules`)
      return true
    })
    return this.revision(revision)
  }

  async create(v: Viewer, body: Record<string, unknown>) {
    const kind = body['kind'] === 'reminder' ? 'reminder' : body['kind'] === 'message' ? 'message' : null
    if (!kind) throw new HttpError(400, 'kind must be message or reminder')
    const channelId = typeof body['channel_id'] === 'string' && /^\d{1,20}$/.test(body['channel_id']) ? body['channel_id'] : null
    if (!channelId) throw new HttpError(404, 'Unknown channel')
    const channel = await this.hub.access.viewable(v.userId, channelId)
    const content = kind === 'message' ? messageText(body['content']) : typeof body['content'] === 'string' ? body['content'] : ''
    const flags = kind === 'message' ? Number(body['flags']) & MessageFlags.SuppressNotifications : 0
    const messageId = typeof body['message_id'] === 'string' && /^\d{1,20}$/.test(body['message_id']) ? body['message_id'] : null
    const delivery = body['delivery'] === undefined || body['delivery'] === null ? null : kind === 'message' && isDelivery(body['delivery']) ? body['delivery'] : null
    if (body['delivery'] != null && !delivery) throw new HttpError(400, 'delivery must be queue or fork, on a message')
    // Only a thread can ever take one; whether its agent does is asked when it is sent.
    if (delivery && !THREAD_TYPES.has(channel.type)) throw new HttpError(409, 'Only a thread takes a queued or forked message')
    if (kind === 'message') {
      if (!content.trim()) throw new HttpError(400, 'content is required')
      if (!(await this.hub.access.can(v.userId, channelId, THREAD_TYPES.has(channel.type) ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES))) throw new HttpError(403, 'You cannot send messages here')
    }
    if (kind === 'reminder' && messageId) {
      const target = await this.hub.twin.prisma.message.findUnique({ where: { id: messageId } })
      if (!target || target.channelId !== channelId) throw new HttpError(404, 'Unknown message')
    }
    const cron = typeof body['cron'] === 'string' && body['cron'].trim() ? body['cron'].trim() : null
    const at = typeof body['at'] === 'number' ? body['at'] : typeof body['at'] === 'string' ? Date.parse(body['at']) : NaN
    let next: number | null
    const zone = cron && typeof body['zone'] === 'string' && body['zone'] ? body['zone'].slice(0, 64) : null
    if (cron) {
      if (!parseCron(cron)) throw new HttpError(400, 'cron must be five fields: minute hour day month weekday')
      if (zone && !knownZone(zone)) throw new HttpError(400, 'zone must be an IANA time zone, like Europe/London')
      next = nextCron(cron, Date.now(), zone)
      if (next === null) throw new HttpError(400, 'cron never matches a date')
    } else {
      if (!Number.isFinite(at) || at < Date.now() - 60_000) throw new HttpError(400, 'at must be a time in the future')
      next = at
    }
    const id = crypto.randomUUID()
    const revision = await this.writePending(v.userId, { insert: {
      sql: "INSERT INTO schedules (id, user_id, kind, channel_id, message_id, content, flags, delivery, cron, zone, next_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
      args: [id, v.userId, kind, channelId, messageId, content, flags, delivery, cron, zone, next, Date.now()],
    } })
    this.arm()
    this.changed(v.userId, id)
    // The row with the person's revision as of this write, never from a later read.
    const [row] = await this.rows('id = ?', [id])
    return { ...row!, ...revision }
  }

  // /client/reminders: the reminder view of the same rows. A fired reminder
  // stays listed (due: true) until it is deleted (done) or snoozed (PATCH at).
  private async reminders(req: http.IncomingMessage, pathname: string, v: Viewer) {
    const method = req.method ?? 'GET'
    if (pathname === '/client/reminders' && method === 'GET') {
      const { rows, revision } = await this.listed(v.userId, "user_id = ? AND kind = 'reminder' AND cron IS NULL AND status IN ('pending', 'done') ORDER BY COALESCE(next_at, last_run_at)", [v.userId])
      return { reminders: rows.map((s) => ({ ...reminderOf(s), due: s.status === 'done' })), ...revision }
    }
    if (pathname === '/client/reminders' && method === 'POST') {
      const body = await readJson(req)
      const created = await this.create(v, { kind: 'reminder', channel_id: body['channel_id'], message_id: body['message_id'], content: typeof body['note'] === 'string' ? body['note'] : '', at: body['at'] })
      const reminder = { ...reminderOf(created), due: false }
      this.hub.events.send('REMINDER_CREATE', reminder, { userId: v.userId })
      return { ...reminder, revision: created.revision, revision_epoch: created.revision_epoch }
    }
    const params = match('/client/reminders/:id', pathname)
    const [row] = params ? await this.rows("id = ? AND user_id = ? AND kind = 'reminder' AND status IN ('pending', 'done')", [params['id']!, v.userId]) : []
    if (!params || !row) throw new HttpError(404, 'Unknown reminder')
    if (method === 'DELETE') {
      const expect = await deleteExpectation(req)
      await this.current(v.userId, row.id, () => this.db.batch([{ sql: "UPDATE schedules SET status = 'cancelled', next_at = NULL WHERE id = ?", args: [row.id] }, bump(v.userId)], 'write', unchanged(v.userId, row.id, expect)))
      this.arm()
      this.hub.events.send('REMINDER_DELETE', { id: row.id }, { userId: v.userId })
      return { deleted: row.id }
    }
    if (method === 'PATCH') {
      const body = await readJson(req)
      const at = typeof body['at'] === 'number' ? body['at'] : typeof body['at'] === 'string' ? Date.parse(body['at']) : NaN
      if (!Number.isFinite(at) || at < Date.now() - 60_000) throw new HttpError(400, 'at must be a time in the future')
      const expect = expectation(body['expect'])
      await this.current(v.userId, row.id, () => this.writePending(v.userId, { id: row.id, at, reminderOnly: true, expect }))
      this.arm()
      const [updated] = await this.rows('id = ?', [row.id])
      const reminder = { ...reminderOf(updated!), due: false }
      this.hub.events.send('REMINDER_UPDATE', reminder, { userId: v.userId })
      return reminder
    }
    throw new HttpError(405, 'Method not allowed')
  }

  // /client/schedules (scheduled messages and reminders) and /client/reminders: the viewer's own only.
  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname === '/client/reminders' || pathname.startsWith('/client/reminders/')) return this.reminders(req, pathname, v)
    if (!pathname.startsWith('/client/schedules')) return undefined
    const method = req.method ?? 'GET'
    if (pathname === '/client/schedules' && method === 'GET') {
      // A message that was sent leaves after a day: a screen that was just too late to cancel it still
      // finds its receipt here.
      const { rows, revision } = await this.listed(v.userId, "user_id = ? AND status NOT IN ('cancelled', 'dismissed') AND (kind = 'reminder' OR status != 'done' OR last_run_at > ?) ORDER BY COALESCE(next_at, last_run_at)", [v.userId, Date.now() - 86_400_000])
      return { schedules: await this.withMessages(v.userId, rows), ...revision }
    }
    if (pathname === '/client/schedules' && method === 'POST') return this.create(v, await readJson(req, TEXT_LIMIT))
    const params = match('/client/schedules/:id', pathname)
    // Cancels a pending one; a reminder that already fired, or anything that failed, is dismissed (done on every device).
    if (params && method === 'DELETE') {
      const id = params['id']!
      const expect = await deleteExpectation(req)
      return this.inOrder(v.userId, id, () => this.current(v.userId, id, () => this.cancel(v.userId, id, expect)))
    }
    // A new time: snoozes a fired reminder (back to pending), or moves a one-off that is pending or failed.
    if (params && method === 'PATCH') {
      const body = await readJson(req)
      const at = typeof body['at'] === 'number' ? body['at'] : typeof body['at'] === 'string' ? Date.parse(body['at']) : NaN
      if (!Number.isFinite(at) || at < Date.now() - 60_000) throw new HttpError(400, 'at must be a time in the future')
      const id = params['id']!
      const expect = expectation(body['expect'])
      return this.inOrder(v.userId, id, () => this.current(v.userId, id, async () => {
        const [s] = await this.rows('id = ? AND user_id = ?', [id, v.userId])
        // A send that is running was waited for (inOrder). One that arrived is not sent again under
        // a new time; where that cannot be known, the person says so (`may_have_sent`).
        if (s && await this.settled(s)) throw new HttpError(409, 'This message has already been posted.')
        if (s?.kind === 'message' && s.status === 'failed') {
          const arrived = await this.arrived(s)
          if (arrived) throw new HttpError(409, 'This message has already been posted.')
          if (arrived === null && body['may_have_sent'] !== true) throw new HttpError(409, 'This message may have been sent.')
        }
        await this.writePending(v.userId, { id, at, reminderOnly: false, expect })
        this.arm()
        this.changed(v.userId, id)
        return (await this.withMessages(v.userId, await this.rows('id = ?', [id])))[0]
      }))
    }
    throw new HttpError(404, 'Not found')
  }
}
