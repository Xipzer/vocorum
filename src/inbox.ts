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
//
// The same holds for what one of the owner's machines sends to an agent of another (Kimaki's
// remote sends): it waits here while that machine is off, a day at most. The machine that sent it
// asks where it stands (GET /hub/relays/<message>). Its bot starts one only after its answer was
// taken here, so one that is over or taken back is never started too.

import { REMOVED } from './computer-gone.ts'
import type http from 'node:http'
import type { Obligation } from 'discord-digital-twin/src'
import { HttpError } from './auth.ts'
import { snowflakeAt } from './discord/rest.ts'
import { JSON_LIMIT, readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { machineTrust } from './machine-trust.ts'
import { maskSecrets } from './mask-secrets.ts'
import { envelopeSource } from './writers.ts'

// Said by a bot in its hello.
export const DELIVERY_FEATURE = 'delivery-v1'
// Said by a bot that answers for a message from another machine's Kimaki too.
export const RELAY_FEATURE = 'relay-v1'
// An order that old may do harm: it goes back to the machine that sent it.
export const RELAY_WAITS_MS = 24 * 60 * 60_000
// Told to the app in /client/state.
export const DELIVERY_STATE_FEATURE = 'delivery-state'
const MOST_PROJECTS = 5_000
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
  // Those that said relay-v1 beside it.
  private relayed = new Set<string>()
  // Channel -> the machines whose bot said in its last hello that a project of theirs is connected to it. Kept too. A
  // channel under no machine's category (a server's first one) is known by nothing else to have an agent.
  private projects = new Map<string, Set<string>>()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async init() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS delivery_machines(machine TEXT PRIMARY KEY, said_at INTEGER NOT NULL)')
    await this.db.execute('CREATE TABLE IF NOT EXISTS relay_machines(machine TEXT PRIMARY KEY)')
    await this.db.execute('CREATE TABLE IF NOT EXISTS project_channels(channel TEXT NOT NULL, machine TEXT NOT NULL, PRIMARY KEY (channel, machine))')
    this.projects.clear()
    for (const r of (await this.db.execute('SELECT channel, machine FROM project_channels')).rows) this.addProject(String(r['channel']), String(r['machine']))
    this.machines = new Set((await this.db.execute('SELECT machine FROM delivery_machines')).rows.map((r) => String(r['machine'])))
    this.relayed = new Set((await this.db.execute('SELECT machine FROM relay_machines')).rows.map((r) => String(r['machine'])))
  }

  // --- the twin's part (obligations.ts)

  /** The machine that owes this message an answer: a person's message, in a channel or thread of a machine whose bot speaks delivery-v1, or in a channel with a project of its; or another machine's, for one that takes those too. */
  async owner(message: { channelId: string; authorId: string; type: number; embeds: string }): Promise<string | null> {
    // A prompt is a person's ordinary message or reply; system messages are never prompts.
    if (!this.machines.size || (message.type !== 0 && message.type !== 19)) return null
    const prisma = this.hub.twin.prisma
    const author = await prisma.user.findUnique({ where: { id: message.authorId }, select: { bot: true } })
    if (!author) return null
    // The machines of the owner share the hub's bot; one with an identity of its own sends and gets none.
    const relay = author.bot && message.authorId === this.hub.options.config.botUserId && envelopeSource(message.embeds) !== null
    if (author.bot && !relay) return null
    const { machine: named, guildId } = await this.machineIn(message.channelId)
    const machine = named ?? await this.projectOf(message.channelId, guildId, relay ? null : message.authorId)
    if (!machine || !guildId || !this.machines.has(machine.toLowerCase()) || !(await this.hub.machineInGuild(machine, guildId))) return null
    return !relay || (this.relayed.has(machine.toLowerCase()) && this.full(machine)) ? machine : null
  }

  /** `kimaki send` of a bot with a user of its own to another computer's agent: nobody there takes it, so it is told at
   *  once and why, and no line is left in that chat. */
  async refuseSend(m: { channelId: string; authorId: string; embeds?: string; edit: boolean }, from: string | undefined) {
    if (m.edit || !from || m.authorId === this.hub.options.config.botUserId || !envelopeSource(m.embeds ?? '')) return
    const { machine } = await this.machineIn(m.channelId)
    if (!machine || machine.toLowerCase() === from.toLowerCase()) return
    // Not whose: in a channel of nobody only the hub knows which computer works in a thread.
    throw Response.json({ code: 50013, message: `The agents of "${from}" cannot write to the agent of this chat, which is another computer's: its bot has a user of its own here, and only computers that share the hub's bot send to each other. Nothing was sent.` }, { status: 403 })
  }

  /** The machine whose agent works in this thread, or whose category the channel is in. */
  async machineIn(channelId: string): Promise<{ machine: string | null; guildId: string | null }> {
    const prisma = this.hub.twin.prisma
    const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { id: true, type: true, parentId: true, guildId: true } })
    if (!channel?.guildId) return { machine: null, guildId: null }
    const { guildId } = channel
    if (this.hub.agentChats.has(channel)) return { machine: await this.hub.sessions.machineAt(channelId), guildId }
    const category = channel.parentId ? await prisma.channel.findUnique({ where: { id: channel.parentId }, select: { name: true, type: true } }) : null
    return { machine: category?.type === 4 ? this.hub.sessions.machineOf(category.name ?? '', guildId) : null, guildId }
  }

  // Two machines with a project in one channel both take what is written there: neither owes it. And who may not see a
  // machine talks with the others in that channel, not with its agent. A machine may name any channel: one it does not
  // work in counts for nothing, so it takes no other machine's messages out of the inbox either.
  private async projectOf(channelId: string, guildId: string | null, author: string | null): Promise<string | null> {
    const said = this.projects.get(channelId)
    if (!said || !guildId) return null
    const known = new Map([...this.hub.botTokens.values()].map((m) => [m.toLowerCase(), m])), there: string[] = []
    for (const m of said) if (known.has(m) && await this.hub.machineInGuild(known.get(m)!, guildId)) there.push(m)
    const [machine, other] = there
    if (!machine || other || (author && !(await this.hub.visibleMachines(author)).has(machine))) return null
    return known.get(machine)!
  }

  projectsIn(channel: string): string[] {
    return [...(this.projects.get(channel) ?? [])]
  }

  private addProject(channel: string, machine: string) {
    const there = this.projects.get(channel)
    if (there) there.add(machine)
    else this.projects.set(channel, new Set([machine]))
  }

  // A bot from before this says none, and has none.
  private async helloProjects(m: string, said: unknown) {
    const now = new Set((Array.isArray(said) ? said : []).filter((id): id is string => typeof id === 'string' && SNOWFLAKE.test(id)).slice(0, MOST_PROJECTS))
    const gone = [...this.projects].filter(([id, there]) => there.has(m) && !now.has(id)).map(([id]) => id)
    const come = [...now].filter((id) => !this.projects.get(id)?.has(m))
    if (!gone.length && !come.length) return
    await this.db.batch([
      ...gone.map((id) => ({ sql: 'DELETE FROM project_channels WHERE channel = ? AND machine = ?', args: [id, m] })),
      ...come.map((id) => ({ sql: 'INSERT OR IGNORE INTO project_channels(channel, machine) VALUES (?, ?)', args: [id, m] })),
    ], 'write')
    for (const id of gone) if (this.projects.get(id)?.delete(m) && !this.projects.get(id)!.size) this.projects.delete(id)
    for (const id of come) this.addProject(id, m)
  }

  private full(machine: string) {
    return machineTrust(this.hub.options.config, machine) === 'full'
  }

  online(machine: string) {
    return [...this.hub.twin.connectedGatewayTokens()].some((key) => this.machineOf(key)?.toLowerCase() === machine.toLowerCase())
  }

  // A machine whose Kimaki said it speaks delivery-v1 (kept across restarts).
  speaksDelivery(machine: string): boolean {
    return this.machines.has(machine.toLowerCase())
  }

  /** Its bot takes what another of the owner's computers sends, also after it was away. */
  takesRelays(machine: string): boolean {
    return this.machines.has(machine.toLowerCase()) && this.relayed.has(machine.toLowerCase())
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
  async hello(machine: string, clientKey: string, features: readonly string[], projects?: unknown) {
    const m = machine.toLowerCase()
    await this.helloProjects(m, projects)
    const relays = features.includes(DELIVERY_FEATURE) && features.includes(RELAY_FEATURE)
    if (relays !== this.relayed.has(m)) {
      await this.db.execute({ sql: relays ? 'INSERT OR IGNORE INTO relay_machines(machine) VALUES (?)' : 'DELETE FROM relay_machines WHERE machine = ?', args: [m] })
      relays ? this.relayed.add(m) : this.relayed.delete(m)
    }
    if (features.includes(DELIVERY_FEATURE)) {
      if (!this.machines.has(m)) await this.db.execute({ sql: 'INSERT OR REPLACE INTO delivery_machines(machine, said_at) VALUES (?, ?)', args: [m, Date.now()] })
      this.machines.add(m)
      await this.expireRelays()
      // The whole backlog, a batch at a time, while the hello is answered: not waited for.
      void this.hub.twin.giveOwedObligations(m, clientKey).catch((error) => console.error('[inbox] unanswered messages not given again:', error))
    } else if (this.machines.has(m)) {
      // An older bot from now on: nothing new is owed to it. What it owed already stays waiting.
      await this.db.execute({ sql: 'DELETE FROM delivery_machines WHERE machine = ?', args: [m] })
      this.machines.delete(m)
    }
  }

  async computerGone(name: string) {
    for (const table of ['delivery_machines', 'relay_machines']) await this.db.execute({ sql: `DELETE FROM ${table} WHERE machine = ?`, args: [name] })
    this.machines.delete(name)
    this.relayed.delete(name)
    const { obligations } = this.hub.twin
    for (let owed = await obligations.owedBy(name, 200); owed.length; owed = await obligations.owedBy(name, 200)) {
      for (const o of owed) if (await obligations.settle(o.id, o.revision, 'failed', REMOVED, null)) this.tell((await obligations.byId(o.id)) ?? o)
    }
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const relay = /^\/hub\/relays\/([1-9]\d{0,19})(\/withdraw)?$/.exec(pathname)
    if (relay && req.method === (relay[2] ? 'POST' : 'GET')) return this.relay(relay[1]!, machine, !!relay[2])
    const id = /^\/hub\/delivery\/([^/]{1,128})\/ack$/.exec(pathname)?.[1]
    if (!id || req.method !== 'POST') throw new HttpError(404, 'Not found')
    return this.ack(decodeURIComponent(id), machine, await readJson(req, JSON_LIMIT))
  }

  // An answer to one revision is given once. The same answer again is fine (its reply was lost);
  // another answer, or one to a revision that is not the current one, is refused and changes nothing.
  private async ack(id: string, machine: string, body: Record<string, unknown>) {
    const obligations = this.hub.twin.obligations
    await this.expireRelays()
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

  async expireRelays() {
    const { botUserId } = this.hub.options.config
    if (botUserId) await this.hub.twin.obligations.expire(botUserId, snowflakeAt(Date.now() - RELAY_WAITS_MS), 'expired')
  }

  // Where a message from one of the owner's machines to another stands, for those machines.
  private async relay(messageId: string, machine: string, withdraw: boolean) {
    const obligations = this.hub.twin.obligations
    await this.expireRelays()
    const found = (await obligations.ofMessages([messageId])).get(messageId)
    if (!found || found.authorId !== this.hub.options.config.botUserId || !this.full(machine)) throw new HttpError(404, 'Unknown message')
    if (withdraw) await obligations.settle(found.id, found.revision, 'failed', 'withdrawn', null)
    const now = (await obligations.byId(found.id)) ?? found
    return { state: now.state, machine: now.machine, online: this.online(now.machine), sessionId: now.sessionId, ...(now.state === 'failed' && now.reason && { reason: now.reason }) }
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
