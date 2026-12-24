// Who speaks in a bot's message when it is not the chat's own agent: another computer's, or the agent of another thread.
//
// The computers share the hub's bot, so a message's author cannot say it. It is decided once, when the message is taken in,
// and kept with it (`author.writer`): the computer by the credential it was sent with, the thread by what Kimaki writes
// into the message, which counts only from a fully trusted computer. In one of these ways an agent's words come into another chat:
//
//   its own bot, over the hub     an envelope: the words, and {sourceThreadId} in the footer of the first embed
//   the hub, for a question       the same envelope, with {asker: {thread}} or {answers: {thread}} (questions.ts)
//   that chat's bot, for it       the words written out, `-# » **CLI:** …`, and under them `-# from laptop · thread 123 · session ses_…`
//
// links.ts reads the same marks for the contacts between threads.

import { machineTrust } from './machine-trust.ts'
import type { Hub } from './hub.ts'
import type { Writer } from './writer-in.ts'
export { writerIn, type Writer } from './writer-in.ts'

export type Source = { machine?: string; thread?: string; session?: string }

// What an envelope has in the footer of its first embed (Kimaki src/remote-send.ts).
export const RELAY_FOOTER = 'kimaki-send-v2:'
const SNOWFLAKE = /^\d{17,20}$/
// Under a prompt that came from another thread or computer (Kimaki src/session-links.ts, sourceLine).
const FROM = /^-# from (.+?)(?: · thread (\d{17,20}))?(?: · session (ses_\w+))?$/gm

/** Where an envelope says it comes from; null when these embeds are no envelope. */
export function envelopeSource(embeds: string): Source | null {
  if (!embeds.includes(RELAY_FOOTER)) return null
  try {
    const text = (JSON.parse(embeds) as Array<{ footer?: { text?: unknown } }>)[0]?.footer?.text
    if (typeof text !== 'string' || !text.startsWith(RELAY_FOOTER)) return null
    // A footer that was cut is still an envelope's.
    const options = ((): Record<string, unknown> => { try { return (JSON.parse(text.slice(RELAY_FOOTER.length)) as { options?: Record<string, unknown> }).options ?? {} } catch { return {} } })()
    const { sourceMachine: machine, sourceSessionId: session, asker, answers } = options as { [key: string]: unknown; asker?: { thread?: unknown }; answers?: { thread?: unknown } }
    const thread = options['sourceThreadId'] ?? asker?.thread ?? answers?.thread
    return { ...(typeof machine === 'string' && { machine }), ...(typeof thread === 'string' && SNOWFLAKE.test(thread) && { thread }), ...(typeof session === 'string' && { session }) }
  } catch {
    return null
  }
}

/** The lines that say where a prompt comes from. */
export const sourceLines = (content: string): Source[] =>
  [...content.matchAll(FROM)].flatMap(([, machine, thread, session]) => (thread || session ? [{ machine: machine!, ...(thread && { thread }), ...(session && { session }) }] : []))

// One prompt written out for another agent, whom Kimaki calls so. A person's has his name there, and the line under it is his own
// words. Several merged into one have no one writer.
const WRITTEN_OUT = '-# » **CLI:**'

export class Writers {
  constructor(private readonly hub: Hub) {}

  /** Asked before a bot's message is stored. `machine`: whose credential it came with. */
  async of({ machine, channelId, content, embeds }: { machine: string; channelId: string; content: string; embeds: string }): Promise<Writer | null> {
    const envelope = envelopeSource(embeds)
    // The computer of an envelope is the one that sent it.
    if (envelope) return this.from(machine, channelId, { ...(envelope.thread && { thread: envelope.thread }) }, machine)
    return this.from(machine, channelId, content.startsWith(WRITTEN_OUT) ? (sourceLines(content).at(-1) ?? {}) : {})
  }

  /** Who a source is, as `machine` said it of something in this chat; null for the chat's own agent. */
  async from(machine: string, channelId: string, said: Source, sender?: string): Promise<Writer | null> {
    const source = machineTrust(this.hub.options.config, machine) === 'full' ? said : {}
    const home = await this.home(channelId)
    const thread = source.thread && source.thread !== channelId ? source.thread : undefined
    // By its thread first: Kimaki says the name the computer has for itself, which may not be the hub's.
    const by = sender ?? ((thread && (await this.hub.inbox.machineIn(thread)).machine) || this.hub.sessions.registered(source.machine) || machine)
    // In a chat that is no computer's, whoever writes there is its agent.
    const other = Boolean(home) && by.toLowerCase() !== home!.toLowerCase()
    return other || thread ? { machine: by, ...(thread && { thread }) } : null
  }

  // As the app names a chat's agent (machineOf in store.ts): by the category, else by who works in the thread.
  private async home(channelId: string): Promise<string | null> {
    const find = (id: string) => this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { type: true, name: true, parentId: true, guildId: true } })
    let at = await find(channelId)
    while (at && at.type !== 4 && at.parentId) at = await find(at.parentId)
    return (at?.type === 4 ? this.hub.sessions.machineOf(at.name ?? '', at.guildId) : null) ?? this.hub.sessions.worksIn(channelId) ?? (await this.hub.inbox.machineIn(channelId)).machine
  }

  // A list asks for each of its lines at once: they share one look at which computers this person knows.
  private looks = new Map<string, Promise<Set<string>>>()
  private computersOf(userId: string) {
    const key = `${this.hub.access.generation} ${userId}`, going = this.looks.get(key)
    if (going) return going
    const look = this.hub.visibleMachines(userId).finally(() => this.looks.delete(key))
    this.looks.set(key, look)
    return look
  }

  /** As this person may have it: the thread and the computer only if he may know of them. */
  async known(userId: string, writer: Writer): Promise<Writer> {
    if (this.hub.access.isHubOwner(userId) || (writer.thread && (await this.hub.access.can(userId, writer.thread, 0n)))) return writer
    return writer.machine && (await this.computersOf(userId)).has(writer.machine.toLowerCase()) ? { machine: writer.machine } : {}
  }
}
