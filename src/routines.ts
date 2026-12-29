// Kimaki's own scheduled routines, shown read-only next to the hub's
// schedules. Each machine's hub Kimaki sends its full list (at start and on
// change); editing stays in Kimaki. A person sees a routine only when they can
// view the channel or thread it posts in.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { readJson, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'

export type Routine = {
  id: string
  prompt: string
  /** What it does, for a person: its own name, or that of the file its prompt sends the agent to. */
  title: string | null
  schedule: string
  channel_id: string | null
  thread_id: string | null
  agent: string | null
  model: string | null
  next_run: string | null
  status: string | null
}

const id = (value: unknown) => (typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : null)
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : null)

export class Routines {
  constructor(private readonly hub: Hub) {}

  async start() {
    await this.hub.store.db.execute(`CREATE TABLE IF NOT EXISTS machine_routines (
      machine TEXT PRIMARY KEY, routines TEXT NOT NULL, updated_at INTEGER NOT NULL
    )`)
  }

  // PUT /hub/mirror/routines from a machine's bot: replaces that machine's list.
  async put(machine: string, req: http.IncomingMessage) {
    // Any number of routines, each prompt whole: only the request has to fit in memory.
    const body = await readJson(req, TEXT_LIMIT)
    if (!Array.isArray(body['routines'])) throw new HttpError(400, 'routines must be a list')
    const routines: Routine[] = (body['routines'] as Array<Record<string, unknown>>).map((r) => {
      const routineId = text(r?.['id'], 100)
      if (!routineId) throw new HttpError(400, 'Every routine needs an id')
      return {
        id: routineId,
        prompt: typeof r['prompt'] === 'string' ? r['prompt'] : '',
        title: text(r['title'], 200)?.replace(/\s+/g, ' ').trim().slice(0, 100) || null,
        schedule: text(r['schedule'], 200) ?? '',
        channel_id: id(r['channel_id']),
        thread_id: id(r['thread_id']),
        agent: text(r['agent'], 100),
        model: text(r['model'], 200),
        next_run: text(r['next_run'], 40),
        status: text(r['status'], 40),
      }
    })
    // A bot reports its list every minute or two, changed or not: only a list that differs is
    // written and told to devices (the list is large, and most reports are the same again).
    const stored = JSON.stringify(routines)
    const before = (await this.hub.store.db.execute({ sql: 'SELECT routines FROM machine_routines WHERE machine = ?', args: [machine] })).rows[0]?.['routines']
    if (before === stored) return { machine, routines: routines.length }
    await this.hub.store.db.execute({ sql: 'INSERT INTO machine_routines (machine, routines, updated_at) VALUES (?, ?, ?) ON CONFLICT(machine) DO UPDATE SET routines = excluded.routines, updated_at = excluded.updated_at', args: [machine, stored, Date.now()] })
    // Only to people who can see that machine: its name is not for everyone.
    this.hub.events.send('ROUTINES_UPDATE', { machine }, { shape: async (userId) => ((await this.hub.visibleMachines(userId)).has(machine.toLowerCase()) ? { machine, routines: await this.visible(userId, routines) } : null) })
    return { machine, routines: routines.length }
  }

  async computerGone(name: string) {
    const { rows } = await this.hub.store.db.execute({ sql: 'DELETE FROM machine_routines WHERE lower(machine) = ? RETURNING machine', args: [name] })
    for (const row of rows) {
      const machine = String(row['machine'])
      this.hub.events.send('ROUTINES_UPDATE', { machine }, { shape: async (userId) => ((await this.hub.visibleMachines(userId)).has(name) || this.hub.access.isHubOwner(userId) ? { machine, routines: [] } : null) })
    }
  }

  private async visible(userId: string, routines: Routine[]) {
    const out: Routine[] = []
    const threads = new Set((await this.hub.twin.prisma.channel.findMany({ where: { id: { in: routines.flatMap((r) => (r.thread_id ? [r.thread_id] : [])) } }, select: { id: true } })).map((c) => c.id))
    for (const r of routines) {
      // Its thread when the hub has it, else the channel it posts in (an older thread not mirrored).
      const where = r.thread_id && threads.has(r.thread_id) ? r.thread_id : r.channel_id
      if (where && (await this.hub.access.listed(userId, where))) out.push(r)
    }
    return out
  }

  // GET /client/routines: every machine's routines the viewer may see.
  async list(userId: string) {
    const rows = await this.hub.store.db.execute('SELECT machine, routines, updated_at FROM machine_routines ORDER BY machine')
    const machines = []
    for (const row of rows.rows) {
      const routines = await this.visible(userId, JSON.parse(String(row['routines'])) as Routine[])
      if (routines.length) machines.push({ machine: String(row['machine']), updated_at: Number(row['updated_at']), routines })
    }
    return { machines }
  }
}
