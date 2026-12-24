// An agent on one of the owner's computers reads a thread of another, or finds it by its name (docs/thread-reading.md).
// Each computer's bot is only in its own servers, so the hub hands over the chat. Reads only.
//
//   agent ─▶ GET /hub/threads/<id>/chat?from=<the thread it works in>&before=&limit=   (limit=0: no messages)
//         ─▶ GET /hub/threads/find?q=<words>&from=<the thread it works in>
//
// What an agent reads can end up in the chat it works in. So the question is never what the computer may see, but who
// reads that chat: `may` is the one place that says yes. Every no is the same answer, as for a wrong number.

import type http from 'node:http'
import { InteractionType, MessageFlags, MessageType } from 'discord-api-types/v10'
import { messageToAPI } from 'discord-digital-twin/src/serializers'
import { snowflakeDate } from 'discord-digital-twin/src/snowflake'
import { P, THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { covered } from './guests.ts'
import type { Hub } from './hub.ts'
import { machineTrust } from './machine-trust.ts'
import { bestMatches, namedIn, plain } from './thread-find.ts'

/** In a bot's hello, and in `features` of its computer in the app's `machines`. */
export const READS_THREADS_FEATURE = 'reads-threads'

// Said for every no, by who reads the asking chat alone: what the thread is, or whether it is, is not told by the words.
const NO = 'Not found, or not readable from this chat.'
const NO_SHARED = 'Not found, or not everybody here may see it. The user can point at it here with # or its link (again, if others wrote since), or ask in a thread of his own.'
const SAID = [MessageType.Default, MessageType.Reply, MessageType.ChatInputCommand, MessageType.ContextMenuCommand]
// A prompt a bot writes out in the chat, for whoever gave it (Kimaki's queue.ts echoLine): `-# » **name:** words`.
const WRITTEN_OUT = /^-# » \*\*(.{1,100}?):\*\*\s?([\s\S]*)$/
// The names among them that are nobody's: another agent's or a routine's send, Kimaki itself, its computer's own terminal.
const NOBODY = new Set(['cli', 'kimaki', 'user'])
const DAY_MS = 24 * 60 * 60_000
const MOST_MESSAGES = 100
// What one answer holds at most, in characters of what was written: the newest first kept.
const MOST_TEXT = 400_000
const ID = /^\d{1,20}$/

type Channel = NonNullable<Awaited<ReturnType<Hub['twin']['prisma']['channel']['findUnique']>>>
type Row = Awaited<ReturnType<Hub['twin']['prisma']['message']['findMany']>>[number]
// What came into the asking chat. `words`: a person's own, without what he quotes; none for a press or a command. `last`: his
// newest message. `echo`: the bot wrote it out for whoever has this name, who is not known further.
type Said = { userId: string; words: string; at: number; last?: boolean } | { echo: string; at: number }
type Asking = { chat: Channel; readers: string[]; elsewhere: boolean; said: () => Promise<Said[]> }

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

export class ThreadReading {
  // Who wrote, pressed or used a command in a chat, and when last: a press stands in no message, and a message he deleted
  // again is still what the agent went to work on.
  private used = new Map<string, Map<string, number>>()

  constructor(private readonly hub: Hub) {}

  async start() {
    const { db } = this.hub.store
    await db.execute('CREATE TABLE IF NOT EXISTS thread_uses (channel TEXT NOT NULL, user TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, user))')
    await db.execute({ sql: 'DELETE FROM thread_uses WHERE at < ?', args: [Date.now() - DAY_MS] })
    this.used.clear()
    for (const r of (await db.execute('SELECT channel, user, at FROM thread_uses')).rows) this.uses(String(r['channel']), String(r['user']), Number(r['at']))
    this.hub.twin.observeDispatches((event, data: any) => {
      const wrote = event === 'MESSAGE_CREATE' && !data.author?.bot
      if (!wrote && (event !== 'INTERACTION_CREATE' || data.type === InteractionType.ApplicationCommandAutocomplete)) return
      const user = wrote ? data.author?.id : (data.member?.user?.id ?? data.user?.id), at = wrote ? Date.parse(data.timestamp) : Date.now()
      if (!user || !data.channel_id || !(at >= Date.now() - DAY_MS)) return
      this.uses(data.channel_id, user, at)
      void db.execute({ sql: 'INSERT INTO thread_uses (channel, user, at) VALUES (?, ?, ?) ON CONFLICT (channel, user) DO UPDATE SET at = max(at, excluded.at)', args: [data.channel_id, user, at] }).catch((error) => console.error('[thread-reading]', error))
    })
  }

  private uses(channel: string, user: string, at: number) {
    const users = this.used.get(channel) ?? new Map<string, number>()
    this.used.set(channel, users.set(user, Math.max(at, users.get(user) ?? 0)))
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

  // --- who asks, and what may be read there

  // The chat the agent works in, which must be one of its computer's own.
  private async asking(machine: string, from: string | null): Promise<Asking> {
    if (!from || machineTrust(this.hub.options.config, machine) === 'semi') return refused()
    const chat = await this.channel(from)
    if (!chat?.guildId || !(await this.hub.machineInGuild(machine, chat.guildId)) || (await this.apart()).has(chat.guildId)) return refused()
    if ((await this.hub.inbox.machineIn(chat.id)).machine?.toLowerCase() !== machine.toLowerCase()) return refused()
    let said: Promise<Said[]> | undefined
    return { chat, readers: await this.readers(chat), elsewhere: await this.elsewhere(chat), said: () => (said ??= this.said(chat)) }
  }

  // The servers of the computers the owner does not trust in full: nothing of theirs is read from outside either.
  private async apart() {
    const { config } = this.hub.options
    return new Set([...(await this.hub.store.botGuilds())].flatMap(([machine, guilds]) => (machineTrust(config, machine) === 'semi' ? guilds : [])))
  }

  /** The people who can open this chat. */
  private async readers({ id, guildId }: Pick<Channel, 'id' | 'guildId'>) {
    const members = await this.prisma.guildMember.findMany({ where: { guildId: guildId!, user: { bot: false } }, select: { userId: true } })
    const people = [...new Set([...members.map((m) => m.userId), ...this.hub.guests.all()])]
    const open = await Promise.all(people.map((userId) => this.hub.access.can(userId, id, 0n)))
    return people.filter((_, i) => open[i])
  }

  // Shown on Discord in a channel this hub does not have, so who reads it there is not known here. (One it has keeps its
  // number, and its server's members are members here.)
  private async elsewhere({ id, parentId }: Channel) {
    const channel = parentId ?? id
    const beside = (await this.hub.twin.channels.all()).filter((c) => c.id === id || c.parentId === channel).map((c) => c.id)
    const { rows } = await this.hub.store.db.execute({ sql: 'SELECT 1 FROM thread_copies WHERE thread IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM mirrored_channels WHERE channel_id = ?) LIMIT 1', args: [JSON.stringify(beside), channel] })
    return rows.length > 0 && (await this.hub.discordCopy.copies(id, parentId))
  }

  // A guest reads only what was shared with him, and that can be a part of a thread: never enough.
  private async canRead(userId: string, thread: string) {
    return !this.hub.guests.is(userId) && this.hub.access.can(userId, thread, P.READ_MESSAGE_HISTORY)
  }

  /** 'all': everybody who reads the chat may read the thread. 'pointed': somebody who may read it named it there, and nobody
   * who may not has written there since. */
  private async may({ chat, readers, elsewhere, said }: Asking, target: Channel | null): Promise<'all' | 'pointed' | null> {
    if (!target?.guildId || !THREAD_TYPES.has(target.type) || !this.hub.guildIds.has(target.guildId) || (await this.apart()).has(target.guildId)) return null
    if (target.id === chat.id) return 'all'
    const able = new Map(await Promise.all(readers.map(async (userId) => [userId, await this.canRead(userId, target.id)] as const)))
    if (!elsewhere && able.size && [...able.values()].every(Boolean)) return 'all'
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
      if (!(able.get(one.userId) ?? (await this.canRead(one.userId, target.id)))) return null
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

  // The newest first, of the last day. A bot's messages are no person's, but for what it writes out for one.
  private async said(chat: Channel): Promise<Said[]> {
    const since = new Date(Date.now() - DAY_MS)
    const rows = await this.prisma.message.findMany({ where: { channelId: chat.id, OR: [{ timestamp: { gte: since } }, { editedTimestamp: { gte: since } }] }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }] })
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
    return said.sort((a, b) => b.at - a.at)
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
    const target = await this.channel(id), asking = await this.asking(machine, from)
    if (!(await this.may(asking, target))) return refused(others(asking))
    const { rows, more } = page.limit ? await this.page(target!, page) : { rows: [], more: false }
    const authors = new Map((await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.authorId))] } } })).map((u) => [u.id, u]))
    const messages = rows.flatMap((row) => {
      const author = row.flags & MessageFlags.Ephemeral ? null : authors.get(row.authorId)
      return author ? (given(messageToAPI(row, author)) ?? []) : []
    })
    const project = await this.projectOf(target!)
    // Asked again: rights, or the message that pointed, can be gone since.
    const now = await this.channel(id)
    const again = await this.asking(machine, from), how = await this.may(again, now)
    if (!how) return refused(others(again))
    return { thread: this.about(now!, project, how === 'pointed'), messages, more }
  }

  // Oldest first. A thread's start is the message it was made from, as in the app.
  private async page(thread: Channel, { before, limit }: { before: string | null; limit: number }): Promise<{ rows: Row[]; more: boolean }> {
    const at = before && ((await this.prisma.message.findFirst({ where: { id: before, channelId: thread.id }, select: { timestamp: true } }))?.timestamp ?? snowflakeDate(before))
    const carrier = await this.hub.boards.carrierOf(thread.id)
    const found = await this.prisma.message.findMany({
      where: { channelId: thread.id, type: { in: SAID }, AND: [...(carrier ? [{ id: { not: carrier } }] : []), ...(before && at ? [{ timestamp: { lte: at }, NOT: { timestamp: at, id: { gte: before } } }] : [])] },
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
    const project = (parent: string | null) => (parent ? (channels.get(parent) ?? null) : null)
    const found = bestMatches(words, threads.filter((t) => readers.length > 0 && !elsewhere && views.every((ids) => ids.has(t.id))).map((t) => {
      const { role_line, title_history } = this.hub.threadNames.fields(t.id, Boolean(t.archived))
      return { id: t.id, name: t.name ?? '', before: title_history.map((h) => h.name), beside: [project(t.parentId), role_line, this.hub.sessions.summaryOf(t.id)?.machine ?? null].filter((x) => x !== null), archived: Boolean(t.archived) }
    }))
    const rows = []
    for (const { id, sure } of found) {
      const thread = await this.channel(id)
      if (!thread || (await this.may(asking, thread)) !== 'all') continue
      // The last that somebody said: under an answer stand small lines of the bot (`-# `).
      const last = (await this.page(thread, { before: null, limit: 20 })).rows.findLast((row) => row.content.trim() && !row.content.startsWith('-# '))
      rows.push({ ...this.about(thread, project(thread.parentId), false), sure, ...(last && { last: { at: last.timestamp.toISOString(), text: String(covered({ text: last.content.slice(0, 2000) })?.['text'] ?? '').slice(0, 200) } }) })
    }
    // What somebody named there himself: its number and name, as that is what he said.
    for (const one of others(asking) ? await said() : []) {
      const id = 'last' in one && one.last ? await this.namedBy(one) : null
      if (!id || rows.some((row) => row.id === id)) continue
      const thread = await this.channel(id)
      if (thread && (await this.may(asking, thread)) === 'pointed') rows.unshift({ id, ...covered({ name: thread.name ?? '' }), shared: true, sure: true } as never)
    }
    return { threads: rows }
  }
}

// Written out field by field, so what is added to a message later is not in it either. Keys are covered, and a link to a
// file opens to nobody by itself (guests.ts).
function given(message: ReturnType<typeof messageToAPI>) {
  const { id, timestamp, author, content, embeds, components, attachments } = message
  return covered({
    id, timestamp, content,
    author: { username: author.username, global_name: author.global_name ?? null, bot: author.bot ?? false },
    embeds: (embeds ?? []).map((e) => ({ title: e.title, description: e.description, footer: e.footer && { text: e.footer.text } })),
    components: components ?? [],
    attachments: (attachments ?? []).map((a) => ({ filename: a.filename })),
  })
}
