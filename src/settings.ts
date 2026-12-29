// Settings routes for the app: the person's profile (display name, avatar, name
// colour, privacy, status), their own devices, server settings (name, icon; Manage
// Server) and channel settings (create, edit, move, delete; Manage Channels).

import { BIO_MAX, bioText } from './bio.ts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { HttpError, isLocalDevice } from './auth.ts'
import { match, readBody, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { P, parseBits, THREAD_TYPES } from './access.ts'
import { OpenElsewhere } from './open-elsewhere.ts'
import { generateSnowflake } from 'discord-digital-twin/src'
import { parseTags } from 'discord-digital-twin/src/forum-tags'
import { channelToAPI } from 'discord-digital-twin/src/serializers'
import { attemptOf } from './attempts.ts'
import { agentAsk } from './channel-agent.ts'
import type { ChosenStatus, Overwrite } from './store.ts'
import type { Viewer } from './client-api.ts'
import { withoutPlace } from './photo-place.ts'
import { PLAIN_FACES } from './plain-faces.ts'
import { writeWhole } from './whole-file.ts'
import { cutTo } from './signs.ts'

const IMAGE_LIMIT = 4 * 1024 * 1024
const STATUSES = new Set(['online', 'idle', 'dnd', 'invisible'])
const CHANNEL_TYPES = new Set([0, 2, 4, 5, 15]) // text, voice, category, announcement, forum

// Only real images, by their first bytes (never the declared type).
export function imageType(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

// A picture into the media folder. Never in place: a backup that holds the earlier picture as a
// hard link keeps it.
export function writeImage(file: string, data: Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeWhole(file, withoutPlace(data))
}

const text = (value: unknown, field: string, max: number) => {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} must be a non-empty string`)
  if (value.length > max) throw new HttpError(400, `${field} is longer than ${max} characters`)
  return value.trim()
}

// Discord's text channel names: lower case, no spaces. Letters of every script with their marks (without them a Thai or a
// Hindi word is another one), and emoji.
export function channelName(name: string, type: number) {
  if (type === 4 || type === 2) return name
  const clean = cutTo(name.toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200c\u200d_-]/gu, '').replace(/-{2,}/g, '-'), 100)
  // A joiner or a mark by itself is no name: nobody sees it.
  if (!/[^\p{M}\u200c\u200d]/u.test(clean)) throw new HttpError(400, 'name has no usable characters')
  return clean
}

// In /client/state features, for who may: POST /client/guilds makes a server.
export const MAKE_SERVER_FEATURE = 'make-server'

/** The version of a picture set here: its address names it. */
export const imageHash = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 32)

export class Settings {
  readonly elsewhere: OpenElsewhere
  constructor(private readonly hub: Hub) {
    this.elsewhere = new OpenElsewhere(hub)
  }

  private get prisma() {
    return this.hub.twin.prisma
  }

  private mediaFile(kind: 'avatar' | 'guild-icon', id: string) {
    return path.join(this.hub.options.paths.media, `${kind}-${id.replace(/\D/g, '')}.png`)
  }

  // Returns undefined when the route is not a settings route.
  async handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, v: Viewer): Promise<unknown | undefined> {
    const method = req.method ?? 'GET'
    let params: Record<string, string> | null
    if (/^\/client\/machines\/[^/]+\/projects\/(check|root)$/.test(pathname)) return this.hub.channelAgents.handleClient(req, pathname, v, async (guildId, body) => ({ guildId, parentId: await this.parent(v, guildId, body['parent_id']), overwrites: await this.overwritesFor(v, guildId, body['permission_overwrites']) }))
    if (pathname === '/client/me' && method === 'GET') return this.me(v)
    if (pathname === '/client/me' && method === 'PATCH') return this.patchMe(await readJson(req), v)
    if (pathname === '/client/me/avatar' && method === 'PUT') return this.setImage('avatar', v.userId, await readBody(req, IMAGE_LIMIT), v)
    if (pathname === '/client/me/avatar' && method === 'DELETE') return this.setImage('avatar', v.userId, null, v)
    if (pathname === '/client/devices' && method === 'GET') return this.devices(v)
    if ((params = match('/client/machines/:machine/color', pathname)) && method === 'PUT') return this.machineColor(decodeURIComponent(params['machine']!), await readJson(req), v)
    // What this device cannot confirm, asked for on those that can (open-elsewhere.ts).
    if (pathname === '/client/confirm/elsewhere' && method === 'POST') return this.elsewhere.toConfirm(v, (await readJson(req))['url'])
    if (pathname === '/client/confirm/opened' && method === 'POST') return this.elsewhere.opened(v, (await readJson(req))['url'])
    if ((params = match('/client/devices/:id/open', pathname)) && method === 'POST') return this.openOn(params['id']!, await readJson(req), v)
    // An app whose approval key is gone (the passcode was turned off) says so of itself: it is no longer one that can
    // approve, and his other devices are offered instead. Nothing here gives the right back: that is pairing again.
    if (pathname === '/client/devices/current/approval-key' && method === 'DELETE') {
      await this.hub.store.dropApprovalKey(v.device.id)
      return { approves: await this.hub.store.canConfirm(v.device.id) }
    }
    if ((params = match('/client/devices/:id', pathname)) && method === 'PATCH') return this.renameDevice(params['id']!, await readJson(req), v)
    if ((params = match('/client/devices/:id', pathname)) && method === 'DELETE') return this.revokeDevice(params['id']!, v)
    if (pathname === '/client/guilds' && method === 'POST') return this.createGuild(v, await readJson(req))
    if ((params = match('/client/guilds/:id', pathname)) && method === 'PATCH') return this.patchGuild(await this.guild(v, params['id']!, P.MANAGE_GUILD), await readJson(req))
    if ((params = match('/client/guilds/:id/icon', pathname)) && method === 'PUT') return this.setImage('guild-icon', await this.guild(v, params['id']!, P.MANAGE_GUILD), await readBody(req, IMAGE_LIMIT), v)
    if ((params = match('/client/guilds/:id/icon', pathname)) && method === 'DELETE') return this.setImage('guild-icon', await this.guild(v, params['id']!, P.MANAGE_GUILD), null, v)
    if ((params = match('/client/guilds/:id/channels', pathname)) && method === 'POST') return this.createChannel(v, await this.guild(v, params['id']!, P.MANAGE_CHANNELS), await readJson(req))
    if ((params = match('/client/guilds/:id/channels', pathname)) && method === 'PATCH') return this.reorder(req, v, await this.guild(v, params['id']!, P.MANAGE_CHANNELS), await readJson<unknown>(req))
    if ((params = match('/client/channels/:id/settings', pathname)) && method === 'PATCH') return this.patchChannel(v, params['id']!, await readJson(req))
    if ((params = match('/client/channels/:id', pathname)) && method === 'DELETE') return this.deleteChannel(v, params['id']!)
    if ((params = match('/client/emojis/:id', pathname)) && method === 'GET') {
      this.hub.community.serveEmoji(req, res, params['id']!)
      return null
    }
    if ((params = match('/client/guilds/:id/emojis', pathname)) && method === 'GET') return this.hub.community.emojiOf(await this.guild(v, params['id']!))
    // The face of whoever has none, for an alert (alert-face.ts). They are the same six on every hub and say nothing of anybody.
    if ((params = match('/client/plain-faces/:number', pathname)) && method === 'GET') {
      const face = /^\d$/.test(params['number']!) && PLAIN_FACES[Number(params['number'])]
      if (!face) throw new HttpError(404, 'No image')
      this.sendImage(req, res, face)
      return null
    }
    if ((params = match('/client/guild-icons/:id', pathname)) && method === 'GET') {
      this.serveImage(req, res, this.mediaFile('guild-icon', await this.guild(v, params['id']!)))
      return null
    }
    return undefined
  }

  // An address that names the picture's own bytes (`v`, their hash) never gives others, so it is kept for good. The hash of
  // someone brought over from Discord is Discord's, set before the picture arrives: that one is asked for again, by the tag
  // of the bytes the device has (`have`), and unchanged it is not sent again.
  serveImage(req: http.IncomingMessage, res: http.ServerResponse, file: string) {
    if (!fs.existsSync(file)) throw new HttpError(404, 'No image')
    this.sendImage(req, res, fs.readFileSync(file))
  }

  private sendImage(req: http.IncomingMessage, res: http.ServerResponse, data: Buffer) {
    const asked = new URL(req.url ?? '/', 'http://localhost').searchParams, v = asked.get('v')
    const hash = imageHash(data), etag = `"${hash}"`
    const headers = { etag, 'cache-control': `private, max-age=${v === hash ? '31536000, immutable' : '86400'}`, 'x-content-type-options': 'nosniff' }
    if (asked.get('have') === hash) return void res.writeHead(204, { 'cache-control': 'no-store' }).end()
    if (String(req.headers['if-none-match'] ?? '').split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)) return void res.writeHead(304, headers).end()
    res.writeHead(200, { ...headers, 'content-type': imageType(data) ?? 'application/octet-stream' })
    res.end(data)
  }

  // A new server with a #general, its maker the owner: the hub's owner alone makes one (here is the one place that says so).
  // No machine is in it until one is put there (`vocorum bots guilds`). Its picture comes after, by the icon route.
  private async createGuild(v: Viewer, body: Record<string, unknown>) {
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, "Only the hub's owner can make a server")
    const name = text(body['name'], 'name', 100)
    return this.hub.attempts.make(v.userId, attemptOf(body['attempt']), ['guild', name], generateSnowflake(), async (id) => {
      if (!(await this.hub.store.listGuilds()).some((g) => g.id === id)) {
        await this.nameIsFree(name)
        await this.hub.store.addGuild(name, { id })
      }
      await this.hub.reload()
      return { id, name }
    })
  }

  // The command line finds a server by its name, so no two share one.
  private async nameIsFree(name: string, id?: string) {
    const other = await this.hub.store.findGuild(name)
    if (other && other.id !== id) throw new HttpError(409, 'There is already a server with this name.')
  }

  // A guild the viewer is in (404 otherwise) where they hold `perm` (403 otherwise).
  async guild(v: Viewer, id: string, perm = 0n) {
    const guild = await this.hub.access.guild(v.userId, id)
    if (!guild) throw new HttpError(404, 'Unknown guild')
    if ((guild.perms & perm) !== perm) throw new HttpError(403, 'Missing permissions')
    return id
  }

  private channel(v: Viewer, id: string, perm = 0n) {
    return this.hub.access.viewable(v.userId, id, perm)
  }

  // --- profile

  async profile(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } })
    const profile = (await this.hub.store.profiles())[userId]
    return { id: user.id, username: user.username, global_name: user.globalName, avatar: user.avatar, color: profile?.color ?? null, bio: profile?.bio ?? null }
  }

  // Whether others see this person's status and where they are.
  async privacy(userId: string) {
    const profile = (await this.hub.store.profiles())[userId]
    return { show_presence: profile?.showPresence ?? true, show_activity: profile?.showActivity ?? true }
  }

  /** Whether his computers have Help in the title bar: on until he turns it off. */
  async helpInBar(userId: string) {
    return (await this.hub.store.profiles())[userId]?.helpInBar ?? true
  }

  async setHelpInBar(userId: string, on: unknown) {
    if (typeof on !== 'boolean') throw new HttpError(400, 'help_in_bar must be true or false')
    await this.hub.store.setProfile(userId, { helpInBar: on })
    this.hub.events.send('STATE_UPDATE', { help_in_bar: on }, { userId })
  }

  private async me(v: Viewer) {
    return { user: await this.profile(v.userId), privacy: await this.privacy(v.userId), user_status: this.hub.presence.settingsOf(v.userId), device: { id: v.device.id, name: v.device.name } }
  }

  // { global_name?: string | null, color?: 0xRRGGBB | null, bio?: string | null, show_presence?: boolean, show_activity?: boolean, help_in_bar?: boolean,
  //   status?: 'online' | 'idle' | 'dnd' | 'invisible', custom_status?: { text: string, expires_at: ms | null } | null }
  private async patchMe(body: Record<string, unknown>, v: Viewer) {
    const before = JSON.stringify(await this.profile(v.userId))
    if (body['global_name'] !== undefined) {
      const name = body['global_name'] === null ? null : text(body['global_name'], 'global_name', 32)
      if (name) await this.hub.members.named(v.userId, name)
      await this.hub.twin.simulateUserUpdate({ userId: v.userId, globalName: name })
      this.hub.friends.renamed(v.userId)
    }
    if (body['color'] !== undefined) {
      const color = body['color']
      if (color !== null && (!Number.isInteger(color) || (color as number) < 0 || (color as number) > 0xffffff)) throw new HttpError(400, 'color must be 0xRRGGBB as a number, or null')
      await this.hub.store.setProfileColor(v.userId, color as number | null)
    }
    if (body['bio'] !== undefined) {
      const bio = body['bio']
      if (bio !== null && typeof bio !== 'string') throw new HttpError(400, 'bio must be a string, or null')
      const words = bio === null ? '' : bioText(bio)
      if (words.length > BIO_MAX) throw new HttpError(400, `bio is longer than ${BIO_MAX} characters`)
      await this.hub.store.setProfile(v.userId, { bio: words || null })
    }
    for (const [field, key] of [['show_presence', 'showPresence'], ['show_activity', 'showActivity']] as const) {
      if (body[field] === undefined) continue
      if (typeof body[field] !== 'boolean') throw new HttpError(400, `${field} must be true or false`)
      await this.hub.store.setProfile(v.userId, { [key]: body[field] })
      this.hub.presence.changed()
    }
    if (body['show_presence'] !== undefined || body['show_activity'] !== undefined) this.hub.events.send('STATE_UPDATE', { privacy: await this.privacy(v.userId) }, { userId: v.userId })
    if (body['help_in_bar'] !== undefined) await this.setHelpInBar(v.userId, body['help_in_bar'])
    const status = body['status']
    const custom = body['custom_status'] as { text?: unknown; expires_at?: unknown } | null | undefined
    if (status !== undefined || custom !== undefined) {
      if (status !== undefined && (typeof status !== 'string' || !STATUSES.has(status))) throw new HttpError(400, 'status must be online, idle, dnd or invisible')
      const expires = custom?.expires_at ?? null
      if (custom !== undefined && custom !== null && (typeof custom !== 'object' || (expires !== null && !Number.isInteger(expires)))) throw new HttpError(400, 'custom_status must be { text, expires_at } or null')
      const customStatus = custom === undefined ? undefined : custom === null ? null : { text: text(custom.text, 'custom_status.text', 128), expiresAt: expires as number | null }
      await this.hub.presence.choose(v.userId, { ...(status !== undefined && { status: status as ChosenStatus }), ...(customStatus !== undefined && { customStatus }) })
      this.hub.events.send('USER_SETTINGS_UPDATE', this.hub.presence.settingsOf(v.userId), { userId: v.userId })
    }
    // Others are told only when what they see of the person changed (name, colour, bio): a status
    // or privacy choice must not be told apart from closing the app by an extra event.
    return this.userChanged(v, before)
  }

  // A machine's name colour (the hub owner's choice): kept on the Discord bot the machine is, so its
  // messages and its row in the member list take it wherever no role colours that bot. { color: 0xRRGGBB | null }
  private async machineColor(machine: string, body: Record<string, unknown>, v: Viewer) {
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sets machine colours')
    const color = body['color']
    if (color !== null && (!Number.isInteger(color) || (color as number) < 0 || (color as number) > 0xffffff)) throw new HttpError(400, 'color must be 0xRRGGBB as a number, or null')
    const bots = await this.hub.mirror.machineBots()
    const bot = Object.entries(bots).find(([name]) => name.toLowerCase() === machine.toLowerCase())?.[1]
    if (!bot) throw new HttpError(404, 'This machine has no Discord bot to colour')
    await this.hub.store.setProfileColor(bot.discord_user_id, color as number | null)
    const name = Object.keys(bots).find((n) => n.toLowerCase() === machine.toLowerCase())!
    const update = { machine: name, ...bot, color: color as number | null }
    this.hub.events.send('MACHINE_BOTS_UPDATE', update, { shape: async (userId) => ((await this.hub.visibleMachines(userId)).has(name.toLowerCase()) ? update : null) })
    return update
  }

  private async userChanged(v: Viewer, before?: string) {
    const user = await this.profile(v.userId)
    if (JSON.stringify(user) !== before) this.hub.events.send('USER_UPDATE', user, { users: await this.hub.access.peers(v.userId) })
    return { user, privacy: await this.privacy(v.userId), user_status: this.hub.presence.settingsOf(v.userId), device: { id: v.device.id, name: v.device.name } }
  }

  private async setImage(kind: 'avatar' | 'guild-icon', id: string, data: Buffer | null, v: Viewer) {
    const file = this.mediaFile(kind, id)
    let hash: string | null = null
    if (data) {
      if (!imageType(data)) throw new HttpError(400, 'Send a PNG, JPEG, GIF or WebP image')
      writeImage(file, data)
      hash = imageHash(data)
    } else {
      fs.rmSync(file, { force: true })
    }
    if (kind === 'avatar') {
      await this.hub.twin.simulateUserUpdate({ userId: id, avatar: hash })
      return this.userChanged(v)
    }
    await this.hub.store.setGuildIcon(id, hash)
    await this.hub.refreshGuilds()
    return this.hub.guilds.find((g) => g.id === id)
  }

  // PATCH /users/@me from a machine bot with its own user: its picture, as a data URI or null
  // (Discord's body). The file and hash are kept as for a person's own picture.
  async setBotAvatar(userId: string, body: Record<string, unknown>) {
    if (Object.keys(body).some((k) => k !== 'avatar') || !('avatar' in body)) throw new HttpError(400, 'Only avatar can be changed')
    const avatar = body['avatar']
    let data: Buffer | null = null
    if (avatar !== null) {
      const m = typeof avatar === 'string' ? /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(avatar) : null
      if (!m) throw new HttpError(400, 'avatar must be a data:image/...;base64 URI or null')
      data = Buffer.from(m[1]!, 'base64')
      if (data.length > IMAGE_LIMIT || !imageType(data)) throw new HttpError(400, 'Send a PNG, JPEG, GIF or WebP image of at most 4 MB')
    }
    const file = this.mediaFile('avatar', userId)
    if (data) writeImage(file, data)
    else fs.rmSync(file, { force: true })
    const user = await this.hub.twin.simulateUserUpdate({ userId, avatar: data && imageHash(data) })
    this.hub.events.send('USER_UPDATE', await this.profile(userId), { users: await this.hub.access.peers(userId) })
    return user
  }

  /** Setup asks nobody's name: he has the one he goes by on Discord, with its picture, unless he gave one here. */
  async nameOwner(name: string, picture: Buffer | null) {
    const id = this.hub.options.config.ownerUserId, me = await this.prisma.user.findUnique({ where: { id } })
    if (me?.username !== 'owner' || (me.globalName ?? 'owner') !== 'owner') return
    if (picture && !me.avatar && imageType(picture)) writeImage(this.mediaFile('avatar', id), picture)
    await this.hub.twin.simulateUserUpdate({ userId: id, globalName: text(name, 'name', 32), ...(picture && !me.avatar && imageType(picture) && { avatar: imageHash(picture) }) })
    this.hub.events.send('USER_UPDATE', await this.profile(id), { users: await this.hub.access.peers(id) })
  }

  // The avatar of a user mirrored from Discord (its Discord avatar bytes). The user's hash was
  // set when the user was mirrored, often before the bytes came: the people who see them are told
  // the user changed, so a window that asked too early and got nothing asks again.
  async setMirroredAvatar(userId: string, data: Buffer) {
    if (!imageType(data)) throw new HttpError(400, 'Send a PNG, JPEG, GIF or WebP image')
    if (!(await this.prisma.user.findUnique({ where: { id: userId } }))) throw new HttpError(404, 'Unknown user')
    writeImage(this.mediaFile('avatar', userId), data)
    this.hub.events.send('USER_UPDATE', await this.profile(userId), { users: await this.hub.access.peers(userId) })
    return { user_id: userId }
  }

  // A guild icon set by a machine mirroring its Discord server.
  async setGuildIcon(guildId: string, data: Buffer) {
    if (!imageType(data)) throw new HttpError(400, 'Send a PNG, JPEG, GIF or WebP image')
    const file = this.mediaFile('guild-icon', guildId)
    writeImage(file, data)
    await this.hub.store.setGuildIcon(guildId, imageHash(data))
    await this.hub.refreshGuilds()
    return this.hub.guilds.find((g) => g.id === guildId)
  }

  // --- devices

  // The viewer's own devices only.
  async devices(v: Viewer) {
    const online = new Set(this.hub.events.connections().map((c) => c.deviceId))
    // An app is notified over its socket, so it has push while connected.
    const pushed = new Set((await this.hub.store.pushSubscriptions()).map((s) => s.deviceId))
    const devices = (await this.hub.store.listDevices()).filter((d) => !d.revokedAt && this.hub.userOf(d) === v.userId)
    const open = this.hub.options.config.localAccess === 'open'
    const apps = await this.hub.store.deviceApps()
    const loaded = await this.hub.store.deviceLoaded()
    const addedOn = await this.hub.store.addedOn()
    const letIn = (await this.hub.store.invitedOn()).filter((i) => devices.some((d) => d.id === i.device)), invited = new Map<string, string[]>()
    const people = letIn.length ? await this.prisma.user.findMany({ where: { id: { in: letIn.map((i) => i.userId) } }, orderBy: { username: 'asc' } }) : []
    for (const p of people) for (const { device } of letIn.filter((i) => i.userId === p.id)) invited.set(device, [...(invited.get(device) ?? []), p.globalName || p.username])
    return {
      // open: the row open access signs this computer's browsers in as; no pairing to undo.
      // app: the app the device last connected with ({version, build, platform, ui, at}), when it said;
      // its ui is what the shell would serve. loaded: the bundle a page last said it drew ({seq, commit, at}).
      // added_on: the device whose code let it in, if one did; it may be gone.
      // invited: the people who were invited on it and can come in, or are in. passes: how many made on it still open (passes.ts).
      devices: devices.map((d) => ({ id: d.id, name: d.id === v.device.id ? d.name : this.hub.nameElsewhere(d).replace(/^your /, 'Your '), created_at: d.createdAt, last_seen_at: d.lastSeenAt, kind: d.kind, ...(apps.has(d.id) && { app: apps.get(d.id) }), ...(loaded.has(d.id) && { loaded: loaded.get(d.id) }), ...(addedOn.has(d.id) && { added_on: addedOn.get(d.id) }), ...(invited.has(d.id) && { invited: invited.get(d.id) }), ...(this.hub.passes.madeOn(d.id) && { passes: this.hub.passes.madeOn(d.id) }), current: d.id === v.device.id, online: online.has(d.id), push: pushed.has(d.id) || (d.kind === 'app' && online.has(d.id)), ...(open && isLocalDevice(d, this.hub.options.config.ownerUserId) && { open: true }) })),
    }
  }

  private async ownDevice(v: Viewer, id: string) {
    const device = await this.hub.store.getDevice(id)
    if (!device || device.revokedAt || this.hub.userOf(device) !== v.userId) throw new HttpError(404, 'Unknown device')
    return device
  }

  // Shows a place in the app on another of the person's devices, as a notice there (open-elsewhere.ts).
  private async openOn(id: string, body: Record<string, unknown>, v: Viewer) {
    await this.ownDevice(v, id)
    return this.elsewhere.send(v, id, body['url'])
  }

  async renameDevice(id: string, body: Record<string, unknown>, v: Viewer) {
    await this.ownDevice(v, id)
    await this.hub.store.renameDevice(id, text(body['name'], 'name', 64))
    this.hub.presence.changed()
    return this.devices(v)
  }

  // Signs the device out everywhere: sessions, push subscription, open sockets.
  async revokeDevice(id: string, v: Viewer) {
    const device = await this.ownDevice(v, id)
    await this.hub.store.revokeDevice(device.id)
    await this.hub.leaveDocks(device.id)
    this.hub.disconnectDevice(device.id)
    return { revoked: device.id, signed_out: device.id === v.device.id }
  }

  // --- guild and channels

  // { name?: string }
  private async patchGuild(id: string, body: Record<string, unknown>) {
    if (body['name'] !== undefined) {
      const name = text(body['name'], 'name', 100)
      await this.nameIsFree(name, id)
      await this.hub.store.renameGuild(id, name)
    }
    await this.hub.refreshGuilds()
    return this.hub.guilds.find((g) => g.id === id)
  }

  // A category the person manages. One they cannot see or manage is answered like one that does not exist.
  private async parent(v: Viewer, guildId: string, parentId: unknown) {
    if (parentId === null || parentId === undefined) return null
    if (typeof parentId !== 'string') throw new HttpError(400, 'parent_id must be a category id or null')
    const parent = await this.prisma.channel.findUnique({ where: { id: parentId } })
    if (!parent || parent.guildId !== guildId || parent.type !== 4 || !(await this.hub.access.can(v.userId, parentId, P.MANAGE_CHANNELS))) throw new HttpError(400, 'parent_id must be a category in this guild')
    return parent.id
  }

  // { name, type?: 0 | 4 | 5 | 15, topic?, parent_id?, position?, permission_overwrites?: [{ id, type, allow, deny }] }
  // Overwrites are in place before CHANNEL_CREATE goes out, so a private channel is never briefly public.
  private async createChannel(v: Viewer, guildId: string, body: Record<string, unknown>) {
    const type = body['type'] === undefined ? 0 : body['type']
    if (typeof type !== 'number' || !CHANNEL_TYPES.has(type)) throw new HttpError(400, 'type must be 0 (text), 2 (voice), 4 (category), 5 (announcement) or 15 (forum)')
    const parentId = type === 4 ? null : await this.parent(v, guildId, body['parent_id'])
    const topic = body['topic'] == null ? null : text(body['topic'], 'topic', 1024)
    const position = body['position'] === undefined ? undefined : this.position(body['position'])
    const name = channelName(text(body['name'], 'name', 100), type)
    const overwrites = await this.overwritesFor(v, guildId, body['permission_overwrites'])
    const agent = agentAsk(body['agent'])
    if (agent) this.hub.channelAgents.only(v)
    if (agent && type !== 0) throw new HttpError(400, 'Only a text channel has an agent')
    const attempt = attemptOf(body['attempt'])
    const make = async (id: string) => {
      const made = await this.prisma.channel.findUnique({ where: { id } })
      if (!made) for (const overwrite of overwrites) await this.hub.store.setOverwrite(id, overwrite)
      if (!made && overwrites.length) this.hub.access.invalidate()
      const created = made ? channelToAPI(made) : await this.hub.twin.simulateChannelCreate({ id, guildId, name, type, topic, parentId, position })
      // The hub's proof that it made this one (fixtures.ts marks nothing else).
      await this.hub.store.db.execute({ sql: 'INSERT OR IGNORE INTO hub_made (channel_id, at) VALUES (?, ?)', args: [id, Date.now()] })
      return { ...created, permission_overwrites: overwrites }
    }
    // With the app's attempt id it is made once: asked for again, it is the same channel.
    return this.hub.attempts.make(v.userId, attempt, [guildId, name, type, topic, parentId, position, overwrites, ...(agent ? [agent.machine, agent.folder] : [])], generateSnowflake(), (id) =>
      agent ? this.hub.channelAgents.make(v, agent, id, attempt, { guildId, parentId, overwrites }, () => make(id)) : make(id))
  }

  private async overwritesFor(v: Viewer, guildId: string, value: unknown): Promise<Overwrite[]> {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value) || value.length > 100) throw new HttpError(400, 'permission_overwrites must be a list')
    const actor = (await this.hub.access.guild(v.userId, guildId))!
    const grantable = actor.owner || (actor.perms & P.ADMINISTRATOR) !== 0n ? ~0n : actor.perms
    return value.map((entry: Record<string, unknown>) => {
      const type = entry?.['type']
      if (typeof entry?.['id'] !== 'string' || (type !== 0 && type !== 1)) throw new HttpError(400, 'Each overwrite needs an id and type 0 (role) or 1 (member)')
      let allow: bigint
      let deny: bigint
      try {
        allow = parseBits(entry['allow'] ?? '0')
        deny = parseBits(entry['deny'] ?? '0')
      } catch {
        throw new HttpError(400, 'allow and deny must be decimal strings')
      }
      if ((allow | deny) & ~grantable) throw new HttpError(403, 'You cannot set permissions you do not have')
      return { id: entry['id'], type, allow: String(allow), deny: String(deny) }
    })
  }

  private position(value: unknown) {
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 10_000) throw new HttpError(400, 'position must be a whole number')
    return value as number
  }

  // { name?, topic?, parent_id?, position?, available_tags? }; threads take a name and applied_tags only.
  private async patchChannel(v: Viewer, id: string, body: Record<string, unknown>) {
    const channel = await this.channel(v, id)
    const thread = THREAD_TYPES.has(channel.type)
    const need = thread ? P.MANAGE_THREADS : P.MANAGE_CHANNELS
    if (!(thread && channel.ownerId === v.userId) && !(await this.hub.access.can(v.userId, id, need))) throw new HttpError(403, 'Missing permissions')
    const update: Parameters<Hub['twin']['simulateChannelUpdate']>[0] = { channelId: id }
    if (body['name'] !== undefined) update.name = thread ? text(body['name'], 'name', 100) : channelName(text(body['name'], 'name', 100), channel.type)
    if (thread && body['applied_tags'] !== undefined) update.appliedTags = await this.hub.community.postTags(v, channel.parentId, body['applied_tags'], parseTags<string[]>(channel.appliedTags, []))
    if (!thread && body['available_tags'] !== undefined) update.availableTags = await this.hub.community.forumTags(id, body['available_tags'])
    if (!thread) {
      if (body['topic'] !== undefined) update.topic = body['topic'] === null || body['topic'] === '' ? null : text(body['topic'], 'topic', 1024)
      if (body['parent_id'] !== undefined && channel.type !== 4) update.parentId = await this.parent(v, channel.guildId!, body['parent_id'])
      if (body['position'] !== undefined) update.position = this.position(body['position'])
    }
    return this.hub.twin.simulateChannelUpdate(update)
  }

  // Discord's bulk move: [{ id, position?, parent_id? }]. Every entry is checked before any
  // moves, and only channels that change get a CHANNEL_UPDATE.
  private async reorder(req: http.IncomingMessage, v: Viewer, guildId: string, body: unknown) {
    if (!Array.isArray(body) || body.length > 500) throw new HttpError(400, 'Send a list of { id, position, parent_id }')
    const moves: { channelId: string; type: number; parentId?: string | null; position?: number }[] = []
    for (const entry of body as Array<Record<string, unknown>>) {
      const channel = await this.channel(v, String(entry?.['id']), P.MANAGE_CHANNELS)
      if (channel.guildId !== guildId || THREAD_TYPES.has(channel.type)) throw new HttpError(400, 'Only this guild\'s channels and categories can be moved')
      const update: typeof moves[number] = { channelId: channel.id, type: channel.type }
      if (entry['position'] !== undefined) update.position = this.position(entry['position'])
      if (entry['parent_id'] !== undefined && channel.type !== 4) update.parentId = await this.parent(v, guildId, entry['parent_id'])
      moves.push(update)
    }
    const channels = await this.hub.twin.setChannelPositions(guildId, moves, async () => {
      // Waiting for another viewer's reorder can outlive the device or any of the original grants.
      const device = await this.hub.auth.requireDevice(req)
      if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId) throw new HttpError(401, 'Not signed in')
      this.hub.checkIdentity(req, v.userId)
      const access = this.hub.access
      const view = await access.view(v.userId)
      const guild = view.guilds.get(guildId)
      if (!guild || !this.hub.guildIds.has(guildId)) throw new HttpError(404, 'Unknown guild')
      if (!(guild.perms & P.MANAGE_CHANNELS)) throw new HttpError(403, 'Missing permissions')
      return rows => {
        if (!access.isCurrent(view)) throw new HttpError(409, 'Permissions are changing. Try again.')
        for (const { channelId, type, parentId } of moves) {
          const row = rows.get(channelId)
          const grant = view.channels.get(channelId) ?? 0n
          if (!row || !(grant & P.VIEW_CHANNEL)) throw new HttpError(404, 'Unknown channel')
          if (!(grant & P.MANAGE_CHANNELS)) throw new HttpError(403, 'Missing permissions')
          if (row.type !== type) throw new HttpError(400, 'Only this guild\'s channels and categories can be moved')
          if (parentId != null && (rows.get(parentId)?.type !== 4 || !((view.channels.get(parentId) ?? 0n) & P.MANAGE_CHANNELS))) {
            throw new HttpError(400, 'parent_id must be a category in this guild')
          }
        }
      }
    })
    return { channels }
  }

  private async deleteChannel(v: Viewer, id: string) {
    const channel = await this.channel(v, id)
    const thread = THREAD_TYPES.has(channel.type)
    if (!(await this.hub.access.can(v.userId, id, thread ? P.MANAGE_THREADS : P.MANAGE_CHANNELS))) throw new HttpError(403, 'Missing permissions')
    await this.hub.twin.simulateChannelDelete({ channelId: id })
    if (!thread) this.hub.channelAgents.released(id)
    await this.hub.store.channelDeletedHere(id, channel.guildId!)
    return { deleted: id }
  }
}
