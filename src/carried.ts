// What a restart must not take from the screen. An update restarts the hub several times a day, and who works, sleeps, asks
// or is online is known from the connections it closes: each bot says it again as it comes back, 3 to 8 seconds later,
// and until then every dot went out. So a hub that stops in order leaves what it knew to the next
// one, which shows it as the last known. It is for drawing alone: nothing is allowed by it, a bot gets no word on it, and
// it is over for a machine as soon as its bot has said hello, and for all of them after HOLD_MS, so what died shows.
// A hub that crashed leaves nothing.

import fs from 'node:fs'
import path from 'node:path'
import type { Hub } from './hub.ts'
import { QUIET_MS } from './thread-activity.ts'
import { writeWhole } from './whole-file.ts'

/** How long a bot is awaited. What its agents do is judged by its last word (thread-activity.ts), restart or not. */
export const HOLD_MS = QUIET_MS
/** Older than this it was no restart. */
export const FRESH_MS = 2 * 60_000
// Read by the version that comes after an update: raised whenever a part's leave() gives something of another form.
const VERSION = 2

const parts = (hub: Hub) => ({ activity: hub.sessions.activity, queues: hub.queues, runs: hub.liveRuns, presence: hub.presence, sessions: hub.sessions, answers: hub.api.checkpoints })
type Parts = ReturnType<typeof parts>
type Left = { v: number; at: number; machines: string[] } & { [K in keyof Parts]: ReturnType<Parts[K]['leave']> }

export class Carried {
  private readonly held = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  constructor(private readonly hub: Hub, private readonly holdMs = HOLD_MS) {}

  private get file() { return path.join(this.hub.options.paths.root, 'carried.json') }

  /** Before the connections are closed: their end is not news. */
  leave() {
    try {
      const { activity, queues, runs, presence, sessions, answers } = parts(this.hub)
      const connected = this.hub.twin.connectedGatewayTokens()
      const machines = [...this.hub.botTokens].flatMap(([token, machine]) => (connected.has(token) || this.holds(machine) ? [machine.toLowerCase()] : []))
      const left: Left = { v: VERSION, at: Date.now(), machines, activity: activity.leave(), queues: queues.leave(), runs: runs.leave(), presence: presence.leave(), sessions: sessions.leave(), answers: answers.leave() }
      writeWhole(this.file, JSON.stringify(left), { made: true })
    } catch (error) {
      console.error('[carried] not left for the next hub:', error)
    }
  }

  /** Before the port opens: the first device to come back is shown it. */
  take() {
    let left: Left
    try {
      left = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Left
    } catch {
      return
    } finally {
      fs.rmSync(this.file, { force: true })
    }
    const age = Date.now() - left.at
    if (left.v !== VERSION || !(age >= 0 && age < FRESH_MS)) return
    try {
      for (const machine of left.machines) this.held.add(machine)
      const to = parts(this.hub)
      // In this order: the sessions are shown with what the others say.
      for (const part of ['activity', 'queues', 'runs', 'presence', 'sessions', 'answers'] as const) to[part].hold(left[part] as never)
    } catch (error) {
      console.error('[carried] could not be taken:', error)
    }
    this.timer = setTimeout(() => this.over(), this.holdMs)
    this.timer.unref()
  }

  /** This machine's bot was connected as the last hub stopped and is awaited still. */
  holds(machine: string) { return this.held.has(machine.toLowerCase()) }

  /** It said hello: from here on it is as it says. */
  spoke(machine: string) { this.held.delete(machine.toLowerCase()) }

  private over() {
    this.held.clear()
    const { queues, runs, presence, sessions } = parts(this.hub)
    queues.over()
    runs.over()
    presence.over()
    sessions.checkMachines()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
  }
}
