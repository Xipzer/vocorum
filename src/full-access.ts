// Who besides the hub's owner may give orders to agents here, which is a shell on the machines: always told to the owner,
// and ended with one press. Worked out from the rights as they are, so it also shows for access given by hand or by an
// import. A Kimaki started with --allow-all-users takes orders from everyone in its servers: the hub does not see that.
//
// Someone with such a role and no way in (brought from Discord, never invited) is not in it: he cannot sign in.

import type http from 'node:http'
import os from 'node:os'
import { P } from './access.ts'
import { HttpError } from './auth.ts'
import { readJson } from './http.ts'
import type { Viewer } from './client-api.ts'
import { snowflakeTime } from './discord/rest.ts'
import type { Share } from './guests.ts'
import type { Hub } from './hub.ts'

export const FULL_ACCESS_FEATURE = 'full-access-v1'
const UNDO_MS = 10_000
const SETTLE_MS = 200

// Kimaki's own rule, in its order (memberCanUseKimaki in its ingress.ts): `perms` with those of @everyone.
export function drivesAgents(m: { owner: boolean; perms: bigint; roles: string[] }) {
  const roles = m.roles.map((name) => name.toLowerCase())
  return !roles.includes('no-kimaki') && (m.owner || (m.perms & (P.ADMINISTRATOR | P.MANAGE_GUILD)) !== 0n || roles.includes('kimaki'))
}

type Rows = {
  guilds: Array<{ id: string; ownerId: string | null }>
  roles: Array<{ id: string; guildId: string; name: string; permissions: string }>
  members: Array<{ guildId: string; userId: string; roles: string }>
}
/** The members who may, in any server. The owner of the hub is one of them. */
export function drivers({ guilds, roles, members }: Rows): Set<string> {
  const owners = new Map(guilds.map((g) => [g.id, g.ownerId]))
  const byId = new Map(roles.map((r) => [r.id, r]))
  return new Set(members.filter((m) => {
    // @everyone has its server's id.
    const held = [m.guildId, ...(JSON.parse(m.roles) as string[])].flatMap((id) => byId.get(id) ?? [])
    return drivesAgents({ owner: owners.get(m.guildId) === m.userId, perms: held.reduce((all, r) => all | BigInt(r.permissions || '0'), 0n), roles: held.map((r) => r.name) })
  }).map((m) => m.userId))
}

export type FullAccessPerson = { id: string; name: string; devices: number }
type StepName = 'sign-out' | 'servers' | 'account' | 'runs'
type Added = { kind: 'device' | 'code' | 'person' | 'role' | 'bot'; id: string; name: string; guild_id: string | null; at: number }
type Step = { step: StepName; ok: boolean; count?: number; failed?: string[] }
export type Ended = { id: string; name: string; already: boolean; steps: Step[]; undo_ms: number | null; from_discord: boolean; since: number | null; added: Added[]; missing: string[]; guest?: true; tailscale?: true }
// A person's places: servers with their roles, rights on single channels, private threads.
type Places = { shares?: Share[]; members: Array<{ guildId: string; roles: string }>; rights: Array<{ channel: string; allow: string; deny: string }>; threads: string[] }

class StepFailed extends Error {
  constructor(readonly failed: string[]) {
    super(failed.join(', '))
  }
}

export class FullAccess {
  private timer: NodeJS.Timeout | null = null
  private last: FullAccessPerson[] | null = null
  private unlisten: (() => void) | null = null
  // What Undo gives back, for its few seconds.
  private left = new Map<string, Places & { timer?: NodeJS.Timeout; until: number }>()
  // The last answer about each person: since when, and what Remove may take.
  private told = new Map<string, { since: number | null; added: Added[] }>()

  constructor(private readonly hub: Hub) {}

  private get prisma() {
    return this.hub.twin.prisma
  }

  private get db() {
    return this.hub.store.db
  }

  async start() {
    // When the hub first saw each person's access: one alert for it, also over a restart.
    await this.db.execute('CREATE TABLE IF NOT EXISTS full_access_since (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL)')
    this.unlisten = this.hub.access.onChange(() => this.changed())
    this.hub.store.deviceListeners.add(this.onDevices)
    this.changed()
  }

  stop() {
    this.unlisten?.()
    this.hub.store.deviceListeners.delete(this.onDevices)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stopped = true
    for (const { timer } of this.left.values()) clearTimeout(timer)
  }
  private stopped = false
  private readonly onDevices = () => this.changed()

  async list(): Promise<FullAccessPerson[]> {
    const guildId = { in: [...this.hub.guildIds] }
    const [guilds, roles, everybody, ways] = await Promise.all([
      this.prisma.guild.findMany({ where: { id: guildId }, select: { id: true, ownerId: true } }),
      this.prisma.role.findMany({ where: { guildId }, select: { id: true, guildId: true, name: true, permissions: true } }),
      Promise.all([...this.hub.guildIds].map((id) => this.hub.twin.members.list(id))).then((lists) => lists.flat()),
      this.hub.store.waysIn(),
    ])
    const known = await this.hub.twin.users.get(everybody.map((m) => m.userId)), members = everybody.filter((m) => known.get(m.userId)?.bot === false)
    const ids = [...drivers({ guilds, roles, members })].filter((id) => id !== this.hub.options.config.ownerUserId && ways.has(id))
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, globalName: true } }) : []
    return users.map((u) => ({ id: u.id, name: u.globalName ?? u.username, devices: ways.get(u.id)! })).sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  private changed() {
    if (this.timer || this.stopped) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tell().catch((error) => console.error('[access]', error))
    }, SETTLE_MS)
    this.timer.unref()
  }

  private async tell() {
    const now = await this.list()
    if (this.stopped || (this.last && JSON.stringify(now) === JSON.stringify(this.last))) return
    this.last = now
    const owner = this.hub.options.config.ownerUserId
    this.hub.events.send('FULL_ACCESS', { full_access: now }, { userId: owner })
    const known = new Set((await this.db.execute('SELECT user_id FROM full_access_since')).rows.map((r) => String(r['user_id'])))
    for (const id of known) if (!now.some((p) => p.id === id)) await this.db.execute({ sql: 'DELETE FROM full_access_since WHERE user_id = ?', args: [id] })
    for (const p of now) {
      if (known.has(p.id)) continue
      await this.db.execute({ sql: 'INSERT OR IGNORE INTO full_access_since (user_id, at) VALUES (?, ?)', args: [p.id, Date.now()] })
      const title = `${p.name} ${p.devices ? 'has' : 'will have'} full access to this computer${p.devices ? '' : ' once signed in'}`
      for (const d of (await this.hub.store.listDevices()).filter((d) => !d.revokedAt && this.hub.userOf(d) === owner)) {
        await this.hub.notifications.pushAll({ kind: 'security', title, body: 'You can end it in Vocorum at any time.', tag: `full-access:${p.id}`, url: '/', channel_id: '', guild_id: null, message_id: null }, { deviceId: d.id })
      }
    }
  }

  // The app of the hub's owner: no other person, Administrator or not.
  async handle(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    const at = /^\/client\/people\/(\d{1,20})\/end(\/undo|\/remove)?$/.exec(pathname)
    if (!at || req.method !== 'POST') return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner can end access')
    if (at[2] === '/undo') return this.undo(at[1]!)
    if (at[2] === '/remove') return this.remove(v, at[1]!, await readJson(req))
    return this.end(at[1]!, v.device.id)
  }

  /** Signs a person out on every device, and no code of theirs works any more. Answers how many devices were signed out. */
  async signOut(id: string, dropped: (codes: number) => void = () => {}): Promise<number> {
    let out = 0
    // A device can make a code for itself, and a code a device: again until neither is left.
    for (let round = 0; round < 5; round++) {
      const devices = await this.hub.signedInDevices(id)
      for (const d of devices) {
        await this.hub.store.revokeDevice(d.id)
        this.hub.disconnectDevice(d.id)
        await this.hub.leaveDocks(d.id)
      }
      const codes = await this.hub.store.dropPairings(id)
      out += devices.length
      dropped(codes)
      if (!devices.length && !codes) return out
    }
    throw new Error('devices or codes are still being made')
  }

  /** Signs a person out everywhere, takes them out of every server and stops what runs on their word. Their messages stay.
   *  A step that fails does not stop the next; asked again, what is left is done. `device`: the owner's in use. */
  async end(idOrName: string, device?: string): Promise<Ended> {
    const { config } = this.hub.options
    const user = await this.prisma.user.findFirst({ where: { OR: [{ id: idOrName }, { username: idOrName }], bot: false } })
    if (!user) throw new HttpError(404, `No person "${idOrName}"`)
    const id = user.id
    if (id === config.ownerUserId) throw new HttpError(400, 'The owner cannot be removed')
    if (this.hub.friends.is(id)) throw new HttpError(400, 'They have a Vocorum of their own. Use Disconnect on their profile.')
    if (this.hub.guests.is(id)) return this.endGuest(id, user.globalName ?? user.username)
    const [row] = (await this.db.execute({ sql: 'SELECT at FROM full_access_since WHERE user_id = ?', args: [id] })).rows
    // Pressed again: since when is as the first answer said.
    const since = row ? Number(row['at']) : (this.told.get(id)?.since ?? null)
    const added = since === null ? [] : await this.added(id, since, device)
    this.told.set(id, { since, added })
    const kept = this.left.get(id)
    const had = await this.places(id)
    const fromDiscord = await this.hub.community.cameFromDiscord(id, [...had.members, ...(kept?.members ?? [])].map((m) => m.guildId))

    const steps: Step[] = []
    const step = async (name: StepName, act: () => Promise<number>) => {
      try {
        steps.push({ step: name, ok: true, count: await act() })
      } catch (error) {
        console.error(`[access] ${name}`, error)
        steps.push({ step: name, ok: false, ...(error instanceof StepFailed && { failed: error.failed }) })
      }
    }
    let codes = 0
    const signOut = () => this.signOut(id, (dropped) => { codes += dropped })
    await step('sign-out', signOut)
    // Noted before anything is taken, so Undo has it also when a step fails half way. Its seconds begin with the answer:
    // stopping the runs can take longer than they last.
    if (had.members.length) {
      clearTimeout(kept?.timer)
      this.left.set(id, { members: [...had.members, ...(kept?.members ?? []).filter((k) => !had.members.some((m) => m.guildId === k.guildId))], rights: [...had.rights, ...(kept?.rights ?? [])], threads: [...had.threads, ...(kept?.threads ?? [])], until: Infinity })
    }
    await step('servers', async () => {
      for (const m of had.members) await this.hub.community.removedHere(m.guildId, id)
      // What was shut to them alone stays shut, should they ever be invited again.
      for (const r of had.rights) await this.hub.store.setOverwrite(r.channel, r.deny === '0' ? { id, remove: true } : { id, type: 1, allow: '0', deny: r.deny })
      await this.prisma.threadMember.deleteMany({ where: { userId: id, channelId: { in: had.threads } } })
      return had.members.length
    })
    await step('account', async () => {
      const known = Boolean((await this.hub.store.profiles())[id]?.tailscaleLogin)
      await this.hub.store.setProfile(id, { tailscaleLogin: null })
      await this.hub.refreshLogins()
      return known ? 1 : 0
    })
    this.hub.modelCatalogues.forget(id)
    this.hub.access.invalidate()
    await step('runs', () => this.stopRuns(id))
    // A code used at the very moment was no code any more and no device yet.
    if (steps[0]!.ok) steps[0] = await signOut().then((n) => ({ ...steps[0]!, count: steps[0]!.count! + n }), () => ({ step: 'sign-out' as const, ok: false }))
    await this.hub.voice.settled()
    const nothing = !codes && !had.rights.some((r) => r.allow !== '0') && !had.threads.length && steps.every((s) => s.ok && !s.count)
    const left = this.left.get(id)
    if (left && had.members.length) {
      left.until = Date.now() + UNDO_MS
      left.timer = setTimeout(() => this.left.delete(id), UNDO_MS)
      left.timer.unref()
    }
    // Routines are Kimaki's, and it does not say when each was made.
    return { id, name: user.globalName ?? user.username, already: nothing, steps, undo_ms: left ? Math.max(0, left.until - Date.now()) : null, from_discord: fromDiscord, since, added, missing: ['routine'] }
  }

  // A guest only reads: he is signed out and his shares are closed. He is no member, gave no orders and made nothing.
  private async endGuest(id: string, name: string): Promise<Ended> {
    const { guests } = this.hub
    const already = !guests.here(id)
    const steps: Step[] = []
    const step = async (what: StepName, act: () => Promise<number>) => {
      try {
        steps.push({ step: what, ok: true, count: await act() })
      } catch (error) {
        console.error(`[access] ${what}`, error)
        steps.push({ step: what, ok: false })
      }
    }
    // The shares first: from here on whatever is still signed in reads nothing.
    let was: Share[] = []
    await step('servers', async () => (was = await guests.end(id)).length)
    await step('sign-out', () => this.signOut(id))
    const tailscale = Boolean((await this.hub.store.profiles())[id]?.tailscaleLogin)
    await step('account', async () => {
      await this.hub.store.setProfile(id, { tailscaleLogin: null })
      await this.hub.refreshLogins()
      return tailscale ? 1 : 0
    })
    const kept = this.left.get(id)
    if (!already || was.length) {
      clearTimeout(kept?.timer)
      const timer = setTimeout(() => this.left.delete(id), UNDO_MS)
      timer.unref()
      this.left.set(id, { members: [], rights: [], threads: [], shares: was, until: Date.now() + UNDO_MS, timer })
    }
    const left = this.left.get(id)
    return { id, name, guest: true, ...(tailscale && { tailscale }), already: already && steps.every((s) => s.ok && !s.count), steps, undo_ms: left ? Math.max(0, left.until - Date.now()) : null, from_discord: false, since: null, added: [], missing: [] }
  }

  private async places(userId: string): Promise<Places> {
    const members = await this.prisma.guildMember.findMany({ where: { userId }, select: { guildId: true, roles: true } })
    const rights = [...(await this.hub.store.overwrites())].flatMap(([channel, list]) => list.filter((o) => o.type === 1 && o.id === userId).map((o) => ({ channel, allow: o.allow, deny: o.deny })))
    const threads = await this.prisma.threadMember.findMany({ where: { userId, channel: { type: 12 } }, select: { channelId: true } })
    return { members, rights, threads: threads.map((t) => t.channelId) }
  }

  // Runs whose last order came from this person, their messages that wait for a turn, and what they had scheduled.
  // Asked for in the owner's name, as he would by hand: the person is out by now.
  private async stopRuns(userId: string): Promise<number> {
    const scheduled = await this.hub.schedules.cancelAll(userId)
    const failed = new Set<string>()
    const ask = async (thread: string, act: () => Promise<unknown>) => {
      try {
        await act()
      } catch (error) {
        console.error(`[access] ${thread}`, error)
        failed.add(this.hub.sessions.summaryOf(thread)?.machine ?? thread)
      }
    }
    // The waiting ones first: a run that stops would start the next of them.
    const waiting = this.hub.queues.from(userId)
    // A message that waits, or was taken back, is no order, whoever wrote it. One that began meanwhile is.
    const queued = new Set<string>()
    let taken = 0
    await Promise.all(waiting.map(([thread, items]) => ask(thread, async () => {
      for (const item of items) {
        if (!(await this.hub.api.unqueue(thread, item.id))) continue
        taken++
        for (const m of [item, ...(item.parts ?? [])]) if (m.messageId) queued.add(m.messageId)
      }
    })))
    const busy = this.hub.sessions.list().filter((s) => s.state === 'busy' || s.activity?.working || s.activity?.background)
    for (const s of busy) for (const item of this.hub.queues.read(s.id).items) for (const m of [item, ...(item.parts ?? [])]) if (m.messageId) queued.add(m.messageId)
    const bots = new Set((await this.prisma.user.findMany({ where: { bot: true }, select: { id: true } })).map((u) => u.id))
    let runs = 0
    await Promise.all(busy.map(async ({ id: thread }) => {
      const recent = await this.prisma.message.findMany({ where: { channelId: thread, authorId: { notIn: [...bots] } }, orderBy: { id: 'desc' }, take: 50, select: { id: true, authorId: true } })
      if (recent.find((m) => !queued.has(m.id))?.authorId !== userId) return
      runs++
      await ask(thread, () => this.hub.api.stopRun(thread))
    }))
    if (failed.size) throw new StepFailed([...failed])
    return scheduled + taken + runs
  }

  private async undo(id: string) {
    const left = this.left.get(id)
    if (!left || left.until < Date.now()) throw new HttpError(410, 'It is too late to undo this')
    clearTimeout(left.timer)
    if (left.shares) await this.hub.guests.back(id, left.shares)
    for (const m of left.members) {
      if (!this.hub.guildIds.has(m.guildId)) continue
      await this.hub.community.comesBack(m.guildId, id)
      const there = new Set((await this.prisma.role.findMany({ where: { guildId: m.guildId }, select: { id: true } })).map((r) => r.id))
      await this.hub.twin.setMemberRoles({ guildId: m.guildId, userId: id, roles: (JSON.parse(m.roles) as string[]).filter((r) => there.has(r)) })
    }
    const channels = new Set((await this.prisma.channel.findMany({ where: { id: { in: [...left.rights.map((r) => r.channel), ...left.threads] } }, select: { id: true } })).map((c) => c.id))
    for (const r of left.rights) if (channels.has(r.channel)) await this.hub.store.setOverwrite(r.channel, { id, type: 1, allow: r.allow, deny: r.deny })
    for (const channelId of left.threads) if (channels.has(channelId)) await this.prisma.threadMember.upsert({ where: { channelId_userId: { channelId, userId: id } }, create: { channelId, userId: id }, update: {} })
    // Not before: one that fails half way can be asked for again.
    this.left.delete(id)
    this.hub.access.invalidate()
    return null
  }

  // What was made since the hub first saw the access; by whom is not known. The owner's devices and open codes first: one
  // of them would survive the End.
  private async added(userId: string, since: number, device?: string): Promise<Added[]> {
    const { ownerUserId } = this.hub.options.config
    const devices = await this.hub.store.listDevices()
    const guildId = { in: [...this.hub.guildIds] }
    const people = await this.prisma.user.findMany({ where: { bot: false, id: { notIn: [userId, ownerUserId] }, members: { some: { guildId } } }, select: { id: true, username: true, globalName: true } })
    const roles = await this.prisma.role.findMany({ where: { guildId }, select: { id: true, name: true, guildId: true } })
    const here = new Set(this.hub.queues.machineNodes().filter((n) => n.hostname === os.hostname()).map((n) => n.machine.toLowerCase()))
    // Someone who was there before (brought from Discord) counts from the first device.
    const came = (id: string) => devices.filter((d) => d.userId === id).reduce((min, d) => Math.min(min, d.createdAt), Infinity)
    const lists: Added[][] = [
      devices.filter((d) => !d.revokedAt && !d.local && d.id !== device && this.hub.userOf(d) === ownerUserId).map((d) => ({ kind: 'device', id: d.id, name: d.name, guild_id: null, at: d.createdAt })),
      (await this.hub.store.openPairings(ownerUserId)).map((p) => ({ kind: 'code', id: p.id, name: p.name, guild_id: null, at: p.createdAt ?? since })),
      people.map((u) => ({ kind: 'person', id: u.id, name: u.globalName ?? u.username, guild_id: null, at: Number.isFinite(came(u.id)) ? came(u.id) : snowflakeTime(u.id) })),
      roles.map((r) => ({ kind: 'role', id: r.id, name: r.name, guild_id: r.guildId, at: snowflakeTime(r.id) })),
      // Never the Kimaki of the hub's own computer.
      (await this.hub.store.listBots()).filter((b) => !b.revokedAt && !here.has(b.machine.toLowerCase())).map((b) => ({ kind: 'bot', id: b.machine, name: b.machine, guild_id: null, at: b.createdAt })),
    ]
    return lists.flatMap((list) => list.filter((a) => a.at >= since).sort((a, b) => b.at - a.at))
  }

  // Only what stood in the last answer.
  private async remove(v: Viewer, id: string, body: Record<string, unknown>) {
    const item = this.told.get(id)?.added.find((a) => a.kind === body['kind'] && a.id === body['id'])
    if (!item || item.id === v.device.id) throw new HttpError(404, 'Not in the list')
    if (item.kind === 'device') {
      await this.hub.store.revokeDevice(item.id)
      await this.hub.leaveDocks(item.id)
      this.hub.disconnectDevice(item.id)
    } else if (item.kind === 'code') await this.hub.store.dropPairing(item.id)
    else if (item.kind === 'person') {
      if ((await this.end(item.id)).steps.some((s) => !s.ok)) throw new HttpError(500, 'Not everything was done. Try again.')
    }
    else if (item.kind === 'role') {
      if (await this.prisma.role.findUnique({ where: { id: item.id }, select: { id: true } })) await this.hub.members.deleteRole(v, item.guild_id!, item.id)
    } else if (await this.hub.store.revokeBot(item.id)) await this.hub.reload()
    return null
  }
}
