// One pass's way to another Vocorum: starts its small program in the lock (pass-lock.ts), carries its sealed bytes to the one
// relay it may use, and hands its questions on. Everything that comes out of the program counts as sent by a stranger.
//
//   passes.ts ◀─ ask(by, question) ─ PassRoad ◀─ frames ─▶ pass-door.mjs (locked in)
//                                       └─ WebSocket ─▶ the relay: a fixed address, never one the program names
import type { ChildProcess } from 'node:child_process'
import path from 'node:path'
import { WebSocket } from 'ws'
import { startLocked } from './pass-lock.ts'

export type Answer = { ok: boolean; over?: boolean; why?: string; [more: string]: unknown }
export type RoadOptions = {
  /** The folder with the program and the road it uses. */
  dir: string
  /** A folder of the hub for what the lock needs. */
  keep: string
  relay: string
  /** Of this pass alone, 32 bytes. */
  key: Buffer
  /** Another hub's question, by the key it proved. */
  ask?: (by: string, question: Record<string, unknown>) => Promise<Answer>
  /** On the side that uses a pass: whom to reach, and what lets it in the first time. */
  to?: { id: string; secret: string | null; calls: string }
  state?: (state: RoadState) => void
}
export type RoadState = 'starting' | 'online' | 'offline' | 'let-in' | 'stormed'

export const ROAD = 'pass-iroh.mjs'
const MOST_FRAME = 1_100_000, MOST_LINES = 3, DIALS_A_MINUTE = 30, ASKS_A_MINUTE = 600, WAITING = 16
const STORM_MS = 10 * 60_000, STANDS_MS = 60_000, MOST_KEPT = 8_000_000
const KEY = /^[0-9a-f]{64}$/

export class PassRoad {
  /** The key the other side reaches this one by. */
  id: string | null = null
  private child: ChildProcess | null = null
  private wanted = false
  private failed = 0
  private again: NodeJS.Timeout | null = null
  private stands: NodeJS.Timeout | null = null
  private lines = new Map<number, WebSocket>()
  private dials: number[] = []
  private asked: number[] = []
  private answering = 0
  private n = 0
  private waits = new Map<number, { ok: (a: Answer) => void; no: (e: Error) => void; late: NodeJS.Timeout }>()
  private ups: (() => void)[] = []

  constructor(private readonly o: RoadOptions) {}

  start() {
    if (this.wanted) return
    this.wanted = true
    void this.run()
  }

  /** Nothing of it is left when this is done: no program, no line to the relay. */
  async stop() {
    this.wanted = false
    if (this.again) clearTimeout(this.again)
    const child = this.child
    this.gone()
    if (child && child.exitCode === null && child.signalCode === null) await new Promise<void>((r) => { child.once('close', () => r()); child.kill('SIGKILL') })
  }

  /** Asks the other hub. */
  async ask(question: Record<string, unknown>): Promise<Answer> {
    if (!this.wanted) throw new Error('away')
    if (!this.child || !this.id) await new Promise<void>((ok, no) => {
      const up = () => { clearTimeout(late); ok() }, late = setTimeout(() => { this.ups = this.ups.filter((u) => u !== up); no(new Error('away')) }, 15_000)
      this.ups.push(up)
    })
    const n = ++this.n
    return new Promise((ok, no) => {
      const late = setTimeout(() => { this.waits.delete(n); no(new Error('away')) }, 60_000)
      this.waits.set(n, { ok, no, late })
      this.tell({ t: 'ask', n, q: question })
    })
  }

  private async run() {
    this.o.state?.('starting')
    let child: ChildProcess
    try {
      child = await startLocked({ dir: this.o.dir, file: 'pass-door.mjs' }, this.o.keep)
    } catch (error) {
      console.error('[pass]', (error as Error).message)
      return this.retry()
    }
    if (!this.wanted) { child.kill('SIGKILL'); return }
    this.child = child
    let buffer: Buffer = Buffer.alloc(0), errors = ''
    child.stdin!.on('error', () => {})
    child.stderr!.on('data', (c) => (errors = (errors + c).slice(-500)))
    child.stdout!.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
      while (buffer.length >= 4) {
        const size = buffer.readUInt32BE(0)
        if (size < 1 || size > MOST_FRAME) return void child.kill('SIGKILL')
        if (buffer.length < 4 + size) return
        const kind = buffer[4], body = buffer.subarray(5, 4 + size)
        buffer = buffer.subarray(4 + size)
        try {
          if (kind === 1) this.send(body)
          else this.heard(JSON.parse(body.toString('utf8')) as Record<string, unknown>)
        } catch {
          return void child.kill('SIGKILL')
        }
      }
    })
    child.once('error', () => {})
    child.once('close', () => {
      if (this.child !== child) return
      if (errors.trim()) console.error('[pass]', errors.trim().split('\n').find((l) => l.includes('Error')) ?? 'its program ended')
      this.gone()
      this.o.state?.('offline')
      this.retry()
    })
    const { key, relay, to } = this.o
    this.tell({ t: 'begin', role: this.o.ask ? 'owner' : 'friend', road: ROAD, key: key.toString('hex'), relay, ...(to && { to: to.id, secret: to.secret, calls: to.calls }) })
  }

  private retry() {
    if (!this.wanted || this.again) return
    this.again = setTimeout(() => { this.again = null; if (this.wanted) void this.run() }, Math.min(60_000, 500 * 2 ** this.failed++))
    this.again.unref()
  }

  private gone() {
    const child = this.child
    if (this.stands) clearTimeout(this.stands)
    this.stands = null
    this.child = null
    this.id = null
    for (const ws of this.lines.values()) ws.terminate()
    this.lines.clear()
    for (const { no, late } of this.waits.values()) { clearTimeout(late); no(new Error('away')) }
    this.waits.clear()
    child?.kill('SIGKILL')
  }

  private frame(kind: number, body: Buffer) {
    const stdin = this.child?.stdin
    if (!stdin?.writable) return
    const head = Buffer.alloc(5)
    head.writeUInt32BE(body.length + 1)
    head[4] = kind
    stdin.write(Buffer.concat([head, body]))
  }

  private tell(o: object) {
    this.frame(0, Buffer.from(JSON.stringify(o)))
  }

  private often(times: number[], most: number) {
    const now = Date.now()
    while (times.length && times[0]! < now - 60_000) times.shift()
    return times.push(now) > most
  }

  private heard(m: Record<string, unknown>) {
    const n = m['n'] as number
    switch (m['t']) {
      case 'up':
        if (typeof m['id'] !== 'string' || !KEY.test(m['id'])) throw new Error('no key')
        this.id = m['id']
        for (const up of this.ups.splice(0)) up()
        return
      case 'online':
        // One that dies right after this has failed all the same.
        this.stands ??= setTimeout(() => (this.failed = 0), STANDS_MS).unref()
        return this.o.state?.('online')
      case 'let-in':
        // The other hub knows this one by its key from now on: a restart needs no secret.
        if (this.o.to) this.o.to.secret = null
        return this.o.state?.('let-in')
      case 'stormed':
        this.failed = 0
        this.gone()
        this.again = setTimeout(() => { this.again = null; if (this.wanted) void this.run() }, STORM_MS)
        this.again.unref()
        return this.o.state?.('stormed')
      case 'dial': return this.dial(m['s'] as number, m['protocols'])
      case 'shut': this.lines.get(m['s'] as number)?.close(); return
      case 'ask': {
        const by = m['by'], q = m['q']
        if (!this.o.ask || !Number.isInteger(n) || typeof by !== 'string' || !KEY.test(by) || !q || typeof q !== 'object') throw new Error('no question')
        const child = this.child, say = (a: Answer) => { if (this.child === child) this.tell({ t: 'say', n, a }) }
        if (this.answering >= WAITING || this.often(this.asked, ASKS_A_MINUTE)) return say({ ok: false, why: 'busy' })
        this.answering++
        void this.o.ask(by, q as Record<string, unknown>).then(say, () => say({ ok: false, why: 'error' })).finally(() => this.answering--)
        return
      }
      case 'say': case 'no': {
        const wait = this.waits.get(n)
        if (!wait) return
        this.waits.delete(n)
        clearTimeout(wait.late)
        if (m['t'] === 'say' && m['a'] && typeof m['a'] === 'object') return wait.ok(m['a'] as Answer)
        if (m['why'] !== 'refused') return wait.no(new Error('away'))
        const a = m['a'] as Answer | undefined
        return wait.ok({ ok: false, over: true, why: a?.why === 'two' ? 'two' : 'refused' })
      }
      default: throw new Error('unknown')
    }
  }

  // Where to is not the program's to say: always this pass's relay.
  private dial(s: number, protocols: unknown) {
    if (!Number.isInteger(s) || s < 1 || s > 0xffffffff || this.lines.has(s)) throw new Error('no line')
    const shut = () => { if (this.lines.get(s) === ws || !ws) { this.lines.delete(s); this.tell({ t: 'shut', s }) } }
    let ws: WebSocket | null = null
    if (this.lines.size >= MOST_LINES || this.often(this.dials, DIALS_A_MINUTE)) return shut()
    const kinds = (Array.isArray(protocols) ? protocols : []).filter((p): p is string => typeof p === 'string' && /^iroh-relay-v\d{1,2}$/.test(p)).slice(0, 4)
    const to = new URL('/relay', this.o.relay)
    to.protocol = to.protocol === 'http:' ? 'ws:' : 'wss:'
    const socket = (ws = new WebSocket(to, kinds, { perMessageDeflate: false, followRedirects: false, handshakeTimeout: 10_000, maxPayload: 1_000_000 }))
    this.lines.set(s, socket)
    socket.on('open', () => { if (this.lines.get(s) === socket) this.tell({ t: 'open', s, protocol: socket.protocol }) })
    socket.on('message', (data) => {
      if (this.lines.get(s) !== socket) return
      // The relay sends faster than the program reads: that is not kept for it either.
      if ((this.child?.stdin?.writableLength ?? 0) > MOST_KEPT) return socket.terminate()
      const head = Buffer.alloc(4)
      head.writeUInt32BE(s)
      this.frame(1, Buffer.concat([head, Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[])]))
    })
    socket.on('error', () => {})
    socket.on('close', shut)
  }

  private send(body: Buffer) {
    if (body.length < 4) throw new Error('no line')
    const ws = this.lines.get(body.readUInt32BE(0))
    if (ws?.readyState !== WebSocket.OPEN) return
    // It writes faster than the relay takes: that is not kept for it.
    if (ws.bufferedAmount > 8_000_000) return ws.terminate()
    ws.send(body.subarray(4), { binary: true })
  }
}

export const doorDir = () => path.resolve(import.meta.dirname, '../src/pass-door')
