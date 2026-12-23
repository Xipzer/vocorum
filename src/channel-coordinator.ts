// One conversation in the channel itself, in place of a thread for each message (Kimaki's coordinator mode, R187).
// Off unless it is turned on for the channel. The choice is kept by the computer's Kimaki, where /toggle-coordinator
// writes it too, so the hub keeps nothing of it and asks each time:
//
//   app ─▶ GET /client/channels/:id/coordinator        ─▶ PROJECTS {request, op: 'coordinator', channel_id}
//       ─▶ PUT /client/channels/:id/coordinator {on}   ─▶ PROJECTS {request, op: 'coordinator', channel_id, on}
//   ◀─ {machine, state: 'here', on} | {machine, state: 'away' | 'old', on: null} | {machine: null}: no agent works here
//
// COORDINATOR_OFFER stays out of the hub's features until a channel in this mode has been tried in the whole app.

import type http from 'node:http'
import { P, THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import { drivesAgents } from './full-access.ts'
import type { Hub } from './hub.ts'
import { match, readJson } from './http.ts'

export const COORDINATOR_OFFER = 'channel-coordinator'
/** What a Kimaki says that answers `op: 'coordinator'`. */
export const COORDINATOR_FEATURE = 'projects-coordinator'
type Said = { machine: string; state: 'here'; on: boolean } | { machine: string; state: 'away' | 'old'; on: null } | { machine: null }

export class ChannelCoordinator {
  constructor(private readonly hub: Hub) {}

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<Said | undefined> {
    const id = match('/client/channels/:id/coordinator', pathname)?.['id']
    if (!id) return undefined
    if (req.method !== 'GET' && req.method !== 'PUT') throw new HttpError(405, 'Method not allowed')
    const channel = await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { type: true, guildId: true, parentId: true } })
    if (!channel?.guildId || !(await this.hub.access.can(v.userId, id, P.VIEW_CHANNEL))) throw new HttpError(404, 'Unknown channel')
    // It changes how the agent works, so whoever may not give it orders may not choose it either.
    if (!(await this.hub.access.can(v.userId, id, P.MANAGE_CHANNELS)) || !(await this.drives(v.userId, channel.guildId))) throw new HttpError(403, 'Missing permissions')
    if (THREAD_TYPES.has(channel.type) || channel.type !== 0) return { machine: null }
    const on = req.method === 'PUT' ? (await readJson(req))['on'] : undefined
    if (req.method === 'PUT' && typeof on !== 'boolean') throw new HttpError(400, 'on must be true or false')
    const said = await this.ask({ id, guildId: channel.guildId, parentId: channel.parentId }, on as boolean | undefined)
    if (on !== undefined && (said.machine === null || said.state !== 'here')) {
      throw new HttpError(409, said.machine === null ? 'No agent works in this channel' : said.state === 'away' ? `${said.machine} is not connected` : `Update the Kimaki on ${said.machine} first`)
    }
    return said
  }

  private async drives(userId: string, guildId: string) {
    if (this.hub.access.isHubOwner(userId)) return true
    const guild = await this.hub.access.guild(userId, guildId)
    if (!guild) return false
    const roles = await this.hub.twin.prisma.role.findMany({ where: { id: { in: guild.roles } }, select: { name: true } })
    return drivesAgents({ owner: guild.owner, perms: guild.perms, roles: roles.map((r) => r.name) })
  }

  private async ask(channel: { id: string; guildId: string; parentId: string | null }, on: boolean | undefined): Promise<Said> {
    const { queues, machineProjects, sessions, botTokens } = this.hub
    const machines: string[] = []
    for (const m of new Set(botTokens.values())) if (sessions.routesTo(m, channel.guildId) && (await this.hub.machineInGuild(m, channel.guildId))) machines.push(m)
    const able = machines.filter((m) => queues.hasFeature(m, COORDINATOR_FEATURE))
    // Which of them has the channel is asked first: the change goes to that one alone.
    const answers = await Promise.all(able.map((m) => this.of(m, { channel_id: channel.id }).then((a) => ({ m, a }), () => ({ m, a: null }))))
    const its = answers.find(({ a }) => typeof a?.['on'] === 'boolean')
    if (its) {
      const now = on === undefined || its.a!['on'] === on ? its.a! : await this.of(its.m, { channel_id: channel.id, on })
      if (typeof now['on'] !== 'boolean') throw new HttpError(502, 'The machine returned an invalid answer')
      return { machine: its.m, state: 'here', on: now['on'] }
    }
    const machine = await this.guess(channel, machines)
    if (!machine) return { machine: null }
    if (!queues.connected(machine) || answers.some(({ m, a }) => m === machine && a === null)) return { machine, state: 'away', on: null }
    return able.includes(machine) ? { machine: null } : { machine, state: 'old', on: null }
  }

  private async of(machine: string, d: Record<string, unknown>) {
    return ((await this.hub.machineProjects.passOn(machine, { op: 'coordinator', ...d })) ?? {}) as Record<string, unknown>
  }

  /** The computer whose agent works here when none says so itself: that of its newest thread, else that of its category. */
  private async guess({ id, guildId, parentId }: { id: string; guildId: string; parentId: string | null }, machines: string[]) {
    const { prisma } = this.hub.twin
    const threads = await prisma.channel.findMany({ where: { parentId: id }, orderBy: { id: 'desc' }, take: 5, select: { id: true } })
    const worked = threads.map((t) => this.hub.sessions.summaryOf(t.id)?.machine).find((m) => m)
    const category = parentId ? await prisma.channel.findUnique({ where: { id: parentId }, select: { name: true } }) : null
    const machine = worked ?? (category ? this.hub.sessions.machineOf(category.name ?? '', guildId) : null)
    return machines.find((m) => m.toLowerCase() === machine?.toLowerCase()) ?? null
  }
}
