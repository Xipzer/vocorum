// The time as the hub has it. Everything the hub says of a time (when a message was written, when a code runs out, until when
// something is muted) is by its clock, and a device's own can be minutes or an hour off: a code that has just been made would
// have run out there, and what an agent asks for would never be shown. So a hub's time is held against this one, never against
// Date.now(). A device that is right has its own, unchanged.

let off = 0

/** Now, in ms, by the hub's clock. */
export const hubNow = () => Date.now() + off

/** An answer of the hub came: `said` is its Date header, `took` how long the question was on its way, in ms. */
export function heardHubTime(said: string | null, took: number, now = Date.now()) {
  const at = said ? Date.parse(said) : NaN
  if (Number.isNaN(at)) return
  // It was written in whole seconds, somewhere on that way: the hub's clock is ahead of this one by something between these.
  const least = at - now, most = least + 1000 + Math.max(0, took)
  const fits = (by: number) => by > least - CLOSE_MS && by < most + CLOSE_MS
  if (fits(0)) off = 0
  else if (!fits(off)) off = Math.round((least + most) / 2)
}
// Two clocks that are set by the network are never quite the same.
const CLOSE_MS = 4000
