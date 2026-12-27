// Code by ~Xipzer
import { HttpError } from './auth.ts'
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

const DM_PERMS = P.VIEW_CHANNEL | P.SEND_MESSAGES | P.READ_MESSAGE_HISTORY | P.ATTACH_FILES | P.ADD_REACTIONS | P.USE_APPLICATION_COMMANDS

export type View = {
  version: number
  guilds: Map<string, { perms: bigint; roles: string[]; topRole: number; owner: boolean }>

  channels: Map<string, bigint>

  listed: Map<string, bigint>
}

export const readable = (view: View) => new Set([...view.listed].filter(([, perms]) => (perms & P.READ_MESSAGE_HISTORY) !== 0n).map(([id]) => id))

export class Access {
  private version = 0
  private views = new Map<string, View>()
  private overwriteCache: Map<string, Overwrite[]> | null = null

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
    if (!thread || thread.type === 12) this.invalidate()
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
    const prisma = this.hub.twin.prisma
    const guildIds = [...this.hub.guildIds]
    const members = await prisma.guildMember.findMany({ where: { userId, guildId: { in: guildIds } } })
    const guildRows = await prisma.guild.findMany({ where: { id: { in: members.map((m) => m.guildId) } }, include: { roles: true } })
    const overwrites = await this.overwrites()
    const everyChannel = await this.hub.twin.channels.all()
    const view: View = { version, guilds: new Map(), channels: new Map(), listed: new Map() }
    const fixtures = new Set<string>()
    let privateThreads: Set<string> | undefined
    for (const guild of guildRows) {
      const member = members.find((m) => m.guildId === guild.id)!
      const roles = JSON.parse(member.roles) as string[]
      const owner = guild.ownerId === userId
      const everyone = guild.roles.find((r) => r.id === guild.id)
      let perms = BigInt(everyone?.permissions ?? '0')
      let topRole = 0
      for (const role of guild.roles) {
        if (!roles.includes(role.id)) continue
        perms |= BigInt(role.permissions)
        topRole = Math.max(topRole, role.position)
      }
      const admin = owner || (perms & P.ADMINISTRATOR) !== 0n
      view.guilds.set(guild.id, { perms: admin ? ALL : perms, roles, topRole: owner ? Number.MAX_SAFE_INTEGER : topRole, owner })
      const channels = everyChannel.filter((c) => c.guildId === guild.id)
      const byId = new Map(channels.map((c) => [c.id, c]))
      for (const channel of channels) {
        if (THREAD_TYPES.has(channel.type)) continue
        const own = admin ? ALL : applyOverwrites(perms, overwrites.get(channel.id) ?? [], { guildId: guild.id, roles, userId })
        if (own & P.VIEW_CHANNEL) view.channels.set(channel.id, own)

        if (this.hub.fixtures.has(channel.id) || (channel.parentId && this.hub.fixtures.has(channel.parentId))) fixtures.add(channel.id)
      }
      for (const channel of channels) {
        if (!THREAD_TYPES.has(channel.type)) continue
        const parent = channel.parentId ? view.channels.get(channel.parentId) : undefined
        if (parent === undefined || !byId.has(channel.parentId!)) continue

        if (channel.type === 12 && !admin && !(parent & P.MANAGE_THREADS) && channel.ownerId !== userId && !(privateThreads ??= new Set((await prisma.threadMember.findMany({ where: { userId, channel: { type: 12 } }, select: { channelId: true } })).map((t) => t.channelId))).has(channel.id)) continue
        view.channels.set(channel.id, parent)
        if (fixtures.has(channel.parentId!)) fixtures.add(channel.id)
      }
    }

    const dms = this.hub.dms.of(userId)
    const peers = dms.some((dm) => !dm.machine) ? new Set((await prisma.guildMember.findMany({ where: { guildId: { in: [...view.guilds.keys()] } }, select: { userId: true } })).map((m) => m.userId)) : new Set<string>()
    for (const dm of dms) {
      const other = dm.users.find((id) => id !== userId) ?? userId
      view.channels.set(dm.id, dm.machine ? DM_PERMS : this.hub.friends.open(dm.id) ? DM_PERMS : peers.has(other) ? DM_PERMS | P.CONNECT | P.SPEAK : P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY)
    }
    for (const [id, bits] of view.channels) if (!fixtures.has(id)) view.listed.set(id, bits)
    if (this.isCurrent(view)) this.views.set(userId, view)
    return view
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

  async visibleChannels(userId: string): Promise<Set<string>> {
    return new Set((await this.view(userId)).channels.keys())
  }

  async listedChannels(userId: string): Promise<Set<string>> {
    return new Set((await this.view(userId)).listed.keys())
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

  async peers(userId: string): Promise<Set<string>> {
    const guilds = [...(await this.view(userId)).guilds.keys()]
    const members = await this.hub.twin.prisma.guildMember.findMany({ where: { guildId: { in: guilds } }, select: { userId: true } })
    return new Set(members.map((m) => m.userId))
  }
}
