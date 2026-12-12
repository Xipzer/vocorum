// The compact execution feed. A producer renews the whole active set, not the
// history of every thread it has ever worked on. Only transitions notify readers.
import { randomUUID } from 'node:crypto'
import { HttpError } from './auth.ts'

export const ACTIVITY_FEATURE = 'activity-v1'
export const LEASE_MS = 35_000 // a report every 10 s, allowing two missed renewals
export type Execution = { running: boolean; workers: boolean; waiting: boolean; startedAt?: number }
type Source = { epoch: string; seq: number; active: Map<string, Execution>; ready: boolean; expires?: NodeJS.Timeout }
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
      this.sources.set(machine, { epoch, seq: -1, active: new Map(), ready: false, expires })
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
    const reset = !source.ready
    source.ready = true
    this.stale.delete(machine)
    source.seq = seq
    source.active = next
    clearTimeout(source.expires)
    source.expires = setTimeout(() => this.forget(machine), LEASE_MS).unref()
    if (reset || changed.size) this.changed(machine, changed, reset)
    return { seq }
  }
}
