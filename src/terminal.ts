// A shell on one of the owner's machines, inside the app (docs/terminal.md). Off until two
// switches are on: the hub's, per machine (turning it on needs a fresh confirm), and the machine's
// own (its bot says "terminal" in its hello). Each session needs a confirm of its own, runs only
// for a paired device of the hub's owner on the private listener of a hub at security level 3 or
// more, and ends after 15 minutes without input or 2 hours in all. When the app goes (closed, reloaded,
// a phone put away), the shell waits two minutes for the same device to come back, which needs no new
// confirm. The hub passes the bytes on and stores none of them: the last of what the shell showed is
// held in memory, to draw its screen again, and goes with it. It records who opened a session, when, and each command line the machine's
// shell ran (reported by the bot, masked).
//
// The machine's bot opens its own socket out to the hub when asked (TERMINAL_RELAY over the
// gateway): GET /hub/terminal/relay. Over it:
//   hub -> bot  TERMINAL_OPEN {session, cols, rows}, TERMINAL_RESIZE {session, cols, rows}
//   bot -> hub  TERMINAL_READY {session}, TERMINAL_COMMAND {session, line}
//   both        TERMINAL_END {session, code?, error?}
//   both        bytes as binary frames: 4 bytes session number (uint32 big-endian), then the bytes
// The app's stream is a WebSocket, /client/terminal?session=&token=: binary frames are the bytes,
// text frames {t: "resize", cols, rows} and {t: "end"} from the app, and from the hub {t: "live"} after what the shell
// showed before, and {t: "end", reason}; `moved` when the shell goes on in another window.

import crypto from 'node:crypto'
import type http from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { keepPulse } from 'discord-digital-twin/src/pulse'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './mask-secrets.ts'

export const TERMINAL_FEATURE = 'terminal'
// A machine whose own switch the owner turns from the app (TERMINAL_SWITCH {request, at, on}); an older one is turned there.
const SWITCH_FEATURE = 'terminal-switch'
const SWITCH_MS = 10_000
export const TERMINAL_RELAY_PATH = '/hub/terminal/relay'
export const TERMINAL_CLIENT_PATH = '/client/terminal'
const DISPATCH = 'TERMINAL_RELAY'
const CONNECT_MS = 10_000
const READY_MS = 15_000
export const IDLE_MS = 15 * 60_000
export const TOTAL_MS = 2 * 3600_000
// How long a shell waits for the app that left it.
export const AWAY_MS = 2 * 60_000
// What of the shell's output is held to draw its screen again.
const SHOWN_BYTES = 256 * 1024
// The app has this long to open its stream once a session is made.
const STREAM_MS = 60_000
const SWEEP_MS = 15_000

type Link = { ws: WebSocket; next: number }
type Session = {
  id: string
  num: number
  machine: string
  link: Link
  deviceId: string
  deviceName: string
  userId: string
  token: string | null
  client: WebSocket | null
  openedAt: number
  // On the monotonic clock, for the limits: openedAt is the stamp that is shown.
  openedTick: number
  lastInput: number
  // Whether the machine's shell started: told by the machine, or by the session's end.
  started: PromiseWithResolvers<boolean>
  ended: boolean
  // The last of what the shell sent, for a stream that opens after it: the first prompt, or the app come back.
  shown: Buffer[]
  shownBytes: number
  // Since when no app is on it, once one was.
  leftAt: number | null
}
type Refusal = 'hub_off' | 'machine_off' | 'offline' | 'level' | 'not_private'

export class TerminalRefused extends HttpError {
  constructor(readonly reason: Refusal, message: string) {
    super(409, message)
  }
}

export class Terminal {
  private links = new Map<string, Link>()
  private waiting = new Map<string, Array<() => void>>()
  private sessions = new Map<string, Session>()
  private server = new WebSocketServer({ noServer: true, maxPayload: 0 })
  private timer: NodeJS.Timeout | null = null
  // Sessions that test code may end early (now: a later time).
  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async start() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS terminal_switches (machine TEXT PRIMARY KEY, on_since INTEGER NOT NULL, by_device TEXT NOT NULL)')
    await this.db.execute(`CREATE TABLE IF NOT EXISTS terminal_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session TEXT NOT NULL,
      machine TEXT NOT NULL,
      device TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT,
      at INTEGER NOT NULL
    )`)
    await this.db.execute('CREATE INDEX IF NOT EXISTS terminal_audit_machine ON terminal_audit (machine, at)')
    this.timer = setInterval(() => void this.sweep().catch((error) => console.warn('[terminal] sweep failed:', error)), SWEEP_MS)
    this.timer.unref()
  }

  // Nothing is kept to resume: every session ends with the hub.
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const s of [...this.sessions.values()]) void this.end(s, 'The hub is restarting')
  }

  // --- the rules

  levelOk() {
    return this.hub.options.config.localAccess !== 'open' && Boolean(this.hub.privateListener)
  }

  private async hubOn(machine: string) {
    return (await this.db.execute({ sql: 'SELECT 1 FROM terminal_switches WHERE machine = ?', args: [machine] })).rows.length > 0
  }

  private machineOn(machine: string) {
    return this.hub.queues.hasFeature(machine, TERMINAL_FEATURE)
  }

  /** The machine's own switch, turned from here. It says so with its next hello. Off counts at once on the hub, so a
   *  machine that does not answer keeps nothing open. */
  private async turn(machine: string, on: boolean) {
    if (this.machineOn(machine) === on || this.hub.queues.dispatch(machine, 'TERMINAL_SWITCH', { request: crypto.randomBytes(9).toString('base64url'), at: Date.now(), on }, SWITCH_FEATURE) === 0) return
    for (const until = performance.now() + SWITCH_MS; this.machineOn(machine) !== on; await new Promise((resolve) => setTimeout(resolve, 50)))
      if (performance.now() > until) {
        if (on) throw new HttpError(504, 'The machine did not turn its terminal on')
        return
      }
  }

  private owner(v: Viewer) {
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner has a terminal')
  }

  private private(req: http.IncomingMessage) {
    if (!this.hub.privateListener?.owns(req)) throw new TerminalRefused('not_private', 'The terminal opens only over your private network')
  }

  private async known(machine: string) {
    const names = new Set([...this.hub.botTokens.values()].map((m) => m.toLowerCase()))
    if (!names.has(machine)) throw new HttpError(404, 'Unknown machine')
  }

  // --- the machine's socket

  upgradeBot(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    const machine = this.hub.botMachine(req.headers.authorization)?.toLowerCase()
    if (!machine) return void socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    this.server.handleUpgrade(req, socket, head, (ws) => {
      this.links.get(machine)?.ws.close(4000, 'replaced')
      const link: Link = { ws, next: 1 }
      this.links.set(machine, link)
      ws.on('error', () => ws.terminate())
      keepPulse(ws)
      ws.on('message', (raw, binary) => this.fromBot(link, raw as Buffer, binary))
      ws.on('close', () => {
        if (this.links.get(machine) === link) this.links.delete(machine)
        for (const s of [...this.sessions.values()]) if (s.link === link) void this.end(s, 'The machine went offline', false)
      })
      for (const done of this.waiting.get(machine) ?? []) done()
      this.waiting.delete(machine)
    })
  }

  private async link(machine: string): Promise<Link | null> {
    const open = this.links.get(machine)
    if (open) return open
    let asked = 0
    for (const token of this.hub.queues.tokensOf(machine, this.hub.botTokens)) asked += this.hub.twin.sendToGatewayToken(token, DISPATCH, {})
    if (asked === 0) return null
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CONNECT_MS)
      const list = this.waiting.get(machine) ?? []
      list.push(() => (clearTimeout(timer), resolve()))
      this.waiting.set(machine, list)
    })
    return this.links.get(machine) ?? null
  }

  private sessionOf(link: Link, num: unknown) {
    for (const s of this.sessions.values()) if (s.link === link && s.num === num) return s
    return null
  }

  private fromBot(link: Link, raw: Buffer, binary: boolean) {
    if (binary) {
      if (raw.length < 4) return
      const s = this.sessionOf(link, raw.readUInt32BE(0))
      if (!s) return
      const bytes = raw.subarray(4)
      s.shown.push(Buffer.from(bytes))
      s.shownBytes += bytes.length
      while (s.shownBytes > SHOWN_BYTES && s.shown.length > 1) s.shownBytes -= s.shown.shift()!.length
      if (s.client?.readyState === s.client?.OPEN && s.client) s.client.send(bytes, { binary: true })
      return
    }
    let message: { t?: unknown; d?: Record<string, unknown> }
    try {
      message = JSON.parse(raw.toString('utf8'))
    } catch {
      return
    }
    const s = this.sessionOf(link, Number(message.d?.['session']))
    if (!s) return
    if (message.t === 'TERMINAL_READY') s.started.resolve(true)
    else if (message.t === 'TERMINAL_COMMAND' && typeof message.d?.['line'] === 'string') void this.audit(s, 'command', maskSecrets(String(message.d['line']).slice(0, 8192)))
    else if (message.t === 'TERMINAL_END') void this.end(s, typeof message.d?.['error'] === 'string' ? `The shell ended: ${message.d['error']}` : 'The shell ended', false)
  }

  private toBot(s: Session, t: string, d: Record<string, unknown>) {
    if (s.link.ws.readyState === s.link.ws.OPEN) s.link.ws.send(JSON.stringify({ t, d: { session: s.num, ...d } }))
  }

  // --- sessions

  private async audit(s: Session, kind: 'open' | 'command' | 'close', text: string | null) {
    await this.db.execute({ sql: 'INSERT INTO terminal_audit (session, machine, device, user_id, kind, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [s.id, s.machine, s.deviceName, s.userId, kind, text, Date.now()] })
  }

  private async end(s: Session, reason: string, tellBot = true) {
    if (s.ended) return
    s.ended = true
    s.shown = []
    s.started.resolve(false)
    this.sessions.delete(s.id)
    if (tellBot) this.toBot(s, 'TERMINAL_END', {})
    if (s.client && s.client.readyState === s.client.OPEN) {
      s.client.send(JSON.stringify({ t: 'end', reason }))
      s.client.close(4000, 'ended')
    }
    await this.audit(s, 'close', reason).catch(() => {})
    this.hub.events.send('TERMINAL_UPDATE', { machine: s.machine }, { hubOwner: true })
  }

  /** Signed out: at once, not at the next look. */
  async disconnectDevice(id: string) {
    for (const s of [...this.sessions.values()]) if (s.deviceId === id) await this.end(s, 'The device was removed')
  }

  // Idle, too long, a device no longer paired, the level dropped, a switch went off.
  async sweep(now = performance.now()) {
    for (const s of [...this.sessions.values()]) {
      if (now - s.lastInput > IDLE_MS) await this.end(s, 'Ended after 15 minutes without input')
      else if (now - s.openedTick > TOTAL_MS) await this.end(s, 'Ended after 2 hours')
      else if (s.leftAt !== null && now - s.leftAt > AWAY_MS) await this.end(s, 'The app was away for two minutes')
      else if (s.token && s.leftAt === null && now - s.openedTick > STREAM_MS) await this.end(s, 'The app did not connect')
      else if (!this.levelOk()) await this.end(s, 'The hub is no longer private enough for a terminal')
      else if (!(await this.hubOn(s.machine)) || !this.machineOn(s.machine)) await this.end(s, 'The terminal was turned off')
      else if ((await this.hub.store.getDevice(s.deviceId))?.revokedAt) await this.end(s, 'The device was removed')
    }
  }

  // --- the app's routes

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, origin: string | null): Promise<unknown | undefined> {
    if (!pathname.startsWith('/client/machines/') || !/\/terminal(\/|$)/.test(pathname)) return undefined
    const method = req.method ?? 'GET'
    let params: Record<string, string> | null
    this.owner(v)
    if ((params = match('/client/machines/:m/terminal', pathname))) {
      const machine = decodeURIComponent(params['m']!).toLowerCase()
      await this.known(machine)
      if (method === 'GET') return this.state(machine, v)
      if (method === 'PUT') {
        this.private(req)
        const body = await readJson(req)
        if (body['on'] === true) {
          if (!this.levelOk()) throw new TerminalRefused('level', 'The terminal needs security level 3 or more: every browser pairs')
          await this.hub.stepUp.confirmed(v, `terminal-switch:${machine}`, body, origin)
          await this.db.execute({ sql: 'INSERT INTO terminal_switches (machine, on_since, by_device) VALUES (?, ?, ?) ON CONFLICT(machine) DO NOTHING', args: [machine, Date.now(), v.device.id] })
        } else if (body['on'] === false) {
          await this.db.execute({ sql: 'DELETE FROM terminal_switches WHERE machine = ?', args: [machine] })
          for (const s of [...this.sessions.values()]) if (s.machine === machine) await this.end(s, 'The terminal was turned off')
        } else throw new HttpError(400, 'on is true or false')
        // The hub's own switch has changed whether or not the machine's follows: his other devices hear it either way.
        try { await this.turn(machine, body['on']) } finally { this.hub.events.send('TERMINAL_UPDATE', { machine }, { hubOwner: true }) }
        return this.state(machine)
      }
    }
    if ((params = match('/client/machines/:m/terminal/confirm', pathname)) && method === 'POST') {
      const machine = decodeURIComponent(params['m']!).toLowerCase()
      await this.known(machine)
      this.private(req)
      const action = (await readJson(req))['action']
      if (action !== 'switch' && action !== 'open') throw new HttpError(400, 'action is switch or open')
      return this.hub.stepUp.options(v, action === 'switch' ? `terminal-switch:${machine}` : `terminal:${machine}`, origin)
    }
    if ((params = match('/client/machines/:m/terminal/open', pathname)) && method === 'POST') {
      const machine = decodeURIComponent(params['m']!).toLowerCase()
      await this.known(machine)
      this.private(req)
      const body = await readJson(req)
      if (!this.levelOk()) throw new TerminalRefused('level', 'The terminal needs security level 3 or more: every browser pairs')
      if (!(await this.hubOn(machine))) throw new TerminalRefused('hub_off', 'The terminal is off for this machine')
      if (!this.machineOn(machine)) throw new TerminalRefused('machine_off', 'The terminal is off in this machine\'s Kimaki settings')
      await this.hub.stepUp.confirmed(v, `terminal:${machine}`, body, origin)
      return this.open(v, machine, size(body['cols'], 80), size(body['rows'], 24))
    }
    if ((params = match('/client/machines/:m/terminal/back', pathname)) && method === 'POST') {
      this.private(req)
      return this.back(v, decodeURIComponent(params['m']!).toLowerCase())
    }
    if ((params = match('/client/machines/:m/terminal/close', pathname)) && method === 'POST') {
      const machine = decodeURIComponent(params['m']!).toLowerCase()
      for (const s of [...this.sessions.values()]) if (s.machine === machine) await this.end(s, 'Ended from the app')
      return this.state(machine)
    }
    if ((params = match('/client/machines/:m/terminal/history', pathname)) && method === 'GET') {
      const machine = decodeURIComponent(params['m']!).toLowerCase()
      const rows = (await this.db.execute({ sql: 'SELECT session, kind, text, device, at FROM terminal_audit WHERE machine = ? ORDER BY at DESC, id DESC LIMIT 500', args: [machine] })).rows
      return { entries: rows.map((r) => ({ session: String(r['session']), kind: String(r['kind']), text: r['text'] === null ? null : String(r['text']), device: String(r['device']), at: Number(r['at']) })) }
    }
    throw new HttpError(404, 'Not found')
  }

  private async state(machine: string, v?: Viewer) {
    const s = [...this.sessions.values()].find((x) => x.machine === machine)
    return {
      machine,
      hub_on: await this.hubOn(machine),
      machine_on: this.machineOn(machine),
      // It is turned on from here too, not only on the machine itself.
      switches: this.hub.queues.hasFeature(machine, SWITCH_FEATURE),
      online: [...this.hub.botTokens.values()].some((m) => m.toLowerCase() === machine) && this.hub.queues.tokensOf(machine, this.hub.botTokens).size > 0,
      level_ok: this.levelOk(),
      ...(!this.levelOk() && { level_commands: this.hub.options.config.privateListener ? ['vocorum config set localAccess off', 'vocorum restart'] : ['vocorum setup'] }),
      // `left`: this device's own, waiting for it to come back.
      session: s ? { opened_at: s.openedAt, device: s.deviceName, ...(s.leftAt !== null && s.deviceId === v?.device.id && { left: true }) } : null,
    }
  }

  private async open(v: Viewer, machine: string, cols: number, rows: number) {
    // One session per machine: a new confirm takes it over.
    for (const s of [...this.sessions.values()]) if (s.machine === machine) await this.end(s, 'Taken over by a new session')
    const link = await this.link(machine)
    if (!link) throw new TerminalRefused('offline', 'The machine is offline')
    const now = Date.now()
    const tick = performance.now()
    const s: Session = { id: crypto.randomBytes(12).toString('base64url'), num: link.next, machine, link, deviceId: v.device.id, deviceName: v.device.name, userId: v.userId, token: crypto.randomBytes(24).toString('base64url'), client: null, openedAt: now, openedTick: tick, lastInput: tick, started: Promise.withResolvers(), ended: false, shown: [], shownBytes: 0, leftAt: null }
    link.next += 2
    this.sessions.set(s.id, s)
    this.toBot(s, 'TERMINAL_OPEN', { cols, rows })
    const timer = setTimeout(() => s.started.resolve(false), READY_MS)
    const started = await s.started.promise
    clearTimeout(timer)
    if (!started) {
      await this.end(s, 'The machine did not start a shell')
      throw new TerminalRefused('offline', 'The machine did not start a shell')
    }
    await this.audit(s, 'open', null)
    this.hub.events.send('TERMINAL_UPDATE', { machine }, { hubOwner: true })
    void this.tellOthers(v, machine).catch(() => {})
    return { session: s.id, token: s.token }
  }

  // The device that opened it, back within two minutes: the same shell, on a new stream. Everything that
  // would end the shell is asked first, so a device removed a moment ago finds nothing.
  private async back(v: Viewer, machine: string) {
    await this.sweep()
    const s = [...this.sessions.values()].find((x) => x.machine === machine && x.deviceId === v.device.id && x.userId === v.userId && (x.client || x.leftAt !== null))
    if (!s) throw new HttpError(404, 'No shell of this device is open there')
    // The stream it had may not have been missed yet (a phone that changed networks).
    const old = s.client
    s.client = null
    s.leftAt ??= performance.now()
    // Another window of the same browser may still have it: told so, that one lets go and does not take it back.
    if (old) {
      if (old.readyState === old.OPEN) old.send(JSON.stringify({ t: 'end', moved: true, reason: 'It goes on in another window' }))
      old.close(4001, 'moved')
      setTimeout(() => old.terminate(), 1000).unref()
    }
    s.token = crypto.randomBytes(24).toString('base64url')
    return { session: s.id, token: s.token, open_ms: Math.round(performance.now() - s.openedTick) }
  }

  // His other devices hear of every open.
  private async tellOthers(v: Viewer, machine: string) {
    const others = (await this.hub.store.listDevices()).filter((d) => !d.revokedAt && d.id !== v.device.id && this.hub.userOf(d) === v.userId)
    for (const d of others) await this.hub.notifications.pushAll(opened(`terminal:${machine}`, v.device.name), { deviceId: d.id, about: v.device.id })
  }

  // The same notice for a device that was away (owed-alerts.ts): tag as it was sent, from: the device that opened it.
  async notice(tag: string, from: string) {
    const device = (await this.hub.store.listDevices()).find((d) => d.id === from)
    return device ? opened(tag, device.name) : null
  }

  // --- the app's stream

  async upgradeClient(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    try {
      if (!this.hub.privateListener?.owns(req)) throw new HttpError(403, 'Private network only')
      await this.hub.checkHuman(req, TERMINAL_CLIENT_PATH)
      this.hub.auth.checkCsrf(req)
      const device = await this.hub.auth.requireDevice(req)
      const params = new URL(req.url ?? '/', 'http://x').searchParams
      const s = this.sessions.get(params.get('session') ?? '')
      const token = params.get('token') ?? ''
      if (!s || !s.token || s.deviceId !== device.id || token.length !== s.token.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(s.token))) throw new HttpError(403, 'Unknown session')
      s.token = null
      this.server.handleUpgrade(req, socket, head, (ws) => {
        if (s.leftAt !== null) void this.audit(s, 'open', 'back').catch(() => {})
        s.leftAt = null
        s.client = ws
        ws.on('error', () => ws.terminate())
        keepPulse(ws)
        if (s.shown.length) ws.send(Buffer.concat(s.shown), { binary: true })
        // From here on it is the shell itself: what a program asks the terminal is answered again.
        ws.send(JSON.stringify({ t: 'live' }))
        ws.on('message', (raw, binary) => {
          if (s.ended || s.client !== ws) return
          if (binary) {
            s.lastInput = performance.now()
            const bytes = raw as Buffer
            const frame = Buffer.allocUnsafe(4 + bytes.length)
            frame.writeUInt32BE(s.num, 0)
            bytes.copy(frame, 4)
            if (s.link.ws.readyState === s.link.ws.OPEN) s.link.ws.send(frame)
            return
          }
          try {
            const m = JSON.parse(String(raw)) as { t?: unknown; cols?: unknown; rows?: unknown }
            if (m.t === 'resize') this.toBot(s, 'TERMINAL_RESIZE', { cols: size(m.cols, 80), rows: size(m.rows, 24) })
            // Before the stream's own close, which says only that the app went.
            else if (m.t === 'end') void this.end(s, 'Ended from the app')
          } catch {}
        })
        // The app went: the shell waits for it a while (sweep).
        ws.on('close', () => {
          if (s.ended || s.client !== ws) return
          s.client = null
          s.leftAt = performance.now()
        })
      })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
  }
}

const opened = (tag: string, from: string) => ({ kind: 'security' as const, title: `Terminal opened on ${tag.slice('terminal:'.length)}`, body: `From ${from}`, tag, url: '/', channel_id: '', guild_id: null, message_id: null })
const size = (value: unknown, fallback: number) => (Number.isInteger(value) && (value as number) >= 2 && (value as number) <= 1000 ? (value as number) : fallback)
