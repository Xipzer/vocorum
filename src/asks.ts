// What the owner asked of the agents, and what became of each (docs/asks.md). Each machine's Kimaki writes down his
// messages and what its agents say of them. The hub keeps nothing of it: it asks the machines as the list is opened, and
// takes his own word on one of them ("done", "still open") to the machine that has it.

import type http from 'node:http'
import { readable } from './access.ts'
import { ASK_STATES, type Ask, type AsksReply, type AskState } from './asks-types.ts'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { MachineAsk } from './machine-ask.ts'
import { maskSecrets } from './mask-secrets.ts'
import { displayText } from './hidden-words.ts'
import { plainText } from './sessions.ts'

export const ASKS_FEATURE = 'asks'
const WAIT_MS = 5_000
const ANSWER_LIMIT = 1024 * 1024
const MOST = 500
const LONGEST = 30 * 86_400_000
const ID = /^[\w:.-]{1,128}$/
const SNOWFLAKE = /^[1-9]\d{0,19}$/
const STATES = new Set<unknown>(ASK_STATES)

type Said = Omit<Ask, 'machine' | 'title'>
type Told = { asks: Said[]; more: boolean; partial: boolean; gone: boolean }
const bad = (message: string): never => { throw new HttpError(400, message) }
const text = (value: unknown, most: number) => (typeof value === 'string' ? displayText(maskSecrets(value)).trim().slice(0, most) : '')
const time = (value: unknown) => {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null
}

export class Asks {
  private readonly machines: MachineAsk<Told>

  constructor(private readonly hub: Hub) {
    this.machines = new MachineAsk(hub, { event: 'ASKS', feature: ASKS_FEATURE, waitMs: WAIT_MS, away: { status: 503, message: 'The machine is offline, or its Kimaki does not tell what was asked yet' } })
  }

  // GET /client/asks?since=<ms>: every one that is open, and those closed since then, the newest first.
  // &thread=<id>: those of one thread, from the machine that runs it.
  // POST /client/asks/<machine>/<id> {state: 'done' | 'open'}: his own word on one.
  async handleClient(req: http.IncomingMessage, url: URL, v: Viewer): Promise<unknown> {
    const one = match('/client/asks/:machine/:id', url.pathname)
    if (!one && url.pathname !== '/client/asks') return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sees what was asked')
    const now = Date.now(), may = readable(await this.hub.access.view(v.userId))
    const names = new Map((await this.hub.twin.prisma.channel.findMany({ where: { id: { in: [...may] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]))
    // Another person's words in his threads are theirs: the machine tells, and takes his word on, his own alone. Those from
    // before it was written down who asked are the owner's to see.
    const whose = { users: [v.userId, ...(this.hub.options.config.ownerDiscordIds ?? [])], unnamed: true }
    const shown = (machine: string, all: Said[]): Ask[] => all.filter((a) => may.has(a.thread)).map((a) => ({ ...a, machine, title: this.hub.sessions.summaryOf(a.thread)?.title ?? (plainText(names.get(a.thread) ?? '') || 'untitled') }))
    if (one) {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
      const { state } = await readJson(req)
      if (state !== 'done' && state !== 'open') bad('state is done or open')
      if (!ID.test(one['id']!)) bad('Not the id of something asked')
      const told = await this.machines.ask(one['machine']!, { since: now, ...whose, set: { id: one['id'], state } })
      const ask = shown(one['machine']!, told.asks).find((a) => a.id === one['id'])
      if (!ask || told.gone) throw new HttpError(404, 'The machine does not have it any more')
      return { ask }
    }
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
    const since = Number(url.searchParams.get('since'))
    if (!Number.isFinite(since) || since <= 0 || since > now) bad('since must be a time in milliseconds')
    const thread = url.searchParams.get('thread')
    if (thread !== null && !SNOWFLAKE.test(thread)) bad('thread must be the id of a thread')
    const saying = this.hub.queues.showing(ASKS_FEATURE), on = thread ? this.hub.sessions.summaryOf(thread)?.machine : undefined
    // Where it is not known who runs it every one is asked; so they are where that machine does not tell it now, and it is named.
    const told = on && saying.includes(on) ? [on] : saying, missing: string[] = on && !saying.includes(on) ? [on] : []
    // One that is off, or whose Kimaki does not tell it, holds some all the same: an empty list is not that nothing was asked.
    if (!on) missing.push(...(await this.hub.sessions.machines()).filter((m) => m.online !== null && !saying.includes(m.name.toLowerCase())).map((m) => m.name))
    // One that does not know `thread` yet tells of all: what is not of it is left out below.
    const of = thread ? { thread } : {}
    let more = false as boolean
    const all = await Promise.all(told.map(async (m) => {
      try {
        const said = await this.machines.ask(m, { since: Math.max(since, now - LONGEST), ...whose, ...of })
        if (said.partial) missing.push(m)
        if (!said.more) return shown(m, said.asks)
        // It tells the newest alone then, and what has been open for long is what must not be lost: asked for by itself.
        more = true
        const open = await this.machines.ask(m, { since: now, ...whose, ...of }).catch(() => null)
        if ((!open || open.partial) && !missing.includes(m)) missing.push(m)
        return shown(m, [...new Map([...said.asks, ...(open?.asks ?? [])].map((a) => [a.id, a])).values()])
      } catch {
        missing.push(m)
        return null
      }
    }))
    if (told.length && all.every((a) => a === null)) throw new HttpError(503, 'No machine answered')
    return { asks: all.flatMap((a) => a ?? []).filter((a) => !thread || a.thread === thread).sort((a, b) => b.at - a.at), missing, ...(more && { more: true as const }) } satisfies AsksReply
  }

  // PUT /hub/asks/<request> {asks: [{id, thread_id, message_id, words, state, note, created_at, updated_at}], more?, partial?, set?}
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const params = match('/hub/asks/:request', pathname)
    if (!params || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const done = this.machines.asked(params['request']!, machine)
    const body = await readJson(req, ANSWER_LIMIT), list = body['asks']
    const asks = (Array.isArray(list) ? list as unknown[] : bad('asks is a list')).slice(0, MOST).map((value, i): Said => {
      const a = (value ?? {}) as Record<string, unknown>, at = time(a['created_at'])
      // An agent reads it just now.
      const state = a['state'] === 'reading' ? 'doing' : a['state']
      if (typeof a['id'] !== 'string' || !ID.test(a['id']) || typeof a['thread_id'] !== 'string' || !SNOWFLAKE.test(a['thread_id']) || !STATES.has(state) || !at) return bad(`asks[${i}] needs an id, a thread_id, a state and created_at`)
      const note = text(a['note'], 400), message = a['message_id']
      return { id: a['id'], thread: a['thread_id'], words: text(a['words'], 400), state: state as AskState, at, changed: time(a['updated_at']) ?? at, ...(note && { note }), ...(typeof message === 'string' && SNOWFLAKE.test(message) && { message_id: message }) }
    })
    done({ asks, more: body['more'] === true || (list as unknown[]).length > MOST, partial: body['partial'] === true, gone: body['set'] === 'gone' })
    return {}
  }
}
