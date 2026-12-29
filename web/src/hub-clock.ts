// The time as the hub has it. Everything the hub says of a time (when a message was written, when a code runs out, until when
// something is muted) is by its clock, and a device's own can be minutes or an hour off: a code that has just been made would
// have run out there, and what an agent asks for would never be shown. So a hub's time is held against this one, never against
// Date.now(). A device that is right has its own, unchanged.

// It is kept for a start without the hub: by its own clock then, a slow device put what he writes before what waits already.
const KEPT = 'hub-clock'
let off = 0
try { off = Number(localStorage.getItem(KEPT)) || 0 } catch { /* no storage here: known from the first answer on */ }

/** Now, in ms, by the hub's clock. */
export const hubNow = () => Date.now() + off

/** An answer of the hub came: `said` is its Date header, `took` how long the question was on its way, in ms. */
export function heardHubTime(said: string | null, took: number, now = Date.now()) {
  const at = said ? Date.parse(said) : NaN
  if (Number.isNaN(at)) return
  // It was written in whole seconds, somewhere on that way: the hub's clock is ahead of this one by something between these.
  const least = at - now, most = least + 1000 + Math.max(0, took)
  const fits = (by: number) => by > least - CLOSE_MS && by < most + CLOSE_MS
  const by = fits(0) ? 0 : fits(off) ? off : Math.round((least + most) / 2)
  if (by === off) return
  off = by
  try { if (off) localStorage.setItem(KEPT, String(off)); else localStorage.removeItem(KEPT) } catch { /* until this page goes */ }
}
// Two clocks that are set by the network are never quite the same.
const CLOSE_MS = 4000
