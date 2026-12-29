// What he waits for right now: a chat that loads, and words on their way. On a weak line a photo that goes up while it still
// lies in the message box makes room for them (uploads.ts). A chat the app reads by itself, before he goes there
// (next-chats.ts), is none of these until he opens it.
const going = new Map<object, string | undefined>(), ahead = new Set<string>()
const listeners = new Set<() => void>()
let waited = false
export const waitedFor = () => waited
export function onWaitedFor(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const look = () => {
  const now = [...going.values()].some((chat) => chat === undefined || !ahead.has(chat))
  if (now === waited) return
  waited = now
  for (const l of listeners) l()
}
export function readsAhead(chat: string) { ahead.add(chat); look() }
export function readsForHim(chat: string) { if (ahead.delete(chat)) look() }
/** `chat`: the one that is read. */
export function waits<T>(work: Promise<T>, chat?: string): Promise<T> {
  const one = {}
  going.set(one, chat)
  look()
  const over = () => { going.delete(one); look() }
  void work.then(over, over)
  return work
}
