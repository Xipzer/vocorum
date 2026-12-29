// Code by ~Xipzer
import { HttpError } from './auth.ts'
import { CALL_RIGHTS, DM_RIGHTS } from './dm-rights.ts'
import type { Hub } from './hub.ts'
import type { Overwrite } from './store.ts'

export const P = {
  CREATE_INSTANT_INVITE: 1n << 0n,
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  ADD_REACTIONS: 1n << 6n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  MENTION_EVERYONE: 1n << 17n,
  MANAGE_ROLES: 1n << 28n,
  USE_APPLICATION_COMMANDS: 1n << 31n,
  MANAGE_THREADS: 1n << 34n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
  PIN_MESSAGES: 1n << 51n,
} as const
export type PermissionName = keyof typeof P
export const ALL = Object.values(P).reduce((a, b) => a | b, 0n)

export const DEFAULT_EVERYONE = P.VIEW_CHANNEL | P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS | P.CREATE_PUBLIC_THREADS | P.ADD_REACTIONS | P.ATTACH_FILES | P.READ_MESSAGE_HISTORY | P.USE_APPLICATION_COMMANDS | P.CONNECT | P.SPEAK

export const decidesAgents = (roleName: string) => /^(no-)?kimaki$/i.test(roleName.trim())

export function botMayPermit(wanted: unknown, had: string | null) {
  try { return (parseBits(wanted ?? 0) & ~(had === null ? DEFAULT_EVERYONE : parseBits(had))) === 0n } catch { return false }
}

export const keepsFromAgents = (roleName: string) => /^no-kimaki$/i.test(roleName.trim())

export const THREAD_TYPES: ReadonlySet<number> = new Set([10, 11, 12])

export function parseBits(value: unknown): bigint {
  if (typeof value === 'string' && /^\d{1,20}$/.test(value)) return BigInt(value)
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
  throw new Error('permissions must be a decimal string')
}

export function applyOverwrites(base: bigint, overwrites: Overwrite[], { guildId, roles, userId }: { guildId: string; roles: string[]; userId: string }) {
  let perms = base
  const everyone = overwrites.find((o) => o.type === 0 && o.id === guildId)
  if (everyone) perms = (perms & ~BigInt(everyone.deny)) | BigInt(everyone.allow)
  let allow = 0n
  let deny = 0n
  for (const o of overwrites) {
    if (o.type === 0 && o.id !== guildId && roles.includes(o.id)) {
      allow |= BigInt(o.allow)
      deny |= BigInt(o.deny)
    }
  }
  perms = (perms & ~deny) | allow
  const member = overwrites.find((o) => o.type === 1 && o.id === userId)
  if (member) perms = (perms & ~BigInt(member.deny)) | BigInt(member.allow)
  return perms
}

export type Rights = ReadonlyMap<string, bigint>
export type View = {
  version: number
  guilds: Map<string, { perms: bigint; roles: string[]; topRole: number; owner: boolean }>

  channels: Rights

  listed: Rights
}

class Joined implements Rights {
  constructor(readonly parts: readonly Rights[]) {}
  get size() { return this.parts.reduce((sum, part) => sum + part.size, 0) }
  get(id: string) {
    for (const part of this.parts) {
      const bits = part.get(id)
      if (bits !== undefined) return bits
    }
    return undefined
  }
  has(id: string) { return this.get(id) !== undefined }
  *entries(): MapIterator<[string, bigint]> { for (const part of this.parts) yield* part; return undefined }
  *keys(): MapIterator<string> { for (const part of this.parts) yield* part.keys(); return undefined }
  *values(): MapIterator<bigint> { for (const part of this.parts) yield* part.values(); return undefined }
  [Symbol.iterator]() { return this.entries() }
  forEach(each: (bits: bigint, id: string, all: Rights) => void) { for (const [id, bits] of this) each(bits, id, this) }
}
const partsOf = (rights: Rights) => (rights instanceof Joined ? rights.parts : [rights])
const joined = (parts: readonly Rights[]) => (parts.length === 1 ? parts[0]! : new Joined(parts))

type Place = { channels: Map<string, bigint>; listed: Map<string, bigint>; closed: Array<{ id: string; ownerId: string | null; bits: bigint; listed: boolean }> }
type Channel = Awaited<ReturnType<Hub['twin']['channels']['all']>>[number]

type Server = {
  ownerId: string
  roles: Array<{ id: string; bits: bigint; position: number }>
  channels: Channel[]
  threads: Channel[]

  named: Set<string>
  places: Map<string, Place>
}
type Rules = { servers: Map<string, Server>; overwrites: Map<string, Overwrite[]>;   inside: Map<string, Set<string>> }

export const readable = (view: View) => new Set([...view.listed].filter(([, perms]) => (perms & P.READ_MESSAGE_HISTORY) !== 0n).map(([id]) => id))

const PRIVATE_THREAD = 12
const differing = (before: Rights, now: Rights) => [...[...before].filter(([id, bits]) => now.get(id) !== bits).map(([id]) => id), ...[...now.keys()].filter((id) => !before.has(id))]

const compared = new WeakMap<Rights, WeakMap<Rights, string[]>>()

export function* changedRights(before: Rights, now: Rights): Iterable<string> {
  const [a, b] = [partsOf(before), partsOf(now)]
  if (a.length !== b.length) return yield* differing(before, now)
  for (const [i, part] of a.entries()) {
    if (part === b[i]) continue
    let known = compared.get(part)
    if (!known) compared.set(part, (known = new WeakMap()))
    let ids = known.get(b[i]!)
    if (!ids) known.set(b[i]!, (ids = differing(part, b[i]!)))
    yield* ids
  }
}

export class Access {
  private version = 0
  private views = new Map<string, View>()
  private overwriteCache: Map<string, Overwrite[]> | null = null
  private ruled: { version: number; rules: Promise<Rules> } | null = null
  private ids = new WeakMap<Rights, ReadonlySet<string>>()

  constructor(private readonly hub: Hub) {}

  get owner() {
    return this.hub.options.config.ownerUserId
  }

  isHubOwner(userId: string) {
    return userId === this.owner
  }

  invalidate() {
    this.version++
    this.overwriteCache = null
    for (const listener of this.listeners) listener()
  }

  async threadMembersChanged(threadId: string | undefined) {
    const thread = threadId ? await this.hub.twin.prisma.channel.findUnique({ where: { id: threadId }, select: { type: true } }) : null
    if (!thread || thread.type === PRIVATE_THREAD) this.invalidate()
  }

  private listeners = new Set<() => void>()
  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  isCurrent(view: View) {
    return view.version === this.version
  }

  get generation() { return this.version }

  private async overwrites() {
    if (this.overwriteCache) return this.overwriteCache
    const version = this.version
    const rows = await this.hub.store.overwrites()

    if (version === this.version) this.overwriteCache = rows
    return rows
  }

  async view(userId: string): Promise<View> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const view = await this.loadView(userId)
      if (this.isCurrent(view)) return view
    }
    throw new HttpError(409, 'Permissions are changing. Try again.')
  }

  private async loadView(userId: string): Promise<View> {
    const cached = this.views.get(userId)
    if (cached && cached.version === this.version) return cached
    const version = this.version
    if (this.hub.guests.is(userId)) {
      const view = await this.hub.guests.view(userId, version)
      if (this.isCurrent(view)) this.views.set(userId, view)
      return view
    }
    const [rules, members] = [await this.rules(), await this.hub.twin.members.of(userId)]
    const view: View = { version, guilds: new Map(), channels: new Map(), listed: new Map() }
    const own = new Map<string, bigint>(), ownListed = new Map<string, bigint>()
    const channels: Rights[] = [], listed: Rights[] = []
    for (const [guildId, server] of rules.servers) {
      const member = members.find((m) => m.guildId === guildId)
      if (!member) continue
      const roles = JSON.parse(member.roles) as string[], has = new Set(roles)
      const owner = server.ownerId === userId
      let perms = 0n, topRole = 0
      for (const role of server.roles) {
        if (role.id === guildId) perms |= role.bits
        if (!has.has(role.id)) continue
        perms |= role.bits
        topRole = Math.max(topRole, role.position)
      }
      const admin = owner || (perms & P.ADMINISTRATOR) !== 0n
      view.guilds.set(guildId, { perms: admin ? ALL : perms, roles, topRole: owner ? Number.MAX_SAFE_INTEGER : topRole, owner })

      const alike = admin ? 'all' : [perms, ...roles.filter((id) => server.named.has(id)).sort(), server.named.has(userId) ? userId : ''].join()
      let place = server.places.get(alike)
      if (!place) server.places.set(alike, (place = this.place(server, rules.overwrites, { guildId, admin, perms, roles, userId })))
      channels.push(place.channels)
      listed.push(place.listed)
      for (const thread of place.closed) {
        if (thread.ownerId !== userId && !rules.inside.get(userId)?.has(thread.id)) continue
        own.set(thread.id, thread.bits)
        if (thread.listed) ownListed.set(thread.id, thread.bits)
      }
    }

    const dms = this.hub.dms.of(userId)
    const peers = dms.some((dm) => !dm.machine) ? await this.hub.twin.members.in([...view.guilds.keys()]) : new Set<string>()
    for (const dm of dms) {
      const other = dm.users.find((id) => id !== userId) ?? userId
      const bits = dm.machine ? DM_RIGHTS : this.hub.friends.open(dm.id) || peers.has(other) ? DM_RIGHTS | CALL_RIGHTS : P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY
      own.set(dm.id, bits)
      ownListed.set(dm.id, bits)
    }
    view.channels = joined(own.size || !channels.length ? [...channels, own] : channels)
    view.listed = joined(ownListed.size || !listed.length ? [...listed, ownListed] : listed)
    if (this.isCurrent(view)) this.views.set(userId, view)
    return view
  }

  private rules(): Promise<Rules> {
    if (this.ruled?.version === this.version) return this.ruled.rules
    const reading = { version: this.version, rules: this.readRules() }
    this.ruled = reading

    reading.rules.catch(() => { if (this.ruled === reading) this.ruled = null })
    return reading.rules
  }

  private async readRules(): Promise<Rules> {
    const { prisma, channels } = this.hub.twin
    const [guilds, overwrites, all] = [await prisma.guild.findMany({ where: { id: { in: [...this.hub.guildIds] } }, include: { roles: true } }), await this.overwrites(), await channels.all()]
    const inside = new Map<string, Set<string>>()
    if (all.some((c) => c.type === PRIVATE_THREAD)) for (const { userId, channelId } of await prisma.threadMember.findMany({ where: { channel: { type: PRIVATE_THREAD } }, select: { userId: true, channelId: true } })) {
      const his = inside.get(userId)
      if (his) his.add(channelId)
      else inside.set(userId, new Set([channelId]))
    }
    const servers = new Map(guilds.map((guild): [string, Server] => [guild.id, {
      ownerId: guild.ownerId, roles: guild.roles.map(({ id, permissions, position }) => ({ id, bits: BigInt(permissions), position })), channels: [], threads: [], named: new Set(), places: new Map(),
    }]))
    for (const channel of all) {
      const server = servers.get(channel.guildId ?? '')
      if (!server) continue
      if (THREAD_TYPES.has(channel.type)) server.threads.push(channel)
      else {
        server.channels.push(channel)
        for (const { id } of overwrites.get(channel.id) ?? []) if (id !== channel.guildId) server.named.add(id)
      }
    }
    return { servers, overwrites, inside }
  }

  private place(server: Server, overwrites: Map<string, Overwrite[]>, { guildId, admin, perms, roles, userId }: { guildId: string; admin: boolean; perms: bigint; roles: string[]; userId: string }): Place {
    const place: Place = { channels: new Map(), listed: new Map(), closed: [] }
    const put = (id: string, bits: bigint, listed: boolean) => {
      place.channels.set(id, bits)
      if (listed) place.listed.set(id, bits)
    }
    const fixtures = new Set<string>()
    for (const channel of server.channels) {

      if (this.hub.fixtures.has(channel.id) || (channel.parentId && this.hub.fixtures.has(channel.parentId))) fixtures.add(channel.id)
      const bits = admin ? ALL : applyOverwrites(perms, overwrites.get(channel.id) ?? [], { guildId, roles, userId })
      if (bits & P.VIEW_CHANNEL) put(channel.id, bits, !fixtures.has(channel.id))
    }
    for (const thread of server.threads) {
      const parent = thread.parentId ? place.channels.get(thread.parentId) : undefined
      if (parent === undefined) continue
      const listed = !fixtures.has(thread.parentId!) && !this.hub.fixtures.has(thread.id)

      if (thread.type === PRIVATE_THREAD && !admin && !(parent & P.MANAGE_THREADS)) place.closed.push({ id: thread.id, ownerId: thread.ownerId, bits: parent, listed })
      else put(thread.id, parent, listed)
    }
    return place
  }

  async channel(userId: string, channelId: string): Promise<bigint> {
    return (await this.view(userId)).channels.get(channelId) ?? 0n
  }

  async viewable(userId: string, channelId: string, perm = 0n) {
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId } })
    const inHub = this.hub.guildIds.has(channel?.guildId ?? '') || this.hub.dms.isMember(userId, channelId)
    if (!channel || !inHub || !(await this.can(userId, channelId, 0n))) throw new HttpError(404, 'Unknown channel')
    if (perm && !(await this.can(userId, channelId, perm))) throw new HttpError(403, 'Missing permissions')
    return channel
  }

  async can(userId: string, channelId: string, perm: bigint) {
    const perms = await this.channel(userId, channelId)
    return (perms & P.VIEW_CHANNEL) !== 0n && (perms & perm) === perm
  }

  async guild(userId: string, guildId: string) {
    return (await this.view(userId)).guilds.get(guildId) ?? null
  }

  async canGuild(userId: string, guildId: string, perm: bigint) {
    const guild = await this.guild(userId, guildId)
    return Boolean(guild && (guild.perms & perm) === perm)
  }

  async visibleChannels(userId: string): Promise<ReadonlySet<string>> {
    return this.idsOf((await this.view(userId)).channels)
  }

  private idsOf(rights: Rights) {
    let ids = this.ids.get(rights)
    if (!ids) this.ids.set(rights, (ids = new Set(rights.keys())))
    return ids
  }

  async listedChannels(userId: string): Promise<ReadonlySet<string>> {
    return this.idsOf((await this.view(userId)).listed)
  }

  async listed(userId: string, channelId: string) {
    return (await this.view(userId)).listed.has(channelId)
  }

  async fixture(userId: string, channelId: string) {
    const view = await this.view(userId)
    return view.channels.has(channelId) && !view.listed.has(channelId)
  }

  cachedCan(userId: string, channelId: string) {
    return this.views.get(userId)?.channels.has(channelId) ?? false
  }

  async peers(userId: string): Promise<ReadonlySet<string>> {
    return this.hub.twin.members.in([...(await this.view(userId)).guilds.keys()])
  }
}
