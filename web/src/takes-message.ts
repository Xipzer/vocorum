// Whether a chat takes a message from him, and if not, why, in few words. All that writes to a chat asks here (its box,
// Reply, Mention, a swipe, a key, the places to send to, the Workspace), so none of it stands there and does nothing.

import type { Channel } from './api.ts'
import { canSend } from './perms.ts'
import { machineName, store } from './store.ts'
import { inSentence } from './direction.ts'

export type Closed = { by: 'note' | 'locked' | 'rights' | 'output'; words: string }

/** Why the hub would refuse his message in this chat, or null. An archived thread takes one, and opens again. */
export function refusesMessage(channel: Channel): Closed | null {
  // What the hub says of an agent's direct messages, with the machine named as everywhere else.
  if (channel.note) return { by: 'note', words: channel.machine ? channel.note.replace(channel.machine, machineName(channel.machine)) : channel.note }
  const friend = store.data.friends?.find((f) => f.channel_id === channel.id)
  if (friend && friend.state !== 'on') return { by: 'note', words: friend.state === 'off' ? `You disconnected from ${inSentence(friend.name)}.` : `${inSentence(friend.name)} disconnected.` }
  if (canSend(channel)) return null
  return channel.thread_metadata?.locked ? { by: 'locked', words: 'This thread is locked' } : { by: 'rights', words: 'You can’t send messages here' }
}

/** Why this chat has no message box, or null. He can still forward to an output feed. */
export const noMessageBox = (channel: Channel): Closed | null =>
  refusesMessage(channel) ?? (store.isOutput(channel) ? { by: 'output', words: 'Output only' } : null)
