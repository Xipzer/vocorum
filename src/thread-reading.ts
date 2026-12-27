// An agent on one of the owner's computers reads a thread of another, or finds it by its name (docs/thread-reading.md).
// Each computer's bot is only in its own servers, so the hub hands over the chat. Reads only.
//
//   agent ─▶ GET /hub/threads/<id>/chat?from=<the thread it works in>&before=&limit=   (limit=0: no messages)
//         ─▶ GET /hub/threads/find?q=<words>&from=<the thread it works in>
//
// What an agent reads can end up in the chat it works in. So the question is never what the computer may see, but who
// reads that chat: `may` is the one place that says yes. Every no is the same answer, as for a wrong number.

import type http from 'node:http'
import { ChannelType, InteractionType, MessageFlags, MessageType } from 'discord-api-types/v10'
import { messageToAPI } from 'discord-digital-twin/src/serializers'
import { snowflakeDate } from 'discord-digital-twin/src/snowflake'
import { P, THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { drivesAgents } from './full-access.ts'
import { components as drawn, covered } from './guests.ts'
import type { Hub } from './hub.ts'
import { machineTrust } from './machine-trust.ts'
import { messageWords } from './message-words.ts'
import type { Span } from './pass-drafts.ts'
import { RELAY_FOOTER, type Writer } from './writers.ts'
import { bestMatches, namedIn, plain, searched } from './thread-find.ts'

/** In a bot's hello, and in `features` of its computer in the app's `machines`. */
export const READS_THREADS_FEATURE = 'reads-threads'

// Said for every no, by who reads the asking chat alone: what the thread is, or whether it is, is not told by the words.
const NO = 'Not found, or not readable from this chat.'
const NO_SHARED = 'Not found, or not everybody here may see it. The user can point at it here with # or its link (again, if others wrote since), or ask in a thread of his own.'
// Only to an agent that may read the thread: so it says nothing new. Before the first word is there, as it cannot be taken back.
const READ_THERE = (names: string) => `Not sent yet: that thread is also read by ${names}. They cannot see this chat. Leave out what is private to the user or to others, then send it again.`
const SAID = [MessageType.Default, MessageType.Reply, MessageType.ChatInputCommand, MessageType.ContextMenuCommand]
// A prompt a bot writes out in the chat, for whoever gave it (Kimaki's queue.ts echoLine): `-# » **name:** words`.
const WRITTEN_OUT = /^-# » \*\*(.{1,100}?):\*\*\s?([\s\S]*)$/, WRITTEN_OUT_BEGINS = '-# » **'
// The names among them that are nobody's: another agent's or a routine's send, Kimaki itself, its computer's own terminal.
const NOBODY = new Set(['cli', 'kimaki', 'user'])
const DAY_MS = 24 * 60 * 60_000
// So long after the last word in the newest one that fits, another of that name is not the one that is meant.
const SILENT_MS = 7 * DAY_MS
// So soon after its start a thread's first question to another is what it was begun for.
const ERRAND_MS = 10 * 60_000
// And one that goes on for longer than this has work of its own.
const ERRAND_LASTS_MS = 2 * 60 * 60_000
// What was done in a thread longer ago does not count when it is looked for by its work.
const WORK_DAYS = 60
/** As long as a question waits for its answer at most. */
export const LONGEST_MS = 7 * DAY_MS
const MOST_MESSAGES = 100
// What one answer holds at most, in characters of what was written: the newest first kept.
const MOST_TEXT = 400_000
const ID = /^\d{1,20}$/

type Channel = NonNullable<Awaited<ReturnType<Hub['twin']['prisma']['channel']['findUnique']>>>
type Row = Awaited<ReturnType<Hub['twin']['prisma']['message']['findMany']>>[number]
// What says who had a hand in a chat, and what he pointed at.
const HEARD = { id: true, authorId: true, content: true, timestamp: true, editedTimestamp: true, type: true, flags: true, messageReference: true } as const
type Heard = Pick<Row, keyof typeof HEARD>
// What came into the asking chat. `words`: a person's own, without what he quotes; none for a press or a command. `last`: his
// newest message. `echo`: the bot wrote it out for whoever has this name, who is not known further. `behind`: he wrote in
// another chat, whose agent then asked this one (questions.ts); `via`: which one, unless there were several.
type Said = { userId: string; words: string; at: number; last?: boolean; behind?: true; via?: string | undefined } | { echo: string; at: number }
// `within`: the target is a chat of the same computer, also a channel an agent works in.
// `beyond`: who is among the readers only because it is shown somewhere in this server's Discord.
type Asking = { chat: Channel; readers: string[]; beyond: string[]; elsewhere: boolean; said: () => Promise<Said[]>; within?: boolean }
// What somebody may do in the target: read it, or give its agent orders.
type Right = 'read' | 'drive'
// Whoever a bot wrote out words for and nobody here is known by that name: never somebody who may.
const NAMELESS = '?'

// What a person changed, by chat: an agent's chat has tens of thousands of messages, which only a time finds quickly, and
// what was changed today can be of any. In the twin's database and kept by triggers there, like message-files.ts. 'from' in
// its state: since when, in ms; what was changed before that is looked for in the whole chat.
const CHANGED = 'hub_people_edits'
const changedNow = `INSERT OR IGNORE INTO ${CHANGED} (channel_id, message_id) VALUES (NEW."channelId", NEW."id")`
const byPerson = 'NEW."editedTimestamp" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "User" WHERE "id" = NEW."authorId" AND "bot")'
const CHANGED_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ${CHANGED} (channel_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY (channel_id, message_id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS ${CHANGED}_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS ${CHANGED}_insert AFTER INSERT ON "Message" WHEN ${byPerson} BEGIN ${changedNow}; END`,
  `CREATE TRIGGER IF NOT EXISTS ${CHANGED}_update AFTER UPDATE OF "editedTimestamp" ON "Message" WHEN ${byPerson} BEGIN ${changedNow}; END`,
  `CREATE TRIGGER IF NOT EXISTS ${CHANGED}_delete AFTER DELETE ON "Message" BEGIN DELETE FROM ${CHANGED} WHERE channel_id = OLD."channelId" AND message_id = OLD."id"; END`,
]

const refused = (shared = false): never => {
  throw new HttpError(404, shared ? NO_SHARED : NO)
}
const others = ({ readers, elsewhere }: Asking) => elsewhere || readers.length > 1

/** His own words: what stands in a quote or a code block is somebody else's, or no pointing. */
export function ownWords(text: string) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/(?<!`)(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, ' ')
    .replace(/(^|\n)\s*>>> [\s\S]*$/, '$1')
    .replace(/^\s*> .*$/gm, ' ')
}

function keep(kept: Map<string, Map<string, number>>, channel: string, user: string, at: number) {
  const users = kept.get(channel) ?? new Map<string, number>()
  kept.set(channel, users.set(user, Math.max(at, users.get(user) ?? 0)))
}

export class ThreadReading {
  // Who wrote, pressed or used a command in a chat, and when last: a press stands in no message, and a message he deleted
  // again is still what the agent went to work on.
  private used = new Map<string, Map<string, number>>()
  // Who stands behind a question that was laid down in a chat, or behind an answer: he wrote in the other one.
  private stood = new Map<string, Map<string, number>>()
  // The computer whose bot started a thread, for the last of them.
  private begun = new Map<string, string>()
  private via = new Map<string, string>()
  // Who reads the other chat without this one, as its agent was told, and when. Not kept over a restart: then it is said again.
  private toldReaders = new Map<string, { readers: string[]; at: number }>()

  constructor(private readonly hub: Hub) {}

  // Since when what people change is written down (CHANGED).
  private changedFrom = Infinity

  async start() {
    const { db } = this.hub.store
    for (const statement of CHANGED_SCHEMA) await this.prisma.$executeRawUnsafe(statement)
    await this.prisma.$executeRawUnsafe(`INSERT OR IGNORE INTO ${CHANGED}_state (key, value) VALUES ('from', ?)`, String(Date.now()))
    this.changedFrom = Number((await this.prisma.$queryRawUnsafe<Array<{ value: string }>>(`SELECT value FROM ${CHANGED}_state WHERE key = 'from'`))[0]!.value)
    await db.execute('CREATE TABLE IF NOT EXISTS thread_uses (channel TEXT NOT NULL, user TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, user))')
    await db.execute('CREATE TABLE IF NOT EXISTS thread_behind (channel TEXT NOT NULL, user TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, user))')
    if (!(await db.execute('PRAGMA table_info(thread_behind)')).rows.some((r) => r['name'] === 'via')) await db.execute('ALTER TABLE thread_behind ADD COLUMN via TEXT')
    await db.execute('CREATE TABLE IF NOT EXISTS thread_sends (by TEXT NOT NULL, chat TEXT NOT NULL, at INTEGER NOT NULL, asked INTEGER NOT NULL)')
    await db.execute('CREATE INDEX IF NOT EXISTS thread_sends_by_chat ON thread_sends (chat, by, at)')
    await db.execute({ sql: 'DELETE FROM thread_sends WHERE at < ?', args: [Date.now() - LONGEST_MS] })
    for (const [table, kept] of [['thread_uses', this.used], ['thread_behind', this.stood]] as const) {
      // As long as a question can wait for its answer, and the day before it.
      await db.execute({ sql: `DELETE FROM ${table} WHERE at < ?`, args: [Date.now() - LONGEST_MS - DAY_MS] })
      kept.clear()
      for (const r of (await db.execute(`SELECT channel, user, at FROM ${table}`)).rows) keep(kept, String(r['channel']), String(r['user']), Number(r['at']))
    }
    this.via = new Map((await db.execute("SELECT channel, user, via FROM thread_behind WHERE via <> ''")).rows.map((r) => [`${String(r['channel'])} ${String(r['user'])}`, String(r['via'])]))
    this.hub.twin.observeDispatches((event, data: any) => {
      const wrote = event === 'MESSAGE_CREATE' && !data.author?.bot
      if (!wrote && (event !== 'INTERACTION_CREATE' || data.type === InteractionType.ApplicationCommandAutocomplete)) return
      const user = wrote ? data.author?.id : (data.member?.user?.id ?? data.user?.id), at = wrote ? Date.parse(data.timestamp) : Date.now()
      if (!user || !data.channel_id || !(at >= Date.now() - DAY_MS)) return
      keep(this.used, data.channel_id, user, at)
      void db.execute({ sql: 'INSERT INTO thread_uses (channel, user, at) VALUES (?, ?, ?) ON CONFLICT (channel, user) DO UPDATE SET at = max(at, excluded.at)', args: [data.channel_id, user, at] }).catch((error) => console.error('[thread-reading]', error))
    })
  }

  /** Its bot started this thread. Its agent asks what it may read there before it wrote a word, and until then nothing else
   * says whose thread it is when it stands under a heading that names no computer. */
  started(thread: string, machine: string | undefined) {
    if (!machine) return
    this.begun.set(thread, machine)
    // A few minutes of a busy hub: the first word of its agent says it from then on.
    if (this.begun.size > 200) this.begun.delete(this.begun.keys().next().value!)
  }

  static takes(pathname: string) {
    return /^\/hub\/threads\/(?:find|\d{1,20}\/chat)$/.test(pathname)
  }

  private get prisma() {
    return this.hub.twin.prisma
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed')
    const query = new URL(req.url ?? '/', 'http://x').searchParams
    const id = (name: string) => {
      const value = query.get(name)
      if (value && !ID.test(value)) throw new HttpError(400, `${name} must be an id`)
      return value || null
    }
    const from = id('from'), before = id('before')
    const thread = /\/(\d{1,20})\/chat$/.exec(pathname)?.[1]
    if (!thread) return this.find(machine, from, (query.get('q') ?? '').slice(0, 300))
    const limit = query.has('limit') ? Number(query.get('limit')) : 50
    if (!Number.isInteger(limit) || limit < 0 || limit > MOST_MESSAGES) throw new HttpError(400, `limit must be a number from 0 to ${MOST_MESSAGES}`)
    return this.chat(machine, from, thread, { before, limit })
  }

  /** Whether the app may say that this computer's agents read a thread somebody points at. */
  offered(machine: string, key?: string) {
    return machineTrust(this.hub.options.config, machine) !== 'semi' && this.hub.queues.hasFeature(machine, READS_THREADS_FEATURE, key)
  }

  // A thread shown on Discord has a number there too.
  private async channel(id: string) {
    return this.prisma.channel.findUnique({ where: { id: (await this.hub.mirror.copyOf(id)) ?? id } })
  }

  // To read: a thread that went on in another channel here has what was said before that, and nothing else has it.
  private async toRead(id: string) {
    const [own, now] = await Promise.all([this.prisma.channel.findUnique({ where: { id } }), this.channel(id)])
    return own && own.parentId !== now?.parentId ? own : now
  }

  // --- who asks, and what may be read there

  // The chat the agent works in, which must be one of its computer's own.
  private async asking(machine: string, from: string | null, since?: number): Promise<Asking> {
    if (!from || machineTrust(this.hub.options.config, machine) === 'semi') return refused()
    const chat = await this.channel(from)
    if (!chat?.guildId || !(await this.hub.machineInGuild(machine, chat.guildId)) || (await this.apart()).has(chat.guildId)) return refused()
    const works = (await this.hub.inbox.machineIn(chat.id)).machine ?? this.begun.get(chat.id) ?? (await this.besideIt(chat))
    if (works?.toLowerCase() !== machine.toLowerCase()) return refused()
    return this.look(chat, since)
  }

  // A thread that a person started by hand: no bot has a hand in it yet. It is the computer's that works in the newest other thread there.
  // Who reads a public thread reads those beside it, so this opens nothing that asking from one of those does not. A private one has readers of its own.
  private async besideIt({ id, parentId, type }: Channel): Promise<string | null> {
    if (!parentId || !THREAD_TYPES.has(type) || type === ChannelType.PrivateThread) return null
    const others = await this.hub.twin.prisma.channel.findMany({ where: { parentId, id: { not: id } }, select: { id: true }, orderBy: { createdAt: 'desc' }, take: 10 })
    for (const other of others) {
      const { machine } = await this.hub.inbox.machineIn(other.id)
      if (machine) return machine
    }
    return null
  }

  private async look(chat: Channel, since?: number): Promise<Asking> {
    let said: Promise<Said[]> | undefined
    const [open, shown] = await Promise.all([this.readers(chat), this.elsewhere(chat)])
    const beyond = shown === 'server' ? (await this.members(chat)).filter((userId) => !open.includes(userId)) : []
    return { chat, readers: [...open, ...beyond], beyond, elsewhere: shown === 'unknown', said: () => (said ??= this.said(chat, since)) }
  }

  // The servers of the computers the owner does not trust in full: nothing of theirs is read from outside either.
  private async apart() {
    const { config } = this.hub.options
    return new Set([...(await this.hub.store.botGuilds())].flatMap(([machine, guilds]) => (machineTrust(config, machine) === 'semi' ? guilds : [])))
  }

  /** The people who can open this chat. */
  private async readers({ id, guildId }: Pick<Channel, 'id' | 'guildId'>) {
    const people = [...new Set([...(await this.members({ guildId })), ...this.hub.guests.all()])]
    const open = await Promise.all(people.map((userId) => this.hub.access.can(userId, id, 0n)))
    return people.filter((_, i) => open[i])
  }

  private async members({ guildId }: Pick<Channel, 'guildId'>) {
    return (await this.prisma.guildMember.findMany({ where: { guildId: guildId!, user: { bot: false } }, select: { userId: true } })).map((m) => m.userId)
  }

  // Shown on Discord in a channel this hub does not have, so who reads it there is not known here. (One it has keeps its
  // number, and its server's members are members here.) 'server': its computer says that it is in the chat's own server, so
  // at most everybody there does.
  private async elsewhere({ id, parentId, guildId }: Channel): Promise<'server' | 'unknown' | null> {
    const channel = parentId ?? id
    const beside = (await this.hub.twin.channels.all()).filter((c) => c.id === id || c.parentId === channel).map((c) => c.id)
    const { rows } = await this.hub.store.db.execute({ sql: 'SELECT DISTINCT server FROM thread_copies WHERE thread IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM mirrored_channels WHERE channel_id = ?)', args: [JSON.stringify(beside), channel] })
    if (!rows.length || !(await this.hub.discordCopy.copies(id, parentId))) return null
    return rows.every((r) => r['server'] === guildId) ? 'server' : 'unknown'
  }

  /** The channels and threads that all who read this chat may see, its agent among them; none where that is not known, null where a guest reads along. */
  async seenByAll(chat: Channel): Promise<Set<string> | null> {
    const { readers, elsewhere } = await this.look(chat)
    if (readers.some((userId) => this.hub.guests.is(userId))) return null
    if (elsewhere || !readers.length) return new Set()
    const [first, ...rest] = await Promise.all(readers.map((userId) => this.hub.access.listedChannels(userId)))
    const own = (await this.apart()).has(chat.guildId ?? '') ? new Set((await this.hub.twin.channels.all()).filter((c) => c.guildId === chat.guildId).map((c) => c.id)) : null
    return new Set([...first!].filter((id) => rest.every((seen) => seen.has(id)) && (!own || own.has(id))))
  }

  // A guest reads only what was shared with him, and that can be a part of a thread: never enough.
  private async canRead(userId: string, thread: string) {
    return !this.hub.guests.is(userId) && this.hub.access.can(userId, thread, P.READ_MESSAGE_HISTORY)
  }

  // Its Kimaki takes his words for orders (ingress.ts there), and he can write them.
  private async canDrive(userId: string, { id, guildId }: Channel) {
    const guild = this.hub.guests.is(userId) || !(await this.hub.access.can(userId, id, P.SEND_MESSAGES_IN_THREADS)) ? null : await this.hub.access.guild(userId, guildId!)
    if (!guild) return false
    const roles = await this.prisma.role.findMany({ where: { id: { in: guild.roles } }, select: { name: true } })
    return drivesAgents({ owner: guild.owner, perms: guild.perms, roles: roles.map((r) => r.name) })
  }

  private async able(userId: string, thread: Channel, right: Right) {
    if (userId.startsWith(NAMELESS)) return false
    return right === 'read' ? this.canRead(userId, thread.id) : this.canDrive(userId, thread)
  }

  /** 'all': everybody who reads the chat may read the thread; to `drive` it: everybody who writes in the chat may give its agent
   * orders. 'pointed': somebody who may named it there, and nobody who may not has written there since. */
  private async may(asking: Asking, target: Channel | null, right: Right = 'read'): Promise<'all' | 'pointed' | null> {
    const { chat, readers, beyond, elsewhere } = asking
    if (!target?.guildId || (!THREAD_TYPES.has(target.type) && !asking.within) || !this.hub.guildIds.has(target.guildId) || (await this.apart()).has(target.guildId)) return null
    if (target.id === chat.id) return 'all'
    // On its own computer somebody whose words this agent never gets does not count: most sends there are the agents' own.
    const writes = right === 'read' ? readers.map(() => true) : await Promise.all(readers.map((userId) => beyond.includes(userId) || (asking.within ? this.canDrive(userId, chat) : this.hub.access.can(userId, chat.id, P.SEND_MESSAGES_IN_THREADS))))
    const those = readers.filter((_, i) => writes[i])
    if (!elsewhere && (those.length || asking.within) && (await Promise.all(those.map((userId) => this.able(userId, target, right)))).every(Boolean)) return 'all'
    return this.pointed(asking, target, right)
  }

  private async pointed({ readers, said }: Asking, target: Channel, right: Right): Promise<'pointed' | null> {
    const able = new Map(await Promise.all(readers.map(async (userId) => [userId, await this.able(userId, target, right)] as const)))
    const names = await this.names(readers)
    const numbers = new Set([target.id, ...(await this.hub.mirror.copiesOf(target.id))])
    for (const one of await said()) {
      if ('echo' in one) {
        // An agent's or a routine's message is no person's; one of a name nobody here has, or somebody who may not read it, is.
        const called = names.get(plain(one.echo)) ?? []
        if (called.length ? !called.every((userId) => able.get(userId)) : !NOBODY.has(plain(one.echo))) return null
        continue
      }
      // Whoever may not read it wrote there since: what the agent does now may be on his word.
      if (!(able.get(one.userId) ?? (await this.able(one.userId, target, right)))) return null
      if (one.words.match(/\d{17,20}/g)?.some((id) => numbers.has(id)) || (one.last && (await this.namedBy(one)) === target.id)) return 'pointed'
    }
    return null
  }

  private async names(readers: string[]) {
    const names = new Map<string, string[]>()
    for (const { id, username, globalName } of await this.prisma.user.findMany({ where: { id: { in: readers } }, select: { id: true, username: true, globalName: true } })) {
      for (const name of new Set([username, globalName].flatMap((n) => (n ? [plain(n)] : [])))) names.set(name, [...(names.get(name) ?? []), id])
    }
    return names
  }

  // The one thread his words name in full. Names nobody chose are in many threads ("New session"), so two are none.
  private async namedBy({ userId, words }: { userId: string; words: string }): Promise<string | null> {
    if (this.hub.guests.is(userId)) return null
    const [seen, apart] = [await this.hub.access.listedChannels(userId), await this.apart()]
    const named = (await this.hub.twin.channels.all()).filter((c) => THREAD_TYPES.has(c.type) && seen.has(c.id) && c.guildId && !apart.has(c.guildId) && namedIn(words, c.name ?? ''))
    // "Shop Login Page" is said, not "Login Page".
    const longest = named.filter((c) => !named.some((o) => plain(o.name ?? '') !== plain(c.name ?? '') && namedIn(o.name ?? '', c.name ?? '')))
    return longest.length === 1 ? longest[0]!.id : null
  }

  // What people wrote or changed since then, and what a bot wrote out for one. All else of the bots, thousands of messages a
  // day in an agent's chat, stays where it is.
  private async ofPeople(chat: string, since: Date): Promise<Heard[]> {
    const person = 'EXISTS (SELECT 1 FROM "User" u WHERE u."id" = m."authorId" AND NOT u."bot")', time = since.toISOString().replace('Z', '+00:00')
    const ids = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(`
      SELECT m."id" AS id FROM "Message" m WHERE m."channelId" = ? AND m."timestamp" >= ? AND (m."content" LIKE '${WRITTEN_OUT_BEGINS}%' OR ${person})
      UNION SELECT m."id" FROM ${since.getTime() >= this.changedFrom ? `${CHANGED} c JOIN "Message" m ON m."id" = c.message_id WHERE c.channel_id = ?` : '"Message" m WHERE m."channelId" = ?'} AND m."editedTimestamp" >= ? AND ${person}`, chat, time, chat, time)
    return this.prisma.message.findMany({ where: { id: { in: ids.map(({ id }) => id) } }, select: HEARD, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }] })
  }

  // The newest first, of the last day. A bot's messages are no person's, but for what it writes out for one.
  private async said(chat: Channel, from = Date.now() - DAY_MS): Promise<Said[]> {
    const since = new Date(from)
    const rows = await this.ofPeople(chat.id, since)
    const starter = await this.hub.api.starterOf(chat)
    if (starter && !rows.some((r) => r.id === starter.id)) rows.push(starter)
    const people = new Set((await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.authorId))] }, bot: false }, select: { id: true } })).map((u) => u.id))
    const notes = new Set(rows.filter((r) => people.has(r.authorId) && r.flags & MessageFlags.IsVoiceMessage).map((r) => r.id))
    const spoken = new Map<string, string>()
    const said: Said[] = []
    const last = new Set<string>()
    for (const row of rows.toReversed()) {
      const at = row.timestamp.getTime()
      if (people.has(row.authorId)) continue
      const [, name, words] = WRITTEN_OUT.exec(row.content) ?? []
      if (name === undefined || at < since.getTime()) continue
      // A voice note's words: the bot writes them out as its reply.
      const heard = row.messageReference && (JSON.parse(row.messageReference) as { message_id?: string }).message_id
      if (heard && notes.has(heard)) spoken.set(heard, `${spoken.get(heard) ?? ''} ${words!.replace(/^-# /gm, '')}`)
      else said.push({ echo: name, at })
    }
    for (const row of rows) {
      if (!people.has(row.authorId)) continue
      const { authorId: userId } = row, written = row.timestamp.getTime(), changed = row.editedTimestamp?.getTime() ?? 0
      if (written >= since.getTime()) {
        const mine = !last.has(userId) && (row.type === MessageType.Default || row.type === MessageType.Reply)
        if (mine) last.add(userId)
        said.push({ userId, words: `${ownWords(row.content)} ${spoken.get(row.id) ?? ''}`, at: written, ...(mine && { last: true }) })
      }
      // Changed later: somebody was at it then. As pointing it counts from when it was written.
      if (changed > written) said.push({ userId, words: '', at: changed })
    }
    for (const [userId, at] of this.used.get(chat.id) ?? []) if (at >= since.getTime()) said.push({ userId, words: '', at })
    for (const [userId, at] of this.stood.get(chat.id) ?? []) if (at >= since.getTime()) said.push({ userId, words: '', at, behind: true, via: this.via.get(`${chat.id} ${userId}`) })
    return said.sort((a, b) => b.at - a.at)
  }

  // --- what one agent sends to another (questions.ts)

  /** S asks L. The answer comes into S: who reads there may read L. The question is an order to L's agent: who writes in S may
   * give it orders. And L shows it: when somebody reads L who may not read S, the agent of S hears first who, and sends again. */
  async mayAsk(machine: string, from: string, to: string, itself = false): Promise<{ from: Channel; to: Channel }> {
    const target = await this.channel(to), asking = await this.asking(machine, from)
    if (!target) return refused(others(asking))
    await this.ordered(asking, target, itself)
    return { from: asking.chat, to: target }
  }

  /** `itself`: a bot sends it, so no agent hears a no. */
  private async ordered(asking: Asking, target: Channel, itself: boolean) {
    const how = (await this.may(asking, target)) && (await this.may(asking, target, 'drive'))
    if (!how) return refused(others(asking))
    if (how === 'pointed') return
    const there = await this.readThere(asking, target), key = `${asking.chat.id} ${target.id}`, told = this.toldReaders.get(key)
    if (!there.length || (told && told.at > Date.now() - DAY_MS && there.every((one) => told.readers.includes(one.id)))) return
    if (!itself) this.toldReaders.set(key, { readers: there.map((one) => one.id), at: Date.now() })
    throw new HttpError(409, READ_THERE(there.map((one) => one.name).join(', ')))
  }

  /** L answers S, which asked there in the last week: it may as long as S may read L. Three times for one message, as
   * whoever gives orders in L may have none to give in S; and an answer is no asking, else the two could go on for ever. */
  async mayAnswer(machine: string, from: string, to: string): Promise<{ from: Channel; to: Channel } | null> {
    const [chat, target] = await Promise.all([this.channel(from), this.channel(to)])
    if (!chat || !target || !(await this.answers(chat, target))) return null
    return { from: await this.worksIn(machine, from), to: target }
  }

  private async answers(chat: Channel, target: Channel, within = false) {
    const wrote = Math.max(0, ...(await this.sent(target.id, chat.id, Date.now() - LONGEST_MS, within)).filter((one) => one.asked).map((one) => one.at))
    if (!wrote || (await this.sent(chat.id, target.id, wrote, within)).length >= 3) return false
    return Boolean(await this.may({ ...(await this.look(target, wrote - DAY_MS)), within }, chat))
  }

  // When the agent of one chat wrote in the other. What did not come by this hub (`--host`) only its message there says;
  // `within` one computer the bot writes each of them out as well, and that is not a second one.
  private async sent(by: string, chat: string, since: number, within = false): Promise<Array<{ at: number; asked: boolean }>> {
    const messages = within ? [] : await this.prisma.message.findMany({
      where: { channelId: chat, authorId: this.hub.options.config.botUserId, timestamp: { gte: new Date(since) }, extra: { contains: `"thread":"${by}"` }, NOT: { embeds: { contains: RELAY_FOOTER } } }, select: { timestamp: true },
    })
    const { rows } = await this.hub.store.db.execute({ sql: 'SELECT at, asked FROM thread_sends WHERE by = ? AND chat = ? AND at >= ?', args: [by, chat, since] })
    return [...messages.map((m) => ({ at: m.timestamp.getTime(), asked: true })), ...rows.map((r) => ({ at: Number(r['at']), asked: Boolean(r['asked']) }))]
  }

  /** The agent of one chat writes in the other now: `asked`, or as an answer. */
  async wrote(by: string, chat: string, asked: boolean) {
    await this.hub.store.db.execute({ sql: 'INSERT INTO thread_sends (by, chat, at, asked) VALUES (?, ?, ?, ?)', args: [by, chat, Date.now(), asked ? 1 : 0] })
  }

  /** Of these threads the ones that began with a question to another, and ended soon after: which one that was. */
  private async errands(threads: Channel[]): Promise<Map<string, string>> {
    const born = (id: string) => snowflakeDate(id).getTime(), short = new Set(threads.filter((t) => !t.lastMessageId || born(t.lastMessageId) - born(t.id) < ERRAND_LASTS_MS).map((t) => t.id))
    const { rows } = await this.hub.store.db.execute('SELECT by, chat, min(at) AS at FROM thread_sends WHERE asked = 1 GROUP BY by')
    return new Map(rows.flatMap((r) => (short.has(String(r['by'])) && Number(r['at']) - born(String(r['by'])) < ERRAND_MS ? [[String(r['by']), String(r['chat'])] as const] : [])))
  }

  /** Both chats are this computer's own, so its bot writes there itself: whether its agent may, by the same two rules. Not
   * asked of a chat this hub does not have, nor inside a computer the owner does not trust in full. */
  async mayWrite(machine: string, from: string, to: string, itself = false): Promise<void> {
    if (machineTrust(this.hub.options.config, machine) !== 'full') return
    const [chat, target] = await Promise.all([this.channel(from), this.channel(to)])
    if (!chat?.guildId || !target?.guildId || chat.id === target.id) return
    if (!(await this.hub.machineInGuild(machine, chat.guildId))) return refused()
    const answers = await this.answers(chat, target, true)
    if (!answers) await this.ordered({ ...(await this.look(chat)), within: true }, target, itself)
    await this.standBehind(chat.id, target.id)
    await this.wrote(chat.id, target.id, !answers)
  }

  /** Who reads the target and may not read the asking chat; none when somebody who gives orders there named it. */
  private async readThere(asking: Asking, target: Channel): Promise<Array<{ id: string; name: string }>> {
    if (target.id === asking.chat.id) return []
    const { readers, elsewhere } = await this.look(target)
    const reads = await Promise.all(readers.map((userId) => this.canRead(userId, asking.chat.id)))
    const ids = readers.filter((_, i) => !reads[i])
    if ((!ids.length && !elsewhere) || (await this.pointed(asking, target, 'drive'))) return []
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, globalName: true }, orderBy: { id: 'asc' } })
    return [...users.map((u) => ({ id: u.id, name: `"${(u.globalName ?? u.username).replace(/[\s"]+/g, ' ').slice(0, 40)}"` })), ...(elsewhere ? [{ id: 'elsewhere', name: 'whoever is in its Discord channel' }] : [])]
  }

  /** Whether everybody who reads `to` may read `from`, a chat of this computer: its bot brings words from there that no agent
   * chose for them. Like `mayWrite`, nothing is said against a chat this hub does not have. */
  async shown(machine: string, from: string, to: string): Promise<boolean> {
    const [chat, target] = await Promise.all([this.channel(from), this.channel(to)])
    if (!chat?.guildId || !target?.guildId || chat.id === target.id) return true
    if (!(await this.hub.machineInGuild(machine, chat.guildId))) return refused()
    const { readers, elsewhere } = await this.look(target)
    return !elsewhere && (await Promise.all(readers.map((userId) => this.canRead(userId, chat.id)))).every(Boolean)
  }

  /** What is laid down in `to` comes from `from`: whoever wrote there counts here as having written. */
  async standBehind(from: string, to: string) {
    const chat = await this.channel(from)
    if (!chat) return
    const at = Date.now(), { readers, said } = await this.look(chat)
    const names = await this.names(readers)
    // By where he wrote. What he wrote in `to` itself only comes back to it.
    const users = new Map<string, Set<string>>()
    for (const one of await said()) {
      const via = 'behind' in one && one.behind ? (one.via ?? '') : chat.id
      if (via === to) continue
      const called = 'echo' in one ? (names.get(plain(one.echo)) ?? []) : [one.userId]
      for (const user of called.length || !('echo' in one) ? called : NOBODY.has(plain(one.echo)) ? [] : [`${NAMELESS}${plain(one.echo)}`]) users.set(user, (users.get(user) ?? new Set()).add(via))
    }
    for (const [user, places] of users) {
      const before = this.stood.get(to)?.has(user) ? (this.via.get(`${to} ${user}`) ?? '') : null
      const [first] = places, via = places.size === 1 && (before === null || before === first) ? first! : ''
      await this.hub.store.db.execute({ sql: 'INSERT INTO thread_behind (channel, user, at, via) VALUES (?, ?, ?, ?) ON CONFLICT (channel, user) DO UPDATE SET at = max(at, excluded.at), via = excluded.via', args: [to, user, at, via] })
      keep(this.stood, to, user, at)
      this.via.set(`${to} ${user}`, via)
    }
  }

  /** When a person who may read this chat last wrote in it; 0: not in the last week. */
  async lastPerson(id: string): Promise<number> {
    const chat = await this.channel(id)
    if (!chat) return 0
    const { readers, said } = await this.look(chat, Date.now() - LONGEST_MS), names = await this.names(readers)
    // The newest first.
    for (const one of await said()) {
      if ('behind' in one) continue
      const reads = await Promise.all(('echo' in one ? (names.get(plain(one.echo)) ?? []) : [one.userId]).map((userId) => this.canRead(userId, chat.id)))
      if (reads.length && reads.every(Boolean)) return one.at
    }
    return 0
  }

  // --- the answers

  private about(thread: Channel, project: string | null, shared: boolean) {
    const summary = this.hub.sessions.summaryOf(thread.id)
    const machine = summary?.machine ?? null
    const state = summary?.state === 'busy' ? 'working' : summary?.state === 'waiting' ? 'waiting' : 'idle'
    return { ...(covered({ name: thread.name ?? '', project }) ?? {}), id: thread.id, computer: machine, state, ...(machine && !this.hub.inbox.online(machine) && { offline: true }), ...(shared && { shared: true }) }
  }

  private async projectOf(thread: Channel) {
    return thread.parentId ? ((await this.prisma.channel.findUnique({ where: { id: thread.parentId }, select: { name: true } }))?.name ?? null) : null
  }

  private async chat(machine: string, from: string | null, id: string, page: { before: string | null; limit: number }) {
    if (this.hub.passes.carries(id)) return (await this.hub.passes.read(await this.worksIn(machine, from), id, page)) ?? refused()
    const target = await this.toRead(id), asking = await this.asking(machine, from)
    if (!(await this.may(asking, target))) return refused(others(asking))
    const { rows, more } = page.limit ? await this.page(target!, page) : { rows: [], more: false }
    const messages = await this.written(rows)
    const project = await this.projectOf(target!)
    // Asked again: rights, or the message that pointed, can be gone since.
    const now = await this.toRead(id)
    const again = await this.asking(machine, from), how = await this.may(again, now)
    if (!how) return refused(others(again))
    // Its agent may be read here, and not be asked: said with the reading, or it is told only once it has tried.
    const unasked = !(await this.may(again, now, 'drive'))
    return { thread: { ...this.about(now!, project, how === 'pointed'), ...(unasked && { unasked: true }) }, messages, more }
  }

  /** The chat an agent works in, or the no for everybody. */
  async worksIn(machine: string, from: string | null) {
    return (await this.asking(machine, from)).chat
  }

  /** A page of a thread for whoever has a pass to it (passes.ts, which decides that he may). `from`: nothing from before.
   *  `without`: nothing from these times either. */
  async passed(id: string, { before, limit, from, without }: { before: string | null; limit: number; from: number | null; without: Span[] }) {
    const thread = await this.channel(id)
    if (!thread) return { messages: [], more: false }
    const { rows, more } = await this.page(thread, { before, limit, without })
    const since = rows.filter((row) => from === null || row.timestamp.getTime() >= from)
    return { messages: await this.written(since, true), more: more && since.length === rows.length }
  }

  private async written(rows: Row[], outside = false) {
    const authors = new Map((await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.authorId))] } } })).map((u) => [u.id, u]))
    return rows.flatMap((row) => {
      const author = row.flags & MessageFlags.Ephemeral ? null : authors.get(row.authorId)
      return author ? (given(messageToAPI(row, author), outside) ?? []) : []
    })
  }

  // Oldest first. A thread's start is the message it was made from, as in the app.
  private async page(thread: Channel, { before, limit, without = [] }: { before: string | null; limit: number; without?: Span[] }): Promise<{ rows: Row[]; more: boolean }> {
    const at = before && ((await this.prisma.message.findFirst({ where: { id: before, channelId: thread.id }, select: { timestamp: true } }))?.timestamp ?? snowflakeDate(before))
    const carrier = await this.hub.boards.carrierOf(thread.id)
    const found = await this.prisma.message.findMany({
      where: { channelId: thread.id, type: { in: SAID }, AND: [...without.map(({ since, until }) => ({ NOT: { timestamp: { gte: new Date(since), ...(until !== null && { lte: new Date(until) }) } } })), ...(carrier ? [{ id: { not: carrier } }] : []), ...(before && at ? [{ timestamp: { lte: at }, NOT: { timestamp: at, id: { gte: before } } }] : [])] },
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: limit + 1,
    })
    const rows = found.slice(0, limit)
    let size = 0
    const fits = rows.findIndex((row, i) => (size += row.content.length + row.embeds.length + row.components.length) > MOST_TEXT && i > 0)
    if (fits > 0) return { rows: rows.slice(0, fits).reverse(), more: true }
    if (found.length > limit) return { rows: rows.reverse(), more: true }
    const starter = thread.starterMessageId === before ? null : await this.hub.api.starterOf(thread)
    return { rows: [...(starter && !rows.some((r) => r.id === starter.id) ? [starter] : []), ...rows.reverse()], more: false }
  }

  // By its name, as he says it. In a chat others read: only what all of them may see, and what he named there himself.
  private async find(machine: string, from: string | null, words: string) {
    const asking = await this.asking(machine, from)
    const { chat, readers, elsewhere, said } = asking
    const apart = await this.apart()
    const threads = (await this.hub.twin.channels.all()).filter((c) => THREAD_TYPES.has(c.type) && c.id !== chat.id && c.guildId && this.hub.guildIds.has(c.guildId) && !apart.has(c.guildId))
    const views = await Promise.all(readers.map(async (userId) => (this.hub.guests.is(userId) ? new Set<string>() : this.hub.access.listedChannels(userId))))
    const channels = new Map((await this.prisma.channel.findMany({ where: { id: { in: [...new Set(threads.flatMap((t) => t.parentId ?? []))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]))
    const home = chat.parentId
    const project = (parent: string | null) => (parent ? (channels.get(parent) ?? null) : null)
    const errands = await this.errands(threads)
    const candidates = threads.filter((t) => readers.length > 0 && !elsewhere && views.every((ids) => ids.has(t.id))).map((t) => {
      const { role_line, title_history } = this.hub.threadNames.fields(t.id, Boolean(t.archived))
      return {
        id: t.id, name: t.name ?? '', before: title_history.map((h) => h.name), beside: [project(t.parentId), role_line, this.hub.sessions.summaryOf(t.id)?.machine ?? null].filter((x) => x !== null), archived: Boolean(t.archived), errand: errands.has(t.id),
        home: t.parentId !== null && t.parentId === home, last: t.lastMessageId ? snowflakeDate(t.lastMessageId).getTime() : 0,
      }
    })
    const looked = searched(words)
    const { found: counts, sizes } = await this.hub.search.counted(looked.map((one) => one.match), new Set(candidates.map((c) => c.id)), Date.now() - WORK_DAYS * DAY_MS)
    const found = bestMatches(words, candidates, { said: looked.map((one, i) => ({ ...one, in: counts[i]! })), sizes })
    const rows = [], had = new Set<string>(), alive = new Map<string, number>()
    for (const { id, sure } of found) {
      const thread = await this.channel(id)
      // One that went on in another channel is that one, and found by its own name already.
      if (!thread || had.has(thread.id) || (await this.may(asking, thread)) !== 'all') continue
      had.add(thread.id)
      // The last that somebody said: under an answer stand small lines of the bot (`-# `).
      const page = (await this.page(thread, { before: null, limit: 20 })).rows
      alive.set(thread.id, page.at(-1)?.timestamp.getTime() ?? 0)
      const last = page.map((row) => ({ at: row.timestamp, text: messageWords(row) })).findLast(({ text }) => text.trim() && !text.startsWith('-# '))
      const unasked = !(await this.may(asking, thread, 'drive')), read_by = unasked ? [] : await this.readThere(asking, thread)
      rows.push({ ...this.about(thread, project(thread.parentId), false), sure, ...(unasked && { unasked: true }), ...(read_by.length > 0 && { read_by: read_by.map((one) => one.name) }), ...(last && { last: { at: last.at.toISOString(), text: String(covered({ text: last.text.slice(0, 2000) })?.['text'] ?? '').slice(0, 200) } }) })
    }
    // A chat he began only to have another asked is called after it: where both fit, he means the other.
    for (const row of rows.filter((one) => one.sure)) {
      if (rows.find((one) => one.id === errands.get(row.id))?.sure) row.sure = false
    }
    // Of namesakes he means the one that is alive.
    const newest = Math.max(...rows.filter((row) => row.sure).map((row) => alive.get(row.id)!))
    for (const row of rows) if (newest - alive.get(row.id)! > SILENT_MS) row.sure = false
    // What somebody named there himself: its number and name, as that is what he said.
    for (const one of others(asking) ? await said() : []) {
      const id = 'last' in one && one.last ? await this.namedBy(one) : null
      if (!id || rows.some((row) => row.id === id)) continue
      const thread = await this.channel(id)
      if (thread && (await this.may(asking, thread)) === 'pointed') rows.unshift({ id, ...covered({ name: thread.name ?? '' }), shared: true, sure: true } as never)
    }
    return { threads: rows, ...(others(asking) && { limited: true }) }
  }
}

// Written out field by field, so what is added to a message later is not in it either. Keys are covered, and a link to a
// file opens to nobody by itself (guests.ts).
// `outside`: for another Vocorum. The numbers behind buttons and what only a program reads (a footer) stay here.
function given(message: ReturnType<typeof messageToAPI>, outside = false) {
  const { id, timestamp, author, content, embeds, components, attachments } = message, friend = (author as { writer?: Writer }).writer?.friend
  return covered({
    id, timestamp, content,
    // A friend's agent stands under this hub's bot: an agent that reads the thread is told whose words these are.
    author: { username: author.username, global_name: friend ? `${friend.name}’s agent (a friend’s, on another Vocorum)` : (author.global_name ?? null), bot: author.bot ?? false },
    embeds: (embeds ?? []).map((e) => ({ title: e.title, description: e.description, ...(!outside && { footer: e.footer && { text: e.footer.text } }) })),
    components: outside ? drawn((components ?? []) as Parameters<typeof drawn>[0], false, () => '') : (components ?? []),
    attachments: (attachments ?? []).map((a) => ({ filename: a.filename })),
  })
}
