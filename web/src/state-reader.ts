import type { HubStateIn } from './api.ts'

type Checkpoint = { id: string; base?: string; reuse?: string[] }
type Reply = Partial<HubStateIn> & { checkpoint?: Checkpoint }

// The store separates message tails, presence and DMs, and applies events
// immediately. Only a pristine wire snapshot is a base for the next response.
export class StateReader {
  private saved?: { id: string; state: HubStateIn }
  private asked = 0
  private accepted = 0

  async read(resume: boolean, fetchState: (since: string) => Promise<Reply>): Promise<HubStateIn> {
    const request = ++this.asked
    const saved = resume ? this.saved : undefined
    const { checkpoint, ...reply } = await fetchState(saved?.id ?? 'v1')
    if (checkpoint?.base !== undefined) {
      const before = saved?.state
      if (!before || checkpoint.base !== saved.id || before.me.id !== reply.me?.id || before.bot.id !== reply.bot?.id ||
          before.device.id !== reply.device?.id || !Array.isArray(checkpoint.reuse) ||
          checkpoint.reuse.some(key => !Object.hasOwn(before, key) || Object.hasOwn(reply, key))) {
        if (saved) return this.read(false, fetchState)
        throw new Error('The hub could not refresh the channel list.')
      }
      // Only copy sections explicitly named in this response. A removed field
      // must not be inherited just because the previous account had it.
      for (const key of checkpoint.reuse) Object.assign(reply, { [key]: before[key as keyof HubStateIn] })
    }
    const state = reply as HubStateIn
    if (request > this.accepted) {
      this.accepted = request
      this.saved = checkpoint ? { id: checkpoint.id, state: structuredClone(state) } : undefined
    }
    return state
  }
}
