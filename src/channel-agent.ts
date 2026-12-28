// A new text channel with its agent (R165): Create Channel gives a computer and a folder, and the hub has that
// computer's Kimaki open the folder for the channel before the channel is there. Nobody sees a channel without its
// agent, no first message comes before it, and a refusal has no channel to take back.
//
//   app ─▶ POST /client/machines/:machine/projects/check {folder, guild_id, permission_overwrites} (changes nothing)
//       ─▶ POST /client/guilds/:id/channels {…, agent: {machine, registration, folder}}
//            hub ─ PROJECTS check, bind {channel_id, guild_id, slug | directory} ─▶ Kimaki
//            hub makes the channel under that id; if it cannot: PROJECTS unbind {channel_id}
//       ─▶ PUT  /client/machines/:machine/projects/root {path}: where its new folders go
//
// In a server no agent works in yet, that computer comes in with the channel (`joins`): before the folder, for its Kimaki
// opens none for a server it is not in, and out again when nothing was made.
//
// `seen` is what the dialog showed of who gets the folder. The hub looks again: is there more, nothing is made and
// the app asks anew. folder: {new: slug} never takes a folder that is there, {path} never makes one.
// A Kimaki that cannot bind (npm Kimaki, as friends run) has New project instead (machine-projects.ts).
// The hub's owner alone: it makes a folder on a computer and gives its agent orders.

import type http from 'node:http'
import { applyOverwrites, P } from './access.ts'
import { drivesAgents } from './full-access.ts'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import { match, readJson } from './http.ts'
import { projectSlug } from './project-slug.ts'
import { BIND_FEATURE, PROJECTS_FEATURE } from './machine-projects.ts'
import { machineTrust } from './machine-trust.ts'
import type { BotRow, Overwrite } from './store.ts'
import { TALK_MACHINE } from './machine-names.ts'

export const CHANNEL_AGENT_FEATURE = 'channel-agent'
const NEXT_NAMES = 9

export type AgentFolder = { new: string } | { path: string }
const SEEN = ['people', 'readers', 'channels', 'holds', 'copied'] as const
type Seen = Record<(typeof SEEN)[number], string[]>
export type AgentAsk = { machine: string; registration: string | undefined; folder: AgentFolder; seen: Seen }
type Opens = { channel_id: string; guild_id: string | null }
// how: that channel's folder is around this one, or in it. copiedTo: where Discord's Kimaki copies its threads.
type Holds = Opens & { how?: 'around' | 'in' }
type Checked = { directory: string; state: 'free' | 'there' | 'file'; inside: string | null; channels: Opens[]; holds: Holds[]; copiedTo: string | null }
type Place = { guildId: string; parentId: string | null; overwrites: Overwrite[] }

/** `reason`: what the app says it by. */
export class AgentRefused extends HttpError {
  constructor(status: number, message: string, readonly reason: 'folder-taken' | 'folder-gone' | 'folder-left' | 'not-here' | 'seen-less' | 'offline' | 'no-answer') { super(status, message) }
}

export function agentFolder(value: unknown): AgentFolder {
  const f = (value ?? {}) as Record<string, unknown>
  if (typeof f['new'] === 'string' && f['path'] === undefined && f['new'] && projectSlug(f['new']) === f['new']) return { new: f['new'] }
  if (typeof f['path'] === 'string' && f['new'] === undefined && f['path'].length <= 4096 && (f['path'].startsWith('/') || /^[A-Za-z]:[\\/]/.test(f['path']))) return { path: f['path'] }
  throw new HttpError(400, 'folder must be {new: a folder name} or {path: a full folder path}')
}
export function agentAsk(value: unknown): AgentAsk | null {
  if (value === undefined || value === null) return null
  const a = value as Record<string, unknown>
  if (typeof a['machine'] !== 'string' || !a['machine'] || (a['registration'] !== undefined && typeof a['registration'] !== 'string')) throw new HttpError(400, 'agent needs a machine and a folder')
  const said = (a['seen'] ?? {}) as Record<string, unknown>
  const seen = Object.fromEntries(SEEN.map((key) => {
    const ids = said[key]
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new HttpError(400, 'agent.seen needs the lists of ids projects/check answered: people, readers, channels, holds, copied')
    return [key, ids]
  })) as Seen
  return { machine: a['machine'], registration: a['registration'] as string | undefined, folder: agentFolder(a['folder']), seen }
}
const asks = (f: AgentFolder) => ('new' in f ? { slug: f.new } : { directory: f.path })
const lost = (e: unknown) => e instanceof HttpError && (e.status === 504 || e.status === 503)
const opens = (value: unknown): Holds[] => (Array.isArray(value) ? value : []).filter((c) => typeof c?.channel_id === 'string').map((c) => ({ channel_id: c.channel_id, guild_id: typeof c.guild_id === 'string' ? c.guild_id : null, ...((c.how === 'around' || c.how === 'in') && { how: c.how }) }))
// The app takes a 502, 503 or 504 for the hub itself being away, and waits for it. This is the computer behind it.
const said = (e: unknown) => {
  if (e instanceof HttpError && e.status === 503) return new AgentRefused(409, e.message, 'offline')
  return e instanceof HttpError && e.status === 504 ? new AgentRefused(409, e.message, 'no-answer') : e
}

export class ChannelAgents {
  // The computers whose Kimaki said it can, by their bot: one that is away is shown as away, not as one without an agent.
  private able = new Set<string>()
  // The server a computer comes into just now, with its first channel there. One at a time: its list of servers is written whole.
  private coming: { guildId: string; done: Promise<void> } | null = null

  constructor(private readonly hub: Hub) {}

  async start() {
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS folder_bots (client_id TEXT PRIMARY KEY)')
    this.able = new Set((await this.hub.store.db.execute('SELECT client_id FROM folder_bots')).rows.map((r) => String(r['client_id'])))
  }

  /** Its Kimaki connected and said what it can do. */
  async hello(key: string, features: readonly string[]) {
    const [client] = key.split(':') as [string]
    const can = features.includes(PROJECTS_FEATURE) && features.includes(BIND_FEATURE)
    if (can === this.able.has(client)) return
    if (can) this.able.add(client)
    else this.able.delete(client)
    await this.hub.store.db.execute({ sql: can ? 'INSERT OR IGNORE INTO folder_bots (client_id) VALUES (?)' : 'DELETE FROM folder_bots WHERE client_id = ?', args: [client] })
    this.hub.sessions.checkMachines()
  }

  /** The servers each of those computers works in, by its name in lower case. */
  async guilds(bots: BotRow[]) {
    return new Map(await Promise.all(bots.filter((b) => this.able.has(b.clientId)).map(async (b) => [b.machine.toLowerCase(), await this.hub.guildsOf(b.machine)] as const)))
  }

  /** The servers a new channel may bring each of those computers into, by its name in lower case: those with no agent yet. */
  async joins(bots: BotRow[]) {
    return new Map(await Promise.all(bots.filter((b) => this.able.has(b.clientId)).map(async (b) => [b.machine.toLowerCase(), await this.joinable(b.machine)] as const)))
  }

  // Who else is let in where one works already is named by `vocorum bots guilds`, as is each server of a semi-trusted one.
  private async joinable(machine: string) {
    const { config } = this.hub.options
    if (['admin', TALK_MACHINE].includes(machine.toLowerCase()) || machineTrust(config, machine) === 'semi') return []
    const none = this.hub.guilds.map((g) => g.id).filter((id) => id !== config.adminGuildId && this.hub.attended?.has(id) === false)
    if (!none.length || !config.semiTrusted?.length) return none
    const dedicated = new Set([...(await this.hub.store.botGuilds())].flatMap(([name, ids]) => (machineTrust(config, name) === 'semi' ? ids : [])))
    return none.filter((id) => !dedicated.has(id))
  }

  // Its first channel there is made with it in the server, or it is out again. Another channel of that server waits for this:
  // it would lose its agent with the first.
  private async withIt<T>(machine: string, guildId: string, id: string, make: () => Promise<T>): Promise<T> {
    for (;;) {
      const inIt = await this.hub.machineInGuild(machine, guildId)
      if (inIt && this.coming?.guildId !== guildId) return make()
      if (!this.coming) break
      await this.coming.done
    }
    // By the name its bot has: under another spelling it would be a second list.
    const name = [...this.hub.botTokens.values()].find((one) => one.toLowerCase() === machine.toLowerCase()) ?? machine
    const put = async (list: (now: string[]) => string[]) => { await this.hub.store.setBotGuilds(name, list(await this.hub.guildsOf(name))); await this.hub.reload() }
    const turn = Promise.withResolvers<void>()
    this.coming = { guildId, done: turn.promise }
    try {
      // It, or another computer, may have come into it meanwhile.
      if (await this.hub.machineInGuild(machine, guildId)) return await make()
      if (!(await this.joinable(machine)).includes(guildId)) throw new AgentRefused(409, `${machine} does not work in this server`, 'not-here')
      try {
        await put((now) => [...now, guildId])
        return await make()
      } catch (e) {
        // A channel that is there though its answer went wrong is given out when it is asked for again: it keeps its agent.
        if (!(await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { id: true } }))) {
          await put((now) => now.filter((one) => one !== guildId)).catch((error) => console.error(`[agents] ${machine} stays in a server without a channel of its own there:`, error))
        }
        throw e
      }
    } finally {
      this.coming = null
      turn.resolve()
    }
  }

  only(v: Viewer) {
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner gives a channel an agent')
  }

  // In a server its Kimaki works in or may come into, and one that opens a folder for a channel of the hub's.
  private async here(machine: string, guildId: string) {
    if (!(await this.hub.machineInGuild(machine, guildId)) && !(await this.joinable(machine)).includes(guildId)) throw new AgentRefused(409, `${machine} does not work in this server`, 'not-here')
    if (!this.hub.queues.connected(machine)) throw new AgentRefused(409, `${machine} is not connected`, 'offline')
    if (!this.hub.machineProjects.binds(machine)) throw new AgentRefused(409, `The Kimaki on ${machine} cannot open a folder for a channel. Update it, or use New project`, 'not-here')
  }

  private async look(machine: string, registration: string | undefined, guildId: string, folder: AgentFolder): Promise<Checked> {
    const answer = (await this.hub.machineProjects.passOn(machine, { op: 'check', guild_id: guildId, ...asks(folder) }, registration)) as Record<string, unknown> | null
    const state = answer?.['state']
    if (typeof answer?.['directory'] !== 'string' || (state !== 'free' && state !== 'there' && state !== 'file')) throw new HttpError(502, 'The machine returned an invalid project response')
    return { directory: answer['directory'], state, inside: typeof answer['inside'] === 'string' ? answer['inside'] : null, channels: opens(answer['channels']), holds: opens(answer['holds']), copiedTo: typeof answer['copied_to'] === 'string' ? answer['copied_to'] : null }
  }

  /** Where its threads are copied to on Discord, and who reads them there though the new channel is not theirs to read. */
  private async copied({ copiedTo }: Checked, { parentId }: Place, { people, readers }: { people: string[]; readers: string[] }) {
    if (!copiedTo || !(await this.hub.discordCopy.copies('', parentId))) return null
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id: copiedTo }, select: { name: true, guildId: true } })
    // One this hub does not have: who reads it there is not known here.
    if (!channel?.guildId) return { channel_id: copiedTo, name: null, readers: [] }
    const there = await this.audience({ guildId: channel.guildId, parentId: null, overwrites: (await this.hub.store.overwrites()).get(copiedTo) ?? [] })
    return { channel_id: copiedTo, name: channel.name, readers: [...there.people, ...there.readers].filter((id) => !people.includes(id) && !readers.includes(id)) }
  }

  /** Besides the hub's owner, in a channel of this server with these overrides: who could give its agent orders, and who could only read. */
  private async audience({ guildId, overwrites }: Place) {
    const prisma = this.hub.twin.prisma
    const names = new Map((await prisma.role.findMany({ where: { guildId }, select: { id: true, name: true } })).map((r) => [r.id, r.name]))
    const members = await prisma.guildMember.findMany({ where: { guildId, user: { bot: false } }, select: { userId: true } })
    const out = { people: [] as string[], readers: [] as string[] }
    for (const { userId } of members) {
      const guild = this.hub.access.isHubOwner(userId) ? null : await this.hub.access.guild(userId, guildId)
      if (!guild) continue
      const all = guild.owner || (guild.perms & P.ADMINISTRATOR) !== 0n
      const perms = all ? ~0n : applyOverwrites(guild.perms, overwrites, { guildId, roles: guild.roles, userId })
      if (!(perms & P.VIEW_CHANNEL)) continue
      const writes = (perms & (P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS)) !== 0n
      if (writes && drivesAgents({ owner: guild.owner, perms: guild.perms, roles: guild.roles.map((id) => names.get(id) ?? '') })) out.people.push(userId)
      // Without the history too: what comes in while he looks, he reads.
      else out.readers.push(userId)
    }
    return out
  }

  async handleClient(...asked: Parameters<ChannelAgents['route']>) {
    return this.route(...asked).catch((e) => { throw said(e) })
  }

  private async route(req: http.IncomingMessage, pathname: string, v: Viewer, where: (guildId: string, body: Record<string, unknown>) => Promise<Place>): Promise<unknown | undefined> {
    const check = match('/client/machines/:machine/projects/check', pathname)
    const root = match('/client/machines/:machine/projects/root', pathname)
    if (!check && !root) return undefined
    this.only(v)
    const machine = decodeURIComponent((check ?? root)!['machine']!)
    const body = await readJson(req)
    const registration = typeof body['expected_registration'] === 'string' ? body['expected_registration'] : undefined
    if (root) {
      if (req.method !== 'PUT') throw new HttpError(405, 'Method not allowed')
      const folder = agentFolder({ path: body['path'] })
      return this.hub.machineProjects.passOn(machine, { op: 'root', ...('path' in folder && { path: folder.path }) }, registration)
    }
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
    const guildId = body['guild_id']
    if (typeof guildId !== 'string' || !(await this.hub.access.canGuild(v.userId, guildId, P.MANAGE_CHANNELS))) throw new HttpError(404, 'Unknown guild')
    const folder = agentFolder(body['folder'])
    const place = await where(guildId, body)
    await this.here(machine, guildId)
    const seen = await this.look(machine, registration, guildId, folder)
    const who = await this.audience(place)
    let free: string | undefined
    if ('new' in folder && seen.state !== 'free') for (let n = 2; n <= NEXT_NAMES && !free; n++) {
      const next = `${folder.new.slice(0, 62)}-${n}`
      if ((await this.look(machine, registration, guildId, { new: next })).state === 'free') free = next
    }
    const { copiedTo: _, ...shown } = seen
    return { ...shown, ...(free && { free }), ...who, copied: await this.copied(seen, place, who) }
  }

  /** The channel `id`, made by `make` once its agent has its folder. */
  async make<T extends { id: string }>(v: Viewer, ask: AgentAsk, id: string, attempt: string | null, place: Place, make: () => Promise<T>): Promise<T> {
    return this.open(v, ask, id, attempt, place, make).catch((e) => { throw said(e) })
  }

  private async open<T extends { id: string }>(v: Viewer, ask: AgentAsk, id: string, attempt: string | null, place: Place, make: () => Promise<T>): Promise<T> {
    this.only(v)
    const { machine, registration, folder } = ask
    // Asked again after an answer that was lost.
    if (await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { id: true } })) return make()
    await this.here(machine, place.guildId)
    const seen = await this.look(machine, registration, place.guildId, folder)
    const mine = seen.channels.some((c) => c.channel_id === id)
    if (!mine) refuse(seen, folder)
    await this.sameAsSeen(ask, seen, place, id)
    return this.withIt(machine, place.guildId, id, () => this.opened(ask, id, attempt, place, seen, make))
  }

  private async opened<T extends { id: string }>(ask: AgentAsk, id: string, attempt: string | null, place: Place, seen: Checked, make: () => Promise<T>): Promise<T> {
    const { machine, registration, folder } = ask, projects = this.hub.machineProjects
    const bind = () => projects.passOn(machine, { op: 'bind', channel_id: id, guild_id: place.guildId, ...asks(folder) }, registration)
    // The same bind twice is one: an answer that did not come is asked for once more.
    await bind().catch((e) => { if (lost(e)) return bind(); throw e }).catch(async (e) => {
      if (lost(e)) await this.unbind(ask, id, seen.directory)
      throw e
    })
    if (attempt) this.hub.events.send('CHANNEL_AGENT', { attempt, step: 'kimaki' }, { hubOwner: true })
    try {
      return await make()
    } catch (e) {
      if (!(await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { id: true } }))) await this.unbind(ask, id, seen.directory)
      throw e
    }
  }

  // Somebody let in, or a channel opened, since he looked: he decides again.
  private async sameAsSeen({ seen }: AgentAsk, now: Checked, place: Place, id?: string) {
    const who = await this.audience(place)
    const { people, readers } = who
    const copied = await this.copied(now, place, who)
    const more = (list: string[], had: string[]) => list.some((one) => one !== id && !had.includes(one))
    const ids = (list: Opens[]) => list.map((c) => c.channel_id)
    if (more(people, seen.people) || more(readers, [...seen.readers, ...seen.people]) || more(ids(now.channels), seen.channels) || more(ids(now.holds), seen.holds) || more(copied?.readers ?? [], seen.copied)) {
      throw new AgentRefused(409, 'More people or channels reach this folder now', 'seen-less')
    }
  }

  private async unbind({ machine, registration }: AgentAsk, id: string, directory: string) {
    await this.hub.machineProjects.passOn(machine, { op: 'unbind', channel_id: id }, registration).catch(() => {
      throw new AgentRefused(409, `The channel was not made. The folder ${directory} may be left on ${machine}`, 'folder-left')
    })
  }

  /** The channel goes: the Kimaki that opened a folder for it forgets it. Tidiness alone, so nothing waits for it. */
  released(...ids: string[]) {
    for (const machine of new Set(this.hub.botTokens.values())) {
      if (this.hub.machineProjects.binds(machine)) for (const channel_id of ids) void this.hub.machineProjects.passOn(machine, { op: 'unbind', channel_id }).catch(() => {})
    }
  }
}

function refuse(seen: Checked, folder: AgentFolder) {
  if ('new' in folder && seen.state !== 'free') throw new AgentRefused(409, `${seen.directory} is there already`, 'folder-taken')
  if ('path' in folder && seen.state !== 'there') throw new AgentRefused(409, `${seen.directory} is not a folder any more`, 'folder-gone')
}
