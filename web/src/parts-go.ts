// Something gets taller or shorter, and all of it is laid out at once. What he sees then goes from where it stood to where it
// stands, by `transform` alone, which the browser does by itself also while the page is busy. One whose foot has another way
// than its top is cut at its foot, and all that is in it goes with its top, the ground it is drawn on too.
// For the rows of a chat (rows-go.ts), what stands over its message box (foot-grows.ts) and the cards that open in it (unfold.ts).
import { FREE } from './motion.ts'

/** `by`: how far off its place its top starts; `opens`: how much of its foot is still covered then, or less than none where it
 *  was taller. `seen`: how far it is to be seen, what comes only once others have gone from there. `stays`: what it draws itself is at
 *  its foot, and goes with that. */
export type Move = { el: Element; by: number; opens: number; seen?: number | undefined; stays?: boolean }

/** How far from its place a thing that goes so is drawn now. As it is drawn, which is what it is measured by: in WebKit its clock
 *  is ahead of that, most as it ends. */
export const drawnAt = (el: Element) => new DOMMatrix(getComputedStyle(el).transform).m42

/** Placed against a frame further up (the face, the toolbar, a thread's spine), not in line with what stands beside it. */
export const placed = (e: Element) => getComputedStyle(e).position === 'absolute'
// What is moved by transform becomes the frame of all that is placed in it: the face, whose frame is its row, jumped into
// the words for as long as its line moved. So a piece goes as one only if all that is placed in it has its frame in it too.
const holds = (e: Element) => getComputedStyle(e).position !== 'static' || [...e.querySelectorAll<HTMLElement>('*')].every((c) => !c.offsetParent || e.contains(c.offsetParent) || !placed(c))
export const whole = (e: Element): Element[] => holds(e) ? [e] : [...e.children].flatMap(whole)
/** Whether all he sees of it is of parts that can be moved in it: words by themselves cannot, nor what stands in line with them. */
export const parted = (el: Element): boolean => [...el.childNodes].every((n) => n instanceof Text ? !n.data.trim() : !(n instanceof Element) || (!/^(inline|contents)$/.test(getComputedStyle(n).display) && (whole(n)[0] === n || parted(n))))

export const unseen = (colour: string) => /^(transparent|rgba\(.*, 0\))$/.test(colour)
/** It is drawn on a ground of its own, not on what is behind it. */
export function grounded(el: Element) {
  const { backgroundColor, backgroundImage, boxShadow } = getComputedStyle(el)
  return !unseen(backgroundColor) || backgroundImage !== 'none' || boxShadow !== 'none'
}
const PAINT = ['backgroundImage', 'backgroundPosition', 'backgroundRepeat', 'backgroundSize', 'backgroundOrigin', 'backgroundClip'] as const
/** The ground of `el`, for another piece to be drawn on. `layers`: it is drawn by these of its own (::after), the lowest first. */
export function paintOf(el: Element, layers?: string[]) {
  const [its, ...above] = (layers ?? [undefined]).map((of) => getComputedStyle(el, of))
  return { backgroundColor: its!.backgroundColor, ...Object.fromEntries(PAINT.map((name) => [name, [...above, its!].map((one) => one[name]).join()])) }
}
// Further than any corner is round.
const PAST = 32
/** The ground and the rules it is drawn in, as a piece of their own (05-messages.css) that goes with its top, `by` off its place at
 *  first, while its foot stays where it is: `frame` is cut there, and has what is drawn along the cut. Undefined: it has none, or a
 *  rule at its foot alone, which is right where it is. `layers`: as in paintOf. */
export function groundOf(el: HTMLElement, by: number, layers?: string[]) {
  const its = getComputedStyle(el, layers?.[0]), { borderRadius, borderWidth, borderStyle, borderColor, borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth, boxShadow } = its
  if (!layers && !grounded(el) && [borderTopWidth, borderRightWidth, borderLeftWidth].every((width) => width === '0px')) return undefined
  const [frame, moves, edge] = ['i', 'i', 'i'].map((name) => document.createElement(name)) as [HTMLElement, HTMLElement, HTMLElement], over = Math.max(0, -by) + PAST
  frame.className = 'moving-ground'
  frame.append(moves, edge)
  Object.assign(frame.style, { borderRadius, inset: `calc(-${over}px - ${borderTopWidth}) -${borderRightWidth} -${borderBottomWidth} -${borderLeftWidth}` })
  for (const piece of [moves, edge]) Object.assign(piece.style, { borderRadius, borderWidth, borderStyle, borderColor, boxShadow })
  // Along the cut only its rule and its corners: any higher, its sides stood over the top of a low one.
  edge.style.clipPath = `inset(calc(100% - ${Math.max(2, ...[its.borderBottomLeftRadius, its.borderBottomRightRadius, borderBottomWidth].map(parseFloat))}px) 0 0)`
  Object.assign(moves.style, { ...paintOf(el, layers), inset: `${over}px 0 -${over}px` })
  return { frame, moves }
}

type Cut = { el: HTMLElement; opens: number; parts: Element[]; ground: ReturnType<typeof groundOf>; drawn: string[] }
const cutOf = (el: HTMLElement, opens: number, stays = false): Cut =>
  ({ el, opens, ground: stays ? undefined : groundOf(el, opens), parts: [...el.children].flatMap(whole), drawn: stays ? [] : ['::before', '::after'].filter((of) => getComputedStyle(el, of).content !== 'none') })

/** Sends them all on their way by one clock, to be begun (motion.ts). `ends`: takes off what was put on for it. Undefined: all of them
 *  are there. */
export function sendOff(moves: Move[], clock: KeyframeAnimationOptions): { runs: Animation[]; ends: () => void } | undefined {
  const ways = new Map<Element, number>(), way = (el: Element, by: number) => ways.set(el, (ways.get(el) ?? 0) + by), cuts: Cut[] = []
  // All of it is read before anything is put on.
  for (const { el, by, opens, stays } of moves) {
    const cut = Math.abs(opens) >= 0.5 && parted(el) && cutOf(el as HTMLElement, opens, stays)
    way(el, cut ? by - opens : by)
    if (!cut) continue
    for (const part of cut.parts) way(part, opens)
    cuts.push(cut)
  }
  const runs: Animation[] = []
  const go = (el: Element, by: number, more?: KeyframeAnimationOptions) => runs.push(el.animate([{ transform: `translateY(${by}px)` }, { transform: 'translateY(0)' }], { ...clock, ...more }))
  for (const [el, by] of ways) if (Math.abs(by) >= 0.5) go(el, by)
  if (!runs.length) return undefined
  for (const { el, opens, ground, drawn } of cuts) {
    el.dataset['cut'] = ground ? 'ground' : ''
    if (ground) {
      el.append(ground.frame)
      go(ground.moves, opens)
    }
    for (const pseudoElement of drawn) go(el, opens, { pseudoElement })
  }
  for (const { el, seen } of moves) if (seen !== undefined) runs.push(el.animate([{ opacity: seen }, { opacity: seen, offset: FREE }, {}], clock))
  return { runs, ends: () => {
    for (const { el, ground } of cuts) {
      delete el.dataset['cut']
      ground?.frame.remove()
    }
  } }
}
