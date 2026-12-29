// Mirroring real Discord into the hub, so the same channels and threads can be
// used from both. A machine's Kimaki, connected to Discord and to the hub,
// copies what it sees on Discord here with the Discord ids (guilds, channels,
// threads, messages). Mirrored messages reach people's devices, search and the
// inbox, but never bots on the hub gateway, so no prompt runs twice. A message
// typed in the hub goes to the machine's Kimaki over the gateway; it posts an
// echo on Discord and mirrors that back with `echo_of`, which links the two
// instead of showing it twice. The archive import uses the same code.

import type http from 'node:http'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { MessageType } from 'discord-api-types/v10'
import { generateSnowflake } from 'discord-digital-twin/src'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import { THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { aliasKey, machineTrust } from './machine-trust.ts'
import { discordAliases, hubUserOfDiscord } from './config.ts'
import { match, readBody, readJson } from './http.ts'
import { isVoice, projectVoice, storedVoiceFile, type MirrorFile, type MirrorVoiceNote } from './mirror-voice.ts'
import { asSent, componentFiles, hasCopy, isDiscordCdn, pointAtCopies, sentId, withComponentFiles } from './mirror-files.ts'
import { fillMirroredWaveforms } from './voice-waveforms.ts'
import type { Hub } from './hub.ts'


type DiscordUser = { id: string; username?: string; global_name?: string | null; avatar?: string | null; bot?: boolean }
type DiscordAttachment = MirrorFile
export type DiscordMessage = {
  id: string
  channel_id: string
  author: DiscordUser
  content?: string
  timestamp?: string
  edited_timestamp?: string | null
  type?: number
  flags?: number
  voice_note?: MirrorVoiceNote
  embeds?: unknown[]
  components?: unknown[]
  attachments?: DiscordAttachment[]
  mentions?: DiscordUser[]
  mention_everyone?: boolean
  pinned?: boolean
  message_reference?: { message_id?: string; channel_id?: string; guild_id?: string } | null
  echo_of?: string
  [field: string]: unknown
}

// Discord message fields the hub keeps as they are (forwards, polls, stickers,
// calls, who used which command).
const PASSTHROUGH = ['message_snapshots', 'poll', 'sticker_items', 'call', 'interaction_metadata', 'interaction', 'activity', 'application_id', 'webhook_id']
// Incoming attachments, with the hub's copy kept where one exists.
function keepCopies(stored: string, incoming: string) {
  const copies = new Map((JSON.parse(stored) as DiscordAttachment[]).filter((a) => a.missing || hasCopy(a)).map((a) => [sentId(a), a]))
  return JSON.stringify((JSON.parse(incoming) as DiscordAttachment[]).map((a) => copies.get(a.id) ?? a))
}

// A restored file's mark without the copy: the size and type of the file that was lost.
function asLost(file: MirrorFile): MirrorFile {
  const { restored, ...rest } = file
  if (!restored) return file
  const was: MirrorFile = { ...rest, ...restored }
  for (const key of ['size', 'content_type'] as const) if (!(key in restored)) delete was[key]
  return was
}

// Discord only moves a message's edit time forward. A copy with an older edit time, or none, for a
// message the hub has edited (on Discord, or in the hub) is stale for the edit: what an edit changes
// (words, edit time, mentions, components) is not taken from it. The rest of it still is: a pin,
// flags, files or a link preview carry no edit time, and arrive this way after an edit made in the
// hub. A pin carries no time either, and a copy no fetch time: one fetched before an unpin can pin
// again (import pages are fetched current).
const staleEdit = (stored: Date | null | undefined, incoming: Date | null) => !!stored && (!incoming || incoming.getTime() < stored.getTime())
// A copy only ever updates its own copy: never a message in another channel (a DM, another
// server) and never one typed in the hub. The message a thread was started from has the thread's
// id: a session's first prompt was copied into its thread, and Discord lists it in the thread's
// parent channel. It is the same message, and its copy stays where the hub has it.
const ownCopy = (before: { channelId: string }, message: { id: string; channel_id: string }, origin: unknown) =>
  origin === 'discord' && (before.channelId === message.channel_id || before.channelId === message.id)
// A message as another computer sent it: every way in goes through here.
const received = (m: DiscordMessage): DiscordMessage => {
  const own = m.attachments ? { ...m, attachments: m.attachments.map(asSent) } : m
  if (!Array.isArray(m.message_snapshots)) return own
  return { ...own, message_snapshots: (m.message_snapshots as Array<{ message?: { attachments?: MirrorFile[] } } | null>).map((s) => (Array.isArray(s?.message?.attachments) ? { ...s, message: { ...s.message, attachments: s.message.attachments.map(asSent) } } : s)) }
}
const passthrough = (m: DiscordMessage) => Object.fromEntries(PASSTHROUGH.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => [k, m[k]]))
export type DiscordChannel = { id: string; guild_id?: string; type: number; name?: string | null; topic?: string | null; parent_id?: string | null; position?: number; owner_id?: string | null; last_message_id?: string | null; thread_metadata?: { archived?: boolean; locked?: boolean; auto_archive_duration?: number; archive_timestamp?: string | null }; available_tags?: unknown[]; applied_tags?: unknown[] }

type BotIdentity = { machine: string; discord_user_id: string; name: string }

export class Mirror {
  private pending = new Map<string, Promise<unknown>>()

  constructor(private readonly hub: Hub) {}

  private get prisma() {
    return this.hub.twin.prisma
  }

  // Discord ids of the owner map to the hub owner.
  private userId(discordId: string) {
    return hubUserOfDiscord(this.hub.options.config, discordId)
  }

  private rewriteMentions(text: string) {
    let out = text
    for (const id of this.hub.options.config.ownerDiscordIds ?? []) out = out.replace(new RegExp(`<@!?${id}>`, 'g'), `<@${this.hub.options.config.ownerUserId}>`)
    return out
  }

  // A file from Discord's CDN (only there: never an arbitrary URL), as a stream written straight
  // to disk whatever its size, or null when it is gone or unreachable. Replaceable in tests.
  download = async (url: string | undefined): Promise<Buffer | NodeJS.ReadableStream | null> => {
    if (!isDiscordCdn(url)) return null
    try {
      // Time to answer, not to finish: a large file takes as long as it takes.
      const answered = new AbortController()
      const timer = setTimeout(() => answered.abort(), 60_000)
      const res = await fetch(url!, { redirect: 'error', signal: answered.signal }).finally(() => clearTimeout(timer))
      if (!res.ok || !res.body) return null
      return Readable.fromWeb(res.body as import('node:stream/web').ReadableStream)
    } catch {
      return null
    }
  }

  private rewriteDeep<T>(value: T): T {
    if ((this.hub.options.config.ownerDiscordIds ?? []).length === 0) return value
    return JSON.parse(this.rewriteMentions(JSON.stringify(value))) as T
  }

  // Discord user ids that stand for a hub user (the owner's Discord accounts).
  aliases(): Record<string, string> {
    return Object.fromEntries(discordAliases(this.hub.options.config).map((a) => [a.discordId, a.hubId]))
  }

  // Older imports kept the owner's Discord id in embeds and components: rewrite those once.
  async rewriteStoredMentions() {
    let fixed = 0
    for (const id of this.hub.options.config.ownerDiscordIds ?? []) {
      for (;;) {
        const mention = [`<@${id}>`, `<@!${id}>`]
        const rows = await this.prisma.message.findMany({ where: { OR: mention.flatMap((m) => [{ embeds: { contains: m } }, { components: { contains: m } }]) }, take: 500 })
        const changed = rows.filter((r) => this.rewriteMentions(r.embeds) !== r.embeds || this.rewriteMentions(r.components) !== r.components)
        if (changed.length === 0) break
        for (const r of changed) {
          await this.prisma.message.update({ where: { id: r.id }, data: { embeds: this.rewriteMentions(r.embeds), components: this.rewriteMentions(r.components) } })
          this.hub.events.importedHistory(r.channelId)
        }
        await this.hub.search.writeMany(changed.map((r) => ({ ...r, embeds: this.rewriteMentions(r.embeds), components: this.rewriteMentions(r.components) })))
        fixed += changed.length
      }
    }
    return { fixed }
  }

  // --- guilds

  async guild(machine: string | null, id: string, name: string) {
    if (!/^\d{1,20}$/.test(id)) throw new HttpError(400, 'Bad guild id')
    const existing = this.hub.guilds.find((g) => g.id === id)
    // A machine mirrors only a server new to the hub (then its own) or one it is already in; the
    // owner names who else is in a server (vocorum bots guilds). A semi-trusted machine adds none.
    const inIt = machine !== null && Boolean(existing) && await this.hub.machineInGuild(machine, id)
    if (machine && !inIt && machineTrust(this.hub.options.config, machine) === 'semi') throw new HttpError(403, 'A semi-trusted machine is only in the servers the owner names for it')
    if (machine && existing && !inIt) throw new HttpError(403, 'That server is already on the hub and this machine is not in it: the owner adds it (vocorum bots guilds)')
    const memberships = machine ? await this.hub.guildsOf(machine) : [], joins = machine && !memberships.includes(id) ? { machine, guildIds: [...memberships, id] } : undefined
    if (!existing) await this.hub.store.addGuild(name, { id, fromDiscord: true, joins })
    else {
      if (name && existing.name !== name) await this.hub.store.renameGuild(id, name)
      if (joins) await this.hub.store.setBotGuilds(joins.machine, joins.guildIds)
    }
    await this.hub.reload()
    return this.hub.guilds.find((g) => g.id === id)
  }

  private async ownGuild(machine: string | null, guildId: string | null | undefined) {
    if (!guildId || !this.hub.guildIds.has(guildId)) throw new HttpError(404, 'Unknown guild: mirror it first')
    if (machine === null) return guildId
    if (!(await this.hub.machineInGuild(machine, guildId))) throw new HttpError(403, 'This machine has not joined that guild')
    return guildId
  }

  // --- channels

  async channel(machine: string | null, channel: DiscordChannel) {
    const copyOf = await this.copyOf(channel.id)
    if (copyOf) return { copy_of: copyOf }
    const checked = await this.checkedChannel(machine, channel)
    await this.fromDiscord([checked.id])
    return this.hub.twin.mirrorChannel(checked)
  }

  // Kept so the hub knows them for Discord's (a test fixture is never one: fixtures.ts).
  private async fromDiscord(ids: string[]) {
    if (ids.length) await this.hub.store.db.execute({ sql: 'INSERT OR IGNORE INTO mirrored_channels (channel_id) SELECT value FROM json_each(?)', args: [JSON.stringify(ids)] })
  }

  // The hub thread a Discord thread is the copy of, if it is one.
  async copyOf(id: string): Promise<string | null> {
    const row = (await this.hub.store.db.execute({ sql: 'SELECT thread FROM thread_copies WHERE copy = ?', args: [id] })).rows[0]
    return row ? String(row['thread']) : null
  }

  /** The Discord threads that show a hub thread. */
  async copiesOf(thread: string): Promise<string[]> {
    return (await this.hub.store.db.execute({ sql: 'SELECT copy FROM thread_copies WHERE thread = ?', args: [thread] })).rows.map((r) => String(r['copy']))
  }

  // Discord's "started a thread" row has the id of the thread it announces. The hub thread a copy shows has its own card, so
  // the row of a copy would be a second one that opens nothing. A copy that came in before its link was known stays, and so
  // does its row. The rows among these messages to leave out, each with the hub thread.
  private async copyNotices(messages: ReadonlyArray<{ id: string; type?: number }>): Promise<Map<string, string>> {
    const ids = messages.filter((m) => m.type === MessageType.ThreadCreated).map((m) => m.id)
    if (!ids.length) return new Map()
    const rows = (await this.hub.store.db.execute({ sql: 'SELECT copy, thread FROM thread_copies WHERE copy IN (SELECT value FROM json_each(?))', args: [JSON.stringify(ids)] })).rows
    const here = new Set((await this.prisma.channel.findMany({ where: { id: { in: rows.map((r) => String(r['copy'])) } }, select: { id: true } })).map((c) => c.id))
    return new Map(rows.map((r) => [String(r['copy']), String(r['thread'])] as const).filter(([copy]) => !here.has(copy)))
  }

  // PUT /hub/mirror/thread-copies {copies: [{copy, thread, server?}]}: the Discord threads that show the
  // machine's hub threads. Each hub thread must be a thread of the machine's servers; a copy the
  // hub already has must sit in the same channel, or have come from Discord in the same server.
  // `server`: the Discord server the copy is in, which decides who can read it (thread-reading.ts).
  // Of several, those refused are named in `refused` and the others count; one alone is answered with its status.
  private async threadCopies(machine: string, body: Record<string, unknown>) {
    const list = Array.isArray(body['copies']) ? body['copies'] : null
    if (!list || list.length > 1000) throw new HttpError(400, 'copies must be a list of up to 1000 {copy, thread}')
    const id = (value: unknown, name: string): string => {
      if (typeof value === 'string' && /^\d{1,20}$/.test(value)) return value
      throw new HttpError(400, `${name} must be a thread id`)
    }
    const pairs = list.map((p, i) => ({ copy: id((p as Record<string, unknown>)?.['copy'], `copies[${i}].copy`), thread: id((p as Record<string, unknown>)?.['thread'], `copies[${i}].thread`), server: (p as Record<string, unknown>)['server'] === undefined ? null : id((p as Record<string, unknown>)['server'], `copies[${i}].server`) }))
    let added = 0
    const refused: { copy: string; thread: string; message: string }[] = []
    const servers = new Map<string, string | null>()
    const link = async ({ copy, thread, server }: (typeof pairs)[number]) => {
      const hubThread = await this.prisma.channel.findUnique({ where: { id: thread }, select: { type: true, guildId: true, parentId: true } })
      if (!hubThread || !THREAD_TYPES.has(hubThread.type)) throw new HttpError(404, `Unknown hub thread ${thread}`)
      await this.ownGuild(machine, hubThread.guildId)
      const there = await this.prisma.channel.findUnique({ where: { id: copy }, select: { parentId: true, guildId: true } })
      // A thread that went on in another channel here still has its old place on Discord: what is said there now is said here.
      const moved = there?.guildId === hubThread.guildId && (await this.hub.store.isFromDiscord(copy))
      if (there && there.parentId !== hubThread.parentId && !moved) throw new HttpError(409, `Thread ${copy} is in another channel than ${thread}`)
      servers.set(copy, hubThread.guildId)
      const done = await this.hub.store.db.execute({ sql: 'INSERT INTO thread_copies (copy, thread, at) VALUES (?, ?, ?) ON CONFLICT(copy) DO NOTHING', args: [copy, thread, Date.now()] })
      added += done.rowsAffected
      if (server) await this.hub.store.db.execute({ sql: 'UPDATE thread_copies SET server = ? WHERE copy = ? AND thread = ? AND server IS NOT ?', args: [server, copy, thread, server] })
    }
    for (const pair of pairs) {
      if (pair.copy === pair.thread) continue
      await link(pair).catch((error: unknown) => {
        if (pairs.length === 1 || !(error instanceof HttpError)) throw error
        refused.push({ copy: pair.copy, thread: pair.thread, message: error.message })
      })
    }
    // The row on Discord can come in before the link. The machine names all its copies at every hello, so what is missed here goes then.
    // Only Discord's own row, in the server of the hub thread (its channel can be another one there): not one made here that has an echo there.
    const known = await this.prisma.message.findMany({ where: { id: { in: [...servers.keys()] }, type: MessageType.ThreadCreated }, select: { id: true, type: true, channel: { select: { guildId: true } } } })
    const notices = await this.copyNotices(known.filter((m) => m.channel.guildId === servers.get(m.id)))
    const from = await this.origins([...notices.keys()])
    for (const [id, origin] of from) if (notices.has(id) && 'origin' in origin) await this.withMessage(id, () => this.deleteMessage(machine, id))
    return { copies: pairs.length - refused.length, added, ...(refused.length && { refused }) }
  }

  private async checkedChannel(machine: string | null, channel: DiscordChannel) {
    if (!/^\d{1,20}$/.test(channel.id)) throw new HttpError(400, 'Bad channel id')
    let guildId = channel.guild_id
    if (!guildId && channel.parent_id) guildId = (await this.prisma.channel.findUnique({ where: { id: channel.parent_id } }))?.guildId ?? undefined
    await this.ownGuild(machine, guildId)
    const existing = await this.prisma.channel.findUnique({ where: { id: channel.id } })
    if (existing && existing.guildId !== guildId) throw new HttpError(409, 'That id belongs to another guild')
    // The app shows a thread where its channel is. One not on the hub yet may still come.
    const parent = channel.parent_id ? await this.prisma.channel.findUnique({ where: { id: channel.parent_id }, select: { guildId: true } }) : null
    if (parent && parent.guildId !== guildId) throw new HttpError(409, 'Its channel is in another guild')
    const meta = channel.thread_metadata
    const saidAt = typeof meta?.archive_timestamp === 'string' ? Date.parse(meta.archive_timestamp) : NaN
    // Closed or opened here later than there: that stands, or every import would open again what was closed here.
    const later = existing?.archiveTimestamp && saidAt < existing.archiveTimestamp.getTime() ? existing : null
    const archiveTime = later ? NaN : saidAt
    // What a later copy leaves out stays as the hub has it: a rename that says only the name must
    // not unarchive the thread, drop its topic or forget who started it.
    const said = (key: keyof DiscordChannel) => channel[key] !== undefined
    return {
      id: channel.id,
      guildId: guildId!,
      type: channel.type,
      name: said('name') || !existing ? (channel.name ?? null) : existing.name,
      topic: said('topic') || !existing ? (channel.topic ?? null) : existing.topic,
      parentId: said('parent_id') || !existing ? (channel.parent_id ?? null) : existing.parentId,
      position: channel.position ?? existing?.position ?? 0,
      ownerId: channel.owner_id ? this.userId(channel.owner_id) : (existing?.ownerId ?? null),
      archived: (later ? undefined : meta?.archived) ?? existing?.archived ?? false,
      locked: meta?.locked ?? existing?.locked ?? false,
      autoArchiveDuration: meta?.auto_archive_duration ?? existing?.autoArchiveDuration ?? 1440,
      ...(Number.isFinite(archiveTime) && { archiveTimestamp: new Date(archiveTime) }),
      availableTags: channel.available_tags,
      appliedTags: channel.applied_tags,
    }
  }

  // A voice channel made on the hub (Kimaki makes "Kimaki voice <machine>") and Discord's own
  // of the same name would show twice after an import: the hub's one stays. A Discord copy an
  // earlier import already brought is removed, unless someone has written in it since.
  private async withoutVoiceTwins(channels: DiscordChannel[]) {
    const listed = new Set(channels.map((c) => c.id))
    const keep: DiscordChannel[] = []
    for (const c of channels) {
      if (c.type !== 2 || !c.guild_id || !c.name) {
        keep.push(c)
        continue
      }
      const twin = await this.prisma.channel.findFirst({ where: { guildId: c.guild_id, type: 2, name: c.name, id: { notIn: [...listed] } }, select: { id: true } })
      if (!twin) {
        keep.push(c)
        continue
      }
      const copy = await this.prisma.channel.findUnique({ where: { id: c.id }, select: { id: true } })
      if (!copy) continue
      if ((await this.prisma.message.count({ where: { channelId: c.id } })) === 0) await this.hub.twin.simulateChannelDelete({ channelId: c.id })
      else keep.push(c)
    }
    return keep
  }

  // Who is asked after on Discord. With { gone }: those Discord says are not in the server (Unknown Member), taken out.
  private async people(guildId: string, req: http.IncomingMessage, machine: string | null = null) {
    const { gone } = await readJson<{ gone?: unknown }>(req)
    if (!Array.isArray(gone)) return { ids: await this.hub.community.people(guildId) }
    if (machine !== null && machineTrust(this.hub.options.config, machine) === 'semi') throw new HttpError(403, 'This machine changes nobody\'s place')
    return this.hub.community.gone(guildId, gone.filter((id): id is string => typeof id === 'string'))
  }

  async deleteChannel(machine: string | null, id: string) {
    const channel = await this.prisma.channel.findUnique({ where: { id } })
    if (!channel) return { deleted: id }
    await this.ownGuild(machine, channel.guildId)
    await this.hub.twin.simulateChannelDelete({ channelId: id })
    return { deleted: id }
  }

  // --- messages

  // A semi-trusted machine brings people the hub has not met. Their names are the hub's in every
  // server, so it changes none.
  private async user(guildId: string, author: DiscordUser, machine: string | null = null) {
    const id = this.userId(author.id)
    const known = machine !== null && machineTrust(this.hub.options.config, machine) === 'semi' && await this.prisma.user.findUnique({ where: { id }, select: { id: true } })
    if (id === author.id && !known) {
      const names = { username: author.username ?? 'unknown', globalName: author.global_name ?? null }
      const before = await this.prisma.user.findUnique({ where: { id }, select: { username: true, globalName: true } })
      await this.hub.twin.mirrorUser({ id, ...names, avatar: author.avatar ?? null, bot: author.bot ?? false })
      if (before?.username !== names.username || before.globalName !== names.globalName) this.hub.events.importedPeople(guildId)
    }
    if (!(await this.hub.community.hasLeft(guildId, id)) && (await this.hub.twin.mirrorMember({ guildId, userId: id }))) this.hub.events.importedPeople(guildId)
    return id
  }

  // files: attachment id -> bytes (multipart uploads). Without them the hub
  // downloads the file from Discord's CDN while its signed link still works.
  async message(machine: string | null, message: DiscordMessage, options: { files?: Map<string, Buffer>; quiet?: boolean } = {}) {
    const result = await this.putOne(machine, message, options)
    return 'linked' in result ? { linked: result.linked } : { id: message.id, created: 'change' in result && result.change === 'created' }
  }

  // Live delivery, a reconnect and an edit may arrive together for one source ID.
  // Read the last committed evidence for that ID before merging the next delivery.
  private putOne(machine: string | null, message: DiscordMessage, options: { files?: Map<string, Buffer>; quiet?: boolean }) {
    return this.withMessage(message.id, () => this.writeMessage(machine, received(message), options))
  }

  // One write at a time to a message: every writer of its attachments takes this (the mirror's own, and
  // voice-waveforms.ts), so none is lost to a read made before another's write.
  withMessage<T>(id: string, write: () => Promise<T>) {
    return this.serial(id, write)
  }

  private serial<T>(id: string, write: () => Promise<T>) {
    const job = (this.pending.get(id) ?? Promise.resolve()).then(write, write)
    this.pending.set(id, job)
    return job.finally(() => { if (this.pending.get(id) === job) this.pending.delete(id) })
  }

  private async writeMessage(machine: string | null, message: DiscordMessage, { files = new Map<string, Buffer>(), quiet = false }: { files?: Map<string, Buffer>; quiet?: boolean }): Promise<{ linked: string } | { left_out: string } | { change: 'created' | 'updated' | 'same' }> {
    if (!/^\d{1,20}$/.test(message.id) || !message.author?.id) throw new HttpError(400, 'Bad message')
    // A message in the Discord copy of a hub thread is already in the hub thread: nothing to write.
    const copyOf = (await this.copyOf(message.channel_id)) ?? (await this.copyNotices([message])).get(message.id)
    if (copyOf) return { linked: copyOf }
    if ((await this.hub.store.wereDeletedHere([message.id])).size) return { left_out: message.id }
    const channel = await this.prisma.channel.findUnique({ where: { id: message.channel_id } })
    if (!channel) throw new HttpError(404, 'Unknown channel: mirror it first')
    const guildId = await this.ownGuild(machine, channel.guildId)
    // A Discord echo of a message typed in the hub: link it, do not show it twice.
    if (message.echo_of) {
      const original = await this.prisma.message.findUnique({ where: { id: message.echo_of } })
      if (!original || original.channelId !== message.channel_id) throw new HttpError(404, 'Unknown hub message for echo_of')
      await this.hub.store.db.execute({ sql: "INSERT INTO message_origins (message_id, origin, echo_of) VALUES (?, 'echo', ?) ON CONFLICT(message_id) DO UPDATE SET echo_of = excluded.echo_of", args: [message.id, message.echo_of] })
      return { linked: message.echo_of }
    }
    // Unchanged since the last copy (a re-run import, a repeated PUT): nothing to do.
    const before = await this.prisma.message.findUnique({ where: { id: message.id }, select: { channelId: true, content: true, timestamp: true, editedTimestamp: true, pinned: true, attachments: true, flags: true, extra: true, embeds: true, components: true, mentions: true, mentionEveryone: true } })
    const starter = Boolean(before && before.channelId !== message.channel_id && before.channelId === message.id)
    if (before) {
      const origin = (await this.hub.store.db.execute({ sql: 'SELECT origin FROM message_origins WHERE message_id = ?', args: [message.id] })).rows[0]?.['origin']
      if (!ownCopy(before, message, origin)) throw new HttpError(409, 'That message id belongs to another message')
    }
    const voice = await projectVoice(this.hub, message, before, files)
    const previousEdit = before?.editedTimestamp?.getTime() ?? null
    const incomingEdit = message.edited_timestamp ? new Date(message.edited_timestamp).getTime() : null
    const older = staleEdit(before?.editedTimestamp, incomingEdit === null ? null : new Date(incomingEdit))
    const edited = older ? previousEdit : incomingEdit
    const shown = older ? { ...message, components: JSON.parse(before!.components) as unknown[] } : message
    const content = this.rewriteMentions(older ? before!.content : voice?.content ?? message.content ?? '')
    const flags = voice?.flags ?? message.flags ?? 0
    const extra = voice ? { ...(before?.extra ? JSON.parse(before.extra) : {}), ...passthrough(message), voice_note: voice.note } : passthrough(message)
    const pinned = message.pinned ?? (voice ? before?.pinned : false) ?? false
    const embeds = this.rewriteDeep(message.embeds ?? [])
    const same = before && before.content === content && previousEdit === edited && before.pinned === pinned && before.flags === flags && before.embeds === JSON.stringify(embeds)
    const stored: DiscordAttachment[] = before ? JSON.parse(before.attachments) : []
    // Files shown only through components (mirror-files.ts) are the message's files too. A copy
    // from before they were kept is not "the same" until it has them.
    const incoming = withComponentFiles(shown)
    const kept = incoming.slice(message.attachments?.length ?? 0).every((a) => stored.some((s) => sentId(s) === a.id))
    if (!voice && same && !files.size && kept) return { change: 'same' }
    const attachments: DiscordAttachment[] = voice?.file ? [voice.file] : []
    const copies = new Map(stored.filter((a) => a.missing || hasCopy(a)).map((a) => [sentId(a), a]))
    for (const a of voice?.others ?? incoming) {
      if (!files.has(a.id) && copies.has(a.id)) {
        attachments.push(copies.get(a.id)!)
        continue
      }
      const data = files.get(a.id) ?? (quiet ? null : await this.download(a.url))
      if (!data) {
        attachments.push(a)
        continue
      }
      // Discord's id, unless the hub already has a file under it (never overwrite another message's file).
      const free = /^\d{1,20}$/.test(a.id) && !(await this.hub.store.getAttachment(a.id))
      const fileId = free ? a.id : generateSnowflake()
      const { missing: _missing, ...file } = a
      const saved = !Buffer.isBuffer(data)
        ? await this.hub.attachments.saveStream(data, { id: fileId, filename: a.filename, contentType: a.content_type ?? 'application/octet-stream', uploadedBy: 'mirror' }).catch(() => null)
        : await this.hub.attachments.save({ id: fileId, filename: a.filename, contentType: a.content_type ?? 'application/octet-stream', data, uploadedBy: 'mirror', durationSecs: a.duration_secs ?? null, waveform: a.waveform ?? null })
      // Cut off half way: the message keeps Discord's link, and a later copy tries again.
      if (!saved) {
        attachments.push(a)
        continue
      }
      attachments.push({ ...file, id: saved.id, url: saved.url, proxy_url: saved.url, size: saved.size, ...(!free && { mirror_source: a.id }) })
    }
    if (voice && same && before.attachments === JSON.stringify(attachments) && before.extra === JSON.stringify(extra)) return { change: 'same' }
    const authorId = await this.user(guildId, message.author, machine)
    const mentions: unknown[] = older ? JSON.parse(before!.mentions) : []
    if (!older) for (const m of message.mentions ?? []) mentions.push({ ...m, id: this.userId(m.id) })
    // Recorded first: everything that reacts to the message can tell where it came from.
    await this.hub.store.db.execute({ sql: "INSERT OR IGNORE INTO message_origins (message_id, origin) VALUES (?, 'discord')", args: [message.id] })
    const created = await this.hub.twin.mirrorMessage(
      {
        id: message.id,
        channelId: starter ? before!.channelId : message.channel_id,
        authorId,
        content,
        timestamp: message.timestamp ? new Date(message.timestamp) : before?.timestamp ?? new Date(),
        editedTimestamp: edited === null ? null : new Date(edited),
        type: message.type ?? 0,
        flags,
        // Mentions inside embeds and components (Kimaki's status lines) too.
        embeds,
        components: this.rewriteDeep(pointAtCopies(shown.components ?? [], attachments)),
        attachments,
        mentions,
        mentionEveryone: older ? before!.mentionEveryone : message.mention_everyone ?? false,
        pinned,
        messageReference: message.message_reference ?? null,
        passthrough: extra,
      },
      { quiet, extra: { origin: 'discord' } },
    )
    if (quiet) {
      this.hub.events.importedHistory(starter ? before!.channelId : message.channel_id)
      this.hub.search.queueIndex(message.id)
    }
    return { change: created ? 'created' : 'updated' }
  }

  async deleteMessage(machine: string | null, id: string) {
    const link = (await this.hub.store.db.execute({ sql: 'SELECT CAST(echo_of AS TEXT) AS echo_of FROM message_origins WHERE message_id = ?', args: [id] })).rows[0]
    if (link?.['echo_of']) {
      await this.hub.store.db.execute({ sql: 'DELETE FROM message_origins WHERE message_id = ?', args: [id] })
      return { unlinked: id }
    }
    const message = await this.prisma.message.findUnique({ where: { id }, include: { channel: true } })
    if (!message) return { deleted: id }
    await this.ownGuild(machine, message.channel.guildId)
    await this.hub.twin.mirrorMessageDelete(id)
    await this.hub.store.db.execute({ sql: 'DELETE FROM message_origins WHERE message_id = ?', args: [id] })
    return { deleted: id }
  }

  async latest(machine: string | null, channelId: string) {
    const channel = await this.prisma.channel.findUnique({ where: { id: channelId } })
    if (!channel) throw new HttpError(404, 'Unknown channel')
    await this.ownGuild(machine, channel.guildId)
    const row = await this.prisma.message.findFirst({ where: { channelId }, orderBy: { id: 'desc' }, select: { id: true } })
    return { message_id: row?.id ?? null }
  }

  private restored(req: http.IncomingMessage, id: string, fileId: string, put: boolean) {
    return this.withMessage(id, async () => {
      const message = await this.prisma.message.findUnique({ where: { id } })
      const list: MirrorFile[] = message ? JSON.parse(message.attachments) : []
      const index = list.findIndex((a) => a.id === fileId), file = list[index]
      if (!message || !file) throw new HttpError(404, 'Unknown attachment')
      if (put ? !file.gone : !file.restored) throw new HttpError(409, put ? 'This file is not lost' : 'This file is not a restored one')
      if (put) {
        const type = /^[a-z]+\/[\w.+-]+$/.exec(String(req.headers['x-file-type'] ?? ''))?.[0] ?? file.content_type ?? 'application/octet-stream'
        const here = await this.hub.store.getAttachment(fileId)
        if (here && here.uploadedBy !== 'restored') throw new HttpError(409, 'The hub has a file of its own under this id')
        const saved = await this.hub.attachments.saveStream(req, { id: fileId, filename: file.filename, contentType: type, uploadedBy: 'restored' })
        const { size, content_type } = file
        list[index] = { ...file, url: saved.url, proxy_url: saved.url, size: saved.size, content_type: type, restored: { ...(size !== undefined && { size }), ...(content_type !== undefined && { content_type }) } }
        delete list[index].missing
        delete list[index].gone
      } else list[index] = { ...asLost(file), url: '', proxy_url: '', missing: true, gone: true }
      await this.prisma.message.update({ where: { id }, data: { attachments: JSON.stringify(list) } })
      if (!put && (await this.hub.store.getAttachment(fileId))?.uploadedBy === 'restored') await this.hub.attachments.forget(fileId)
      this.hub.events.importedHistory(message.channelId)
      return { restored: put }
    })
  }

  // What an import still has to fetch for a channel it has read: the files of its mirrored
  // messages whose link is still Discord's (a failed download, or a file shown only through
  // components that an older copy did not keep; those become attachments here first), and,
  // without a link, those that are not here though Discord never said it lost them.
  async filesLeft(channelId: string) {
    const prisma = this.prisma
    const rows = await prisma.message.findMany({ where: { channelId, OR: [{ attachments: { contains: 'discordapp' } }, { attachments: { contains: '"missing":true' } }, { components: { contains: 'discordapp' } }] }, select: { id: true } })
    const mirrored = new Set(rows.length ? (await this.hub.store.db.execute({ sql: "SELECT CAST(message_id AS TEXT) AS id FROM message_origins WHERE origin = 'discord' AND message_id IN (SELECT value FROM json_each(?))", args: [JSON.stringify(rows.map((r) => r.id))] })).rows.map((r) => String(r['id'])) : [])
    const files: Array<{ message_id: string; id: string; url: string; size: number | null }> = []
    for (const { id } of rows) {
      if (!mirrored.has(id)) continue
      await this.withMessage(id, async () => {
        const message = await prisma.message.findUnique({ where: { id }, select: { attachments: true, components: true } })
        if (!message) return
        const stored: MirrorFile[] = JSON.parse(message.attachments)
        const all = withComponentFiles({ attachments: stored, components: JSON.parse(message.components) })
        if (all.length !== stored.length) {
          await prisma.message.update({ where: { id }, data: { attachments: JSON.stringify(all) } })
          this.hub.events.importedHistory(channelId)
        }
        for (const a of all) {
          if (a.gone) continue
          if (a.missing) files.push({ message_id: id, id: a.mirror_voice_source ?? sentId(a), url: '', size: null })
          else if (isDiscordCdn(a.url)) files.push({ message_id: id, id: a.id, url: a.url!, size: a.size ?? null })
        }
      })
    }
    // The Discord threads that show this one, when it is a thread of the hub: there Discord has its messages.
    const copies = await this.copiesOf(channelId)
    return { files, copies }
  }

  // Imported messages are old news: where the owner had read everything, he still has. A place with something
  // unread keeps it, and one he never opened is settled at the end of the import (/admin/mirror/finish).
  private async oldNews(sent: DiscordMessage[]) {
    const owner = this.hub.options.config.ownerUserId
    const seen = await this.hub.store.readState(owner)
    const ids = [...new Set(sent.map((m) => m.channel_id))].filter((id) => seen[id])
    const last = () => this.prisma.channel.findMany({ where: { id: { in: ids }, lastMessageId: { not: null } }, select: { id: true, lastMessageId: true } })
    const read = new Set((await last()).filter((c) => BigInt(seen[c.id]!) >= BigInt(c.lastMessageId!)).map((c) => c.id))
    const answer = await this.bulk(sent)
    // Only as far as what was sent: a message that came by itself meanwhile is news.
    const newest = new Map<string, bigint>()
    for (const m of sent) if (read.has(m.channel_id) && BigInt(m.id) > (newest.get(m.channel_id) ?? 0n)) newest.set(m.channel_id, BigInt(m.id))
    await this.hub.store.markRead(owner, [...newest].map(([id, message]) => [id, String(message)]))
    return answer
  }

  // An import batch, written in a few statements: new messages in one insert,
  // changed ones updated, unchanged ones skipped, and the new and changed ones
  // indexed for search before answering (back-pressure for the importer).
  async bulk(sent: DiscordMessage[]) {
    let messages = sent.map(received)
    const prisma = this.prisma
    // Messages in the Discord copy of a hub thread are already in the hub thread.
    const copies = new Set<string>()
    for (const id of new Set(messages.map((m) => m.channel_id))) if (await this.copyOf(id)) copies.add(id)
    if (copies.size) messages = messages.filter((m) => !copies.has(m.channel_id))
    const notices = await this.copyNotices(messages)
    const gone = await this.hub.store.wereDeletedHere(messages.map((m) => m.id))
    if (notices.size || gone.size) messages = messages.filter((m) => !notices.has(m.id) && !gone.has(m.id))
    const channelIds = [...new Set(messages.map((m) => m.channel_id))]
    const channels = new Map((await prisma.channel.findMany({ where: { id: { in: channelIds } } })).map((c) => [c.id, c]))
    for (const id of channelIds) if (!channels.has(id)) throw new HttpError(404, `Unknown channel ${id}: mirror it first`)
    const existing = new Map((await prisma.message.findMany({ where: { id: { in: messages.map((m) => m.id) } }, select: { id: true, channelId: true, flags: true, content: true, editedTimestamp: true, pinned: true, extra: true, attachments: true, embeds: true, components: true, mentions: true, mentionEveryone: true } })).map((m) => [m.id, m]))
    const count = messages.length
    let voiceCreated = 0, voiceUpdated = 0
    // One message the hub will not overwrite (its id is a message typed in the hub, or one in
    // another place) must not stop the whole import: it is named in the answer and left alone.
    const refused: string[] = []
    if (existing.size) {
      const { rows: known } = await this.hub.store.db.execute({ sql: 'SELECT CAST(message_id AS TEXT) AS message_id, origin FROM message_origins WHERE message_id IN (SELECT value FROM json_each(?))', args: [JSON.stringify([...existing.keys()])] })
      const origins = new Map(known.map((row) => [String(row['message_id']), row['origin']]))
      messages = messages.filter((m) => {
        const before = existing.get(m.id)
        if (!before || ownCopy(before, m, origins.get(m.id))) return true
        refused.push(m.id)
        existing.delete(m.id)
        return false
      })
    }
    const voiceIds = new Set(messages.filter((m) => isVoice(m.flags) || isVoice(existing.get(m.id)?.flags)).map((m) => m.id))
    const hasVoice = (m: DiscordMessage) => voiceIds.has(m.id)
    const voiced = messages.filter(hasVoice)
    if (voiced.length) {
      messages = messages.filter((m) => !hasVoice(m))
      for (const m of voiced) {
        const result = await this.putOne(null, m, { quiet: true }).catch((error) => {
          if (!(error instanceof HttpError) || error.status !== 409) throw error
          refused.push(m.id)
          return null
        })
        if (result && 'change' in result && result.change === 'created') voiceCreated++
        if (result && 'change' in result && result.change === 'updated') voiceUpdated++
      }
      await this.hub.search.flush()
    }
    const authors = new Map<string, string>()
    for (const m of messages) {
      const key = `${channels.get(m.channel_id)!.guildId}:${m.author.id}`
      if (!authors.has(key)) authors.set(key, await this.user(channels.get(m.channel_id)!.guildId!, m.author))
    }
    const rows = messages.map((m) => ({
      id: m.id,
      channelId: m.channel_id,
      authorId: authors.get(`${channels.get(m.channel_id)!.guildId}:${m.author.id}`)!,
      content: this.rewriteMentions(m.content ?? ''),
      timestamp: m.timestamp ? new Date(m.timestamp) : new Date(),
      editedTimestamp: m.edited_timestamp ? new Date(m.edited_timestamp) : null,
      type: m.type ?? 0,
      flags: m.flags ?? 0,
      embeds: JSON.stringify(this.rewriteDeep(m.embeds ?? [])),
      components: JSON.stringify(this.rewriteDeep(m.components ?? [])),
      attachments: JSON.stringify(withComponentFiles(m)),
      mentions: JSON.stringify((m.mentions ?? []).map((u) => ({ ...u, id: this.userId(u.id) }))),
      mentionEveryone: m.mention_everyone ?? false,
      pinned: m.pinned ?? false,
      messageReference: m.message_reference ? JSON.stringify(m.message_reference) : null,
      extra: Object.keys(passthrough(m)).length ? JSON.stringify(passthrough(m)) : null,
    }))
    const fresh = rows.filter((r) => !existing.has(r.id))
    const sources = new Map(messages.map((m) => [m.id, m]))
    const changed = rows.filter((r) => {
      const before = existing.get(r.id)
      if (!before) return false
      // A copy stale for the edit keeps what an edit changes; its files are its own, plus those the
      // stored components show.
      if (staleEdit(before.editedTimestamp, r.editedTimestamp)) Object.assign(r, {
        content: before.content, editedTimestamp: before.editedTimestamp, components: before.components, mentions: before.mentions, mentionEveryone: before.mentionEveryone,
        attachments: JSON.stringify(withComponentFiles({ attachments: sources.get(r.id)!.attachments, components: JSON.parse(before.components) })),
      })
      // Also a copy from before the files its components show were kept (mirror-files.ts).
      return before.content !== r.content || (before.editedTimestamp?.getTime() ?? null) !== (r.editedTimestamp?.getTime() ?? null) || before.pinned !== r.pinned || before.flags !== r.flags || before.embeds !== r.embeds || (before.extra ?? null) !== r.extra || componentFiles(JSON.parse(r.components)).some((f) => !before.attachments.includes(`"${f.id}"`))
    })
    if (fresh.length) {
      // Recorded first, as for one message: an import cut off after the messages would find them
      // without an origin, take them for messages typed in the hub and refuse them for good.
      await this.hub.store.db.batch(fresh.map((r) => ({ sql: "INSERT OR IGNORE INTO message_origins (message_id, origin) VALUES (?, 'discord')", args: [r.id] })), 'write')
      const additions = new Map<string, { count: number; newest: string }>()
      for (const row of fresh) {
        const part = additions.get(row.channelId) ?? { count: 0, newest: row.id }
        part.count++
        if (compareSnowflakes(row.id, part.newest) > 0) part.newest = row.id
        additions.set(row.channelId, part)
      }
      // Take the write lock before reading the pointers. A bot or the voice
      // pass above may have advanced one since the original channel lookup.
      await prisma.$transaction(async tx => {
        await tx.message.createMany({ data: fresh })
        const current = await tx.channel.findMany({ where: { id: { in: [...additions.keys()] } }, select: { id: true, lastMessageId: true } })
        if (current.length !== additions.size) throw new HttpError(404, 'Unknown channel')
        for (const { id, lastMessageId } of current) {
          const { count, newest } = additions.get(id)!
          const later = !lastMessageId || compareSnowflakes(newest, lastMessageId) > 0
          await tx.channel.update({ where: { id }, data: {
            messageCount: { increment: count }, totalMessageSent: { increment: count },
            ...(later && { lastMessageId: newest }),
          } })
        }
      })
      for (const id of additions.keys()) this.hub.events.importedHistory(id)
    }
    // Files already copied to the hub keep their hub links.
    for (const r of changed) {
      // A changed copy stays in the channel the hub has it in (a thread's first prompt sits in its thread).
      const { channelId: _channel, ...data } = r
      // Its files as they are now: one may have come since this batch read the message.
      await this.withMessage(r.id, async () => {
        const now = await prisma.message.findUnique({ where: { id: r.id }, select: { attachments: true, channelId: true } })
        if (!now) return
        const attachments = keepCopies(now.attachments, r.attachments)
        await prisma.message.update({ where: { id: r.id }, data: { ...data, attachments, components: JSON.stringify(pointAtCopies(JSON.parse(r.components), JSON.parse(attachments))) } })
        this.hub.events.importedHistory(now.channelId)
      })
    }
    await this.hub.search.writeMany([...fresh, ...changed].map((r) => ({ ...r, components: r.components, embeds: r.embeds, attachments: r.attachments })))
    return { messages: count, created: fresh.length + voiceCreated, updated: changed.length + voiceUpdated, ...(refused.length && { refused }), ...((notices.size || gone.size) && { left_out: [...notices.keys(), ...gone] }) }
  }

  // Origins for the client: 'discord' for mirrored messages; hub messages that have a Discord echo carry its id.
  async origins(ids: string[]): Promise<Map<string, { origin: 'discord' } | { discord_echo: string }>> {
    const out = new Map<string, { origin: 'discord' } | { discord_echo: string }>()
    if (ids.length === 0) return out
    const json = JSON.stringify(ids)
    const rows = await this.hub.store.db.execute({ sql: 'SELECT CAST(message_id AS TEXT) AS message_id, origin, CAST(echo_of AS TEXT) AS echo_of FROM message_origins WHERE message_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) OR echo_of IN (SELECT CAST(value AS INTEGER) FROM json_each(?))', args: [json, json] })
    for (const row of rows.rows) {
      if (row['origin'] === 'discord') out.set(String(row['message_id']), { origin: 'discord' })
      else if (row['echo_of']) out.set(String(row['echo_of']), { discord_echo: String(row['message_id']) })
    }
    return out
  }

  // /admin/mirror/* (CLI and import scripts, admin token): the same as a
  // machine would send, for any guild, with messages written quietly in bulk.
  // Which copied messages of a channel Discord has pinned, the whole list: a pin or an unpin made
  // on Discord after the messages were copied reaches the hub. Only Discord's copies change; a pin
  // made on the hub stays. No "pinned a message" line is added (Discord's own one is copied).
  private async pins(channelId: string, pinned: string[]) {
    const wanted = new Set(pinned)
    const rows = await this.prisma.message.findMany({ where: { channelId, OR: [{ pinned: true }, { id: { in: pinned } }] }, select: { id: true, pinned: true } })
    const copies = new Set(rows.length ? (await this.hub.store.db.execute({ sql: `SELECT CAST(message_id AS TEXT) AS id FROM message_origins WHERE origin = 'discord' AND message_id IN (${rows.map(() => '?').join(',')})`, args: rows.map((r) => r.id) })).rows.map((r) => String(r['id'])) : [])
    let changed = 0
    for (const row of rows) {
      if (!copies.has(row.id) || row.pinned === wanted.has(row.id)) continue
      await this.hub.twin.simulateUserPin({ channelId, messageId: row.id, userId: this.hub.options.config.ownerUserId, pinned: wanted.has(row.id), quiet: true })
      this.hub.events.importedHistory(channelId)
      changed++
    }
    return { changed }
  }

  async handleAdmin(req: http.IncomingMessage, pathname: string) {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
    if (pathname === '/admin/mirror/guild') {
      const body = await readJson(req)
      return this.guild(null, String(body['id']), String(body['name'] ?? 'Discord server'))
    }
    if (pathname === '/admin/mirror/channels') {
      // Discord threads that are copies of hub threads are not made again here: the answer names
      // them, and the import leaves them alone.
      const copies: string[] = [], deleted: string[] = []
      const listed: DiscordChannel[] = []
      const asked = await readJson<Array<DiscordChannel & { wanted?: true }>>(req)
      await this.hub.store.channelsWantedAgain(asked.filter((c) => c.wanted === true).map((c) => c.id))
      const sent = asked.map(({ wanted: _, ...c }): DiscordChannel => c)
      // Deleted here, or a thread of a channel deleted here: it stays deleted. A channel whose category was stands by itself.
      const gone = await this.hub.store.channelsDeletedHere(sent.flatMap((c) => (c.parent_id ? [c.id, c.parent_id] : [c.id])))
      // Sent live since, one stands here again: it is read like any other, or what its machine missed would never come.
      if (gone.size) for (const c of await this.prisma.channel.findMany({ where: { id: { in: [...gone] } }, select: { id: true } })) gone.delete(c.id)
      for (const c of sent) {
        const orphan = Boolean(c.parent_id && gone.has(c.parent_id))
        if (await this.copyOf(c.id)) copies.push(c.id)
        else if (gone.has(c.id) || (orphan && THREAD_TYPES.has(c.type ?? 0))) deleted.push(c.id)
        else listed.push(orphan ? { ...c, parent_id: null } : c)
      }
      const channels = await this.withoutVoiceTwins(listed)
      // Parents first, so a thread finds its channel's guild; then one write for the rest.
      const checked: Array<Awaited<ReturnType<Mirror['checkedChannel']>>> = []
      const write = async () => {
        const rows = checked.splice(0)
        await this.hub.twin.mirrorChannels(rows)
        // A title whose write failed is told by no event of an unchanged thread: written now. After the events of the
        // changed ones, which write theirs: at the same moment each title would be kept twice.
        this.hub.events.inOrder(() => this.hub.threadNames.seen(rows.flatMap((c) => (THREAD_TYPES.has(c.type) && c.name ? [{ thread: c.id, name: c.name }] : []))))
      }
      for (const channel of channels) {
        if (!channel.guild_id && channel.parent_id && checked.some((c) => c.id === channel.parent_id)) await write()
        checked.push(await this.checkedChannel(null, channel))
      }
      await this.fromDiscord(channels.map((c) => c.id))
      await write()
      return { channels: channels.length, copies, ...(deleted.length && { deleted }) }
    }
    if (pathname === '/admin/mirror/messages') return this.oldNews(await readJson<DiscordMessage[]>(req))
    if (pathname === '/admin/mirror/pins') {
      const body = await readJson<{ channel_id?: unknown; pinned?: unknown }>(req)
      const ids = Array.isArray(body.pinned) && body.pinned.every((id) => typeof id === 'string' && /^\d{1,20}$/.test(id)) ? (body.pinned as string[]) : null
      if (typeof body.channel_id !== 'string' || !ids) throw new HttpError(400, 'channel_id and pinned (a list of message ids) are required')
      return this.pins(body.channel_id, ids)
    }
    if (pathname === '/admin/mirror/files-left') return this.filesLeft(String((await readJson<{ channel_id?: unknown }>(req)).channel_id ?? ''))
    // Raw bytes of one attachment of an imported message: stored on the hub,
    // and the message's attachment URL points at the hub copy from then on.
    const attachment = /^\/admin\/mirror\/attachments\/(\d{1,20})\/(\d{1,20})(\/missing)?$/.exec(pathname)
    if (attachment) {
      const id = attachment[1]!, sourceId = attachment[2]!
      const missing = Boolean(attachment[3])
      return this.withMessage(id, async () => {
        const message = await this.prisma.message.findUnique({ where: { id } })
        if (!message) throw new HttpError(404, 'Unknown message')
        const list: MirrorFile[] = JSON.parse(message.attachments)
        const extra = JSON.parse(message.extra ?? '{}')
        const audio = isVoice(message.flags) ? storedVoiceFile(list, extra.voice_note) : undefined
        const index = list.findIndex((a) => sentId(a) === sourceId || (audio === a && a.mirror_voice_source === sourceId))
        if (index < 0) throw new HttpError(404, 'Unknown attachment')
        // Discord saying again that it lost the file takes no restored copy away; the file itself is measured by what was lost.
        if (missing && list[index]!.restored) return { missing: true }
        const original = asLost(list[index]!)
        list[index] = original
        if (audio === original) {
          // A voice note is read whole: it is converted here.
          const data = missing ? null : await readBody(req, Number.MAX_SAFE_INTEGER)
          const input = { id, flags: message.flags, voice_note: { ...extra.voice_note, attachment_id: sourceId }, attachments: [{ ...original, id: sourceId }] }
          const voice = await projectVoice(this.hub, input, message, data ? new Map([[sourceId, data]]) : new Map())
          if (!voice?.file) throw new HttpError(400, 'Invalid voice attachment')
          if (missing && !voice.note.attachment_id) voice.file.gone = true
          list[index] = voice.file
          await this.prisma.message.update({ where: { id }, data: { attachments: JSON.stringify(list), extra: JSON.stringify({ ...extra, voice_note: voice.note }) } })
          this.hub.events.importedHistory(message.channelId)
          return voice.note.attachment_id ? { url: voice.file.url } : { missing: true }
        }
        if (!missing) {
          // Discord's message names the smaller picture it makes of one (often a webp: its type and its size), and its
          // file server hands out the picture itself. So a larger picture is whole, and one that comes instead of the webp.
          const came = original.content_type?.startsWith('image/') ? /^image\/[\w.+-]+/.exec(String(req.headers?.['x-file-type'] ?? ''))?.[0] : undefined
          // Written over only when it is this message's own copy.
          const free = hasCopy(original) || !(await this.hub.store.getAttachment(original.id))
          const saved = await this.hub.attachments.saveStream(req, { id: free ? original.id : generateSnowflake(), filename: original.filename, contentType: came ?? original.content_type ?? 'application/octet-stream', uploadedBy: 'mirror', durationSecs: original.duration_secs ?? null, waveform: original.waveform ?? null, expectedSize: original.size, whole: (size) => !!came && (size > (original.size ?? 0) || (original.content_type === 'image/webp' && came !== 'image/webp')) })
          list[index] = { ...original, id: saved.id, url: saved.url, proxy_url: saved.url, size: saved.size, ...(!free && { mirror_source: sourceId }), ...(came && { content_type: came }) }
          delete list[index]!.missing
          delete list[index]!.gone
        } else list[index] = { ...original, url: '', proxy_url: '', missing: true, gone: true }
        await this.prisma.message.update({ where: { id }, data: { attachments: JSON.stringify(list), components: JSON.stringify(pointAtCopies(JSON.parse(message.components), list)) } })
        this.hub.events.importedHistory(message.channelId)
        return missing ? { missing: true } : { url: list[index]!.url }
      })
    }
    // A copy, found elsewhere, of a file that Discord lost: put in, and taken out again as if it had never been there.
    const restored = /^\/admin\/mirror\/restored\/(\d{1,20})\/(\d{1,20})(\/undo)?$/.exec(pathname)
    if (restored) return this.restored(req, restored[1]!, restored[2]!, !restored[3])
    const guildIcon = /^\/admin\/mirror\/guilds\/(\d{1,20})\/icon$/.exec(pathname)
    if (guildIcon) return this.hub.settings.setGuildIcon(await this.ownGuild(null, guildIcon[1]), await readBody(req, 4 * 1024 * 1024))
    if (pathname === '/admin/mirror/owner' && req.method === 'POST') {
      const { id, name, avatar } = await readJson<{ id?: unknown; name?: unknown; avatar?: unknown }>(req)
      const picture = avatar ? await this.download(`https://cdn.discordapp.com/avatars/${id}/${avatar}.png?size=256`) : null
      await this.hub.settings.nameOwner(String(name), picture && (Buffer.isBuffer(picture) ? picture : await buffer(picture)))
      return {}
    }
    const avatar = /^\/admin\/mirror\/avatars\/(\d{1,20})$/.exec(pathname)
    if (avatar) return this.hub.settings.setMirroredAvatar(avatar[1]!, await readBody(req, 4 * 1024 * 1024))
    if (pathname === '/admin/mirror/machine-bots') {
      const guild = await this.ownGuild(null, String((await readJson(req))['guild_id']))
      const bots = Object.entries(await this.machineBots()).filter(([machine]) => this.hub.sessions.routesTo(machine, guild))
      return { ids: bots.map(([, bot]) => bot.discord_user_id) }
    }
    const machineBot = /^\/admin\/mirror\/machine-bots\/([^/]+)$/.exec(pathname)
    if (machineBot) return this.machineBot(decodeURIComponent(machineBot[1]!), await readJson(req), 'owner')
    if (pathname === '/admin/mirror/rewrite-mentions') return this.rewriteStoredMentions()
    // Levels for the voice notes mirrored without them (voice-waveforms.ts). Counts only, unless {dry: false}.
    if (pathname === '/admin/mirror/voice-waveforms' && req.method === 'POST') return fillMirroredWaveforms(this.hub, { dry: (await readJson<{ dry?: unknown }>(req)).dry !== false })
    // A community's shape: roles, members, overwrites, private thread members, reactions, emoji (community.ts).
    const structure = /^\/admin\/mirror\/guilds\/(\d{1,20})\/structure$/.exec(pathname)
    if (structure) return this.hub.community.structure(structure[1]!, await readJson(req))
    const people = /^\/admin\/mirror\/guilds\/(\d{1,20})\/people$/.exec(pathname)
    if (people) return this.people(await this.ownGuild(null, people[1]), req)
    if (pathname === '/admin/mirror/thread-members') return this.hub.community.threadMembers(await readJson(req))
    if (pathname === '/admin/mirror/reactions') return this.hub.community.reactions(await readJson(req))
    const emoji = /^\/admin\/mirror\/guilds\/(\d{1,20})\/emoji\/(\d{1,20})$/.exec(pathname)
    if (emoji) {
      const q = new URL(req.url ?? '/', 'http://x').searchParams
      return this.hub.community.saveEmoji(emoji[1]!, emoji[2]!, q.get('name') ?? '', q.get('animated') === '1', await readBody(req, 1024 * 1024))
    }
    if (pathname === '/admin/mirror/finish') {
      const body = await readJson(req)
      const threads = Array.isArray(body['threads']) ? (body['threads'] as string[]) : []
      // Thousands of sessions after a big import: let people's requests in between.
      for (const [i, id] of threads.entries()) {
        await this.hub.sessions.recompute(id, { quiet: true })
        if (i % 20 === 19) await new Promise((resolve) => setImmediate(resolve))
      }
      // Imported history is old news: read for the owner, so it shows no unread or mention
      // badges. A whole guild, or only the channels given (history added later). Only a place that came from
      // Discord and that nobody has read here yet: this comes every night, and what he has not read stays so.
      const only = Array.isArray(body['channels']) ? (body['channels'] as unknown[]).filter((id): id is string => typeof id === 'string') : null
      if (typeof body['guild_id'] === 'string' || only) {
        const channels = await this.prisma.channel.findMany({ where: { ...(only ? { id: { in: only } } : { guildId: body['guild_id'] as string }), lastMessageId: { not: null } }, select: { id: true, lastMessageId: true } })
        const owner = this.hub.options.config.ownerUserId
        const seen = await this.hub.store.readState(owner)
        const came = new Set((await this.hub.store.db.execute('SELECT channel_id FROM mirrored_channels')).rows.map((r) => String(r['channel_id'])))
        const read = channels.flatMap((c): Array<[string, string]> => (came.has(c.id) && !seen[c.id] ? [[c.id, c.lastMessageId!]] : []))
        await this.hub.store.markRead(owner, read)
        this.hub.events.importedChats(read.map(([id]) => id))
      }
      await this.hub.search.flush()
      this.hub.access.invalidate()
      await this.hub.events.importEnded(typeof body['guild_id'] === 'string' ? body['guild_id'] : null)
      return { ok: true }
    }
    throw new HttpError(404, 'Not found')
  }

  // Check stored rows too: a registration made before these rules must not override a person,
  // another machine, or the hub's own bots. An old semi-trusted row cannot displace a full one.
  private async identities(candidate?: BotIdentity) {
    const { store, options: { config } } = this.hub
    const rows = (await store.db.execute('SELECT machine, discord_user_id, name FROM machine_bots')).rows
      .map((r) => ({ machine: String(r['machine']), discord_user_id: String(r['discord_user_id']), name: String(r['name']) }))
    const machines = (await store.listBots()).map((bot) => bot.machine)
    const reserved = new Set([config.ownerUserId, config.botUserId, ...(config.ownerDiscordIds ?? [])])
    for (const user of (await store.botUsers()).values()) reserved.add(user.userId)
    const ids = rows.map((bot) => bot.discord_user_id)
    if (candidate) ids.push(candidate.discord_user_id)
    if (ids.length) {
      for (const user of (await this.hub.twin.users.get(ids)).values()) if (!user.bot) reserved.add(user.id)
    }
    const valid = (bot: BotIdentity) => {
      if (reserved.has(bot.discord_user_id)) return false
      const key = aliasKey(bot.name)
      if (!key || machines.some((m) => m !== bot.machine && (aliasKey(m) === key || m.toLowerCase() === bot.machine.toLowerCase()))) return false
      return !rows.some((other) => {
        if (other.machine === bot.machine) return false
        if (!candidate && machineTrust(config, bot.machine) === 'full' && machineTrust(config, other.machine) === 'semi') return false
        return other.discord_user_id === bot.discord_user_id || aliasKey(other.name) === key || aliasKey(other.machine) === key || aliasKey(other.name) === aliasKey(bot.machine)
      })
    }
    if (candidate && !valid(candidate)) throw new HttpError(409, 'That Discord identity or machine name is already in use')
    return candidate ? rows : rows.filter(valid)
  }

  // Only the local owner can assign a semi-trusted machine's identity or replace an existing id.
  // The hub is the sole writer. Serialise the check and write across all machines, including admin.
  async machineBot(machine: string, body: Record<string, unknown>, source: 'machine' | 'owner' = 'machine') {
    return this.serial('machine-bots', async () => {
      const denied = () => source === 'machine' && machineTrust(this.hub.options.config, machine) === 'semi'
      if (denied()) throw new HttpError(403, 'Only the owner sets this machine’s Discord identity')
      const id = body['discord_user_id']
      const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
      if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) || !name || name.length > 64) throw new HttpError(400, 'A Discord bot id and a name of up to 64 characters are required')
      const rows = await this.identities({ machine, discord_user_id: id, name })
      if (denied()) throw new HttpError(403, 'Only the owner sets this machine’s Discord identity')
      if (source !== 'owner' && rows.some((r) => r.machine === machine && r.discord_user_id !== id)) throw new HttpError(409, 'Only the owner can replace a Discord bot')
      await this.hub.store.db.execute({ sql: 'INSERT INTO machine_bots (machine, discord_user_id, name) VALUES (?, ?, ?) ON CONFLICT(machine) DO UPDATE SET discord_user_id = excluded.discord_user_id, name = excluded.name', args: [machine, id, name] })
      const bot = { machine, discord_user_id: id, name, color: (await this.hub.store.profiles())[id]?.color ?? null }
      await this.hub.sessions.reloadBots()
      this.hub.events.send('MACHINE_BOTS_UPDATE', bot, { shape: async (userId) => ((await this.hub.visibleMachines(userId)).has(machine.toLowerCase()) ? bot : null) })
      return bot
    })
  }

  // color: the machine's name colour, kept on its bot's profile (null: none chosen).
  async machineBots(): Promise<Record<string, { discord_user_id: string; name: string; color: number | null }>> {
    const rows = await this.identities()
    const profiles = await this.hub.store.profiles()
    return Object.fromEntries(rows.map(({ machine, discord_user_id, name }) => [machine, { discord_user_id, name, color: profiles[discord_user_id]?.color ?? null }]))
  }

  // /hub/mirror/* with a machine's bot token.
  async handleBot(req: http.IncomingMessage, pathname: string, machine: string) {
    const method = req.method ?? 'GET'
    let params: Record<string, string> | null
    if ((params = match('/hub/mirror/guilds/:id', pathname)) && method === 'PUT') {
      const body = await readJson(req)
      return this.guild(machine, params['id']!, typeof body['name'] === 'string' ? body['name'] : 'Discord server')
    }
    if ((params = match('/hub/mirror/guilds/:id/icon', pathname)) && method === 'PUT') {
      const guildId = await this.ownGuild(machine, params['id']!)
      return this.hub.settings.setGuildIcon(guildId, await readBody(req, 4 * 1024 * 1024))
    }
    if (pathname === '/hub/mirror/machine-bot' && method === 'PUT') return this.machineBot(machine, await readJson(req))
    if (pathname === '/hub/mirror/routines' && method === 'PUT') return this.hub.routines.put(machine, req)
    // Who is online on Discord, from the machine's Discord bot (presence.ts fromDiscord).
    if (pathname === '/hub/mirror/presences' && method === 'PUT') {
      const body = await readJson(req)
      return this.hub.presence.fromDiscord(machine, await this.ownGuild(machine, typeof body['guild_id'] === 'string' ? body['guild_id'] : null), body)
    }
    if ((params = match('/hub/mirror/guilds/:id/people', pathname)) && method === 'POST') return this.people(await this.ownGuild(machine, params['id']!), req, machine)
    if (pathname === '/hub/mirror/thread-copies' && method === 'PUT') return this.threadCopies(machine, await readJson(req))
    if ((params = match('/hub/mirror/channels/:id', pathname)) && method === 'PUT') {
      // ?known=1: only a channel or thread the hub already has (a rename passed on from Discord must
      // not bring an empty thread into being). One it does not have is answered 404, nothing written.
      if (new URL(req.url ?? '/', 'http://x').searchParams.get('known') === '1' && !(await this.prisma.channel.findUnique({ where: { id: params['id']! }, select: { id: true } }))) throw new HttpError(404, 'The hub does not have that channel')
      const channel = { ...(await readJson<DiscordChannel>(req)), id: params['id']! }
      await this.copied(channel.id, channel.parent_id)
      return this.channel(machine, channel)
    }
    if ((params = match('/hub/mirror/channels/:id', pathname)) && method === 'DELETE') return this.deleteChannel(machine, params['id']!)
    if ((params = match('/hub/mirror/channels/:id/latest', pathname)) && method === 'GET') return this.latest(machine, params['id']!)
    if ((params = match('/hub/mirror/messages/:id', pathname)) && method === 'PUT') {
      const { message, files } = await this.readMessage(req)
      if (!(await this.copiedAt(params['id']!))) await this.copied(message.channel_id)
      return this.message(machine, { ...message, id: params['id']! }, { files })
    }
    // An edit on Discord of a message the bot did not bring here itself (it is from before its last start, or it cannot
    // tell whose it is): only a message the hub has is changed. A way of its own, so that an older hub writes nothing.
    if ((params = match('/hub/mirror/messages/:id/edit', pathname)) && method === 'PUT') {
      const message = { ...(await readJson<DiscordMessage>(req)), id: params['id']! }
      const before = await this.copiedAt(message.id)
      if (!before) throw new HttpError(404, 'The hub does not have that message')
      // What is pinned here is the hub's own: Discord tells of its pins with every edit.
      return this.message(machine, { ...message, pinned: before.pinned })
    }
    if ((params = match('/hub/mirror/messages/:id', pathname)) && method === 'DELETE') {
      await this.copiedAt(params['id']!)
      return this.deleteMessage(machine, params['id']!)
    }
    throw new HttpError(404, 'Not found')
  }

  // A channel or thread whose Discord copy its owner turned off takes nothing from Discord either.
  private async copied(channelId: string, parentId?: string | null) {
    if (await this.hub.discordCopy.refuses(channelId, parentId)) throw new HttpError(409, 'The Discord copy is off for this channel')
  }

  // The same for a message the hub has, asked of the place it has here: a thread's first message stands in the
  // thread, and Discord names its channel. null: the hub does not have it.
  private async copiedAt(id: string) {
    const message = await this.prisma.message.findUnique({ where: { id }, select: { channelId: true, pinned: true } })
    if (message) await this.copied(message.channelId)
    return message
  }

  // JSON, or multipart with payload_json and files[n] in the order of attachments.
  private async readMessage(req: http.IncomingMessage): Promise<{ message: DiscordMessage; files: Map<string, Buffer> }> {
    const type = req.headers['content-type'] ?? ''
    if (!type.startsWith('multipart/form-data')) return { message: await readJson<DiscordMessage>(req), files: new Map() }
    const raw = await readBody(req, Number.MAX_SAFE_INTEGER)
    const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData().catch(() => {
      throw new HttpError(400, 'Bad multipart body')
    })
    const payload = form.get('payload_json')
    if (typeof payload !== 'string') throw new HttpError(400, 'payload_json is required')
    const message = JSON.parse(payload) as DiscordMessage
    const files = new Map<string, Buffer>()
    for (const [index, attachment] of (message.attachments ?? []).entries()) {
      const file = form.get(`files[${index}]`)
      if (file && typeof file !== 'string') files.set(attachment.id, Buffer.from(await file.arrayBuffer()))
    }
    return { message, files }
  }
}
