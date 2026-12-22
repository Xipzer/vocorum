// A message sent within seconds of the one before belongs to it: the photo after its words, the
// rest of a thought. The hub joins the two (docs/agent-queues.md): the agent reads the second after
// its current step, and the run the first began goes on. Only a send he gave no way of its own.
import type { Going } from './busy-contract.ts'

// Off until he turns it on: a quick "stop, not that" stops the agent today, and joined it does not.
const JOINS = 'send:join'
export const joinsSends = () => localStorage.getItem(JOINS) === '1'
export function setJoinsSends(on: boolean) {
  if (on) localStorage.setItem(JOINS, '1')
  else localStorage.removeItem(JOINS)
}

// When he last pressed Send in each chat. By this and not by when the message arrives: a photo
// pressed three seconds after the words can take half a minute to go up.
// Two clocks, the longer counts: one stops while the device sleeps, the other can be set back.
const pressed = new Map<string, { ran: number; wall: number }>()
/** He presses Send now. `free`: he gave this one no way of its own, in a chat where the hub can join it. */
export function pressSend(channelId: string, free: boolean): Going {
  const now = { ran: performance.now(), wall: Date.now() }, before = pressed.get(channelId)
  pressed.set(channelId, now)
  return free && joinsSends() ? { join: true, ...(before && { joinAfter: Math.round(Math.max(now.ran - before.ran, now.wall - before.wall)) }) } : {}
}
