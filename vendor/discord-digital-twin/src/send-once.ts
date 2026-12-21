// An accepted message, written once and announced once.
//
// A message row, its place in its channel, the receipt of the send that made it and the broadcast
// still owed for it are one transaction. Wherever the process stops there is either all of it or
// none: the same send again (a sender's own id for the message: Discord's nonce with
// enforce_nonce) finds the receipt and makes nothing new, and a message that was written and never
// broadcast is broadcast when the twin is back. A receipt outlives its message: a send whose
// message was deleted since is not made again.
import type { APIMessage } from 'discord-api-types/v10'
import type { Message, Prisma, PrismaClient } from './generated/client.js'
import type { DiscordGateway } from './gateway.js'
import { settled } from './log-sync.js'
import { insertObligation, newObligationId, Obligations, type Obligation, type ObligationHooks } from './obligations.js'
import { messageToAPI } from './serializers.js'
import { compareSnowflakes } from './snowflake.js'

// One sender's own id for one message in one channel.
export type SendKey = { channelId: string; authorId: string; nonce: string }
export type Receipt = SendKey & { messageId: string; createdAt: number }

// Discord's limit for a nonce.
export const NONCE_MAX = 25

export const SEND_ONCE_TABLES = [
  `CREATE TABLE IF NOT EXISTS "MessageReceipt" (
    "channelId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "createdAt" INTEGER NOT NULL,
    PRIMARY KEY ("channelId", "authorId", "nonce")
  )`,
  // Messages written whose MESSAGE_CREATE has not been broadcast yet. Empty but for a moment.
  `CREATE TABLE IF NOT EXISTS "MessageDispatch" ("messageId" TEXT NOT NULL PRIMARY KEY)`,
]

// The send was made before: `messageId` is the message it made then.
// How many unanswered messages a drain gives at once (giveOwed).
export const OWED_BATCH = 100

export class SentBefore extends Error {
  constructor(readonly messageId: string) {
    super('This send was made before')
  }
}

export class SendOnce {
  private inFlight = new Map<string, Promise<unknown>>()
  // Client keys whose backlog is being given now (giveOwed).
  private draining = new Map<string, { again: boolean }>()
  readonly obligations: Obligations

  constructor(
    private prisma: PrismaClient,
    private hooks: ObligationHooks | null = null,
  ) {
    this.obligations = new Obligations(prisma)
  }

  // The message an earlier send with this key made (it may be deleted since), or null.
  async sentBefore(key: SendKey): Promise<string | null> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ messageId: string }>>(
      'SELECT "messageId" FROM "MessageReceipt" WHERE "channelId" = ? AND "authorId" = ? AND "nonce" = ?',
      key.channelId,
      key.authorId,
      key.nonce,
    )
    return rows[0]?.messageId ?? null
  }

  // The same send twice at once is one send: the second waits for the first and has its answer.
  joined<T>(key: SendKey | null, send: () => Promise<T>): Promise<T> {
    if (!key) return send()
    const id = `${key.channelId}\0${key.authorId}\0${key.nonce}`
    const running = this.inFlight.get(id) as Promise<T> | undefined
    if (running) return running
    const made = send().finally(() => this.inFlight.delete(id))
    this.inFlight.set(id, made)
    return made
  }

  // Writes the message. With a key, a send made before throws SentBefore and writes nothing.
  async commit(data: Prisma.MessageUncheckedCreateInput & { id: string }, key: SendKey | null): Promise<Message> {
    const prisma = this.prisma
    // Who owes it an answer is decided before it is written, and written with it. A decision that
    // fails leaves the message as it was before obligations: given, with no answer awaited.
    const machine = this.hooks
      ? await this.hooks.owner({ id: data.id, channelId: data.channelId, authorId: data.authorId, type: data.type ?? 0 }).catch((error) => {
          console.error('[twin] who owes this message an answer was not decided:', error)
          return null
        })
      : null
    try {
      const done = await prisma.$transaction([
        ...(key ? [prisma.$executeRawUnsafe('INSERT INTO "MessageReceipt" ("channelId", "authorId", "nonce", "messageId", "createdAt") VALUES (?, ?, ?, ?, ?)', key.channelId, key.authorId, key.nonce, data.id, Date.now())] : []),
        ...(machine ? [insertObligation(prisma, { id: newObligationId(), messageId: data.id, channelId: data.channelId, authorId: data.authorId, machine })] : []),
        prisma.channel.update({ where: { id: data.channelId }, data: { lastMessageId: data.id, messageCount: { increment: 1 }, totalMessageSent: { increment: 1 } } }),
        prisma.$executeRawUnsafe('INSERT INTO "MessageDispatch" ("messageId") VALUES (?)', data.id),
        prisma.message.create({ data }),
      ])
      return done[done.length - 1] as Message
    } catch (error) {
      const earlier = key && (await this.sentBefore(key))
      if (earlier) throw new SentBefore(earlier)
      throw error
    }
  }

  // Broadcasts a written message; after that nothing is owed for it. The bot that owes it an
  // answer gets its obligation beside it; nobody else does.
  async announce(gateway: DiscordGateway, row: Message): Promise<APIMessage> {
    // Nobody hears of a message that a power cut could still take back.
    await settled()
    const { message, guildId } = await this.apiMessage(row)
    const obligation = this.hooks ? ((await this.obligations.ofMessages([row.id])).get(row.id) ?? null) : null
    gateway.broadcastMessageCreate(message, guildId ?? '', obligation ? this.owed(obligation) : undefined)
    await this.prisma.$executeRawUnsafe('DELETE FROM "MessageDispatch" WHERE "messageId" = ?', row.id)
    if (obligation) this.hooks?.given?.(obligation)
    return message
  }

  private async apiMessage(row: Message) {
    const author = await this.prisma.user.findUniqueOrThrow({ where: { id: row.authorId } })
    const channel = await this.prisma.channel.findUnique({ where: { id: row.channelId } })
    const guildId = channel?.guildId ?? undefined
    const member = guildId ? await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: row.authorId } }, include: { user: true } }) : null
    return { message: messageToAPI(row, author, guildId, member ?? undefined), guildId }
  }

  private owed(obligation: Obligation) {
    const machine = obligation.machine.toLowerCase()
    return { to: (clientKey: string) => this.hooks?.machineOf(clientKey)?.toLowerCase() === machine, obligation: { id: obligation.id, revision: obligation.revision } }
  }

  // Gives a machine's whole backlog of unanswered messages again to one client key's live
  // connections, oldest first, a batch at a time: the next once the last was written into the
  // sockets, never waiting for answers. Each connection gets a revision once, whatever was
  // written to a socket that has died since. Ends when every connection of the key has closed
  // (the next hello starts again from the oldest). A hello during a drain starts it again from
  // the oldest once its batch is written, for a connection that came since. The message as it is
  // now; one deleted since owes nothing more.
  async giveOwed(gateway: DiscordGateway, machine: string, clientKey: string, batch = OWED_BATCH): Promise<number> {
    const running = this.draining.get(clientKey)
    if (running) {
      running.again = true
      return 0
    }
    const drain = { again: true }
    this.draining.set(clientKey, drain)
    let given = 0
    try {
      while (drain.again) {
        drain.again = false
        let after: string | null = null
        for (;;) {
          const owed = await this.obligations.owedBy(machine, batch, after)
          if (!owed.length) break
          after = owed[owed.length - 1]!.messageId
          const rows = new Map((await this.prisma.message.findMany({ where: { id: { in: owed.map((o) => o.messageId) } } })).map((row) => [row.id, row]))
          const items = []
          for (const obligation of owed) {
            const row = rows.get(obligation.messageId)
            if (!row) {
              await this.obligations.drop(obligation.id)
              continue
            }
            const { message, guildId } = await this.apiMessage(row)
            items.push({ message, guildId: guildId ?? '', obligation: { id: obligation.id, revision: obligation.revision } })
          }
          const done = await gateway.giveObligations(clientKey, items)
          given += done.given
          if (!done.open || drain.again) break
        }
      }
    } finally {
      this.draining.delete(clientKey)
    }
    return given
  }

  // Given out anew to `machine`: the next revision, fenced from answers to the ones before, and
  // given at once to every connection of the machine.
  async revise(gateway: DiscordGateway, messageId: string, machine: string): Promise<Obligation | null> {
    const obligation = await this.obligations.revise(messageId, machine)
    if (!obligation) return null
    const row = await this.prisma.message.findUnique({ where: { id: messageId } })
    if (row) {
      const { message, guildId } = await this.apiMessage(row)
      const owed = this.owed(obligation)
      for (const key of gateway.connectedTokens()) if (owed.to(key)) gateway.giveObligation(key, message, guildId ?? '', owed.obligation)
    }
    return obligation
  }

  // Whether the broadcast of this message is still owed (it was written, and the broadcast failed
  // or never happened).
  async owes(messageId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ messageId: string }>>('SELECT "messageId" FROM "MessageDispatch" WHERE "messageId" = ?', messageId)
    return rows.length > 0
  }

  // At start: every message written before the stop and never broadcast, oldest first.
  async announceOwed(gateway: DiscordGateway): Promise<number> {
    const owed = await this.prisma.$queryRawUnsafe<Array<{ messageId: string }>>('SELECT "messageId" FROM "MessageDispatch"')
    if (!owed.length) return 0
    const rows = await this.prisma.message.findMany({ where: { id: { in: owed.map((o) => o.messageId) } } })
    for (const row of rows.sort((a, b) => compareSnowflakes(a.id, b.id))) await this.announce(gateway, row)
    // Deleted since: nothing to say.
    await this.prisma.$executeRawUnsafe('DELETE FROM "MessageDispatch"')
    return rows.length
  }

  // Receipts kept elsewhere before (a store beside this database): known here from now on.
  async adopt(receipts: readonly Receipt[]): Promise<void> {
    if (!receipts.length) return
    await this.prisma.$transaction(
      receipts.map((r) =>
        this.prisma.$executeRawUnsafe('INSERT OR IGNORE INTO "MessageReceipt" ("channelId", "authorId", "nonce", "messageId", "createdAt") VALUES (?, ?, ?, ?, ?)', r.channelId, r.authorId, r.nonce, r.messageId, r.createdAt),
      ),
    )
  }
}

// A nonce that asks to be enforced, as a key; null when the send is an ordinary one.
export function sendKey(body: { nonce?: unknown; enforce_nonce?: unknown }, channelId: string, authorId: string): SendKey | null {
  if (body.enforce_nonce !== true || body.nonce === undefined || body.nonce === null) return null
  const nonce = typeof body.nonce === 'string' ? body.nonce : typeof body.nonce === 'number' && Number.isInteger(body.nonce) ? String(body.nonce) : null
  if (nonce === null || !nonce.length || nonce.length > NONCE_MAX) throw new Response(JSON.stringify({ code: 50035, message: 'Invalid Form Body', errors: { nonce: { _errors: [{ code: 'BASE_TYPE_BAD_LENGTH', message: `Must be a string or an integer of at most ${NONCE_MAX} characters.` }] } } }), { status: 400, headers: { 'Content-Type': 'application/json' } })
  return { channelId, authorId, nonce }
}
