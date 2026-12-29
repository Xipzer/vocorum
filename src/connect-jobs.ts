// Work of a friend's agent on this computer, one job at a time (docs/connect.md, "Work on the other computer").
//
//   Robin's agent ─▶ `ask` a folder, and what for ─▶ Sam's one yes (on Trusted: none) ─▶ a room opens (room/room.ts)
//     ─▶ `run`, `wait`, `run` … ─▶ it ends: by itself, by the clock, by either's Stop ─▶ Sam takes what was changed, or not
//
// All that is decided here is decided on the computer that gives, by this code. What the other side says is a name of a folder, a
// text for the card and commands for the room. What goes back is masked. Both sides write the same record, each entry with the sum
// of the one before.
import crypto from 'node:crypto'
import type http from 'node:http'
import path from 'node:path'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { MessageFlags } from 'discord-api-types/v10'
import { HttpError } from './http-error.ts'
import { FriendHelper, HELP, type Helped, noAgent } from './friend-helper.ts'
import type { Friend, Friends } from './connect.ts'
import { unnamed } from './connect-box.ts'
import { cameToNothing, DONE, doneBy, endedBy } from './connect-words.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import type { Link } from './links.ts'
import { maskSecrets } from './mask-secrets.ts'
import { type Answer } from './road.ts'
import type { Change, Left } from './room/files.ts'
import type { Ran } from './room/room.ts'
import { Rooms } from './rooms.ts'
import { plain as visible, threadWords } from './thread-words.ts'

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
/** Not settings: numbers to begin with. */
export const LIMITS = { asked: 60 * MINUTE, question: DAY, whole: 60 * MINUTE, silent: 10 * MINUTE, command: 30 * MINUTE, aDay: 20, atOnce: 2, looks: 3, trusted: { questions: 3, aDay: 100 }, commands: 300, keep: 7 * DAY, wait: 20_000 }
const FOR = 200, COMMAND = 20_000, HEAD = 20_000, TAIL = 80_000, ID = /^[a-f0-9]{24}$/

/** A Kimaki whose agents can work at a friend's; a hub says it while rooms are on. */
export const JOBS_OF_FRIENDS = 'friend-jobs'

export type Level = 'off' | 'normal' | 'trusted'
const MOST_SHARES = 'Up to 20 folders and chats for one friend.'
/** `machine`: '' is the hub's own computer. `show`: files that would stay hidden, as they look like they hold a key, and that he lets be seen. */
export type Share = { id: string; friend: string; machine: string; folder: string; name: string; show: string[]
  /** A chat in place of a folder: its words are written into the room as they are then, by the hub (thread-words.ts). */
  chat: string | null }
/** `draft`: of a question, an answer lies before the owner, or his agent had none. */
export type JobState = 'asked' | 'open' | 'draft' | 'ended' | 'refused'
const past = (s: JobState) => s === 'ended' || s === 'refused'
/** A reason as it stands there speaks to that owner; here it is about him. */
const asTheirs = (why: string, name: string) => why.replace(/^You (?=said|stopped)/, () => `${name} `).replace(/^This computer(?=’s Vocorum)/, () => name)
const theirWhy = (why: string, name: string) => (why && !endedBy(why) ? DONE : asTheirs(why, name)) || null
const NO_ANSWER = 'Your agent had no answer'
/** What waits for him where all else went in by itself. */
const waiting = (left: Change[]) => {
  const one = left.length === 1, mine = left.filter((c) => c.yours).length, n = one ? '1 file waits' : `${left.length} files wait`
  // Some would have gone in by themselves, but the level changed meanwhile or they could not be written.
  if (left.some((c) => !c.care && !c.yours)) return `${n} for your yes`
  return `${n}: ${mine === left.length ? `you changed ${one ? 'it' : 'them'} too` : mine ? 'you changed some too, others start something' : `${one ? 'it starts' : 'they start'} something by ${one ? 'itself' : 'themselves'}`}`
}
/** `side`: `gives` where the room is, `asks` where the agent is. `why`: how it ended. `back`: what was taken into the folder may still be put back. */
export type Job = { id: string; friend: string; side: 'gives' | 'asks'; share: string; name: string; what: string; state: JobState; why: string | null; asked: number; opened: number | null; ended: number | null; commands: number; taken: number | null; back: boolean
  /** Where an agent here asked: its thread and computer, the state it was told of, and the name it gave its last command. */
  thread: string | null; machine: string | null; told: string | null; key: string | null
  /** Its card in the chat, on the side that gives. */
  message: string | null
  /** A question is answered and not worked on: `what` is the question. `answer`: before it is sent, a draft for the owner alone. */
  question: boolean; answer: string | null
  /** What was shared is a chat; also known when it is shared no more. */
  chat: boolean
  /** Where its folder is: what was changed, and the way back, outlive the share. */
  place: { machine: string; folder: string } | null
  /** It goes without him: one quiet line in the chat, no card. `held`: until this, which waits for his hand. `files`: how many were changed. */
  line: boolean; held: string | null; files: number }
/** Of a chat, the newest. */
const WORDS = 1_000_000
type Running = { /** The computer whose Kimaki looks for the answer. */ helper: string | null; at: Share; job: Job; command: string; n: number; done: Promise<Ran> | null; ran: Ran | null; hour: NodeJS.Timeout; still: NodeJS.Timeout }

/** Waited for as long as an answer over the road may take; it goes on behind that. */
const soon = (work: Promise<unknown>) => {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([work, new Promise((r) => { timer = setTimeout(r, LIMITS.wait) })]).finally(() => clearTimeout(timer))
}

type Said = { code: number; out: string; ended?: string }
const line = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most * 4).normalize('NFC').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, most) : '')
/** A command as the record shows it: every sign that no eye sees is written out. */
const plain = (v: string) => v.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => (c === '\n' ? '\n' : `\\u{${c.codePointAt(0)!.toString(16)}}`))

/** Words of several lines, without what no eye sees. */
const asText = (v: unknown, most: number) => visible(v, most).normalize('NFC').trim()
/** What leaves as an answer. */
const reply = (text: string) => asText(maskSecrets(text), HELP.answer)
/** Names of files as the record shows them. */
const listed = (all: string[]) => `${all.slice(0, 50).map(plain).join(', ')}${all.length > 50 ? ` and ${all.length - 50} more` : ''}`
const TRUSTED = 'No question: Trusted'

export class FriendJobs {
  private shares = new Map<string, Share>()
  /** What he took back last, with its place: a wrong press is made good (`back`). */
  private unshared = new Map<string, { share: Share; at: number }>()
  private jobs = new Map<string, Job>()
  private going = new Map<string, Running>()
  private levels = new Map<string, Level>()
  private timers = new Map<string, NodeJS.Timeout>()
  /** What an agent here runs over there now, by job. */
  private there = new Map<string, { n: number; key: string | null; over: boolean; done: Promise<Said> }>()
  private writing: Promise<unknown> = Promise.resolve()
  readonly rooms: Rooms
  readonly helper: FriendHelper
  private asking: NodeJS.Timeout | undefined
  /** An agent here ends these now, and waits for the word: that they are over is no news to it. */
  private ending = new Set<string>()
  /** Ended, and not yet looked at what was changed: its computer was away, or this hub had to stop. */
  private unsettled = new Set<string>()

  constructor(private readonly hub: Hub, private readonly friends: Friends) { this.rooms = new Rooms(hub); this.helper = new FriendHelper(hub) }
  private get db() { return this.hub.store.db }
  /** Not offered before somebody outside has read it: the config says so. */
  get on() { return this.friends.on && this.hub.options.config.connect?.rooms === true }

  async load() {
    await this.db.batch([
      "CREATE TABLE IF NOT EXISTS friend_levels (friend TEXT PRIMARY KEY, level TEXT NOT NULL)",
      'CREATE TABLE IF NOT EXISTS friend_shares (id TEXT PRIMARY KEY, friend TEXT NOT NULL, machine TEXT NOT NULL, folder TEXT NOT NULL, name TEXT NOT NULL, show TEXT NOT NULL DEFAULT \'[]\', chat TEXT)',
      `CREATE TABLE IF NOT EXISTS friend_jobs (id TEXT PRIMARY KEY, friend TEXT NOT NULL, side TEXT NOT NULL, share TEXT NOT NULL, name TEXT NOT NULL, what TEXT NOT NULL, state TEXT NOT NULL, why TEXT,
        asked INTEGER NOT NULL, opened INTEGER, ended INTEGER, commands INTEGER NOT NULL DEFAULT 0, taken INTEGER, thread TEXT, machine TEXT, told TEXT, key TEXT, back INTEGER NOT NULL DEFAULT 0, message TEXT, question INTEGER NOT NULL DEFAULT 0, answer TEXT, chat INTEGER NOT NULL DEFAULT 0, place TEXT, line INTEGER NOT NULL DEFAULT 0, held TEXT, files INTEGER NOT NULL DEFAULT 0)`,
      'CREATE TABLE IF NOT EXISTS friend_record (friend TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, job TEXT NOT NULL, what TEXT NOT NULL, sum TEXT NOT NULL, theirs TEXT, PRIMARY KEY (friend, n))',
    ].map((sql) => ({ sql, args: [] })), 'write')
    for (const r of (await this.db.execute('SELECT * FROM friend_levels')).rows) this.levels.set(String(r['friend']), String(r['level']) as Level)
    for (const r of (await this.db.execute('SELECT * FROM friend_shares ORDER BY rowid')).rows) this.shares.set(String(r['id']), { id: String(r['id']), friend: String(r['friend']), machine: String(r['machine']), folder: String(r['folder']), name: String(r['name']), show: JSON.parse(String(r['show'])) as string[], chat: r['chat'] == null ? null : String(r['chat']) })
    const text = (v: unknown) => (v == null ? null : String(v))
    const num = (v: unknown) => (v == null ? null : Number(v))
    for (const r of (await this.db.execute({ sql: "SELECT * FROM friend_jobs WHERE state IN ('asked', 'open', 'draft') OR asked > ?", args: [Date.now() - LIMITS.keep] })).rows) {
      const j: Job = { id: String(r['id']), friend: String(r['friend']), side: String(r['side']) as Job['side'], share: String(r['share']), name: String(r['name']), what: String(r['what']), state: String(r['state']) as JobState, why: r['why'] == null ? null : String(r['why']), asked: Number(r['asked']), opened: num(r['opened']), ended: num(r['ended']), commands: Number(r['commands']), taken: num(r['taken']), back: Number(r['back']) === 1, thread: text(r['thread']), machine: text(r['machine']), told: text(r['told']), key: text(r['key']), message: text(r['message']), question: Number(r['question']) === 1, answer: text(r['answer']), chat: Number(r['chat']) === 1, place: r['place'] == null ? null : JSON.parse(String(r['place'])) as Job['place'], line: Number(r['line']) === 1, held: text(r['held']), files: Number(r['files']) }
      this.jobs.set(j.id, j)
    }
  }

  /** After a restart no room is open any more. What was changed in one still lies there to be taken. */
  async start() {
    this.hub.sessions.links.friends = () => this.threads().flatMap((j): [string, string][] => { const f = this.friends.byId(j.friend); return f ? [[j.thread!, f.channel]] : [] })
    // What waited for room, or for a computer that was away: also what stood here before a restart.
    this.asking = setInterval(() => { void this.catchUp(); void this.next().catch((error) => console.error('[connect]', (error as Error).message)) }, MINUTE).unref()
    for (const j of this.jobs.values()) {
      if (j.side !== 'gives') continue
      if (j.state === 'open' && j.question) {
        await this.save(j, { state: 'draft', why: 'This computer’s Vocorum was restarted' })
        const f = this.friends.byId(j.friend)
        if (f) await this.hold(f, j, NO_ANSWER).catch((error) => console.error('[connect]', (error as Error).message))
      }
      else if (j.state === 'open') { await this.over(j, 'This computer’s Vocorum was restarted'); this.unsettled.add(j.id) }
      if (j.state === 'asked' || j.state === 'draft') this.lapse(j)
    }
    // Where no folder was ever shared, no program is started for it.
    if (this.shares.size || [...this.jobs.values()].some((j) => j.side === 'gives')) for (const machine of new Set(['', ...[...this.shares.values()].map((s) => s.machine), ...[...this.jobs.values()].map((j) => j.place?.machine ?? '')])) this.sweep(machine)
    void this.settleAll()
  }
  private async settleAll() { for (const id of [...this.unsettled]) await this.settle(this.jobs.get(id)!).catch((error) => console.error('[connect]', (error as Error).message)) }
  /** A word of the other side that was lost is asked for: nobody else would tell the agent that waits. */
  private async catchUp() {
    await this.settleAll()
    for (const f of this.friends.all()) await this.line(f)
  }
  /** What he said while there was no line. */
  async line(f: Friend) {
    if (this.on && this.friends.reached(f)) for (const j of this.jobsOf(f)) if (j.side === 'asks' && !past(j.state)) await this.look(f, j.id).catch(() => {})
  }
  /** Over, but what it changed may still be taken, or put back. */
  private kept(j: Job) { return j.side === 'gives' && j.state === 'ended' && (!j.taken || j.back) && (j.ended ?? 0) > Date.now() - LIMITS.keep }
  /** What nobody waits for any more goes, on each computer when it is there. */
  private sweep(machine: string) {
    const known = [...this.jobs.values()].filter((j) => j.side === 'gives' && (this.going.has(j.id) || this.kept(j))).map((j) => j.id)
    void this.rooms.ask(machine, 'sweep', { known }).catch(() => {})
  }
  async stop() {
    clearInterval(this.asking)
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    // Only closed: an update does not wait until a large folder was looked through. The rest is done after the start.
    for (const g of this.going.values()) { clearTimeout(g.hour); clearTimeout(g.still) }
    await Promise.race([Promise.all([...this.going.values()].filter((g) => g.at.machine).map((g) => this.rooms.ask(g.at.machine, 'close', { job: g.job.id }).catch(() => {}))), new Promise((r) => setTimeout(r, 3_000).unref())])
    await this.rooms.stop()
    const last = [...this.going.values()].map((g) => g.done?.catch(() => {}))
    this.going.clear()
    await Promise.race([Promise.all(last), new Promise((r) => setTimeout(r, 3_000).unref())])
    await this.writing
  }

  level(f: Friend): Level { return this.on ? (this.levels.get(f.id) ?? 'off') : 'off' }
  private sharesOf(f: Friend) { return [...this.shares.values()].filter((s) => s.friend === f.id) }
  private jobsOf(f: Friend) { return [...this.jobs.values()].filter((j) => j.friend === f.id).sort((a, b) => b.asked - a.asked) }
  private told(f: Friend) { this.hub.events.send('FRIENDS_CHANGED', {}, { userId: f.owner }) }

  // --- the record

  private note(f: Friend, job: string, what: string, theirs: string | null = null): Promise<string> {
    const next = this.writing.then(async () => {
      const [last] = (await this.db.execute({ sql: 'SELECT n, sum FROM friend_record WHERE friend = ? ORDER BY n DESC LIMIT 1', args: [f.id] })).rows
      const n = Number(last?.['n'] ?? 0) + 1, at = Date.now(), sum = crypto.createHash('sha256').update(JSON.stringify([last?.['sum'] ?? '', n, at, job, what, theirs])).digest('hex')
      await this.db.execute({ sql: 'INSERT INTO friend_record (friend, n, at, job, what, sum, theirs) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [f.id, n, at, job, what, sum, theirs] })
      return sum
    })
    this.writing = next.catch(() => {})
    return next
  }
  /** `whole`: no entry was changed or taken out since it was written. `job`: what one of them did, all else is left out. */
  async record(f: Friend, job?: string) {
    const rows = (await this.db.execute({ sql: 'SELECT n, at, job, what, sum, theirs FROM friend_record WHERE friend = ? ORDER BY n', args: [f.id] })).rows
    let before = '', whole = true
    for (const [i, r] of rows.entries()) {
      whole &&= Number(r['n']) === i + 1 && r['sum'] === crypto.createHash('sha256').update(JSON.stringify([before, Number(r['n']), Number(r['at']), r['job'], r['what'], r['theirs'] ?? null])).digest('hex')
      before = String(r['sum'])
    }
    return { whole, entries: rows.filter((r) => job === undefined || r['job'] === job).slice(-1_000).map((r) => ({ at: Number(r['at']), job: String(r['job']), what: String(r['what']) })) }
  }

  /** Only the hub writes such a field: what comes in over the road can't have it (connect-box.ts). */
  private card = (j: Job) => JSON.stringify({ friend_job: { id: j.id, side: j.side, name: j.name, what: j.what, state: j.state, why: j.why, taken: j.taken !== null, back: j.back, files: j.files, ...(j.side === 'asks' && j.thread && { thread: j.thread }), ...(j.line && { line: true }), ...(j.held !== null && { held: j.held }), ...(j.chat && { chat: true }), ...(j.question && { question: true, answer: j.answer }) } })

  private async save(j: Job, now: Partial<Job>) {
    Object.assign(j, now)
    this.jobs.set(j.id, j)
    await this.db.execute({ sql: `INSERT INTO friend_jobs (id, friend, side, share, name, what, state, why, asked, opened, ended, commands, taken, back, thread, machine, told, key, message, question, answer, chat, place, line, held, files) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET state = excluded.state, why = excluded.why, opened = excluded.opened, ended = excluded.ended, commands = excluded.commands, taken = excluded.taken, back = excluded.back, told = excluded.told, key = excluded.key, message = excluded.message, answer = excluded.answer, place = excluded.place, line = excluded.line, held = excluded.held, files = excluded.files`, args: [j.id, j.friend, j.side, j.share, j.name, j.what, j.state, j.why, j.asked, j.opened, j.ended, j.commands, j.taken, Number(j.back), j.thread, j.machine, j.told, j.key, j.message, j.question ? 1 : 0, j.answer, j.chat ? 1 : 0, j.place && JSON.stringify(j.place), j.line ? 1 : 0, j.held, j.files] })
    // The card says what became of it also when the job is long forgotten.
    if (j.message && ['state', 'why', 'taken', 'answer', 'back', 'held', 'files'].some((k) => k in now) && (await this.hub.twin.prisma.message.updateMany({ where: { id: j.message }, data: { extra: this.card(j) } })).count) await this.hub.events.messageChanged(j.message)
    const f = this.friends.byId(j.friend)
    if (!f) return
    this.told(f)
    // The other side hears of a yes, a no and the end at once; one who is away asks for it.
    if (now.state && now.state !== 'asked' && now.state !== 'draft' && j.side === 'gives' && this.friends.reached(f)) void this.friends.ask(f, { op: 'job', do: 'stands', id: j.id }).catch(() => {})
  }

  // --- what the other side may ask, on the computer that gives

  async heard(f: Friend, q: Record<string, unknown>): Promise<Answer> {
    const no = (why: string): Answer => ({ ok: false, why })
    // Something changed over there: asked for in a moment, as this answer has to leave first.
    if (q['do'] === 'stands') {
      const j = this.jobs.get(String(q['id']))
      if (j?.friend === f.id && j.side === 'asks' && this.on) this.at(`look ${j.id}`, 50, () => void this.look(f, j.id).catch(() => {}))
      return { ok: true }
    }
    if (this.level(f) === 'off') return no('off')
    const act = q['do']
    if (act === 'folders') return { ok: true, level: this.level(f), folders: this.sharesOf(f).map(({ id, name, chat }) => ({ id, name, ...(chat && { chat: true }) })) }
    const id = typeof q['id'] === 'string' && ID.test(q['id']) ? q['id'] : null
    if (!id) return no('no')
    if (act === 'ask') return this.asked(f, id, q)
    const j = this.jobs.get(id)
    // Somebody else's job looks like none.
    if (!j || j.friend !== f.id || j.side !== 'gives') return no('none')
    // What the owner has before he sends it is his alone.
    if (act === 'state') return { ok: true, state: j.state === 'draft' ? 'open' : j.state, why: j.state === 'draft' ? '' : (j.why ?? ''), ...(j.state === 'ended' && j.answer !== null && { answer: j.answer }) }
    const g = this.going.get(id)
    // What was changed in a large folder is looked through after the answer.
    if (act === 'end') { await soon(this.end(j, doneBy(f.name))); return { ok: true } }
    if (!g || j.state !== 'open' || j.question) return { ok: false, why: 'closed', how: j.why }
    this.alive(g)
    if (act === 'run') return this.run(f, g, q)
    if (act === 'wait') return this.wait(f, g, q)
    return no('unknown')
  }

  private async asked(f: Friend, id: string, q: Record<string, unknown>): Promise<Answer> {
    const had = this.jobs.get(id)
    // Asked again, as the first answer was lost.
    if (had) return had.friend === f.id && had.side === 'gives' ? { ok: true, state: had.state, why: had.why ?? '' } : { ok: false, why: 'no' }
    const share = this.shares.get(String(q['share'])), question = q['question'] === true, what = question ? asText(q['for'], HELP.question) : line(q['for'], FOR)
    if (!share || share.friend !== f.id) return { ok: false, why: 'folder' }
    if (!what) return { ok: false, why: 'no' }
    const mine = this.jobsOf(f).filter((j) => j.side === 'gives' && j.question === question), trusted = this.level(f) === 'trusted'
    // One job at a time, on Trusted too: a second one would work in a copy without what the first is about to change.
    const most = { questions: question && trusted ? LIMITS.trusted.questions : 1, aDay: trusted ? LIMITS.trusted.aDay : LIMITS.aDay }
    if (mine.filter((j) => !past(j.state)).length >= most.questions) return { ok: false, why: 'busy' }
    const today = mine.filter((j) => j.asked > Date.now() - DAY)
    // `free`: until the next one may be asked.
    if (today.length >= most.aDay) return { ok: false, why: 'often', free: today[most.aDay - 1]!.asked + DAY - Date.now() }
    const j: Job = { id, friend: f.id, side: 'gives', share: share.id, name: share.name, what, state: 'asked', why: null, asked: Date.now(), opened: null, ended: null, commands: 0, taken: null, back: false, thread: null, machine: null, told: null, key: null, message: null, question, answer: null, chat: share.chat !== null, place: null, line: trusted && (!question || this.helper.where(share.machine) !== null), held: null, files: 0 }
    // Kept before anything is waited for: a second one that comes now finds it.
    this.jobs.set(id, j)
    await this.save(j, {})
    await this.note(f, id, `${f.name}’s agent asked ${question ? 'about' : 'for'} “${share.name}”: ${what}`)
    await this.post(f, j)
    this.lapse(j)
    // Two run here already: it waits, and opens when one has ended.
    // A large folder takes its time: the agent hears that it asked, and of the room as soon as it stands.
    if (this.level(f) === 'trusted') await soon(this.byItself(f, j))
    return { ok: true, state: j.state, why: j.why ?? '' }
  }

  /** Its place in the chat, as the friend's agent. It is not sent over: only the owner's words are. On a card he is called as for any message; a line
   *  calls nobody, and does not count as unread where he had read all. */
  private async post(f: Friend, j: Job) {
    const does = j.question ? 'asks about' : j.chat ? 'reads' : 'works in', wants = j.question ? 'asks about' : `wants to ${j.chat ? 'read' : 'work in'}`
    const who = `${j.side === 'asks' ? 'Your' : `${f.name}’s`} agent`
    const content = j.held !== null ? `${who}, “${j.name}”. ${j.held}` : `${who} ${j.side === 'asks' || j.line ? does : wants} “${j.name}”: ${j.what}`
    j.message = await this.say(f.owner, f.channel, f.id, content, JSON.parse(this.card(j)) as object, j.line)
    await this.save(j, {})
  }
  private async say(owner: string, channelId: string, userId: string, content: string, extra: object, quiet: boolean): Promise<string> {
    const id = generateSnowflake()
    if (quiet) {
      const last = (await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId }, select: { lastMessageId: true } }))?.lastMessageId, read = await this.hub.store.readIn(owner, channelId)
      if (!last || (read && BigInt(read) >= BigInt(last))) {
        await this.hub.store.markRead(owner, [[channelId, id]])
        this.hub.events.send('MESSAGE_ACK', { channel_id: channelId, message_id: id, manual: false }, { userId: owner })
      }
    }
    return (await this.hub.twin.simulateUserMessage({ id, channelId, userId, content, flags: quiet ? MessageFlags.SuppressNotifications : 0, extra: extra as Record<string, unknown> })).id
  }
  /** What went by itself needs his hand after all: a card, at the end of the chat, that calls him. */
  private async hold(f: Friend, j: Job, held: string) {
    const was = j.message
    if (!j.line) return
    await this.save(j, { line: false, held, message: null })
    if (was) await this.hub.api.deleteMessage(this.friends.viewer(f), f.channel, was).catch(() => {})
    await this.post(f, j)
  }
  private roomFor(j: Job) { return [...this.going.values()].filter((g) => g.job.question === j.question).length < (j.question ? LIMITS.looks : LIMITS.atOnce) }

  /** The next that waited for room, where nobody has to be asked. */
  private async next() {
    for (const j of [...this.jobs.values()].sort((a, b) => a.asked - b.asked)) {
      const f = this.friends.byId(j.friend)
      if (j.side === 'gives' && j.state === 'asked' && f && this.on && this.level(f) === 'trusted') await this.byItself(f, j)
    }
  }

  private async byItself(f: Friend, j: Job) {
    if (!this.roomFor(j)) return
    // Without an agent that can, the question waits for the owner's own words.
    if (j.question && !this.helper.where(this.shares.get(j.share)?.machine ?? '')) return this.hold(f, j, 'It waits for your answer')
    await this.open(f, j, TRUSTED).catch(() => {})
  }

  /** A draft has its time from when it lies before him. */
  private lapse(j: Job) {
    this.at(j.id, Math.max(0, (j.state === 'draft' ? Date.now() : j.asked) + (j.question ? LIMITS.question : LIMITS.asked) - Date.now()), () => { if (j.state === 'asked' || j.state === 'draft') void this.over(j, 'Nobody answered', 'refused') })
  }
  private at(key: string, ms: number, act: () => void) {
    clearTimeout(this.timers.get(key))
    this.timers.set(key, setTimeout(() => { this.timers.delete(key); act() }, ms).unref())
  }

  private async open(f: Friend, j: Job, how: string) {
    const share = this.shares.get(j.share)
    if (j.state !== 'asked' || this.going.has(j.id)) return
    if (!share) return this.over(j, 'The folder is not shared any more', 'refused')
    const helper = j.question ? (this.helper.where(share.machine) ?? noAgent()) : null
    if (!this.roomFor(j)) throw new HttpError(409, 'Two jobs run here already. Try again when one has ended.')
    // Counted before it is made, so that no third one is begun beside it.
    const g: Running = { at: share, job: j, command: '', n: 0, done: null, ran: null, helper, hour: setTimeout(() => {}, 0), still: setTimeout(() => {}, 0) }
    this.going.set(j.id, g)
    this.alive(g)
    try {
      const words = share.chat === null ? null : await this.wordsOf(share)
      await this.rooms.ask(share.machine, 'open', { job: j.id, ...(words === null ? { folder: share.folder, show: share.show } : { words, show: ['chat.md'] }) })
    } catch (error) {
      this.going.delete(j.id)
      clearTimeout(g.hour); clearTimeout(g.still)
      const why = 'No closed room could be opened on that computer'
      // The owner can still answer it himself.
      if (!j.question) await this.over(j, why, 'refused')
      else if (!past(j.state)) { await this.save(j, { state: 'draft', why }); this.lapse(j); await this.hold(f, j, NO_ANSWER) }
      // It may still be made there, by a computer that was slow to say so.
      void this.rooms.ask(share.machine, 'remove', { job: j.id }).catch(() => {})
      throw error
    }
    // Stopped while it was made.
    if ((j.state as JobState) !== 'asked') return void this.rooms.ask(share.machine, 'remove', { job: j.id }).catch(() => {})
    g.hour = setTimeout(() => void (j.question ? this.laid(f, j, { why: 'It took more than five minutes' }) : this.end(j, 'Ended after an hour')), j.question ? HELP.ms : LIMITS.whole).unref()
    await this.save(j, { state: 'open', opened: Date.now(), place: { machine: share.machine, folder: share.folder } })
    await this.note(f, j.id, `Opened. ${how}`)
    // Switched off, or the folder taken back, while it was made.
    if (this.level(f) === 'off' || !this.shares.has(j.share) || f.state !== 'on') return this.end(j, 'It was switched off')
    if (helper) void this.helper.ask(helper, j.id, j.what).catch((error): { why: string } => ({ why: (error as Error).message })).then((got) => this.laid(f, j, got)).catch((error) => console.error('[connect]', (error as Error).message))
  }
  /** What the owner's agent came to. On Trusted it goes out, else it lies before him; without one he is asked after all. */
  private async laid(f: Friend, j: Job, got: Helped) {
    const g = this.going.get(j.id)
    if (!g || j.state !== 'open') return
    await this.shut(g)
    await this.away(j, false)
    // Stopped meanwhile.
    if ((j.state as JobState) !== 'open') return
    const answer = 'text' in got ? reply(got.text) : ''
    await this.save(j, { state: 'draft', answer: answer || null, why: answer ? null : line('why' in got ? got.why : 'It did not answer', 200) })
    this.lapse(j)
    await this.note(f, j.id, answer ? `Your agent wrote: ${answer}` : `Your agent did not answer. ${j.why}`)
    if (answer && this.level(f) === 'trusted' && this.shares.has(j.share)) await this.send(f, j, answer, TRUSTED)
    else await this.hold(f, j, answer ? 'The answer waits for you' : NO_ANSWER)
    void this.next()
  }
  private async send(f: Friend, j: Job, text: string, how: string) {
    if (!j.question || (j.state !== 'asked' && j.state !== 'draft')) throw new HttpError(410, 'This question is over.')
    const answer = reply(text)
    if (!answer) throw new HttpError(400, 'Write an answer first.')
    await this.note(f, j.id, `Answered. ${how}: ${answer}`)
    clearTimeout(this.timers.get(j.id)); this.timers.delete(j.id)
    await this.save(j, { state: 'ended', why: null, answer, held: null, ended: Date.now(), taken: Date.now() })
  }

  /** A shared chat as a text: what a pass shows of a thread, with keys covered, and without what was a draft. */
  private async wordsOf(s: Share) {
    const chat = await this.hub.passes.threadOf(s.chat!)
    if (!chat) throw new HttpError(410, 'This chat is not there any more.')
    const { said, whole } = await threadWords((before) => this.hub.passes.outside(chat.id, before), WORDS)
    return `# ${s.name}\n\n${whole ? '' : 'Only the newest part of it.\n\n'}${said.map((m) => `## ${m.who} · ${m.at.slice(0, 16).replace('T', ' ')} UTC\n\n${m.text}\n`).join('\n')}`
  }

  /** Its agent said something, or a command runs. */
  private alive(g: Running) {
    clearTimeout(g.still)
    g.still = setTimeout(() => { if (g.done && !g.ran) return this.alive(g); void this.end(g.job, 'Ended after 10 minutes without a word') }, LIMITS.silent).unref()
  }

  private async run(f: Friend, g: Running, q: Record<string, unknown>): Promise<Answer> {
    const command = q['command'], n = q['n']
    if (typeof command !== 'string' || !command.trim() || command.length > COMMAND || command.includes('\0') || !Number.isSafeInteger(n)) return { ok: false, why: 'no' }
    // Sent again, as the answer was lost: it runs once.
    if (n === g.n && command === g.command) return { ok: true, n }
    if (n !== g.n + 1) return { ok: false, why: 'other', n: g.n }
    if (g.done && !g.ran) return { ok: false, why: 'busy' }
    if (g.job.commands >= LIMITS.commands) return { ok: false, why: 'full' }
    g.n = n as number
    g.command = command
    g.ran = null
    g.done = this.note(f, g.job.id, `$ ${maskSecrets(plain(command))}`)
      .then(() => this.inRoom(g, command))
      .then(async (ran) => {
        g.ran = ran
        await this.note(f, g.job.id, ran.why === 'time' ? 'Ended after half an hour' : ran.why === 'disk' ? 'Ended: the disk is nearly full' : ran.why === 'stopped' ? 'Stopped' : `Done (${ran.code})`)
        return ran
      })
    await this.save(g.job, { commands: g.job.commands + 1 })
    return { ok: true, n }
  }

  /** Its computer can be away for a moment: the command goes on there, and is asked for again. */
  private async inRoom(g: Running, command: string): Promise<Ran> {
    const q = { job: g.job.id, n: g.n }, gone = (error: unknown): Ran => ({ code: 1, out: `The room could not run it: ${(error as Error).message}`, cut: false, ...(!this.going.has(g.job.id) && { why: 'stopped' as const }) })
    let since = Date.now()
    for (let asked = false; ; ) {
      try {
        if (!asked) { await this.rooms.ask(g.at.machine, 'run', { ...q, command, secs: LIMITS.command / 1000 }); asked = true }
        const ran = await this.rooms.ask(g.at.machine, 'out', q)
        since = Date.now()
        if (!ran['running']) return { code: Number(ran['code']), out: String(ran['out'] ?? ''), cut: ran['cut'] === true, ...(typeof ran['why'] === 'string' && { why: ran['why'] as Ran['why'] }) }
      } catch (error) {
        // The program of the rooms began anew there, and this room is none of its own. What was changed in it lies there still.
        if (error instanceof HttpError && error.status === 410 && this.going.has(g.job.id)) {
          const why = 'Its computer’s Vocorum was restarted', f = this.friends.byId(g.job.friend)
          void (g.job.question && f ? this.laid(f, g.job, { why }) : this.end(g.job, why)).catch((e) => console.error('[connect]', (e as Error).message))
          return { code: 1, out: why, cut: false, why: 'stopped' }
        }
        if (!(error instanceof HttpError) || (error.status !== 503 && error.status !== 504) || Date.now() - since > 2 * MINUTE || !this.going.has(g.job.id)) return gone(error)
        await new Promise((r) => setTimeout(r, 3_000))
      }
    }
  }

  private async wait(f: Friend, g: Running, q: Record<string, unknown>): Promise<Answer> {
    if (q['n'] !== g.n || !g.done) return { ok: false, why: 'other', n: g.n }
    let timer: NodeJS.Timeout | undefined
    const ran = await Promise.race([g.done, new Promise<null>((r) => { timer = setTimeout(() => r(null), LIMITS.wait) })]).finally(() => clearTimeout(timer))
    if (!ran) return { ok: true, n: g.n, running: true }
    const all = maskSecrets(ran.out), out = all.length > HEAD + TAIL ? `${all.slice(0, HEAD)}\n[… ${all.length - HEAD - TAIL} letters left out …]\n${all.slice(-TAIL)}` : all
    return { ok: true, n: g.n, code: ran.code, out, cut: ran.cut, ...(ran.why && { ended: ran.why }) }
  }

  // --- the end

  private async over(j: Job, why: string, state: JobState = 'ended') {
    if (past(j.state)) return
    clearTimeout(this.timers.get(j.id)); this.timers.delete(j.id)
    // A draft that was not sent stays unsaid.
    await this.save(j, { state, why, ended: Date.now(), answer: null, held: null })
    const f = this.friends.byId(j.friend)
    if (f) await this.note(f, j.id, state === 'refused' ? `Not opened. ${why}` : `Closed. ${why}`)
  }

  async end(j: Job, why: string) {
    const g = this.going.get(j.id)
    if (!g) return past(j.state) ? undefined : this.over(j, why, j.state === 'open' ? 'ended' : 'refused')
    // An agent that asks while the room still closes hears the reason as well.
    j.why = why
    const closed = await this.shut(g)
    const f = this.friends.byId(j.friend), refused = Array.isArray(closed?.['refused']) ? closed['refused'].map(String) : []
    if (f && refused.length) await this.note(f, j.id, `Not let out to: ${listed(refused)}`)
    await this.over(j, why)
    await this.settle(j).catch((error) => console.error('[connect]', (error as Error).message))
    void this.next()
  }
  private async shut(g: Running) {
    this.going.delete(g.job.id)
    clearTimeout(g.hour); clearTimeout(g.still)
    // One that can't be reached closes its room by itself.
    const closed = await this.rooms.ask(g.at.machine, 'close', { job: g.job.id }).catch((error) => { console.error('[connect]', (error as Error).message); return null })
    await g.done?.catch(() => {})
    return closed
  }
  /** After its end: what was changed is written down, and on Trusted ordinary files go into the folder by themselves; what starts
   *  something, or what the owner changed as well, waits for his hand. */
  private async settle(j: Job) {
    const f = this.friends.byId(j.friend)
    this.unsettled.delete(j.id)
    if (!j.place || !f || j.taken) return
    // What was written beside a chat's words is nothing to keep.
    if (j.chat || j.question) { await this.away(j); return this.told(f) }
    let changes: Change[]
    try {
      await this.rooms.ask(j.place.machine, 'close', { job: j.id })
      changes = await this.changes(j)
      if (changes.length) await this.save(j, { files: changes.length })
      if (changes.length) await this.note(f, j.id, `Changed: ${listed(changes.map((c) => c.file))}`)
      const kept = changes.filter((c) => c.hidden), some = changes.filter((c) => !c.hidden)
      if (kept.length) await this.note(f, j.id, `Not taken, yours hold a key: ${listed(kept.map((c) => c.file))}`)
      if (!some.length) await this.away(j)
      else if (j.line) {
        const mine = this.level(f) === 'trusted' ? some.filter((c) => !c.care && !c.yours) : []
        const not = new Set(mine.length ? (await this.take(f, j, mine.map((c) => c.file), mine.length === some.length)).map((l) => l.file) : []), left = some.filter((c) => !mine.includes(c) || not.has(c.file))
        if (left.length) await this.hold(f, j, waiting(left))
      }
    } catch (error) { if (error instanceof HttpError && (error.status === 503 || error.status === 504)) this.unsettled.add(j.id); throw error }
    this.told(f)
  }
  /** Its folder is no longer needed, but for the way back. */
  private async away(j: Job, done = true) {
    if (done) await this.save(j, { taken: Date.now(), held: null })
    await this.rooms.ask(j.place?.machine ?? '', 'remove', { job: j.id, back: j.back }).catch(() => {})
  }

  private async changes(j: Job): Promise<Change[]> {
    if (j.side !== 'gives' || j.state !== 'ended' || j.taken || j.question || j.chat || !j.place) return []
    const { changes, back } = await this.rooms.ask(j.place.machine, 'changes', { job: j.id, folder: j.place.folder }) as { changes: Change[]; back: boolean }
    // Something was taken, and the word of it was lost.
    if (back !== j.back) await this.save(j, { back })
    return changes
  }
  /** `yours`: which of those he changed himself meanwhile he takes all the same. */
  private async take(f: Friend, j: Job, files: string[], all: boolean, yours: string[] = []) {
    if (j.state !== 'ended' || j.taken || !j.place) throw new HttpError(410, 'There is nothing to take any more.')
    const { left, back } = await this.rooms.ask(j.place.machine, 'take', { job: j.id, folder: j.place.folder, files, yours }) as { left: Left[]; back: boolean }
    const not = new Set(left.map((l) => l.file)), took = files.filter((file) => !not.has(file))
    if (back && !j.back) await this.save(j, { back })
    if (took.length) await this.note(f, j.id, `Taken over: ${listed(took)}`)
    if (all && !left.length) await this.away(j)
    return left
  }
  /** The folder as it was before anything of this job came into it. */
  private async putBack(f: Friend, j: Job) {
    if (!j.back || !j.place) throw new HttpError(410, 'There is nothing to put back any more.')
    const { left } = await this.rooms.ask(j.place.machine, 'back', { job: j.id, folder: j.place.folder }) as { left: Left[] }
    if (!left.length) await this.save(j, { back: false, files: 0 })
    await this.note(f, j.id, left.length ? `Put back, but not: ${listed(left.map((l) => l.file))}` : 'All of it was put back')
    return left
  }

  /** What is off is off at once: open jobs end, and those that ask get a no. */
  async drop(f: Friend, why: string, parted = false) {
    // With a new link it begins anew: off, and no folder.
    if (parted) {
      this.levels.delete(f.id)
      for (const s of this.sharesOf(f)) this.shares.delete(s.id)
      await this.db.batch([{ sql: 'DELETE FROM friend_levels WHERE friend = ?', args: [f.id] }, { sql: 'DELETE FROM friend_shares WHERE friend = ?', args: [f.id] }], 'write')
    }
    for (const j of this.jobsOf(f)) if (!past(j.state)) {
      if (j.side === 'gives') { await this.end(j, why); continue }
      // One choice for both ways: his own agents have nothing out there either. The one that waits hears it.
      if (!parted) void this.friends.ask(f, { op: 'job', do: 'end', id: j.id }).catch(() => {})
      await this.over(j, why)
      await this.news(f, j)
    }
  }

  // --- his own hand: /client/friends/:id/work…

  async shown(f: Friend) {
    if (!this.on) return {}
    return {
      work: {
        // `answers`: an agent of his can look for an answer itself.
        level: this.level(f), answers: this.helper.where('') !== null, folders: this.sharesOf(f).map(({ id, name, folder, machine, show, chat }) => (chat ? { id, name, chat } : { id, name, folder, machine: machine || null, show })),
        // The newest, and each whose card still has something to press, however many came after it.
        jobs: this.jobsOf(f).filter((j, i) => i < 20 || !past(j.state) || this.kept(j)).map(({ friend: _f, share: _s, key: _k, told: _t, place: _p, ...j }) => ({ ...j, ends: past(j.state) || j.state === 'draft' ? null : j.state === 'open' ? (j.opened ?? 0) + (j.question ? HELP.ms : LIMITS.whole) : j.asked + (j.question ? LIMITS.question : LIMITS.asked) })),
      },
    }
  }

  private async share(f: Friend, given: Omit<Share, 'id' | 'friend'>) {
    if (this.sharesOf(f).length >= 20) throw new HttpError(409, MOST_SHARES)
    const s: Share = { id: crypto.randomBytes(12).toString('hex'), friend: f.id, ...given }
    this.shares.set(s.id, s)
    await this.db.execute(this.row(s))
    await this.sharedNow(f, s)
    return s
  }
  private row(s: Share) { return { sql: 'INSERT INTO friend_shares (id, friend, machine, folder, name, show, chat) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [s.id, s.friend, s.machine, s.folder, s.name, JSON.stringify(s.show), s.chat] } }
  private sharedNow(f: Friend, s: Share) { return this.note(f, '', `${s.chat ? 'Chat' : 'Folder'} “${s.name}” shared with ${f.name}`) }
  private async unshare(f: Friend, s: Share, why: string) {
    for (const j of this.jobsOf(f)) if (j.share === s.id && j.side === 'gives' && !past(j.state)) await this.end(j, why)
    this.unshared.set(s.id, { share: s, at: this.sharesOf(f).indexOf(s) })
    if (this.unshared.size > 20) this.unshared.delete(this.unshared.keys().next().value!)
    this.shares.delete(s.id)
    await this.db.execute({ sql: 'DELETE FROM friend_shares WHERE id = ?', args: [s.id] })
    await this.note(f, '', `${s.chat ? 'Chat' : 'Folder'} “${s.name}” is not shared any more`)
    this.told(f)
  }
  /** Taken back by a wrong press: the same one again, in its place, with what he lets them see. */
  private async shareAgain(f: Friend, id: string) {
    const was = this.unshared.get(id), s = was?.share
    if (!s || s.friend !== f.id) throw new HttpError(410, 'Add it again.')
    if (f.state !== 'on') throw new HttpError(409, 'You are not connected.')
    if (s.chat && !await this.hub.passes.threadOf(s.chat)) throw new HttpError(410, 'This chat was deleted.')
    this.unshared.delete(id)
    // Added anew meanwhile: that one stands.
    const now = this.sharesOf(f)
    if (now.some((o) => o.machine === s.machine && o.folder === s.folder && o.chat === s.chat)) return
    if (now.length >= 20) throw new HttpError(409, MOST_SHARES)
    // They stand in the order they are read in.
    const all = now.toSpliced(was.at, 0, s)
    for (const one of now) this.shares.delete(one.id)
    for (const one of all) this.shares.set(one.id, one)
    await this.db.batch([{ sql: 'DELETE FROM friend_shares WHERE friend = ?', args: [f.id] }, ...all.map((one) => this.row(one))], 'write')
    await this.sharedNow(f, s)
    this.told(f)
  }
  /** A chat was deleted. */
  async removed(thread: string) {
    for (const s of [...this.shares.values()]) { const f = s.chat === thread && this.friends.byId(s.friend); if (f) await this.unshare(f, s, 'The chat was deleted') }
  }

  async client(f: Friend, method: string, rest: string[], url: URL, body: () => Promise<Record<string, unknown>>): Promise<unknown> {
    if (!this.on) throw new HttpError(404, 'Not found')
    const [what, id, act, more] = rest
    if (what === 'level' && method === 'POST' && !id) {
      const { level } = await body()
      if (level !== 'off' && level !== 'normal' && level !== 'trusted') throw new HttpError(400, 'Choose off, normal or trusted')
      if (level !== 'off' && f.state !== 'on') throw new HttpError(409, 'You are not connected.')
      this.levels.set(f.id, level)
      await this.db.execute({ sql: 'INSERT INTO friend_levels (friend, level) VALUES (?, ?) ON CONFLICT (friend) DO UPDATE SET level = excluded.level', args: [f.id, level] })
      await this.note(f, '', `${f.name}’s agents here: ${level}`)
      if (level === 'off') await this.drop(f, 'It was switched off')
      // Those that would have gone by themselves ask him now.
      if (level === 'normal') for (const j of this.jobsOf(f)) if (j.side === 'gives' && j.state === 'asked' && !this.going.has(j.id)) await this.hold(f, j, 'It waits for your yes')
      this.told(f)
      return this.shown(f)
    }
    if (what === 'folders' && method === 'POST' && !id) {
      const b = await body(), machine = typeof b['machine'] === 'string' && !b['chat'] ? b['machine'].toLowerCase() : ''
      // Here and now, where a room will be: whether one holds there, and what the folder really is.
      const proof = await this.rooms.ask(machine, 'prove')
      if (!proof['ok']) throw new HttpError(409, `No closed room can be made on this computer: ${proof['why']}`)
      if (b['chat']) {
        const chat = await this.hub.passes.threadOf(String(b['chat']))
        if (!chat) throw new HttpError(404, 'This chat can’t be shared.')
        if (!this.sharesOf(f).some((s) => s.chat === chat.id)) await this.share(f, { machine, folder: '', name: line(b['name'], 60) || line(chat.name, 60) || 'chat', show: [], chat: chat.id })
        this.told(f)
        return this.shown(f)
      }
      const show = Array.isArray(b['show']) ? b['show'].slice(0, 200).map(String) : null, ask = (show: string[]) => this.rooms.ask(machine, 'shared', { folder: String(b['folder'] ?? ''), show }) as Promise<{ folder: string; hidden: string[]; keys: string[] }>
      let { folder, hidden, keys } = await ask(show ?? [])
      const old = this.sharesOf(f).find((s) => !s.chat && s.folder === folder && s.machine === machine)
      if (old && !show && old.show.length) ({ hidden, keys } = await ask(old.show))
      const s = old ?? await this.share(f, { machine, folder, name: line(b['name'], 60) || path.basename(folder), show: show ?? [], chat: null })
      if (old && show) {
        s.show = show
        await this.db.execute({ sql: 'UPDATE friend_shares SET show = ? WHERE id = ?', args: [JSON.stringify(show), s.id] })
      }
      if (show?.length) await this.note(f, '', `Not hidden in “${s.name}”: ${listed(show)}`)
      this.told(f)
      // Empty in the room: `hidden` by their name, `keys` as they look like they hold one.
      return { ...await this.shown(f), hidden, keys }
    }
    if (what === 'folders' && method === 'DELETE' && id && !act) {
      const s = this.shares.get(id)
      if (!s || s.friend !== f.id) throw new HttpError(404, 'Not found')
      // What works there can't be brought back: asked first by the page, as only here it is known for sure.
      if (url.searchParams.get('unless') === 'work' && this.jobsOf(f).some((j) => j.share === s.id && j.side === 'gives' && !past(j.state))) throw new HttpError(409, 'Their agent works there.')
      await this.unshare(f, s, `The ${s.chat ? 'chat' : 'folder'} is not shared any more`)
      return this.shown(f)
    }
    if (what === 'folders' && method === 'POST' && id && act === 'back') { await this.shareAgain(f, id); return this.shown(f) }
    if (what === 'record' && method === 'GET' && !id) return this.record(f)
    if (what === 'jobs' && id) {
      const j = this.jobs.get(id)
      if (!j || j.friend !== f.id) throw new HttpError(404, 'Not found')
      if (method === 'GET' && act === 'record') return this.record(f, j.id)
      // All else is the hand of the one whose computer it is.
      if (j.side !== 'gives') throw new HttpError(404, 'Not found')
      if (method === 'POST' && act === 'yes') { if (j.state !== 'asked') throw new HttpError(410, 'This question is over.'); await this.open(f, j, 'You said yes'); return this.shown(f) }
      if (method === 'POST' && act === 'no') { if (j.state === 'asked' || j.state === 'draft') await this.over(j, 'You said no', 'refused'); return this.shown(f) }
      if (method === 'POST' && act === 'answer') { const { text } = await body(); await this.send(f, j, typeof text === 'string' ? text : '', 'You sent'); return this.shown(f) }
      if (method === 'POST' && act === 'stop') { await this.end(j, 'You stopped it'); return this.shown(f) }
      if (method === 'GET' && act === 'changes' && more === 'file') {
        if (j.state !== 'ended' || j.taken || !j.place) throw new HttpError(410, 'There is nothing to take any more.')
        const { before, after } = await this.rooms.ask(j.place.machine, 'look', { job: j.id, folder: j.place.folder, file: url.searchParams.get('name') ?? '' }), seen = (t: unknown) => (typeof t === 'string' ? maskSecrets(t) : null)
        return { before: seen(before), after: seen(after) }
      }
      if (method === 'GET' && act === 'changes') return { changes: await this.changes(j) }
      if (method === 'POST' && act === 'take') { const b = await body(), names = (v: unknown) => (Array.isArray(v) ? v.map(String) : []), files = names(b['files']); return { left: await this.take(f, j, files, b['all'] === true, names(b['yours'])), ...await this.shown(f) } }
      if (method === 'POST' && act === 'back') return { left: await this.putBack(f, j), ...await this.shown(f) }
      if (method === 'POST' && act === 'leave') { if (j.state === 'ended' && !j.taken) { await this.note(f, j.id, 'The changes were thrown away'); await this.away(j) } return this.shown(f) }
    }
    throw new HttpError(405, 'Method not allowed')
  }

  // --- the side whose agent asks

  private async tell(f: Friend, q: Record<string, unknown>): Promise<Answer> {
    if (!this.on) throw new HttpError(404, 'Not found')
    if (f.state !== 'on') throw new HttpError(409, `You are not connected with ${f.name}.`)
    // One choice for both ways: while his agents are off for this friend, they don't ask there either.
    if (this.level(f) === 'off') throw new HttpError(403, `Agents are off with ${f.name}. Your user can switch them on in ${f.name}’s profile.`)
    return this.friends.ask(f, { op: 'job', ...q }).catch(() => { throw new HttpError(504, `${f.name}’s Vocorum does not answer. Try again when it is on.`) })
  }
  async folders(f: Friend) {
    const a = await this.tell(f, { do: 'folders' })
    const all = Array.isArray(a['folders']) ? (a['folders'] as { id?: unknown; name?: unknown; chat?: unknown }[]).slice(0, 20) : []
    return { on: a.ok, folders: all.filter((x) => typeof x?.id === 'string' && ID.test(x.id)).map((x) => ({ id: x.id as string, name: line(x.name, 60), ...(x.chat === true && { chat: true }) })) }
  }
  async begin(f: Friend, share: { id: string; name: string; chat?: boolean }, what: string, by: { thread: string; machine: string } | null = null, question = false): Promise<Job> {
    if (maskSecrets(what) !== what) throw new HttpError(409, `This looks like it holds a key. Nothing goes to ${f.name} with one.`)
    const j: Job = { id: crypto.randomBytes(12).toString('hex'), friend: f.id, side: 'asks', share: share.id, name: share.name, what: question ? asText(what, HELP.question) : line(what, FOR), question, answer: null, chat: share.chat === true, place: null, line: true, held: null, files: 0, state: 'asked', why: null, asked: Date.now(), opened: null, ended: null, commands: 0, taken: null, back: false, thread: by?.thread ?? null, machine: by?.machine ?? null, told: 'asked', key: null, message: null }
    if (!j.what) throw new HttpError(400, question ? 'Say what you want to know' : 'Say in one sentence what for')
    const a = await this.tell(f, { do: 'ask', id: j.id, share: share.id, for: j.what, ...(question && { question }) })
    if (!a.ok) throw new HttpError(409, NOT[String(a.why)]?.(f.name, a) ?? `${f.name}’s Vocorum said no.`)
    await this.save(j, {})
    await this.note(f, j.id, `Asked ${question ? 'about' : 'for'} “${j.name}”: ${j.what}`)
    await this.post(f, j)
    if (j.thread) this.hub.sessions.links.changed()
    return this.learn(f, j, a, true)
  }
  /** How it stands over there now. */
  async look(f: Friend, id: string): Promise<Job> {
    const j = this.mine(f, id)
    return !past(j.state) ? this.learn(f, j, await this.tell(f, { do: 'state', id })) : j
  }
  private mine(f: Friend, id: string) {
    const j = this.jobs.get(id)
    if (!j || j.friend !== f.id || j.side !== 'asks') throw new HttpError(404, 'No such job')
    return j
  }
  /** `known`: the agent hears it with the answer it gets, so it is not told again. */
  private async learn(f: Friend, j: Job, a: Answer, known = this.ending.has(j.id)) {
    // Over is over, whatever that side says later.
    if (past(j.state)) return j
    const state = (['asked', 'open', 'ended', 'refused'] as const).find((s) => s === a['state']) ?? (a.ok ? j.state : 'ended')
    if (state === j.state || state === 'asked') return j
    const answer = j.question && state === 'ended' ? asText(a['answer'], HELP.answer) || null : null
    await this.save(j, { ...((known || (j.question && state === 'open')) && { told: state }), answer, state, why: theirWhy(line(a['why'] ?? a['how'], 200), f.name), ...(state === 'open' ? { opened: Date.now() } : { ended: Date.now() }) })
    await this.note(f, j.id, state === 'open' ? 'Opened' : answer ? `Answered: ${answer}` : `${state === 'refused' ? 'Not opened' : 'Closed'}. ${j.why ?? ''}`.trim())
    await this.news(f, j, known)
    return j
  }
  /** Its agent is told by its Kimaki, unless it knows; and its thread has a line of it. */
  private async news(f: Friend, j: Job, known = false) {
    if (!known && j.told !== j.state && j.thread && j.machine) this.hub.queues.dispatch(j.machine, 'FRIEND_JOB_SETTLED', { id: j.id }, JOBS_OF_FRIENDS)
    if (j.thread && (j.question ? past(j.state) : !known)) await this.answered(f, j).catch((error) => console.error('[connect]', (error as Error).message))
  }
  /** In the thread that asked, one line of the friend's agent. Its own agent is told by its Kimaki; this is for the eye alone. */
  private async answered(f: Friend, j: Job) {
    if (!(await this.hub.twin.prisma.channel.findUnique({ where: { id: j.thread! }, select: { id: true } }))) return
    const how = j.state === 'open' ? `Open now: ${j.what}` : cameToNothing(j.why, j.what)
    // Somebody else's words: they name nobody here, and are no line that says where a message comes from (source-line.ts).
    const words = unnamed(j.answer ?? how).replace(/^(\s*)-#/gm, '$1\\-#')
    await this.say(f.owner, j.thread!, this.hub.options.config.botUserId, words, { writer: { friend: { id: f.id, name: f.name, job: j.id, ...(j.message && { message: j.message }) } } }, true)
  }
  /** The friends whose agents this thread asked. */
  linksOf(thread: string): Link[] {
    const of = new Map<string, Job[]>()
    for (const j of this.threads()) if (j.thread === thread) of.set(j.friend, [...(of.get(j.friend) ?? []), j])
    return [...of].flatMap(([id, all]) => {
      const f = this.friends.byId(id), last = all.reduce((a, b) => (b.asked > a.asked ? b : a))
      return f ? [{ id: f.channel, kind: 'friend' as const, name: `${f.name}’s agent`, count: all.length, last: new Date(last.ended ?? last.asked).toISOString(), messageId: last.message ?? '', messageChannelId: f.channel }] : []
    })
  }
  private threads() { return !this.on ? [] : [...this.jobs.values()].filter((j) => j.side === 'asks' && j.thread) }

  /** One command over there, until it is done. */
  async command(f: Friend, id: string, command: string, key: string | null = null): Promise<Said> {
    const j = this.mine(f, id)
    let n = j.commands + 1
    if (j.question) throw new HttpError(409, 'This is a question, not a job: nothing can be run in it.')
    if (maskSecrets(command) !== command) throw new HttpError(409, `This command looks like it holds a key. Nothing goes to ${f.name} with one.`)
    if (j.state !== 'open') throw new HttpError(409, j.state === 'asked' ? `${f.name} has not said yes yet.` : `This job is over. ${j.why ?? ''}`.trim())
    let a = await this.tell(f, { do: 'run', id, n, command })
    // An answer was lost before, and that one ran: this one is the next.
    if (!a.ok && a.why === 'other' && a['n'] === n) a = await this.tell(f, { do: 'run', id, n: ++n, command })
    if (!a.ok) return a.why === 'closed' ? this.closed(f, j, a) : (() => { throw new HttpError(409, NOT[String(a.why)]?.(f.name, a) ?? 'It was not run.') })()
    await this.save(j, { commands: n, key })
    await this.note(f, id, `$ ${maskSecrets(plain(command))}`)
    return this.follow(f, j, n)
  }
  private async closed(f: Friend, j: Job, a: Answer): Promise<never> {
    await this.learn(f, j, { ok: true, state: 'ended', why: String(a['how'] ?? 'Over') }, true)
    throw new HttpError(410, `This job is over. ${j.why ?? ''}`.trim())
  }
  /** Until that command is done, also after a restart of this hub. */
  private async follow(f: Friend, j: Job, n: number): Promise<Said> {
    const { id } = j
    for (let lost = 0; ; ) {
      const w = await this.friends.ask(f, { op: 'job', do: 'wait', id, n }).catch(() => null)
      if (!w) { if (++lost > 20) throw new HttpError(504, `${f.name}’s Vocorum does not answer any more.`); await new Promise((r) => setTimeout(r, 3_000)); continue }
      lost = 0
      if (!w.ok) return this.closed(f, j, w)
      if (w['running']) continue
      const code = Number.isSafeInteger(w['code']) ? (w['code'] as number) : 1
      await this.note(f, id, `Done (${code})`)
      return { code, out: String(w['out'] ?? '').slice(0, HEAD + TAIL + 200), ...(typeof w['ended'] === 'string' && { ended: line(w['ended'], 40) }) }
    }
  }
  async finish(f: Friend, id: string) {
    const j = this.mine(f, id)
    if (past(j.state)) return j
    this.ending.add(id)
    try {
      await this.tell(f, { do: 'end', id })
      return await this.learn(f, j, { ok: true, state: 'ended', why: DONE })
    } finally { this.ending.delete(id) }
  }

  // --- /hub/friends: an agent here, with its machine's bot token

  private named(ref: string) {
    const all = this.friends.all().filter((f) => f.state === 'on' && this.level(f) !== 'off'), one = all.filter((f) => f.id === ref || f.name.toLowerCase() === ref.toLowerCase())
    if (one.length !== 1) throw new HttpError(404, one.length ? `There are several called ${ref}: ${one.map((f) => `${f.name} (${f.id})`).join(', ')}` : `No friend called ${ref} has agents switched on. There are: ${all.map((f) => f.name).join(', ') || 'none'}`)
    return one[0]!
  }
  private of(id: string): [Friend, Job] {
    const j = this.jobs.get(id), f = j && this.friends.byId(j.friend)
    if (!f || j.side !== 'asks') throw new HttpError(404, 'No such job')
    return [f, j]
  }
  private brief = (j: Job) => ({ id: j.id, state: j.state, why: j.why, folder: j.name, for: j.what, ...(j.chat && { chat: true }), ...(j.question && { question: true, answer: j.answer }) })

  /** The thread an agent works in, if it is one of that computer's. */
  private async threadOf(machine: string, thread: unknown) {
    if (thread === undefined || thread === null) return null
    const channel = typeof thread === 'string' ? await this.hub.twin.prisma.channel.findUnique({ where: { id: thread }, select: { id: true, type: true, guildId: true } }) : null
    if (!channel || !this.hub.agentChats.has(channel) || !channel.guildId || !(await this.hub.machineInGuild(machine, channel.guildId))) throw new HttpError(404, 'Unknown thread')
    const owner = this.hub.sessions.summaryOf(channel.id)?.machine
    if (owner && owner.toLowerCase() !== machine.toLowerCase()) throw new HttpError(403, "This thread is another machine's")
    return { thread: channel.id, machine: machine.toLowerCase() }
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    if (!this.on) throw new HttpError(404, 'This Vocorum does not work with friends’ computers yet.')
    const [, , , a, b, c] = pathname.split('/'), get = req.method === 'GET', post = req.method === 'POST'
    if (!a && get) {
      return { friends: await Promise.all(this.friends.all().filter((f) => f.state === 'on' && this.level(f) !== 'off').map(async (f) => ({ id: f.id, name: f.name, reached: this.friends.reached(f), ...(this.friends.reached(f) && await this.folders(f).catch(() => ({ on: false, folders: [] }))) }))) }
    }
    if (a === 'answers' && b) return this.helping(req, b, c, machine)
    if ((a === 'jobs' || a === 'questions') && !b && post) {
      const q = await readJson(req), f = this.named(String(q['friend'] ?? '')), { on, folders } = await this.folders(f), want = String(q['folder'] ?? '')
      const share = folders.find((x) => x.id === want || x.name.toLowerCase() === want.toLowerCase())
      if (!share) throw new HttpError(404, on ? `${f.name} shares: ${folders.map((x) => x.name).join(', ') || 'no folder yet'}` : `${f.name} does not let agents work on their computer.`)
      return this.brief(await this.begin(f, share, String(q[a === 'questions' ? 'question' : 'for'] ?? ''), await this.threadOf(machine, q['thread']), a === 'questions'))
    }
    // How those of this computer's threads stand that it has not heard of yet.
    if (a === 'jobs' && b === 'ended' && !c && get) {
      return { jobs: [...this.jobs.values()].filter((j) => j.side === 'asks' && j.thread && j.machine === machine.toLowerCase() && j.state !== j.told).sort((x, y) => x.asked - y.asked).map((j) => ({ ...this.brief(j), thread: j.thread, friend: this.friends.byId(j.friend)?.name ?? 'Somebody', until: j.state === 'open' && j.opened ? j.opened + LIMITS.whole : null })) }
    }
    if (a === 'jobs' && b) {
      const [f, j] = this.of(b)
      if (!c && get) return this.brief(await this.look(f, b))
      // `state`: what was told. It may have gone on since, and that is told next.
      if (c === 'told' && post) { await this.save(j, { told: String((await readJson(req))['state'] ?? j.state) }); return { ok: true } }
      if (c === 'end' && post) return this.brief(await this.finish(f, b))
      if (c === 'run' && post) {
        const q = await readJson(req), command = String(q['command'] ?? ''), key = typeof q['key'] === 'string' ? q['key'].slice(0, 100) : null
        // The same once more, as its answer was lost.
        if (key && key === j.key) return this.out(b, j.commands)
        if (key && key === this.there.get(b)?.key) return this.out(b, this.there.get(b)!.n)
        if (this.there.get(b)?.over === false) throw new HttpError(409, 'A command still runs in this job.')
        const n = j.commands + 1, done = this.command(f, b, command, key), now = { n, key, over: false, done }
        this.there.set(b, now)
        done.catch(() => {}).finally(() => { now.over = true })
        return this.out(b, n)
      }
      const n = Number(c)
      if (Number.isSafeInteger(n) && get) return this.out(b, n)
    }
    throw new HttpError(404, 'Not found')
  }
  /** What the run that looks for an answer asks: a command in its own room, and what came of it. It has no other way in here. */
  private async helping(req: http.IncomingMessage, id: string, what: string | undefined, machine: string): Promise<unknown> {
    if (what === undefined && req.method === 'PUT') return this.helper.answered(id, machine, await readJson(req))
    const g = this.going.get(id), f = g && this.friends.byId(g.job.friend)
    if (!g || !f || g.helper !== machine.toLowerCase()) throw new HttpError(410, 'This room is closed.')
    this.alive(g)
    let n = Number(what)
    if (what === 'run' && req.method === 'POST') {
      const { command } = await readJson(req)
      if (g.job.commands >= HELP.commands) throw new HttpError(409, `That were ${HELP.commands} commands. Answer with what you know.`)
      const a = await this.run(f, g, { command, n: g.n + 1 })
      if (!a.ok) throw new HttpError(409, a.why === 'busy' ? 'A command still runs.' : 'It was not run.')
      n = g.n
    } else if (!Number.isSafeInteger(n) || req.method !== 'GET') throw new HttpError(404, 'Not found')
    const { ok, why: _why, ...r } = await this.wait(f, g, { n })
    if (!ok) throw new HttpError(404, 'No such command')
    return r
  }
  /** Its end if that is near, else that it still runs: it is asked again. */
  private async out(job: string, n: number) {
    const [f, j] = this.of(job)
    let now = this.there.get(job)
    // This hub was restarted meanwhile: the command went on over there.
    if (!now && n === j.commands && n > 0) {
      const again = { n, key: j.key, over: false, done: this.follow(f, j, n) }
      this.there.set(job, (now = again))
      again.done.catch(() => {}).finally(() => { again.over = true })
    }
    if (now?.n !== n) throw new HttpError(404, 'No such command')
    let timer: NodeJS.Timeout | undefined
    const r = await Promise.race([now.done, new Promise<null>((ok) => { timer = setTimeout(() => ok(null), LIMITS.wait) })]).finally(() => clearTimeout(timer))
    return r ? { n, ...r } : { n, running: true }
  }
}

const NOT: Record<string, (name: string, a: Answer) => string> = {
  off: (name) => `${name} does not let agents work on their computer.`,
  folder: (name) => `${name} does not share this folder any more.`,
  busy: (name) => `Another one of yours is still open at ${name}’s, or a command still runs.`,
  often: (name, a) => {
    const hours = Math.ceil(Number(a['free']) / (60 * MINUTE))
    return `${name}’s Vocorum takes no more from your agents today.${hours >= 1 && hours <= 24 ? ` The next one can go in ${hours === 1 ? 'an hour' : `${hours} hours`}.` : ''}`
  },
  full: () => `This job had its ${LIMITS.commands} commands. End it, and ask for a new one.`,
}
