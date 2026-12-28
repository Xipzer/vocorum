// How much of a move is over when its first picture is drawn, read from the device itself: what comes or goes over the screen (a chat,
// a page, a sheet, a drawer) and the page's own work around its start. Numbers and the name of what moved only.
// One picture too late, so `ms` is a frame more than he saw: in Chromium what the stylesheet sets off (a sheet that rises), as it says
// so only once that was drawn, and in every engine what is set off within a frame (nav-slide.ts, a page that waited for another).

/** `at`: the page's clock as the move was set off. `ms`: how far on it was, by its own clock, when the page had drawn it for the first
 *  time. `took`: from his last touch or key to there (`press`, none after a while), until a frame began (`wait`), that frame's work
 *  (`draw`), and how long the whole move is (`whole`); of `press`, how far each Step was. */
export type FirstPicture = { k: 'move-start'; at: number; el: Element; ms: number; took: { press?: number; wait: number; draw: number; whole: number } & { [step in Step]?: number } }

// What of `press` went where, each counted from his touch: its click came, the app began to draw, the chat did, what was drawn
// stood in the page, and its first measure was taken (which styles and lays out all that is new).
export type Step = 'click' | 'app' | 'chat' | 'dom' | 'laid'
const steps = new Map<Step, number>()
/** Only the first since the last click counts. */
export function moveStep(name: Step) {
  if (name === 'click') steps.clear()
  if (!steps.has(name)) steps.set(name, performance.now())
}

const LAYERS = '.chat, .chat-ghost, .side-panel, .sheet, .settings-layer, .attach-sheet, .workspace-pop'
const PRESS_MS = 1500
const listeners = new Set<(r: FirstPicture) => void>()
export function onFirstPicture(fn: (r: FirstPicture) => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

let waits = false
// How often the page was put away or shown again. No frame comes meanwhile, and that is no slow start.
let turned = 0
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => turned++)
/** A move of `whole` ms was set off on `el`; `touched`: when he last pressed or typed. One for a frame: what goes with it is the same move. */
export function setsOff(el: Element, run: Animation, whole: number, touched: number) {
  if (!listeners.size || waits || document.hidden || !el.matches(LAYERS)) return
  waits = true
  const at = performance.now(), ago = at - touched, before = turned
  const way = ago < PRESS_MS ? [...steps].filter(([, then]) => then >= touched && then <= at).map(([name, then]) => [name, Math.round(then - touched)]) : []
  requestAnimationFrame(() => {
    const frame = performance.now(), drawn = new MessageChannel()
    if (turned !== before) return void (waits = false)
    drawn.port1.onmessage = () => {
      waits = false
      drawn.port1.close()
      const now = performance.now(), r = Math.round
      const told: FirstPicture = { k: 'move-start', at, el, ms: run.startTime === null ? 0 : Math.max(0, r(now - Number(run.startTime))), took: { ...(ago < PRESS_MS && { press: r(ago) }), ...Object.fromEntries(way), wait: r(frame - at), draw: r(now - frame), whole: r(whole) } }
      for (const fn of listeners) fn(told)
    }
    drawn.port2.postMessage(0)
  })
}
