// Thread names that last (docs/thread-names.md): every title a thread has had, kept so the first
// one stays findable after renames; a one-line role under the name; and the thread's lifecycle
// (live, routine, done), which the hub works out itself. Devices get the three in /client/state
// and in THREAD_CREATE and THREAD_UPDATE.

import type http from 'node:http'
import { channelToAPI } from 'discord-digital-twin/src/serializers'
import { THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { readBody, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'

export const THREAD_NAMES_FEATURE = 'thread-names'
export type Lifecycle = 'live' | 'routine' | 'done'
export type ThreadNameFields = { original_title: string | null; title_history: Array<{ name: string; at: string }>; role_line: string | null; lifecycle: Lifecycle | null; output: boolean }
type Title = { name: string; at: number }

const bad = (message: string): never => {
  throw new HttpError(400, message)
}
const SNOWFLAKE = /^\d{1,20}$/
// Discord's epoch: a thread's id says when it was made.
const createdAt = (id: string) => Number((BigInt(id) >> 22n) + 1420070400000n)

export class ThreadNames {
  private titles = new Map<string, Title[]>()
  private roles = new Map<string, string>()
  private routines = new Set<string>()
  // Threads whose bot says they only report: shown as an output feed to whoever has not chosen otherwise.
  private outputs = new Set<string>()
  // The lifecycle devices were last told, so a change is sent once.
  private told = new Map<string, Lifecycle | null>()
  // Those a device read as live (/client/state), told or not, as after a start of the hub: it hears of the end.
  private read = new Set<string>()

  constructor(private readonly hub: Hub) {}

  async start() {
    const db = this.hub.store.db
    await db.execute('CREATE TABLE IF NOT EXISTS thread_titles (thread TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (thread, at, name))')
    await db.execute('CREATE TABLE IF NOT EXISTS thread_meta (thread TEXT PRIMARY KEY, role_line TEXT, routine INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0)')
    if (!(await db.execute('PRAGMA table_info(thread_meta)')).rows.some((r) => r['name'] === 'output')) await db.execute('ALTER TABLE thread_meta ADD COLUMN output INTEGER NOT NULL DEFAULT 0')
    this.titles.clear()
    for (const r of (await db.execute('SELECT thread, name, at FROM thread_titles ORDER BY at, rowid')).rows) {
      const thread = String(r['thread'])
      this.titles.set(thread, [...(this.titles.get(thread) ?? []), { name: String(r['name']), at: Number(r['at']) }])
    }
    for (const r of (await db.execute('SELECT thread, role_line, routine, output FROM thread_meta')).rows) {
      const thread = String(r['thread'])
      if (r['role_line'] != null) this.roles.set(thread, String(r['role_line']))
      if (Number(r['routine'])) this.routines.add(thread)
      if (Number(r['output'])) this.outputs.add(thread)
    }
  }

  // Made or renamed as the hub ended: the name was kept, and not that the thread had it. One that
  // came before the last title kept is from a hub that kept none.
  async missed() {
    const last = Math.max(0, ...[...this.titles.values()].map((list) => list.at(-1)!.at)) - 60_000
    if (last < 0) return
    const rows = await this.hub.twin.prisma.channel.findMany({ where: { type: { in: [...THREAD_TYPES] } }, select: { id: true, name: true, createdAt: true } })
    const now = Date.now()
    const missed = rows.flatMap(({ id, name, createdAt: came }) => {
      const known = this.titles.get(id)?.at(-1)
      if (!name || known?.name === name || (!known && +came < last)) return []
      return [{ thread: id, name, at: known ? now : +came }]
    })
    if (missed.length) await this.save(missed)
  }

  // One title per thread in a committed channel batch. Keep new names together
  // so the import does not wait for a disk sync for every thread.
  async seen(rows: { thread: string; name: string }[], at = Date.now()) {
    const changed = rows.filter(({ thread, name }) => this.titles.get(thread)?.at(-1)?.name !== name)
    if (!changed.length) return
    await this.save(changed.map(({ thread, name }) => ({ thread, name, at })))
  }

  private async save(rows: (Title & { thread: string })[]) {
    await this.hub.store.db.batch(rows.map(({ thread, name, at }) => ({
      sql: 'INSERT OR IGNORE INTO thread_titles (thread, name, at) VALUES (?, ?, ?)', args: [thread, name, at],
    })), 'write')
    for (const { thread, name, at } of rows) {
      const list = [...(this.titles.get(thread) ?? []), { name, at }].sort((a, b) => a.at - b.at)
      this.titles.set(thread, list)
    }
  }

  lifecycle(thread: string, archived: boolean): Lifecycle | null {
    if (archived) return 'done'
    // The state its row has: by the messages alone it could be over, or go on, and nobody would be told of it.
    const summary = this.hub.sessions.toldOf(thread)
    if (summary?.state === 'busy' || (summary?.queued ?? 0) > 0) return 'live'
    return this.routines.has(thread) ? 'routine' : null
  }

  /** All that `fields` are made of: the same parts give the same fields. */
  parts(thread: string, archived: boolean): readonly unknown[] {
    const life = this.lifecycle(thread, archived)
    if (life === 'live') this.read.add(thread)
    return [this.titles.get(thread), this.roles.get(thread), life, this.outputs.has(thread)]
  }

  fields(thread: string, archived: boolean): ThreadNameFields {
    const list = this.titles.get(thread) ?? []
    return {
      original_title: list[0]?.name ?? null,
      title_history: list.map((t) => ({ name: t.name, at: new Date(t.at).toISOString() })),
      role_line: this.roles.get(thread) ?? null,
      lifecycle: this.lifecycle(thread, archived),
      output: this.outputs.has(thread),
    }
  }

  // Every title of the threads, for search's in: (a thread is found by a name it had).
  everCalled(name: string) {
    const wanted = name.toLowerCase()
    return [...this.titles].filter(([, list]) => list.some((t) => t.name.toLowerCase() === wanted)).map(([thread]) => thread)
  }

  // The thread's session changed (busy, queued, idle): devices hear of a new lifecycle once.
  async sessionChanged(thread: string) {
    if (!this.told.has(thread) && !this.hub.sessions.summaryOf(thread)) return
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread } })
    if (!channel || !THREAD_TYPES.has(channel.type)) return
    const now = this.lifecycle(thread, Boolean(channel.archived))
    const over = now !== 'live' && this.read.delete(thread)
    // Not told yet: devices read it with /client/state, so only a lifecycle is news.
    if (!over && (this.told.has(thread) ? this.told.get(thread) === now : now === null)) return
    this.announce(channel)
  }

  private announce(channel: Parameters<typeof channelToAPI>[0]) {
    const data = { ...channelToAPI(channel), ...this.fields(channel.id, Boolean(channel.archived)) }
    this.told.set(channel.id, data.lifecycle)
    this.hub.events.inOrder(async () => {
      const [row] = await this.hub.boards.withoutCarriers([data])
      this.hub.events.send('THREAD_UPDATE', row, { channelId: channel.id })
    })
  }

  async setRole(thread: string, role: string | null) {
    const line = role === null ? null : role.replace(/\s+/g, ' ').trim() || null
    if (line === null) this.roles.delete(thread)
    else this.roles.set(thread, line)
    await this.saveMeta(thread)
    await this.changed(thread)
  }

  private async saveMeta(thread: string) {
    await this.hub.store.db.execute({
      sql: 'INSERT INTO thread_meta (thread, role_line, routine, output) VALUES (?, ?, ?, ?) ON CONFLICT(thread) DO UPDATE SET role_line = excluded.role_line, routine = excluded.routine, output = excluded.output',
      args: [thread, this.roles.get(thread) ?? null, this.routines.has(thread) ? 1 : 0, this.outputs.has(thread) ? 1 : 0],
    })
  }

  private async changed(thread: string) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread } })
    if (channel) this.announce(channel)
  }

  // A thread is gone: what was kept about it goes too.
  async removed(thread: string) {
    this.titles.delete(thread)
    this.roles.delete(thread)
    this.routines.delete(thread)
    this.outputs.delete(thread)
    this.told.delete(thread)
    await this.hub.store.db.execute({ sql: 'DELETE FROM thread_titles WHERE thread = ?', args: [thread] })
    await this.hub.store.db.execute({ sql: 'DELETE FROM thread_meta WHERE thread = ?', args: [thread] })
  }

  // A machine's hub bot: PUT /hub/threads/:id/meta {role_line?, routine?, output?} for a thread in its
  // servers, and POST /hub/threads/titles {titles: [{thread, name, at?}]}, once, for the first
  // titles of threads renamed before the hub kept them.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    if (req.method === 'POST' && pathname === '/hub/threads/titles') {
      const body = await json(req)
      const titles = Array.isArray(body['titles']) ? (body['titles'] as unknown[]) : bad('titles must be a list')
      let added = 0
      for (const item of titles) {
        const entry = item && typeof item === 'object' ? (item as Record<string, unknown>) : bad('each title must be an object')
        const thread = typeof entry['thread'] === 'string' && SNOWFLAKE.test(entry['thread']) ? entry['thread'] : bad('thread must be an id')
        const name = typeof entry['name'] === 'string' && entry['name'].trim() ? entry['name'].trim() : bad('name must be text')
        const at = entry['at'] === undefined ? createdAt(thread) : typeof entry['at'] === 'string' && !Number.isNaN(Date.parse(entry['at'])) ? Date.parse(entry['at']) : bad('at must be an ISO time')
        if (!(await this.threadOf(thread, machine))) continue
        const list = this.titles.get(thread) ?? []
        // Only a title from before what the hub has: what it saw itself stays.
        if (list.some((t) => t.at <= at || t.name === name)) continue
        await this.save([{ thread, name, at }])
        added++
      }
      return { added }
    }
    // GET /hub/threads/meta: the threads in this machine's servers with their name, role line,
    // lifecycle, first title and the machine whose agent works there (a role may be set from a
    // device, which the bot would not otherwise hear of). ?thread=<id> answers that one alone.
    if (req.method === 'GET' && pathname === '/hub/threads/meta') {
      const only = new URL(req.url ?? '/', 'http://x').searchParams.get('thread')
      if (only !== null && !SNOWFLAKE.test(only)) bad('thread must be an id')
      const guilds: string[] = []
      for (const guild of this.hub.guildIds) if (await this.hub.machineInGuild(machine, guild)) guilds.push(guild)
      const rows = await this.hub.twin.prisma.channel.findMany({ where: { guildId: { in: guilds }, type: { in: [...THREAD_TYPES] }, ...(only && { id: only }) }, select: { id: true, name: true, archived: true }, orderBy: { id: 'asc' } })
      return { threads: rows.map((c) => ({ thread: c.id, name: c.name ?? '', ...this.fields(c.id, Boolean(c.archived)), machine: this.hub.sessions.summaryOf(c.id)?.machine ?? null })).map(({ title_history: _history, ...rest }) => rest) }
    }
    const thread = /^\/hub\/threads\/(\d{1,20})\/meta$/.exec(pathname)?.[1]
    if (!thread || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    if (!(await this.threadOf(thread, machine))) throw new HttpError(404, 'Unknown thread')
    const owner = this.hub.sessions.summaryOf(thread)?.machine
    if (owner && owner !== machine) throw new HttpError(403, "This thread is another machine's")
    const body = await json(req)
    const marks = [['routine', this.routines], ['output', this.outputs]] as const
    for (const [name] of marks) if (name in body && typeof body[name] !== 'boolean') bad(`${name} must be true or false`)
    for (const [name, threads] of marks) {
      if (body[name] === true) threads.add(thread)
      else if (body[name] === false) threads.delete(thread)
    }
    if ('role_line' in body) {
      if (body['role_line'] !== null && typeof body['role_line'] !== 'string') bad('role_line must be text or null')
      await this.setRole(thread, body['role_line'] as string | null)
    } else {
      await this.saveMeta(thread)
      await this.changed(thread)
    }
    const channel = await this.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread } })
    return { thread_id: thread, ...this.fields(thread, Boolean(channel.archived)) }
  }

  private async threadOf(thread: string, machine: string) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { type: true, guildId: true } })
    return Boolean(channel && THREAD_TYPES.has(channel.type) && channel.guildId && (await this.hub.machineInGuild(machine, channel.guildId)))
  }
}

async function json(req: http.IncomingMessage) {
  let body: unknown
  try {
    body = JSON.parse((await readBody(req, TEXT_LIMIT)).toString('utf8'))
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'Invalid JSON')
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : bad('body must be an object')
}
