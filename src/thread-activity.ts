// The compact execution feed. A producer renews the whole active set, not the
// history of every thread it has ever worked on. Only transitions notify readers.
import { randomUUID } from 'node:crypto'
import { HttpError } from './auth.ts'

export const ACTIVITY_FEATURE = 'activity-v1'
// What is known of a computer's agents, in this one place, whatever cut it off: a slow line, a Kimaki that starts again, a
// restart of the hub. Its last word stands. After QUIET_MS without another (a report comes every 10 s) it still stands, and
// the time of a run no longer counts on; after GONE_MS nobody knows any more, and those that ran are said to be out of
// reach, not to have stopped. A new word replaces all of it at once, also the word that nothing runs. What may be *done*
// with a computer (a queue, a stop) goes by its connection alone (agent-queues.ts).
export const QUIET_MS = 35_000
export const GONE_MS = 120_000
// background: how many shells and subagents go on by themselves, also when the agent rests (thread-background.ts). Only a
// Kimaki that knows them says so; without it `workers` is all there is.
export type Execution = { running: boolean; workers: boolean; waiting: boolean; startedAt?: number; background?: number; endsAt?: number; endsFrom?: number }
// How the last run of a thread ended, as its own machine says. waiting: with a question that is still open.
export type RunEnd = { how: 'finished' | 'stopped' | 'failed' | 'waiting'; at: number }
/** What a thread's next step runs on, and how full its context is, as its own machine says; `context`: null once made smaller
 *  and not measured since. `at`: when that was so, by the hub's clock at the latest. */
export const AGENT_NOW_FEATURE = 'agent-now-v1'
export type AgentNow = { provider: string; model: string; effort?: string; context?: number | null; at: number }
const NOW_KEPT = 5_000
const HOW = new Set<unknown>(['finished', 'stopped', 'failed', 'waiting'])
const ENDS_KEPT = 2_000
// heard: its last word, in wall time, as it has to outlive this process.
type Source = { epoch: string; seq: number; active: Map<string, Execution>; ends: Map<string, RunEnd>; ready: boolean; heard: number; quiet: boolean; timer?: NodeJS.Timeout }
const idle: Execution = { running: false, workers: false, waiting: false }
/** What an agent did as its computer was last heard, and when that was. waiting: it had asked something. */
export type LastDid = { did: 'busy' | 'background' | 'waiting'; at: number }
const didOf = ({ running, workers, waiting, background }: Execution): LastDid['did'] | null =>
  waiting ? 'waiting' : running || (workers && !background) ? 'busy' : background ? 'background' : null

export class ThreadActivity {
  private readonly sources = new Map<string, Source>()
  // Computers nobody has heard of for too long, each with what its agents did as it was last heard.
  private readonly stale = new Map<string, Map<string, LastDid>>()
  // Of threads at rest too, and of a computer that is away: it stands until that computer says otherwise.
  private readonly told = new Map<string, Map<string, AgentNow>>()

  constructor(private readonly changed: (machine: string, ids: Set<string>, reset: boolean) => void, private readonly limits = { quiet: QUIET_MS, gone: GONE_MS }) {}

  hello(machine: string): string {
    const previous = this.sources.get(machine)
    const epoch = randomUUID()
    // Fence old writes immediately. A hello is neither an idle report nor a
    // renewal: keep the previous set and its original expiry until replaced.
    if (previous) this.fence(previous, epoch)
    else this.keep(machine, { epoch, seq: -1, active: new Map(), ends: new Map(), ready: false, heard: Date.now(), quiet: false })
    return epoch
  }

  private fence(source: Source, epoch: string) {
    source.epoch = epoch
    source.seq = -1
  }

  // From its last word to the next limit, and so on.
  private keep(machine: string, source: Source) {
    clearTimeout(source.timer)
    this.sources.set(machine, source)
    const { quiet, gone } = this.limits, silent = Math.max(0, Date.now() - source.heard)
    source.quiet = silent >= quiet
    source.timer = setTimeout(() => {
      if (Date.now() - source.heard >= gone) return this.forget(machine)
      this.keep(machine, source)
      if (source.ready && source.quiet) this.changed(machine, new Set([...source.active].flatMap(([id, e]) => (e.running ? [id] : []))), false)
    }, Math.max(0, (silent < quiet ? quiet : gone) - silent)).unref()
  }

  /** Its connection is gone: what it said stands as after any silence, and it has to say hello again. */
  cut(machine: string) {
    const source = this.sources.get(machine)
    if (source) this.fence(source, randomUUID())
  }

  /** Not known any more, or (legacy) never told: its Kimaki is one that sends no reports. */
  forget(machine: string, legacy = false) {
    const source = this.sources.get(machine)
    if (!source && !(legacy && this.stale.has(machine))) return
    clearTimeout(source?.timer)
    this.sources.delete(machine)
    if (legacy) this.stale.delete(machine)
    else if (source?.ready) this.stale.set(machine, new Map([...source.active].flatMap(([id, e]) => { const did = didOf(e); return did ? [[id, { did, at: source.heard }] as const] : [] })))
    if (!legacy && !source?.ready) return
    this.changed(machine, new Set(source?.active.keys()), true)
  }

  now(machine: string | null, id: string): AgentNow | undefined { return machine ? this.told.get(machine.toLowerCase())?.get(id) : undefined }
  /** Its Kimaki does not tell it (any more): what the chat says counts. */
  untold(machine: string) {
    const ids = this.told.get(machine)?.keys()
    if (this.told.delete(machine)) this.changed(machine, new Set(ids), false)
  }
  // An entry is a state and can come twice; one this hub cannot read is no reason to lose the whole report.
  private hear(machine: string, entries: unknown): string[] {
    if (!Array.isArray(entries)) return []
    const told = this.told.get(machine) ?? new Map<string, AgentNow>(), changed: string[] = []
    for (const item of entries) {
      const { id, model, effort, context, at } = item ?? {}
      const [, provider, name] = (typeof model === 'string' && model.length <= 200 && /^([\w.:-]+)\/([\w.:/-]+)$/.exec(model)) || []
      if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || !provider || !name || !Number.isSafeInteger(at) || at <= 0 ||
          (effort != null && (typeof effort !== 'string' || !/^[\w.-]{1,40}$/.test(effort))) || (context != null && !(Number.isInteger(context) && context >= 0))) continue
      const before = told.get(id)
      if (before && before.at > at) continue
      const next: AgentNow = { provider, model: name, ...(effort != null && { effort }), ...(context !== undefined && { context: context === null ? null : Math.min(100, context) }), at: Math.min(at, Date.now()) }
      told.delete(id)
      told.set(id, next)
      if (JSON.stringify({ ...before, at: 0 }) !== JSON.stringify({ ...next, at: 0 })) changed.push(id)
    }
    for (const id of told.keys()) {
      if (told.size <= NOW_KEPT) break
      told.delete(id)
    }
    if (told.size) this.told.set(machine, told)
    return changed
  }

  // Over a restart of the hub (carried.ts): the silence goes on where it was, no longer for the restart and no shorter.
  leave() {
    return { now: [...this.told].map(([machine, told]) => ({ machine, told: [...told] })), stale: [...this.stale].map(([machine, last]) => ({ machine, last: [...last] })), sources: [...this.sources].flatMap(([machine, s]) => (s.ready ? [{ machine, heard: s.heard, active: [...s.active], ends: [...s.ends] }] : [])) }
  }
  // `now`: a hub from before leaves none.
  hold({ now = [], stale, sources }: ReturnType<ThreadActivity['leave']>) {
    for (const { machine, told } of now) this.told.set(machine, new Map(told))
    for (const { machine, last } of stale) this.stale.set(machine, new Map(last))
    for (const { machine, heard, active, ends } of sources) {
      this.keep(machine, { epoch: randomUUID(), seq: -1, active: new Map(active), ends: new Map(ends), ready: true, heard: Math.min(heard, Date.now()), quiet: false })
    }
  }

  stop() {
    for (const source of this.sources.values()) clearTimeout(source.timer)
    this.sources.clear()
    this.stale.clear()
    this.told.clear()
  }

  /** Since when the time of its runs no longer counts on; undefined while it is heard. */
  quietAt(machine: string | null): number | undefined {
    const source = machine ? this.sources.get(machine.toLowerCase()) : undefined
    return source?.ready && source.quiet ? source.heard + this.limits.quiet : undefined
  }

  /** What it did as its computer was last heard, and that is too long ago to say more; undefined where it did nothing. */
  lastDid(machine: string | null, id: string): LastDid | undefined { return machine ? this.stale.get(machine.toLowerCase())?.get(id) : undefined }

  isStale(machine: string | null) { return !!machine && this.stale.has(machine.toLowerCase()) }

  get(machine: string | null, id: string): Execution | undefined {
    const source = machine ? this.sources.get(machine.toLowerCase()) : undefined
    if (!source?.ready) return undefined
    return source.active.get(id) ?? idle
  }

  // Undefined while it runs, and where nobody said: a reader never guesses one from it.
  ended(machine: string | null, id: string): RunEnd | undefined {
    const source = machine ? this.sources.get(machine.toLowerCase()) : undefined
    return source?.ready && !source.active.get(id)?.running ? source.ends.get(id) : undefined
  }

  report(machine: string, body: Record<string, unknown>) {
    const source = this.sources.get(machine)
    if (!source || source.epoch !== body.epoch) throw new HttpError(409, 'Renew the activity hello')
    const { seq, threads } = body
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || !Array.isArray(threads)) throw new HttpError(400, 'Invalid activity report')
    if (seq <= source.seq) return { seq: source.seq, stale: true }
    const next = new Map<string, Execution>()
    for (const item of threads) {
      const { id, running, workers, waiting, startedAt, background, endsAt, endsFrom } = item ?? {}
      if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || next.has(id) || typeof running !== 'boolean' || typeof workers !== 'boolean' || typeof waiting !== 'boolean' ||
          (startedAt != null && (!Number.isSafeInteger(startedAt) || startedAt <= 0)) || (background != null && (!Number.isSafeInteger(background) || background < 0)) ||
          [endsAt, endsFrom].some((at) => at != null && (!Number.isSafeInteger(at) || at <= 0))) throw new HttpError(400, 'Invalid activity entry')
      // Its subagents go on and its Kimaki does not tell them as background work: to a reader it still works, and since then.
      const since = startedAt ?? (!running && workers && !background ? source.active.get(id)?.startedAt : undefined)
      next.set(id, { running, workers, waiting, ...(since != null && { startedAt: since }), ...(background && { background, ...(endsAt != null && { endsAt, ...(endsFrom != null && { endsFrom }) }) }) })
    }
    const changed = new Set(source.active.keys())
    for (const [id, state] of next) {
      const old = source.active.get(id)
      if (old && old.running === state.running && old.workers === state.workers && old.waiting === state.waiting && old.startedAt === state.startedAt && old.background === state.background && old.endsAt === state.endsAt && old.endsFrom === state.endsFrom) changed.delete(id)
      else changed.add(id)
    }
    for (const id of this.hear(machine, body.now)) changed.add(id)
    // The end of a run that is over goes when the next one begins, and when one that ran is gone without a word.
    const ends = new Map(source.ends)
    for (const [id, state] of [...source.active, ...next]) if (state.running) ends.delete(id)
    for (const item of Array.isArray(body.ended) ? body.ended : []) {
      const { id, how, at } = item ?? {}
      // A word this hub does not know yet is no end, and no reason to lose the whole report.
      if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || next.get(id)?.running || !HOW.has(how) || !Number.isSafeInteger(at) || at <= 0) continue
      if (source.ends.get(id)?.at !== at || source.ends.get(id)?.how !== how) changed.add(id)
      ends.delete(id)
      ends.set(id, { how, at })
    }
    for (const id of ends.keys()) {
      if (ends.size <= ENDS_KEPT) break
      ends.delete(id)
    }
    const reset = !source.ready
    // Its time counts on again.
    if (source.quiet) for (const [id, state] of next) if (state.running) changed.add(id)
    source.ready = true
    this.stale.delete(machine)
    source.seq = seq
    source.active = next
    source.ends = ends
    source.heard = Date.now()
    this.keep(machine, source)
    if (reset || changed.size) this.changed(machine, changed, reset)
    return { seq }
  }
}
