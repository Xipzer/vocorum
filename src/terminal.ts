// A shell on one of the owner's machines, inside the app (docs/terminal.md). Off until two
// switches are on: the hub's, per machine (turning it on needs a fresh confirm), and the machine's
// own (its bot says "terminal" in its hello). Each session needs a confirm of its own, runs only
// for a paired device of the hub's owner on the private listener of a hub at security level 3 or
// more, and ends after 15 minutes without a key or a paste or 2 hours in all. When the app goes (closed, reloaded,
// a phone put away), the shell waits two minutes for the same device to come back, which needs no new
// confirm. When the line between hub and machine goes (every update restarts the hub), a bot that says "terminal-keep"
// holds the shell for a minute and takes no input for it; the hub knows it again by a secret of which it keeps the
// hash alone. The hub passes the bytes on and stores none of them: the last of what the shell showed is
// held in memory, to draw its screen again, and goes with it. It records who opened a session, when, and each command line the machine's
// shell ran (reported by the bot, masked).
//
// The machine's bot opens its own socket out to the hub when asked (TERMINAL_RELAY over the
// gateway): GET /hub/terminal/relay. Over it:
//   hub -> bot  TERMINAL_OPEN {session, cols, rows, keep?}, TERMINAL_RESIZE {session, cols, rows}
//   bot -> hub  TERMINAL_READY {session}, TERMINAL_COMMAND {session, line} or {session, missing}
//   both        TERMINAL_END {session, code?, error?}
//   bot -> hub  TERMINAL_HELD {keep, open_ms, idle_ms, away_ms, ended?}, or {} for none: its first word, with "terminal-keep"
//   hub -> bot  TERMINAL_KEPT {session, keep}: goes on under this number, with a new secret. The bot sends what the shell
//               showed, the lines that ran meanwhile, then TERMINAL_READY. TERMINAL_END {held}: it is over.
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
import { deviceListener } from './config.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './mask-secrets.ts'
import { botTokenKey } from './store.ts'
import { typed } from './terminal-typed.ts'

export const TERMINAL_FEATURE = 'terminal'
// A machine whose own switch the owner turns from the app (TERMINAL_SWITCH {request, at, on}); an older one is turned there.
const SWITCH_FEATURE = 'terminal-switch'
const SWITCH_MS = 10_000
// What a Kimaki that can have no terminal says instead: Windows too old, no bash or zsh, still trying, run as an administrator, PowerShell restricted, or a part that does not run.
const LACKS = ['old', 'shell', 'trying', 'admin', 'locked', 'part'] as const
// A machine whose bot holds a shell while the line to the hub is gone.
const KEEP_FEATURE = 'terminal-keep'
export const TERMINAL_RELAY_PATH = '/hub/terminal/relay'
export const TERMINAL_CLIENT_PATH = '/client/terminal'
const DISPATCH = 'TERMINAL_RELAY'
const CONNECT_MS = 10_000
const READY_MS = 15_000
export const IDLE_MS = 15 * 60_000
export const TOTAL_MS = 2 * 3600_000
// How long a shell waits for the app that left it.
export const AWAY_MS = 2 * 60_000
// How long a shell waits for the hub, from the last word on its line. A restart takes a few seconds, a slow one twenty.
export const KEEP_MS = 60_000
// What of the shell's output is held to draw its screen again.
const SHOWN_BYTES = 256 * 1024
// The app has this long to open its stream once a session is made.
const STREAM_MS = 60_000
const SWEEP_MS = 15_000
// The most one frame holds. A bot sends 256 KB at once at most, the app a paste in pieces of 1 MB (web/src/terminal-live.ts).
const FRAME_BYTES = 4 * 1024 * 1024

/** `heard`: its last word, by the wall clock. `said`: it has told what it holds, and `told`: once, which is all that counts. */
type Link = { ws: WebSocket; next: number; machine: string; key: string; heard: number; told: boolean; said: PromiseWithResolvers<void> }
/** A shell whose line is gone, as it stands in terminal_open: wall clocks, for the hub that comes after this one.
 *  `left`: since when no app was on it. `over`: why it was ended, whoever is asking about it. */
type Wait = { id: string; machine: string; deviceId: string; deviceName: string; userId: string; keep: string | null; openedAt: number; inputAt: number; leftAt: number | null; heardAt: number; since: number; claimed: boolean; over: string | null }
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
  // The hash of the secret its bot holds it by; null where the bot cannot hold one.
  keep: string | null
  // It runs, and its bot has said all it owed.
  ready: boolean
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
  private waits = new Map<string, Wait>()
  private loaded = Promise.withResolvers<void>()
  private server = new WebSocketServer({ noServer: true, maxPayload: FRAME_BYTES })
  private timer: NodeJS.Timeout | null = null
  private stopping = false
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
    await this.db.execute(`CREATE TABLE IF NOT EXISTS terminal_open (
      session TEXT PRIMARY KEY,
      machine TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device TEXT NOT NULL,
      user_id TEXT NOT NULL,
      keep TEXT,
      opened_at INTEGER NOT NULL,
      input_at INTEGER NOT NULL,
      left_at INTEGER,
      heard_at INTEGER NOT NULL
    )`)
    const since = performance.now()
    for (const r of (await this.db.execute('SELECT * FROM terminal_open')).rows) {
      const w: Wait = { id: String(r['session']), machine: String(r['machine']), deviceId: String(r['device_id']), deviceName: String(r['device']), userId: String(r['user_id']), keep: r['keep'] === null ? null : String(r['keep']), openedAt: Number(r['opened_at']), inputAt: Number(r['input_at']), leftAt: r['left_at'] === null ? null : Number(r['left_at']), heardAt: Number(r['heard_at']), since, claimed: false, over: null }
      this.waits.set(w.id, w)
      if (w.keep === null) await this.endWait(w, 'The hub stopped')
    }
    this.loaded.resolve()
    this.timer = setInterval(() => void this.sweep().catch((error) => console.warn('[terminal] sweep failed:', error)), SWEEP_MS)
    this.timer.unref()
  }

  // A shell its bot can hold waits for the next hub; any other ends with this one.
  async stop() {
    // A shell is not taken back by a hub that goes.
    this.stopping = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const quiet = (error: unknown) => console.warn('[terminal] not written at the stop:', error)
    for (const link of this.links.values()) link.heard = Date.now()
    for (const s of [...this.sessions.values()]) await (s.keep && s.ready ? this.wait(s) : this.end(s, 'The hub is restarting')).catch(quiet)
    for (const link of this.links.values()) link.ws.close(1012, 'restart')
    await Promise.all(this.writes).catch(quiet)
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
    const { queues } = this.hub
    let told = false
    for (const until = performance.now() + SWITCH_MS; this.machineOn(machine) !== on; await new Promise((resolve) => setTimeout(resolve, 50))) {
      told ||= queues.dispatch(machine, 'TERMINAL_SWITCH', { request: crypto.randomBytes(9).toString('base64url'), at: Date.now(), on }, SWITCH_FEATURE) > 0
      // It cannot be switched from here, or it is off and so is its terminal. After a start of the hub it is back in some seconds.
      if (!told && (!on || queues.connected(machine))) return
      if (performance.now() > until) {
        if (on) throw new HttpError(504, told ? 'The machine did not turn its terminal on' : 'This computer is not connected right now. Try again once it is.')
        return
      }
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
    if (this.stopping) return void socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n')
    this.server.handleUpgrade(req, socket, head, (ws) => {
      const link: Link = { ws, next: 1, machine, key: botTokenKey((req.headers.authorization ?? '').replace(/^Bot\s+/i, '')), heard: Date.now(), told: false, said: Promise.withResolvers() }
      const before = this.links.get(machine)
      this.links.set(machine, link)
      if (before) {
        this.cut(before)
        before.ws.close(4000, 'replaced')
      }
      ws.on('error', () => ws.terminate())
      const heard = () => { link.heard = Date.now() }
      ws.on('pong', heard).on('ping', heard).on('message', heard)
      keepPulse(ws)
      ws.on('message', (raw, binary) => this.fromBot(link, raw as Buffer, binary))
      ws.on('close', () => {
        if (this.links.get(machine) === link) this.links.delete(machine)
        link.said.resolve()
        this.cut(link)
      })
      for (const done of this.waiting.get(machine) ?? []) done()
      this.waiting.delete(machine)
    })
  }

  private async link(machine: string): Promise<Link | null> {
    // Once more where its line was replaced meanwhile.
    for (let tries = 0; tries < 2; tries++) {
      const link = await this.dial(machine)
      if (!link) return null
      // What it holds is claimed or over before a new shell gets its number.
      if (this.hub.queues.hasFeature(machine, KEEP_FEATURE, link.key)) await Promise.race([link.said.promise, new Promise((resolve) => setTimeout(resolve, CONNECT_MS))])
      if (link.ws.readyState === link.ws.OPEN) return link
    }
    return null
  }

  private async dial(machine: string): Promise<Link | null> {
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
    if (message.t === 'TERMINAL_HELD') return void this.held(link, message.d ?? {}).catch((error) => console.warn('[terminal] a held shell was not taken back:', error)).finally(() => link.said.resolve())
    const s = this.sessionOf(link, Number(message.d?.['session']))
    if (!s) return
    if (message.t === 'TERMINAL_READY') s.started.resolve(true)
    else if (message.t === 'TERMINAL_COMMAND' && message.d?.['missing'] === true) void this.audit(s, 'note', 'More ran while the line was gone than could be kept')
    else if (message.t === 'TERMINAL_COMMAND' && typeof message.d?.['line'] === 'string') void this.audit(s, 'command', maskSecrets(String(message.d['line']).slice(0, 8192)))
    else if (message.t === 'TERMINAL_END') this.ends(this.end(s, message.d?.['error'] === 'away' ? GONE : typeof message.d?.['error'] === 'string' ? `The shell ended: ${message.d['error']}` : 'The shell ended', false))
  }

  private toBot(s: Session, t: string, d: Record<string, unknown>) {
    if (s.link.ws.readyState === s.link.ws.OPEN) s.link.ws.send(JSON.stringify({ t, d: { session: s.num, ...d } }))
  }

  // --- a shell whose line is gone

  private writes = new Set<Promise<unknown>>()
  /** An end nobody waits for. */
  private ends(done: Promise<unknown>) {
    const it: Promise<unknown> = done.catch((error) => console.warn('[terminal] an end was not written:', error)).finally(() => this.writes.delete(it))
    this.writes.add(it)
  }

  /** The line is gone: what its bot can hold waits, anything else is over. */
  private cut(link: Link) {
    for (const s of [...this.sessions.values()]) if (s.link === link) this.ends(s.keep && s.ready ? this.wait(s) : this.end(s, 'The machine went offline', false))
  }

  private async wait(s: Session) {
    if (s.ended) return
    s.ended = true
    s.shown = []
    this.sessions.delete(s.id)
    const w: Wait = { ...this.row(s), since: performance.now(), claimed: false, over: null }
    this.waits.set(w.id, w)
    // The app goes to look for it, as for any stream that broke.
    const app = s.client
    s.client = null
    app?.close(1012, 'the line is gone')
    await this.write(w)
  }

  /** By the wall clock, which the next hub has too. */
  private row(s: Session): Omit<Wait, 'since' | 'claimed' | 'over'> {
    const now = performance.now(), wall = Date.now(), at = (tick: number) => Math.round(wall - (now - tick))
    return { id: s.id, machine: s.machine, deviceId: s.deviceId, deviceName: s.deviceName, userId: s.userId, keep: s.keep, openedAt: s.openedAt, inputAt: at(s.lastInput), leftAt: s.leftAt === null ? wall : at(s.leftAt), heardAt: s.link.heard }
  }

  // Never puts a row back that an end took away. How many it wrote.
  private async write(w: Omit<Wait, 'since' | 'claimed' | 'over'>) {
    return (await this.db.execute({ sql: 'UPDATE terminal_open SET keep = ?, input_at = ?, left_at = ?, heard_at = ? WHERE session = ?', args: [w.keep, w.inputAt, w.leftAt, w.heardAt, w.id] })).rowsAffected
  }

  private async forget(id: string) {
    await this.db.execute({ sql: 'DELETE FROM terminal_open WHERE session = ?', args: [id] })
  }

  /** Over, also for one that is being asked about just now. It stays in the list until the row is gone, so that who ends it can try again. */
  private async endWait(w: Wait, reason: string) {
    w.over = reason
    await this.forget(w.id)
    if (!this.waits.delete(w.id)) return
    // Its bot was not heard again: the history says what it cannot know.
    if (w.keep !== null) await this.audit(w, 'note', 'What ran after the line to the hub was gone is not known').catch(() => {})
    await this.audit(w, 'close', reason).catch(() => {})
    this.hub.events.send('TERMINAL_UPDATE', { machine: w.machine }, { hubOwner: true })
  }

  private awayFor = (w: Wait) => Date.now() - w.heardAt
  /** Its bot can still hold it. A row from the future says the clock was set back: nothing is known of its age. */
  private holds = (w: Wait) => w.over === null && this.awayFor(w) <= KEEP_MS && this.awayFor(w) > -1000

  /** The bot's first word on a new line: the shell it holds, if it holds one. */
  private async held(link: Link, d: Record<string, unknown>) {
    if (link.told) return
    link.told = true
    const came = performance.now()
    await this.loaded.promise
    const over = () => { if (link.ws.readyState === link.ws.OPEN) link.ws.send(JSON.stringify({ t: 'TERMINAL_END', d: { held: true } })) }
    const keep = typeof d['keep'] === 'string' ? hash(d['keep']) : null
    const its = () => [...this.waits.values()].filter((w) => w.machine === link.machine)
    // Its line before this one may still be asked about, and lets go as it sees that it is gone.
    while (link.ws.readyState === link.ws.OPEN && its().some((w) => w.claimed)) await new Promise((resolve) => setTimeout(resolve, 50))
    if (link.ws.readyState !== link.ws.OPEN) return
    const mine = its()
    const w = keep === null ? undefined : mine.find((x) => x.over === null && x.keep !== null && crypto.timingSafeEqual(Buffer.from(x.keep), Buffer.from(keep)))
    // Before anything is awaited: no second socket finds it.
    if (w) w.claimed = true
    // One that cannot be written as over is over all the same: the next look tries again.
    for (const other of mine) if (other !== w) await this.endWait(other, 'The shell ended').catch(() => {})
    if (!w) return keep === null ? undefined : over()
    const count = (name: string) => (typeof d[name] === 'number' && d[name] >= 0 ? d[name] : Infinity)
    const wall = Date.now()
    const ages = { open: Math.max(count('open_ms'), wall - w.openedAt), idle: Math.max(count('idle_ms'), wall - w.inputAt) }
    // One that ended meanwhile only says what it still owes.
    const why = typeof d['ended'] === 'string' ? null : await this.refused(w, link, ages, count('away_ms'), came).catch(() => 'The hub could not check it')
    // Nothing is awaited from here until it is a session again.
    if (this.stopping || link.ws.readyState !== link.ws.OPEN) return void (w.claimed = false)
    if (w.over !== null) return over()
    if (why !== null) {
      over()
      return this.endWait(w, why)
    }
    const now = performance.now(), secret = crypto.randomBytes(32).toString('base64url')
    const s: Session = { id: w.id, num: link.next, machine: w.machine, link, deviceId: w.deviceId, deviceName: w.deviceName, userId: w.userId, token: null, client: null, openedAt: w.openedAt, openedTick: now - Math.min(ages.open, TOTAL_MS), lastInput: now - Math.min(ages.idle, IDLE_MS), started: Promise.withResolvers(), ended: false, shown: [], shownBytes: 0, leftAt: now - Math.max(0, Date.now() - (w.leftAt ?? w.heardAt)), keep: hash(secret), ready: false }
    link.next += 2
    this.waits.delete(w.id)
    this.sessions.set(s.id, s)
    // An end that came meanwhile took the row.
    if (await this.write(this.row(s)).catch(() => 0) === 0 || s.ended) {
      over()
      return this.end(s, 'The shell could not be taken back', false)
    }
    this.toBot(s, 'TERMINAL_KEPT', { keep: secret })
    link.said.resolve()
    if (!(await this.starts(s))) return this.end(s, 'The machine did not hold the shell')
    await this.audit(s, 'note', 'The line to the hub was gone for a moment; the shell went on')
    this.hub.events.send('TERMINAL_UPDATE', { machine: s.machine }, { hubOwner: true })
  }

  /** Why a held shell is not taken back; null when all that would end it is fine. */
  private async refused(w: Wait, link: Link, ages: { open: number; idle: number }, away: number, came: number): Promise<string | null> {
    if (this.awayFor(w) <= -1000) return 'The clock of the hub was set back'
    // Just started, this hub may not have its private address yet, nor this bot's hello: that is no no, and no yes.
    for (;;) {
      if (Math.max(this.awayFor(w), away + (performance.now() - came)) > KEEP_MS) return GONE
      if (w.over !== null || link.ws.readyState !== link.ws.OPEN) return GONE
      if (this.levelOk() && this.hub.queues.hasFeature(w.machine, TERMINAL_FEATURE, link.key)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (ages.idle > IDLE_MS) return 'Ended after 15 minutes without input'
    if (ages.open > TOTAL_MS) return 'Ended after 2 hours'
    if (Date.now() - (w.leftAt ?? w.heardAt) > AWAY_MS) return 'The app was away for two minutes'
    if (!(await this.hubOn(w.machine))) return 'The terminal was turned off'
    const device = await this.hub.store.getDevice(w.deviceId)
    if (!device || device.revokedAt) return 'The device was removed'
    if (this.hub.userOf(device) !== w.userId || !this.hub.access.isHubOwner(w.userId)) return 'The device is no longer the owner\'s'
    return null
  }

  /** The machine has this long to say that its shell runs. */
  private async starts(s: Session) {
    const timer = setTimeout(() => s.started.resolve(false), READY_MS)
    const started = await s.started.promise
    clearTimeout(timer)
    s.ready = started && !s.ended
    return s.ready
  }

  // --- sessions

  private async audit(s: Pick<Session, 'id' | 'machine' | 'deviceName' | 'userId'>, kind: 'open' | 'command' | 'close' | 'note', text: string | null) {
    await this.db.execute({ sql: 'INSERT INTO terminal_audit (session, machine, device, user_id, kind, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [s.id, s.machine, s.deviceName, s.userId, kind, text, Date.now()] })
  }

  private async end(s: Session, reason: string, tellBot = true) {
    if (s.ended) return
    s.ended = true
    s.shown = []
    s.started.resolve(false)
    this.sessions.delete(s.id)
    // First of all: what was ended is never taken back. The bot and the app hear of it even where that failed.
    const gone = this.forget(s.id)
    await gone.catch(() => {})
    if (tellBot) this.toBot(s, 'TERMINAL_END', {})
    if (s.client && s.client.readyState === s.client.OPEN) {
      s.client.send(JSON.stringify({ t: 'end', reason }))
      s.client.close(4000, 'ended')
    }
    await this.audit(s, 'close', reason).catch(() => {})
    this.hub.events.send('TERMINAL_UPDATE', { machine: s.machine }, { hubOwner: true })
    await gone
  }

  /** Every shell this is true of, running or waiting. */
  private async endWhere(which: (s: { id: string; machine: string; deviceId: string }) => boolean, reason: string) {
    const all = [...[...this.sessions.values()].filter(which).map((s) => this.end(s, reason)), ...[...this.waits.values()].filter(which).map((w) => this.endWait(w, reason))]
    for (const done of await Promise.allSettled(all)) if (done.status === 'rejected') throw done.reason
  }

  /** Signed out: at once, not at the next look. */
  async disconnectDevice(id: string, reason = 'The device was removed') {
    await this.endWhere((s) => s.deviceId === id, reason)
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
      // Its line went while this looked: the row is no longer this one's.
      else if (!s.ended) await this.write({ ...this.row(s), leftAt: s.leftAt === null ? null : this.row(s).leftAt })
    }
    for (const w of [...this.waits.values()]) {
      if (w.claimed) continue
      if (w.over !== null) await this.endWait(w, w.over)
      // Its bot has ended it by now, and may still owe what ran: it gets that long again.
      else if (!this.holds(w) && now - w.since > 2 * KEEP_MS) await this.endWait(w, GONE)
    }
  }

  // --- the app's routes

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, origin: string | null): Promise<unknown | undefined> {
    if (!pathname.startsWith('/client/machines/') || !/\/terminal(\/|$)/.test(pathname)) return undefined
    const method = req.method ?? 'GET'
    let params: Record<string, string> | null
    this.owner(v)
    await this.loaded.promise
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
          await this.endWhere((s) => s.machine === machine, 'The terminal was turned off')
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
      // The app names its own, so an End that reaches the hub late takes no other shell with it.
      const id = (await readJson(req))['session']
      if (typeof id === 'string') await this.db.execute({ sql: 'DELETE FROM terminal_open WHERE session = ? AND machine = ?', args: [id, machine] })
      await this.endWhere((s) => s.machine === machine && (typeof id !== 'string' || s.id === id), 'Ended from the app')
      return this.state(machine)
    }
    if ((params = match('/client/machines/:m/terminal/history', pathname)) && method === 'GET') {
      const machine = decodeURIComponent(params['m']!).toLowerCase()
      const rows = (await this.db.execute({ sql: 'SELECT session, kind, text, device, at FROM terminal_audit WHERE machine = ? ORDER BY at DESC, id DESC LIMIT 500', args: [machine] })).rows
      return { entries: rows.map((r) => ({ session: String(r['session']), kind: String(r['kind']), text: r['text'] === null ? null : String(r['text']), device: String(r['device']), at: Number(r['at']) })) }
    }
    if ((params = match('/client/machines/:m/terminal/history/:session', pathname)) && method === 'DELETE') {
      const machine = params['m']!.toLowerCase()
      // Written over, in the file and in its log: a password typed at the prompt by mistake is why he removes it.
      await this.db.batch(['PRAGMA secure_delete = ON', { sql: 'DELETE FROM terminal_audit WHERE session = ? AND machine = ?', args: [params['session']!, machine] }, 'PRAGMA secure_delete = OFF'], 'write')
      await this.db.emptyLog()
      this.hub.events.send('TERMINAL_UPDATE', { machine }, { hubOwner: true })
      return { ok: true }
    }
    throw new HttpError(404, 'Not found')
  }

  /** Why there can be none on it, as its Kimaki says; `windows`: a Kimaki from before there was one for that. One that says it has the switch or the terminal is asked no further. */
  private async lacks(machine: string): Promise<(typeof LACKS)[number] | 'windows' | undefined> {
    if (this.machineOn(machine) || this.hub.queues.hasFeature(machine, SWITCH_FEATURE)) return undefined
    return LACKS.find((why) => this.hub.queues.hasFeature(machine, `terminal-lacks-${why}`)) ?? (await this.windows(machine) ? 'windows' : undefined)
  }

  private async windows(machine: string) {
    const system = this.hub.queues.system(machine) ?? (this.hub.computerStates.isHere(machine) ? process.platform : undefined)
    if (system) return system === 'win32'
    return (await this.hub.addComputer.list()).added.some((c) => c.name.toLowerCase() === machine && c.system === 'Windows')
  }

  private async state(machine: string, v?: Viewer) {
    const missing = await this.lacks(machine)
    const s = [...this.sessions.values()].find((x) => x.machine === machine)
    const w = s ? undefined : [...this.waits.values()].find((x) => x.machine === machine && this.holds(x))
    const left = s ? s.leftAt !== null && s.deviceId === v?.device.id : w?.deviceId === v?.device.id
    return {
      machine,
      hub_on: await this.hubOn(machine),
      machine_on: this.machineOn(machine),
      // It is turned on from here too, not only on the machine itself.
      switches: this.hub.queues.hasFeature(machine, SWITCH_FEATURE),
      online: [...this.hub.botTokens.values()].some((m) => m.toLowerCase() === machine) && this.hub.queues.tokensOf(machine, this.hub.botTokens).size > 0,
      ...(missing && { missing }),
      level_ok: this.levelOk(),
      ...(!this.levelOk() && { level_commands: deviceListener(this.hub.options.config) ? ['vocorum config set localAccess off', 'vocorum restart'] : ['vocorum setup'] }),
      // `left`: this device's own, waiting for it to come back.
      session: s || w ? { opened_at: (s ?? w)!.openedAt, device: (s ?? w)!.deviceName, ...(left && { left: true }) } : null,
    }
  }

  private async open(v: Viewer, machine: string, cols: number, rows: number) {
    // One session per machine: a new confirm takes it over.
    await this.endWhere((s) => s.machine === machine, 'Taken over by a new session')
    const link = await this.link(machine)
    if (!link) throw new TerminalRefused('offline', 'The machine is offline')
    const now = Date.now()
    const tick = performance.now()
    const secret = this.hub.queues.hasFeature(machine, KEEP_FEATURE, link.key) ? crypto.randomBytes(32).toString('base64url') : null
    const s: Session = { id: crypto.randomBytes(12).toString('base64url'), num: link.next, machine, link, deviceId: v.device.id, deviceName: v.device.name, userId: v.userId, token: crypto.randomBytes(24).toString('base64url'), client: null, openedAt: now, openedTick: tick, lastInput: tick, started: Promise.withResolvers(), ended: false, shown: [], shownBytes: 0, leftAt: null, keep: secret && hash(secret), ready: false }
    link.next += 2
    this.sessions.set(s.id, s)
    const r = this.row(s)
    try {
      await this.db.execute({ sql: 'INSERT INTO terminal_open (session, machine, device_id, device, user_id, keep, opened_at, input_at, left_at, heard_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)', args: [r.id, r.machine, r.deviceId, r.deviceName, r.userId, r.keep, r.openedAt, r.inputAt, r.heardAt] })
    } catch (error) {
      this.ends(this.end(s, 'It could not be written down'))
      throw error
    }
    // Ended before its row was there.
    if (s.ended) {
      await this.forget(s.id)
      throw new TerminalRefused('offline', 'The machine did not start a shell')
    }
    this.toBot(s, 'TERMINAL_OPEN', { cols, rows, ...(secret && { keep: secret }) })
    if (!(await this.starts(s))) {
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
    // Its line is gone or was a moment ago: asked again shortly.
    const soon = s ? !s.ready : [...this.waits.values()].some((x) => x.machine === machine && x.deviceId === v.device.id && x.userId === v.userId && this.holds(x))
    if (soon) throw new HttpError(503, 'The machine is on its way back')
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
            const bytes = raw as Buffer
            if (typed(bytes.toString('latin1'))) s.lastInput = performance.now()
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
            else if (m.t === 'end') this.ends(this.end(s, 'Ended from the app'))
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

const GONE = 'The line to the hub was gone for more than a minute'
const hash = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex')
const opened = (tag: string, from: string) => ({ kind: 'security' as const, title: `Terminal opened on ${tag.slice('terminal:'.length)}`, body: `From ${from}`, tag, url: '/', channel_id: '', guild_id: null, message_id: null })
const size = (value: unknown, fallback: number) => (Number.isInteger(value) && (value as number) >= 2 && (value as number) <= 1000 ? (value as number) : fallback)
