// What two connected Vocorums tell each other of their one chat: nothing lost, nothing twice, in order (docs/connect.md).
//
//   his message ─▶ note ─▶ friend_box, numbered ─▶ pump ─▶ take, over there ─▶ friend_in ─▶ work ─▶ the chat
//
// The box holds which message, never its words: they are read when they leave, so an old edit cannot come after a new one. The
// other side says how far it has heard, and that alone moves the box on: after a restart, a cut or a restored backup on either
// side it goes on from there. Whether a message is there already is told by its writer's own number.
//
// What comes in was written by a stranger's computer: each thing is built anew here from named fields, checked one by one.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MessageFlags, MessageType } from 'discord-api-types/v10'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { HttpError } from './auth.ts'
import { messageText as textOf } from './discord/local.ts'
import { LOW_MB, diskFull, freeMb } from './disk-room.ts'
import type { Friend, Friends } from './connect.ts'
import { MOST_FILE } from './connect-words.ts'
import type { Hub } from './hub.ts'
import type { Answer } from './road.ts'

const MOST_ITEMS = 40, MOST_BYTES = 45_000, MOST_WORDS = 1_000_000, MOST_WHOLE = 4_000_000, PIECE = 128 * 1024
const MOST_FILES = 50, MOST_WAITING = 2_000, A_MINUTE = 600, MOST_FACES = 20
/** Of one friend in a day, all files together. */
const FILES_A_DAY = 5_000_000_000
/** More than this comes beside the chat: what is written after it does not wait. */
const BIG = 300_000
const TOGETHER = 3
/** No clock gives a number like this before 2096. Behind a higher one there was soon none left that can be read, and this hub did not start. */
const MOST_N = 4e15
const KEPT_MS = 30 * 24 * 60 * 60_000, SOON = 5_000, AGAIN = 10_000, LOOKS = 2_000, LATE = 60_000, MOST_STILL = 200, MOST_NEVER = 500
const ID = /^\d{1,20}$/
const DO = ['say', 'edit', 'gone', 'react', 'none'] as const

type Ref = { mine: boolean; id: string }
type File = { id: string; name: string; type: string; size: number; sum: string; secs?: number; wave?: string; about?: string }
type Item = { n: number; do: (typeof DO)[number]; id?: string; text?: string; whole?: boolean; files?: File[]; voice?: boolean; reply?: Ref; of?: Ref; emoji?: string; on?: boolean; ago?: number; /** When it was written, by the clock here. */ at?: number }

const sum = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32)
/** Numbers of people, channels and pictures mean something on one hub alone, and would name somebody else on the other. */
export const unnamed = (text: string) => text.replace(/<(@[&!]?|#)(\d{1,20})>/g, '$1$2').replace(/<a?:(\w{1,32}):\d{1,20}>/g, ':$1:')
const words = (v: unknown, most: number) => (typeof v === 'string' ? unnamed(v.slice(0, most)) : '')
const ref = (v: unknown): Ref | undefined => {
  const { mine, id } = (v ?? {}) as Record<string, unknown>
  return typeof mine === 'boolean' && typeof id === 'string' && ID.test(id) ? { mine, id } : undefined
}
/** One picture character as a keyboard makes it: no letters, no number of a picture on a hub. */
const face = (v: unknown) => (typeof v === 'string' && v.length <= 32 && /^(?:\p{RGI_Emoji})$/v.test(v) ? v : null)

function file(v: unknown): File | null {
  const f = (v ?? {}) as Record<string, unknown>
  if (typeof f['id'] !== 'string' || !ID.test(f['id']) || typeof f['sum'] !== 'string' || !/^[0-9a-f]{64}$/.test(f['sum'])) return null
  if (!Number.isSafeInteger(f['size']) || (f['size'] as number) < 0) return null
  const type = typeof f['type'] === 'string' && /^[a-z0-9.+-]{1,60}\/[a-z0-9.+-]{1,100}$/i.test(f['type']) ? f['type'].toLowerCase() : 'application/octet-stream'
  const secs = f['secs'], wave = f['wave'], about = words(f['about'], 1_000)
  return {
    id: f['id'], sum: f['sum'], size: f['size'] as number, type, name: typeof f['name'] === 'string' && f['name'].trim() ? f['name'].slice(0, 200) : 'file',
    ...(typeof secs === 'number' && secs >= 0 && secs < 86_400 && { secs }), ...(typeof wave === 'string' && /^[A-Za-z0-9+/=]{1,400}$/.test(wave) && { wave }), ...(about && { about }),
  }
}

/** One thing of the other side, or null where its number is none. What this version does not know is let past: a newer one may send it. */
function item(v: unknown): Item | null {
  const i = (v ?? {}) as Record<string, unknown>, n = i['n'], what = DO.find((d) => d === i['do'])
  if (!Number.isSafeInteger(n) || (n as number) < 1) return null
  const none = { n: n as number, do: 'none' as const }
  if (!what || what === 'none') return none
  const head = { n: n as number, do: what }
  if (what === 'react') {
    const of = ref(i['of']), emoji = face(i['emoji'])
    return of && emoji ? { ...head, of, emoji, on: i['on'] === true } : none
  }
  if (typeof i['id'] !== 'string' || !ID.test(i['id'])) return none
  if (what === 'gone') return { ...head, id: i['id'] }
  const ago = i['ago'], old = typeof ago === 'number' && ago >= 0 && ago <= KEPT_MS && { at: Date.now() - ago }
  if (i['whole'] === true) return { ...head, id: i['id'], whole: true, ...old }
  const said = { ...head, id: i['id'], text: words(i['text'], MOST_WORDS) }
  if (what === 'edit') return said
  const reply = ref(i['reply']), files = (Array.isArray(i['files']) ? i['files'] : []).slice(0, MOST_FILES).map(file).filter((f) => f !== null)
  return { ...said, ...old, files, ...(i['voice'] === true && { voice: true }), ...(reply && { reply }) }
}

const large = (i: Item) => (i.files ?? []).reduce((all, x) => all + x.size, 0) > BIG

type Attached = { id: string; filename: string; description?: string; duration_secs?: number; waveform?: string }
type Extra = { message_snapshots?: { message?: { content?: string; attachments?: Attached[] } }[]; poll?: { question?: { text?: string }; answers?: { poll_media?: { text?: string } }[] } }
const extraOf = (m: { extra: string | null }) => JSON.parse(m.extra || '{}') as Extra
/** Its own, and those of a message that was forwarded with it. */
const filesOf = (m: { attachments: string; extra: string | null }) => [...(JSON.parse(m.attachments) as Attached[]), ...(extraOf(m).message_snapshots ?? []).flatMap((s) => s.message?.attachments ?? [])]

export class FriendBox {
  private turns = new Map<string, Promise<unknown>>()
  private pumping = new Set<string>()
  private more = new Set<string>()
  /** A line that has just opened: how far the other side has heard is asked anew, as its backup may have come back. */
  private fresh = new Set<string>()
  private working = new Set<string>()
  private apart = new Map<string, Promise<void>>()
  /** Since when one thing that came can't be written, and how long that is tried. */
  private failed = new Map<string, number>()
  patience = 5 * 60_000
  private timers = new Map<string, NodeJS.Timeout>()
  private told = new Set<string>()
  private came = new Map<string, number[]>()
  private loaded = new Map<string, { day: number; bytes: number }>()
  /** Of files that are sent, by their number: a file never changes, and what is not taken at once is offered again and again. */
  private sums = new Map<string, Promise<string>>()
  private running = new Set<Promise<unknown>>()
  private stopped = false
  private unobserve: (() => void) | null = null

  constructor(private readonly hub: Hub, private readonly friends: Friends) {}
  private get db() { return this.hub.store.db }
  private get prisma() { return this.hub.twin.prisma }

  async load() {
    // `message`: this hub's number of it. `about`: of a reaction, what and whether.
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_box (friend TEXT NOT NULL, n INTEGER NOT NULL, do TEXT NOT NULL, message TEXT NOT NULL, about TEXT, PRIMARY KEY (friend, n))')
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_in (friend TEXT NOT NULL, n INTEGER NOT NULL, item TEXT NOT NULL, PRIMARY KEY (friend, n))')
    // Each message both sides have. `id`: its writer's number. `ours`: the number here. `said`: which words of it were put in the box last; empty when it is deleted.
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_messages (friend TEXT NOT NULL, mine INTEGER NOT NULL, id TEXT NOT NULL, ours TEXT NOT NULL, said TEXT, PRIMARY KEY (friend, mine, id))')
    // His messages that the end of the connection kept from getting there.
    await this.db.execute('CREATE TABLE IF NOT EXISTS friend_never (friend TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY (friend, message))')
    await this.db.execute('CREATE INDEX IF NOT EXISTS friend_messages_ours ON friend_messages (ours)')
  }

  async start() {
    this.stopped = false
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      const d = data as { id?: string; ids?: string[]; channel_id?: string; message_id?: string; user_id?: string; emoji?: { id?: string | null; name?: string | null } }
      const f = this.friends.inChat(d.channel_id)
      if (!f) return
      if (event === 'MESSAGE_CREATE' || event === 'MESSAGE_UPDATE' || event === 'MESSAGE_DELETE') this.run(this.note(f, [d.id!]))
      else if (event === 'MESSAGE_DELETE_BULK') this.run(this.note(f, d.ids ?? []))
      else if ((event === 'MESSAGE_REACTION_ADD' || event === 'MESSAGE_REACTION_REMOVE') && d.user_id === f.owner && !d.emoji?.id && face(d.emoji?.name)) this.run(this.reacted(f, d.message_id!, d.emoji!.name!, event === 'MESSAGE_REACTION_ADD'))
    })
    await this.sweep()
    // What was written or changed just as the hub stopped, before it was in the box.
    for (const f of this.friends.all()) if (f.state === 'on') {
      const last = await this.prisma.message.findMany({ where: { channelId: f.channel, authorId: f.owner }, orderBy: { timestamp: 'desc' }, take: 500, select: { id: true } })
      const had = (await this.db.execute({ sql: "SELECT ours FROM friend_messages WHERE friend = ? AND mine = 1 AND said <> '' ORDER BY rowid DESC LIMIT 500", args: [f.id] })).rows.map((r) => String(r['ours']))
      await this.note(f, [...new Set([...had.reverse(), ...last.reverse().map((m) => m.id)])])
    }
  }

  async stop() {
    this.stopped = true
    this.unobserve?.()
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    while (this.running.size) await Promise.allSettled([...this.running])
  }

  private run(work: Promise<unknown>) {
    const quiet = work.catch((error) => { if (!this.stopped) console.error('[connect]', error instanceof Error ? error.message : error) }).finally(() => this.running.delete(quiet))
    this.running.add(quiet)
  }
  private turn<T>(id: string, act: () => Promise<T>): Promise<T> {
    const next = (this.turns.get(id) ?? Promise.resolve()).then(act, act), quiet = next.then(() => {}, () => {})
    this.turns.set(id, quiet)
    void quiet.then(() => { if (this.turns.get(id) === quiet) this.turns.delete(id) })
    return next
  }
  private later(key: string, ms: number, act: () => void) {
    if (this.stopped || this.timers.has(key)) return
    this.timers.set(key, setTimeout(() => { this.timers.delete(key); act() }, ms).unref())
  }

  // --- out

  /** Looks at messages of his and puts in the box what the friend does not know of them yet. */
  private note(f: Friend, ids: string[]) {
    return this.turn(f.id, async () => {
      for (const id of ids) {
        if (f.state !== 'on') return
        const m = await this.prisma.message.findUnique({ where: { id } })
        if (m && (m.channelId !== f.channel || m.authorId !== f.owner || !([MessageType.Default, MessageType.Reply] as number[]).includes(m.type))) continue
        const [row] = (await this.db.execute({ sql: 'SELECT said FROM friend_messages WHERE friend = ? AND mine = 1 AND id = ?', args: [f.id, id] })).rows
        const now = m ? sum(m.content) : ''
        // Of before they were connected, or known as it stands.
        if (row ? row['said'] === now : !m || m.timestamp.getTime() < f.since) continue
        await this.put(f, !row ? 'say' : m ? 'edit' : 'gone', id, null, { sql: 'INSERT INTO friend_messages (friend, mine, id, ours, said) VALUES (?, 1, ?, ?, ?) ON CONFLICT (friend, mine, id) DO UPDATE SET said = excluded.said', args: [f.id, id, id, now] })
      }
    })
  }

  private reacted(f: Friend, message: string, emoji: string, on: boolean) {
    return this.turn(f.id, async () => {
      if (f.state === 'on' && (await this.refOf(f, message))) await this.put(f, 'react', message, JSON.stringify({ emoji, on }))
    })
  }

  // The numbers go by the clock: after a restored backup none comes twice with something else behind it.
  private async put(f: Friend, what: Item['do'], message: string, about: string | null, also?: { sql: string; args: string[] }) {
    const n = Math.max(Date.now() * 1000, f.last + 1, f.acked + 1)
    await this.db.batch([{ sql: 'INSERT INTO friend_box (friend, n, do, message, about) VALUES (?, ?, ?, ?, ?)', args: [f.id, n, what, message, about] }, ...(also ? [also] : [])], 'write')
    f.last = n
    this.pump(f)
    if (what === 'say') this.later(`told ${f.id}`, SOON, () => this.run(this.tell(f)))
  }

  /** What he wrote that is not over there yet. */
  async waiting(f: Friend): Promise<string[]> {
    return (await this.db.execute({ sql: "SELECT message FROM friend_box WHERE friend = ? AND n > ? AND do = 'say' ORDER BY n", args: [f.id, f.acked] })).rows.map((r) => String(r['message'])).concat(f.still)
  }
  /** What he wrote that never will be. */
  async never(f: Friend): Promise<string[]> {
    return (await this.db.execute({ sql: 'SELECT message FROM friend_never WHERE friend = ? ORDER BY rowid DESC LIMIT ?', args: [f.id, MOST_NEVER] })).rows.map((r) => String(r['message']))
  }
  /** His devices hear it only where it takes longer than a moment, and when it is over. */
  private async tell(f: Friend) {
    const waiting = await this.waiting(f)
    if (!waiting.length && !this.told.has(f.id)) return
    if (waiting.length) this.told.add(f.id)
    else this.told.delete(f.id)
    this.hub.events.send('FRIEND_WAITING', { channel_id: f.channel, waiting }, { userId: f.owner })
  }

  line(f: Friend) {
    this.fresh.add(f.id)
    this.pump(f)
    this.work(f)
  }

  /** Something may be there to send, or somebody to send it to. */
  pump(f: Friend) {
    if (this.stopped || f.state !== 'on' || !this.friends.reached(f)) return
    if (this.pumping.has(f.id)) return void this.more.add(f.id)
    this.pumping.add(f.id)
    this.run(this.send(f).catch((error) => {
      // Also after `away`: one answer that was late says so too, while the line stands. Where none is, `pump` leaves by itself.
      this.later(`pump ${f.id}`, AGAIN, () => this.pump(f))
      if ((error as Error).message !== 'away' && (error as Error).message !== 'busy') throw error
    }).finally(() => {
      this.pumping.delete(f.id)
      if (this.more.delete(f.id)) this.pump(f)
    }))
  }

  private async send(f: Friend) {
    for (let back = 0; !this.stopped && f.state === 'on'; ) {
      const rows = (await this.db.execute({ sql: 'SELECT n, do, message, about FROM friend_box WHERE friend = ? AND n > ? ORDER BY n LIMIT ?', args: [f.id, f.acked, MOST_ITEMS] })).rows
      if (!rows.length && !this.fresh.has(f.id)) break
      const items: Item[] = []
      let size = 0
      for (const row of rows) {
        // How long ago, not when: the two clocks may differ.
        const ago = row['do'] === 'say' && Date.now() - Number(await this.writtenAt(String(row['message'])))
        let it = await this.build(f, Number(row['n']), String(row['do']) as Item['do'], String(row['message']), row['about'] == null ? null : String(row['about']))
        // Too long for a question: he fetches it in pieces, as a file.
        if (Buffer.byteLength(JSON.stringify(it)) > MOST_BYTES) it = { n: it.n, do: it.do, id: it.id!, whole: true }
        if (ago !== false) it.ago = Math.max(0, ago)
        size += Buffer.byteLength(JSON.stringify(it))
        if (items.length && size > MOST_BYTES) break
        items.push(it)
      }
      const a = await this.friends.ask(f, { op: 'take', after: f.acked, items }), n = a['n'], last = items.at(-1)?.n ?? f.acked
      this.fresh.delete(f.id)
      if (a.ok && n === last) {
        // An older Vocorum does not say which files it is still fetching.
        const still = (Array.isArray(a['still']) ? a['still'] : []).slice(0, MOST_STILL).filter((id): id is string => typeof id === 'string' && ID.test(id))
        if (rows.length || still.join() !== f.still.join()) await this.friends.save(f, { acked: last, still })
        back = 0
        continue
      }
      // It has heard less than was known here (its backup came back), or more (this one's did, or an answer was lost).
      if (a.ok || a.why !== 'other' || !Number.isSafeInteger(n) || (n as number) < 0 || (n as number) > MOST_N || n === f.acked || ++back > 3) throw new Error('busy')
      if ((n as number) > f.acked) await this.ahead(f, n as number)
      await this.friends.save(f, { acked: n as number })
    }
    if (f.state !== 'on') return
    if (f.still.length) this.later(`still ${f.id}`, LOOKS, () => { this.fresh.add(f.id); this.pump(f) })
    if (this.told.has(f.id)) await this.tell(f)
    await this.db.execute({ sql: 'DELETE FROM friend_box WHERE friend = ? AND n <= ? AND n < ?', args: [f.id, f.acked, (Date.now() - KEPT_MS) * 1000] })
  }

  /** He has heard further than what still waits here. By a number of this box he has heard that too, and the answer was lost. By any other,
   *  a second copy of this hub spoke with him: what waits here goes behind it, and what he has already he knows by its writer's number. */
  private ahead(f: Friend, n: number) {
    return this.turn(f.id, async () => {
      const [row] = (await this.db.execute({ sql: 'SELECT min(n) AS low, max(n) AS high, max(n = ?) AS ours FROM friend_box WHERE friend = ? AND n > ?', args: [n, f.id, f.acked] })).rows
      if (row?.['low'] == null || Number(row['ours']) || Number(row['low']) > n) return
      const on = Math.max(Date.now() * 1000, f.last + 1, n + 1) - Number(row['low'])
      await this.db.execute({ sql: 'UPDATE friend_box SET n = n + ? WHERE friend = ? AND n > ?', args: [on, f.id, f.acked] })
      f.last = Number(row['high']) + on
    })
  }

  private async writtenAt(id: string) { return (await this.prisma.message.findUnique({ where: { id }, select: { timestamp: true } }))?.timestamp ?? Date.now() }

  private async refOf(f: Friend, ours: string): Promise<Ref | undefined> {
    const [row] = (await this.db.execute({ sql: 'SELECT mine, id FROM friend_messages WHERE ours = ? AND friend = ?', args: [ours, f.id] })).rows
    return row && { mine: Number(row['mine']) === 1, id: String(row['id']) }
  }

  private async build(f: Friend, n: number, what: Item['do'], message: string, about: string | null): Promise<Item> {
    if (what === 'gone') return { n, do: what, id: message }
    if (what === 'react') {
      const of = await this.refOf(f, message), { emoji, on } = JSON.parse(about!) as { emoji: string; on: boolean }
      return of ? { n, do: what, of, emoji, on } : { n, do: 'none' }
    }
    const m = await this.prisma.message.findUnique({ where: { id: message } })
    // Deleted before it left: that stands behind it in the box, and there is nothing to delete then.
    if (!m) return { n, do: 'none' }
    const said: Item = { n, do: what, id: message, text: (await this.wordsOf(m)).slice(0, MOST_WORDS) }
    if (what === 'edit') return said
    const all = filesOf(m), left = all.slice(MOST_FILES).map((a) => a.filename)
    const files = await Promise.all(all.slice(0, MOST_FILES).map(async (a): Promise<File | null> => {
      const row = await this.hub.store.getAttachment(a.id)
      if (!row || !(await this.hub.attachments.whole(row))) { left.push(a.filename); return null }
      return { id: row.id, name: row.filename, type: row.contentType, size: row.size, sum: await this.sumOf(row), ...(a.duration_secs != null && { secs: a.duration_secs }), ...(a.waveform && { wave: a.waveform }), ...(a.description && { about: a.description }) }
    }))
    const to = (JSON.parse(m.messageReference || 'null') as { message_id?: string; type?: number } | null), reply = m.type === MessageType.Reply && to?.message_id ? await this.refOf(f, to.message_id) : undefined
    const without = left.map((name) => `*${name} could not be sent.*`).join('\n').slice(0, MOST_WORDS / 2)
    return { ...said, ...(without && { text: [said.text!.slice(0, MOST_WORDS - without.length - 1), without].filter((t) => t.trim()).join('\n') }), files: files.filter((x) => x !== null), ...(m.flags & MessageFlags.IsVoiceMessage && { voice: true }), ...(reply && { reply }) }
  }

  private sumOf(row: { id: string; filename: string }) {
    let made = this.sums.get(row.id)
    if (!made) {
      if (this.sums.size > 500) this.sums.clear()
      this.sums.set(row.id, (made = this.hub.attachments.digest(row)))
      made.catch(() => this.sums.delete(row.id))
    }
    return made
  }

  /** As it reads for him: names instead of this hub's numbers, and of a forwarded message its words. */
  private async wordsOf(m: { content: string; extra: string | null }) {
    const { message_snapshots: shots, poll } = extraOf(m), forwarded = (shots ?? []).map((s) => textOf((s.message ?? {}) as Parameters<typeof textOf>[0])).filter((t) => t.trim()).map((t) => t.split('\n').map((l) => `> ${l}`).join('\n'))
    // Votes do not cross yet: he reads what is asked.
    const asked = poll ? [`**${poll.question?.text ?? 'Poll'}**`, ...(poll.answers ?? []).map((a) => `- ${a.poll_media?.text ?? ''}`), '*A poll. Votes do not reach the other Vocorum yet.*'].join('\n') : ''
    let text = [m.content, ...(shots?.length ? ['*Forwarded*', ...forwarded] : []), asked].filter((t) => t.trim()).join('\n')
    for (const [all, kind, id] of [...text.matchAll(/<(@!?|#)(\d{1,20})>/g)]) {
      const name = kind === '#' ? (await this.prisma.channel.findUnique({ where: { id: id! }, select: { name: true } }))?.name : await this.prisma.user.findUnique({ where: { id: id! }, select: { globalName: true, username: true } }).then((u) => u && (u.globalName ?? u.username))
      text = text.replaceAll(all, () => `${kind![0]}${name ?? 'unknown'}`)
    }
    return unnamed(text)
  }

  // --- in

  /** What a friend's hub asks. `f` is known by its key. */
  async heard(f: Friend, q: Record<string, unknown>): Promise<Answer> {
    if (q['op'] === 'take') return this.turn(f.id, () => this.take(f, q))
    if (q['op'] === 'file') return this.piece(f, q)
    return { ok: false, why: 'unknown' }
  }

  private async take(f: Friend, q: Record<string, unknown>): Promise<Answer> {
    if (f.state !== 'on') return { ok: false, why: 'over' }
    if (q['after'] !== f.heard) return { ok: false, why: 'other', n: f.heard }
    const items = (Array.isArray(q['items']) ? q['items'] : []).slice(0, MOST_ITEMS).map(item)
    let n = f.heard
    for (const i of items) {
      if (!i || i.n <= n) return { ok: false, why: 'no' }
      n = i.n
    }
    const now = Date.now(), came = (this.came.get(f.id) ?? []).filter((t) => t > now - 60_000)
    if (came.length + items.length > A_MINUTE) return { ok: false, why: 'busy' }
    const [waits] = (await this.db.execute({ sql: 'SELECT count(*) AS n FROM friend_in WHERE friend = ?', args: [f.id] })).rows
    if (Number(waits!['n']) > MOST_WAITING || freeMb(this.hub.options.paths.root) < LOW_MB) return { ok: false, why: 'busy' }
    this.came.set(f.id, [...came, ...items.map(() => now)])
    await this.db.batch([
      ...items.filter((i) => i!.do !== 'none').map((i) => ({ sql: 'INSERT INTO friend_in (friend, n, item) VALUES (?, ?, ?)', args: [f.id, i!.n, JSON.stringify(i)] })),
      { sql: 'UPDATE friends SET heard = ? WHERE id = ?', args: [n, f.id] },
    ], 'write')
    f.heard = n
    const still = (await this.db.execute({ sql: 'SELECT item FROM friend_in WHERE friend = ? ORDER BY n', args: [f.id] })).rows.map((r) => JSON.parse(String(r['item'])) as Item).filter((i) => i.do === 'say' && (i.whole || large(i))).slice(0, MOST_STILL).map((i) => i.id!)
    this.work(f)
    return { ok: true, n, ...(still.length && { still }) }
  }

  /** What was taken in goes to the chat, one after another. */
  work(f: Friend) {
    if (this.stopped || f.state !== 'on') return
    if (this.working.has(f.id)) return void this.more.add(`in ${f.id}`)
    this.working.add(f.id)
    this.run(this.write(f).catch((error) => {
      this.later(`work ${f.id}`, AGAIN, () => this.work(f))
      if ((error as Error).message !== 'away') throw error
    }).finally(() => {
      this.working.delete(f.id)
      if (this.more.delete(`in ${f.id}`)) this.work(f)
    }))
  }

  private async write(f: Friend) {
    const held = new Set<string>()
    for (let after = 0; ; ) {
      if (this.stopped || f.state !== 'on') return
      const [row] = (await this.db.execute({ sql: 'SELECT n, item FROM friend_in WHERE friend = ? AND n > ? ORDER BY n LIMIT 1', args: [f.id, after] })).rows
      if (!row) return
      const i = JSON.parse(String(row['item'])) as Item, key = `${f.id} ${i.id ?? (i.of && !i.of.mine ? '' : i.of?.id)}`
      after = i.n
      // Its message still comes: what is said about it waits with it.
      if (this.apart.has(key) || held.has(key)) continue
      if (i.do === 'say' && large(i)) {
        if ([...this.apart.keys()].filter((k) => k.startsWith(`${f.id} `)).length >= TOGETHER) { held.add(key); continue }
        const one = this.apply(f, i).then(() => { this.apart.delete(key); this.work(f) }, (error) => {
          this.apart.delete(key)
          this.later(`work ${f.id}`, AGAIN, () => this.work(f))
          if ((error as Error).message !== 'away') throw error
        })
        this.apart.set(key, one)
        this.run(one)
        continue
      }
      await this.apply(f, i)
    }
  }

  private async apply(f: Friend, i: Item) {
    try {
      await this.act(f, i)
    } catch (error) {
      // Deleted here, or no longer to be written: that stays so, and holds up nothing that comes after it.
      if (!(error instanceof HttpError) || error.status >= 500 || error.status === 409) {
        const key = `${f.id} ${i.n}`, since = this.failed.get(key) ?? Date.now()
        if ((error as Error).message === 'away' || this.stopped) throw error
        // A full disk is no fault of the message: it waits until there is room again.
        if (diskFull(error) || freeMb(this.hub.options.paths.root) < LOW_MB) { this.failed.delete(key); throw error }
        this.failed.set(key, since)
        if (Date.now() - since < this.patience) throw error
        // It would hold up all that comes after it for good.
        if (i.do === 'say') await this.hub.api.postMessage(this.friends.viewer(f), f.channel, { content: '*Something that was written here could not be shown.*', nonce: i.id, enforce_nonce: true }).catch(() => {})
        console.error('[connect] left out:', (error as Error).message)
      } else if (error.status !== 410 && error.status !== 404) console.error('[connect] left out:', error.message)
    }
    this.failed.delete(`${f.id} ${i.n}`)
    await this.db.execute({ sql: 'DELETE FROM friend_in WHERE friend = ? AND n = ?', args: [f.id, i.n] })
  }

  private async here(f: Friend, r: Ref): Promise<string | null> {
    // `mine` is said by the other side: of its own messages.
    const [row] = (await this.db.execute({ sql: 'SELECT ours FROM friend_messages WHERE friend = ? AND mine = ? AND id = ?', args: [f.id, r.mine ? 0 : 1, r.id] })).rows
    return row ? String(row['ours']) : null
  }

  private async act(f: Friend, short: Item) {
    const i = short.whole ? await this.whole(f, short) : short
    if (!i) return
    const v = this.friends.viewer(f), at = i.id ? await this.here(f, { mine: true, id: i.id }) : null
    if (i.do === 'react') {
      const message = await this.here(f, i.of!), row = message ? await this.prisma.message.findUnique({ where: { id: message }, select: { channelId: true } }) : null
      if (!message || row?.channelId !== f.channel) return
      if (i.on && (await this.prisma.reaction.count({ where: { messageId: message, userId: f.id } })) >= MOST_FACES) return
      return this.hub.twin.simulateUserReaction({ channelId: f.channel, messageId: message, userId: f.id, emoji: i.emoji!, remove: !i.on })
    }
    if (i.do === 'gone') return at ? this.hub.api.deleteMessage(v, f.channel, at) : undefined
    if (i.do === 'edit') return at ? void (await this.hub.api.editMessage(v, f.channel, at, { content: i.text ?? '' })) : undefined
    if (i.do !== 'say' || at) return
    const files: string[] = [], about: Record<string, string> = {}, left: string[] = []
    for (const x of i.files ?? []) {
      const id = await this.fetch(f, i, x)
      if (!id) { left.push(x.name.replace(/[\r\n*_`~|\\<>[\]]/g, ' ')); continue }
      files.push(id)
      if (x.about) about[id] = x.about
    }
    const content = [i.text ?? '', ...left.map((name) => `*${name} could not be fetched.*`)].filter((t) => t.trim()).join('\n')
    if (!content && !files.length) return
    const reply = i.reply && (await this.here(f, i.reply))
    const made = await this.hub.api.postMessage(v, f.channel, {
      content, nonce: i.id, enforce_nonce: true, ...(files.length && { attachmentIds: files, descriptions: about }), ...(i.voice && { voice: true }),
      ...(reply && { message_reference: { message_id: reply }, allowed_mentions: { replied_user: true } }),
    }, short.at && Date.now() - short.at > LATE ? { written: new Date(short.at).toISOString() } : {})
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO friend_messages (friend, mine, id, ours) VALUES (?, 0, ?, ?)', args: [f.id, i.id!, made.id] })
  }

  // --- pieces: a file, or a message too long for a question

  private async piece(f: Friend, q: Record<string, unknown>): Promise<Answer> {
    const none = { ok: false, why: 'none' }, at = q['at']
    if (typeof q['id'] !== 'string' || !ID.test(q['id']) || typeof q['file'] !== 'string' || !Number.isSafeInteger(at) || (at as number) < 0) return none
    // Only of a message of his that was put in the box for this friend.
    if (!(await this.here(f, { mine: false, id: q['id'] }))) return none
    const m = await this.prisma.message.findUnique({ where: { id: q['id'] } })
    if (!m || m.channelId !== f.channel || m.authorId !== f.owner) return none
    if (q['file'] === 'message') {
      const all = Buffer.from(JSON.stringify(await this.build(f, 1, 'say', m.id, null)))
      return { ok: true, size: all.length, sum: crypto.createHash('sha256').update(all).digest('hex'), bytes: all.subarray(at as number, (at as number) + PIECE).toString('base64') }
    }
    const row = filesOf(m).some((a) => a.id === q['file']) ? await this.hub.store.getAttachment(q['file']) : null
    if (!row || (at as number) > row.size) return none
    const open = await fs.promises.open(this.hub.attachments.fileOf(row), 'r').catch(() => null)
    if (!open) return none
    try {
      const { buffer, bytesRead } = await open.read(Buffer.alloc(Math.min(PIECE, row.size - (at as number))), 0, undefined, at as number)
      return { ok: true, size: row.size, bytes: buffer.subarray(0, bytesRead).toString('base64') }
    } finally { await open.close() }
  }

  /** The next bytes of it, or null where the other side no longer has it. */
  private async next(f: Friend, id: string, name: string, at: number) {
    if (this.stopped || f.state !== 'on') throw new Error('away')
    const a = await this.friends.ask(f, { op: 'file', id, file: name, at })
    if (!a.ok && a.why !== 'none') throw new Error('away')
    const b = Buffer.from(a.ok && typeof a['bytes'] === 'string' ? a['bytes'] : '', 'base64')
    return b.length ? { b, size: Number(a['size']), sum: a['sum'] } : null
  }

  /** It stands as it does now, also when it was changed while it came. */
  private async whole(f: Friend, i: Item): Promise<Item | null> {
    let all = Buffer.alloc(0), of: unknown
    for (let begun = 0; begun < 5; ) {
      const p = await this.next(f, i.id!, 'message', all.length)
      if (!p) return null
      if (all.length && p.sum !== of) { all = Buffer.alloc(0); begun++; continue }
      of = p.sum
      if ((all = Buffer.concat([all, p.b])).length > MOST_WHOLE) return null
      if (all.length < p.size) continue
      const made = item({ ...(JSON.parse(all.toString('utf8')) as object), n: i.n, do: i.do, id: i.id })
      return made && !made.whole ? made : null
    }
    throw new Error('away')
  }

  private get parts() { return path.join(this.hub.attachments.dir, '.incoming', 'friends') }

  /** Its number here once it is whole, or null for one that is not to be had. What has come of it stays through a cut and a restart. */
  private async fetch(f: Friend, i: Item, x: File): Promise<string | null> {
    // One that came before the hub stopped is there under the number it was given.
    const key = `friend:${f.id}:${i.id}:${x.id}`
    const [there] = (await this.db.execute({ sql: 'SELECT id FROM attachments WHERE uploaded_by = ?', args: [key] })).rows
    if (there) return String(there['id'])
    const part = path.join(this.parts, key.replaceAll(':', '-'))
    await fs.promises.mkdir(this.parts, { recursive: true, mode: 0o700 })
    // What had come before a power cut may end wrong: then once more from the start.
    return (await this.piecewise(f, i, x, part, key)) ?? (fs.existsSync(part) ? null : this.piecewise(f, i, x, part, key))
  }
  private async piecewise(f: Friend, i: Item, x: File, part: string, key: string): Promise<string | null> {
    const open = await fs.promises.open(part, 'a', 0o600)
    try {
      let { size: at } = await open.stat()
      if (x.size > MOST_FILE || !this.room(f, x.size - at)) return null
      while (at < x.size) {
        const p = await this.next(f, i.id!, x.id, at)
        if (!p || at + p.b.length > x.size) return null
        await open.write(p.b)
        at += p.b.length
        this.loaded.get(f.id)!.bytes += p.b.length
      }
      const hash = crypto.createHash('sha256')
      for await (const c of fs.createReadStream(part)) hash.update(c as Buffer)
      if (hash.digest('hex') !== x.sum) { await fs.promises.rm(part, { force: true }); return null }
      return (await this.hub.attachments.install(part, { id: generateSnowflake(), filename: x.name, contentType: x.type, uploadedBy: key, durationSecs: x.secs ?? null, waveform: x.wave ?? null }, x.size)).id
    } finally { await open.close() }
  }
  private room(f: Friend, more: number) {
    const day = Math.floor(Date.now() / 86_400_000)
    if (this.loaded.get(f.id)?.day !== day) this.loaded.set(f.id, { day, bytes: 0 })
    return this.loaded.get(f.id)!.bytes + more <= FILES_A_DAY && freeMb(this.hub.options.paths.root) > LOW_MB + more / 1e6
  }

  /** What had come of files whose message is no longer waited for. */
  private async sweep(f?: Friend) {
    const names = await fs.promises.readdir(this.parts).catch(() => [])
    const wanted = new Set((await this.db.execute('SELECT friend, item FROM friend_in')).rows.map((r) => `friend-${String(r['friend'])}-${(JSON.parse(String(r['item'])) as Item).id}`))
    for (const name of names) if (name.startsWith(f ? `friend-${f.id}-` : 'friend-') && !wanted.has(name.split('-').slice(0, 3).join('-'))) await fs.promises.rm(path.join(this.parts, name), { force: true })
  }

  /** Nothing more goes to him or comes from him. What stands in the chat stays. */
  async clear(f: Friend) {
    await this.turn(f.id, () => this.db.batch([
      { sql: "INSERT OR IGNORE INTO friend_never (friend, message) SELECT friend, message FROM friend_box WHERE friend = ? AND n > ? AND do = 'say' ORDER BY n", args: [f.id, f.acked] },
      ...f.still.map((id) => ({ sql: 'INSERT OR IGNORE INTO friend_never (friend, message) VALUES (?, ?)', args: [f.id, id] })),
      { sql: 'DELETE FROM friend_box WHERE friend = ?', args: [f.id] }, { sql: 'DELETE FROM friend_in WHERE friend = ?', args: [f.id] },
    ], 'write'))
    if (f.still.length) await this.friends.save(f, { still: [] })
    this.told.delete(f.id)
    this.hub.events.send('FRIENDS_CHANGED', {}, { userId: f.owner })
    await this.sweep(f)
  }
}
