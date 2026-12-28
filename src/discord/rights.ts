// What a bot may read of a Discord server.

import { applyOverwrites, P } from '../access.ts'
import type { Overwrite } from '../store.ts'
import { TEXT_TYPES, type DiscordRest } from './rest.ts'

export const READS = P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY

type Whole = { id: string; roles?: Array<{ id: string; permissions: string }> }
type Channel = { id: string; type: number; permission_overwrites?: Array<{ id: string; type: number; allow: string; deny: string }> | undefined }

/** Its chats the bot may not read. None where Discord does not say what the bot may: reading them finds out. */
export async function shutTo(rest: DiscordRest, guild: Whole | null, channels: Channel[], bot: string): Promise<Set<string>> {
  const me = guild?.roles && (await rest.maybe<{ roles: string[] }>(`/guilds/${guild.id}/members/${bot}`))
  if (!guild?.roles || !me) return new Set()
  const roles = me.roles ?? [], base = guild.roles.filter((r) => r.id === guild.id || roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n)
  if ((base & P.ADMINISTRATOR) !== 0n) return new Set()
  const may = (c: Channel) => (applyOverwrites(base, (c.permission_overwrites ?? []) as Overwrite[], { guildId: guild.id, roles, userId: bot }) & READS) === READS
  return new Set(channels.filter((c) => TEXT_TYPES.has(c.type) && !may(c)).map((c) => c.id))
}
