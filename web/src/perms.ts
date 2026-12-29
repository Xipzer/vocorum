// What the signed-in person may do, from the hub's computed permissions (Discord's
// bits as decimal strings on guilds, channels and threads). Hubs that send none
// are single-person hubs: everything is allowed.

import type { Channel } from './api.ts'
import type { IconName } from './icons.tsx'
import { CALL_RIGHTS, DM_RIGHTS } from '../../src/dm-rights.ts'
import { isDm, store, THREAD_TYPES } from './store.ts'

export const P = {
  CREATE_INSTANT_INVITE: 1n << 0n,
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  ADD_REACTIONS: 1n << 6n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MENTION_EVERYONE: 1n << 17n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  MANAGE_ROLES: 1n << 28n,
  USE_APPLICATION_COMMANDS: 1n << 31n,
  MANAGE_THREADS: 1n << 34n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
  PIN_MESSAGES: 1n << 51n,
} as const
export type PermissionName = keyof typeof P

// The permissions the UI offers, grouped like Discord's role editor.
export const PERMISSION_GROUPS: Array<{ title: string; items: Array<{ bit: bigint; label: string; note: string; channel?: boolean }> }> = [
  {
    title: 'General',
    items: [
      { bit: P.VIEW_CHANNEL, label: 'View Channels', note: 'See channels and read what is in them.', channel: true },
      { bit: P.MANAGE_CHANNELS, label: 'Manage Channels', note: 'Create, edit and delete channels.', channel: true },
      { bit: P.MANAGE_ROLES, label: 'Manage Roles', note: 'Edit lower roles and channel access.', channel: true },
      { bit: P.MANAGE_GUILD, label: 'Manage Server', note: 'Its name and icon, and who is in it.' },
      { bit: P.CREATE_INSTANT_INVITE, label: 'Create Invite', note: 'Invite people to the server.', channel: true },
    ],
  },
  {
    title: 'Text',
    items: [
      { bit: P.SEND_MESSAGES, label: 'Send Messages', note: 'Post in channels.', channel: true },
      { bit: P.ADD_REACTIONS, label: 'Add Reactions', note: 'React to messages with emoji.', channel: true },
      { bit: P.ATTACH_FILES, label: 'Attach Files', note: 'Upload files and voice notes.', channel: true },
      { bit: P.READ_MESSAGE_HISTORY, label: 'Read Message History', note: 'See what was sent before they came.', channel: true },
      { bit: P.MENTION_EVERYONE, label: 'Mention @everyone, @here, and All Roles', note: 'Notify everyone, and any role.', channel: true },
      { bit: P.PIN_MESSAGES, label: 'Pin Messages', note: 'Pin and unpin messages.', channel: true },
      { bit: P.MANAGE_MESSAGES, label: 'Manage Messages', note: 'Delete and pin others’ messages.', channel: true },
      { bit: P.USE_APPLICATION_COMMANDS, label: 'Use Application Commands', note: 'Run slash commands from bots.', channel: true },
    ],
  },
  {
    title: 'Threads',
    items: [
      { bit: P.CREATE_PUBLIC_THREADS, label: 'Create Threads', note: 'Start threads from channels.', channel: true },
      { bit: P.SEND_MESSAGES_IN_THREADS, label: 'Send Messages in Threads', note: 'Post in threads, agents’ too.', channel: true },
      { bit: P.MANAGE_THREADS, label: 'Manage Threads', note: 'Rename, archive and delete any thread.', channel: true },
    ],
  },
  {
    title: 'Voice',
    items: [
      { bit: P.CONNECT, label: 'Connect', note: 'Join voice channels and listen.', channel: true },
      { bit: P.SPEAK, label: 'Speak', note: 'Talk in voice channels.', channel: true },
    ],
  },
  {
    title: 'Advanced',
    items: [{ bit: P.ADMINISTRATOR, label: 'Administrator', note: 'Every permission, in every channel.' }],
  },
]

export const bits = (value: string | undefined | null) => (value ? BigInt(value) : 0n)

// The person's permissions in a guild, or in a channel (threads carry their channel's).
export function permissionsIn(channel?: Channel | string | null, guildId?: string): bigint | null {
  const state = store.data.state
  if (!state) return null
  const c = typeof channel === 'string' ? store.channel(channel) : channel
  if (c?.permissions != null) return bits(c.permissions)
  if (c && isDm(c)) return c.machine ? DM_RIGHTS : DM_RIGHTS | CALL_RIGHTS
  const gid = c?.guild_id ?? guildId ?? state.guild?.id
  const guild = state.guilds?.find((g) => g.id === gid)
  return guild?.permissions != null ? bits(guild.permissions) : null
}

// can(P.SEND_MESSAGES, channel): every bit asked for, or Administrator.
export function can(want: bigint, channel?: Channel | string | null, guildId?: string): boolean {
  const have = permissionsIn(channel, guildId)
  if (have === null) return true
  if (have & P.ADMINISTRATOR) return true
  return (have & want) === want
}

// Whether he may post in a channel: Send Messages, in a thread Send Messages in Threads. A locked thread takes
// messages only from who may manage threads, as on Discord, which keeps the message box for moderators and
// shows everyone else the locked notice instead. An archived thread is each surface's own case.
export function canSend(channel: Channel): boolean {
  if (!THREAD_TYPES.has(channel.type)) return can(P.SEND_MESSAGES, channel)
  return can(P.SEND_MESSAGES_IN_THREADS, channel) && (!channel.thread_metadata?.locked || can(P.MANAGE_THREADS, channel))
}

/** Whether his own messages there can still be changed: a locked thread leaves him that. */
export const canEdit = (channelId: string) => {
  const channel = store.channel(channelId)
  return can(channel && THREAD_TYPES.has(channel.type) ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES, channel)
}

// A private channel: @everyone (the overwrite whose id is the server's) may not view it, as Create
// Channel's Private switch makes it. Its glyph carries a lock, as Discord's.
export function isPrivate(channel: Channel): boolean {
  const gid = channel.guild_id ?? store.data.state?.guild?.id
  const everyone = channel.permission_overwrites?.find((o) => o.id === gid)
  return Boolean(everyone && bits(everyone.deny) & P.VIEW_CHANNEL)
}

// A channel's glyph wherever it is named (its row in the list, its header): a forum's threads, a
// voice channel's speaker, an announcement channel's megaphone, else the #, each with the lock when
// the channel is private.
export function channelIcon(channel: Channel): IconName {
  if (!isPrivate(channel)) return kindIcon(channel)
  return channel.type === 15 ? 'threads-lock' : channel.type === 2 ? 'voice-lock' : channel.type === 5 ? 'megaphone-lock' : 'hash-lock'
}
/** What kind it is, without the lock: a mention in a message, as Discord's. */
export const kindIcon = (channel: Channel): IconName => channel.type === 15 ? 'threads' : channel.type === 2 ? 'speaker' : channel.type === 5 ? 'megaphone' : 'hash'

// Who may invite people to a server: a newcomer is a hub account made in Settings, Members, which
// takes Manage Server. Every Invite (the server menu, a voice room, a channel page) asks this.
export const canInvite = (guildId?: string) => can(P.MANAGE_GUILD, null, guildId)

// Where he may make a channel: that takes Manage Channels in the server, and in the category it goes into.
export const canMakeChannel = (guildId: string, category?: Channel) => can(P.MANAGE_CHANNELS, null, guildId) && (!category || can(P.MANAGE_CHANNELS, category))
/** A copy takes its channel's permissions along, and nobody hands out one he has not. */
export const canCopyChannel = (channel: Channel, guildId: string, category?: Channel) =>
  canMakeChannel(guildId, category) && (channel.permission_overwrites ?? []).every((o) => can(bits(o.allow) | bits(o.deny), null, guildId))
/** A move numbers its whole list again, so every row of it has to be his to change. */
export const canArrange = (list: Channel[]) => list.every((c) => can(P.MANAGE_CHANNELS, c))

// Only the person who runs the hub sees services and machine health.
export function isHubOwner(): boolean {
  return store.data.state?.hub_owner !== false
}
