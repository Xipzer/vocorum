// "Give to my agent…" in a thread's menu (R199): he points one of his agents at this thread and says what for. The card is
// Ask agent's (AskAgent.tsx); what goes out is a message like any other, with the thread named in it.

import type { Channel, Message } from './api.ts'
import { askSheet, hasAgent } from './AskAgent.tsx'
import { agentless } from './ConnectComputer.tsx'
import { isGuest } from './guests/frames.ts'
import { inputOwner } from './input-owner.ts'
import type { SheetAction, SheetAt, SheetSpec } from './Sheet.tsx'
import { store } from './store.ts'
import { recentVisits } from './Switcher.tsx'

// The threads he wrote in, the last first: heard while the app is open, from whichever device he wrote.
const key = () => { const state = store.data.state; return state ? `wrote-in:${inputOwner(state)}` : null }
function wroteIn(): string[] {
  const at = key()
  if (!at) return []
  try { const kept: unknown = JSON.parse(localStorage.getItem(at) ?? '[]'); return Array.isArray(kept) ? kept.filter((id) => typeof id === 'string') : [] } catch { return [] }
}
store.onEvent((type, d: Message) => {
  if (type !== 'MESSAGE_CREATE' || !d || d.author?.id !== store.data.state?.me.id) return
  const thread = store.data.state?.threads.find((t) => t.id === d.channel_id)
  if (!thread || !hasAgent(thread)) return
  const at = key(), was = wroteIn()
  if (!at || was[0] === d.channel_id) return
  try { localStorage.setItem(at, JSON.stringify([d.channel_id, ...was.filter((id) => id !== d.channel_id)].slice(0, 10))) } catch { /* The one he visited last is offered then. */ }
})

export const GIVE = 'Give to my agent…'
export const giveAction = (thread: Channel, at: SheetAt, open: (spec: SheetSpec) => void): SheetAction[] =>
  !hasAgent(thread) || isGuest(store.data.state) || agentless(store.data) ? [] : [{
    label: GIVE, icon: 'robot', leads: true,
    run: () => open(askSheet({ about: thread.id, threads: [...wroteIn(), ...recentVisits()], text: '' }, at)),
  }]
