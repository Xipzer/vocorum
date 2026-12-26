// What he waits for right now: a chat that loads, and words on their way. On a weak line a photo that goes up while it still
// lies in the message box makes room for them (uploads.ts).
let going = 0
const listeners = new Set<() => void>()
export const waitedFor = () => going > 0
export function onWaitedFor(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const count = (by: number) => {
  const was = going
  going += by
  if (!was || !going) for (const l of listeners) l()
}
export function waits<T>(work: Promise<T>): Promise<T> {
  count(1)
  const over = () => count(-1)
  void work.then(over, over)
  return work
}
