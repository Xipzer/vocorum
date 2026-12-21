// How far the hub trusts a machine. 'full': the owner's own computers. 'semi': a machine he cannot
// look after himself (config semiTrusted, vocorum bots trust): it sees and acts only in the servers
// dedicated to it. It cannot choose its own servers or its Discord identity.

import type { HubConfig } from './config.ts'

export type MachineTrust = 'full' | 'semi'

// The running Home stays Home until restart. Protect a newly chosen one as well.
export type TrustConfig = Pick<HubConfig, 'guildId' | 'semiTrusted' | 'adminGuildId' | 'adminBotReady'> & { pendingHomeId?: string }
type Memberships = ReadonlyMap<string, readonly string[]>

export const aliasKey = (name: string) => name.trim().replace(/^kimaki\s+/i, '').trim().toLowerCase()

export function machineTrust(config: Pick<TrustConfig, 'semiTrusted'>, machine: string): MachineTrust {
  const name = machine.toLowerCase()
  return config.semiTrusted?.some((m) => m.toLowerCase() === name) ? 'semi' : 'full'
}

// Full machines can share with one another. A dedicated server must have no other assignment,
// even one belonging to a bot that is currently revoked. Its replacement inherits those rows.
function isolated(config: TrustConfig, memberships: Memberships, machine: string | null, id: string) {
  const semi = machine !== null && machineTrust(config, machine) === 'semi'
  if (semi && (id === config.guildId || id === config.pendingHomeId || id === config.adminGuildId || machine.toLowerCase() === 'admin')) return false
  for (const [other, ids] of memberships) {
    if (other.toLowerCase() === machine?.toLowerCase() || !ids.includes(id)) continue
    if (semi || machineTrust(config, other) === 'semi') return false
  }
  return true
}

// Check an entire proposed list before writing anything. null is the hub choosing a new Home.
export function checkMachineGuilds(config: TrustConfig, memberships: Memberships, machine: string | null, ids: readonly string[]) {
  if (ids.some((id) => !isolated(config, memberships, machine, id))) {
    throw new Error('A semi-trusted machine needs a dedicated server. It cannot share one, join Home or Admin, or have its server made Home.')
  }
}

// Never rely on a previous writer having checked the rows. With no valid assignment a full
// machine defaults to Home and a semi-trusted machine sees nothing.
export function machineGuilds(config: TrustConfig, memberships: Memberships, machine: string, known?: ReadonlySet<string>): string[] {
  const name = machine.toLowerCase()
  const admin = config.adminGuildId ?? null
  const semi = machineTrust(config, machine) === 'semi'
  if (name === 'admin') return !semi && admin && config.adminBotReady && (!known || known.has(admin)) ? [admin] : []
  const named = [...memberships].find(([m]) => m.toLowerCase() === name)?.[1] ?? []
  const guilds = named.filter((id) => id !== admin && (!known || known.has(id)))
  if (semi) return [...new Set(guilds.filter((id) => isolated(config, memberships, machine, id)))]
  return guilds.length ? [...new Set(guilds)] : [config.guildId]
}

// Whether a machine may use a shared service (shared-services.ts): every one for a full machine,
// for a semi-trusted one only those named for it.
export function mayUseService(config: Pick<HubConfig, 'sharedServices' | 'semiServices' | 'semiTrusted'>, machine: string, name: string): boolean {
  if (!config.sharedServices || !Object.hasOwn(config.sharedServices, name)) return false
  if (machineTrust(config, machine) === 'full') return true
  const named = Object.entries(config.semiServices ?? {}).find(([m]) => m.toLowerCase() === machine.toLowerCase())?.[1] ?? []
  return named.includes(name)
}
