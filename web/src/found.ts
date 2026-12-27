// A jump to a message (a search result, a link, an answer's quote) opens what is folded in it: a relayed
// prompt's text, a long code block, a voice note's words. The words he came for can be in there.
import { createContext, useContext, useLayoutEffect, useState } from 'react'

/** Within a message's row: which jump last came to it, a new number each time. 0: none, but its line was open as he left the chat. */
export const Found = createContext<number | undefined>(undefined)

/** What such a fold looks like while it is closed. */
export const FOLDED = ':is(.relay-toggle, .codeblock-fold, .message-body > .steps > button)[aria-expanded="false"], .voice-words:not([open])'

/** A fold's open state: his own, and opened by each jump to its message. */
export function useFold(first: boolean) {
  const found = useContext(Found)
  const [open, setOpen] = useState(first || Boolean(found))
  useLayoutEffect(() => { if (found) setOpen(true) }, [found])
  return [open, setOpen] as const
}
