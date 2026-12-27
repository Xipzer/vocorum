import type { HubState, MachineSummary } from './api.ts'
import type { store } from './store.ts'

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

/** Where his agent answers, told in a server that holds nobody but him: what he writes there reaches no one. */
export function homeFromAlone(d: typeof store.data, guildId?: string) {
  const home = onlineHome(d), state = d.state
  if (!home || !state || !guildId || guildId === (state.input_guild_id ?? state.guild.id)) return null
  const members = state.members?.[guildId]
  return members?.length === 1 && members[0]!.user_id === state.me.id ? home.channel_id : null
}

/** Whether Create Channel makes this computer's new folder and its agent too (channel-agent.ts); in this server, or in any it works in. */
export function plansAgents(state: HubState | null, machine: MachineSummary | undefined, guildId?: string) {
  return state?.features?.includes('channel-agent') === true && (guildId ? machine?.agent_guilds?.includes(guildId) : !!machine?.agent_guilds?.length) === true
}

export function offersProjects(machine: MachineSummary | undefined) {
  return machine?.online === true && machine.features?.includes('projects') === true
}
