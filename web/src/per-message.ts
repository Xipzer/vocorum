import type { Message } from './api.ts'

// What a message says about itself, worked out once. An open chat asks it of every loaded row each
// time one arrives or is edited; the store puts a new object in place of a changed message, so what
// was read from the old one holds for as long as that object is shown.
export function perMessage<T>(read: (m: Message) => T): (m: Message) => T {
  const known = new WeakMap<Message, { value: T }>()
  return (m) => {
    let entry = known.get(m)
    if (!entry) known.set(m, entry = { value: read(m) })
    return entry.value
  }
}

export const sentAt = perMessage((m) => new Date(m.timestamp).getTime())
/** What stands beside it as its time. */
export const writtenAt = (m: Message) => m.written ?? m.timestamp
