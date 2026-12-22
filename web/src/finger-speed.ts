/** A finger's speed along one way (px per ms), for every drag that asks as it ends whether it was
 *  thrown: read from the events' own times over the last 60 ms, never one move against the one
 *  before it. That last pair says little: moves come in bursts with the same whole ms on them, and a
 *  finger rolls as it leaves the glass, so its last move is next to nothing; read by it, a flick on a
 *  sheet was a standstill and the sheet stayed. 0 once the finger has rested 100 ms. */
export function fingerSpeed() {
  let points: Array<{ at: number; t: number }> = []
  return {
    start(at: number, t: number) { points = [{ at, t }] },
    add(at: number, t: number) {
      points.push({ at, t })
      // Keep one move at least 60 ms back: dropping the oldest whenever it is over 60 ms old
      // left, after a pause in the events, two moves a few ms apart, and a let-go far faster than
      // the finger (on his iPhone the chat then left at twice the finger's speed, 40b).
      while (points.length > 2 && t - points[1]!.t >= 60) points.shift()
    },
    at(t: number) {
      const [first, next] = points, last = points.at(-1)
      if (!first || !next || !last || t - last.t > 100) return 0
      // A finger at rest sends no moves. Counted in, its rest made the flick that followed slow.
      const from = next.t - first.t > 32 && last.t - next.t >= 16 ? next : first
      return last.t > from.t ? (last.at - from.at) / (last.t - from.t) : 0
    },
  }
}
