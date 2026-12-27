// A login of a computer made from the app: the owner approves it at the maker's page on the device in his hand, and the
// computer's own bot finishes it there. No login is ever carried from one computer to another; each has its own.
//
//   app ─ POST /client/usage/sign-ins {account, machine} ─▶ hub ─ SIGN_IN {ref} ─▶ bot of that computer
//     bot ─ GET /hub/usage/sign-ins/<ref> ─▶ {step: 'begin', provider, account?}   PUT {url, paste} ─▶ the app opens the page
//   app ─ POST /client/usage/sign-ins/<id>/answer {answer} ─▶ SIGN_IN {ref} ─▶ GET {step: 'finish', answer} ─▶ PUT {state, …}
//
// The answer is as good as the login itself for a moment. So the event says only that something is waiting: events are kept
// for a bot that comes back, and the step is not in them. The step is handed out once, to the computer the sign-in was begun
// on, and is gone then. Nothing here is written to the disk, and no log or error has an answer or a page's address in it.

import crypto from 'node:crypto'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './mask-secrets.ts'

/** Said in a bot's hello, and to the owner's app. */
export const SIGN_IN_FEATURE = 'sign-in'
/** Said to the bots: the page here takes the press on their button for all computers (offer.ts). */
export const SIGN_IN_ALL_FEATURE = 'sign-in-all'
const SIGN_IN = 'SIGN_IN'
const LIVES_MS = 10 * 60_000
// A bot that just started waits for OpenCode to load the maker's sign-in.
const BEGIN_MS = 30_000
// Then the answer is 'waiting', and the event says how it ended.
const FINISH_MS = 25_000
// A step nobody came for: the answer in it goes.
const STEP_MS = 15_000
const ANSWER_MAX = 4096
const ENDS = ['done', 'other', 'failed', 'expired'] as const
type End = (typeof ENDS)[number]
export type SignInState = { state: 'waiting' | End; account?: string; error?: string }

// A page of these makers and no other is opened: the address comes from a computer, and he types his password there.
const PAGES: Record<string, readonly string[]> = { Claude: ['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com'], ChatGPT: ['auth.openai.com'] }

type Step = { step: 'begin'; provider: string; account?: string } | { step: 'finish'; answer: string } | { step: 'cancel' }
type Open = {
  id: string
  /** What its computer knows it by. */
  ref: string
  user: string
  machine: string
  provider: string
  account?: string
  until: number
  now: SignInState
  answered?: true
  step?: Step
  /** The computer has said the page, or why there is none. */
  began?: (page: { url: string; paste: boolean } | { error: string }) => void
  ended: Array<() => void>
  timer: NodeJS.Timeout
}

const bad = (message: string): never => { throw new HttpError(400, message) }
const said = (v: unknown) => (typeof v === 'string' && v.trim() ? maskSecrets(v.replace(/\s+/g, ' ').trim()).slice(0, 200) : undefined)

export class SignIns {
  private open = new Map<string, Open>()

  /** `line`: the login a line of the usage list stands for. `lineOn`: the line that a computer's own id for a login is on. */
  constructor(private readonly hub: Hub, private readonly logins: {
    line: (id: string) => Promise<{ provider: string; account?: string } | undefined>
    machine: (name: string) => Promise<string | undefined>
    lineOn: (machine: string, id: string) => Promise<string | undefined>
  }) {}

  // The caller checks that the viewer is the hub's owner.
  async handleClient(req: http.IncomingMessage, pathname: string, userId: string): Promise<unknown> {
    if (pathname === '/client/usage/sign-ins' && req.method === 'POST') return this.begin(await readJson(req), userId)
    const answer = match('/client/usage/sign-ins/:id/answer', pathname), one = match('/client/usage/sign-ins/:id', pathname)
    const it = this.open.get((answer ?? one)?.['id'] ?? '')
    if (!it || it.user !== userId) throw new HttpError(404, 'No sign-in has that id')
    if (answer && req.method === 'POST') return this.answer(it, (await readJson(req))['answer'])
    if (one && req.method === 'GET') return it.now
    if (one && req.method === 'DELETE') {
      this.stop(it)
      return {}
    }
    throw new HttpError(404, 'Not found')
  }

  private async begin(body: Record<string, unknown>, user: string) {
    const { account: id, machine: name } = body
    if (typeof id !== 'string' || typeof name !== 'string') return bad('account and machine are needed')
    const line = await this.logins.line(id)
    if (!line) throw new HttpError(404, 'No account has that id')
    const machine = (await this.logins.machine(name)) ?? bad('No machine has that name')
    if (!PAGES[line.provider]) return bad('Only Claude and ChatGPT are signed in to from here')
    if (!this.hub.queues.hasFeature(machine, SIGN_IN_FEATURE)) return { error: this.hub.queues.connected(machine) ? 'unsupported' : 'offline' }
    // One at a time for a maker on a computer: the page of an earlier one is of no use any more.
    for (const old of [...this.open.values()]) if (old.machine === machine && old.provider === line.provider) this.stop(old)
    const it: Open = {
      id: crypto.randomBytes(24).toString('base64url'), ref: crypto.randomBytes(24).toString('base64url'), user, machine, ...line,
      until: Date.now() + LIVES_MS, now: { state: 'waiting' }, ended: [], timer: setTimeout(() => this.expire(it), LIVES_MS),
    }
    it.timer.unref()
    this.open.set(it.id, it)
    const page = await new Promise<{ url: string; paste: boolean } | { error: string }>((resolve) => {
      const timer = setTimeout(() => resolve({ error: 'timeout' }), BEGIN_MS)
      it.began = (page) => (clearTimeout(timer), resolve(page))
      it.ended.push(() => it.began?.({ error: it.now.error ?? 'stopped' }))
      if (!this.give(it, { step: 'begin', provider: line.provider, ...(line.account && { account: line.account }) }, BEGIN_MS)) it.began({ error: 'offline' })
    })
    delete it.began
    console.log(`[usage] ${user} began a sign-in to ${line.provider} on ${machine}${'error' in page ? ': no page' : ''}`)
    if ('error' in page) {
      this.stop(it)
      return page
    }
    return { id: it.id, url: page.url, paste: page.paste, until: it.until }
  }

  private async answer(it: Open, answer: unknown): Promise<SignInState> {
    if (it.now.state !== 'waiting') return it.now
    if (typeof answer !== 'string' || !answer.trim() || answer.length > ANSWER_MAX) return bad('answer must be the address or the code')
    if (it.answered) throw new HttpError(409, 'This sign-in was already answered')
    it.answered = true
    if (!this.give(it, { step: 'finish', answer: answer.trim() }, STEP_MS)) {
      delete it.answered
      return { ...it.now, error: 'offline' }
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, FINISH_MS)
      it.ended.push(() => (clearTimeout(timer), resolve()))
    })
    return it.now
  }

  // False: its bot is not connected, and nothing is kept for it.
  private give(it: Open, step: Step, ms: number) {
    it.step = step
    const sent = this.hub.queues.dispatch(it.machine, SIGN_IN, { ref: it.ref }, SIGN_IN_FEATURE) > 0
    if (!sent) delete it.step
    else setTimeout(() => {
      if (it.step !== step) return
      delete it.step
      if (step.step === 'finish') this.end(it, { state: 'failed', error: 'timeout' })
    }, ms).unref()
    return sent
  }

  private end(it: Open, now: SignInState) {
    if (it.now.state !== 'waiting') return
    it.now = now
    clearTimeout(it.timer)
    for (const tell of it.ended.splice(0)) tell()
    this.hub.events.send(SIGN_IN, { id: it.id, state: now.state }, { hubOwner: true })
    // A device that was asleep still reads how it ended.
    setTimeout(() => this.open.delete(it.id), LIVES_MS).unref()
  }

  private expire(it: Open) {
    this.give(it, { step: 'cancel' }, STEP_MS)
    this.end(it, { state: 'expired' })
  }

  private stop(it: Open) {
    if (it.now.state === 'waiting') this.give(it, { step: 'cancel' }, STEP_MS)
    this.end(it, { state: 'failed', error: 'stopped' })
  }

  // GET and PUT /hub/usage/sign-ins/<ref>, by the computer it was begun on alone.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const ref = match('/hub/usage/sign-ins/:ref', pathname)?.['ref']
    const it = [...this.open.values()].find((one) => one.ref === ref && one.machine === machine.toLowerCase())
    if (!it) throw new HttpError(404, 'No sign-in is open under that name')
    if (req.method === 'GET') {
      const step = it.step
      delete it.step
      return step ?? {}
    }
    if (req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const body = await readJson(req)
    if (it.now.state !== 'waiting') throw new HttpError(409, 'This sign-in is over')
    if (body['url'] !== undefined) {
      const url = typeof body['url'] === 'string' ? URL.parse(body['url']) : null
      if (!url || url.protocol !== 'https:' || url.username || url.port || !PAGES[it.provider]!.includes(url.hostname)) {
        it.began?.({ error: 'The page of this sign-in is not one of the maker' })
        return bad('url must be a page of the maker')
      }
      it.began?.({ url: url.href, paste: body['paste'] === true })
      return {}
    }
    const state = ENDS.find((s) => s === body['state']) ?? bad(`state must be one of ${ENDS.join(', ')}`)
    const own = typeof body['account'] === 'string' ? body['account'] : undefined
    const account = own && (await this.logins.lineOn(it.machine, own))
    const error = state === 'failed' ? (said(body['error']) ?? 'failed') : undefined
    this.end(it, { state, ...(account && { account }), ...(error && { error }) })
    return {}
  }
}
