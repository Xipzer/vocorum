// Discord to Vocorum: scan (read only) and import (keeps Discord's ids).
//
// The import runs in its own process and writes through the running hub's
// /admin/mirror routes in small batches, waiting whenever the hub gets slow,
// so people using the hub never notice it. It copies every file while
// Discord still serves it (links expire, and a purge deletes them), marks the
// history read, scans for pasted secrets, and checks per channel that every
// message it saw is on the hub. Resumable: finished channels are recorded and
// skipped next time.

import fs from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import type { HubConfig, HubPaths } from '../config.ts'
import { isDiscordCdn, withComponentFiles } from '../mirror-files.ts'
import { findSecrets, HubAdmin, HubRefused, jobDir, mask, openHubDb, openTwin, readJson, writeJson } from './local.ts'
import { alreadyDrawn, type Drawn, LATE, REPLY_WINDOW } from './replies.ts'
import { shutTo } from './rights.ts'
import { DiscordRest, snowflakeAt, snowflakeTime, TEXT_TYPES } from './rest.ts'
import { THREAD_TYPES } from '../access.ts'
import { readSide } from './side.ts'
import { type DiscordUser, withPicture } from './theirs.ts'

type User = { id: string; username?: string; global_name?: string | null; avatar?: string | null; bot?: boolean }
type Overwrite = { id: string; type: number; allow: string; deny: string }
type Channel = { id: string; guild_id?: string; type: number; name?: string; parent_id?: string | null; position?: number; message_count?: number; last_message_id?: string | null; thread_metadata?: { archived?: boolean; locked?: boolean; archive_timestamp?: string }; permission_overwrites?: Overwrite[]; available_tags?: unknown[]; applied_tags?: unknown[]; rate_limit_per_user?: number; nsfw?: boolean }
type Role = { id: string; name: string; permissions: string; managed?: boolean; icon?: string | null; unicode_emoji?: string | null }
type Member = { user: User; nick?: string | null; roles: string[]; joined_at?: string; communication_disabled_until?: string | null }
type Emoji = { id: string; name: string; animated?: boolean; available?: boolean }
type Attachment = { id: string; filename: string; url?: string; size?: number }
type Message = { id: string; channel_id: string; author: User; content?: string; timestamp?: string; type?: number; attachments?: Attachment[]; embeds?: unknown[]; components?: unknown[]; reactions?: Array<{ emoji: { id: string | null; name: string | null; animated?: boolean }; count: number }>; sticker_items?: unknown[] }
type Guild = { id: string; name: string; icon?: string | null; owner_id?: string; roles?: Array<{ id: string; permissions: string }> }

// Message Content intent (or its limited form): without it Discord sends empty text for other people's messages.
const MESSAGE_CONTENT = (1 << 18) | (1 << 19)

export type ImportReport = {
  started: string
  finished: string | null
  guilds: Record<string, { name: string; channels: number; threads: number; complete: number; /** All of it was read once: a later run only catches up. */ whole?: boolean; live_threads?: number; waiting?: number; messages_created: number; files_copied: number; files_missing: number; files_failed: number; /** Of those, the ones Discord names and does not give out: no run gets them. */ files_refused?: number; gaps: Record<string, { name: string; missing: number; expected: number }>; unreadable: string[]; community?: Community; finished?: string }>
  secrets: Array<{ kind: string; masked: string; channel: string; date: string }>
}

// privateThreads false: private threads (type 12) are neither listed nor asked for.
export async function listThreads(rest: DiscordRest, guildId: string, channels: Channel[], { privateThreads = true } = {}): Promise<Channel[]> {
  const threads = new Map<string, Channel>()
  const active = await rest.maybe<{ threads: Channel[] }>(`/guilds/${guildId}/threads/active`)
  for (const t of active?.threads ?? []) if (privateThreads || t.type !== 12) threads.set(t.id, t)
  for (const c of channels.filter((c) => TEXT_TYPES.has(c.type))) {
    for (const kind of privateThreads ? ['public', 'private'] : ['public']) {
      let before: string | undefined
      for (;;) {
        const page = await rest.maybe<{ threads: Channel[]; has_more?: boolean }>(`/channels/${c.id}/threads/archived/${kind}?limit=100${before ? `&before=${encodeURIComponent(before)}` : ''}`)
        for (const t of page?.threads ?? []) if (!threads.has(t.id) && (privateThreads || t.type !== 12)) threads.set(t.id, t)
        const last = page?.threads.at(-1)?.thread_metadata?.archive_timestamp
        if (!page?.has_more || !last) break
        before = last
      }
    }
  }
  const parents = new Set(channels.map((c) => c.id))
  return [...threads.values()].filter((t) => t.parent_id && parents.has(t.parent_id))
}

async function guildChannels(rest: DiscordRest, guildId: string, { every = false } = {}) {
  const all = (await rest.get<Channel[]>(`/guilds/${guildId}/channels`)).filter((c) => every || c.type === 4 || TEXT_TYPES.has(c.type))
  all.sort((a, b) => Number(a.type !== 4) - Number(b.type !== 4) || (a.position ?? 0) - (b.position ?? 0))
  return all
}

// --- scan (read only)

export async function scan(rest: DiscordRest, guildIds: string[] | 'all') {
  const me = await rest.get<User>('/users/@me')
  const app = await rest.maybe<{ flags?: number }>('/applications/@me')
  const contentIntent = app ? Boolean((app.flags ?? 0) & MESSAGE_CONTENT) : null
  const ids = guildIds === 'all' ? ((await rest.servers()) ?? []).map((g) => g.id) : guildIds
  const guilds = []
  for (const id of ids) {
    const guild = await rest.get<Guild>(`/guilds/${id}`)
    const channels = await guildChannels(rest, id)
    const threads = await listThreads(rest, id, channels)
    const unreadable: string[] = []
    for (const c of [...channels.filter((c) => c.type !== 4), ...threads]) {
      if ((await rest.call('GET', `/channels/${c.id}/messages?limit=1`)).status === 403) unreadable.push(c.name ?? c.id)
    }
    const threadMessages = threads.reduce((sum, t) => sum + (t.message_count ?? 0), 0)
    // The community around the messages: what import brings, and what it cannot.
    const every = await rest.get<Channel[]>(`/guilds/${id}/channels`)
    const members = (await rest.call('GET', `/guilds/${id}/members?limit=1`)).status === 200
    const community = {
      roles: ((await rest.maybe<Role[]>(`/guilds/${id}/roles`)) ?? []).length,
      member_list: members,
      emoji: ((await rest.maybe<Emoji[]>(`/guilds/${id}/emojis`)) ?? []).length,
      forums: channels.filter((c) => c.type === 15 || c.type === 16).length,
      private_threads: threads.filter((t) => t.type === 12).length,
      channels_with_permissions: channels.filter((c) => c.permission_overwrites?.length).length,
      voice_channels: every.filter((c) => c.type === 2).length,
      stage_channels: every.filter((c) => CHANNEL_KIND[c.type]).length,
    }
    guilds.push({ id, name: guild.name, owner_id: guild.owner_id ?? null, categories: channels.filter((c) => c.type === 4).length, channels: channels.filter((c) => c.type !== 4).length, threads: threads.length, thread_messages: threadMessages, unreadable, community })
  }
  const messages = guilds.reduce((sum, g) => sum + g.thread_messages, 0)
  const containers = guilds.reduce((sum, g) => sum + g.channels + g.threads, 0)
  return {
    bot: { id: me.id, name: me.global_name ?? me.username },
    message_content_intent: contentIntent,
    guilds,
    // Reads are 100 messages a request (and at least one per channel or thread) at roughly 5 a
    // second; Discord does not count channel messages, so those come on top. Purge: threads
    // nobody else wrote in go whole (--threads), about 2 requests each; the rest 10 deletes a second.
    estimate: { import_minutes: Math.max(1, Math.ceil((messages / 100 + containers) / 5 / 60)), purge_hours: Math.ceil((guilds.reduce((sum, g) => sum + g.threads, 0) * 2 / 10 / 3600) * 10) / 10 },
  }
}

// --- import

// channels: only these channels (and their threads); categories still come along for the layout.
// privateThreads false: the servers' private threads stay on Discord (not listed, read or copied),
// in this run and every later one of those servers, until a run says true.
// layout: only the servers with their channels and threads, no messages.
// quick: only the chats Discord has something newer in than the last run read.
export type ImportOptions = { guilds: string[] | 'all'; layout?: boolean; quick?: boolean; channels?: string[]; archive?: string; files?: boolean; privateThreads?: boolean; log?: (line: string) => void }

export async function importDiscord(rest: DiscordRest, config: HubConfig, paths: HubPaths, options: ImportOptions): Promise<ImportReport> {
  const log = options.log ?? ((line: string) => console.log(line))
  const hub = new HubAdmin(config, paths)
  const dir = jobDir(paths, 'import')
  const progressFile = path.join(dir, 'progress.json')
  const reportFile = path.join(dir, 'report.json')
  const progress = readJson<Record<string, string[]>>(progressFile, {})
  const report: ImportReport = { started: new Date().toISOString(), finished: null, guilds: {}, secrets: [] }
  // The file holds what is known of every server, each from the last run that read it (a machine's bot, then another's,
  // one after the other), and the secrets seen in any run. What this function answers is this run alone.
  // Read anew at each write: another run may write its own servers meanwhile.
  const keep = () => {
    const earlier = readJson<Partial<ImportReport>>(reportFile, {})
    const secrets = new Map([...(earlier.secrets ?? []), ...report.secrets].map((s) => [JSON.stringify([s.kind, s.masked, s.channel, s.date]), s]))
    if (readToNow) writeJson(readToFile, readToNow)
    writeJson(reportFile, { ...report, guilds: { ...earlier.guilds, ...report.guilds }, secrets: [...secrets.values()] })
  }
  const secretSeen = new Set<string>()
  const twin = openTwin(paths)
  // A channel's messages on the hub, and the first prompts of threads started in it: those sit in
  // their own thread (the message a thread starts from has the thread's id).
  // A thread an agent of the hub's works in: the hub's bot draws the session there, and the
  // machine's Discord bot posts the same replies on Discord under other ids. Those stay out (they
  // would show every reply twice); what else Discord has in it comes across like any channel's:
  // a script posting with that bot's token, another app, people, and what the agent said while the
  // hub's bot was not there. Which posts of the machine's Discord bot are here already: replies.ts. Where that
  // bot is run by the hub's own Kimaki (connect.ts), all it said before that moment is history.
  const together = readSide(paths)
  const hubDb = openHubDb(paths)
  const hubBots = [config.botUserId, ...(await hubDb.execute('SELECT user_id FROM bot_users')).rows.map((r) => String(r['user_id']))]
  const live = async (channelId: string) => (await twin.execute({ sql: `SELECT 1 FROM Message WHERE channelId = ? AND authorId IN (${hubBots.map(() => '?').join(', ')}) LIMIT 1`, args: [channelId, ...hubBots] })).rows.length > 0
  const drawn = async (channelId: string, since: number): Promise<Drawn[]> => {
    const from = snowflakeAt(Math.max(since, snowflakeTime('0')))
    const rows = (await twin.execute({ sql: 'SELECT id, authorId, timestamp, type, content, components, embeds, attachments FROM Message WHERE channelId = ? AND (length(id), id) >= (?, ?)', args: [channelId, from.length, from] })).rows
    const theirs = await cameFromDiscord(rows.map((r) => String(r['id'])))
    return rows
      .filter((r) => !theirs.has(String(r['id'])))
      .map((r) => ({ at: Date.parse(String(r['timestamp'])), typed: !hubBots.includes(String(r['authorId'])), type: Number(r['type']), content: String(r['content']), components: JSON.parse(String(r['components'])), embeds: JSON.parse(String(r['embeds'])), attachments: JSON.parse(String(r['attachments'])) }))
  }
  const deletedOwn = async (channelId: string) => (await hubDb.execute({ sql: 'SELECT message_id FROM deleted_own WHERE channel_id = ?', args: [channelId] })).rows.map((r) => snowflakeTime(String(r['message_id'])))
  const cameFromDiscord = async (ids: string[]) => new Set((await hubDb.execute({ sql: "SELECT CAST(message_id AS TEXT) AS id FROM message_origins WHERE origin = 'discord' AND message_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))", args: [JSON.stringify(ids)] })).rows.map((r) => String(r['id'])))
  // Where the next run reads a thread from when a post was too new to say whether the hub's bot still draws it.
  const againFile = path.join(dir, 'read-again.json')
  const again = () => readJson<Record<string, string>>(againFile, {})
  const readAgain = (channelId: string, from: string | null) => {
    const { [channelId]: _before, ...others } = again()
    writeJson(againFile, from ? { ...others, [channelId]: from } : others)
  }
  const readToFile = path.join(dir, 'read-to.json')
  const readTo = () => (readToNow ??= readJson<Record<string, string>>(readToFile, {}))
  let readToNow: Record<string, string> | null = null
  // The newest message that came from Discord. One the hub's bots drew or somebody typed here is newer than what
  // Discord got just before it, and would hide that from every later run.
  const newestFromDiscord = async (channelId: string) => {
    for (let before = '9'.repeat(20); ;) {
      const ids = (await twin.execute({ sql: 'SELECT id FROM Message WHERE channelId = ? AND (length(id), id) < (?, ?) ORDER BY length(id) DESC, id DESC LIMIT 200', args: [channelId, before.length, before] })).rows.map((r) => String(r['id']))
      if (!ids.length) return '0'
      const theirs = await cameFromDiscord(ids)
      const newest = ids.find((id) => theirs.has(id))
      if (newest) return newest
      before = ids.at(-1)!
    }
  }
  // An agent of the hub's may answer in a thread before a run has read it. One that began here while both sides worked
  // has its first message from then; where that is later, what came before is still only on Discord.
  const fromItsStart = async (threadId: string) => {
    if (together) return snowflakeTime(threadId) >= together.since
    const first = (await twin.execute({ sql: 'SELECT id FROM Message WHERE channelId = ? ORDER BY length(id), id LIMIT 1', args: [threadId] })).rows[0]
    return first !== undefined && snowflakeTime(String(first['id'])) - snowflakeTime(threadId) <= REPLY_WINDOW
  }
  const hubIds = async (channelId: string) => new Set((await twin.execute({ sql: 'SELECT id FROM Message WHERE channelId = ? UNION SELECT m.id FROM Message m JOIN Channel t ON t.id = m.channelId WHERE m.id = t.id AND t.parentId = ?', args: [channelId, channelId] })).rows.map((r) => String(r['id'])))

  const app = await rest.maybe<{ flags?: number }>('/applications/@me')
  if (app && !((app.flags ?? 0) & MESSAGE_CONTENT)) log('Warning: this bot has no Message Content intent, so Discord sends empty text for other people\'s messages. Turn it on in the Discord developer portal (Bot, Privileged Gateway Intents) and run again.')

  // The servers this bot is in, told to the hub, so the owner's server check can say which bot
  // reaches a server the hub does not hold yet (discord-servers.ts).
  const own = await rest.servers()
  const me = await rest.maybe<{ id: string; username: string }>('/users/@me')
  if (own && me) await hub.call('POST', '/admin/discord/bot-servers', { bot: { id: me.id, name: me.username }, servers: own.map((g) => ({ id: g.id, name: g.name })) }).catch(() => {})
  // Who came from Discord goes by their name from there, unless they have one here already.
  const you = config.ownerDiscordIds?.[0] && (await rest.maybe<DiscordUser>(`/users/${config.ownerDiscordIds[0]}`))
  if (you) await hub.call('POST', '/admin/mirror/owner', withPicture(you)).catch(() => {})
  const ids = options.guilds === 'all' ? (own ?? []).map((g) => g.id) : options.guilds
  if (!ids.length) throw new Error('The bot is in no Discord server it can list. Pass the server id instead of all (vocorum discord scan shows them).')
  // Kept, and before anything is read: the next run may be one of all servers, by a timer.
  const leftFile = path.join(dir, 'private-threads-left.json')
  const left = new Set(readJson<string[]>(leftFile, []))
  if (options.privateThreads !== undefined) {
    for (const id of ids) {
      if (options.privateThreads) left.delete(id)
      else left.add(id)
    }
    writeJson(leftFile, [...left])
  }
  try {
    for (const guildId of ids) {
      const guild = await rest.get<Guild>(`/guilds/${guildId}`)
      log(`${guild.name}: reading channels and threads${left.has(guildId) ? ' (private threads stay on Discord)' : ''}`)
      await hub.call('POST', '/admin/mirror/guild', { id: guildId, name: guild.name })
      // Use the same validated, server-scoped identities as live routing. Never skip a person's post.
      const machineBots = new Set((await hub.call<{ ids: string[] }>('POST', '/admin/mirror/machine-bots', { guild_id: guildId })).ids)
      if (guild.icon) {
        const icon = await download(`https://cdn.discordapp.com/icons/${guildId}/${guild.icon}.png?size=256`)
        if (icon) await hub.call('POST', `/admin/mirror/guilds/${guildId}/icon`, icon, { raw: true }).catch(() => {})
      }
      const only = options.channels?.length ? new Set(options.channels) : null
      const listed = await guildChannels(rest, guildId, { every: true })
      // Voice channels come across as channels (the hub has voice); their text chat does not.
      const usable = listed.filter((c) => c.type === 4 || c.type === 2 || TEXT_TYPES.has(c.type))
      const asked = only ? usable.filter((c) => only.has(c.id) || (c.type === 4 && usable.some((x) => only.has(x.id) && x.parent_id === c.id))) : usable
      // A chat the bot may not read would stand here empty, as if its messages were lost. It comes with the run that may read
      // it, and its category with the first of its channels. One that is here already goes on.
      const shut = me && !options.archive && !options.layout ? await shutTo(rest, guild, asked, me.id) : new Set<string>()
      if (shut.size) for (const { id } of (await twin.execute({ sql: 'SELECT id FROM Channel WHERE guildId = ?', args: [guildId] })).rows) shut.delete(String(id))
      const outside = asked.filter((c) => shut.has(c.id)), comes = asked.filter((c) => !shut.has(c.id))
      const wanted = comes.filter((c) => c.type !== 4 || !outside.some((x) => x.parent_id === c.id) || comes.some((x) => x.parent_id === c.id))
      if (only && !wanted.some((c) => only.has(c.id))) throw new Error(`None of ${[...only].join(', ')} is a text channel the bot can see in ${guild.name}`)
      // What somebody deleted in the hub is not made again: the hub names it, and the run leaves it alone. A channel
      // asked for by its id is wanted again.
      const { deleted = [] } = (await hub.call<{ deleted?: string[] }>('POST', '/admin/mirror/channels', wanted.map((c) => ({ ...c, guild_id: guildId, ...(only?.has(c.id) && { wanted: true }) })))) ?? {}
      const channels = wanted.filter((c) => !deleted.includes(c.id)).map((c) => (c.parent_id && deleted.includes(c.parent_id) ? { ...c, parent_id: null } : c))
      const listedThreads = await listThreads(rest, guildId, channels, { privateThreads: !left.has(guildId) })
      // A server with thousands of agent sessions: in slices the hub takes in one request. The
      // Discord copies of hub threads (a session started in the hub, shown on Discord in a thread
      // of its own) are not brought in: the hub names them, and they are left out from here on.
      const copies = new Set<string>(), gone = new Set<string>(deleted)
      for (let i = 0; i < listedThreads.length; i += 100) {
        const answer = (await hub.call('POST', '/admin/mirror/channels', listedThreads.slice(i, i + 100).map((t) => ({ ...t, guild_id: guildId })))) as { copies?: string[]; deleted?: string[] } | undefined
        for (const id of answer?.copies ?? []) copies.add(id)
        for (const id of answer?.deleted ?? []) gone.add(id)
      }
      const threads = listedThreads.filter((t) => !copies.has(t.id) && !gone.has(t.id))
      if (gone.size) log(`${guild.name}: ${gone.size} deleted in the hub, left out (a channel named with --channels comes back)`)
      if (copies.size) log(`${guild.name}: ${copies.size} Discord ${copies.size === 1 ? 'thread is the copy' : 'threads are copies'} of hub threads, left out`)
      const done = new Set(progress[guildId] ?? [])
      const { community, listed: inServer } = await importStructure(rest, hub, guildId, guild, listed, channels, threads, config.ownerDiscordIds ?? [], log)
      if (options.layout) continue
      const stats: ImportReport['guilds'][string] = { name: guild.name, channels: channels.filter((c) => c.type !== 4 && c.type !== 2).length + outside.length, threads: threads.length, complete: 0, messages_created: 0, files_copied: 0, files_missing: 0, files_failed: 0, gaps: {}, unreadable: outside.map((c) => c.name ?? c.id), community }
      stats.whole = readJson<Partial<ImportReport>>(reportFile, {}).guilds?.[guildId]?.whole === true
      report.guilds[guildId] = stats
      // The chats people are in first: a whole history can take hours.
      const lately = (c: Channel) => BigInt(c.last_message_id ?? c.id)
      const containers = [...channels.filter((c) => c.type !== 4 && c.type !== 2), ...threads].sort((a, b) => (lately(a) > lately(b) ? -1 : lately(a) < lately(b) ? 1 : 0))
      let index = 0
      for (const c of containers) {
        if (options.quick && c.last_message_id && readTo()[c.id] === c.last_message_id && !again()[c.id]) {
          stats.complete++
          continue
        }
        // Said before the chat is read, whatever becomes of it: a run in which nothing is new would look like one that hangs.
        if (index > 0 && index % 25 === 0) log(`${guild.name}: ${index} of ${containers.length} channels and threads`)
        index++
        const agent = THREAD_TYPES.has(c.type) && (await live(c.id))
        if (agent) stats.live_threads = (stats.live_threads ?? 0) + 1
        // A channel finished in an earlier run only needs what came after the hub's newest message.
        const finished = done.has(c.id) || (agent && (await fromItsStart(c.id)))
        const seen = new Map<string, Message>()
        if (!finished) for (const m of readArchive(options.archive, guildId, c.id)) seen.set(m.id, m)
        const newest = finished ? await newestFromDiscord(c.id) : '0'
        const from = again()[c.id]
        const before = (a: string, b: string) => (BigInt(a) < BigInt(b) ? a : b)
        const after = from && BigInt(from) < BigInt(newest) ? from : finished ? newest : [...seen.keys()].reduce((a, b) => (BigInt(b) > BigInt(a) ? b : a), '0')
        const fresh = await pageAfter(rest, c.id, after)
        if (fresh === null) {
          stats.unreadable.push(c.name ?? c.id)
          continue
        }
        // Asked again once Discord was read: an agent may just have answered here.
        const works = agent || (THREAD_TYPES.has(c.type) && (together !== null || (await live(c.id))))
        const old = (m: Message) => together?.bot.id === m.author.id && snowflakeTime(m.id) < together.since
        const known = works ? await hubIds(c.id) : new Set<string>()
        const posts = works ? [...seen.values(), ...fresh].filter((m) => m.author.bot === true && !old(m) && machineBots.has(m.author.id) && !known.has(m.id)).map((m) => ({ ...m, attachments: withComponentFiles(m, { isCdn }) })) : []
        const stays = posts.length ? alreadyDrawn(posts, await drawn(c.id, Math.min(...posts.map((m) => snowflakeTime(m.id))) - LATE), await deletedOwn(c.id)) : new Set<string>()
        const waiting = posts.filter((m) => !stays.has(m.id) && Math.abs(Date.now() - snowflakeTime(m.id)) <= REPLY_WINDOW).map((m) => m.id)
        const next = waiting.length ? String(BigInt(waiting.reduce(before)) - 1n) : null
        // What waited in an earlier run goes over in this one: until it has, a run that is cut off is begun from there again.
        if (next) {
          stats.waiting = (stats.waiting ?? 0) + waiting.length
          readAgain(c.id, from ? before(from, next) : next)
        }
        for (const m of fresh) seen.set(m.id, m)
        for (const id of [...stays, ...waiting]) seen.delete(id)
        // Files shown only through components are the message's files too (mirror-files.ts).
        const messages = [...seen.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).map((m) => ({ ...m, attachments: withComponentFiles(m, { isCdn }) }))
        for (const m of messages) {
          for (const s of findSecrets(m)) {
            if (secretSeen.has(s.value)) continue
            secretSeen.add(s.value)
            report.secrets.push({ kind: s.kind, masked: mask(s.value), channel: c.name ?? c.id, date: m.timestamp?.slice(0, 10) ?? new Date(snowflakeTime(m.id)).toISOString().slice(0, 10) })
          }
        }
        const refused: string[] = [], leftOut: string[] = []
        stats.messages_created += await sendBatches(hub, messages, refused, leftOut)
        if (from) readAgain(c.id, next)
        if (refused.length) log(`${c.name ?? c.id}: ${refused.length} left as the hub has ${refused.length === 1 ? 'it' : 'them'} (${refused.slice(0, 5).join(', ')}${refused.length > 5 ? ', ...' : ''}): the hub has a message of its own under that id`)
        // Those are not in the hub: nothing to put a reaction or a file on.
        const taken = leftOut.length ? messages.filter((m) => !leftOut.includes(m.id)) : messages
        community.reactions += await copyReactions(rest, hub, taken)
        // Pins are read whole every run: an unpin on Discord changes no message the run fetches.
        // A pins list that cannot be read now is read on the next run: it never stops an import.
        const pins = await pinnedIds(rest, c.id).catch((error: Error) => {
          log(`${c.name ?? c.id}: pins not read this time (${error.message})`)
          return null
        })
        if (pins) await hub.call('POST', '/admin/mirror/pins', { channel_id: c.id, pinned: pins })
        community.stickers += messages.filter((m) => m.sticker_items?.length).length
        let filesFailed = 0
        if (options.files !== false) {
          const files = await copyFiles(rest, hub, c.id, taken, dir, c.parent_id)
          stats.files_copied += files.copied
          stats.files_missing += files.missing
          stats.files_failed += files.failed
          stats.files_refused = (stats.files_refused ?? 0) + files.refused
          filesFailed = files.failed
        }
        // Left out on purpose (a "started a thread" row of a copy): not missing.
        const have = await hubIds(c.id)
        for (const id of leftOut) have.add(id)
        const missing = messages.filter((m) => !have.has(m.id)).length
        // A channel is only done when every message and every file is on the hub: the purge relies on it.
        if (missing === 0 && filesFailed === 0) {
          if (finished) {
            if (agent) delete stats.gaps[c.id]
            stats.complete++
            if (c.last_message_id) readTo()[c.id] = c.last_message_id
            continue
          }
          done.add(c.id)
          stats.complete++
          if (c.last_message_id) readTo()[c.id] = c.last_message_id
          progress[guildId] = [...done]
          writeJson(progressFile, progress)
          delete stats.gaps[c.id]
        } else if (missing) stats.gaps[c.id] = { name: c.name ?? c.id, missing, expected: messages.length }
        keep()
      }
      // And the files of what the hub holds of this server and the run did not read: a thread that only shows one of the
      // hub's and came across before its link was known, and one that is gone from Discord, whose files are proven gone.
      const read = new Set(containers.map((c) => c.id))
      const unread = options.files === false ? [] : (await twin.execute({ sql: `SELECT id, parentId, type FROM Channel c WHERE guildId = ? AND EXISTS (SELECT 1 FROM Message m WHERE m.channelId = c.id AND m.attachments != '[]' AND (m.attachments LIKE '%discordapp%' OR m.attachments LIKE '%"missing":true%'))`, args: [guildId] })).rows
        .map((c) => ({ id: String(c['id']), parent: c['parentId'] === null ? null : String(c['parentId']), type: Number(c['type']) }))
        .filter((c) => !read.has(c.id) && (!only || only.has(c.id) || (c.parent !== null && only.has(c.parent))) && !(c.type === 12 && left.has(guildId)))
      for (const { id, parent } of unread) {
        const files = await copyFiles(rest, hub, id, [], dir, parent)
        stats.files_copied += files.copied
        stats.files_missing += files.missing
        stats.files_failed += files.failed
        stats.files_refused = (stats.files_refused ?? 0) + files.refused
      }
      community.private_thread_members = await copyThreadMembers(rest, hub, threads)
      community.emoji = await copyEmoji(rest, hub, guildId)
      // After the chats: whoever wrote in one was taken for a member.
      const wentAway = await whoLeft(rest, hub, guildId, inServer)
      if (wentAway.length) log(`${guild.name}: ${wentAway.length} ${wentAway.length === 1 ? 'person' : 'people'} left the server on Discord, and are out of it here (${wentAway.join(', ')})`)
      if (community.stickers) community.not_imported.push(`${community.stickers} messages with stickers: the sticker shows as its name`)
      await hub.call('POST', '/admin/mirror/finish', { threads: threads.map((t) => t.id), guild_id: guildId })
      await copyAvatars(hub, twin, guildId)
      stats.finished = new Date().toISOString()
      if (!options.quick && !options.channels?.length) stats.whole = true
      log(`${guild.name}: ${stats.complete} of ${containers.length} complete, ${stats.messages_created} new messages, ${stats.files_copied} files copied, ${stats.files_missing} already gone on Discord`)
      if (stats.live_threads) log(`${guild.name}: ${stats.live_threads} threads an agent of the hub's works in: what else Discord has in them came across, its replies are already there`)
      if (stats.waiting) log(`${guild.name}: ${stats.waiting} posts of the last minutes wait for the next run: the hub may be about to show them itself`)
      log(`${guild.name}: ${community.roles} roles, ${community.members ?? 'no'} members, permissions of ${community.overwrites} channels, ${community.reactions} reactions, ${community.emoji} custom emoji${community.private_threads ? `, ${community.private_threads} private threads (${community.private_thread_members} memberships)` : ''}`)
      for (const line of community.not_imported) log(`  not imported: ${line}`)
    }
  } finally {
    report.finished = new Date().toISOString()
    if (!options.layout) keep()
    twin.close()
    hubDb.close()
  }
  return report
}

// Our earlier archive format: <dir>/<guild>/<channel>.jsonl, one Discord message per line.
function readArchive(dir: string | undefined, guildId: string, channelId: string): Message[] {
  if (!dir) return []
  const file = path.join(dir, guildId, `${channelId}.jsonl`)
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Message)
}

// Every message after `after`, oldest first; null when the bot may not read the channel.
async function pageAfter(rest: DiscordRest, channelId: string, after: string): Promise<Message[] | null> {
  const out: Message[] = []
  for (;;) {
    const page = await rest.call<Message[]>('GET', `/channels/${channelId}/messages?limit=100&after=${after}`)
    if (page.status === 403) return out.length ? out : null
    if (!page.data || page.data.length === 0) return out
    out.push(...page.data)
    after = page.data.reduce((a, m) => (BigInt(m.id) > BigInt(a) ? m.id : a), after)
    if (page.data.length < 100) return out
  }
}

// refused: ids the hub left alone (they belong to a message of its own); said in the log, never fatal.
async function sendBatches(hub: HubAdmin, messages: Message[], refused: string[] = [], leftOut: string[] = []) {
  let created = 0
  let batch: Message[] = []
  let size = 0
  const flush = async () => {
    if (!batch.length) return
    const answer = await hub.call<{ created: number; refused?: string[]; left_out?: string[] }>('POST', '/admin/mirror/messages', batch)
    created += Number(answer.created ?? 0)
    refused.push(...(answer.refused ?? []))
    leftOut.push(...(answer.left_out ?? []))
    batch = []
    size = 0
    await hub.yieldToHub()
  }
  for (const m of messages) {
    const bytes = JSON.stringify(m).length
    if (batch.length >= 200 || size + bytes > 300_000) await flush()
    batch.push(m)
    size += bytes
  }
  await flush()
  return created
}

const CDN = new Set(['cdn.discordapp.com', 'media.discordapp.net'])
// A stand-in Discord (VOCORUM_DISCORD_API) serves its own files.
const standIn = (() => {
  try {
    return process.env['VOCORUM_DISCORD_API'] ? new URL(process.env['VOCORUM_DISCORD_API']).origin : null
  } catch {
    return null
  }
})()
const isCdn = (url: string | undefined) => {
  try {
    const u = new URL(url ?? '')
    return (u.protocol === 'https:' && CDN.has(u.hostname)) || u.origin === standIn
  } catch {
    return false
  }
}

// A picture the server shows (icon, avatar, emoji): small, read whole.
async function download(url: string): Promise<Buffer | null | 'gone'> {
  if (!isCdn(url)) return null
  try {
    const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) })
    if (res.status === 404 || res.status === 403) return 'gone'
    if (!res.ok) return null
    return Buffer.from(await res.arrayBuffer())
  } catch {
    return null
  }
}

// A message's file, of any size: to a file of the job's own, never whole into memory; the caller deletes it.
async function downloadFile(url: string, into: string): Promise<{ file: string; type?: string } | null | 'gone'> {
  if (!isCdn(url)) return null
  const file = path.join(into, `file-${process.pid}-${Math.random().toString(36).slice(2)}`)
  try {
    const answered = new AbortController()
    const timer = setTimeout(() => answered.abort(), 120_000)
    const res = await fetch(url, { redirect: 'error', signal: answered.signal }).finally(() => clearTimeout(timer))
    if (res.status === 404 || res.status === 403) return 'gone'
    if (!res.ok || !res.body) return null
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), fs.createWriteStream(file, { mode: 0o600 }))
    const type = res.headers.get('content-type')
    return { file, ...(type && { type }) }
  } catch {
    await fs.promises.rm(file, { force: true })
    return null
  }
}

// `parent`: the channel a thread is in. The message a thread started from is there on Discord, and in the thread here.
export async function copyFiles(rest: DiscordRest, hub: HubAdmin, channelId: string, messages: Message[], into: string, parent?: string | null) {
  const { files: left = [], copies = [] } = await hub.call<{ files?: Array<{ message_id: string; id: string; url: string; size: number | null }>; copies?: string[] }>('POST', '/admin/mirror/files-left', { channel_id: channelId })
  // A chat with one file that cannot be had is read whole again by every run: what the hub has of it is not fetched again.
  const wanted = new Set(left.map((f) => `${f.message_id}/${f.id}`))
  const all = messages.flatMap((m) => (m.attachments ?? []).map((a) => ({ message: m.id, a }))).filter(({ message, a }) => wanted.has(`${message}/${a.id}`) || !isDiscordCdn(a.url))
  // And what earlier runs left on Discord in messages not read again this time; no url: only the message can say.
  const tried = new Set(all.map(({ message, a }) => `${message}/${a.id}`))
  for (const f of left) if (!tried.has(`${f.message_id}/${f.id}`)) all.push({ message: f.message_id, a: { id: f.id, filename: '', url: f.url, ...(f.size !== null && { size: f.size }) } })
  const todo = all.filter(({ a }) => !a.url || isCdn(a.url))
  let copied = 0
  let missing = 0
  // A file that is not on Discord's file servers cannot be fetched: never silently skipped,
  // so the channel is not done and the purge keeps its message.
  let failed = all.length - todo.length
  let refused = 0
  // A file counts as gone only when its message says so: gone with its channel, gone itself, or without that file. A link
  // that answers "not found" may just be an old one. null: Discord did not say, as with a message that has nothing in it,
  // which is what a bot without the Message Content intent gets.
  type Said = Message | 'gone' | null
  const said = new Map<string, Said>()
  const noChannel = new Set<string>()
  const words = (m: Message): Said => (m.content || m.attachments?.length || m.embeds?.length || m.components?.length ? m : null)
  const asked = async (at: string, message: string): Promise<Said> => {
    if (noChannel.has(at)) return 'gone'
    const key = `${at}/${message}`
    if (!said.has(key)) {
      const answer = await rest.call<Message>('GET', `/channels/${at}/messages/${message}`)
      if (answer.code === 10003) noChannel.add(at)
      said.set(key, answer.data ? words(answer.data) : answer.code === 10003 || answer.code === 10008 ? 'gone' : null)
    }
    return said.get(key)!
  }
  // Discord answers for one message about once a second, so many are asked for as the pages they would be on. What a page
  // steps over is gone; a short page is not the end of the chat. An empty page says nothing (Discord also gives it to who may not read history): then one message is
  // asked for itself, and only its "gone" speaks for the rest.
  const askTogether = async (at: string, messages: string[]) => {
    let open = [...new Set(messages)].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))
    while (open.length > 2 && !noChannel.has(at)) {
      const page = await rest.call<Message[]>('GET', `/channels/${at}/messages?limit=100&after=${BigInt(open[0]!) - 1n}`)
      if (page.code === 10003) noChannel.add(at)
      const there = new Map((page.data ?? []).map((m) => [m.id, words(m)]))
      const known = page.data ? there.size > 0 || (await asked(at, open[0]!)) === 'gone' : false
      const end = there.size === 0 ? null : [...there.keys()].reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b))
      const past = (m: string) => end !== null && BigInt(m) > BigInt(end)
      for (const m of open) if (!past(m) && !said.has(`${at}/${m}`)) said.set(`${at}/${m}`, there.has(m) ? there.get(m)! : known ? 'gone' : null)
      open = open.filter(past)
    }
  }
  // Where Discord has a message: a thread of the hub is on Discord under its copies, and the message a thread started from
  // is in the channel above, or, in a forum, in the thread itself. Gone only when no place has it.
  const chats = copies.length ? copies : [channelId]
  for (const at of chats) await askTogether(at, todo.flatMap(({ message, a }) => (a.url ? [] : [message])))
  const again = async (message: string, id: string) => {
    let unsaid = false
    for (const at of message === channelId && parent && !copies.length ? [...chats, parent] : chats) {
      const now = await asked(at, message)
      if (now === null) unsaid = true
      if (now === null || now === 'gone') continue
      const file = withComponentFiles(now, { isCdn }).find((f) => f.id === id)
      // Its message still names it: whatever the file server answers, it is not gone.
      if (file) return downloadFile(file.url ?? '', into).then((got) => (got === 'gone' ? 'refused' : got))
    }
    return unsaid ? null : 'gone'
  }
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50)
    // Stored links expire; Discord hands out fresh ones for files it still has.
    const links = batch.flatMap(({ a }) => (a.url ? [a.url] : []))
    const refreshed = links.length ? await rest.call<{ refreshed_urls: Array<{ original: string; refreshed: string }> }>('POST', '/attachments/refresh-urls', { attachment_urls: links }) : null
    const fresh = new Map((refreshed?.data?.refreshed_urls ?? []).map((r) => [r.original, r.refreshed]))
    for (const { message, a } of batch) {
      let got: Awaited<ReturnType<typeof again>> = a.url ? await downloadFile(fresh.get(a.url) ?? a.url, into) : 'gone'
      if (got === 'gone') got = await again(message, a.id)
      if (!got || got === 'refused') { failed++; if (got) refused++; continue }
      const route = `/admin/mirror/attachments/${message}/${a.id}`
      try {
        const kept = await hub.call<{ missing?: boolean } | undefined>('POST', got === 'gone' ? `${route}/missing` : route, got === 'gone' ? {} : undefined, got === 'gone' ? {} : got)
        if (got === 'gone') missing++
        else if (kept?.missing) failed++
        else copied++
      } catch (error) {
        // 422: this file is not what its message says, so it stays on Discord. 404: its message was deleted meanwhile.
        if (!(error instanceof HubRefused) || ![404, 422].includes(error.status)) throw error
        console.log(`  ${error.message}`)
        if (error.status === 404) missing++
        else failed++
      } finally {
        if (got !== 'gone') await fs.promises.rm(got.file, { force: true })
      }
    }
  }
  return { copied, missing, failed, refused }
}

async function copyAvatars(hub: HubAdmin, twin: ReturnType<typeof openTwin>, guildId: string) {
  const users = await twin.execute({ sql: 'SELECT DISTINCT u.id, u.avatar FROM User u JOIN GuildMember g ON g.userId = u.id WHERE g.guildId = ? AND u.avatar IS NOT NULL', args: [guildId] })
  for (const row of users.rows) {
    const data = await download(`https://cdn.discordapp.com/avatars/${row['id']}/${row['avatar']}.png?size=256`)
    if (data && data !== 'gone') await hub.call('POST', `/admin/mirror/avatars/${row['id']}`, data, { raw: true }).catch(() => {})
  }
}

// --- community: roles, members, permissions, private threads, reactions, emoji

// Discord permissions the hub keeps but has no feature for (moderation tools, webhooks,
// events): shown in the report when a role or channel grants them.
const UNENFORCED: Record<string, bigint> = {
  'Kick and ban members': (1n << 1n) | (1n << 2n),
  'Timeout members': 1n << 40n,
  'Manage nicknames': 1n << 27n,
  'Manage webhooks': 1n << 29n,
  'Manage emoji and stickers': (1n << 30n) | (1n << 43n),
  'Manage events': 1n << 33n,
  'View audit log': 1n << 7n,
}
const ADMINISTRATOR = 1n << 3n
const CHANNEL_KIND: Record<number, string> = { 13: 'stage channels', 14: 'directory channels' }

export type Community = {
  roles: number
  admins: string[]
  members: number | null
  overwrites: number
  kept: { roles: number; members: number; overwrites: number }
  private_threads: number
  private_thread_members: number
  reactions: number
  emoji: number
  stickers: number
  forum_tags: number
  not_imported: string[]
}

// Every page of a list Discord pages with ?after=<id>; null when the bot may not read it.
// Who left the server on Discord leaves it here. Only Discord's own word about each of them counts: a list that
// is short, empty or refused says nothing.
async function whoLeft(rest: DiscordRest, hub: HubAdmin, guildId: string, listed: Set<string>): Promise<string[]> {
  const { ids } = await hub.call<{ ids: string[] }>('POST', `/admin/mirror/guilds/${guildId}/people`, {})
  const gone: string[] = []
  for (const id of ids) {
    if (!listed.has(id) && (await rest.call('GET', `/guilds/${guildId}/members/${id}`)).code === UNKNOWN_MEMBER) gone.push(id)
  }
  return gone.length ? (await hub.call<{ removed: string[] }>('POST', `/admin/mirror/guilds/${guildId}/people`, { gone })).removed : []
}
const UNKNOWN_MEMBER = 10007

async function pages<T>(rest: DiscordRest, route: string, size: number, idOf: (item: T) => string): Promise<T[] | null> {
  const out: T[] = []
  let after = '0'
  for (;;) {
    const page = await rest.maybe<T[]>(`${route}?limit=${size}&after=${after}`)
    if (page === null) return out.length ? out : null
    out.push(...page)
    if (page.length < size) return out
    after = idOf(page.at(-1)!)
  }
}

async function importStructure(rest: DiscordRest, hub: HubAdmin, guildId: string, guild: Guild, listed: Channel[], channels: Channel[], threads: Channel[], ownerDiscordIds: string[], log: (line: string) => void): Promise<{ community: Community; listed: Set<string> }> {
  const roles = (await rest.maybe<Role[]>(`/guilds/${guildId}/roles`)) ?? []
  const members = await pages<Member>(rest, `/guilds/${guildId}/members`, 1000, (m) => m.user.id)
  const out: Community = { roles: roles.length, admins: [], members: members?.length ?? null, overwrites: 0, kept: { roles: 0, members: 0, overwrites: 0 }, private_threads: threads.filter((t) => t.type === 12).length, private_thread_members: 0, reactions: 0, emoji: 0, stickers: 0, forum_tags: 0, not_imported: [] }
  const withOverwrites = channels.filter((c) => c.permission_overwrites?.length)
  out.overwrites = withOverwrites.length
  // Roles and channels in one request, members in slices the hub takes.
  const first = await hub.call<{ roles_kept: number; overwrites_kept: number; members_kept: number }>('POST', `/admin/mirror/guilds/${guildId}/structure`, { roles, members: [], channels: withOverwrites.map((c) => ({ id: c.id, permission_overwrites: c.permission_overwrites })) })
  out.kept.roles = first.roles_kept
  out.kept.overwrites = first.overwrites_kept
  for (let i = 0; members && i < members.length; i += 500) {
    const r = await hub.call<{ members_kept: number }>('POST', `/admin/mirror/guilds/${guildId}/structure`, { roles: [], channels: [], members: members.slice(i, i + 500).map((m) => ({ user: m.user, nick: m.nick ?? null, roles: m.roles, joined_at: m.joined_at })) })
    out.kept.members += r.members_kept
    await hub.yieldToHub()
  }

  // Who would be an administrator on the hub once invited.
  const byRole = new Map(roles.map((r) => [r.id, BigInt(r.permissions)]))
  const owners = new Set(ownerDiscordIds)
  const everyone = byRole.get(guildId) ?? 0n
  for (const m of members ?? []) {
    if (m.user.bot) continue
    const perms = m.roles.reduce((p, r) => p | (byRole.get(r) ?? 0n), everyone)
    if (perms & ADMINISTRATOR || m.user.id === guild.owner_id) out.admins.push(owners.has(m.user.id) ? 'you' : `${m.user.global_name ?? m.user.username} (@${m.user.username})`)
  }

  // What does not come across.
  const n = out.not_imported
  if (members === null && out.private_threads) n.push(`who is in ${out.private_threads} private threads (needs the Server Members intent too): until then only admins, people who manage threads and each thread's starter see them on the hub`)
  if (members === null) n.push('the member list: Discord only gives it to a bot with the Server Members intent (developer portal, your app, Bot, Privileged Gateway Intents). Without it, only people who wrote messages come across, with no roles. Turn it on and import again')
  // Roles people hold (not @everyone's defaults, not bots' own roles) and channel grants.
  const granted = [...roles.filter((r) => r.id !== guildId && !r.managed).map((r) => BigInt(r.permissions)), ...channels.flatMap((c) => (c.permission_overwrites ?? []).map((o) => BigInt(o.allow)))].reduce((a, b) => a | b, 0n)
  const unenforced = Object.entries(UNENFORCED).filter(([, bits]) => granted & bits).map(([name]) => name)
  if (unenforced.length) n.push(`permissions the hub keeps but has no feature for: ${unenforced.join(', ')}`)
  for (const [type, kind] of Object.entries(CHANNEL_KIND)) {
    const count = listed.filter((c) => c.type === Number(type)).length
    if (count) n.push(`${count} ${kind} in the server (the hub has voice channels, not these)`)
  }
  const voice = channels.filter((c) => c.type === 2).length
  if (voice) n.push(`text chat inside ${voice} voice channels (the channels themselves come across)`)
  out.forum_tags = channels.reduce((sum, c) => sum + (c.available_tags?.length ?? 0), 0)
  const slow = channels.filter((c) => (c.rate_limit_per_user ?? 0) > 0).length
  if (slow) n.push(`slow mode on ${slow} channels`)
  const nsfw = channels.filter((c) => c.nsfw).length
  if (nsfw) n.push(`the age-restricted mark on ${nsfw} channels`)
  const roleIcons = roles.filter((r) => r.icon || r.unicode_emoji).length
  if (roleIcons) n.push(`icons of ${roleIcons} roles`)
  const timeouts = (members ?? []).filter((m) => m.communication_disabled_until && Date.parse(m.communication_disabled_until) > Date.now()).length
  if (timeouts) n.push(`${timeouts} members' current timeouts`)
  const stickers = (await rest.maybe<unknown[]>(`/guilds/${guildId}/stickers`))?.length ?? 0
  if (stickers) n.push(`${stickers} custom stickers`)
  const events = (await rest.maybe<unknown[]>(`/guilds/${guildId}/scheduled-events`))?.length ?? 0
  if (events) n.push(`${events} scheduled events`)
  n.push('bans, invites, the audit log, AutoMod rules, onboarding questions and integrations (Discord-only)')
  if (out.kept.roles || out.kept.members || out.kept.overwrites) log(`${guild.name}: left as the hub has them (imported before): ${out.kept.roles} roles, ${out.kept.members} members, permissions of ${out.kept.overwrites} channels`)
  return { community: out, listed: new Set((members ?? []).map((m) => m.user.id)) }
}

// Who reacted with what: one request per emoji on each message with reactions (up to 100 people a request).
// Every pinned message id of a channel (Discord's paged pins list), or null when it cannot be read.
async function pinnedIds(rest: DiscordRest, channelId: string): Promise<string[] | null> {
  const ids: string[] = []
  let before = ''
  for (;;) {
    const page = await rest.maybe<{ items: Array<{ pinned_at: string; message: { id: string } }>; has_more: boolean }>(`/channels/${channelId}/messages/pins?limit=50${before && `&before=${encodeURIComponent(before)}`}`)
    if (!page) return ids.length ? ids : null
    for (const item of page.items) ids.push(item.message.id)
    if (!page.has_more || page.items.length === 0) return ids
    before = page.items.at(-1)!.pinned_at
  }
}

async function copyReactions(rest: DiscordRest, hub: HubAdmin, messages: Message[]) {
  const batch: Array<{ message_id: string; emoji: string; user_ids: string[] }> = []
  let count = 0
  for (const m of messages) {
    for (const r of m.reactions ?? []) {
      const param = r.emoji.id ? `${r.emoji.name}:${r.emoji.id}` : r.emoji.name
      if (!param) continue
      const users: string[] = []
      let after = '0'
      for (;;) {
        const page = await rest.maybe<User[]>(`/channels/${m.channel_id}/messages/${m.id}/reactions/${encodeURIComponent(param)}?limit=100&after=${after}`)
        if (!page?.length) break
        users.push(...page.map((u) => u.id))
        if (page.length < 100) break
        after = page.at(-1)!.id
      }
      if (!users.length) continue
      batch.push({ message_id: m.id, emoji: r.emoji.id ? `<${r.emoji.animated ? 'a' : ''}:${r.emoji.name}:${r.emoji.id}>` : r.emoji.name!, user_ids: users })
      count += users.length
    }
    if (batch.length >= 200) await hub.call('POST', '/admin/mirror/reactions', batch.splice(0))
  }
  if (batch.length) await hub.call('POST', '/admin/mirror/reactions', batch)
  return count
}

// Private threads: who is in each, so only they see it on the hub.
async function copyThreadMembers(rest: DiscordRest, hub: HubAdmin, threads: Channel[]) {
  const list: Array<{ thread_id: string; user_ids: string[] }> = []
  for (const t of threads.filter((t) => t.type === 12)) {
    const members = await pages<{ user_id: string }>(rest, `/channels/${t.id}/thread-members`, 100, (m) => m.user_id)
    if (members?.length) list.push({ thread_id: t.id, user_ids: members.map((m) => m.user_id) })
  }
  if (!list.length) return 0
  return Number((await hub.call<{ added: number }>('POST', '/admin/mirror/thread-members', list)).added ?? 0)
}

async function copyEmoji(rest: DiscordRest, hub: HubAdmin, guildId: string) {
  let copied = 0
  for (const e of (await rest.maybe<Emoji[]>(`/guilds/${guildId}/emojis`)) ?? []) {
    const data = await download(`${standIn ?? 'https://cdn.discordapp.com'}/emojis/${e.id}.${e.animated ? 'gif' : 'png'}?size=128`)
    if (!data || data === 'gone') continue
    await hub.call('POST', `/admin/mirror/guilds/${guildId}/emoji/${e.id}?name=${encodeURIComponent(e.name)}&animated=${e.animated ? 1 : 0}`, data, { raw: true }).then(() => copied++, () => {})
  }
  return copied
}

export { THREAD_TYPES }
