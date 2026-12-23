import type { HubStateIn } from './api.ts'
import { IDENTITY, MAPS, MAX_TAGS, ROWS, asTags, isSteps, orderText, type Pieces } from '../../src/state-pieces.ts'

type Reply = Partial<HubStateIn> & { checkpoint?: Pieces }
export type Piece = { key: string; print: string; value: unknown }
type Whose = Pick<HubStateIn, (typeof IDENTITY)[number]>
/** An answer of the hub as it came, in its pieces, and whose it was. Nobody writes into one. */
export type Held = { whose: Whose; name: string; steps: string; pieces: Piece[] }
/** What the device kept of the last answer (kept-answer.ts): which pieces first, for the hub; what is in them after. */
export type KeptAnswer = { whose: Whose; steps: string; order: Array<[key: string, print: string]>; values: Promise<unknown[] | undefined> }
export type Keep = { read: () => Promise<KeptAnswer | undefined>; write: (held: Held) => void }
/** Asks the hub, given what is held; `began` once the first of its answer is here. */
type Fetch = (since: string, began: () => void) => Promise<Reply>
type Whole = { began: Promise<void>; over: Promise<void> }

// How long a whole answer on its way is waited for: until it begins (the line it was asked on may be dead), then until it is in.
const BEGIN_MS = 2_000
const WHOLE_MS = 10_000
// Longer than this the hub is not kept waiting for what the device kept: it is asked for everything.
const KEPT_MS = 400
const atMost = <T>(what: Promise<T>, ms: number) => {
  let late: ReturnType<typeof setTimeout>
  return Promise.race([what, new Promise<undefined>((r) => { late = setTimeout(r, ms, undefined) })]).finally(() => clearTimeout(late))
}

const sameWhose = (a: Whose, b: Partial<Whose>) => a.me.id === b.me?.id && a.bot.id === b.bot?.id && a.device.id === b.device?.id

/** One field of its pieces; undefined: they do not make one. */
function whole(key: string, values: unknown[]): unknown {
  if (ROWS.has(key)) {
    const list: Array<{ id: string }> = [], ids = new Set<string>()
    for (const rows of values) {
      if (!Array.isArray(rows)) return
      for (const row of rows) {
        if (typeof row?.id !== 'string' || ids.has(row.id)) return
        ids.add(row.id)
        list.push(row)
      }
    }
    return list
  }
  if (!MAPS.has(key)) return values.length === 1 ? values[0] : undefined
  const map: Record<string, unknown> = {}
  for (const part of values) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return
    for (const [id, value] of Object.entries(part)) {
      if (Object.hasOwn(map, id)) return
      map[id] = value
    }
  }
  return map
}

const printOf = async (text: string) => {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

// Put together only from what this authorised answer names: a chat he may no longer see is named by nothing in it.
async function restore({ checkpoint, ...reply }: Reply, had: Piece[], whose?: Whose): Promise<{ held: Held; state: HubStateIn } | undefined> {
  if (!checkpoint || !('pieces' in checkpoint) || !reply.me || !reply.bot || !reply.device) return
  if (whose && !sameWhose(whose, reply)) return
  const state: Record<string, unknown> = reply, pieces: Piece[] = []
  for (const [key, refs] of Object.entries(checkpoint.pieces)) {
    if (Object.hasOwn(state, key) || !Array.isArray(refs)) return
    const from = pieces.length
    for (const ref of refs) {
      if (Array.isArray(ref) && typeof ref[0] === 'string') {
        pieces.push({ key, print: ref[0], value: ref[1] })
        continue
      }
      const [first, count] = Array.isArray(ref) ? ref as [number, number] : [ref, 1]
      if (!Number.isInteger(first) || !Number.isInteger(count) || first < 0 || count < 1 || first + count > had.length) return
      pieces.push(...had.slice(first, first + count))
    }
    const value = whole(key, pieces.slice(from).map((piece) => piece.value))
    if (value === undefined) return
    state[key] = value
  }
  if (!isSteps(checkpoint.steps)) return
  // Not a second opinion: what a device sends of a print is short, so this alone says the pieces are the hub's.
  if (await printOf(orderText(pieces.map(({ key, print }) => [key, print] as const))) !== checkpoint.name) return
  return { held: { whose: { me: reply.me, bot: reply.bot, device: reply.device }, name: checkpoint.name, steps: checkpoint.steps, pieces }, state: state as unknown as HubStateIn }
}

// The store separates message tails, presence and DMs, and applies events
// immediately. Only a pristine wire snapshot is a base for the next response.
export class StateReader {
  private held?: Held
  private asked = 0
  private accepted = 0
  private whole?: Whole
  // Asks with tags, in a row, that brought no answer at all.
  private unanswered = 0

  constructor(private readonly keep?: Keep) {}

  async read(resume: boolean, fetchState: Fetch): Promise<HubStateIn> {
    // The app starts with a whole read, and its connection greets while that is on the way: what it asks then needs
    // only what changed since. Asked at once it was the whole again, on the same line, before the chat he waits for.
    const whole = this.whole
    if (resume && !this.held && whole && await atMost(whole.began.then(() => true), BEGIN_MS)) await atMost(whole.over, WHOLE_MS)
    const request = ++this.asked
    const take = async (began = () => {}) => {
      const answer = await this.answer((since) => fetchState(since, began))
      if (request > this.accepted) {
        this.accepted = request
        this.held = answer.held
        if (answer.held) this.keep?.write(answer.held)
      }
      return answer
    }
    const answer = await (this.held ? take() : this.first(take))
    // The store may put other lists and rows in this object, never write into one: overlapping
    // reads and the next resume still use them. (Copying megabytes held a phone's start.)
    return { ...answer.state }
  }

  /** What changed since the answer held here or kept on the device; everything where anything of that is odd. */
  private async answer(ask: (since: string) => Promise<Reply>): Promise<{ state: HubStateIn; held?: Held }> {
    // Its order is checked by a digest, which a page has only on a safe origin.
    if (!globalThis.crypto?.subtle) return { state: await ask('') as HubStateIn }
    // Something on the way takes no header as long: everything, then, and not the same again. It may also drop the line
    // and say nothing, which looks like no network: every third try goes without tags, so he still gets in.
    const told = async (since: string): Promise<Reply> => {
      if (this.unanswered === 2) { this.unanswered = 0; return {} }
      try {
        const reply = await ask(since)
        this.unanswered = 0
        return reply
      } catch (error) {
        if ([400, 431].includes((error as { status?: number }).status!)) return {}
        this.unanswered++
        throw error
      }
    }
    const held = this.held
    if (held) {
      const reply = await ask(`v3-${held.name}`)
      // A hub that knows no pieces.
      if (reply.me && !reply.checkpoint) return { state: reply as HubStateIn }
      const known = await restore(reply, held.pieces, held.whose)
      if (known) return known
      // The hub was started anew since: it is told what is held.
      if (reply.checkpoint && 'lost' in reply.checkpoint && held.pieces.length <= MAX_TAGS) {
        const known = await restore(await told(asTags(held.steps, held.pieces.map(({ print }) => print))), held.pieces, held.whose)
        if (known) return known
      }
    } else {
      const kept = await atMost(this.keep?.read().catch(() => undefined) ?? Promise.resolve(undefined), KEPT_MS)
      if (kept && kept.order.length <= MAX_TAGS) {
        const reply = await told(asTags(kept.steps, kept.order.map(([, print]) => print)))
        if (reply.me && !reply.checkpoint) return { state: reply as HubStateIn }
        const values = await kept.values.catch(() => undefined)
        const known = values && await restore(reply, kept.order.map(([key, print], i) => ({ key, print, value: values[i] })), kept.whose)
        if (known) return known
      }
    }
    const reply = await ask('v3')
    if (!reply.checkpoint) return { state: reply as HubStateIn }
    const all = await restore(reply, [])
    if (!all) throw new Error('The hub could not refresh the channel list.')
    return all
  }

  // A read with nothing held: another that comes meanwhile waits for it (read).
  private first<T>(take: (began: () => void) => Promise<T>) {
    let began!: () => void
    const answer = new Promise<void>((resolve) => { began = resolve }), taken = take(began)
    const over = taken.then(() => {}, () => {})
    const whole = this.whole = { began: Promise.race([answer, over]), over }
    void over.then(() => { if (this.whole === whole) this.whole = undefined })
    return taken
  }
}
