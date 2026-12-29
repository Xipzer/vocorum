// An accepted message, written once and announced once.
//
// A message row, its place in its channel, the receipt of the send that made it and the broadcast
// still owed for it are one transaction. Wherever the process stops there is either all of it or
// none: the same send again (a sender's own id for the message: Discord's nonce with
// enforce_nonce) finds the receipt and makes nothing new, and a message that was written and never
// broadcast is broadcast when the twin is back. A receipt outlives its message: a send whose
// message was deleted since is not made again.
import { GatewayDispatchEvents } from 'discord-api-types/v10'
import type { APIMessage } from 'discord-api-types/v10'
import type { Message, Prisma, PrismaClient } from './generated/client.js'
import type { DiscordGateway } from './gateway.js'
import { settled } from './log-sync.js'
import { MessageNews } from './message-news.js'
import { noteUnder } from './note-under.js'
import { insertObligation, newObligationId, Obligations, type Obligation, type ObligationHooks } from './obligations.js'
import { compareSnowflakes, timeOf } from './snowflake.js'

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

/** A message that takes the place of the author's last one: both are written, or neither. `check` sees the old one as
 *  it is in that write, with its reactions, and what the channel got since; it throws to refuse. */
export type InPlaceOf = {
  id: string
  check: (old: (Message & { reactions: unknown[] }) | null, later: Array<{ content: string; bot: boolean }>) => void
}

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
  readonly news: MessageNews
  // What goes with a message to the bot that owes it an answer, to nobody else. Not stored: a message given again after a
  // stop goes without it.
  private with = new Map<string, Record<string, unknown>>()

  constructor(
    private prisma: PrismaClient,
    private hooks: ObligationHooks | null = null,
  ) {
    this.obligations = new Obligations(prisma)
    this.news = new MessageNews(prisma)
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

  // Writes the message. With a key, a send made before throws SentBefore and writes nothing. `also`: what it is the line of.
  async commit(data: Prisma.MessageUncheckedCreateInput & { id: string }, key: SendKey | null, inPlaceOf?: InPlaceOf, also: (prisma: Prisma.TransactionClient) => Prisma.PrismaPromise<unknown>[] = () => []): Promise<Message> {
    const prisma = this.prisma
    // Who owes it an answer is decided before it is written, and written with it. A decision that
    // fails leaves the message as it was before obligations: given, with no answer awaited.
    const machine = this.hooks
      ? await this.hooks.owner({ id: data.id, channelId: data.channelId, authorId: data.authorId, type: data.type ?? 0, embeds: data.embeds ?? '[]' }).catch((error) => {
          console.error('[twin] who owes this message an answer was not decided:', error)
          return null
        })
      : null
    try {
      const writes = (prisma: Prisma.TransactionClient) => [
        ...also(prisma),
        ...(key ? [prisma.$executeRawUnsafe('INSERT INTO "MessageReceipt" ("channelId", "authorId", "nonce", "messageId", "createdAt") VALUES (?, ?, ?, ?, ?)', key.channelId, key.authorId, key.nonce, data.id, Date.now())] : []),
        ...(machine ? [insertObligation(prisma, { id: newObligationId(), messageId: data.id, channelId: data.channelId, authorId: data.authorId, machine })] : []),
        prisma.channel.update({ where: { id: data.channelId }, data: { lastMessageId: data.id, messageCount: { increment: 1 }, totalMessageSent: { increment: 1 } } }),
        prisma.$executeRawUnsafe('INSERT INTO "MessageDispatch" ("messageId") VALUES (?)', data.id),
        prisma.message.create({ data: { timestamp: timeOf(data.id), ...data } }),
      ]
      if (!inPlaceOf) {
        const done = await prisma.$transaction(writes(prisma))
        return done[done.length - 1] as Message
      }
      return await prisma.$transaction(async (tx) => {
        const old = await tx.message.findUnique({ where: { id: inPlaceOf.id }, include: { reactions: true } })
        const later = old ? await tx.message.findMany({ where: { channelId: data.channelId, timestamp: { gte: old.timestamp }, id: { not: old.id } }, select: { content: true, authorId: true }, orderBy: { timestamp: 'asc' }, take: 10 }) : []
        const bots = new Set((await tx.user.findMany({ where: { id: { in: later.map((m) => m.authorId) }, bot: true }, select: { id: true } })).map((u) => u.id))
        inPlaceOf.check(old, later.map((m) => ({ content: m.content, bot: bots.has(m.authorId) })))
        await tx.message.delete({ where: { id: inPlaceOf.id } })
        await tx.channel.update({ where: { id: data.channelId }, data: { messageCount: { decrement: 1 } } })
        let row: unknown
        for (const write of writes(tx)) row = await write
        return row as Message
      })
    } catch (error) {
      const earlier = key && (await this.sentBefore(key))
      if (earlier) throw new SentBefore(earlier)
      throw error
    }
  }

  // Broadcasts a written message; after that nothing is owed for it. The bot that owes it an
  // answer gets its obligation beside it; nobody else does.
  announce(gateway: DiscordGateway, row: Message): Promise<APIMessage> {
    // The turn is taken in the moment the message is written: no change of it is told before it.
    return this.news.turn(row.id, () => this.broadcast(gateway, row))
  }

  // A message written before whose broadcast is still owed (it failed, or never happened) is
  // broadcast now, as it is stored now. Null for one that was given out since, or is gone.
  announceLate(gateway: DiscordGateway, messageId: string): Promise<APIMessage | null> {
    return this.news.turn(messageId, async () => {
      if (!(await this.owes(messageId))) return null
      const row = await this.prisma.message.findUnique({ where: { id: messageId } })
      if (row) return this.broadcast(gateway, row)
      await this.prisma.$executeRawUnsafe('DELETE FROM "MessageDispatch" WHERE "messageId" = ?', messageId)
      return null
    })
  }

  private async broadcast(gateway: DiscordGateway, row: Message): Promise<APIMessage> {
    // Nobody hears of a message that a power cut could still take back.
    await settled()
    const { message, guildId } = await this.news.read(row)
    const obligation = this.hooks ? ((await this.obligations.ofMessages([row.id])).get(row.id) ?? null) : null
    gateway.broadcastMessageCreate(message, guildId ?? '', obligation ? this.owed(obligation) : undefined)
    await this.prisma.$executeRawUnsafe('DELETE FROM "MessageDispatch" WHERE "messageId" = ?', row.id)
    if (obligation) this.hooks?.given?.(obligation)
    return message
  }

  // As new to a client that saw it before it could take it: a library drops the create of a message
  // it still holds, so that client is told it went first.
  async give(gateway: DiscordGateway, messageId: string, token: string, from?: string): Promise<number> {
    let given = 0
    await this.news.tell(messageId, (message, guildId) => {
      gateway.sendToToken(token, GatewayDispatchEvents.MessageDelete, { id: messageId, channel_id: message.channel_id, guild_id: guildId })
      given = gateway.sendToToken(token, GatewayDispatchEvents.MessageCreate, { ...message, ...(from && { content: noteUnder(message, from) }), guild_id: guildId, mentions: message.mentions ?? [] })
    })
    return given
  }

  goesWith(messageId: string, what: Record<string, unknown>) {
    this.with.set(messageId, what)
    if (this.with.size > 200) this.with.delete(this.with.keys().next().value!)
  }

  private told({ id, revision, messageId }: Pick<Obligation, 'id' | 'revision' | 'messageId'>) {
    const what = this.with.get(messageId)
    return { id, revision, ...(what && { with: what }) }
  }

  private owed(obligation: Obligation) {
    const machine = obligation.machine.toLowerCase()
    return { to: (clientKey: string) => this.hooks?.machineOf(clientKey)?.toLowerCase() === machine, obligation: this.told(obligation) }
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
          const written: Promise<unknown>[] = []
          for (const { id, messageId, revision } of owed) {
            const there = await this.news.tell(messageId, (message, guildId) => {
              const done = gateway.giveObligation(clientKey, message, guildId ?? '', this.told({ id, revision, messageId }))
              given += done.given
              written.push(done.written)
            })
            if (!there) await this.obligations.drop(id)
          }
          await Promise.all(written)
          if (!gateway.isOpen(clientKey) || drain.again) break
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
    const owed = this.owed(obligation)
    await this.news.tell(messageId, (message, guildId) => {
      for (const key of gateway.connectedTokens()) if (owed.to(key)) gateway.giveObligation(key, message, guildId ?? '', owed.obligation)
    })
    return obligation
  }

  private async owes(messageId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ messageId: string }>>('SELECT "messageId" FROM "MessageDispatch" WHERE "messageId" = ?', messageId)
    return rows.length > 0
  }

  // At start: every message written before the stop and never broadcast, oldest first. People write,
  // edit and delete meanwhile.
  async announceOwed(gateway: DiscordGateway): Promise<number> {
    const owed = await this.prisma.$queryRawUnsafe<Array<{ messageId: string }>>('SELECT "messageId" FROM "MessageDispatch"')
    let given = 0
    for (const { messageId } of owed.sort((a, b) => compareSnowflakes(a.messageId, b.messageId))) if (await this.announceLate(gateway, messageId)) given++
    return given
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
