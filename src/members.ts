// People, roles and permissions from the app, like Discord's Server Settings:
// invite a person (a new account with a pairing code) or add one already on
// the hub, remove members, create and edit roles, give members roles, and set
// channel permission overwrites. Discord's rules hold: you can only manage
// roles below your highest one, and never grant a permission you lack
// yourself (the guild owner and Administrators excepted).

import { createHmac, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import { match, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { ALL, decidesAgents, P, parseBits, THREAD_TYPES } from './access.ts'
import { channelAudience } from './channel-audience.ts'
import type { Viewer } from './client-api.ts'
import { deviceListener } from './config.ts'
import { tailscaleNow } from './reach.ts'
import { codeId, forServer, serverOf, sha256, type Overwrite } from './store.ts'
import { cutTo } from './signs.ts'

/** What a .deb is installed with. Asked only for the hub's own computer, about which its browser says little. */
const takesDeb = () => process.platform !== 'linux' || fs.existsSync('/usr/bin/dpkg')

/** A name typed for someone new is that of someone who was here: the owner takes them back by their id, or picks another name. */
export class KnownPerson extends HttpError {
  readonly reason = 'known'
  constructor(readonly user: { id: string; name: string }) {
    super(409, 'That username is taken')
  }
}
const INVITE_TTL_MS = 24 * 3600_000
const MOST_PLACES = 10
// What a person is called until they say it.
export const NAMELESS = /^friend\d*$/
const placesOf = ({ places = 1 }: Record<string, unknown>) => {
  if (!Number.isInteger(places) || (places as number) < 1 || (places as number) > MOST_PLACES) throw new HttpError(400, `places must be 1 to ${MOST_PLACES}`)
  return places as number
}

const bits = (value: unknown, field: string) => {
  try {
    return parseBits(value)
  } catch {
    throw new HttpError(400, `${field} must be a permission bit set as a decimal string`)
  }
}

export class Members {
  private readonly reviewKey = randomBytes(32)

  constructor(private readonly hub: Hub) {}

  private get prisma() {
    return this.hub.twin.prisma
  }

  // A change of members, roles or overwrites is answered after voice connections were asked
  // again: whoever lost Connect or Speak is out, or silent, with the reply.
  async handle(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    const result = await this.route(req, pathname, v)
    await this.hub.voice.settled()
    return result
  }

  private async route(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    const method = req.method ?? 'GET'
    let params: Record<string, string> | null
    if (pathname === '/client/devices/pair' && method === 'POST') return this.pairOwnDevice(v, await readJson(req), this.hub.atThisComputer(req))
    if (pathname === '/client/devices/pair/outcome' && method === 'POST') return this.pairingOutcome(v, await readJson(req))
    if ((params = match('/client/guilds/:id/invites', pathname)) && method === 'GET') return this.openInvites(v, params['id']!)
    if ((params = match('/client/codes/:id', pathname)) && (method === 'GET' || method === 'DELETE')) return this.madeCode(v, params['id']!, method === 'DELETE')
    if ((params = match('/client/guilds/:id/invites', pathname)) && method === 'POST') return this.invite(v, params['id']!, await readJson(req))
    if ((params = match('/client/guilds/:id/members/:user', pathname)) && method === 'DELETE') return this.removeMember(v, params['id']!, params['user']!)
    if ((params = match('/client/guilds/:id/members/:user/roles', pathname)) && method === 'PUT') return this.setRoles(v, params['id']!, params['user']!, await readJson(req))
    if ((params = match('/client/guilds/:id/roles', pathname)) && method === 'POST') return this.createRole(v, params['id']!, await readJson(req))
    if ((params = match('/client/guilds/:id/roles', pathname)) && method === 'PATCH') return this.moveRoles(v, params['id']!, await readJson<unknown>(req))
    if ((params = match('/client/guilds/:id/roles/:role', pathname)) && method === 'PATCH') return this.updateRole(v, params['id']!, params['role']!, await readJson(req))
    if ((params = match('/client/guilds/:id/roles/:role', pathname)) && method === 'DELETE') return this.deleteRole(v, params['id']!, params['role']!)
    if ((params = match('/client/channels/:id/category-sync', pathname)) && (method === 'GET' || method === 'POST')) return this.categorySync(req, v, params['id']!, method === 'POST' ? await readJson(req) : undefined)
    if ((params = match('/client/channels/:id/private', pathname)) && method === 'PUT') return this.setPrivate(v, params['id']!, await readJson(req))
    if ((params = match('/client/channels/:id/permissions/:target', pathname)) && (method === 'PUT' || method === 'DELETE')) return this.setOverwrite(v, params['id']!, params['target']!, method === 'PUT' ? await readJson(req) : null)
    return undefined
  }

  private async me(v: Viewer, guildId: string, perm: bigint) {
    const guild = await this.hub.access.guild(v.userId, guildId)
    if (!guild) throw new HttpError(404, 'Unknown guild')
    if ((guild.perms & perm) !== perm) throw new HttpError(403, 'Missing permissions')
    return guild
  }

  // Bits the actor may hand out: everything for the owner and Administrators.
  private grantable(actor: { perms: bigint; owner: boolean }) {
    return actor.owner || (actor.perms & P.ADMINISTRATOR) !== 0n ? ~0n : actor.perms
  }

  private checkGrant(actor: { perms: bigint; owner: boolean }, before: bigint, after: bigint) {
    const added = after & ~before
    if (added & ~this.grantable(actor)) throw new HttpError(403, 'You cannot grant permissions you do not have')
  }

  // --- people

  // A code for another device of the viewer (10 minutes).
  // Add a device: a short code the new device types or scans, ten minutes, once, or by as many as he says. With no name the
  // device names itself. qr and app_link are null when no other device can reach the hub. downloads:
  // what the app is installed from, for the computer this is opened on (Native app first).
  private async pairOwnDevice(v: Viewer, body: Record<string, unknown>, here: boolean) {
    const name = typeof body['name'] === 'string' && body['name'].trim() ? cutTo(body['name'].trim(), 64) : ''
    const userId = v.userId === this.hub.options.config.ownerUserId ? null : v.userId, places = placesOf(body)
    // An open hub's loopback listener reaches only the app on this computer (where its browser is):
    // its app link, but no QR or hub name for another device.
    const own = this.hub.privateListener
    const at = deviceListener(this.hub.options.config), listener = at && (!at.own || this.hub.ownWay.serves(at)) ? own : null
    // With no phone of his in Tailscale yet, the one that reads the code finds nothing. Asked first: the code's time runs from when it is made.
    const { tailscaleLogin } = this.hub.options.config, bare = listener && tailscaleLogin && !userId && (listener.config.own ? this.hub.ownWay.up() && !this.hub.ownWay.now.phones.length : await tailscaleNow().then((n) => n.is === 'on' && !n.phones.length))
    const { code: full, short: code } = await this.hub.store.createDevicePairing(name, { userId, madeBy: v.device.id, places })
    const links = own?.pairingLinks(full) ?? { setup: null, app: null }
    return { code, expires_at: Date.now() + 10 * 60_000, ...this.places(full, Date.now() + 10 * 60_000, places, false), hub: listener ? { name: listener.config.names[0] ?? listener.config.address, short: listener.shortName } : null, qr: listener ? links.setup : null, needs: bare ? tailscaleLogin : null, app_link: links.app, downloads: links.app ? this.hub.apps.downloads().filter((i) => !here || takesDeb() || !i.platform.endsWith('-deb')) : [] }
  }

  // What a page shows of a code besides the code itself, whatever it is for. `link` is what is sent: the hub's setup page with
  // the code in it, which opens without the app too. The hub keeps no more than the code's sum, so only the answer that makes
  // it has it. None of a device's: a code that signs in as himself is scanned or typed, never sent.
  private places(code: string, until: number, places: number, link = true) {
    return { id: codeId(sha256(code)), link: (link && this.hub.codeWays(code)?.link) || null, until, places, taken: [] }
  }

  // A code he made, or one into a server he manages: who came in by it, and its end. Who is in stays in.
  private async madeCode(v: Viewer, id: string, end: boolean) {
    const { store, access, options } = this.hub, code = await store.codeById(id), server = serverOf(code?.userId)
    const maker = code?.madeBy ? await store.getDevice(code.madeBy) : null
    const his = code && (access.isHubOwner(v.userId) || (maker && this.hub.userOf(maker) === v.userId) || (server && ((await access.guild(v.userId, server))?.perms ?? 0n) & P.MANAGE_GUILD))
    if (!his) throw new HttpError(404, 'Unknown code')
    if (end) await store.dropPairing(id)
    const own = !server && (code.userId ?? options.config.ownerUserId) === v.userId
    const people = own ? [] : await this.prisma.user.findMany({ where: { id: { in: code.taken.flatMap((t) => t.userId ?? []) } }, select: { id: true, username: true, globalName: true } })
    const taken = own ? code.taken.map((t) => ({ id: t.device, name: t.name })) : code.taken.flatMap((t) => people.filter((p) => p.id === t.userId).map((p) => ({ id: p.id, name: p.globalName || p.username })))
    return { id, until: code.until, places: code.places, taken, open: code.open && !end }
  }

  // The invites into a server that still let somebody in: whoever manages it sees who came and can end them, wherever they were made.
  private async openInvites(v: Viewer, guildId: string) {
    await this.me(v, guildId, P.MANAGE_GUILD)
    return Promise.all((await this.hub.store.openCodesFor(forServer(guildId))).map((id) => this.madeCode(v, id, false)))
  }

  // Somebody opened an invite that names nobody. It is as good as who made it: signed out there, or no longer a manager
  // here, it lets nobody in. The person is made once a place is theirs, and names themselves in the app.
  async comesIn(guildId: string, codeHash: string, enrol: (userId: string) => Promise<void>) {
    const { store, access, options } = this.hub
    const code = await store.codeById(codeId(codeHash)), maker = code?.madeBy ? await store.getDevice(code.madeBy) : null
    const guild = maker && !maker.revokedAt && guildId !== options.config.adminGuildId ? await access.guild(this.hub.userOf(maker), guildId) : null
    if (!guild || !(guild.perms & P.MANAGE_GUILD)) throw new HttpError(403, 'This invite has ended. Ask for a new one.')
    return this.makes(guildId, enrol)
  }
  private makes(guildId: string, enrol?: (userId: string) => Promise<void>, id?: string) {
    return this.making = this.making.catch(() => {}).then(async () => this.hub.community.bringIn(guildId, { username: await this.free('friend'), globalName: null }, enrol, id))
  }
  /** At start: whose device has its place, and the hub ended before the person was made. */
  async missed() {
    for (const { userId, guildId } of await this.hub.store.enrolledByServer()) {
      if (this.hub.guildIds.has(guildId) && !(await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) await this.makes(guildId, undefined, userId)
    }
  }
  private async free(username: string) {
    for (let n = 1; ; n++) {
      const next = n === 1 ? username : `${username.slice(0, 28)}${n}`
      if (!(await this.prisma.user.findFirst({ where: { username: next }, select: { id: true } }))) return next
    }
  }
  /** Whoever came in by an invite for several says who they are: the username, which nobody chose for them, follows. */
  async named(userId: string, name: string) {
    this.making = this.making.catch(() => '').then(async () => {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { username: true, globalName: true } })
      const username = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 32)
      if (user && !user.globalName && NAMELESS.test(user.username) && username.length > 1 && !NAMELESS.test(username)) await this.prisma.user.update({ where: { id: userId }, data: { username: await this.free(username) } })
      return userId
    })
    await this.making
  }
  // One after the other: two who come at once are not both the same friend.
  private making: Promise<string> = Promise.resolve('')

  // Whether the code Add a device showed has been used, and by which device. Only its maker asks.
  private async pairingOutcome(v: Viewer, body: Record<string, unknown>) {
    const userId = v.userId === this.hub.options.config.ownerUserId ? null : v.userId
    return this.hub.store.pairingOutcome(typeof body['code'] === 'string' ? body['code'] : '', userId)
  }

  // { username, global_name? }: a new person, with a pairing code for their first device.
  // { user_id }: someone already on the hub joins this guild.
  // { places }: a code that so many new people come in by, each as a person of their own.
  async invite(v: Viewer, guildId: string, body: Record<string, unknown>) {
    await this.me(v, guildId, P.MANAGE_GUILD)
    if (guildId === this.hub.options.config.adminGuildId) throw new HttpError(400, 'The Admin server is only for you and your admin agent')
    if (typeof body['user_id'] === 'string') {
      const user = await this.prisma.user.findUnique({ where: { id: body['user_id'] } })
      // Who is in no server any more (an ended friend) is known to the owner alone.
      if (!user || user.bot || this.hub.guests.is(user.id) || !(this.hub.access.isHubOwner(v.userId) || (await this.hub.access.peers(v.userId)).has(user.id))) throw new HttpError(404, 'Unknown user')
      const owner = this.hub.access.isHubOwner(v.userId) && user.id !== v.userId
      // Out of every server, and invited again: as new, so no device of before is signed in either.
      if (owner && !(await this.hub.community.inAServer(user.id))) await this.hub.fullAccess.signOut(user.id)
      await this.hub.community.letIn(guildId, user.id)
      // Signed in nowhere: with the code that brings him in, where the owner adds him.
      const out = owner && !(await this.hub.signedInDevices(user.id)).length
      const code = out ? await this.hub.community.welcome(v, user.id) : { code: null, expires_at: null }
      return { user: await this.hub.settings.profile(user.id), ...code }
    }
    const places = placesOf(body)
    if (body['username'] === undefined && body['places'] !== undefined) {
      const code = await this.hub.store.createPairing('', { userId: forServer(guildId), ttlMs: INVITE_TTL_MS, madeBy: v.device.id, places })
      return { code, expires_at: Date.now() + INVITE_TTL_MS, ways: this.hub.codeWays(code), ...this.places(code, Date.now() + INVITE_TTL_MS, places) }
    }
    if (places > 1) throw new HttpError(400, 'An invite with a name is for one person')
    const username = typeof body['username'] === 'string' ? body['username'].trim().toLowerCase() : ''
    if (!/^[a-z0-9_.]{2,32}$/.test(username)) throw new HttpError(400, 'A username must be 2 to 32 letters, digits, dots or underscores')
    const known = await this.prisma.user.findFirst({ where: { username } })
    if (known) throw (await this.comesBack(v, known)) ? new KnownPerson({ id: known.id, name: known.globalName || known.username }) : new HttpError(409, 'That username is taken')
    const globalName = typeof body['global_name'] === 'string' && body['global_name'].trim() ? cutTo(body['global_name'].trim(), 32) : null
    let code = ''
    // The way in first: a person without one would hold the name, and nobody could come as them.
    const userId = await this.hub.community.bringIn(guildId, { username, globalName }, async (userId) => { code = await this.hub.store.createPairing(`${username}'s first device`, { userId, ttlMs: INVITE_TTL_MS, madeBy: v.device.id }) })
    return { user: await this.hub.settings.profile(userId), code, expires_at: Date.now() + INVITE_TTL_MS, ways: this.hub.codeWays(code), ...this.places(code, Date.now() + INVITE_TTL_MS, 1) }
  }

  // The name is somebody's: one who is in no server any more (ended or removed), or whose code ran out before he used it.
  // The hub owner alone hears it. A member who is signed in, or has a code that still works, only has the name; one copied
  // from Discord who was never here is not meant by a name typed in. It is asked first: his code is a sign-in as him, with all he wrote and read, and
  // the name may have been typed for someone new.
  private async comesBack(v: Viewer, user: { id: string; bot: boolean }) {
    const { hub } = this
    return hub.access.isHubOwner(v.userId) && !user.bot && !hub.access.isHubOwner(user.id) && !hub.guests.is(user.id)
      && (!(await hub.community.inAServer(user.id)) || (!(await hub.signedInDevices(user.id)).length && !(await hub.store.openCode(user.id))))
      && !(await hub.community.onDiscord(await hub.community.pending())).has(user.id)
  }

  // Kick (Manage Server, and only people below you), or leave (yourself).
  private async removeMember(v: Viewer, guildId: string, userId: string) {
    const actor = await this.me(v, guildId, userId === v.userId ? 0n : P.MANAGE_GUILD)
    const target = await this.hub.access.guild(userId, guildId)
    if (!target) throw new HttpError(404, 'Unknown member')
    if (target.owner) throw new HttpError(403, 'The owner cannot be removed')
    if (userId !== v.userId && !actor.owner && target.topRole >= actor.topRole) throw new HttpError(403, 'You can only remove people below your highest role')
    await this.hub.community.removedHere(guildId, userId)
    return { removed: userId }
  }

  // --- roles

  private async role(guildId: string, roleId: string) {
    const role = await this.prisma.role.findUnique({ where: { id: roleId } })
    if (!role || role.guildId !== guildId) throw new HttpError(404, 'Unknown role')
    return role
  }

  private below(actor: { owner: boolean; topRole: number }, position: number) {
    if (!actor.owner && position >= actor.topRole) throw new HttpError(403, 'You can only manage roles below your highest role')
  }

  private agentRole(v: Viewer, name: string, refusal: string) {
    if (decidesAgents(name) && !this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, refusal)
  }

  private reserved(v: Viewer, name: string | undefined) {
    if (name !== undefined) this.agentRole(v, name, `Only the hub owner can create or name a role "${name}": it controls agent access on the machines`)
  }

  // A member ranked at or above the actor is out of reach (their own roles excepted).
  private async reachable(v: Viewer, actor: { owner: boolean; topRole: number }, guildId: string, userId: string) {
    if (actor.owner || userId === v.userId) return
    const target = await this.hub.access.guild(userId, guildId)
    if (target && (target.owner || target.topRole >= actor.topRole)) throw new HttpError(403, 'You can only manage people below your highest role')
  }

  private fields(body: Record<string, unknown>) {
    const out: { name?: string; color?: number; permissions?: bigint; hoist?: boolean; mentionable?: boolean; position?: number } = {}
    if (body['name'] !== undefined) {
      if (typeof body['name'] !== 'string' || !body['name'].trim() || body['name'].length > 100) throw new HttpError(400, 'name must be 1 to 100 characters')
      out.name = body['name'].trim()
    }
    if (body['color'] !== undefined) {
      if (!Number.isInteger(body['color']) || (body['color'] as number) < 0 || (body['color'] as number) > 0xffffff) throw new HttpError(400, 'color must be 0xRRGGBB as a number')
      out.color = body['color'] as number
    }
    if (body['permissions'] !== undefined) out.permissions = bits(body['permissions'], 'permissions')
    for (const flag of ['hoist', 'mentionable'] as const) {
      if (body[flag] === undefined) continue
      if (typeof body[flag] !== 'boolean') throw new HttpError(400, `${flag} must be true or false`)
      out[flag] = body[flag] as boolean
    }
    if (body['position'] !== undefined) {
      if (!Number.isInteger(body['position']) || (body['position'] as number) < 1 || (body['position'] as number) > 250) throw new HttpError(400, 'position must be 1 to 250')
      out.position = body['position'] as number
    }
    return out
  }

  // { name, color?, permissions?, hoist?, mentionable? }: placed just below the actor's highest role.
  private async createRole(v: Viewer, guildId: string, body: Record<string, unknown>) {
    const actor = await this.me(v, guildId, P.MANAGE_ROLES)
    const fields = this.fields(body)
    if (!fields.name) throw new HttpError(400, 'name is required')
    this.reserved(v, fields.name)
    const permissions = fields.permissions ?? 0n
    this.checkGrant(actor, 0n, permissions)
    const top = actor.owner ? undefined : Math.max(1, actor.topRole - 1)
    if (top !== undefined) await this.makeRoom(guildId, top)
    const role = await this.hub.twin.createRole({ guildId, name: fields.name, color: fields.color, hoist: fields.hoist, mentionable: fields.mentionable, permissions: String(permissions), position: top })
    this.hub.access.invalidate()
    return role
  }

  // Moves roles at `position` and above up by one, so a new role fits under the actor.
  private async makeRoom(guildId: string, position: number) {
    const above = await this.prisma.role.findMany({ where: { guildId, position: { gte: position }, id: { not: guildId } }, orderBy: { position: 'desc' } })
    for (const role of above) await this.hub.twin.updateRole({ guildId, roleId: role.id, position: role.position + 1 })
  }

  // @everyone (the guild id) takes permissions only.
  private async updateRole(v: Viewer, guildId: string, roleId: string, body: Record<string, unknown>) {
    const actor = await this.me(v, guildId, P.MANAGE_ROLES)
    const role = await this.role(guildId, roleId)
    const everyone = roleId === guildId
    if (!everyone) this.below(actor, role.position)
    const fields = this.fields(body)
    this.reserved(v, fields.name)
    if (Object.keys(fields).length) this.agentRole(v, role.name, 'Only the hub owner can change this role')
    if (everyone && (fields.name !== undefined || fields.position !== undefined)) throw new HttpError(400, '@everyone can only change permissions')
    if (fields.position !== undefined) this.below(actor, fields.position)
    if (fields.permissions !== undefined) this.checkGrant(actor, BigInt(role.permissions), fields.permissions)
    // A position is one move of one role, numbered like a list (an older shell's swap is two of these).
    const { position, ...rest } = fields
    if (position !== undefined) await this.hub.twin.setRolePositions({ guildId, positions: [{ id: roleId, position }], check: await this.staysBelow(v, actor, guildId) })
    const updated = await this.hub.twin.updateRole({ guildId, roleId, ...rest, permissions: rest.permissions === undefined ? undefined : String(rest.permissions) })
    this.hub.access.invalidate()
    return updated
  }

  // [{ id, position }, ...], as Discord's Modify Guild Role Positions: the roles listed move together
  // or none does. Each one, where it is and where it goes, must be below the actor's highest role,
  // as for a single role; @everyone does not move. Answers every role of the server.
  private async moveRoles(v: Viewer, guildId: string, body: unknown) {
    const actor = await this.me(v, guildId, P.MANAGE_ROLES)
    if (!Array.isArray(body) || !body.length || body.length > 250) throw new HttpError(400, 'Expected a list of { id, position }')
    const moves = body.map((item: Record<string, unknown> | null) => {
      const id = item?.['id'], position = item?.['position']
      if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new HttpError(400, 'Each move needs a role id')
      if (!Number.isInteger(position) || (position as number) < 1 || (position as number) > 250) throw new HttpError(400, 'position must be 1 to 250')
      return { id, position: position as number }
    })
    if (new Set(moves.map((m) => m.id)).size !== moves.length) throw new HttpError(400, 'A role is listed twice')
    if (moves.some((m) => m.id === guildId)) throw new HttpError(400, '@everyone cannot move')
    for (const move of moves) {
      const role = await this.role(guildId, move.id)
      this.below(actor, role.position)
      this.below(actor, move.position)
      this.agentRole(v, role.name, 'Only the hub owner can change this role')
    }
    // After the rank checks, so a list that reaches too high is still told so.
    if (new Set(moves.map((m) => m.position)).size !== moves.length) throw new HttpError(400, 'Two roles cannot take one position')
    const roles = await this.hub.twin.setRolePositions({ guildId, positions: moves, check: await this.staysBelow(v, actor, guildId) })
    this.hub.access.invalidate()
    return roles
  }

  // The rank rule on the result, in the reorder's own transaction: no role that was below the actor's
  // highest may end at or above it, whatever numbers were asked for. His rank is read there too, from
  // his roles' positions in the transaction: a delete that renumbered after the checks above moved it.
  private async staysBelow(v: Viewer, actor: { owner: boolean }, guildId: string) {
    if (actor.owner) return undefined
    const member = await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: v.userId } } })
    const mine = new Set<string>(member ? JSON.parse(member.roles) : [])
    return (before: Array<{ id: string; position: number }>, after: Map<string, number>) => {
      const roles = before.filter((r) => r.id !== guildId)
      const top = Math.max(0, ...roles.filter((r) => mine.has(r.id)).map((r) => r.position))
      const floor = Math.min(...roles.filter((r) => r.position >= top).map((r) => after.get(r.id)!))
      if (roles.some((r) => r.position < top && after.get(r.id)! >= floor)) throw new HttpError(403, 'You can only manage roles below your highest role')
    }
  }

  async deleteRole(v: Viewer, guildId: string, roleId: string) {
    const actor = await this.me(v, guildId, P.MANAGE_ROLES)
    if (roleId === guildId) throw new HttpError(400, '@everyone cannot be deleted')
    const role = await this.role(guildId, roleId)
    this.below(actor, role.position)
    this.agentRole(v, role.name, 'Only the hub owner can delete this role')
    await this.hub.twin.deleteRole({ guildId, roleId })
    for (const [channelId] of [...(await this.hub.store.overwrites())].filter(([, list]) => list.some((o) => o.id === roleId))) {
      await this.hub.store.setOverwrite(channelId, { id: roleId, remove: true })
    }
    this.hub.access.invalidate()
    return { deleted: roleId }
  }

  // { roles: [roleId] }: only roles below the actor's highest change hands.
  private async setRoles(v: Viewer, guildId: string, userId: string, body: Record<string, unknown>) {
    const actor = await this.me(v, guildId, P.MANAGE_ROLES)
    const member = await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId } } })
    if (!member) throw new HttpError(404, 'Unknown member')
    await this.reachable(v, actor, guildId, userId)
    if (!Array.isArray(body['roles']) || body['roles'].some((r) => typeof r !== 'string')) throw new HttpError(400, 'roles must be a list of role ids')
    const wanted = new Set((body['roles'] as string[]).filter((r) => r !== guildId))
    const before = new Set(JSON.parse(member.roles) as string[])
    const roles = new Map((await this.prisma.role.findMany({ where: { guildId } })).map((r) => [r.id, r]))
    for (const id of new Set([...wanted, ...before])) {
      if (wanted.has(id) === before.has(id)) continue
      const role = roles.get(id)
      if (!role) throw new HttpError(400, `Unknown role ${id}`)
      this.below(actor, role.position)
      this.agentRole(v, role.name, `Only the hub owner gives or takes the "${role.name}" role`)
      if (wanted.has(id)) this.checkGrant(actor, 0n, BigInt(role.permissions))
    }
    await this.hub.twin.setMemberRoles({ guildId, userId, roles: [...wanted] })
    this.hub.access.invalidate()
    return { user_id: userId, roles: [...wanted] }
  }

  // --- channel overwrites (Discord's "Manage Permissions" is Manage Roles in the channel)

  // The client confirms a review. It never supplies a source or a list of grants.
  private async categorySync(req: http.IncomingMessage, v: Viewer, id: string, body?: Record<string, unknown>) {
    if (body !== undefined && (!body || typeof body['revision'] !== 'string' || Object.keys(body).length !== 1)) throw new HttpError(400, 'Review the permissions first')
    const { access, store } = this.hub
    const view = await access.view(v.userId)
    const channel = await access.viewable(v.userId, id, P.MANAGE_ROLES)
    const guildId = channel.guildId
    if (!guildId || !view.listed.has(id) || ![0, 2, 5, 15].includes(channel.type) || !channel.parentId || !view.listed.has(channel.parentId)) throw new HttpError(404, 'No available category')
    const category = await access.viewable(v.userId, channel.parentId, P.MANAGE_ROLES)
    if (category.type !== 4 || category.guildId !== guildId) throw new HttpError(404, 'No available category')
    const actor = await this.me(v, guildId, 0n)
    const perms = view.listed.get(id)!
    const rows = await store.overwrites()
    const list = (key: string) => (rows.get(key) ?? []).sort((a, b) => a.id.localeCompare(b.id))
    const before = list(id), source = list(category.id)
    const stale = () => new HttpError(409, 'Permissions or category changed. Review the current settings again.')
    for (const target of new Set([...before, ...source].map(o => o.id))) {
      const a = before.find(o => o.id === target), b = source.find(o => o.id === target)
      const type = (a ?? b)!.type
      if (a && b && a.type !== b.type) throw stale()
      if (a?.allow === b?.allow && a?.deny === b?.deny) continue
      if (type === 0) {
        const role = await this.role(guildId, target)
        if (target !== guildId) this.below(actor, role.position)
      } else if (type === 1) {
        if (!await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: target } } })) throw new HttpError(404, 'Unknown member')
        await this.reachable(v, actor, guildId, target)
      } else throw stale()
      // Clearing a deny can grant access just as setting an allow can.
      const changed = (bits(a?.allow ?? '0', 'allow') ^ bits(b?.allow ?? '0', 'allow')) |
        (bits(a?.deny ?? '0', 'deny') ^ bits(b?.deny ?? '0', 'deny'))
      if ((changed & (~ALL | P.ADMINISTRATOR | P.MANAGE_GUILD)) || (b && (BigInt(b.allow) & BigInt(b.deny)))) throw new HttpError(403, 'These overrides cannot be synced here')
      // An imported channel overwrite cannot make a server administrator.
      this.checkGrant({ owner: actor.owner, perms: perms & ~P.ADMINISTRATOR }, 0n, changed)
    }
    const device = await this.hub.auth.requireDevice(req)
    if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId) throw new HttpError(403, 'Account changed')
    this.hub.checkIdentity(req, v.userId)
    if (!access.isCurrent(view)) throw stale()
    const review = { channel_id: id, category_id: category.id, channel: channel.name, category: category.name, before, source }
    const revision = createHmac('sha256', this.reviewKey).update(JSON.stringify([
      v.userId, device.id, view.version, guildId, channel.type, review,
    ])).digest('hex')
    if (body === undefined) return { ...review, revision }
    if (body['revision'] !== revision || JSON.stringify(before) === JSON.stringify(source)) throw stale()
    if (!await store.copyOverwrites(id, category.id, before, source, device.id, () => access.isCurrent(view))) throw stale()
    access.invalidate()
    this.hub.events.send('CHANNEL_PERMISSIONS_UPDATE', { channel_id: id, guild_id: guildId, permission_overwrites: source }, { channelId: id })
    this.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
    return { channel_id: id, category_id: category.id }
  }

  // { type: 0 role | 1 member, allow, deny } or null to remove.
  private async setOverwrite(v: Viewer, channelId: string, targetId: string, body: Record<string, unknown> | null) {
    const channel = await this.hub.access.viewable(v.userId, channelId)
    const change = await this.overwriteChange(v, channel, targetId, body)
    if (change) await this.hub.store.setOverwrite(channelId, change)
    return this.overwritesChanged(channel)
  }

  // { private, seen }: both rules of a private channel in one write, or neither. Who asks keeps access,
  // and @everyone may not view it. seen: the audience his page showed (channel-audience.ts).
  private async setPrivate(v: Viewer, channelId: string, body: Record<string, unknown>) {
    const on = body['private']
    if (typeof on !== 'boolean' || typeof body['seen'] !== 'string') throw new HttpError(400, 'Expected { private, seen }')
    const { access, store } = this.hub
    const channel = await access.viewable(v.userId, channelId)
    const guildId = channel.guildId!
    const view = await access.view(v.userId)
    const before = (await store.overwrites()).get(channelId) ?? []
    const roles = await this.prisma.role.findMany({ where: { guildId } })
    const members = await this.prisma.guildMember.findMany({ where: { guildId }, select: { userId: true, roles: true } })
    const stale = () => new HttpError(409, 'Server access changed. Check the audience and try again.')
    if (body['seen'] !== channelAudience({
      guildId, overwrites: before, botId: this.hub.options.config.botUserId,
      roles: roles.map((r) => ({ id: r.id, permissions: String(r.permissions) })),
      members: members.map((m) => ({ user_id: m.userId, roles: JSON.parse(m.roles) as string[] })),
    })) throw stale()
    const now = (id: string) => {
      const o = before.find((o) => o.id === id)
      return { allow: BigInt(o?.allow ?? '0'), deny: BigInt(o?.deny ?? '0') }
    }
    const rule = (type: 0 | 1, allow: bigint, deny: bigint) => (type === 0 && !allow && !deny ? null : { type, allow: String(allow), deny: String(deny) })
    const everyone = now(guildId), self = now(v.userId)
    const changes = [await this.overwriteChange(v, channel, guildId, on
      ? rule(0, everyone.allow & ~P.VIEW_CHANNEL, everyone.deny | P.VIEW_CHANNEL)
      : rule(0, everyone.allow, everyone.deny & ~P.VIEW_CHANNEL))]
    if (on) changes.push(await this.overwriteChange(v, channel, v.userId, rule(1, self.allow | P.VIEW_CHANNEL, self.deny & ~P.VIEW_CHANNEL)))
    if (!await store.setOverwrites(channelId, changes.filter((c) => c !== null), before, v.device.id, () => access.isCurrent(view))) throw stale()
    return this.overwritesChanged(channel)
  }

  // What one override becomes (null: nothing to change), once it is this person's to change.
  private async overwriteChange(v: Viewer, channel: { id: string; type: number; guildId: string | null }, targetId: string, body: Record<string, unknown> | null): Promise<Overwrite | { id: string; remove: true } | null> {
    if (THREAD_TYPES.has(channel.type)) throw new HttpError(400, 'Threads follow their channel\'s permissions')
    const guildId = channel.guildId!
    const actor = await this.me(v, guildId, 0n)
    const inChannel = await this.hub.access.channel(v.userId, channel.id)
    if (!actor.owner && (inChannel & P.ADMINISTRATOR) === 0n && (inChannel & P.MANAGE_ROLES) === 0n) throw new HttpError(403, 'Missing permissions')
    const existing = (await this.hub.store.overwrites()).get(channel.id)?.find((o) => o.id === targetId)
    const scope = { owner: actor.owner, perms: actor.owner ? ALL : inChannel }
    if (body === null) {
      if (!existing) return null
      if (existing.type === 0 && targetId !== guildId) this.below(actor, (await this.role(guildId, targetId)).position)
      if (existing.type === 1) await this.reachable(v, actor, guildId, targetId)
      this.checkGrant(scope, 0n, BigInt(existing.deny))
      return { id: targetId, remove: true }
    }
    const type = body['type']
    if (type !== 0 && type !== 1) throw new HttpError(400, 'type must be 0 (role) or 1 (member)')
    if (type === 0) {
      const role = await this.role(guildId, targetId)
      if (targetId !== guildId) this.below(actor, role.position)
    } else {
      if (!(await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: targetId } } }))) throw new HttpError(404, 'Unknown member')
      await this.reachable(v, actor, guildId, targetId)
    }
    const allow = bits(body['allow'] ?? '0', 'allow')
    const deny = bits(body['deny'] ?? '0', 'deny')
    if (allow & deny) throw new HttpError(400, 'A permission cannot be both allowed and denied')
    this.checkGrant(scope, BigInt(existing?.allow ?? '0'), allow)
    this.checkGrant(scope, BigInt(existing?.deny ?? '0'), deny)
    return { id: targetId, type, allow: String(allow), deny: String(deny) }
  }

  // Who can see what changed: devices refetch, and the channel's overwrites go to those who still see it.
  private async overwritesChanged({ id: channelId, guildId }: { id: string; guildId: string | null }) {
    this.hub.access.invalidate()
    const permission_overwrites = (await this.hub.store.overwrites()).get(channelId) ?? []
    this.hub.events.send('CHANNEL_PERMISSIONS_UPDATE', { channel_id: channelId, guild_id: guildId, permission_overwrites }, { channelId })
    this.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId: guildId! })
    return { channel_id: channelId, permission_overwrites }
  }
}
