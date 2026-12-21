// Whom a channel lets in once @everyone may not view it, as one line to compare: its overrides, and for
// each role that has one or is Administrator, its permissions and who holds it. The Permissions page
// sends the line it shows and the hub compares its own (members.ts, setPrivate), so a channel becomes
// private only for the people he saw. No imports: the app reads this file too.

type Rule = { id: string; type: 0 | 1; allow: string; deny: string }
const ADMINISTRATOR = 1n << 3n
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1)

export function channelAudience({ guildId, overwrites, roles, members, botId }: {
  guildId: string
  overwrites: Rule[]
  roles: Array<{ id: string; permissions: string }>
  members: Array<{ user_id: string; roles: string[] }>
  // The agents' bot: the app lists it only in some servers.
  botId?: string
}): string {
  const letsIn = roles.filter((r) => r.id !== guildId && (overwrites.some((o) => o.type === 0 && o.id === r.id) || BigInt(r.permissions) & ADMINISTRATOR))
  return JSON.stringify([
    [...overwrites].sort(byId).map((o) => [o.id, o.type, o.allow, o.deny]),
    letsIn.sort(byId).map((r) => [r.id, r.permissions, members.filter((m) => m.user_id !== botId && m.roles.includes(r.id)).map((m) => m.user_id).sort()]),
  ])
}
