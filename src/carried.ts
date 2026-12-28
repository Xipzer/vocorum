// What a restart must not take from the screen. An update restarts the hub several times a day, and who works, sleeps, asks
// or is online is known from the connections it closes: each bot says it again as it comes back, 3 to 8 seconds later,
// and until then every dot went out. So a hub that stops in order leaves what it knew to the next
// one, which shows it as the last known. It is for drawing alone: nothing is allowed by it, a bot gets no word on it, and
// it is over for a machine as soon as its bot has said hello, and for all of them after HOLD_MS, so what died shows.
// A hub that crashed leaves nothing.
// More than drawn are the replies only one person sees (private-replies.ts): they are in the hub's memory and nowhere else,
// so they go on in the next hub for the time they had left. He may still press what is in them, and the bot answer.
// Their words are his alone: the file goes with the first thing a start does, also one that then fails, and a login's
// reply is never in it.

import fs from 'node:fs'
import path from 'node:path'
import type { HubPaths } from './config.ts'
import type { Hub } from './hub.ts'
import { QUIET_MS } from './thread-activity.ts'
import { removeWhole, writeWhole } from './whole-file.ts'

/** How long a bot is awaited. What its agents do is judged by its last word (thread-activity.ts), restart or not. */
export const HOLD_MS = QUIET_MS
/** Older than this it was no restart. */
export const FRESH_MS = 2 * 60_000
// Read by the version that comes after an update: raised whenever a part's leave() gives something of another form.
const VERSION = 3

const parts = (hub: Hub) => ({ activity: hub.sessions.activity, queues: hub.queues, runs: hub.liveRuns, presence: hub.presence, sessions: hub.sessions, answers: hub.api.checkpoints, replies: hub.twin.privateReplies })
type Parts = ReturnType<typeof parts>
export type Left = { v: number; at: number; machines: string[] } & { [K in keyof Parts]: ReturnType<NonNullable<Parts[K]>['leave']> }

const fileOf = (paths: Pick<HubPaths, 'root'>) => path.join(paths.root, 'carried.json')
/** What the last hub left. From here on it is off the disk, whatever becomes of this start. */
export function pickUp(paths: Pick<HubPaths, 'root'>): Left | null {
  try {
    return JSON.parse(fs.readFileSync(fileOf(paths), 'utf8')) as Left
  } catch {
    return null
  } finally {
    removeWhole(fileOf(paths))
  }
}

// A login's reply comes to hold a link or a code that lets in whoever reads it. It comes from its command or from a press: in
// what that brought, or on "Sign in" under any message, and nothing tells that press from others. So only what another
// command brought is left.
const LOGIN = 'login'
const withoutLogins = (replies: Left['replies']) => replies.filter(({ message }) => {
  const { name } = message.interaction_metadata as { name?: string }
  return name !== undefined && name !== LOGIN
})

export class Carried {
  private readonly held = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private left: Left | null = null
  constructor(private readonly hub: Hub, private readonly holdMs = HOLD_MS) {}

  /** Before the connections are closed: their end is not news. */
  leave() {
    try {
      const { activity, queues, runs, presence, sessions, answers } = parts(this.hub)
      const connected = this.hub.twin.connectedGatewayTokens()
      const machines = [...this.hub.botTokens].flatMap(([token, machine]) => (connected.has(token) || this.holds(machine) ? [machine.toLowerCase()] : []))
      this.write({ v: VERSION, at: Date.now(), machines, activity: activity.leave(), queues: queues.leave(), runs: runs.leave(), presence: presence.leave(), sessions: sessions.leave(), answers: answers.leave(), replies: [] })
    } catch (error) {
      console.error('[carried] not left for the next hub:', error)
    }
  }

  /** Once the last requests are answered: what the bot or he did to a reply in one of those counts. */
  leaveReplies() {
    const replies = withoutLogins(this.hub.twin.privateReplies?.leave() ?? [])
    if (!this.left || !replies.length) return
    try {
      this.write({ ...this.left, replies })
    } catch (error) {
      console.error('[carried] not left for the next hub:', error)
    }
  }

  private write(left: Left) {
    writeWhole(fileOf(this.hub.options.paths), JSON.stringify(left), { made: true })
    this.left = left
  }

  /** Before the port opens: the first device to come back is shown it. */
  take(left: Left | null) {
    if (!left) return
    const age = Date.now() - left.at
    if (left.v !== VERSION || !(age >= 0 && age < FRESH_MS)) return
    try {
      for (const machine of left.machines) this.held.add(machine)
      const to = parts(this.hub)
      // In this order: the sessions are shown with what the others say.
      for (const part of ['activity', 'queues', 'runs', 'presence', 'sessions', 'answers', 'replies'] as const) to[part]?.hold(left[part] as never)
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
