// A person's message to an agent is delivered when the agent's bot says so, not when the hub
// wrote it into a socket: a socket that looks open and is dead loses what is written to it.
//
// A bot that says `delivery-v1` in its hello owes an answer for each message a person sends to
// its machine: the message carries `obligation: {id, revision}` on that bot's MESSAGE_CREATE, and
// the bot answers POST /hub/delivery/<id>/ack, accepted or undelivered. Until it does, the message
// is given again at each hello of the machine's bot, with the same id and revision, once per
// connection; never again to a connection that had it, never on a timer. The revision moves only
// when the message is given out anew (reassign: another machine), which refuses answers to the
// earlier one. The obligation is written in the twin's transaction with the message itself
// (the twin's obligations.ts), so a stop of the hub never leaves one without the other.
//
// The author alone is told where the message stands (`inbox`): on the reply to the send, in
// history, and with MESSAGE_DELIVERY as it changes. Failed only when the bot refuses it; waiting
// stays waiting. Machines whose bots never said delivery-v1 owe nothing: their messages carry no
// obligation and no inbox, as before. Wire shapes: docs/delivery.md.

import type http from 'node:http'
import type { Obligation } from 'discord-digital-twin/src'
import { THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { JSON_LIMIT, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { maskSecrets } from './mask-secrets.ts'

// Said by a bot in its hello.
export const DELIVERY_FEATURE = 'delivery-v1'
// Told to the app in /client/state.
export const DELIVERY_STATE_FEATURE = 'delivery-state'
export const OUTCOMES = ['accepted', 'undelivered'] as const
export const INBOX_CAPS = { reason: 200, reasonIn: 4096, sessionId: 128 } as const

export type InboxState = { state: Obligation['state']; machine: string; at: number; revision: number; reason?: string }

const SNOWFLAKE = /^[1-9]\d{0,19}$/
const bad = (message: string): never => {
  throw new HttpError(400, message)
}
// Plain text on one line, masked before it is cut, so a cut never leaves half a secret.
export const reasonText = (v: string) => [...maskSecrets(v.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim())].slice(0, INBOX_CAPS.reason).join('')

export class Inbox {
  // Machines (lower case) whose bot said delivery-v1 in its last hello. Kept across restarts: a
  // message sent while the bot is away is owed to it as much as one sent while it is connected.
  private machines = new Set<string>()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async init() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS delivery_machines(machine TEXT PRIMARY KEY, said_at INTEGER NOT NULL)')
    this.machines = new Set((await this.db.execute('SELECT machine FROM delivery_machines')).rows.map((r) => String(r['machine'])))
  }

  // --- the twin's part (obligations.ts)

  /** The machine that owes this message an answer: a person's message, in a channel or thread of a machine whose bot speaks delivery-v1. */
  async owner(message: { channelId: string; authorId: string; type: number }): Promise<string | null> {
    // A prompt is a person's ordinary message or reply; system messages are never prompts.
    if (!this.machines.size || (message.type !== 0 && message.type !== 19)) return null
    const prisma = this.hub.twin.prisma
    const author = await prisma.user.findUnique({ where: { id: message.authorId }, select: { bot: true } })
    if (!author || author.bot) return null
    const { machine, guildId } = await this.machineIn(message.channelId)
    return machine && guildId && this.machines.has(machine.toLowerCase()) && (await this.hub.machineInGuild(machine, guildId)) ? machine : null
  }

  /** The machine whose agent works in this thread, or whose category the channel is in. */
  async machineIn(channelId: string): Promise<{ machine: string | null; guildId: string | null }> {
    const prisma = this.hub.twin.prisma
    const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { type: true, parentId: true, guildId: true } })
    if (!channel?.guildId) return { machine: null, guildId: null }
    const { guildId } = channel
    if (THREAD_TYPES.has(channel.type)) {
      if (!this.hub.sessions.summaryOf(channelId)) await this.hub.sessions.recompute(channelId)
      return { machine: this.hub.sessions.summaryOf(channelId)?.machine ?? null, guildId }
    }
    const category = channel.parentId ? await prisma.channel.findUnique({ where: { id: channel.parentId }, select: { name: true, type: true } }) : null
    return { machine: category?.type === 4 ? this.hub.sessions.machineOf(category.name ?? '', guildId) : null, guildId }
  }

  // A machine whose Kimaki said it speaks delivery-v1 (kept across restarts).
  speaksDelivery(machine: string): boolean {
    return this.machines.has(machine.toLowerCase())
  }

  machineOf(clientKey: string) {
    return this.hub.botTokens.get(clientKey) ?? null
  }

  /** The message was given out with its obligation: its author learns it waits for the machine. */
  given(obligation: Obligation) {
    this.tell(obligation)
  }

  // --- the bot's side

  /** A hello on a live connection: remember whether the machine speaks delivery-v1, and give its bot what it still owes. */
  async hello(machine: string, clientKey: string, features: readonly string[]) {
    const m = machine.toLowerCase()
    if (features.includes(DELIVERY_FEATURE)) {
      if (!this.machines.has(m)) await this.db.execute({ sql: 'INSERT OR REPLACE INTO delivery_machines(machine, said_at) VALUES (?, ?)', args: [m, Date.now()] })
      this.machines.add(m)
      // The whole backlog, a batch at a time, while the hello is answered: not waited for.
      void this.hub.twin.giveOwedObligations(m, clientKey).catch((error) => console.error('[inbox] unanswered messages not given again:', error))
    } else if (this.machines.has(m)) {
      // An older bot from now on: nothing new is owed to it. What it owed already stays waiting.
      await this.db.execute({ sql: 'DELETE FROM delivery_machines WHERE machine = ?', args: [m] })
      this.machines.delete(m)
    }
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const id = /^\/hub\/delivery\/([^/]{1,128})\/ack$/.exec(pathname)?.[1]
    if (!id || req.method !== 'POST') throw new HttpError(404, 'Not found')
    return this.ack(decodeURIComponent(id), machine, await readJson(req, JSON_LIMIT))
  }

  // An answer to one revision is given once. The same answer again is fine (its reply was lost);
  // another answer, or one to a revision that is not the current one, is refused and changes nothing.
  private async ack(id: string, machine: string, body: Record<string, unknown>) {
    const obligations = this.hub.twin.obligations
    const found = await obligations.byId(id)
    // Another machine's obligation is not this bot's to answer, nor to know of.
    if (!found || found.machine.toLowerCase() !== machine.toLowerCase()) throw new HttpError(404, 'Unknown obligation')
    const { messageId, threadId, sessionId, revision, outcome, reason } = body
    if (typeof messageId !== 'string' || !SNOWFLAKE.test(messageId)) bad('messageId must be a message id')
    if (typeof threadId !== 'string' || !SNOWFLAKE.test(threadId)) bad('threadId must be a channel or thread id')
    if (sessionId !== undefined && sessionId !== null && (typeof sessionId !== 'string' || sessionId.length > INBOX_CAPS.sessionId)) bad(`sessionId must be text of at most ${INBOX_CAPS.sessionId} characters, or null`)
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) bad('revision must be a whole number')
    if (outcome !== 'accepted' && outcome !== 'undelivered') bad('outcome must be accepted or undelivered')
    if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > INBOX_CAPS.reasonIn)) bad(`reason must be text of at most ${INBOX_CAPS.reasonIn} characters`)
    if (messageId !== found.messageId || threadId !== found.channelId) bad('This obligation is for another message')
    if (revision !== found.revision) throw new HttpError(409, 'This revision is not the current one')
    const state = outcome === 'accepted' ? 'accepted' : 'failed'
    const shown = state === 'failed' && typeof reason === 'string' && reasonText(reason) ? reasonText(reason) : null
    if (found.state === 'committed' && (await obligations.settle(id, found.revision, state, shown, (sessionId as string | null | undefined) ?? null))) {
      const settled = await obligations.byId(id)
      if (settled) this.tell(settled)
      return { id, revision: found.revision, state }
    }
    // Answered before, or meanwhile: the same answer is this one again.
    const now = await obligations.byId(id)
    if (!now || now.revision !== revision) throw new HttpError(409, 'This revision is not the current one')
    if (now.state !== state) throw new HttpError(409, `This obligation was answered ${now.state === 'accepted' ? 'accepted' : 'undelivered'} already`)
    return { id, revision: now.revision, state: now.state }
  }

  /** The message given out anew to another machine (or under another delivery): the next revision, waiting again. */
  async reassign(messageId: string, machine: string) {
    const obligation = await this.hub.twin.reviseObligation(messageId, machine)
    if (obligation) this.tell(obligation)
    return obligation
  }

  // --- what the author is told

  private inboxOf(o: Obligation): InboxState {
    return { state: o.state, machine: o.machine, at: o.at, revision: o.revision, ...(o.state === 'failed' && o.reason && { reason: o.reason }) }
  }

  // To the author alone, while they can still see the channel.
  private tell(o: Obligation) {
    this.hub.events.send('MESSAGE_DELIVERY', { channel_id: o.channelId, id: o.messageId, inbox: this.inboxOf(o) }, { userId: o.authorId, channelId: o.channelId })
  }

  /** The inbox of each of these messages the viewer wrote, by message id. Nothing for anyone else's. */
  async forAuthor(viewer: string, messages: ReadonlyArray<{ id: string; authorId?: string; author?: { id: string } }>): Promise<Map<string, { inbox: InboxState }>> {
    const mine = messages.flatMap((m) => ((m.authorId ?? m.author?.id) === viewer ? [m.id] : []))
    const out = new Map<string, { inbox: InboxState }>()
    if (!mine.length) return out
    for (const [id, o] of await this.hub.twin.obligations.ofMessages(mine)) if (o.authorId === viewer) out.set(id, { inbox: this.inboxOf(o) })
    return out
  }

  /** One message as the viewer is answered it: with its inbox when it is theirs and owed an answer. */
  async withInbox<T extends { id: string; author?: { id: string } }>(viewer: string, message: T): Promise<T & { inbox?: InboxState }> {
    return { ...message, ...(await this.forAuthor(viewer, [message])).get(message.id) }
  }
}
