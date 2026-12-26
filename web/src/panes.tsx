// What floats over a phone's chat, or over its list, lives in that: it goes where the pane goes, also under a finger, lies under
// what comes over it, and is in the still copies of a chat too (chat-stack.ts). No code moves it along, so no way to slide a
// pane can forget it. Hung on the window it stood still over the list while the chat slid from under it, and was then cut.

import { useInsertionEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'

type Panes = { chat?: HTMLElement | null; list?: HTMLElement | null }
const now = (): Panes => ({ chat: document.querySelector<HTMLElement>('.app > .chat'), list: document.querySelector<HTMLElement>('.app > .sidebar') })

/** The chat, or the page in its place, and the list, as they are: another chat is another element, and has what lives in it in
 *  the frame it is first drawn in. */
export function usePanes(on = true): Panes {
  const [panes, setPanes] = useState<Panes>({})
  useLayoutEffect(() => {
    const app = document.querySelector('.app')
    if (!on || !app) return
    const look = () => setPanes((was) => { const is = now(); return was.chat === is.chat && was.list === is.list ? was : is })
    look()
    const watch = new MutationObserver(() => flushSync(look))
    watch.observe(app, { childList: true })
    return () => watch.disconnect()
  }, [on])
  return on ? panes : {}
}

// How many hang under the chat's header. The root says it, before any layout is measured, and a still copy of a chat takes it along.
let docks = 0
const dock = (by: 1 | -1) => {
  docks += by
  if (docks) document.documentElement.dataset['docks'] = String(docks)
  else delete document.documentElement.dataset['docks']
}

/** Under the header of the chat, which leaves it its room from the chat's first layout on (`data-docks`: voice-room.css, terminal.css). */
export function UnderHeader({ children }: { children: ReactNode }) {
  const { chat } = usePanes()
  useInsertionEffect(() => { dock(1); return () => dock(-1) }, [])
  return chat && createPortal(children, chat)
}
