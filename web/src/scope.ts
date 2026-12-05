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

/** The roles a person holds where a channel is, highest first; none in a direct message. */
export function rolesOf(state: HubState, channel: Channel | undefined, userId: string): Role[] {
  if (!channel || isDm(channel)) return []
  const held = state.members?.[guildOf(state, channel)]?.find((m) => m.user_id === userId)?.roles ?? []
  return rolesIn(state, channel).filter((r) => held.includes(r.id)).sort((a, b) => b.position - a.position)
}

const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`

/** The colour of a person's name where a channel is, as Discord: their highest role that has a
 *  colour, else the colour they chose for themselves, else none. */
export function nameColor(state: HubState, channel: Channel | undefined, userId: string): string | undefined {
  const role = rolesOf(state, channel, userId).find((r) => r.color)
  if (role) return hex(role.color)
  const own = state.users.find((u) => u.id === userId)?.color
  return own != null ? hex(own) : undefined
}

/** Whether `other` is in the same place as `channel`: the same server, or the direct messages. */
export const sameGuild = (state: HubState, channel: Channel | undefined, other: Channel) => !channel || guildOf(state, channel) === guildOf(state, other)
