// What an agent did in a stretch of a thread, for whoever opens that stretch's steps (docs/thread-steps.md):
// every step, also those the chat has no line for, and each thought with its words. The machine that ran
// the agent keeps all of it already, so the hub asks it and passes the answer on, masked; nothing is stored here.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { snowflakeTime } from './discord/rest.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { MachineAsk } from './machine-ask.ts'
import { maskSecrets } from './mask-secrets.ts'

export const STEPS_FEATURE = 'thread-steps'
// Asked for at once. One that failed is told as two: what was asked, and what went wrong.
const AT_ONCE = 200
const WAIT_MS = 10_000
const ANSWER_LIMIT = 4 * 1024 * 1024

export type ThreadStep = { id: string; at: number; line: string; text?: string }
export type ThreadSteps = { steps: ThreadStep[]; next: string | null }

const MESSAGE = /^\d{15,20}$/
const NEXT = /^\d{1,16}\.\d{1,16}$/
const bad = (message: string): never => {
  throw new HttpError(400, message)
}

export class ThreadStepsReader {
  private readonly machine: MachineAsk<ThreadSteps>

  constructor(private readonly hub: Hub) {
    this.machine = new MachineAsk(hub, { event: 'THREAD_STEPS', feature: STEPS_FEATURE, waitMs: WAIT_MS, away: { status: 503, message: 'The machine is offline, or its Kimaki does not tell its steps yet' } })
  }

  // `after` and `before`: the messages around the stretch (none: from the thread's start, up to now).
  async read(thread: string, query: URLSearchParams): Promise<ThreadSteps> {
    const [after, before, next] = ['after', 'before', 'next'].map((name) => query.get(name))
    for (const id of [after, before]) if (id && !MESSAGE.test(id)) bad('after and before are message ids')
    if (next && !NEXT.test(next)) bad('next is what the last answer gave')
    const machine = this.hub.sessions.summaryOf(thread)?.machine
    if (!machine) throw new HttpError(404, 'No agent has worked here')
    return this.machine.ask(machine, { thread_id: thread, from: after ? snowflakeTime(after) : 0, to: before ? snowflakeTime(before) : null, now: Date.now(), limit: AT_ONCE, ...(next && { next }) })
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const params = match('/hub/steps/:request', pathname)
    if (!params || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const done = this.machine.asked(params['request']!, machine)
    const body = await readJson(req, ANSWER_LIMIT)
    const list = Array.isArray(body['steps']) && body['steps'].length <= 2 * AT_ONCE ? (body['steps'] as unknown[]) : bad(`steps is a list of at most ${2 * AT_ONCE}`)
    const steps = list.map((value, i): ThreadStep => {
      const { id, at, line, text } = (value ?? {}) as Record<string, unknown>
      if (typeof id !== 'string' || !id || id.length > 300 || !Number.isSafeInteger(at) || typeof line !== 'string') return bad(`steps[${i}] is {id, at, line, text?}`)
      return { id, at: at as number, line: maskSecrets(line.slice(0, 4096)), ...(typeof text === 'string' && text && { text: maskSecrets(text) }) }
    })
    done({ steps, next: typeof body['next'] === 'string' && NEXT.test(body['next']) ? body['next'] : null })
    return {}
  }
}
