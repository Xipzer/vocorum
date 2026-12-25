// What marks a change he is there to see: a message that waits for him, a new step, a waiting message
// taken up (motion index, ideas 1, 2 and 4). Each plays once and nothing
// waits for it: never for what a chat opens with, never while the window is hidden, and not at all with
// motion reduced. They move by transform and opacity, at the app's own speeds.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { followed } from './follow.ts'
import { motionAt, reducedMotion } from './motion.ts'

const unseen = () => reducedMotion() || document.hidden
const comesUp = (el: Element, px: number) => {
  const { ms, ease } = motionAt(el, '--move', '--ease-out')
  el.animate([{ transform: `translateY(${px}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: ms, easing: ease })
}

// The message lists that have drawn what they opened with: what comes after is new to him.
const open = new WeakSet<Element>()
export const listOpened = (list: Element) => void open.add(list)
const listOf = (el: Element) => {
  const list = el.closest('.messages')
  return list && open.has(list) ? list : null
}

/** One light over a row, in the colour of what waits for him, behind its words. */
function light(row: HTMLElement) {
  if (unseen()) return
  const layer = document.createElement('i')
  layer.className = 'needs-light'
  layer.setAttribute('aria-hidden', 'true')
  layer.onanimationend = layer.onanimationcancel = () => layer.remove()
  row.append(layer)
}

const lit = new Set<string>()
/** A message that starts to wait for him comes up, if it is new, and is lit once. */
export function useNeedsLight(id: string, needs: boolean) {
  const drawn = useRef(false)
  useLayoutEffect(() => {
    const fresh = !drawn.current
    drawn.current = true
    if (!needs || lit.has(id)) return
    lit.add(id)
    const row = document.getElementById(`m-${id}`)
    if (!row || !listOf(row) || unseen()) return
    if (fresh) comesUp(row, 8)
    light(row)
  }, [id, needs])
}

/** Its row in the list is lit with it: the same event in the same colour. `waiting` is undefined while nothing is known of
 *  its agent, as at a start: what the first answer says was so before he came. */
export function useRowLight(row: RefObject<HTMLElement | null>, waiting: boolean | undefined) {
  const was = useRef(waiting)
  useEffect(() => {
    if (waiting && was.current === false && row.current) light(row.current)
    was.current = waiting
  }, [row, waiting])
}

// A chat's newest step and when it came. The step lines and the live tools show the same step in turn.
const steps = new WeakMap<Element, { key: string; at: number }>()
/** The newest step comes up, if he is at the end of the chat. Steps that come faster than that just stand there, and one
 *  that is `listed` under those before it: the chat goes up by it. */
export function useStepArrives(box: RefObject<HTMLElement | null>, key: string | undefined, listed = false) {
  useLayoutEffect(() => {
    const rows = box.current?.querySelectorAll<HTMLElement>('.step-line'), row = rows?.[rows.length - 1], pane = row?.closest('.messages')
    const last = pane && steps.get(pane)
    if (!row || !pane || !key || key === last?.key) return
    const at = performance.now()
    steps.set(pane, { key, at })
    const { ms } = motionAt(row, '--move', '--ease-out')
    if (listed || !listOf(row) || !followed(pane) || unseen() || (last && at - last.at < ms)) return
    comesUp(row, 6)
  }, [box, key, listed])
}

/** A waiting message that was taken up goes from the line over the message box, where it waited, to its
 *  place at the end of the chat. */
export function comesFromQueue(pane: HTMLElement, id: string) {
  const row = pane.querySelector<HTMLElement>(`#m-${CSS.escape(id)}`), line = pane.closest('.chat')?.querySelector('.status-line')
  if (!row || !line || !listOf(row) || !followed(pane) || unseen()) return
  const { ms, ease } = motionAt(row, '--move', '--ease-out'), way = line.getBoundingClientRect().top - row.getBoundingClientRect().top
  row.animate([{ transform: `translateY(${way}px)`, opacity: 0.35 }, { transform: 'none', opacity: 1 }], { duration: ms, easing: ease })
}
