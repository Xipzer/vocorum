// What goes on in a thread beside its agent, background shells and subagents, for whoever opens the list of it
// (docs/thread-background.md). How many there are comes with the activity report (thread-activity.ts). What they are and
// print is asked of the machine that runs them, masked and passed on: nothing is stored here.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { MachineAsk } from './machine-ask.ts'
import { maskSecrets } from './mask-secrets.ts'

export const BACKGROUND_FEATURE = 'thread-background'
const WAIT_MS = 10_000
const ANSWER_LIMIT = 1024 * 1024
const MOST_ITEMS = 200

export type BackgroundItem = { id: string; kind: 'shell' | 'task'; title: string; startedAt: number; line?: string; lineAt?: number; endsAt?: number; job?: string }
export type BackgroundOpened = { id: string; command?: string; text: string }
export type ThreadBackground = { items: BackgroundItem[]; opened?: BackgroundOpened }

const ID = /^[\w-]{1,128}$/
const bad = (message: string): never => {
  throw new HttpError(400, message)
}
const text = (value: unknown, most: number) => (typeof value === 'string' && value ? maskSecrets(value).slice(0, most) : undefined)
const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

export class ThreadBackgroundReader {
  private readonly machine: MachineAsk<ThreadBackground & { stopped?: boolean }>

  constructor(private readonly hub: Hub) {
    this.machine = new MachineAsk(hub, { event: 'THREAD_BACKGROUND', feature: BACKGROUND_FEATURE, waitMs: WAIT_MS, away: { status: 503, message: 'The machine is offline, or its Kimaki does not tell its background work yet' } })
  }

  private ask(thread: string, what: { open?: string; stop?: string }) {
    const machine = this.hub.sessions.summaryOf(thread)?.machine
    if (!machine) throw new HttpError(404, 'No agent has worked here')
    return this.machine.ask(machine, { thread_id: thread, now: Date.now(), ...what })
  }

  /** `open`: the one whose output is wanted too. */
  async read(thread: string, open: string | null): Promise<ThreadBackground> {
    if (open !== null && !ID.test(open)) bad('open is the id of one of the items')
    const { items, opened } = await this.ask(thread, open === null ? {} : { open })
    // A job's card measures its pace: that goes before what the agent said.
    const told = items.map(({ endsAt: said, ...item }) => {
      const endsAt = (item.job && this.hub.jobs.endsAt(thread, item.job)) || said
      return { ...item, ...(endsAt && { endsAt }) }
    })
    return { items: told, ...(opened && opened.id === open && { opened }) }
  }

  async stop(thread: string, id: string): Promise<{ stopped: boolean }> {
    if (!ID.test(id)) bad('Not the id of one of the items')
    return { stopped: (await this.ask(thread, { stop: id })).stopped === true }
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const params = match('/hub/background/:request', pathname)
    if (!params || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const done = this.machine.asked(params['request']!, machine)
    const body = await readJson(req, ANSWER_LIMIT)
    const list = Array.isArray(body['items']) ? (body['items'] as unknown[]).slice(0, MOST_ITEMS) : bad('items is a list')
    const items = list.map((value, i): BackgroundItem => {
      const { id, kind, title, startedAt, line, lineAt, endsAt, job } = (value ?? {}) as Record<string, unknown>
      if (typeof id !== 'string' || !ID.test(id) || (kind !== 'shell' && kind !== 'task') || !time(startedAt)) return bad(`items[${i}] is {id, kind, title, startedAt, line?, lineAt?, endsAt?, job?}`)
      const said = text(line, 300)
      return { id, kind, title: text(title, 200) ?? '', startedAt, ...(said && { line: said }), ...(time(lineAt) && { lineAt }), ...(time(endsAt) && { endsAt }), ...(typeof job === 'string' && job.length <= 64 && { job }) }
    })
    const one = body['opened'] as Record<string, unknown> | undefined
    const command = text(one?.['command'], 2_000)
    done({ items, ...(one && typeof one['id'] === 'string' && { opened: { id: one['id'], ...(command && { command }), text: text(one['text'], 16_000) ?? '' } }), stopped: body['stopped'] === true })
    return {}
  }
}
