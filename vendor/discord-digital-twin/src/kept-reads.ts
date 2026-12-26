// One channel or one person asked for by id comes from the rows kept in memory (kept-rows.ts).
//
// Nearly everything begins with that question: a bot's message read its channel six times and its
// author four, and a start of the hub every thread with its parent and category, each time through
// all of Prisma (a fifth of a millisecond) for a row that had not changed. It is answered here, for
// whoever asks, so that nobody has to know of it. In a transaction the database itself is asked.

import { Prisma, type Channel, type PrismaClient, type User } from './generated/client.js'
import type { KeptRows } from './kept-rows.js'

type Row = { id: string } & Record<string, unknown>
type Ask = { args: { where: Record<string, unknown>; select?: Record<string, unknown> | null }; query: (args: never) => Promise<unknown> }

// The columns of `row` that were asked for, or null when more than its own columns are.
function chosen(row: Row, select: Record<string, unknown>): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  for (const [key, wanted] of Object.entries(select)) {
    if (wanted === undefined || wanted === false) continue
    if (wanted !== true || !(key in row)) return null
    out[key] = row[key]
  }
  return out
}

function byId(rows: KeptRows<Row>) {
  return async (ask: Ask) => {
    const { args, query } = ask
    const { where, select, ...more } = args
    const asked = Object.keys(where)
    // A transaction reads what it has written itself, all at one moment.
    const inTransaction = Boolean((ask as { __internalParams?: { transaction?: unknown } }).__internalParams?.transaction)
    if (inTransaction || Object.keys(more).length || asked.length !== 1 || typeof where['id'] !== 'string') return query(args as never)
    const row = (await rows.get([where['id']])).get(where['id'])
    // No such row: the database says so, in its own words when that is an error.
    if (!row) return query(args as never)
    // A copy: whoever asked may write into it.
    return (select ? chosen(row, select) : { ...row }) ?? query(args as never)
  }
}

export function readByIdFromKept(prisma: PrismaClient, channels: KeptRows<Channel>, users: KeptRows<User>): PrismaClient {
  const channel = byId(channels as unknown as KeptRows<Row>) as never
  const user = byId(users as unknown as KeptRows<Row>) as never
  return prisma.$extends(Prisma.defineExtension({
    name: 'kept-reads',
    query: {
      channel: { findUnique: channel, findUniqueOrThrow: channel },
      user: { findUnique: user, findUniqueOrThrow: user },
    },
  })) as unknown as PrismaClient
}
