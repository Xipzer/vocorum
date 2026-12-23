// A message a bot owes an answer for: written in the same transaction as the message (send-once.ts),
// so no stop leaves one without the other, and given to that bot's connections with
// `obligation: {id, revision}` beside the message until the bot acknowledges it.
//
// The id never changes. The revision changes only when the message is given out anew (to another
// machine, say): that fences every answer to the revision before. A retry of the same obligation
// (a new connection, a lost answer) keeps both.
import crypto from 'node:crypto'
import type { PrismaClient } from './generated/client.js'

export type ObligationState = 'committed' | 'accepted' | 'failed'
export type Obligation = {
  id: string
  messageId: string
  channelId: string
  authorId: string
  // The machine whose bot owes the answer, as the host names it.
  machine: string
  revision: number
  state: ObligationState
  reason: string | null
  sessionId: string | null
  // When the state was last set.
  at: number
}

// The host's part. `owner`: the machine that owes a message an answer, decided before it is
// written; null for none. `machineOf`: the machine a gateway client key belongs to.
export type ObligationHooks = {
  owner: (message: { id: string; channelId: string; authorId: string; type: number; embeds: string }) => Promise<string | null>
  machineOf: (clientKey: string) => string | null
  // A message was given out with its obligation (its broadcast, or a broadcast owed from before a stop).
  given?: (obligation: Obligation) => void
}

export const OBLIGATION_TABLES = [
  `CREATE TABLE IF NOT EXISTS "MessageObligation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL UNIQUE,
    "channelId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "machine" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "sessionId" TEXT,
    "at" INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "MessageObligation_machine_state" ON "MessageObligation" (lower("machine"), "state")`,
]

type Row = Omit<Obligation, 'revision' | 'at'> & { revision: number | bigint; at: number | bigint }
const fromRow = (r: Row): Obligation => ({ ...r, revision: Number(r.revision), at: Number(r.at) })

export const newObligationId = () => crypto.randomUUID()

export const insertObligation = (prisma: Pick<PrismaClient, '$executeRawUnsafe'>, o: Pick<Obligation, 'id' | 'messageId' | 'channelId' | 'authorId' | 'machine'>, at = Date.now()) =>
  prisma.$executeRawUnsafe(
    'INSERT INTO "MessageObligation" ("id", "messageId", "channelId", "authorId", "machine", "revision", "state", "reason", "sessionId", "at") VALUES (?, ?, ?, ?, ?, 1, \'committed\', NULL, NULL, ?)',
    o.id,
    o.messageId,
    o.channelId,
    o.authorId,
    o.machine,
    at,
  )

export class Obligations {
  constructor(private prisma: PrismaClient) {}

  async byId(id: string): Promise<Obligation | null> {
    const rows = await this.prisma.$queryRawUnsafe<Row[]>('SELECT * FROM "MessageObligation" WHERE "id" = ?', id)
    return rows[0] ? fromRow(rows[0]) : null
  }

  async ofMessages(messageIds: readonly string[]): Promise<Map<string, Obligation>> {
    const out = new Map<string, Obligation>()
    for (let i = 0; i < messageIds.length; i += 500) {
      const part = messageIds.slice(i, i + 500)
      if (!part.length) continue
      const rows = await this.prisma.$queryRawUnsafe<Row[]>(`SELECT * FROM "MessageObligation" WHERE "messageId" IN (${part.map(() => '?').join(', ')})`, ...part)
      for (const r of rows) out.set(r.messageId, fromRow(r))
    }
    return out
  }

  // Not yet answered, of one machine, oldest message first; `after`: only messages newer than this one.
  async owedBy(machine: string, limit: number, after: string | null = null): Promise<Obligation[]> {
    const rows = await this.prisma.$queryRawUnsafe<Row[]>(
      `SELECT * FROM "MessageObligation" WHERE lower("machine") = ? AND "state" = 'committed'${after === null ? '' : ' AND (length("messageId") > ? OR (length("messageId") = ? AND "messageId" > ?))'} ORDER BY length("messageId"), "messageId" LIMIT ?`,
      machine.toLowerCase(),
      ...(after === null ? [] : [after.length, after.length, after]),
      limit,
    )
    return rows.map(fromRow)
  }

  // The answer to one revision, set once: true when this call set it.
  async settle(id: string, revision: number, state: Exclude<ObligationState, 'committed'>, reason: string | null, sessionId: string | null, at = Date.now()): Promise<boolean> {
    const changed = await this.prisma.$executeRawUnsafe(
      'UPDATE "MessageObligation" SET "state" = ?, "reason" = ?, "sessionId" = ?, "at" = ? WHERE "id" = ? AND "revision" = ? AND "state" = \'committed\'',
      state,
      reason,
      sessionId,
      at,
      id,
      revision,
    )
    return changed > 0
  }

  // Every message of one author from before this id that nobody answered yet is failed, for this reason.
  async expire(authorId: string, before: string, reason: string, at = Date.now()): Promise<void> {
    await this.prisma.$executeRawUnsafe(
      'UPDATE "MessageObligation" SET "state" = \'failed\', "reason" = ?, "at" = ? WHERE "authorId" = ? AND "state" = \'committed\' AND (length("messageId") < ? OR (length("messageId") = ? AND "messageId" < ?))',
      reason,
      at,
      authorId,
      before.length,
      before.length,
      before,
    )
  }

  // Given out anew: the next revision, owed by `machine`, waiting again. Answers to earlier revisions are refused from now.
  async revise(messageId: string, machine: string, at = Date.now()): Promise<Obligation | null> {
    await this.prisma.$executeRawUnsafe(
      'UPDATE "MessageObligation" SET "revision" = "revision" + 1, "machine" = ?, "state" = \'committed\', "reason" = NULL, "sessionId" = NULL, "at" = ? WHERE "messageId" = ?',
      machine,
      at,
      messageId,
    )
    return (await this.ofMessages([messageId])).get(messageId) ?? null
  }

  async drop(id: string): Promise<void> {
    await this.prisma.$executeRawUnsafe('DELETE FROM "MessageObligation" WHERE "id" = ?', id)
  }
}
