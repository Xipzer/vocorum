// An agent's button or menu, pressed. While it waits for a hub that is away it is dropped as soon as it is no
// longer his answer to what he sees: he left, or the message changed. Then he is told: he may take it as given.

import { api, ApiError, type Component } from './api.ts'
import { walk } from './mention-fold.ts'
import { store } from './store.ts'
import { calledOff } from './writes.ts'

const CHANGED = 'Your answer was not sent. The message changed first.'

export function pressControl(body: { channelId: string; messageId: string; customId: string } & Record<string, unknown>) {
  const from = location.hash
  // Null: not on the message. Undefined while the chat's messages are being read again: nothing is known to have changed.
  const control = () => {
    const message = store.data.messages[body.channelId]?.list.find((m) => m.id === body.messageId)
    let found: Component | null = null
    walk(message?.components, (c) => { if (c['custom_id'] === body.customId) found ??= c })
    return message && (found as Component | null)
  }
  const seen = control() ?? undefined, was = JSON.stringify(seen)
  return api.interaction(body, { seen, gone: () => {
    if (location.hash !== from) return 'Your answer was not sent. You left before the hub was back.'
    const now = control()
    if (seen && now !== undefined && JSON.stringify(now) !== was) return CHANGED
  } }).catch((error) => {
    // The hub says the same of a press that was tried before the message changed: there this control is gone, off or another.
    throw error instanceof ApiError && error.reason === 'no-such-component' ? calledOff(CHANGED) : error
  })
}
