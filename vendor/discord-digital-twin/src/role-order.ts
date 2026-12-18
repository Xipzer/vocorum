// Discord keeps a guild's roles in one strict order: @everyone at 0, the rest 1 to n, with no two on one
// position. Moves name where roles go; every other role keeps its order around them, and the whole
// list is numbered again, so a partial list or two reorders at once cannot leave a tie behind.
import type { PrismaClient } from './db.js'

type Placed = { id: string; position: number }
const byId = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)

/** Each role's position after `moves` (input order breaks a tie between two moves). */
export function placeRoles(roles: Placed[], guildId: string, moves: Placed[]): Map<string, number> {
  const wanted = new Map(moves.map((m, i) => [m.id, { position: m.position, i }]))
  const ordered = roles.filter((r) => r.id !== guildId).sort((a, b) => a.position - b.position || byId(a.id, b.id))
  const line = ordered.filter((r) => !wanted.has(r.id))
  const moving = ordered.filter((r) => wanted.has(r.id)).sort((a, b) => wanted.get(a.id)!.position - wanted.get(b.id)!.position || wanted.get(a.id)!.i - wanted.get(b.id)!.i)
  for (const r of moving) line.splice(Math.min(Math.max(wanted.get(r.id)!.position - 1, 0), line.length), 0, r)
  return new Map(line.map((r, i) => [r.id, i + 1]))
}

/** Applies `moves` and numbers the guild's roles again, in one transaction. Answers the roles that moved. */
export async function setRolePositions(prisma: PrismaClient, guildId: string, moves: Placed[]) {
  return prisma.$transaction(async (tx) => {
    const all = await tx.role.findMany({ where: { guildId } })
    const unknown = moves.find((m) => !all.some((r) => r.id === m.id))
    if (unknown) throw new Error(`Unknown role ${unknown.id}`)
    const next = placeRoles(all, guildId, moves)
    const changed = []
    for (const role of all) {
      const position = next.get(role.id)
      if (position !== undefined && position !== role.position) changed.push(await tx.role.update({ where: { id: role.id }, data: { position } }))
    }
    return changed
  })
}
