import { setTimeout as pause } from 'node:timers/promises'

// Node lets in one new connection per turn of its loop, each with a little work of its own.
const GATHER_MS = 15
// A build that never ends would else shut this person out until the hub restarts: every later read waits for it.
const STUCK_MS = 15_000

// Reads that ask for the same thing at the same moment share one build (all of a person's devices
// come back together when the hub restarts). At most one runs for a key and one waits. A caller
// joins the one that waits, never the one that runs: what it gets was begun after it asked, so it
// holds what the caller wrote just before. Nothing is kept once it is handed out.
// A build can hold the thread from its first line to its last, and no other request is even read
// meanwhile. So each one waits a moment before it begins: those already at the door come along.
export class SharedReads<T> {
  constructor(private readonly stuckMs = STUCK_MS) {}

  private lanes = new Map<string, { running?: Promise<T>; next?: Promise<T> }>()

  read(key: string, build: () => Promise<T>): Promise<T> {
    let lane = this.lanes.get(key)
    if (!lane) this.lanes.set(key, lane = {})
    return (lane.next ??= this.begin(key, lane, build))
  }

  private async begin(key: string, lane: { running?: Promise<T>; next?: Promise<T> }, build: () => Promise<T>) {
    if (lane.running) await Promise.race([lane.running.catch(() => {}), pause(this.stuckMs, undefined, { ref: false })])
    await pause(GATHER_MS)
    lane.running = lane.next
    lane.next = undefined
    try {
      return await build()
    } finally {
      if (!lane.next) this.lanes.delete(key)
    }
  }
}
