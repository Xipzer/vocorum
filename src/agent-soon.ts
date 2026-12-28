// After an hour without a word OpenCode has let go of a project's folder, and loads it again before the agent answers: three
// seconds, typed or spoken. So its machine is told at the first sign of a message, a key pressed in the box, a file
// for it, a hand on the microphone or on the button to talk (docs/thread-steps.md, "Soon"). It then only gets ready: it starts nothing, and shows nothing.
//
// It names the chat, never the person: that somebody types is told to people alone (writing.ts), and this says no more than
// that a message may come, to the one agent that would get it.

import { P, THREAD_TYPES } from './access.ts'
import type { Hub } from './hub.ts'

export const SOON_FEATURE = 'soon'
/** It keeps a folder for much longer than that. */
const AGAIN_MS = 5 * 60_000

export class AgentSoon {
  private told = new Map<string, number>()

  constructor(private readonly hub: Hub) {}

  /** Of who may write there, and may know that machine. */
  async write(userId: string, channelId: string): Promise<void> {
    const channel = await this.hub.access.viewable(userId, channelId)
    const now = performance.now()
    if (now - (this.told.get(channelId) ?? -Infinity) < AGAIN_MS) return
    if (!(await this.hub.access.can(userId, channelId, THREAD_TYPES.has(channel.type) ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES))) return
    const { machine } = await this.hub.inbox.machineIn(channelId)
    if (!machine || !(await this.hub.visibleMachines(userId)).has(machine.toLowerCase())) return
    if (!this.hub.queues.dispatch(machine, 'SOON', { thread: channelId }, SOON_FEATURE)) return
    for (const [id, at] of this.told) if (now - at >= AGAIN_MS) this.told.delete(id)
    this.told.set(channelId, now)
  }
}
