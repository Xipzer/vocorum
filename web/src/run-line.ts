// Does "Studio is working · 2m 14s" ever go, or begin again, while its run goes on? A fault of this kind shows once in
// days, on a run nobody watches, so the line watches itself: each time one of these happens the owner's own record
// (telemetry.ts) gets one event, and nothing while all is well.
//   back   it was gone and came again within one run: `ms` it was away.
//   again  its time fell within one run: `ms` by how much.
//   next   it went straight from one run into another, whose time began anew: `ms` by how much it fell.
// `c`: the seconds it had said until then.

export const LINE_FAULTS = ['back', 'again', 'next'] as const
export type LineFault = { s: (typeof LINE_FAULTS)[number]; ms: number; c: number }

// A run no clock came for has no name to know it by: come back within this, it is taken for the same one.
const NAMELESS_MS = 120_000
// What a time may fall by as the hub's clock is sampled again.
const SLACK_MS = 3000

type Seen = { run: number | null; elapsed: number; at: number; gone: boolean }

const listeners = new Set<(fault: LineFault) => void>()
export function onLineFault(fn: (fault: LineFault) => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** One open chat's line. `run`: when its run began, by the hub (null: not said). Times in ms. */
export class RunLine {
  private seen: Seen | null = null

  says(run: number | null, elapsed: number, now = performance.now()) {
    const was = this.seen
    this.seen = { run, elapsed, at: now, gone: false }
    if (!was) return
    const named = was.run !== null && run !== null, same = was.run === run || !named
    const fell = was.elapsed - elapsed
    if (was.gone) {
      if (same && (named || now - was.at <= NAMELESS_MS)) this.tell('back', now - was.at, was)
    } else if (fell > SLACK_MS) this.tell(same ? 'again' : 'next', fell, was)
  }
  goes(now = performance.now()) {
    if (this.seen) this.seen = { ...this.seen, at: now, gone: true }
  }
  private tell(s: LineFault['s'], ms: number, was: Seen) {
    const fault = { s, ms: Math.round(Math.min(ms, 3.6e6)), c: Math.round(was.elapsed / 1000) }
    for (const fn of listeners) fn(fault)
  }
}
