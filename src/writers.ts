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
import { FROM, WRITTEN, withoutLines } from './source-line.ts'
export { writerIn, type Writer } from './writer-in.ts'
export { withoutLines } from './source-line.ts'

export type Source = { machine?: string; thread?: string; session?: string }

// What an envelope has in the footer of its first embed (Kimaki src/remote-send.ts).
export const RELAY_FOOTER = 'kimaki-send-v2:'
const SNOWFLAKE = /^\d{17,20}$/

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

// One prompt written out for another agent. Several merged into one have no one writer.
const WRITTEN_OUT = '-# » **CLI:**'

type Words = { content?: string; embeds?: Array<{ footer?: { text?: string } }> }
type Told = Words & { author?: { bot?: boolean }; message_snapshots?: Array<{ message?: Words }> }
const footerOf = (words: Words) => {
  const text: unknown = Array.isArray(words.embeds) ? words.embeds[0]?.footer?.text : undefined
  return typeof text === 'string' ? text : undefined
}
const says = (words: Words | undefined) => Boolean(words && (footerOf(words)?.startsWith(RELAY_FOOTER) || (words.content && WRITTEN.test(words.content))))
const forwarded = (message: Told) => (Array.isArray(message.message_snapshots) ? message.message_snapshots : [])
/** Its envelope or the line under it names the thread, the session and the computer it comes from; or what it forwards has them. */
export const namesSource = (message: Told) => Boolean(message.author?.bot && says(message)) || forwarded(message).some((s) => says(s?.message))

function bare<T extends Words>(words: T): T {
  const text = footerOf(words)
  const said = { ...words, ...(words.content && { content: withoutLines(words.content) }) }
  if (!text?.startsWith(RELAY_FOOTER)) return said
  let options = {}
  try {
    const { question, answers } = (JSON.parse(text.slice(RELAY_FOOTER.length)) as { options?: { question?: string; answers?: Record<string, unknown> } }).options ?? {}
    options = { ...(question && { question }), ...(answers && { answers: { id: answers['id'], state: answers['state'], ...(answers['reason'] !== undefined && { reason: answers['reason'] }) } }) }
  } catch { /* One that was cut says nothing. */ }
  const [first, ...rest] = words.embeds!
  return { ...said, embeds: [{ ...first, footer: { ...first!.footer, text: `${RELAY_FOOTER}${JSON.stringify({ options })}` } }, ...rest] }
}

/** The same message for somebody who may not know where it comes from. Of a question stays which one it is and how it ended.
 *  A forward does not say who wrote what it carries, so that is without it for everybody but the hub's owner. */
export const withoutSource = <T extends Told>(message: T, known = false): T => ({
  ...(!known && message.author?.bot && says(message) ? bare(message) : message),
  ...(message.message_snapshots && { message_snapshots: forwarded(message).map((s) => (says(s?.message) ? { ...s, message: bare(s.message!) } : s)) }),
})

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

  /** An author, or the last line of a chat, as this person may have it. */
  async asRead<T extends { writer?: Writer }>(userId: string, it: T): Promise<T> {
    if (!it.writer) return it
    return { ...it, writer: await this.known(userId, it.writer) }
  }

  /** As this person may have it: the thread and the computer only if he may know of them. */
  async known(userId: string, writer: Writer): Promise<Writer> {
    if (this.hub.access.isHubOwner(userId) || (writer.thread && (await this.hub.access.can(userId, writer.thread, 0n)))) return writer
    return writer.machine && (await this.computersOf(userId)).has(writer.machine.toLowerCase()) ? { machine: writer.machine } : {}
  }
}
