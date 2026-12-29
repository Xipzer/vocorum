// Discord keeps a guild's roles in one strict order: @everyone at 0, the rest 1 to n, with no two on one
// position. Moves name where roles go; every other role keeps its order around them, and the whole
// list is numbered again, so a partial list or two reorders at once cannot leave a tie behind.
import type { Prisma, PrismaClient } from './generated/client.js'

type Placed = { id: string; position: number }
const byId = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)

/** Each role's position after `moves` (input order breaks a tie between two moves). */
export function placeRoles(roles: Placed[], guildId: string, moves: Placed[]): Map<string, number> {
  const wanted = new Map(moves.map((m, i) => [m.id, { position: m.position, i }]))
  const ordered = roles.filter((r) => r.id !== guildId).sort((a, b) => a.position - b.position || byId(a.id, b.id))
  // A position is a number, read against the numbers the roles have now, never a place in the list:
  // a role going up lands after every role at or below that number, one going down before every role
  // at or above it. A gap or a tie in the numbers then cannot carry a role past one it was sent under.
  const at = (r: Placed, i: number) => {
    const w = wanted.get(r.id)
    if (!w || w.position === r.position) return { n: r.position, moving: 0, i }
    return { n: w.position + (w.position > r.position ? 0.5 : -0.5), moving: 1, i: w.i }
  }
  const line = ordered.map((r, i) => ({ r, k: at(r, i) })).sort((a, b) => a.k.n - b.k.n || a.k.moving - b.k.moving || a.k.i - b.k.i)
  return new Map(line.map(({ r }, i) => [r.id, i + 1]))
}

/** Throws to refuse a reorder by its result: the roles as they were, and each one's position after. */
export type RoleCheck = (before: Placed[], after: Map<string, number>) => void

/** Applies `moves` and numbers the guild's roles again, in one transaction, after what goes with it (`first`). Answers the roles that moved. */
export async function setRolePositions(prisma: PrismaClient, guildId: string, moves: Placed[], check?: RoleCheck, first?: (tx: Prisma.TransactionClient) => Promise<void>) {
  return prisma.$transaction(async (tx) => {
    await first?.(tx)
    const all = await tx.role.findMany({ where: { guildId } })
    const unknown = moves.find((m) => !all.some((r) => r.id === m.id))
    if (unknown) throw new Error(`Unknown role ${unknown.id}`)
    const next = placeRoles(all, guildId, moves)
    check?.(all, next)
    const changed = []
    for (const role of all) {
      const position = next.get(role.id)
      if (position !== undefined && position !== role.position) changed.push(await tx.role.update({ where: { id: role.id }, data: { position } }))
    }
    return changed
  })
}
