// The hub's home server: the one a person invited without a list of servers joins, and the one
// the app opens first. A fresh hub makes one; its owner can make any server the hub already holds
// its home instead (vocorum guilds primary), for example a server copied from Discord, and then
// remove the one the hub made (vocorum guilds remove), so no empty server of the hub's own is left.

import type { HubConfig } from './config.ts'
import type { GuildRow } from './store.ts'

// A server by its id, else by its one exact name (any case). Two of that name: its id is needed.
export function pickServer(guilds: GuildRow[], idOrName: string): GuildRow {
  const key = idOrName.trim()
  const byId = guilds.find((g) => g.id === key)
  if (byId) return byId
  const byName = guilds.filter((g) => g.name.toLowerCase() === key.toLowerCase())
  if (byName.length > 1) throw new Error(`${byName.length} servers are called "${key}". Use its id: vocorum guilds list`)
  if (!byName[0]) throw new Error(`No server "${key}". See: vocorum guilds list`)
  return byName[0]
}

export function choosePrimary(guilds: GuildRow[], config: Pick<HubConfig, 'guildId' | 'adminGuildId'>, idOrName: string): Pick<HubConfig, 'guildId' | 'guildName' | 'homeChosen'> {
  const guild = pickServer(guilds, idOrName)
  if (config.adminGuildId && guild.id === config.adminGuildId) throw new Error('The Admin server is only for you and the admin agent; it cannot be the home server')
  return { guildId: guild.id, guildName: guild.name, homeChosen: true }
}

// Why a server cannot be removed, or null when it can.
export function removalRefused(config: Pick<HubConfig, 'guildId' | 'adminGuildId'>, guildId: string): string | null {
  if (guildId === config.guildId) return 'It is the home server. Make another server the home first: vocorum guilds primary <server>'
  if (config.adminGuildId && guildId === config.adminGuildId) return 'The Admin server cannot be removed here'
  return null
}
