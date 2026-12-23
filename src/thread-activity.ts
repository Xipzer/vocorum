// The compact execution feed. A producer renews the whole active set, not the
// history of every thread it has ever worked on. Only transitions notify readers.
import { randomUUID } from 'node:crypto'
import { HttpError } from './auth.ts'

export const ACTIVITY_FEATURE = 'activity-v1'
export const LEASE_MS = 35_000 // a report every 10 s, allowing two missed renewals
export type Execution = { running: boolean; workers: boolean; waiting: boolean; startedAt?: number }
// How the last run of a thread ended, as its own machine says. waiting: with a question that is still open.
export type RunEnd = { how: 'finished' | 'stopped' | 'failed' | 'waiting'; at: number }
const HOW = new Set<unknown>(['finished', 'stopped', 'failed', 'waiting'])
const ENDS_KEPT = 2_000
type Source = { epoch: string; seq: number; active: Map<string, Execution>; ends: Map<string, RunEnd>; ready: boolean; expires?: NodeJS.Timeout }
const idle: Execution = { running: false, workers: false, waiting: false }

export class ThreadActivity {
  private readonly sources = new Map<string, Source>()
  private readonly stale = new Set<string>()

  constructor(private readonly changed: (machine: string, ids: Set<string>, reset: boolean) => void) {}

  hello(machine: string): string {
    const previous = this.sources.get(machine)
    const epoch = randomUUID()
    // Fence old writes immediately. A hello is neither an idle report nor a
    // renewal: keep the previous set and its original expiry until replaced.
    if (previous) {
      previous.epoch = epoch
      previous.seq = -1
    } else {
      const expires = setTimeout(() => this.sources.delete(machine), LEASE_MS).unref()
      this.sources.set(machine, { epoch, seq: -1, active: new Map(), ends: new Map(), ready: false, expires })
    }
    return epoch
  }

  forget(machine: string, legacy = false) {
    const source = this.sources.get(machine)
    if (!source && !(legacy && this.stale.has(machine))) return
    clearTimeout(source?.expires)
    this.sources.delete(machine)
    if (legacy) this.stale.delete(machine)
    else this.stale.add(machine)
    this.changed(machine, new Set(source?.active.keys()), true)
  }

  // Over a restart of the hub (carried.ts): the last report stands until the next one, or its lease is over.
  leave() {
    return { stale: [...this.stale], sources: [...this.sources].flatMap(([machine, s]) => (s.ready ? [{ machine, active: [...s.active], ends: [...s.ends] }] : [])) }
  }
  hold({ stale, sources }: ReturnType<ThreadActivity['leave']>, ms = LEASE_MS) {
    for (const machine of stale) this.stale.add(machine)
    for (const { machine, active, ends } of sources) {
      const expires = setTimeout(() => this.forget(machine), ms).unref()
      this.sources.set(machine, { epoch: randomUUID(), seq: -1, active: new Map(active), ends: new Map(ends), ready: true, expires })
    }
  }

  stop() {
    for (const source of this.sources.values()) clearTimeout(source.expires)
    this.sources.clear()
    this.stale.clear()
  }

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
      const { id, running, workers, waiting, startedAt } = item ?? {}
      if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || next.has(id) || typeof running !== 'boolean' || typeof workers !== 'boolean' || typeof waiting !== 'boolean' ||
          (startedAt != null && (!Number.isSafeInteger(startedAt) || startedAt <= 0))) throw new HttpError(400, 'Invalid activity entry')
      next.set(id, { running, workers, waiting, ...(startedAt != null && { startedAt }) })
    }
    const changed = new Set(source.active.keys())
    for (const [id, state] of next) {
      const old = source.active.get(id)
      if (old && old.running === state.running && old.workers === state.workers && old.waiting === state.waiting && old.startedAt === state.startedAt) changed.delete(id)
      else changed.add(id)
    }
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
    source.ready = true
    this.stale.delete(machine)
    source.seq = seq
    source.active = next
    source.ends = ends
    clearTimeout(source.expires)
    source.expires = setTimeout(() => this.forget(machine), LEASE_MS).unref()
    if (reset || changed.size) this.changed(machine, changed, reset)
    return { seq }
  }
}
