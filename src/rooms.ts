// Where a room is: on the hub's own computer (machine ''), or on another one of the owner's. The same program serves both (room/serve.ts).
//
//   job (connect-jobs.ts) ─▶ here:  room/serve.ts, started at the first question
//                         ─▶ there: ROOM {request, sum, op, …} ─▶ its Kimaki ─▶ its own room/serve.ts ─▶ PUT /hub/rooms/answers/:request {status, body}
//
// Kimaki brings the program with it, so nobody who gets into the hub can send another one. `sum` says which one the hub knows; one
// that is another refuses. A computer that is not wholly the owner's is not asked.
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import type http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { HttpError } from './http-error.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { MachineAsk } from './machine-ask.ts'
import { machineTrust } from './machine-trust.ts'

/** Said by a Kimaki that has rooms. */
export const ROOMS_FEATURE = 'friend-rooms'
const DIR = path.resolve(import.meta.dirname, '../src/room'), WAIT = 60_000

type Reply = { status: number; body: Record<string, unknown> }
type Local = { child: ChildProcess; waiting: Map<string, (r: Reply) => void> }
export class Rooms {
  private here: Local | null = null
  private there: MachineAsk<Reply>
  private known: string | null = null
  /** How long a room's program may be silent about one question, here and there; a room is opened with a copy of the folder. */
  patience = (op: unknown) => (op === 'open' ? 5 * WAIT : 2 * WAIT)
  constructor(private readonly hub: Hub) {
    this.there = new MachineAsk(hub, { event: 'ROOM', feature: ROOMS_FEATURE, waitMs: WAIT, away: { status: 503, message: 'That computer is off, or its Kimaki does not know rooms yet.' } })
  }

  /** Computers a folder can be shared on. */
  can(machine: string) { return machine === '' || (machineTrust(this.hub.options.config, machine) !== 'semi' && this.hub.queues.hasFeature(machine, ROOMS_FEATURE)) }

  async ask(machine: string, op: string, q: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (!this.can(machine)) throw new HttpError(503, `${machine} is off, or its Kimaki does not know rooms yet.`)
    const { status, body } = machine === '' ? await this.local({ op, ...q }) : await this.there.ask(machine, { op, ...q, sum: await this.sum() }, this.patience(op))
    if (status !== 200) throw new HttpError(status >= 400 && status < 600 ? status : 502, typeof body?.['error'] === 'string' ? body['error'].slice(0, 300) : 'That computer could not do it.')
    return body
  }

  /** Which room this hub has. */
  private async sum() { return (this.known ??= String((await this.local({ op: 'sum' })).body['sum'])) }

  private local(q: Record<string, unknown>): Promise<Reply> {
    const { child, waiting } = (this.here ??= this.begin()), request = crypto.randomBytes(9).toString('base64url')
    return new Promise((ok) => {
      // It hangs: ended, all who wait hear it, and the next question starts another one.
      const late = setTimeout(() => { console.error('[room]', `no answer to ${String(q['op'])}, its program is ended`); child.kill('SIGKILL') }, this.patience(q['op'])).unref()
      waiting.set(request, (r) => { clearTimeout(late); ok(r) })
      child.stdin!.write(`${JSON.stringify({ request, ...q })}\n`)
    })
  }
  private begin(): Local {
    const { HOME, PATH, USER, TMPDIR, VOCORUM_ROOMS, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env
    // The hub's own secrets stand in its environment: it gets none of that.
    const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', path.join(DIR, 'serve.ts'), this.hub.options.paths.root], { stdio: ['pipe', 'pipe', 'inherit'], cwd: DIR, windowsHide: true, env: { HOME, PATH, USER, TMPDIR, VOCORUM_ROOMS, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } })
    const waiting: Local['waiting'] = new Map(), one = { child, waiting }
    readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      try { const { request, status, body } = JSON.parse(line) as Reply & { request: string }; const done = waiting.get(request); waiting.delete(request); done?.({ status, body }) } catch (error) { console.error('[room]', (error as Error).message) }
    })
    child.stdin!.on('error', () => {})
    const gone = () => { if (this.here === one) this.here = null; for (const done of waiting.values()) done({ status: 410, body: { error: 'The rooms on this computer ended.' } }); waiting.clear() }
    child.once('error', (error) => { console.error('[room]', error.message); gone() })
    child.once('exit', gone)
    return one
  }
  /** Closes every room here. */
  async stop() {
    const child = this.here?.child
    if (!child || child.exitCode !== null) return
    const gone = new Promise((r) => child.once('exit', r)), late = setTimeout(() => child.kill('SIGKILL'), 10_000)
    child.stdin!.end()
    await gone
    clearTimeout(late)
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const answer = match('/hub/rooms/answers/:request', pathname)
    if (!answer || req.method !== 'PUT') throw new HttpError(404, 'Not found')
    const done = this.there.asked(answer['request']!, machine), b = await readJson(req)
    done({ status: Number(b['status']), body: (b['body'] ?? {}) as Record<string, unknown> })
    return { ok: true }
  }
}
