// A window can miss a frame without losing its socket (for example between
// a native shell and its page). Recover from the same authorised checkpoint
// as a reconnect. Only compare numbers within a single HELLO.
export function eventSequence(resync: () => void) {
  let first: number | undefined, last: number | undefined
  const accept = ({ t, s }: { t: string; s?: number }) => {
    if (t === 'HELLO') {
      // A native page joining an already-open socket gets a synthetic hello
      // with no number, then joins the stream at its current position.
      first = last = s
      return true
    }
    if (s === undefined) return true // previous hubs and out-of-band control
    if (last !== undefined && s <= last) return false
    const gap = last !== undefined && s !== last + 1
    last = s
    if (gap) first = s
    first ??= s
    if (gap) resync()
    return true
  }
  /** Whether all that the hub said after its number `since` was heard here. */
  accept.whole = (since: number) => first !== undefined && first <= since + 1
  accept.last = () => last ?? 0
  return accept
}
