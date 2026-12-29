// Connect: a person of another Vocorum to write with (docs/connect.md). Two people, one chat among the direct messages, and
// each keeps his own Vocorum: nobody is let in, and no agent sees the chat.
//
//   Sam:   Connect ─▶ link (one day, for the first who uses it, or the first few) ─▶ Robin: Yes ─▶ his hub knocks with it ─▶ `open`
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
import { CAN, FriendCalls } from './connect-calls.ts'
import { FriendBox } from './connect-box.ts'
import { CONNECT_START, connectLinkIn, friendUsername, MOST_FILE, TOO_LARGE_FOR_FRIEND } from './connect-words.ts'
import { FriendJobs } from './connect-jobs.ts'
import type { Hub } from './hub.ts'
import { match, readJson } from './http.ts'
import { endLeft, proven } from './pass-lock.ts'
import { rehearsal } from './rehearsal.ts'
import { Road, type Answer, type First } from './road.ts'
import { road } from './road-fetch.ts'
import { writeWhole } from './whole-file.ts'

/** The relay of everybody whose config says nothing of Connect. Null: it is off for them. An address here is the whole switch: a hub
 *  speaks to it only once its owner makes a link or says yes to one. */
const RELAY_FOR_ALL: string | null = null
/** In /client/state features: this hub can connect with another now. */
export const CONNECT_FEATURE = 'connect-v1'
/** It knows how, and its config has it off: said to who opens a link. */
export const CONNECT_OFF = 'connect-off'
const DAY = 24 * 60 * 60_000, MOST_FRIENDS = 100, MOST_LINKS = 10, MOST_PLACES = 10, FIRST_AGAIN = 5_000, LAST_AGAIN = 5 * 60_000, BYE = 2_000, ANSWERS = 8_000
/** How long the end is kept to be told to one who was away, and how long once he was: an answer may be lost, and he asks again. */
const UNTOLD = 30 * DAY, TOLD = 3 * LAST_AGAIN

/** `id`: his number here, `peer`: the key of his hub. `acked`: how far he has heard this side, `heard`: how far he was heard. `last`: the newest number in his box.
 *  `still`: messages he has heard of, whose files his hub is still fetching. `untold`: until when the end waits here to be told to him. */
export type Friend = { id: string; peer: string; owner: string; name: string; channel: string; since: number; state: 'on' | 'off' | 'left'; acked: number; heard: number; last: number; still: string[]; untold: number }
type Link = { peer: string; secret: string; madeAt: number; relay: string; name: string }

const hash = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex')
/** A name somebody else chose: one line, without what no eye sees and without marks that would draw it. */
const named = (v: unknown) => (typeof v === 'string' ? v.slice(0, 400).normalize('NFC').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').replace(/[<>`*_~|\\[\]@#]/g, '').trim().slice(0, 60) : '') || 'Somebody'

// Version, the hub's key, the secret, the minute it was made in, the relay behind its length, the name.
export function connectLink({ peer, secret, madeAt, relay, name }: Link) {
  // Short enough for a QR code that is easy to read: of a long name the beginning.
  const at = Buffer.alloc(4), to = Buffer.from(relay)
  let called = name
  while (called && 70 + to.length + Buffer.byteLength(called) > 143) called = [...called].slice(0, -1).join('')
  at.writeUInt32BE(Math.floor(madeAt / 60_000))
  return `vocorum://connect/${Buffer.concat([Buffer.from([1]), Buffer.from(peer, 'hex'), Buffer.from(secret, 'base64url'), at, Buffer.from([to.length]), to, Buffer.from(called)]).toString('base64url')}`
}
export function readLink(text: string): Link | null {
  const link = connectLinkIn(text)
  if (!link) return null
  const b = Buffer.from(link.slice('vocorum://connect/'.length), 'base64url')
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
  private making: Promise<unknown> = Promise.resolve()
  private started = false
  private owed: NodeJS.Timeout | null = null
  /** Until when a link may still bring somebody. */
  private linked = 0
  /** Links being made, yeses said and people coming in just now: the road stays for them. `begun`: all there ever were. `missed`: it was to go meanwhile. */
  private using = 0
  private begun = 0
  private missed = false
  readonly box: FriendBox
  readonly calls: FriendCalls
  readonly jobs: FriendJobs
  /** The folder with the program; the tests have one of their own. */
  program = (root: string) => road(root, this.hub.options.config.connect?.from ?? undefined)

  constructor(private readonly hub: Hub) { this.box = new FriendBox(hub, this); this.calls = new FriendCalls(hub, this); this.jobs = new FriendJobs(hub, this) }

  private get db() { return this.hub.store.db }
  /** The tests have one of their own. */
  forAll = RELAY_FOR_ALL
  /** `"connect": null` is off, whatever holds for everybody. */
  private get relay() { const c = this.hub.options.config.connect; return c === null ? null : c?.relays ? c.relays[0] ?? null : this.forAll }
  private get root() { return this.hub.options.paths.root }
  /** Allowed by the config; the program it needs is fetched at the first link. */
  get on() { return this.started && this.relay !== null }

  // Who is a friend is known before anybody is served, also where Connect is switched off since.
  async load() {
    await this.db.execute(`CREATE TABLE IF NOT EXISTS friends (id TEXT PRIMARY KEY, peer TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, name TEXT NOT NULL, channel TEXT NOT NULL, since INTEGER NOT NULL, state TEXT NOT NULL,
      acked INTEGER NOT NULL DEFAULT 0, heard INTEGER NOT NULL DEFAULT 0)`)
    const has = new Set((await this.db.execute('PRAGMA table_info(friends)')).rows.map((r) => String(r['name'])))
    for (const [name, what] of [['still', "TEXT NOT NULL DEFAULT ''"], ['untold', 'INTEGER NOT NULL DEFAULT 0']] as const) if (!has.has(name)) await this.db.execute(`ALTER TABLE friends ADD COLUMN ${name} ${what}`)
    // `places`: how many may come in with one link, each with a key of its own. The table itself refuses one more, and a second time.
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_links (hash TEXT PRIMARY KEY, owner TEXT NOT NULL, until INTEGER NOT NULL, places INTEGER NOT NULL DEFAULT 1, used INTEGER NOT NULL DEFAULT 0, CHECK (used <= places))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_link_uses (hash TEXT NOT NULL, peer TEXT NOT NULL, friend TEXT NOT NULL, PRIMARY KEY (hash, peer))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_road (one INTEGER PRIMARY KEY CHECK (one = 1), key TEXT NOT NULL)')
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_mark (one INTEGER PRIMARY KEY CHECK (one = 1), mark TEXT NOT NULL)')
    await this.box.load()
    await this.jobs.load()
    await this.putBack()
    for (const map of [this.rows, this.byPeer, this.byChat]) map.clear()
    for (const r of (await this.db.execute('SELECT f.*, (SELECT max(n) FROM friend_box b WHERE b.friend = f.id) AS last FROM friends f')).rows) {
      this.keep({ id: String(r['id']), peer: String(r['peer']), owner: String(r['owner']), name: String(r['name']), channel: String(r['channel']), since: Number(r['since']), state: String(r['state']) as Friend['state'], acked: Number(r['acked']), heard: Number(r['heard']), last: Number(r['last'] ?? 0), still: String(r['still']).split(' ').filter(Boolean), untold: Number(r['untold']) })
    }
  }

  async start() {
    if (this.started || !this.relay || rehearsal()) return
    this.started = true
    await endLeft(this.lock)
    await this.box.start()
    await this.jobs.start()
    this.linked = Number((await this.db.execute('SELECT max(until) AS until FROM friend_links')).rows[0]?.['until'] ?? 0)
    if (await this.needed()) this.wake()
    this.owes()
  }

  async stop() {
    await this.jobs.stop()
    this.started = false
    if (this.owed) clearTimeout(this.owed)
    this.calls.stop()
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
    writeWhole(file, mark)
    await this.db.batch([{ sql: 'DELETE FROM friend_links', args: [] }, { sql: 'DELETE FROM friend_link_uses', args: [] }, { sql: 'INSERT INTO friend_mark (one, mark) VALUES (1, ?) ON CONFLICT (one) DO UPDATE SET mark = excluded.mark', args: [mark] }], 'write')
  }

  // --- who is one

  byId(id: string) { return this.rows.get(id) }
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
    if (this.byChat.has(channelId) && files.some((f) => f.size > MOST_FILE)) throw new HttpError(413, TOO_LARGE_FOR_FRIEND)
  }

  /** Said before it is set: an emoji of this hub's own is none over there, and would stand here alone. */
  shows(channelId: string, emoji: string) {
    if (this.byChat.has(channelId) && /:\d+>?$/.test(emoji)) throw new HttpError(400, 'Their Vocorum does not have this emoji. Choose another one.')
  }

  private keep(f: Friend) {
    this.rows.set(f.id, f)
    this.byPeer.set(f.peer, f)
    this.byChat.set(f.channel, f)
    return f
  }

  async save(f: Friend, now: Partial<Pick<Friend, 'state' | 'name' | 'since' | 'acked' | 'still' | 'untold'>>, also: { sql: string; args: string[] }[] = []) {
    Object.assign(f, now)
    await this.db.batch([{ sql: 'UPDATE friends SET state = ?, name = ?, since = ?, acked = ?, still = ?, untold = ? WHERE id = ?', args: [f.state, f.name, f.since, f.acked, f.still.join(' '), f.untold, f.id] }, ...also], 'write')
    if (now.state) this.hub.access.invalidate()
    if (now.state || now.name) this.hub.events.send('FRIENDS_CHANGED', {}, { userId: f.owner })
  }

  /** Both now know each other's key. One who was a friend before is the same person again, in the same chat. */
  private befriend(peer: string, owner: string, name: string, link?: string): Promise<Friend> {
    // One at a time: each has a link of the other and both say yes at the same moment, so he comes in here from both ends.
    const next = this.making.then(() => this.make(peer, owner, name, link))
    this.making = next.catch(() => {})
    return next
  }
  private async make(peer: string, owner: string, name: string, link?: string): Promise<Friend> {
    // With it goes a place of the link: stopped between the two, it would open for one more.
    const used = (id: string) => (link ? [{ sql: 'UPDATE friend_links SET used = used + 1 WHERE hash = ?', args: [link] }, { sql: 'INSERT INTO friend_link_uses (hash, peer, friend) VALUES (?, ?, ?)', args: [link, peer, id] }] : [])
    const old = this.byPeer.get(peer)
    if (old && old.owner !== owner) throw new HttpError(409, 'Somebody else here is connected with them.')
    if (old) {
      await this.save(old, { state: 'on', name, since: old.state === 'on' ? old.since : Date.now(), untold: 0 }, used(old.id))
      await this.hub.twin.prisma.user.update({ where: { id: old.id }, data: { globalName: name } })
      return old
    }
    // There already where the hub stopped right here before.
    const username = friendUsername(peer), had = await this.hub.twin.prisma.user.findFirst({ where: { username, bot: false }, select: { id: true } })
    const id = had?.id ?? (await this.hub.twin.createUser({ id: generateSnowflake(), username, globalName: name }))
    const { id: channel } = await this.hub.dms.between(owner, id)
    const f: Friend = { id, peer, owner, name, channel, since: Date.now(), state: 'on', acked: 0, heard: 0, last: 0, still: [], untold: 0 }
    await this.db.batch([{ sql: 'INSERT INTO friends (id, peer, owner, name, channel, since, state) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [id, peer, owner, name, channel, f.since, f.state] }, ...used(id)], 'write')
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

  /** Whether the road has to stand: a friend, one who does not know yet that he is none, or a link somebody may use. */
  private async needed() {
    if (this.all().some((f) => f.state === 'on' || f.untold > Date.now())) return true
    await this.old()
    return (await this.db.execute('SELECT 1 FROM friend_links WHERE used < places LIMIT 1')).rows.length > 0
  }

  /** Links whose day is over, and more than anybody needs. */
  private async old(keep = MOST_LINKS) {
    await this.db.batch([
      { sql: 'DELETE FROM friend_links WHERE until < ? OR hash IN (SELECT hash FROM friend_links ORDER BY until DESC, rowid DESC LIMIT -1 OFFSET ?)', args: [Date.now(), keep] },
      { sql: 'DELETE FROM friend_link_uses WHERE hash NOT IN (SELECT hash FROM friend_links)', args: [] },
    ], 'write')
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
        line: (to, open) => this.line(to, open), sound: (by, opus) => { const f = this.byPeer.get(by); if (f?.state === 'on') this.calls.sound(f, opus) }, state: (state) => { if (state === 'online') for (const f of this.all()) if (f.state === 'on') this.dial(f, 0) },
      })
      if (!this.started) throw new Error('stopped')
      this.way = way
      way.start()
      return way
    })().finally(() => (this.starting = null)))
  }
  private wake(tries = 0) {
    const again = async () => { if (this.started && (await this.needed().catch(() => true))) this.wake(tries + 1) }
    void this.stand().then(() => this.rested(), (error) => {
      console.error('[connect]', (error as Error).message)
      if (this.started) setTimeout(() => void again(), Math.min(LAST_AGAIN * 12, FIRST_AGAIN * 2 ** tries)).unref()
    })
  }

  private line(to: string, open: boolean) {
    const f = this.byPeer.get(to)
    if (!f || f.state !== 'on') return
    // Whether he can be called has changed with it.
    this.hub.events.send('FRIENDS_CHANGED', {}, { userId: f.owner })
    if (!open) return this.dial(f, FIRST_AGAIN)
    const waits = this.dials.get(f.id)
    if (waits) clearTimeout(waits.timer)
    this.dials.delete(f.id)
    void this.greet(f).catch(() => {})
    this.box.line(f)
    this.calls.line(f)
    void this.jobs.line(f)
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
    const a = await this.ask(f, { op: 'hello', name: await this.nameOf(f.owner), can: CAN })
    if (!a.ok) return
    this.calls.knows(f, a['can'])
    await this.called(f, a['name'])
  }
  /** The owner has another name: those who can be reached hear it now, the others when they come back. */
  renamed(owner: string) {
    for (const f of this.of(owner)) if (f.state === 'on' && this.reached(f)) void this.greet(f).catch(() => {})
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

  /** Somebody is in the call with him, or nobody: files make room for the voices, and a line is held for them. */
  calling(f: Friend, on: boolean) { this.way?.calling(f.peer, on) }
  /** 20 ms of what the person here says. */
  sound(f: Friend, opus: Buffer) { this.way?.sound(f.peer, opus) }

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
    if (f?.state !== 'on') { if (f) await this.toldOver(f); return over }
    if (q['op'] === 'hello') { this.calls.knows(f, q['can']); await this.called(f, q['name']); return { ok: true, name: await this.nameOf(f.owner), can: CAN } }
    if (q['op'] === 'call') return this.calls.heard(f, q)
    if (q['op'] === 'bye') { await this.left(f, BYE); return { ok: true } }
    if (q['op'] === 'job') return this.jobs.heard(f, q)
    return this.box.heard(f, q)
  }

  /** In comes who is a friend, and once whoever has the secret of a link with a place left. Used, old or never made: the same answer. One at a time, so nobody shares the last place. */
  private let(by: string, q: Record<string, unknown>): Promise<Answer> {
    const next = this.lets.then(async (): Promise<Answer> => {
      const f = this.byPeer.get(by), over = { ok: false, why: 'over' }
      if (!this.started) return { ok: false, why: 'away' }
      if (f?.state === 'on') return { ok: true, name: await this.nameOf(f.owner) }
      if (typeof q['secret'] !== 'string') { if (f) await this.toldOver(f); return over }
      if (this.full) return over
      const secret = q['secret']
      return this.use(() => this.come(by, secret, q['name'], f), false)
    })
    this.lets = next.catch(() => {})
    return next
  }
  private async come(by: string, secret: string, name: unknown, f: Friend | undefined): Promise<Answer> {
    const mark = hash(secret), [link] = (await this.db.execute({ sql: 'SELECT owner FROM friend_links l WHERE hash = ? AND until > ? AND used < places AND NOT EXISTS (SELECT 1 FROM friend_link_uses u WHERE u.hash = l.hash AND u.peer = ?)', args: [mark, Date.now(), by] })).rows
    if (!link || (f && f.owner !== link['owner'])) return { ok: false, why: 'over' }
    const made = await this.befriend(by, String(link['owner']), named(name), mark)
    this.hub.events.send('FRIENDS_CHANGED', { came: { name: made.name, channel: made.channel } }, { userId: made.owner })
    this.hub.notifications.connected(made.owner, made.channel, made)
    return { ok: true, name: await this.nameOf(made.owner) }
  }

  private get full() { return this.all().filter((f) => f.state === 'on').length >= MOST_FRIENDS }

  /** `answers`: he asked for it, and his answer goes first, over the line that is dropped then: a room may take long to close. */
  private async left(f: Friend, answers = 0) {
    if (f.state !== 'on') return
    await this.save(f, { state: 'left' })
    const go = async () => {
      this.calls.clear(f)
      // The box before the rooms: they may close only after the two are connected anew.
      await this.box.clear(f)
      await this.jobs.drop(f, 'You are not connected any more', true)
      if (answers) await new Promise((r) => setTimeout(r, answers).unref())
      if (f.state === 'on' || !this.started) return
      this.way?.drop(f.peer)
      await this.rest()
    }
    if (answers) void go().catch((error) => console.error('[connect]', error))
    else await go()
  }

  /** He asked, and hears that they are not connected any more. */
  private async toldOver(f: Friend) {
    if (f.untold <= Date.now() + TOLD) return
    await this.save(f, { untold: Date.now() + TOLD })
    this.owes()
  }
  /** Looks again when nobody has to be told any more, and when the last link has had its day. */
  private owes() {
    if (this.owed) clearTimeout(this.owed)
    const until = Math.max(this.linked, ...this.all().map((f) => f.untold)) - Date.now()
    this.owed = until > 0 ? setTimeout(() => this.rested(), Math.min(until + 1_000, DAY)).unref() : null
  }

  /** Nobody is left to hear: no program runs, and nothing goes to the relay. */
  private async rest() {
    this.owes()
    // Asked anew where somebody began while the database was asked: nothing may come between the last answer and the end.
    for (let begun = -1; begun !== this.begun; ) {
      begun = this.begun
      if (!this.started || (await this.needed())) return
    }
    if (this.using) return void (this.missed = true)
    const way = this.way
    this.way = null
    await way?.stop()
  }

  private rested() { void this.rest().catch((error) => console.error('[connect]', error)) }

  // --- his own hand

  private async links(v: Viewer) {
    await this.old()
    const uses = (await this.db.execute("SELECT hash, friend FROM friend_link_uses WHERE friend != '' ORDER BY rowid")).rows
    return (await this.db.execute({ sql: 'SELECT * FROM friend_links WHERE owner = ? ORDER BY until DESC, rowid DESC', args: [v.userId] })).rows.map((r) => ({
      id: String(r['hash']).slice(0, 24), until: Number(r['until']), places: Number(r['places']),
      taken: uses.filter((u) => u['hash'] === r['hash']).map((u) => ({ id: String(u['friend']), name: this.rows.get(String(u['friend']))?.name ?? 'Somebody' })),
    }))
  }
  /** Nobody comes in with it any more. Who came stays. */
  private async endLink(v: Viewer, id: string) {
    if (/^[a-f0-9]{24}$/.test(id)) await this.db.execute({ sql: 'DELETE FROM friend_links WHERE owner = ? AND substr(hash, 1, 24) = ?', args: [v.userId, id] })
    await this.old()
    await this.rest()
    return { links: await this.links(v) }
  }

  /** What needs the road for its time: with nobody there after it, the road goes again. */
  private async use<T>(what: () => Promise<T>, his = true) {
    this.using++
    this.begun++
    try { return await what() } finally {
      this.using--
      // A stranger who knocks makes no work of his own here.
      if (his || this.missed) { this.missed = false; this.rested() }
    }
  }

  private async link(v: Viewer, body: Record<string, unknown>) {
    const places = body['places'] ?? 1
    if (!Number.isInteger(places) || (places as number) < 1 || (places as number) > MOST_PLACES) throw new HttpError(400, `A link is for 1 to ${MOST_PLACES} people.`)
    if (this.full) throw new HttpError(409, `You can be connected with up to ${MOST_FRIENDS} people.`)
    const way = await this.stand(), secret = crypto.randomBytes(32).toString('base64url'), madeAt = Date.now()
    const peer = way.id ?? (await way.up())
    await this.old(MOST_LINKS - 1)
    await this.db.execute({ sql: 'INSERT INTO friend_links (hash, owner, until, places) VALUES (?, ?, ?, ?)', args: [hash(secret), v.userId, madeAt + DAY, places as number] })
    this.linked = madeAt + DAY
    return { id: hash(secret).slice(0, 24), places, taken: [], link: connectLink({ peer, secret, madeAt, relay: this.relay!, name: await this.nameOf(v.userId) }), until: madeAt + DAY }
  }

  private read(body: Record<string, unknown>) {
    const text = typeof body['link'] === 'string' ? body['link'] : '', link = readLink(text)
    if (!link) throw new HttpError(400, CONNECT_START.test(text) ? 'This link is not whole. Copy it again.' : 'There is no link to connect in it. Copy the whole message.')
    // Only the relay this hub knows: a link sends it nowhere else.
    if (link.relay !== this.relay) throw new HttpError(409, 'This link uses a way this Vocorum does not know.')
    if (link.madeAt + DAY < Date.now()) throw new HttpError(410, 'This link has expired. Ask for a new one.')
    if (link.peer === this.way?.id) throw new HttpError(409, 'This is your own link. Send it to somebody.')
    return link
  }

  private async yes(v: Viewer, body: Record<string, unknown>) {
    if (this.full) throw new HttpError(409, `You can be connected with up to ${MOST_FRIENDS} people.`)
    // One that is no good starts nothing. Whether it is his own is known only once the road is up.
    this.read(body)
    const way = await this.stand()
    await way.up()
    const link = this.read(body), first: First = { secret: link.secret, name: await this.nameOf(v.userId) }
    // A line of theirs may stand from before, and it asks no secret.
    if (way.open.has(link.peer)) way.drop(link.peer)
    const was = this.byPeer.get(link.peer)?.state === 'on'
    const both = (async () => {
      // Its road, or this one, may be coming up only now.
      let a: Answer | null
      for (const until = Date.now() + ANSWERS; ;) {
        a = await way.ask(link.peer, null, first).catch(() => null)
        if (a?.ok) break
        // They said yes to a link of his at the same moment, and are in from their side.
        const came = this.byPeer.get(link.peer)
        if (!was && came?.state === 'on') return came
        if (a?.why === 'over' || Date.now() > until) break
        await new Promise((r) => setTimeout(r, 500))
      }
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
    // Nor does he come back with another link that is out already; one that is made after this lets him in.
    await this.save(f, { state: 'off', untold: Date.now() + UNTOLD }, [{ sql: "INSERT OR IGNORE INTO friend_link_uses (hash, peer, friend) SELECT hash, ?, '' FROM friend_links WHERE owner = ?", args: [f.peer, f.owner] }])
    this.calls.clear(f)
    await this.jobs.drop(f, 'You are not connected any more', true)
    await this.box.clear(f)
    // One who is away hears it when he next asks.
    if (this.reached(f) && await Promise.race([this.way!.ask(f.peer, { op: 'bye' }).then((a) => a.ok || a.why === 'over', () => false), new Promise<false>((r) => setTimeout(r, BYE, false).unref())])) await this.save(f, { untold: 0 })
    this.way?.drop(f.peer)
    await this.rest()
  }

  private async shown(f: Friend) {
    return { user_id: f.id, name: f.name, channel_id: f.channel, state: f.state, since: f.since, ...(f.state === 'on' && { call: this.calls.state(f) }), waiting: f.state === 'on' ? await this.box.waiting(f) : [], never: await this.box.never(f), ...await this.jobs.shown(f) }
  }

  // /client/friends. The hub's owner alone: a link opens a way to his computer.
  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname !== '/client/friends' && !pathname.startsWith('/client/friends/')) return undefined
    if (!this.hub.access.isHubOwner(v.userId) || !this.on) throw new HttpError(404, 'Not found')
    const post = req.method === 'POST'
    if (pathname === '/client/friends' && req.method === 'GET') return { friends: await Promise.all(this.of(v.userId).map((f) => this.shown(f))) }
    if (pathname === '/client/friends' && post) { const body = await readJson(req); return this.use(() => this.yes(v, body)) }
    if (pathname === '/client/friends/link' && post) { const body = await readJson(req); return this.use(() => this.link(v, body)) }
    // Those that still have their day: how many places, and who came. The link itself is kept nowhere.
    if (pathname === '/client/friends/link' && req.method === 'GET') return { links: await this.links(v) }
    const made = match('/client/friends/link/:id', pathname)
    if (made && req.method === 'DELETE') return this.endLink(v, made['id']!)
    if (made && req.method === 'GET') {
      const one = (await this.links(v)).find((l) => l.id === made['id'])
      if (!one) throw new HttpError(410, 'This link is over.')
      return one
    }
    // Who it is from, before he says yes: read from the link, nobody is asked.
    if (pathname === '/client/friends/look' && post) { const { name, madeAt } = this.read(await readJson(req)); return { name, until: madeAt + DAY } }
    const [, , , id, area, ...rest] = pathname.split('/')
    if (area === 'work') {
      const f = this.rows.get(id!)
      if (!f || f.owner !== v.userId) throw new HttpError(404, 'Not found')
      return this.jobs.client(f, req.method ?? 'GET', rest, new URL(req.url ?? '/', 'http://hub'), () => readJson(req))
    }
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
