// A Discord community's shape on the hub: roles, members and their roles,
// channel permission overwrites, who is in each private thread, reactions and
// custom emoji. The importer sends these through /admin/mirror/*.
//
// The first import of each thing sets it as Discord has it. Later imports only
// add what is new: a role, member or channel the owner already has on the hub
// keeps what the hub says, so a role taken away on the hub is never handed back
// by the next import. What differs is counted for the report.

import type http from 'node:http'
import path from 'node:path'
import { generateSnowflake } from 'discord-digital-twin/src'
import { parseTags, readAppliedTags, readAvailableTags, type ForumTag } from 'discord-digital-twin/src/forum-tags'
import { channelToAPI, messageToAPI } from 'discord-digital-twin/src/serializers'
import { snowflakeTime } from './discord/rest.ts'
import { keepsFromAgents, P } from './access.ts'
import { attemptOf } from './attempts.ts'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { hubUserOfDiscord } from './config.ts'
import type { Hub } from './hub.ts'
import { withoutPass } from './passes.ts'
import { imageType, writeImage } from './settings.ts'
import { cutTo } from './signs.ts'

const FORUMS = new Set([15, 16])
const WELCOME_TTL_MS = 24 * 3600_000
// A guest's code: he signs in on one device, the day he is told (guests.ts).
const GUEST_TTL_MS = 24 * 60 * 60_000

/** Someone who is signed in somewhere gets a new code only in exchange for those devices. */
export class StillSignedIn extends HttpError {
  readonly reason = 'signed-in'
  constructor(readonly devices: number) {
    super(409, 'They are signed in on a device. A new code signs it out.')
  }
}

type Role = { id: string; name: string; color?: number; hoist?: boolean; position?: number; permissions?: string; managed?: boolean; mentionable?: boolean; flags?: number }
type Member = { user: { id: string; username?: string; global_name?: string | null; avatar?: string | null; bot?: boolean }; nick?: string | null; roles?: string[]; joined_at?: string }
type Overwrite = { id: string; type: number; allow: string; deny: string }
const ID = /^\d{1,20}$/

export type StructureInput = { roles: Role[]; members: Member[]; channels: Array<{ id: string; permission_overwrites?: Overwrite[] }> }

export class Community {
  private ready: Promise<void> | null = null

  constructor(private readonly hub: Hub) {}

  private get prisma() {
    return this.hub.twin.prisma
  }

  private get db() {
    return this.hub.store.db
  }

  private init() {
    this.ready ??= (async () => {
      // What an import set once (kind: role, member, overwrites); later imports leave those alone.
      // invited: let in on the hub, so their place does not follow Discord. left: gone, from Discord or from the hub.
      // barred: kept from the agents by a role as they left; it is theirs again when they come back.
      await this.db.execute('CREATE TABLE IF NOT EXISTS discord_imported (kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (kind, id))')
      await this.db.execute('CREATE TABLE IF NOT EXISTS guild_emoji (id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, name TEXT NOT NULL, animated INTEGER NOT NULL DEFAULT 0)')
    })()
    return this.ready
  }

  /** Whether this person's place in one of these servers came with an import, so Discord has it too. */
  async cameFromDiscord(userId: string, guildIds: string[]) {
    await this.init()
    const keys = guildIds.map((g) => `${g}:${userId}`)
    const letIn = await this.imported('invited', keys)
    return [...(await this.imported('member', keys))].some((key) => !letIn.has(key))
  }

  private async imported(kind: string, ids: string[]) {
    if (!ids.length) return new Set<string>()
    const rows = await this.db.execute({ sql: 'SELECT id FROM discord_imported WHERE kind = ? AND id IN (SELECT value FROM json_each(?))', args: [kind, JSON.stringify(ids)] })
    return new Set(rows.rows.map((r) => String(r['id'])))
  }

  private async mark(kind: string, ids: string[]) {
    if (ids.length) await this.db.batch(ids.map((id) => ({ sql: 'INSERT OR IGNORE INTO discord_imported (kind, id) VALUES (?, ?)', args: [kind, id] })), 'write')
  }

  // Whose place in a server follows Discord: people, but for the owner and for those somebody let in here. Before 23 Dec
  // 2026 that was not marked: whoever has a way in here and was in no member list of Discord's counts as let in.
  async people(guildId: string): Promise<string[]> {
    await this.init()
    const rows = await this.prisma.guildMember.findMany({ where: { guildId, userId: { not: this.hub.options.config.ownerUserId }, user: { bot: false } }, select: { userId: true } })
    const keys = rows.map((r) => `${guildId}:${r.userId}`)
    const [letIn, listed, wayIn] = [await this.imported('invited', keys), await this.imported('member', keys), await this.hub.store.everLetIn()]
    return rows.map((r) => r.userId).filter((id) => !letIn.has(`${guildId}:${id}`) && (listed.has(`${guildId}:${id}`) || !wayIn.has(id)))
  }

  // People Discord itself says are no longer in this server. What they wrote stays; a message of theirs that
  // is copied later does not bring them back (mirror.ts user), being in the server's member list again does.
  async gone(guildId: string, ids: string[]) {
    const theirs = new Set(await this.people(guildId))
    const removed = [...new Set(ids)].filter((id) => theirs.has(id))
    for (const userId of removed) {
      await this.leaves(guildId, userId)
      await this.unmark('member', [`${guildId}:${userId}`])
    }
    return { removed }
  }

  // What is kept of it is written first: a person already gone is not there to be removed again.
  async leaves(guildId: string, userId: string, also: string[] = []) {
    await this.init()
    const barred = (await this.barOf(guildId, userId)).length ? ['barred'] : []
    await this.db.batch(['left', ...barred, ...also].map((kind) => ({ sql: 'INSERT OR IGNORE INTO discord_imported (kind, id) VALUES (?, ?)', args: [kind, `${guildId}:${userId}`] })), 'write')
    await this.hub.twin.removeGuildMember({ guildId, userId })
    // Access ends now, not when the removal's event is next dispatched.
    this.hub.access.invalidate()
  }

  // Taken out on the hub: a later import does not bring them back either.
  async removedHere(guildId: string, userId: string) {
    // Put back later (comesBack), they are what they were: 'member' alone would hand their place to Discord.
    const follows = (await this.people(guildId)).includes(userId) || (await this.hasLeft(guildId, userId))
    await this.leaves(guildId, userId, follows ? ['member'] : ['invited', 'member'])
  }

  // Let in by an invite: with nothing of a time before. The roles went with the membership; rights given to them alone, and
  // private threads they were in, go here (an Undo of End access puts all of it back by itself: comesBack).
  async letIn(guildId: string, userId: string) {
    await this.init()
    if (!(await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId } } }))) {
      const channels = await this.prisma.channel.findMany({ where: { guildId }, select: { id: true, type: true } })
      const here = new Set(channels.map((c) => c.id))
      for (const [channel, list] of await this.hub.store.overwrites()) {
        const own = here.has(channel) && list.find((o) => o.type === 1 && o.id === userId)
        // What was shut to them alone stays shut: gone, they would see more than before.
        if (own) await this.hub.store.setOverwrite(channel, own.deny === '0' ? { id: userId, remove: true } : { ...own, allow: '0' })
      }
      await this.prisma.threadMember.deleteMany({ where: { userId, channelId: { in: channels.filter((c) => c.type === 12).map((c) => c.id) } } })
      this.hub.access.invalidate()
    }
    await this.mark('invited', [`${guildId}:${userId}`])
    await this.comesBack(guildId, userId)
  }

  /** A new person of this hub, let into a server. `before` is given the id: what is written by it means nothing until the
   *  person is there, and once they are there nothing of it is missing. */
  async bringIn(guildId: string, name: { username: string; globalName: string | null }, before?: (id: string) => Promise<void>, id = generateSnowflake()): Promise<string> {
    await this.init()
    await before?.(id)
    await this.mark('invited', [`${guildId}:${id}`])
    await this.hub.twin.createUser({ id, ...name, guildId })
    this.hub.access.invalidate()
    return id
  }

  // As it was before they left: let in here, or following Discord.
  async comesBack(guildId: string, userId: string) {
    await this.init()
    await this.unmark('left', [`${guildId}:${userId}`])
    await this.hub.twin.addGuildMember({ guildId, userId, roles: await this.barOf(guildId, userId) })
    await this.unmark('barred', [`${guildId}:${userId}`])
  }

  private async bars(guildId: string) {
    return (await this.prisma.role.findMany({ where: { guildId }, select: { id: true, name: true } })).filter((r) => keepsFromAgents(r.name)).map((r) => r.id)
  }

  // Whom the hub's owner kept from the agents stays kept from them, by leaving and being let in again or by a copy of his place on Discord.
  private async barOf(guildId: string, userId: string) {
    const bars = await this.bars(guildId)
    const member = await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId } }, select: { roles: true } })
    const held = member ? (JSON.parse(member.roles) as string[]).filter((id) => bars.includes(id)) : []
    return held.length ? held : (await this.imported('barred', [`${guildId}:${userId}`])).size ? bars.slice(0, 1) : []
  }

  private async unmark(kind: string, ids: string[]) {
    if (ids.length) await this.db.batch(ids.map((id) => ({ sql: 'DELETE FROM discord_imported WHERE kind = ? AND id = ?', args: [kind, id] })), 'write')
  }

  async hasLeft(guildId: string, userId: string) {
    await this.init()
    return (await this.imported('left', [`${guildId}:${userId}`])).size > 0
  }

  // The owner's Discord accounts are the hub owner.
  private userId(discordId: string) {
    return hubUserOfDiscord(this.hub.options.config, discordId)
  }

  async structure(guildId: string, input: StructureInput) {
    await this.init()
    if (!this.hub.guildIds.has(guildId)) throw new HttpError(404, 'Unknown guild: mirror it first')
    const out = { roles_added: 0, roles_kept: 0, members_added: 0, members_kept: 0, overwrites_set: 0, overwrites_kept: 0 }

    // Roles, @everyone (the guild's own id) included.
    const roles = (input.roles ?? []).filter((r) => ID.test(r.id) && typeof r.name === 'string')
    const rolesDone = await this.imported('role', roles.map((r) => r.id))
    for (const r of roles) {
      if (rolesDone.has(r.id)) {
        out.roles_kept++
        continue
      }
      const existing = await this.prisma.role.findUnique({ where: { id: r.id } })
      if (existing && existing.guildId !== guildId) throw new HttpError(409, `Role ${r.id} belongs to another guild`)
      const data = { name: r.name.slice(0, 100), color: r.color ?? 0, hoist: r.hoist ?? false, position: r.position ?? 0, permissions: /^\d{1,20}$/.test(r.permissions ?? '') ? r.permissions! : '0', managed: r.managed ?? false, mentionable: r.mentionable ?? false, flags: r.flags ?? 0 }
      await this.prisma.role.upsert({ where: { id: r.id }, create: { id: r.id, guildId, ...data }, update: data })
      out.roles_added++
    }
    await this.mark('role', roles.filter((r) => !rolesDone.has(r.id)).map((r) => r.id))
    const known = new Set((await this.prisma.role.findMany({ where: { guildId }, select: { id: true } })).map((r) => r.id))

    // Members: a person or bot with their roles and nickname. The owner keeps the hub's view of themself.
    const owner = this.hub.options.config.ownerUserId
    const members = (input.members ?? []).filter((m) => ID.test(m.user?.id ?? ''))
    const keys = members.map((m) => `${guildId}:${this.userId(m.user.id)}`)
    const membersDone = await this.imported('member', keys)
    for (const m of members) {
      const id = this.userId(m.user.id)
      if (id === owner) continue
      if (membersDone.has(`${guildId}:${id}`)) {
        out.members_kept++
        continue
      }
      await this.hub.twin.mirrorUser({ id, username: m.user.username ?? 'unknown', globalName: m.user.global_name ?? null, avatar: m.user.avatar ?? null, bot: m.user.bot ?? false })
      const data = { nick: m.nick ?? null, roles: JSON.stringify([...new Set([...(m.roles ?? []).filter((r) => known.has(r) && r !== guildId), ...(await this.barOf(guildId, id))])]), ...(m.joined_at && { joinedAt: new Date(m.joined_at) }) }
      await this.prisma.guildMember.upsert({ where: { guildId_userId: { guildId, userId: id } }, create: { guildId, userId: id, ...data }, update: data })
      out.members_added++
    }
    const joined = keys.filter((k) => !membersDone.has(k) && !k.endsWith(`:${owner}`))
    await this.mark('member', joined)
    await this.unmark('left', joined)
    await this.unmark('barred', joined)
    await this.unmark('invited', joined)

    // Channel overwrites, on channels of this guild only.
    const channels = (input.channels ?? []).filter((c) => ID.test(c.id))
    const inGuild = new Set((await this.prisma.channel.findMany({ where: { id: { in: channels.map((c) => c.id) }, guildId }, select: { id: true } })).map((c) => c.id))
    const overwritesDone = await this.imported('overwrites', channels.map((c) => c.id))
    for (const c of channels) {
      if (!inGuild.has(c.id)) continue
      if (overwritesDone.has(c.id)) {
        out.overwrites_kept++
        continue
      }
      for (const o of c.permission_overwrites ?? []) {
        if (!ID.test(o.id) || ![0, 1].includes(o.type) || !ID.test(String(o.allow)) || !ID.test(String(o.deny))) continue
        await this.hub.store.setOverwrite(c.id, { id: o.type === 1 ? this.userId(o.id) : o.id, type: o.type as 0 | 1, allow: String(o.allow), deny: String(o.deny) })
        out.overwrites_set++
      }
    }
    await this.mark('overwrites', channels.filter((c) => inGuild.has(c.id) && !overwritesDone.has(c.id)).map((c) => c.id))
    if (out.roles_added || out.members_added || out.overwrites_set) this.hub.events.importedServer(guildId)
    this.hub.access.invalidate()
    return out
  }

  // Who is in each private thread: only they (and people who manage threads) see it.
  async threadMembers(list: Array<{ thread_id: string; user_ids: string[] }>) {
    let added = 0
    for (const { thread_id, user_ids } of list ?? []) {
      const thread = ID.test(thread_id) ? await this.prisma.channel.findUnique({ where: { id: thread_id } }) : null
      if (!thread) continue
      for (const raw of user_ids ?? []) {
        if (!ID.test(raw)) continue
        const userId = this.userId(raw)
        if (!(await this.prisma.user.findUnique({ where: { id: userId } }))) continue
        await this.prisma.threadMember.upsert({ where: { channelId_userId: { channelId: thread_id, userId } }, create: { channelId: thread_id, userId }, update: {} })
        await this.hub.api.threadRejoined(userId, thread)
        if (thread.guildId) this.hub.events.importedServer(thread.guildId)
        added++
      }
    }
    this.hub.access.invalidate()
    return { added }
  }

  // Reactions with who reacted. emoji: the character, or <:name:id> for a custom one.
  async reactions(list: Array<{ message_id: string; emoji: string; user_ids: string[] }>) {
    let added = 0
    for (const { message_id, emoji, user_ids } of list ?? []) {
      if (!ID.test(message_id) || typeof emoji !== 'string' || !emoji || emoji.length > 100) continue
      const message = await this.prisma.message.findUnique({ where: { id: message_id }, select: { channelId: true } })
      if (!message) continue
      for (const raw of user_ids ?? []) {
        if (!ID.test(raw)) continue
        const userId = this.userId(raw)
        await this.prisma.reaction.upsert({ where: { messageId_userId_emoji: { messageId: message_id, userId, emoji } }, create: { messageId: message_id, userId, emoji }, update: {} })
        this.hub.events.importedHistory(message.channelId)
        added++
      }
    }
    return { added }
  }

  private emojiFile(id: string) {
    return path.join(this.hub.options.paths.media, `emoji-${id.replace(/\D/g, '')}`)
  }

  async saveEmoji(guildId: string, id: string, name: string, animated: boolean, data: Buffer) {
    await this.init()
    if (!this.hub.guildIds.has(guildId)) throw new HttpError(404, 'Unknown guild')
    if (!ID.test(id) || !/^\w{1,64}$/.test(name)) throw new HttpError(400, 'Bad emoji')
    if (!imageType(data)) throw new HttpError(400, 'Send a PNG, GIF or WebP image')
    writeImage(this.emojiFile(id), data)
    await this.db.execute({ sql: 'INSERT INTO guild_emoji (id, guild_id, name, animated) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, animated = excluded.animated', args: [id, guildId, name, animated ? 1 : 0] })
    this.hub.events.importedServer(guildId)
    return { id, name }
  }

  // The hub's copy of a custom emoji, for anyone signed in (emoji are not secret, and a
  // message can show one from a server the viewer is not in, as on Discord).
  serveEmoji(req: http.IncomingMessage, res: http.ServerResponse, id: string) {
    if (!ID.test(id)) throw new HttpError(404, 'No emoji')
    this.hub.settings.serveImage(req, res, this.emojiFile(id))
  }

  // A new post in a forum: a thread whose opening message has the thread's id, as on Discord.
  // With the app's attempt id it is made once: asked for again, it is the same post, and one the hub stopped
  // in the middle of gets its first message.
  async forumPost(v: Viewer, forumId: string, body: Record<string, unknown>) {
    const forum = await this.prisma.channel.findUnique({ where: { id: forumId } })
    if (!forum || !FORUMS.has(forum.type) || !(await this.hub.access.can(v.userId, forumId, P.VIEW_CHANNEL))) throw new HttpError(404, 'Unknown forum')
    if (!(await this.hub.access.can(v.userId, forumId, P.SEND_MESSAGES))) throw new HttpError(403, 'You cannot post in this forum')
    const name = typeof body['name'] === 'string' ? cutTo(body['name'].trim(), 100) : ''
    const content = typeof body['content'] === 'string' ? withoutPass(body['content']) : ''
    if (!name) throw new HttpError(400, 'A post needs a title (name)')
    if (!content.trim()) throw new HttpError(400, 'A post needs a first message (content)')
    return this.hub.attempts.make(v.userId, attemptOf(body['attempt']), [forumId, name, content, body['applied_tags']], generateSnowflake(), async (id) => {
      const made = await this.prisma.channel.findUnique({ where: { id } })
      const thread = made ? channelToAPI(made) : await this.hub.twin.mirrorChannel({ id, guildId: forum.guildId!, type: 11, name, parentId: forumId, ownerId: v.userId, appliedTags: await this.postTags(v, forumId, body['applied_tags'] ?? [], []) })
      const first = made && (await this.prisma.message.findUnique({ where: { id } }))
      if (first) return { thread: { ...thread, owner_id: v.userId }, message: messageToAPI(first, await this.prisma.user.findUniqueOrThrow({ where: { id: first.authorId } }), forum.guildId ?? undefined) }
      await this.hub.twin.simulateThreadMember({ channelId: id, userId: v.userId, joined: true })
      const message = await this.hub.twin.simulateUserMessage({ id, channelId: id, userId: v.userId, content })
      this.hub.access.invalidate()
      return { thread: { ...thread, owner_id: v.userId, member_count: 1 }, message }
    })
  }

  // A forum's new tags, as Discord's available_tags: up to 20, each { id?, name, emoji_id?, emoji_name?, moderated? }.
  async forumTags(forumId: string, value: unknown) {
    const forum = await this.prisma.channel.findUniqueOrThrow({ where: { id: forumId } })
    if (!FORUMS.has(forum.type)) throw new HttpError(400, 'Only a forum has tags')
    // One taken away by mistake comes back with its id: the posts that have it keep it.
    const tags = readAvailableTags(value, parseTags<ForumTag[]>(forum.availableTags, []), { keepIds: true })
    if (typeof tags === 'string') throw new HttpError(400, tags)
    return tags
  }

  // A post's tags (up to 5 of its forum's). Adding or removing a moderated tag needs Manage Threads, as on Discord.
  async postTags(v: Viewer, forumId: string | null, value: unknown, before: string[]) {
    const forum = forumId ? await this.prisma.channel.findUnique({ where: { id: forumId } }) : null
    if (!forum || !FORUMS.has(forum.type)) throw new HttpError(400, 'Only posts in a forum have tags')
    const available = parseTags<ForumTag[]>(forum.availableTags, [])
    const ids = readAppliedTags(value, available)
    if (typeof ids === 'string') throw new HttpError(400, ids)
    const changed = [...ids.filter((id) => !before.includes(id)), ...before.filter((id) => !ids.includes(id))]
    if (available.some((t) => t.moderated && changed.includes(t.id)) && !(await this.hub.access.can(v.userId, forum.id, P.MANAGE_THREADS))) throw new HttpError(403, 'Only people with Manage Threads can apply that tag')
    return ids
  }

  /** Whom an invitation made and who never came: no device ever, in no server, no code that works, and nothing said. Nobody
   *  meets them again, but in the list of people and as a name that is taken. Somebody from Discord was here before the code. */
  async forgetNeverCame(): Promise<number> {
    const asked = (await this.db.execute({ sql: `SELECT user_id, min(created_at) AS at FROM pairings WHERE user_id IS NOT NULL AND user_id NOT LIKE 'guild:%' AND user_id != ?1
      AND user_id NOT IN (SELECT user_id FROM pairings WHERE user_id IS NOT NULL AND (used_at IS NOT NULL OR expires_at > ?2))
      AND user_id NOT IN (SELECT user_id FROM devices WHERE user_id IS NOT NULL) AND user_id NOT IN (SELECT user_id FROM guests)
      AND user_id NOT IN (SELECT user_id FROM profiles WHERE tailscale_login IS NOT NULL)
      AND user_id NOT IN (SELECT user_a FROM dm_channels UNION SELECT user_b FROM dm_channels) GROUP BY user_id`, args: [this.hub.options.config.ownerUserId, Date.now()] })).rows
      .filter((r) => r['at'] != null && Math.abs(Number(r['at']) - snowflakeTime(String(r['user_id']))) < 60_000).map((r) => String(r['user_id']))
    let gone = 0
    for (const id of asked) {
      const of = { where: { userId: id } }
      if (await this.hub.store.openCode(id) || await this.prisma.guildMember.count(of) || await this.prisma.threadMember.count(of) || await this.prisma.reaction.count(of) || await this.prisma.message.findFirst({ where: { authorId: id }, select: { id: true } })) continue
      gone += (await this.prisma.user.deleteMany({ where: { id, bot: false } })).count
      await this.db.batch(['pairings', 'profiles'].map((table) => ({ sql: `DELETE FROM ${table} WHERE user_id = ?`, args: [id] })), 'write')
    }
    if (gone) console.log(`[people] ${gone} invited who never came ${gone === 1 ? 'was' : 'were'} taken out`)
    return gone
  }

  // People who have never had a device: imported from Discord, or invited and not yet joined.
  async pending(): Promise<Set<string>> {
    const joined = new Set((await this.hub.store.listDevices()).map((d) => this.hub.userOf(d)))
    const users = await this.prisma.user.findMany({ where: { bot: false }, select: { id: true } })
    return new Set(users.map((u) => u.id).filter((id) => !joined.has(id) && id !== this.hub.options.config.ownerUserId && !this.hub.friends.is(id)))
  }

  /** Their first device has come: whoever sees them is told, or a list that stands open says "not yet" on. The code is
   *  spent and the device signed in by now: a word that could not be told must not make that look failed. */
  async arrived(userId: string | null) {
    try {
      if (!userId || (await this.hub.store.listDevices()).filter((d) => d.userId === userId).length !== 1) return
      this.hub.events.send('USER_UPDATE', { ...(await this.hub.settings.profile(userId)), pending: false, discord: false }, { users: await this.hub.access.peers(userId) })
    } catch (error) {
      console.error('[people] that somebody joined was not told', error)
    }
  }

  // Of those, the people a machine's mirror brought from Discord: members of a guild a machine mirrors
  // (not the hub's own, not the Admin server). The hub has no Discord presence for them, so they are
  // "on Discord", never "offline" (X057).
  async onDiscord(pending: Set<string>): Promise<Set<string>> {
    if (!pending.size) return new Set()
    const copied = await this.copiedGuilds()
    if (!copied.length) return new Set()
    const members = await this.prisma.guildMember.findMany({ where: { guildId: { in: copied }, userId: { in: [...pending] } }, select: { userId: true } })
    return new Set(members.map((m) => m.userId))
  }

  /** The bots brought from Discord that no computer of the hub is known to be. Whether one runs is not known here: it is on
   *  Discord, as a person is, and never "offline", which would say that somebody's computer is off while it works. */
  async botsOnDiscord(): Promise<Set<string>> {
    const copied = await this.copiedGuilds()
    if (!copied.length) return new Set()
    const members = await this.prisma.guildMember.findMany({ where: { guildId: { in: copied }, user: { bot: true } }, select: { userId: true } })
    const ours = new Set([this.hub.options.config.botUserId, ...[...(await this.hub.store.botUsers()).values()].map((u) => u.userId), ...Object.values(await this.hub.mirror.machineBots()).map((b) => b.discord_user_id)])
    return new Set(members.map((m) => m.userId).filter((id) => !ours.has(id)))
  }

  // The servers copied from Discord: those a machine mirrors, and those an import brought, which no machine need be in.
  // The home counts as the hub's own only when the hub made it; a home chosen from the servers
  // it holds may be one copied from Discord (home-server.ts).
  private async copiedGuilds(): Promise<string[]> {
    const { guildId, adminGuildId, homeChosen } = this.hub.options.config
    const own = new Set([homeChosen ? null : guildId, adminGuildId].filter(Boolean))
    const mirrored = new Set([...(await this.hub.store.botGuilds()).values()].flat())
    const rest = this.hub.guilds.map((g) => g.id).filter((id) => !own.has(id) && !mirrored.has(id))
    if (rest.length) {
      const channels = await this.prisma.channel.findMany({ where: { guildId: { in: rest }, parentId: null }, select: { id: true, guildId: true } })
      const came = await this.hub.store.cameFromDiscord(channels.map((c) => c.id))
      for (const c of channels) if (c.guildId && came.has(c.id)) mirrored.add(c.guildId)
    }
    return [...mirrored].filter((id) => !own.has(id))
  }

  async inAServer(userId: string) {
    return (await this.prisma.guildMember.count({ where: { userId, guildId: { in: [...this.hub.guildIds] } } })) > 0
  }

  // A code for someone's next device, from the owner's own device or typed by him on the hub's computer (vocorum welcome,
  // vocorum invite --again, vocorum pair --person; the admin agent may run none of them, admin.ts): not joined yet, signed
  // out everywhere, or the only phone is lost. Earlier unused codes of theirs stop working, and `again`, asked of him where
  // they are still signed in, signs those devices out: a code never makes a second hand on an account that its owner does
  // not see. `device`: its name, and for how long the code works.
  async welcome(v: Viewer, userId: string, again = false, device?: { name: string; ttlMs: number }) {
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner can welcome people')
    const user = await this.prisma.user.findUnique({ where: { id: userId } })
    if (!user || user.bot || this.hub.friends.is(userId)) throw new HttpError(404, 'Unknown person')
    if (userId === this.hub.options.config.ownerUserId) throw new HttpError(409, 'A device of your own is added with Add a device')
    const guest = this.hub.guests.is(userId)
    if (guest && !(this.hub.guests.on && this.hub.guests.here(userId))) throw new HttpError(404, 'Unknown person')
    // Ended: he is let into a server first (an invite), or the code would open an empty hub. A guest is in none.
    if (!guest && !(await this.inAServer(userId)) && !(await this.pending()).has(userId)) throw new HttpError(409, 'They are in no server. Invite them to one.')
    const signedIn = (await this.hub.signedInDevices(userId)).length
    if (signedIn && !again) throw new StillSignedIn(signedIn)
    if (signedIn) await this.hub.fullAccess.signOut(userId)
    await this.db.execute({ sql: 'DELETE FROM pairings WHERE user_id = ? AND used_at IS NULL', args: [userId] })
    const ttlMs = Math.min(device?.ttlMs ?? Infinity, guest ? GUEST_TTL_MS : WELCOME_TTL_MS)
    const code = await this.hub.store.createPairing(device?.name ?? `${user.username}'s first device`, { userId, ttlMs, madeBy: v.device.id })
    return { code, expires_at: Date.now() + ttlMs, ways: this.hub.codeWays(code) }
  }

  async emojiOf(guildId: string) {
    await this.init()
    return (await this.db.execute({ sql: 'SELECT id, name, animated FROM guild_emoji WHERE guild_id = ? ORDER BY name', args: [guildId] })).rows.map((r) => ({ id: String(r['id']), name: String(r['name']), animated: Boolean(Number(r['animated'])) }))
  }
}
