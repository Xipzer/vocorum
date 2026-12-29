// Who is online, per user, for the member list: people through their signed-in
// devices' event connections (and the channel each shows), bots through their
// machines' gateway connections. Each person decides whether others see their
// status (show_presence) and where they are (show_activity); others only ever
// see channels they can view themselves. PRESENCE_UPDATE goes out per recipient.
// A person may choose a status, as on Discord: Do Not Disturb and Idle show as chosen,
// Invisible shows as offline to everyone else; Online keeps the idle that devices report.
// Bots get the same presence, invisible as offline, in PRESENCE_UPDATE.

import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'
import type { ChosenStatus, CustomStatus } from './store.ts'

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible' | 'offline'
export type UserPresence = {
  user_id: string
  status: PresenceStatus
  // A person's custom status; expires_at in ms, null: until cleared.
  custom_status?: { text: string; expires_at: number | null }
  // People: each connected app window. For anyone else only the chats they have open in front of them (`id` is the
  // chat's, `name` empty): which devices they have is theirs.
  devices?: Array<{ id: string; name: string; channel_id: string | null; visible: boolean }>
  // Bots: each machine that logs in as this bot user, with what it says it is doing.
  machines?: Array<{ machine: string; online: boolean; activity: string | null; activity_at?: number }>
  // A bot's custom status (op 3), the newest among the machines shown; null when cleared.
  activity?: string | null
  // Their status on Discord, from the machines' Discord bots (PUT /hub/mirror/presences). Kept apart
  // from `status`, which is Vocorum's own. Missing: offline on Discord, or not known.
  discord_status?: DiscordStatus
}

export type DiscordStatus = 'online' | 'idle' | 'dnd'
const DISCORD_STATUSES = new Set(['online', 'idle', 'dnd', 'offline'])
// The most present of a person's statuses on several machines' guild lists.
const RANK: Record<DiscordStatus, number> = { online: 3, dnd: 2, idle: 1 }

// The newest activity among these machines.
function newestActivity(machines: NonNullable<UserPresence['machines']>) {
  const set = machines.filter((m) => m.online && m.activity_at !== undefined).sort((a, b) => b.activity_at! - a.activity_at!)[0]
  return set?.activity ?? null
}

type Window = { userId: string; deviceId: string; name: string; channelId: string | null; visible: boolean }

export class Presence {
  // Per person: the presence and privacy last sent out, as JSON.
  private last = new Map<string, string>()
  private lastBots = new Map<string, string>()
  private timer: NodeJS.Timeout | null = null
  private unobserve: (() => void) | null = null
  private bots: Array<{ machine: string; token: string; userId: string | null }> = []
  private chosen = new Map<string, { status: ChosenStatus; customStatus: CustomStatus | null; at: number }>()
  private expiry: NodeJS.Timeout | null = null
  // Discord status per machine and guild it came from ("machine guild"), per person.
  private discordLists = new Map<string, Map<string, DiscordStatus>>()

  // As the last hub knew it (carried.ts): the windows open then, until each is back, and what each machine's bot said it does.
  private windows: Window[] = []
  private saidThen = new Map<string, { text: string | null; at: number }>()

  constructor(private readonly hub: Hub) {}

  private open(): Window[] {
    return this.hub.events.connections().map(({ userId, deviceId, name, channelId, visible }) => ({ userId, deviceId, name, channelId, visible }))
  }
  leave() {
    const said = this.hub.twin.gatewayActivities()
    return {
      windows: this.open(),
      said: this.bots.flatMap((b): Array<[string, { text: string | null; at: number }]> => { const a = said.get(b.token); return a ? [[b.machine, { text: a.text, at: a.at }]] : [] }),
      discord: [...this.discordLists].map(([key, list]): [string, Array<[string, DiscordStatus]>] => [key, [...list]]),
    }
  }
  hold({ windows, said, discord }: ReturnType<Presence['leave']>) {
    this.windows = windows
    this.saidThen = new Map(said)
    this.discordLists = new Map(discord.map(([key, list]) => [key, new Map(list)]))
  }
  over() {
    this.windows = []
    this.saidThen.clear()
    this.changed()
  }

  // PUT /hub/mirror/presences from a machine's bot, for a guild the hub has and the machine is in.
  // whole: the guild's full list (everyone missing is offline there); else only these changed.
  async fromDiscord(machine: string, guildId: string, body: Record<string, unknown>) {
    const list = body['presences']
    if (!Array.isArray(list) || list.length > 25_000) throw new HttpError(400, 'presences must be a list of at most 25000')
    const aliases = this.hub.mirror.aliases()
    const given = new Map<string, DiscordStatus | 'offline'>()
    for (const [i, item] of list.entries()) {
      const o = item as Record<string, unknown> | null
      const userId = o?.['user_id'], status = o?.['status']
      if (typeof userId !== 'string' || !/^\d{1,20}$/.test(userId) || typeof status !== 'string' || !DISCORD_STATUSES.has(status)) throw new HttpError(400, `presences[${i}] needs user_id and status (online, idle, dnd or offline)`)
      given.set(aliases[userId] ?? userId, status as DiscordStatus | 'offline')
    }
    // Only people of that guild here: nobody is brought into being, and no other guild is spoken for.
    const members = new Set((await this.hub.twin.prisma.guildMember.findMany({ where: { guildId, userId: { in: [...given.keys()] }, user: { bot: false } }, select: { userId: true } })).map((m) => m.userId))
    const key = `${machine} ${guildId}`
    const kept = body['whole'] === true ? new Map<string, DiscordStatus>() : new Map(this.discordLists.get(key))
    for (const [userId, status] of given) {
      if (!members.has(userId)) continue
      if (status === 'offline') kept.delete(userId)
      else kept.set(userId, status)
    }
    if (kept.size) this.discordLists.set(key, kept)
    else this.discordLists.delete(key)
    this.changed()
    return { people: kept.size }
  }

  // Only what machines connected now say: one whose bot went away no longer knows (the gateway
  // connection watch calls changed(), so its people drop at once).
  private discordStatuses(connected: ReadonlySet<string>): Map<string, DiscordStatus> {
    const live = new Set(this.bots.filter((b) => connected.has(b.token) || this.hub.carried.holds(b.machine)).map((b) => b.machine))
    const out = new Map<string, DiscordStatus>()
    for (const [key, list] of this.discordLists) {
      if (!live.has(key.slice(0, key.indexOf(' ')))) {
        this.discordLists.delete(key)
        continue
      }
      for (const [userId, status] of list) if (!out.has(userId) || RANK[status] > RANK[out.get(userId)!]) out.set(userId, status)
    }
    return out
  }

  async start() {
    for (const [userId, p] of Object.entries(await this.hub.store.profiles())) this.chosen.set(userId, { status: p.status, customStatus: p.customStatus, at: Date.now() })
    this.scheduleExpiry()
    await this.reload()
    this.unobserve = this.hub.twin.observeGatewayConnections(() => this.changed())
  }

  stop() {
    this.unobserve?.()
    if (this.timer) clearTimeout(this.timer)
    if (this.expiry) clearTimeout(this.expiry)
  }

  // The status a person chose, with a custom status that has not expired.
  settingsOf(userId: string, now = Date.now()): { status: ChosenStatus; custom_status: { text: string; expires_at: number | null } | null } {
    const c = this.chosen.get(userId)
    const custom = c?.customStatus && (c.customStatus.expiresAt === null || c.customStatus.expiresAt > now) ? c.customStatus : null
    return { status: c?.status ?? 'online', custom_status: custom && { text: custom.text, expires_at: custom.expiresAt } }
  }

  doNotDisturb(userId: string) {
    return this.chosen.get(userId)?.status === 'dnd'
  }

  async choose(userId: string, update: { status?: ChosenStatus; customStatus?: CustomStatus | null }) {
    await this.hub.store.setProfile(userId, update)
    const was = this.chosen.get(userId) ?? { status: 'online' as const, customStatus: null, at: 0 }
    this.chosen.set(userId, { status: update.status ?? was.status, customStatus: update.customStatus === undefined ? was.customStatus : update.customStatus, at: update.customStatus === undefined ? was.at : Date.now() })
    if (update.status === 'dnd') this.hub.dmCalls.hush(userId)
    this.scheduleExpiry()
    this.changed()
  }

  // Wakes when the next custom status expires, so everyone sees it go.
  private scheduleExpiry() {
    if (this.expiry) clearTimeout(this.expiry)
    this.expiry = null
    const now = Date.now()
    const next = Math.min(...[...this.chosen.values()].map((c) => c.customStatus?.expiresAt ?? Infinity).filter((t) => t > now))
    if (next === Infinity) return
    this.expiry = setTimeout(() => (this.changed(), this.scheduleExpiry()), Math.min(next - now + 50, 2 ** 31 - 1))
    this.expiry.unref()
  }

  // Bot tokens change only through the CLI.
  async reload() {
    const own = await this.hub.store.botUsers()
    this.bots = (await this.hub.store.listBots()).filter((b) => !b.revokedAt).map((b) => ({ machine: b.machine, token: `${b.clientId}:${b.secretHash}`, userId: own.get(b.machine)?.userId ?? null }))
    this.changed()
  }

  // Everyone's presence as they are, before privacy.
  private raw(): Map<string, UserPresence> {
    const { botUserId } = this.hub.options.config
    const out = new Map<string, UserPresence>()
    const open = this.open(), back = new Set(open.map((c) => c.deviceId))
    this.windows = this.windows.filter((w) => !back.has(w.deviceId))
    for (const c of [...open, ...this.windows]) {
      const entry = out.get(c.userId) ?? { user_id: c.userId, status: 'offline' as PresenceStatus, devices: [] }
      entry.devices!.push({ id: c.deviceId, name: c.name, channel_id: c.channelId, visible: c.visible })
      out.set(c.userId, entry)
    }
    for (const entry of out.values()) {
      const chosen = this.settingsOf(entry.user_id)
      entry.status = chosen.status !== 'online' ? chosen.status : entry.devices!.some((d) => d.visible) ? 'online' : 'idle'
      if (chosen.custom_status) entry.custom_status = chosen.custom_status
    }
    const connected = this.hub.twin.connectedGatewayTokens()
    const activities = this.hub.twin.gatewayActivities()
    // Each bot user with its machines: the shared bot, and machines that are their own bot user.
    const byUser = new Map<string, NonNullable<UserPresence['machines']>>([[botUserId, []]])
    for (const b of this.bots) {
      const held = this.hub.carried.holds(b.machine), online = connected.has(b.token) || held
      const activity = (connected.has(b.token) ? activities.get(b.token) : undefined) ?? (held ? this.saidThen.get(b.machine) : undefined)
      const userId = b.userId ?? botUserId
      byUser.set(userId, [...(byUser.get(userId) ?? []), { machine: b.machine, online, activity: activity?.text ?? null, ...(activity && { activity_at: activity.at }) }])
    }
    for (const [userId, machines] of byUser) out.set(userId, { user_id: userId, status: machines.some((m) => m.online) ? 'online' : 'offline', machines, activity: newestActivity(machines) })
    for (const [userId, status] of this.discordStatuses(connected)) {
      const entry = out.get(userId)
      if (entry?.machines) continue
      if (entry) entry.discord_status = status
      else out.set(userId, { user_id: userId, status: 'offline', discord_status: status })
    }
    return out
  }

  // What `viewer` may see of `presence`.
  // The bot: only the machines the viewer can see (null: none, so no bot at all).
  private async shape(presence: UserPresence, viewer: string, profiles: Record<string, { showPresence: boolean; showActivity: boolean }>, machinesOf?: ReadonlySet<string>): Promise<UserPresence | null> {
    if (presence.machines) {
      const visible = machinesOf ?? await this.hub.visibleMachines(viewer)
      const machines = presence.machines.filter((m) => visible.has(m.machine.toLowerCase()))
      return machines.length ? { ...presence, status: machines.some((m) => m.online) ? 'online' : 'offline', activity: newestActivity(machines), machines: machines.map(({ activity_at: _at, ...m }) => m) } : null
    }
    if (presence.user_id === viewer) return presence
    const profile = profiles[presence.user_id]
    if (presence.status === 'invisible' || (profile && !profile.showPresence)) return { user_id: presence.user_id, status: 'offline' }
    if (profile && !profile.showActivity) return { user_id: presence.user_id, status: presence.status, ...(presence.custom_status && { custom_status: presence.custom_status }), ...(presence.discord_status && { discord_status: presence.discord_status }) }
    const visible = await this.hub.access.listedChannels(viewer)
    const places = new Set(presence.devices?.flatMap((d) => (d.visible && d.channel_id && visible.has(d.channel_id) ? [d.channel_id] : [])))
    return { ...presence, ...(presence.devices && { devices: [...places].map((id) => ({ id, name: '', channel_id: id, visible: true })) }) }
  }

  // Presence of the people `viewer` shares a guild with, and the bot.
  // `machinesOf`: the machines `viewer` sees, where the caller knows them.
  async snapshotFor(viewer: string, machinesOf?: ReadonlySet<string>): Promise<Record<string, UserPresence>> {
    const peers = await this.hub.access.peers(viewer)
    const profiles = await this.hub.store.profiles()
    const out: Record<string, UserPresence> = {}
    for (const presence of this.raw().values()) {
      if (presence.user_id !== viewer && !peers.has(presence.user_id) && !presence.machines) continue
      const shaped = await this.shape(presence, viewer, profiles, machinesOf)
      if (shaped) out[presence.user_id] = shaped
    }
    for (const id of peers) if (id !== this.hub.options.config.botUserId) out[id] ??= { user_id: id, status: 'offline' }
    return out
  }

  // Coalesced: a reconnect storm sends one update per user.
  changed() {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush().catch((error) => console.error('[presence]', error))
    }, 100)
    this.timer.unref()
  }

  private async flush() {
    const profiles = await this.hub.store.profiles()
    const current = this.raw()
    const viewers = new Set(this.hub.events.connections().map((c) => c.userId))
    for (const id of new Set([...current.keys(), ...this.last.keys()])) {
      const presence = current.get(id) ?? { user_id: id, status: 'offline' as PresenceStatus }
      const privacy = { showPresence: profiles[id]?.showPresence ?? true, showActivity: profiles[id]?.showActivity ?? true }
      const key = JSON.stringify([presence, privacy])
      const was = this.last.get(id)
      if (was === key) continue
      if (current.has(id)) this.last.set(id, key)
      else this.last.delete(id)
      const [before, beforePrivacy] = was ? (JSON.parse(was) as [UserPresence, typeof privacy]) : [{ user_id: id, status: 'offline' as PresenceStatus }, privacy]
      const peers = presence.machines ? null : await this.hub.access.peers(id)
      // Only to those who would see a difference: what an Invisible person does stays unseen.
      const shapes = new Map<string, UserPresence>()
      // Of a person's presence the others differ only in the channels he has open: worked out once for all who see the same of those.
      const open = presence.machines ? null : [...new Set([presence, before].flatMap((p) => p.devices?.flatMap((d) => d.channel_id ?? []) ?? []))]
      const alike = new Map<string, UserPresence | null>()
      for (const viewer of viewers) {
        if (peers && viewer !== id && !peers.has(viewer)) continue
        const listed = open && viewer !== id ? await this.hub.access.listedChannels(viewer) : null
        const key = listed && open!.filter((channel) => listed.has(channel)).join()
        let news = key === null ? undefined : alike.get(key)
        if (news === undefined) {
          const shaped = await this.shape(presence, viewer, { [id]: privacy })
          news = shaped && JSON.stringify(shaped) !== JSON.stringify(await this.shape(before, viewer, { [id]: beforePrivacy })) ? shaped : null
          if (key !== null) alike.set(key, news)
        }
        if (news) shapes.set(viewer, news)
      }
      if (shapes.size) this.hub.events.send('PRESENCE_UPDATE', presence, { shape: (viewer) => shapes.get(viewer) ?? null })
      // Bots are told Vocorum's own presence only: a person known only from Discord is not new to them.
      if (!presence.machines && (presence.devices || this.lastBots.has(id))) await this.toBots(presence, !privacy.showPresence)
    }
  }

  // What bots see of a person: Discord's status, client_status per platform and the custom status.
  private async toBots(presence: UserPresence, hidden: boolean) {
    const status = hidden || presence.status === 'invisible' ? 'offline' : presence.status
    const clientStatus: Record<string, 'online' | 'idle' | 'dnd'> = {}
    if (status !== 'offline') {
      for (const c of this.hub.events.connections()) {
        if (c.userId !== presence.user_id) continue
        const platform = c.kind === 'app' ? 'desktop' : 'web'
        clientStatus[platform] = status === 'online' && !c.visible && clientStatus[platform] !== 'online' ? 'idle' : status
      }
    }
    const customStatus = presence.custom_status && status !== 'offline' ? { text: presence.custom_status.text, createdAt: this.chosen.get(presence.user_id)?.at ?? Date.now() } : null
    const key = JSON.stringify([status, clientStatus, customStatus])
    if (this.lastBots.get(presence.user_id) === key) return
    this.lastBots.set(presence.user_id, key)
    await this.hub.twin.simulatePresenceUpdate({ userId: presence.user_id, status, customStatus, clientStatus })
  }

  // Devices of a user that are in front right now: they see new messages live.
  visibleDevices(userId: string): Set<string> {
    return new Set(this.hub.events.connections().filter((c) => c.visible && c.userId === userId).map((c) => c.deviceId))
  }
}
