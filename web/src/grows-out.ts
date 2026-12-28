// A panel that grows out of what opened it, and goes back into that (what waits, out of its count): its shape opens to its whole
// size, and nothing in it moves. An edge drawn further out bit by bit (`clip-path`) is drawn by the page: on a busy phone it stood
// where it was, and was then there at once. So the shape is four windows, one in the other, each of the panel's size and corners.
// They go by `translate`, which the browser does by itself, and each gives the shape one of its corners; the panel, in the
// innermost, goes as far against them all.
import { begin, stillToGo, type Clock } from './motion.ts'

/** The shape it grows from, by how far that is inside the panel's edges. They have one foot. */
export type Shape = { left: number; top: number; right: number }

export class GrowsOut {
  private runs: Animation[] = []
  // From how far open to how far, 0 to 1, it is on its way, or was.
  private from = 0
  private to = 0

  /** `lift`: what holds its shade, and then the windows (send-way.css). */
  constructor(private lift: HTMLElement) {}

  /** Opens it from `shape`, or has it go back there, from where it is by now. Resolves as it is there, and not at all once it has
   *  turned round. */
  go(open: boolean, { left, top, right }: Shape, { ms, ease }: Clock): Promise<unknown> {
    const [run] = this.runs, { left: rest, now } = run ? stillToGo(run) : { left: 0, now: null }
    const from = this.to - (this.to - this.from) * rest, to = Number(open)
    this.stop()
    Object.assign(this, { from, to })
    const clock = { duration: ms * Math.abs(to - from), easing: ease, fill: open ? 'backwards' as const : 'both' as const }
    if (!clock.duration) return Promise.resolve()
    const { lift } = this, { offsetWidth: width, offsetHeight: height } = lift
    lift.toggleAttribute('data-going', true)
    const [shade, ...windows] = lift.querySelectorAll<HTMLElement>('.wait-shadow, .wait-cut'), rim = windows.at(-1)!, panel = rim.firstElementChild!
    const goes = (el: Element, frame: (off: number) => Keyframe, pseudoElement?: string) => this.runs.push(el.animate([frame(1 - from), frame(1 - to)], { ...clock, ...(pseudoElement && { pseudoElement }) }))
    const moves = (el: Element, x: number, y: number, part?: string) => { if (x || y) goes(el, (off) => ({ translate: `${x * off}px ${y * off}px` }), part) }
    // Each stands in the one before it, and has gone with that already.
    const corners: Array<readonly [x: number, y: number]> = [[left, top], [-right, top], [left, 0], [-right, 0], [0, 0]]
    for (const [i, el] of [...windows, panel].entries()) {
      const [x, y] = corners[i]!, [ledX, ledY] = corners[i - 1] ?? [0, 0]
      moves(el, x - ledX, y - ledY)
    }
    // The rule along its edges, corner by corner as well. (The fourth stands in the innermost window.)
    moves(panel, left, top, '::before')
    moves(panel, left, 0, '::after')
    moves(rim, 0, top, '::before')
    goes(shade!, (off) => ({ translate: `${left * off}px ${top * off}px`, scale: `${1 - (left + right) / width * off} ${1 - top / height * off}` }))
    begin(this.runs, now)
    return Promise.all(this.runs.map((one) => one.finished)).then(() => { if (open) this.stop() }, () => new Promise(() => {}))
  }
  stop() {
    for (const run of this.runs) run.cancel()
    this.runs = []
    this.lift.removeAttribute('data-going')
  }
}
