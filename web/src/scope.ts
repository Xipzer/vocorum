// Who and what belongs where a channel is. In a server: that server's members and roles,
// never another server's. In a direct message: its two people, and no roles.

import type { Writer, Channel, HubState, Role, User } from './api.ts'
import { isDm, machineOf, writerMachine } from './store.ts'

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

/** The Discord bot a machine's agent is (machine_bots): the machine and that bot are one member. */
export const machineBotId = (state: HubState, machine: string | null | undefined) => (machine ? state.machine_bots?.[machine]?.discord_user_id : undefined)
/** The other way round: the machine this bot is, or none where it is nobody's or several machines share it. */
export function botMachine(state: HubState | null | undefined, id: string): string | undefined {
  const own = Object.entries(state?.machine_bots ?? {}).filter(([, bot]) => bot.discord_user_id === id)
  return own.length === 1 ? own[0]![0] : undefined
}

/** A name's colour where it shows for a machine: its bot's (role, else its own), as Discord colours
 *  that bot; anyone else's as nameColor. `machine` is the machine a bot's message or row is for. */
export function authorColor(state: HubState, channel: Channel | undefined, userId: string, machine?: string | null): string | undefined {
  const bot = machine ? state.machine_bots?.[machine] : undefined
  if (!bot) return nameColor(state, channel, userId)
  // The bot's role where it is a member; else the machine's own colour; else the bot user's.
  const role = rolesOf(state, channel, bot.discord_user_id).find((r) => r.color)
  if (role) return hex(role.color)
  if (bot.color != null) return hex(bot.color)
  return nameColor(state, channel, bot.discord_user_id) ?? nameColor(state, channel, userId)
}

/** A message author's name colour outside the chat (search, pins, the inbox), as the chat colours it:
 *  a bot's message takes the colour of the machine the channel is for. */
export const messageAuthorColor = (state: HubState | null | undefined, channel: Channel | undefined, author: { id: string; bot?: boolean; writer?: Writer }) =>
  state ? authorColor(state, channel, author.id, writerMachine(author, machineOf(state, channel))) : undefined

/** Who owns the server a channel is in (Discord's crown in its member list); no one in a direct message. */
export function ownerOf(state: HubState, channel: Channel | undefined): string | undefined {
  if (!channel || isDm(channel)) return undefined
  const id = guildOf(state, channel)
  return state.guilds?.find((g) => g.id === id)?.owner_id
}

/** Whether `other` is in the same place as `channel`: the same server, or the direct messages. */
export const sameGuild = (state: HubState, channel: Channel | undefined, other: Channel) => !channel || guildOf(state, channel) === guildOf(state, other)
