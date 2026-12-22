import type { HubStateIn } from './api.ts'

type Checkpoint = { id: string; base?: string; reuse?: string[]; rows?: Record<string, unknown[]> }
type Reply = Partial<HubStateIn> & { checkpoint?: Checkpoint }
type Saved = { id: string; state: HubStateIn }
/** Asks the hub, given what is held; `began` once the first of its answer is here. */
type Fetch = (since: string, began: () => void) => Promise<Reply>
type Whole = { began: Promise<void>; over: Promise<void> }

// How long a whole answer on its way is waited for: until it begins (the line it was asked on may be dead), then until it is in.
const BEGIN_MS = 2_000
const WHOLE_MS = 10_000
const atMost = (what: Promise<void>, ms: number) => {
  let late: ReturnType<typeof setTimeout>
  return Promise.race([what.then(() => true), new Promise<false>((r) => { late = setTimeout(r, ms, false) })]).finally(() => clearTimeout(late))
}

// Rebuild only what this authorised response explicitly names. In particular,
// dropping a row in the middle must not preserve the old tail or its position.
function restore(reply: Reply, checkpoint: Checkpoint, saved: Saved) {
  const before = saved.state
  if (checkpoint.base !== saved.id || before.me.id !== reply.me?.id || before.bot.id !== reply.bot?.id ||
      before.device.id !== reply.device?.id || !Array.isArray(checkpoint.reuse)) return false
  for (const key of checkpoint.reuse) {
    if (!Object.hasOwn(before, key) || Object.hasOwn(reply, key)) return false
    Object.assign(reply, { [key]: before[key as keyof HubStateIn] })
  }
  for (const [key, parts] of Object.entries(checkpoint.rows ?? {})) {
    if ((key !== 'channels' && key !== 'threads' && key !== 'users') || Object.hasOwn(reply, key) || !Array.isArray(parts)) return false
    const old = before[key]
    if (!Array.isArray(old)) return false
    const list = []
    const ids = new Set<string>()
    for (const part of parts) {
      if (Array.isArray(part)) {
        const [start, length] = part
        if (part.length !== 2 || !Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 1 || start + length > old.length) return false
        for (let i = start; i < start + length; i++) {
          const row = old[i]!
          if (ids.has(row.id)) return false
          ids.add(row.id)
          list.push(row)
        }
      } else {
        if (!part || typeof part !== 'object' || !('id' in part) || typeof part.id !== 'string' || ids.has(part.id)) return false
        ids.add(part.id)
        list.push(part)
      }
    }
    Object.assign(reply, { [key]: list })
  }
  return true
}

// The store separates message tails, presence and DMs, and applies events
// immediately. Only a pristine wire snapshot is a base for the next response.
export class StateReader {
  private saved?: Saved
  private asked = 0
  private accepted = 0
  private whole?: Whole

  async read(resume: boolean, fetchState: Fetch): Promise<HubStateIn> {
    // The app starts with a whole read, and its connection greets while that is on the way: what it asks then needs
    // only what changed since. Asked at once it was the whole again, on the same line, before the chat he waits for.
    const whole = this.whole
    if (resume && !this.saved && whole && await atMost(whole.began, BEGIN_MS)) await atMost(whole.over, WHOLE_MS)
    const request = ++this.asked
    const saved = resume ? this.saved : undefined
    let { checkpoint, ...reply } = await (saved ? fetchState(saved.id, () => {}) : this.fetchWhole(fetchState))
    if (checkpoint?.base !== undefined && (!saved || !restore(reply, checkpoint, saved))) {
      // A retry still belongs to this request. It must not supersede a newer read.
      if (saved) ({ checkpoint, ...reply } = await this.fetchWhole(fetchState))
      if (checkpoint?.base !== undefined) throw new Error('The hub could not refresh the channel list.')
    }
    const state = reply as HubStateIn
    if (request > this.accepted) {
      this.accepted = request
      this.saved = checkpoint ? { id: checkpoint.id, state } : undefined
    }
    // The store may put other lists and rows in this object, never write into one: overlapping
    // reads and the next resume still use them. (Copying megabytes held a phone's start.)
    return { ...state }
  }

  private fetchWhole(fetchState: Fetch) {
    let began!: () => void
    const answer = new Promise<void>((resolve) => { began = resolve }), reply = fetchState('v2', began)
    // A turn later: by then the reader above holds the answer.
    const over = reply.then(() => {}, () => {}).then(() => new Promise<void>((r) => setTimeout(r)))
    const whole = this.whole = { began: Promise.race([answer, over]), over }
    void over.then(() => { if (this.whole === whole) this.whole = undefined })
    return reply
  }
}
