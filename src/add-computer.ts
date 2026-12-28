// "Add a computer" (Machines): the hub's owner makes one line to paste on another computer of his and a short code to
// type there. That computer gets the agent's programs, then its own key (join-computer.ts is its half), and runs an
// agent like the hub's own computer does: its agents can run commands on every machine.
//
// The line names the hub's private address and the fingerprint of its certificate authority, and nothing secret. The
// code works once, for 30 minutes, for five wrong tries, and only on the private listener. A key that does not come
// online within 30 minutes is taken back. Each line and each computer is told on all his devices.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { HttpError, TAGGED } from './auth.ts'
import { addPage } from './add-computer-page.ts'
import { fingerprint } from './ca.ts'
import type { Viewer } from './client-api.ts'
import { deviceListener } from './config.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { ADMIN_MACHINE, machineName, TALK_MACHINE } from './machine-names.ts'
import { machineTrust } from './machine-trust.ts'
import { machineLabel } from './shown-name.ts'
import { normalizeCode, randomCode, sha256, SHORT_CODE_LENGTH } from './store.ts'

export const ADD_COMPUTER_FEATURE = 'add-computer-v1'
const LINE_MS = 30 * 60_000
const TRIES = 5
const LOOK_MS = 5_000
const SCRIPTS = 'https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts'

/** `asking`: the computer whose code was right, and which gets its programs now. */
export type OpenLine = { id: string; made_on: string; expires_at: number; asking: string | null }
/** `news`: he has not put its notice away yet. */
export type AddedComputer = { name: string; system: string; at: number; connected: boolean; news: boolean }
export type Computers = { line: OpenLine | null; added: AddedComputer[] }

type Row = Record<string, unknown>
/** Why a code opens nothing: the other computer says it in its own words. */
class Refused extends HttpError {
  readonly why: string
  constructor(status: number, why: string, message: string) {
    super(status, message)
    this.why = why
  }
}

/** Words of the other computer, for a line of text: no control characters, not long. */
const plain = (value: unknown, most: number) => (typeof value === 'string' ? value.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, most) : '')

export class AddComputer {
  private timer: NodeJS.Timeout | null = null
  private since = Date.now()
  // One at a time: a name is chosen and taken in one step.
  private turn: Promise<unknown> = Promise.resolve()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async start() {
    await this.db.execute(`CREATE TABLE IF NOT EXISTS computer_lines (
      id TEXT PRIMARY KEY, code_hash TEXT NOT NULL, made_at INTEGER NOT NULL, made_on TEXT NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, ended_at INTEGER, again TEXT, asking TEXT,
      claim_hash TEXT, used_at INTEGER, machine TEXT, client_id TEXT, system TEXT, connected_at INTEGER, news INTEGER NOT NULL DEFAULT 1)`)
    this.since = Date.now()
    await this.look()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stopped = true
  }
  private stopped = false

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work, work)
    this.turn = next.catch(() => {})
    return next
  }

  private async rows(sql: string, args: Array<string | number | null> = []) {
    return (await this.db.execute({ sql, args })).rows as Row[]
  }

  /** The line that still opens something. A new one ends the one before, so there is one at most. */
  private async open(): Promise<Row | null> {
    const [row] = await this.rows('SELECT * FROM computer_lines WHERE used_at IS NULL AND ended_at IS NULL AND expires_at > ? AND tries < ? ORDER BY made_at DESC LIMIT 1', [Date.now(), TRIES])
    return row ?? null
  }

  async list(): Promise<Computers> {
    const line = await this.open()
    const keys = new Set((await this.hub.store.listBots()).filter((b) => !b.revokedAt).map((b) => b.clientId))
    const used = (await this.rows('SELECT * FROM computer_lines WHERE used_at IS NOT NULL AND client_id IS NOT NULL ORDER BY used_at')).filter((r) => keys.has(String(r['client_id'])))
    return {
      line: line && { id: String(line['id']), made_on: String(line['made_on']), expires_at: Number(line['expires_at']), asking: line['asking'] == null ? null : String(line['asking']) },
      added: used.map((r) => ({ name: String(r['machine']), system: String(r['system'] ?? ''), at: Number(r['used_at']), connected: r['connected_at'] != null, news: Number(r['news']) === 1 })),
    }
  }

  private async tell() {
    this.hub.events.send('COMPUTERS', { computers: await this.list() }, { userId: this.hub.options.config.ownerUserId })
  }

  private async alert(title: string, body: string, tag: string, except?: string) {
    const owner = this.hub.options.config.ownerUserId
    for (const d of (await this.hub.store.listDevices()).filter((d) => !d.revokedAt && d.id !== except && this.hub.userOf(d) === owner)) {
      await this.hub.notifications.pushAll({ kind: 'security', title, body, tag, url: '/', channel_id: '', guild_id: null, message_id: null }, { deviceId: d.id })
    }
  }

  // While a computer has its key and was never online: seen as it comes, or its key is taken back.
  private async look() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.stopped) return
    const { added } = await this.list()
    const waiting = added.filter((c) => !c.connected)
    if (!waiting.length) return
    const online = new Set((await this.hub.sessions.machines()).filter((m) => m.online).map((m) => m.name))
    let changed = false
    for (const c of waiting) {
      if (online.has(c.name)) {
        await this.rows('UPDATE computer_lines SET connected_at = ? WHERE machine = ? AND used_at = ?', [Date.now(), c.name, c.at])
        changed = true
      // Counted from the hub's own start too: nobody could come online while it was off.
      } else if (Date.now() - Math.max(c.at, this.since) > LINE_MS) {
        await this.hub.store.revokeBot(c.name)
        await this.hub.reload()
        console.log(`[computers] ${c.name} never came online: its key is taken back`)
        changed = true
      }
    }
    if (changed) await this.tell()
    if (this.stopped) return
    this.timer = setTimeout(() => void this.look().catch((error) => console.error('[computers]', error)), LOOK_MS)
    this.timer.unref()
  }

  // --- the owner's app

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, origin: string | null): Promise<unknown | undefined> {
    const at = /^\/client\/computers(?:\/([a-z]+))?$/.exec(pathname)
    if (!at) return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner adds a computer')
    const method = req.method ?? 'GET', what = at[1]
    if (method === 'GET' && !what) return { ...(await this.list()), ...(await this.may()), confirm: !v.device.local }
    if (method === 'POST' && what === 'confirm') return this.hub.stepUp.options(v, 'add-computer', origin)
    if (method === 'POST' && what === 'line') {
      const body = await readJson<Row>(req)
      // Open on its own computer it has no passkey: then he has to sit there.
      if (v.device.local) {
        if (!this.hub.atThisComputer(req)) throw new HttpError(403, 'Open Vocorum on the hub computer for this')
      } else await this.hub.stepUp.confirmed(v, 'add-computer', body, origin)
      return this.make(v, body['again'])
    }
    if (method === 'DELETE' && what === 'line') {
      await this.rows('UPDATE computer_lines SET ended_at = ? WHERE used_at IS NULL AND ended_at IS NULL', [Date.now()])
      await this.tell()
      return null
    }
    if (method === 'POST' && what === 'remove') {
      await this.remove(String((await readJson<Row>(req))['name'] ?? ''))
      return null
    }
    if (method === 'POST' && what === 'seen') {
      await this.rows('UPDATE computer_lines SET news = 0 WHERE machine = ?', [String((await readJson<Row>(req))['name'] ?? '')])
      await this.tell()
      return null
    }
    return undefined
  }

  /** Its key opens nothing from now on, and its connection ends. Its channels and their messages stay. */
  async remove(name: string) {
    if (!(await this.list()).added.some((c) => c.name === name)) throw new HttpError(404, 'No such computer')
    await this.hub.store.revokeBot(name)
    await this.hub.reload()
    console.log(`[computers] ${name} was removed`)
    await this.tell()
  }

  /** What the page needs to know before it offers it. */
  private async may() {
    const listener = this.listener()
    const { again } = await this.names()
    return { reach: listener !== null, tailscale: this.overTailscale(), page: listener && this.overTailscale() ? `http://${this.at(listener)}/add` : null, again }
  }

  private overTailscale() {
    const listener = this.listener()
    return listener !== null && /^(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|fd7a:115c:a1e0:)/i.test(listener.config.address)
  }

  private at({ config: { address }, httpPort }: Pick<NonNullable<ReturnType<AddComputer['listener']>>, 'config' | 'httpPort'>) {
    return `${address.includes(':') ? `[${address}]` : address}:${httpPort}`
  }

  // The same for every computer: where the hub is and how it is known, nothing secret.
  private lines(listener: NonNullable<ReturnType<AddComputer['listener']>>) {
    const to = `${this.at(listener)}/${fingerprint(listener.files.caCert).replace(/:/g, '').toLowerCase()}`
    return {
      unix: `command -v curl >/dev/null && curl -fsSLO ${SCRIPTS}/install.sh || wget -qO install.sh ${SCRIPTS}/install.sh && sh install.sh --join ${to}`,
      windows: `irm ${SCRIPTS}/install.ps1 -OutFile install.ps1; powershell -ExecutionPolicy Bypass -File install.ps1 -Join ${to}`,
    }
  }

  /** The line to copy, for who opens the short address on that computer. Only over Tailscale, where nobody on the way can give another
   *  line than this one: a page at home comes without a certificate. */
  page(userAgent: string) {
    const listener = this.listener()
    return listener && this.overTailscale() ? addPage(this.lines(listener), userAgent) : null
  }

  /** Where another computer reaches this hub, or null: only on the private network, never at a public address. */
  private listener() {
    const listener = this.hub.privateListener
    return listener && deviceListener(this.hub.options.config) && listener.httpPort ? listener : null
  }

  // Every name anything here ever had: a new computer would get the servers, secrets and channels kept by it.
  private async names() {
    const { config, paths } = this.hub.options
    const bots = await this.hub.store.listBots()
    const reserved = [ADMIN_MACHINE, TALK_MACHINE]
    const kept = [...bots.map((b) => b.machine), ...(await this.hub.store.botGuilds()).keys(), ...(config.semiTrusted ?? []), ...(await this.hub.sessions.machines()).map((m) => m.name), ...reserved]
    const taken = new Set(kept.map((name) => name.toLowerCase()))
    return {
      free: (wanted: string) => {
        let name = wanted
        for (let n = 2; taken.has(name) || fs.existsSync(path.join(paths.root, `${name}.env`)); n++) name = `${wanted.slice(0, 32 - `-${n}`.length)}-${n}`
        return name
      },
      again: bots.filter((b) => b.revokedAt && !reserved.includes(b.machine)).map((b) => b.machine),
    }
  }

  private async make(v: Viewer, again: unknown) {
    const listener = this.listener()
    if (!listener) throw new HttpError(409, 'Other devices cannot connect to this hub yet')
    if (again !== undefined && !(await this.names()).again.includes(String(again))) throw new HttpError(400, 'No computer of that name was removed')
    const code = randomCode(SHORT_CODE_LENGTH), id = crypto.randomUUID(), now = Date.now()
    await this.inTurn(() => this.db.batch([
      { sql: 'UPDATE computer_lines SET ended_at = ? WHERE used_at IS NULL AND ended_at IS NULL', args: [now] },
      { sql: 'INSERT INTO computer_lines (id, code_hash, made_at, made_on, expires_at, again) VALUES (?, ?, ?, ?, ?, ?)', args: [id, sha256(code), now, v.device.name, now + LINE_MS, again === undefined ? null : String(again)] },
    ], 'write'))
    console.log(`[computers] a line to add a computer was made on ${JSON.stringify(plain(v.device.name, 60))}`)
    await this.tell()
    void this.alert('A computer can be added to Vocorum', 'For 30 minutes, with a code. If this was not you, take it back in Vocorum.', 'add-computer', v.device.id).catch(() => {})
    return { id, code, expires_at: now + LINE_MS, ...this.lines(listener) }
  }

  // --- the other computer

  /** /hub/join, without a key. Everything a code can do stands behind this gate. */
  private async gate(req: http.IncomingMessage) {
    const listener = this.hub.privateListener
    if (!listener?.owns(req) || !this.listener()) throw new HttpError(404, 'Not found')
    const login = await listener.checkPeer(req)
    if (login === null) return
    if (login !== false && this.hub.isOwnerLogin(login)) return
    if (login === false && listener.unknownLogin(req) === TAGGED) throw new Refused(403, 'tagged', 'This computer is in Tailscale under a tag, not under your account')
    throw new Refused(403, 'account', 'This computer is in Tailscale under another account')
  }

  handleJoin(req: http.IncomingMessage, res: http.ServerResponse) {
    return this.answer(res, async () => {
      await this.gate(req)
      if (req.method === 'GET') return { hub: this.hub.privateListener!.shortName }
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
      const body = await readJson<Row>(req)
      return this.inTurn(() => this.join(body))
    })
  }

  /** With the reason of a no, which the other computer says in its own words. */
  private async answer(res: http.ServerResponse, work: () => Promise<object>) {
    const send = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body))
    try {
      return send(200, await work())
    } catch (error) {
      if (error instanceof Refused) return send(error.status, { error: error.message, why: error.why })
      throw error
    }
  }

  /** The open line, where this is its code. */
  private async opens(codeHash: string): Promise<Row> {
    // Counted first and in the store, so that many at once do not get more tries, nor a hub that starts again.
    const [row] = await this.rows('UPDATE computer_lines SET tries = tries + 1 WHERE used_at IS NULL AND ended_at IS NULL AND tries < ? RETURNING *', [TRIES])
    if (!row) {
      const [last] = await this.rows('SELECT * FROM computer_lines ORDER BY made_at DESC LIMIT 1')
      if (last && last['code_hash'] === codeHash && last['used_at'] != null) throw new Refused(410, 'used', 'This code was used already')
      throw new Refused(410, last && last['ended_at'] == null && Number(last['tries']) >= TRIES ? 'tries' : 'none', 'No code works now')
    }
    if (Number(row['expires_at']) <= Date.now()) throw new Refused(410, 'expired', 'This code has expired')
    if (row['code_hash'] !== codeHash) {
      if (Number(row['tries']) >= TRIES) {
        console.log('[computers] five wrong codes: the line is void')
        await this.tell()
        throw new Refused(410, 'tries', 'Five wrong codes')
      }
      throw new Refused(403, 'wrong', 'That is not the code')
    }
    return row
  }

  private async join(body: Row) {
    const codeHash = sha256(normalizeCode(plain(body['code'], 40)))
    const claim = typeof body['claim'] === 'string' && /^[0-9a-f]{64}$/.test(body['claim']) ? sha256(body['claim']) : null
    const host = plain(body['name'], 60), system = plain(body['system'], 40)
    // The answer with its key was lost on the way: the same computer, by the number only it has.
    const [mine] = claim && body['check'] !== true ? await this.rows('SELECT * FROM computer_lines WHERE claim_hash = ? AND code_hash = ? AND used_at IS NOT NULL', [claim, codeHash]) : []
    if (mine) {
      const now = (await this.list()).added.find((c) => c.name === mine['machine'] && c.at === Number(mine['used_at']))
      if (!now || now.connected) throw new Refused(410, 'used', 'This code was used already')
      return this.key(String(mine['id']), now.name, String(mine['client_id']))
    }
    const row = await this.opens(codeHash), id = String(row['id'])
    if (body['check'] === true) {
      await this.rows('UPDATE computer_lines SET tries = 0, asking = ? WHERE id = ?', [host || 'A computer', id])
      await this.tell()
      return { ok: true }
    }
    if (!claim) throw new HttpError(400, 'claim: 64 hexadecimal characters')
    const { free, again } = await this.names()
    const machine = row['again'] != null && again.includes(String(row['again'])) ? String(row['again']) : free(machineName(host))
    const { rowsAffected } = await this.db.execute({ sql: 'UPDATE computer_lines SET used_at = ?, claim_hash = ?, machine = ?, system = ? WHERE id = ? AND used_at IS NULL AND ended_at IS NULL', args: [Date.now(), claim, machine, system, id] })
    if (!rowsAffected) throw new Refused(410, 'none', 'No code works now')
    const key = await this.key(id, machine)
    console.log(`[computers] ${machine} was added (${JSON.stringify(system)})`)
    void this.alert(`${machineLabel(machine)} was added to Vocorum`, 'Its agents can run commands on your computers. If this was not you, remove it in Vocorum.', `computer:${machine}`).catch(() => {})
    return key
  }

  private async key(id: string, machine: string, instead?: string) {
    const minted = await this.hub.store.addBot(machine, undefined, { ...(instead && { instead }), also: (clientId) => ({ sql: 'UPDATE computer_lines SET client_id = ? WHERE id = ?', args: [clientId, id] }) })
    await this.hub.reload()
    await this.tell()
    void this.look().catch((error) => console.error('[computers]', error))
    return { machine, client_id: minted.clientId, secret: minted.secret, bot_user_id: this.hub.options.config.botUserId }
  }

  /** /hub/computer, with its key: is it online, and `vocorum uninstall` there, which takes back this key and no other. */
  handleBot(req: http.IncomingMessage, res: http.ServerResponse, machine: string) {
    return this.answer(res, () => this.ofComputer(req, machine))
  }

  private async ofComputer(req: http.IncomingMessage, machine: string) {
    if (!(await this.list()).added.some((c) => c.name === machine)) throw new HttpError(404, 'Not a computer that was added')
    if (req.method === 'GET') {
      const online = (await this.hub.sessions.machines()).some((m) => m.name === machine && m.online)
      if (online) await this.look()
      return { machine, online, guild: this.hub.options.config.guildId }
    }
    if (req.method === 'POST') {
      const body = await readJson<Row>(req)
      return this.inTurn(() => this.discord(machine, body))
    }
    if (req.method !== 'DELETE') throw new HttpError(405, 'Method not allowed')
    await this.remove(machine)
    return {}
  }

  /**
   * Its own Kimaki on Discord works together with its agent (discord/added.ts), in the servers that came here from Discord
   * already. Its key alone may not say so: the owner names who is in a server, here with a code. The one it came with counts
   * for as long as it would have been good.
   */
  private async discord(machine: string, body: Row) {
    const { hub } = this
    if (machineTrust(hub.options.config, machine) === 'semi') throw new HttpError(403, 'Only the owner names the servers of this machine')
    const asked = Array.isArray(body['servers']) ? body['servers'].filter((id): id is string => typeof id === 'string' && /^\d{1,20}$/.test(id)).slice(0, 100) : []
    const here = await hub.twin.prisma.channel.findMany({ where: { guildId: { in: asked } }, select: { id: true, guildId: true } })
    const came = await hub.store.cameFromDiscord(here.map((c) => c.id))
    const known = new Set(here.filter((c) => came.has(c.id)).map((c) => c.guildId))
    const servers = hub.guilds.filter((g) => known.has(g.id)).map(({ id, name }) => ({ id, name }))
    if (!servers.length) return { servers, copy: hub.discordCopy.current.hub }
    const now = await hub.guildsOf(machine), bot = (await hub.mirror.machineBots())[machine]
    // Another bot than the one written down is another name for all it says there.
    let owner = false, line: string | null = null
    if (servers.some((g) => !now.includes(g.id)) || (bot && bot.discord_user_id !== body['discord_user_id'])) {
      const [last] = await this.rows('SELECT used_at FROM computer_lines WHERE machine = ? AND used_at IS NOT NULL ORDER BY used_at DESC LIMIT 1', [machine])
      if (!(Number(last?.['used_at']) > Date.now() - LINE_MS)) {
        const code = normalizeCode(plain(body['code'], 40))
        // Asked without one, nobody guessed.
        if (!code) throw new Refused(403, 'code', 'This takes a code of the owner')
        line = String((await this.opens(sha256(code)))['id'])
      }
      owner = true
    }
    // Before the code is spent: it may be the bot of another computer.
    await hub.mirror.machineBot(machine, body, owner ? 'owner' : 'machine')
    if (line) {
      await this.rows('UPDATE computer_lines SET ended_at = ? WHERE id = ?', [Date.now(), line])
      await this.tell()
    }
    await hub.store.setBotGuilds(machine, [...new Set([...now, ...servers.map((g) => g.id)])])
    await hub.reload()
    console.log(`[computers] ${machine} answers on Discord too, in ${servers.length} server(s)`)
    return { servers, copy: hub.discordCopy.current.hub }
  }
}
