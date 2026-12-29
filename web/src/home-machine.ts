import type { Channel, GuildMember, HubState, MachineSummary } from './api.ts'
import { agentIn, type store } from './store.ts'

// Keep the assignment while offline so an open form stays with its owner.
// Only the hub can assign Home. A channel's display name is not an identity.
export function visibleHome(state: HubState | null) {
  const home = state?.general_agent
  if (!state?.hub_owner || !home || !state.machines.includes(home.machine)) return null
  const guild = state.input_guild_id ?? state.guild.id
  return state.channels.some(c => c.id === home.channel_id && c.type === 0 && (c.guild_id ?? state.guild.id) === guild) ? home : null
}

// As long as nothing says that the hub is away (`quiet`), a restart above all, his computers are what they were.
export function liveFleet(d: typeof store.data) {
  return d.state?.hub_owner === true && (d.quiet || (d.online && !d.presencePending)) && !d.pendingAccess && d.sessionsRead
}

export function onlineHome(d: typeof store.data) {
  const home = visibleHome(d.state)
  return home && liveFleet(d) && d.machines.some(m => m.name === home.machine && m.online === true) ? home : null
}

/** A new hub, to its owner: one channel to write in and no thread yet. */
export const oneChat = (state: HubState | null) => state?.first_steps === true && !state.threads.length && state.channels.filter((c) => c.type === 0).length === 1

// Asked at every change of anything, by each chat that stands open.
let asked: { users: HubState['users']; members: GuildMember[]; only: boolean } | null = null
function onlyHim({ users, me }: HubState, members: GuildMember[]) {
  if (asked?.users !== users || asked.members !== members) {
    const away = new Set(users.filter((u) => u.pending || u.discord).map((u) => u.id))
    asked = { users, members, only: members.some((m) => m.user_id === me.id) && members.every((m) => m.user_id === me.id || away.has(m.user_id)) }
  }
  return asked.only
}

/** The computer whose agent a new channel brings into a server that has none: the one of Home, else any that runs. */
export function comesInto(d: typeof store.data, guildId?: string) {
  if (!guildId || !liveFleet(d) || !d.state?.features?.includes('channel-agent')) return null
  const can = d.machines.filter((m) => m.online && m.agent_joins?.includes(guildId)), home = visibleHome(d.state)?.machine
  return (can.find((m) => m.name === home) ?? can[0])?.name ?? null
}

/** The channel his agent answers in, told in a server that holds no agent and nobody else who has been here: what he writes there
 *  reaches no one. A server brought from Discord names all its people and bots, of whom none is here yet. Empty: it has no channel
 *  of its own, and can be brought in here. */
export function answersElsewhere(d: typeof store.data, guildId?: string) {
  const home = onlineHome(d), state = d.state
  if (!state || !guildId || !home && !comesInto(d, guildId) || guildId === (state.input_guild_id ?? state.guild.id)) return null
  const members = state.members?.[guildId]
  return members && !d.machines.some((m) => m.agent_guilds?.includes(guildId)) && onlyHim(state, members) ? home?.channel_id ?? '' : null
}

/** The channel his agent answers in, told in the one that a server came with, once the agent has joined that server: it works in the
 *  channels made for it, and what he writes here reaches no one. One of this server where it has answered already, else Home. */
export function answersBeside(d: typeof store.data, channel?: Channel) {
  const state = d.state, guild = channel?.guild_id, members = guild && state?.members?.[guild]
  if (!state || !members || channel.type !== 0 || channel.name !== 'general' || guild === (state.input_guild_id ?? state.guild.id) || agentIn(state, channel)) return null
  const works = d.machines.filter((m) => m.agent_guilds?.includes(guild)).map((m) => m.name)
  const bots = new Set(state.users.filter((u) => u.bot).map((u) => u.id))
  if (!works.length || members.some((m) => m.user_id !== state.me.id && !bots.has(m.user_id))) return null
  return state.channels.find((c) => c.guild_id === guild && c.type === 0 && works.includes(agentIn(state, c) ?? ''))?.id ?? visibleHome(state)?.channel_id ?? null
}

/** Whether Create Channel makes this computer's new folder and its agent too (channel-agent.ts); in this server, or in any it works in. */
export function plansAgents(state: HubState | null, machine: MachineSummary | undefined, guildId?: string) {
  return state?.features?.includes('channel-agent') === true && (guildId ? machine?.agent_guilds?.includes(guildId) : !!machine?.agent_guilds?.length) === true
}

export function offersProjects(machine: MachineSummary | undefined) {
  return machine?.online === true && machine.features?.includes('projects') === true
}
