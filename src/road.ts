// This hub's way to other Vocorums: starts the one small program in its lock (pass-lock.ts), carries its sealed bytes to the one
// relay it may use, and hands questions on, both ways. Everything that comes out of the program counts as sent by a stranger.
//
//   connect.ts ◀─ heard(by, question) ─ Road ◀─ frames ─▶ road/door.mjs (locked in)
//                                         └─ WebSocket ─▶ the relay: a fixed address, never one the program names
import type { ChildProcess } from 'node:child_process'
import path from 'node:path'
import { WebSocket } from 'ws'
import { endLocked, startLocked } from './pass-lock.ts'

export type Answer = { ok: boolean; why?: string; [more: string]: unknown }
export type RoadOptions = {
  /** The folder with the program and the road it uses. */
  dir: string
  /** A folder of the hub for what the lock needs. */
  keep: string
  relay: string
  /** Of this hub alone, 32 bytes. */
  key: Buffer
  /** Another hub's question, by the key it proved. The first of a line is `open`: only `ok` lets it ask more. */
  heard: (by: string, question: Record<string, unknown>) => Promise<Answer>
  /** A new line to that hub stands, or there is none any more. */
  line?: (to: string, open: boolean) => void
  /** 20 ms of speech of that hub's person. */
  sound?: (by: string, opus: Buffer) => void
  state?: (state: RoadState) => void
}
export type RoadState = 'starting' | 'online' | 'offline' | 'stormed'
/** What lets this hub in over there the first time: the secret of a link, and the name of its owner. */
export type First = { secret: string | null; name: string }

const MOST_FRAME = 1_100_000, MOST_LINES = 3, DIALS_A_MINUTE = 30, ASKS_A_MINUTE = 1_200, WAITING = 32
const MOST_FRIENDS = 200
const STORM_MS = 10 * 60_000, STANDS_MS = 60_000, MOST_KEPT = 8_000_000
const KEY = /^[0-9a-f]{64}$/
// Of one Opus packet, and how many of one friend in a second: speech has 50.
const MOST_SOUND = 1_275, SOUNDS = 150

const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => { child.once('close', () => r()); endLocked(child) })

export class Road {
  /** The key the other side reaches this one by. */
  id: string | null = null
  private child: ChildProcess | null = null
  private wanted = false
  /** While the program is being started: until then nobody holds it. */
  private starting: Promise<void> | null = null
  private failed = 0
  private again: NodeJS.Timeout | null = null
  private stands: NodeJS.Timeout | null = null
  private lines = new Map<number, WebSocket>()
  private dials: number[] = []
  private asked: number[] = []
  private answering = 0
  private calls = new Set<string>()
  private sounds = new Map<string, { since: number; n: number }>()
  private n = 0
  private waits = new Map<number, { ok: (a: Answer) => void; no: (e: Error) => void; late: NodeJS.Timeout }>()
  private ups: (() => void)[] = []
  /** The hubs a line stands to now. */
  readonly open = new Set<string>()

  constructor(private readonly o: RoadOptions) {}

  start() {
    if (this.wanted) return
    this.wanted = true
    this.begin()
  }

  /** Nothing of it is left when this is done: no program, no line to the relay. */
  async stop() {
    this.wanted = false
    if (this.again) clearTimeout(this.again)
    const child = this.child
    this.gone()
    if (child) await ended(child)
    await this.starting
  }

  /** Its key, once the program runs. */
  async up(): Promise<string> {
    if (!this.child || !this.id) await new Promise<void>((ok, no) => {
      const up = () => { clearTimeout(late); ok() }, late = setTimeout(() => { this.ups = this.ups.filter((u) => u !== up); no(new Error('away')) }, 15_000)
      this.ups.push(up)
    })
    return this.id!
  }

  /** Asks another hub, over the line that stands or a new one. Without a question: only that a line is there, and how it was answered. */
  async ask(to: string, question: Record<string, unknown> | null, first?: First): Promise<Answer> {
    if (!this.wanted) throw new Error('away')
    await this.up()
    const n = ++this.n
    return new Promise((ok, no) => {
      const late = setTimeout(() => { this.waits.delete(n); no(new Error('away')) }, 150_000)
      this.waits.set(n, { ok, no, late })
      this.tell({ t: 'ask', n, to, ...(first && { first }), ...(question && { q: question }) })
    })
  }

  /** People speak with each other over this line, or no longer. */
  calling(to: string, on: boolean) {
    if (on === this.calls.has(to)) return
    if (on) this.calls.add(to)
    else this.calls.delete(to)
    this.tell({ t: 'call', to, on })
  }
  sound(to: string, opus: Buffer) {
    if (this.open.has(to) && this.calls.has(to)) this.frame(2, Buffer.concat([Buffer.from(to, 'hex'), opus]))
  }
  private spoke(body: Buffer) {
    const by = body.toString('hex', 0, 32), now = performance.now()
    if (body.length < 33 || body.length > 32 + MOST_SOUND) throw new Error('no sound')
    // Of a line that is just over, or an older one that a friend's hub still speaks on: that is no fault of the program.
    if (!this.open.has(by) || !this.calls.has(by)) return
    let one = this.sounds.get(by)
    if (!one || now - one.since > 1_000) this.sounds.set(by, (one = { since: now, n: 0 }))
    if (++one.n <= SOUNDS) this.o.sound?.(by, body.subarray(32))
  }

  /** Ends the line to that hub, if there is one. */
  drop(to: string) {
    this.tell({ t: 'drop', to })
  }

  // Stopped and started again meanwhile, it goes on with the one that comes: two would share one key.
  private begin() {
    this.starting ??= this.run().finally(() => {
      this.starting = null
      if (this.wanted && !this.child && !this.again) this.begin()
    })
  }

  private async run() {
    this.o.state?.('starting')
    let child: ChildProcess
    try {
      child = await startLocked({ dir: this.o.dir, file: 'door.mjs' }, this.o.keep)
    } catch (error) {
      console.error('[road]', (error as Error).message)
      return this.retry()
    }
    if (!this.wanted) return ended(child)
    this.child = child
    let buffer: Buffer = Buffer.alloc(0), errors = ''
    child.stdin!.on('error', () => {})
    child.stderr!.on('data', (c) => (errors = (errors + c).slice(-500)))
    child.stdout!.on('data', (chunk: Buffer) => {
      if (this.child !== child) return
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
      while (buffer.length >= 4) {
        const size = buffer.readUInt32BE(0)
        if (size < 1 || size > MOST_FRAME) return void endLocked(child)
        if (buffer.length < 4 + size) return
        const kind = buffer[4], body = buffer.subarray(5, 4 + size)
        buffer = buffer.subarray(4 + size)
        try {
          if (kind === 1) this.send(body)
          else if (kind === 2) this.spoke(body)
          else this.heard(JSON.parse(body.toString('utf8')) as Record<string, unknown>)
        } catch {
          return void endLocked(child)
        }
      }
    })
    child.once('error', () => {})
    child.once('close', () => {
      if (this.child !== child) return
      if (errors.trim()) console.error('[road]', errors.trim().split('\n').find((l) => l.includes('Error')) ?? 'its program ended')
      this.gone()
      this.o.state?.('offline')
      this.retry()
    })
    this.tell({ t: 'begin', key: this.o.key.toString('hex'), relay: this.o.relay })
    for (const to of this.calls) this.tell({ t: 'call', to, on: true })
  }

  private retry() {
    if (!this.wanted || this.again) return
    this.again = setTimeout(() => { this.again = null; if (this.wanted) this.begin() }, Math.min(60_000, 500 * 2 ** this.failed++))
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
    for (const to of [...this.open]) this.stood(to, false)
    if (child) endLocked(child)
  }

  private stood(to: string, open: boolean) {
    // A second one while the first still seems to stand: that hub began anew, and may be one put back from a backup.
    if (!open && !this.open.has(to)) return
    if (open) this.open.add(to)
    else this.open.delete(to)
    this.o.line?.(to, open)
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
      case 'line':
        if (typeof m['with'] !== 'string' || !KEY.test(m['with']) || (m['open'] === true && this.open.size >= MOST_FRIENDS)) throw new Error('no line')
        return this.stood(m['with'], m['open'] === true)
      case 'stormed':
        this.failed = 0
        this.gone()
        this.again = setTimeout(() => { this.again = null; if (this.wanted) this.begin() }, STORM_MS)
        this.again.unref()
        return this.o.state?.('stormed')
      case 'dial': return this.dial(m['s'] as number, m['protocols'])
      case 'shut': this.lines.get(m['s'] as number)?.close(); return
      case 'ask': {
        const by = m['by'], q = m['q']
        if (!Number.isInteger(n) || typeof by !== 'string' || !KEY.test(by) || !q || typeof q !== 'object') throw new Error('no question')
        const child = this.child, say = (a: Answer) => { if (this.child === child) this.tell({ t: 'say', n, a }) }
        if (this.answering >= WAITING || this.often(this.asked, ASKS_A_MINUTE)) return say({ ok: false, why: 'busy' })
        this.answering++
        void this.o.heard(by, q as Record<string, unknown>).then(say, () => say({ ok: false, why: 'error' })).finally(() => this.answering--)
        return
      }
      case 'say': case 'no': {
        const wait = this.waits.get(n)
        if (!wait) return
        this.waits.delete(n)
        clearTimeout(wait.late)
        if (m['t'] === 'say' && m['a'] && typeof m['a'] === 'object') return wait.ok(m['a'] as Answer)
        if (m['why'] !== 'refused') return wait.no(new Error('away'))
        const why = (m['a'] as { why?: unknown } | undefined)?.why
        return wait.ok({ ok: false, why: typeof why === 'string' ? why : 'refused' })
      }
      default: throw new Error('unknown')
    }
  }

  // Where to is not the program's to say: always this hub's relay.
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

/** What of the program lies in the source. `road.wasm` is fetched (road-fetch.ts). */
export const roadDir = () => path.resolve(import.meta.dirname, '../src/road')
