// A phone's pane that lies under another (App.tsx: the chat under the list, the list under a chat) is in its place and
// drawn, so the browser takes it for seen. What goes on in it by itself rests there: an agent's dots, a busy row's halo,
// the seconds a run has taken. It goes on as the pane comes back, the chat's already as a finger brings it.
import { coverPane } from './layers.ts'
import { navMoves, whenStill } from './nav-slide.ts'
import { paneAway } from './scroll-anchor.ts'
import { stillIn } from './still.ts'

const covers = new WeakMap<Element, () => void>()
let chat: Element | null = null
const asked = new Set<() => void>()
const rests = () => Boolean(chat?.isConnected)

function rest(pane: Element, on: boolean) {
  stillIn(pane, on)
  paneAway(pane, on)
  if (!pane.matches('section') || (chat === pane) === on) return
  if (on) chat = pane
  else if (chat === pane) chat = null
  for (const each of [...asked]) each()
}

/** Said by the app as a pane comes to lie under another, or is in front again. */
export function cover(pane: Element, on: boolean) {
  coverPane(pane, on)
  covers.get(pane)?.()
  covers.delete(pane)
  if (!on) return rest(pane, false)
  // Not before nothing moves: the slide that covers it still shows it, and has the frames to itself.
  let off = whenStill(() => rest(pane, true))
  const root = document.documentElement
  const moves = new MutationObserver(() => {
    if (!pane.isConnected) return covers.get(pane)?.()
    if (!navMoves()) return
    rest(pane, false)
    off()
    off = whenStill(() => rest(pane, true))
  })
  if (pane.matches('section')) moves.observe(root, { attributeFilter: ['data-stack'] })
  covers.set(pane, () => { off(); moves.disconnect() })
}

/** Runs `go` while the chat is not under a phone's list, and what `go` gave back as it comes to be. `again`: it is back,
 *  and what it shows is old. */
export function whileChatShows(go: () => () => void, again: () => void) {
  let stop = rests() ? undefined : go()
  const look = () => {
    if (rests()) { stop?.(); stop = undefined }
    else if (!stop) { stop = go(); again() }
  }
  asked.add(look)
  return () => { asked.delete(look); stop?.() }
}
