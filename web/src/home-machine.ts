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

export function liveFleet(d: typeof store.data) {
  return d.state?.hub_owner === true && d.online && !d.presencePending && !d.pendingAccess && d.sessionsRead
}

export function onlineHome(d: typeof store.data) {
  const home = visibleHome(d.state)
  return home && liveFleet(d) && d.machines.some(m => m.name === home.machine && m.online === true) ? home : null
}

export function offersProjects(machine: MachineSummary | undefined) {
  return machine?.online === true && machine.features?.includes('projects') === true
}
