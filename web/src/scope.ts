// Who and what belongs where a channel is. In a server: that server's members and roles,
// never another server's. In a direct message: its two people, and no roles.

import type { Channel, HubState, Role, User } from './api.ts'
import { isDm } from './store.ts'

const guildOf = (state: HubState, channel: Channel) => channel.guild_id ?? state.guild.id

export function peopleIn(state: HubState, channel: Channel | undefined): User[] {
  if (!channel) return state.users
  if (isDm(channel)) {
    const others = (channel.recipients ?? []).filter((u) => u.id !== state.me.id).map((u) => state.users.find((x) => x.id === u.id) ?? u)
    return [...state.users.filter((u) => u.id === state.me.id), ...others]
  }
  const members = state.members?.[guildOf(state, channel)]
  if (!members) return state.users
  const ids = new Set(members.map((m) => m.user_id))
  return state.users.filter((u) => ids.has(u.id))
}

/** The server's roles, without @everyone. */
export function rolesIn(state: HubState, channel: Channel | undefined): Role[] {
  if (!channel) return Object.entries(state.roles ?? {}).flatMap(([guildId, list]) => list.filter((r) => r.id !== guildId))
  if (isDm(channel)) return []
  const guildId = guildOf(state, channel)
  return (state.roles?.[guildId] ?? []).filter((r) => r.id !== guildId)
}

/** Whether `other` is in the same place as `channel`: the same server, or the direct messages. */
export const sameGuild = (state: HubState, channel: Channel | undefined, other: Channel) => !channel || guildOf(state, channel) === guildOf(state, other)
