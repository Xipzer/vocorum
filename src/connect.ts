// Connect: a person of another Vocorum to write with (docs/connect.md). Two people, one chat among the direct messages, and
// each keeps his own Vocorum: nobody is let in, and no agent sees the chat.
//
//   Sam:   Connect ─▶ link (one day, for the first who uses it) ─▶ Robin: Yes ─▶ his hub knocks with it ─▶ `open`
//          from then on each hub knows the other by its key alone; either may dial, and both ask on the one line
//
// The way between them is road.ts, what they tell each other connect-box.ts. A friend stands among the hub's people as a person
// in no server with no device: he can sign in nowhere, and only his one chat opens for him, while they are connected.
import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { FriendBox, MOST_FILE } from './connect-box.ts'
import type { Hub } from './hub.ts'
import { match, readJson } from './http.ts'
import { endLeft, proven } from './pass-lock.ts'
import { rehearsal } from './rehearsal.ts'
import { Road, type Answer, type First } from './road.ts'
import { road } from './road-fetch.ts'

/** In /client/state features: this hub can connect with another now. */
export const CONNECT_FEATURE = 'connect-v1'
const DAY = 24 * 60 * 60_000, MOST_FRIENDS = 100, MOST_LINKS = 10, FIRST_AGAIN = 5_000, LAST_AGAIN = 5 * 60_000, BYE = 2_000
const LINK = /vocorum-connect:([A-Za-z0-9_-]{90,800})/

/** `id`: his number here, `peer`: the key of his hub. `acked`: how far he has heard this side, `heard`: how far he was heard. `last`: the newest number in his box. */
export type Friend = { id: string; peer: string; owner: string; name: string; channel: string; since: number; state: 'on' | 'off' | 'left'; acked: number; heard: number; last: number }
type Link = { peer: string; secret: string; madeAt: number; relay: string; name: string }

const hash = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex')
/** A name somebody else chose: one line, without what no eye sees and without marks that would draw it. */
const named = (v: unknown) => (typeof v === 'string' ? v.slice(0, 400).normalize('NFC').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').replace(/[<>`*_~|\\[\]@#]/g, '').trim().slice(0, 60) : '') || 'Somebody'

// Version, the hub's key, the secret, the minute it was made in, the relay behind its length, the name.
export function connectLink({ peer, secret, madeAt, relay, name }: Link) {
  const at = Buffer.alloc(4), to = Buffer.from(relay)
  at.writeUInt32BE(Math.floor(madeAt / 60_000))
  return `vocorum-connect:${Buffer.concat([Buffer.from([1]), Buffer.from(peer, 'hex'), Buffer.from(secret, 'base64url'), at, Buffer.from([to.length]), to, Buffer.from(name)]).toString('base64url')}`
}
export function readLink(text: string): Link | null {
  const b = Buffer.from(LINK.exec(text)?.[1] ?? '', 'base64url')
  if (b.length < 71 || b[0] !== 1 || b.length < 70 + b[69]!) return null
  return { peer: b.subarray(1, 33).toString('hex'), secret: b.subarray(33, 65).toString('base64url'), madeAt: b.readUInt32BE(65) * 60_000, relay: b.subarray(70, 70 + b[69]!).toString(), name: named(b.subarray(70 + b[69]!).toString()) }
}

export class Friends {
  private rows = new Map<string, Friend>()
  private byPeer = new Map<string, Friend>()
  private byChat = new Map<string, Friend>()
  private way: Road | null = null
  private starting: Promise<Road> | null = null
  private dials = new Map<string, { tries: number; timer: NodeJS.Timeout }>()
  /** Said yes to just now: the other side may ask before it is written down here. */
  private saying = new Map<string, Promise<unknown>>()
  private lets: Promise<unknown> = Promise.resolve()
  private started = false
  readonly box: FriendBox
  /** The folder with the program; the tests have one of their own. */
  program = (root: string) => road(root, this.hub.options.config.connect?.from ?? undefined)

  constructor(private readonly hub: Hub) { this.box = new FriendBox(hub, this) }

  private get db() { return this.hub.store.db }
  private get relay() { return this.hub.options.config.connect?.relays[0] ?? null }
  private get root() { return this.hub.options.paths.root }
  /** Allowed by the config; the program it needs is fetched at the first link. */
  get on() { return this.started && this.relay !== null }

  // Who is a friend is known before anybody is served, also where Connect is switched off since.
  async load() {
    await this.db.execute(`CREATE TABLE IF NOT EXISTS friends (id TEXT PRIMARY KEY, peer TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, name TEXT NOT NULL, channel TEXT NOT NULL, since INTEGER NOT NULL, state TEXT NOT NULL,
      acked INTEGER NOT NULL DEFAULT 0, heard INTEGER NOT NULL DEFAULT 0)`)
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_links (hash TEXT PRIMARY KEY, owner TEXT NOT NULL, until INTEGER NOT NULL)')
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_road (one INTEGER PRIMARY KEY CHECK (one = 1), key TEXT NOT NULL)')
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_mark (one INTEGER PRIMARY KEY CHECK (one = 1), mark TEXT NOT NULL)')
    await this.box.load()
    await this.putBack()
    for (const map of [this.rows, this.byPeer, this.byChat]) map.clear()
    for (const r of (await this.db.execute('SELECT f.*, (SELECT max(n) FROM friend_box b WHERE b.friend = f.id) AS last FROM friends f')).rows) {
      this.keep({ id: String(r['id']), peer: String(r['peer']), owner: String(r['owner']), name: String(r['name']), channel: String(r['channel']), since: Number(r['since']), state: String(r['state']) as Friend['state'], acked: Number(r['acked']), heard: Number(r['heard']), last: Number(r['last'] ?? 0) })
    }
  }

  async start() {
    if (this.started || !this.relay || rehearsal()) return
    this.started = true
    await endLeft(this.lock)
    await this.box.start()
    if (await this.needed()) this.wake()
  }

  async stop() {
    this.started = false
    for (const { timer } of this.dials.values()) clearTimeout(timer)
    this.dials.clear()
    const way = this.way
    this.way = null
    await way?.stop()
    await this.starting?.then((r) => r.stop(), () => {})
    await this.box.stop()
  }

  /** A backup that came back has links that were used since: none of them opens again. Told by a mark that is in no backup. */
  private async putBack() {
    const file = path.join(this.hub.options.paths.root, 'road-lock', 'this-hub'), [row] = (await this.db.execute('SELECT mark FROM friend_mark')).rows
    let mark: string | null = null
    try { mark = fs.readFileSync(file, 'utf8') } catch {}
    if (row && mark === row['mark']) return
    mark = crypto.randomUUID()
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, mark, { mode: 0o600 })
    await this.db.batch([{ sql: 'DELETE FROM friend_links', args: [] }, { sql: 'INSERT INTO friend_mark (one, mark) VALUES (1, ?) ON CONFLICT (one) DO UPDATE SET mark = excluded.mark', args: [mark] }], 'write')
  }

  // --- who is one

  is(userId: string) { return this.rows.has(userId) }
  /** Those of one person here: his to see. */
  of(owner: string) { return this.all().filter((f) => f.owner === owner) }
  all() { return [...this.rows.values()] }
  /** While they are connected; after that only what was written stays to be read. */
  open(channelId: string) { return this.byChat.get(channelId)?.state === 'on' }
  inChat(channelId: string | undefined) { const f = this.byChat.get(channelId ?? ''); return f?.state === 'on' ? f : null }
  reached(f: Friend) { return this.way?.open.has(f.peer) === true }
  /** He, where the hub writes what came from him. No device of his is known here, and none can be. */
  viewer(f: Friend): Viewer { return { ...this.hub.byHand, userId: f.id } }

  /** Said before it is sent: the other side would take no larger one. */
  fits(channelId: string, files: { size: number }[]) {
    if (this.byChat.has(channelId) && files.some((f) => f.size > MOST_FILE)) throw new HttpError(413, `A file for a friend can have up to ${MOST_FILE / 1e6} MB.`)
  }

  private keep(f: Friend) {
    this.rows.set(f.id, f)
    this.byPeer.set(f.peer, f)
    this.byChat.set(f.channel, f)
    return f
  }

  async save(f: Friend, now: Partial<Pick<Friend, 'state' | 'name' | 'since' | 'acked'>>, also: { sql: string; args: string[] }[] = []) {
    Object.assign(f, now)
    await this.db.batch([{ sql: 'UPDATE friends SET state = ?, name = ?, since = ?, acked = ? WHERE id = ?', args: [f.state, f.name, f.since, f.acked, f.id] }, ...also], 'write')
    if (now.state) this.hub.access.invalidate()
    if (now.state || now.name) this.hub.events.send('FRIENDS_CHANGED', {}, { userId: f.owner })
  }

  /** Both now know each other's key. One who was a friend before is the same person again, in the same chat. */
  private async befriend(peer: string, owner: string, name: string, link?: string): Promise<Friend> {
    // With it goes the link: stopped between the two, it would open for a second one.
    const used = link ? [{ sql: 'DELETE FROM friend_links WHERE hash = ?', args: [link] }] : []
    const old = this.byPeer.get(peer)
    if (old && old.owner !== owner) throw new HttpError(409, 'Somebody else here is connected with them.')
    if (old) {
      await this.save(old, { state: 'on', name, since: old.state === 'on' ? old.since : Date.now() }, used)
      await this.hub.twin.prisma.user.update({ where: { id: old.id }, data: { globalName: name } })
      return old
    }
    // A user name that nobody can have: with a space and a capital. There already where the hub stopped right here before.
    const username = `Friend ${peer.slice(0, 16)}`, had = await this.hub.twin.prisma.user.findFirst({ where: { username, bot: false }, select: { id: true } })
    const id = had?.id ?? (await this.hub.twin.createUser({ id: generateSnowflake(), username, globalName: name }))
    const { id: channel } = await this.hub.dms.between(owner, id)
    const f: Friend = { id, peer, owner, name, channel, since: Date.now(), state: 'on', acked: 0, heard: 0, last: 0 }
    await this.db.batch([{ sql: 'INSERT INTO friends (id, peer, owner, name, channel, since, state) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [id, peer, owner, name, channel, f.since, f.state] }, ...used], 'write')
    this.keep(f)
    this.hub.access.invalidate()
    this.hub.events.send('FRIENDS_CHANGED', {}, { userId: owner })
    return f
  }

  // --- the road

  private get lock() { return path.join(this.root, 'road-lock') }

  private async key() {
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO friend_road (one, key) VALUES (1, ?)', args: [crypto.randomBytes(32).toString('hex')] })
    return Buffer.from(String((await this.db.execute('SELECT key FROM friend_road')).rows[0]!['key']), 'hex')
  }

  /** Whether the road has to stand: a friend, or a link somebody may use. */
  private async needed() {
    if (this.all().some((f) => f.state === 'on')) return true
    await this.db.execute({ sql: 'DELETE FROM friend_links WHERE until < ?', args: [Date.now()] })
    return (await this.db.execute('SELECT 1 FROM friend_links LIMIT 1')).rows.length > 0
  }

  /** The road, up, with the program fetched and its lock proven on this computer. */
  private async stand(): Promise<Road> {
    if (!this.started) throw new HttpError(409, 'Connect is not on in this Vocorum.')
    if (this.way) return this.way
    return (this.starting ??= (async () => {
      const dir = await this.program(this.root), proof = await proven(dir, this.lock)
      if (!proof.ok) throw new HttpError(409, `Connect cannot run safely on this computer: ${proof.why}`)
      const way: Road = new Road({
        dir, keep: this.lock, relay: this.relay!, key: await this.key(), heard: (by, q) => this.heard(by, q),
        line: (to, open) => this.line(to, open), state: (state) => { if (state === 'online') for (const f of this.all()) if (f.state === 'on') this.dial(f, 0) },
      })
      if (!this.started) throw new Error('stopped')
      this.way = way
      way.start()
      return way
    })().finally(() => (this.starting = null)))
  }
  private wake(tries = 0) {
    void this.stand().catch((error) => {
      console.error('[connect]', (error as Error).message)
      if (this.started) setTimeout(() => { if (this.started) this.wake(tries + 1) }, Math.min(LAST_AGAIN * 12, FIRST_AGAIN * 2 ** tries)).unref()
    })
  }

  private line(to: string, open: boolean) {
    const f = this.byPeer.get(to)
    if (!f || f.state !== 'on') return
    if (!open) return this.dial(f, FIRST_AGAIN)
    const waits = this.dials.get(f.id)
    if (waits) clearTimeout(waits.timer)
    this.dials.delete(f.id)
    void this.greet(f).catch(() => {})
    this.box.line(f)
  }

  /** Reaches for him until a line stands, or his hub says they are no longer connected. */
  private dial(f: Friend, wait: number) {
    if (!this.started || this.dials.has(f.id)) return
    const one = { tries: 0, timer: setTimeout(() => void go(), wait).unref() }
    const go = async () => {
      if (!this.started || f.state !== 'on' || this.reached(f)) return void this.dials.delete(f.id)
      const a = await this.way?.ask(f.peer, null, { secret: null, name: '' }).catch(() => null)
      if (this.dials.get(f.id) !== one) return
      if (a?.ok) return void this.dials.delete(f.id)
      if (a?.why === 'over') { this.dials.delete(f.id); return void this.left(f).catch((error) => console.error('[connect]', error)) }
      const later = Math.min(LAST_AGAIN, FIRST_AGAIN * 2 ** one.tries++)
      one.timer = setTimeout(() => void go(), later * (0.8 + Math.random() * 0.4)).unref()
    }
    this.dials.set(f.id, one)
  }

  /** The name may have changed since. */
  private async greet(f: Friend) {
    const a = await this.ask(f, { op: 'hello', name: await this.nameOf(f.owner) })
    if (a.ok) await this.called(f, a['name'])
  }
  private async called(f: Friend, name: unknown) {
    if (named(name) === f.name) return
    await this.hub.twin.prisma.user.update({ where: { id: f.id }, data: { globalName: named(name) } })
    await this.save(f, { name: named(name) })
  }

  async ask(f: Friend, q: Record<string, unknown>): Promise<Answer> {
    if (!this.way) throw new Error('away')
    const a = await this.way.ask(f.peer, q)
    if (a.why === 'over') { await this.left(f); throw new Error('away') }
    return a
  }

  private async nameOf(userId: string) {
    const u = await this.hub.twin.prisma.user.findUnique({ where: { id: userId }, select: { globalName: true, username: true } })
    return named(u?.globalName ?? u?.username)
  }

  // --- what another hub asks, by the key it proved

  private async heard(by: string, q: Record<string, unknown>): Promise<Answer> {
    const over = { ok: false, why: 'over' }
    if (q['op'] === 'open') return this.let(by, q)
    await this.saying.get(by)?.catch(() => {})
    const f = this.byPeer.get(by)
    // `over` ends the friendship over there, so it is said only where it is so.
    if (!this.started) return { ok: false, why: 'away' }
    if (f?.state !== 'on') return over
    if (q['op'] === 'hello') { await this.called(f, q['name']); return { ok: true, name: await this.nameOf(f.owner) } }
    if (q['op'] === 'bye') { await this.left(f); return { ok: true } }
    return this.box.heard(f, q)
  }

  /** In comes who is a friend, and once whoever has the secret of a link. Used, old or never made: the same answer. One at a time, so a link has one first. */
  private let(by: string, q: Record<string, unknown>): Promise<Answer> {
    const next = this.lets.then(async (): Promise<Answer> => {
      const f = this.byPeer.get(by), over = { ok: false, why: 'over' }
      if (!this.started) return { ok: false, why: 'away' }
      if (f?.state === 'on') return { ok: true, name: await this.nameOf(f.owner) }
      if (typeof q['secret'] !== 'string' || this.full) return over
      const mark = hash(q['secret']), [link] = (await this.db.execute({ sql: 'SELECT owner FROM friend_links WHERE hash = ? AND until > ?', args: [mark, Date.now()] })).rows
      if (!link || (f && f.owner !== link['owner'])) return over
      const made = await this.befriend(by, String(link['owner']), named(q['name']), mark)
      return { ok: true, name: await this.nameOf(made.owner) }
    })
    this.lets = next.catch(() => {})
    return next
  }

  private get full() { return this.all().filter((f) => f.state === 'on').length >= MOST_FRIENDS }

  private async left(f: Friend) {
    if (f.state !== 'on') return
    await this.save(f, { state: 'left' })
    await this.box.clear(f)
    this.way?.drop(f.peer)
    await this.rest()
  }

  /** Nobody is left to hear: no program runs, and nothing goes to the relay. */
  private async rest() {
    if (await this.needed()) return
    const way = this.way
    this.way = null
    await way?.stop()
  }

  // --- his own hand

  private async link(v: Viewer) {
    if (this.full) throw new HttpError(409, `You can be connected with up to ${MOST_FRIENDS} people.`)
    const way = await this.stand(), secret = crypto.randomBytes(32).toString('base64url'), madeAt = Date.now()
    const peer = way.id ?? (await way.up())
    await this.db.batch([
      { sql: 'DELETE FROM friend_links WHERE until < ? OR hash IN (SELECT hash FROM friend_links ORDER BY until DESC LIMIT -1 OFFSET ?)', args: [madeAt, MOST_LINKS - 1] },
      { sql: 'INSERT INTO friend_links (hash, owner, until) VALUES (?, ?, ?)', args: [hash(secret), v.userId, madeAt + DAY] },
    ], 'write')
    return { link: connectLink({ peer, secret, madeAt, relay: this.relay!, name: await this.nameOf(v.userId) }), until: madeAt + DAY }
  }

  private read(body: Record<string, unknown>) {
    const link = readLink(typeof body['link'] === 'string' ? body['link'] : '')
    if (!link) throw new HttpError(400, 'This link is not whole. Copy it again.')
    // Only the relay this hub knows: a link sends it nowhere else.
    if (link.relay !== this.relay) throw new HttpError(409, 'This link uses a way this Vocorum does not know.')
    if (link.madeAt + DAY < Date.now()) throw new HttpError(410, 'This link has expired. Ask for a new one.')
    if (link.peer === this.way?.id) throw new HttpError(409, 'This is your own link. Send it to somebody.')
    return link
  }

  private async yes(v: Viewer, body: Record<string, unknown>) {
    if (this.full) throw new HttpError(409, `You can be connected with up to ${MOST_FRIENDS} people.`)
    const way = await this.stand()
    await way.up()
    const link = this.read(body), first: First = { secret: link.secret, name: await this.nameOf(v.userId) }
    // A line of theirs may stand from before, and it asks no secret.
    if (way.open.has(link.peer)) way.drop(link.peer)
    const both = (async () => {
      const a = await way.ask(link.peer, null, first).catch(() => null)
      if (a?.why === 'over') throw new HttpError(410, 'This link has expired. Ask for a new one.')
      if (!a?.ok) throw new HttpError(504, `${link.name}'s Vocorum does not answer. Try again when it is on.`)
      return this.befriend(link.peer, v.userId, named(a['name']))
    })()
    this.saying.set(link.peer, both)
    const f = await both.finally(() => this.saying.delete(link.peer))
    this.line(f.peer, this.reached(f))
    return this.shown(f)
  }

  private async end(f: Friend) {
    if (f.state !== 'on') return
    await this.save(f, { state: 'off' })
    await this.box.clear(f)
    // One who is away hears it when he next asks.
    if (this.reached(f)) await Promise.race([this.way!.ask(f.peer, { op: 'bye' }).catch(() => {}), new Promise((r) => setTimeout(r, BYE).unref())])
    this.way?.drop(f.peer)
    await this.rest()
  }

  private async shown(f: Friend) {
    return { user_id: f.id, name: f.name, channel_id: f.channel, state: f.state, since: f.since, waiting: f.state === 'on' ? await this.box.waiting(f) : [] }
  }

  // /client/friends. The hub's owner alone: a link opens a way to his computer.
  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname !== '/client/friends' && !pathname.startsWith('/client/friends/')) return undefined
    if (!this.hub.access.isHubOwner(v.userId) || !this.on) throw new HttpError(404, 'Not found')
    const post = req.method === 'POST'
    if (pathname === '/client/friends' && req.method === 'GET') return { friends: await Promise.all(this.of(v.userId).map((f) => this.shown(f))) }
    if (pathname === '/client/friends' && post) return this.yes(v, await readJson(req))
    if (pathname === '/client/friends/link' && post) return this.link(v)
    // Who it is from, before he says yes: read from the link, nobody is asked.
    if (pathname === '/client/friends/look' && post) { const { name, madeAt } = this.read(await readJson(req)); return { name, until: madeAt + DAY } }
    const one = match('/client/friends/:id', pathname)
    if (one && req.method === 'DELETE') {
      const f = this.rows.get(one['id']!)
      if (!f || f.owner !== v.userId) throw new HttpError(404, 'Not found')
      await this.end(f)
      return this.shown(f)
    }
    throw new HttpError(405, 'Method not allowed')
  }
}
