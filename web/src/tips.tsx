// The one way a tip is shown (src/tips.ts has the rule and the list). Whether it shows is decided as its place comes up,
// and stays so until the place goes: nothing in it moves meanwhile, also not as he does what it says.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { HubState } from './api.ts'
import { TIPS_OFF, tipDue, type Tip as Id } from '../../src/tips.ts'
import { useFades } from './LineParts.tsx'
import { store } from './store.ts'

export const tipsOn = (state: HubState) => !state.tips?.[TIPS_OFF]

/** Whether the tip shows while `on`. Its showing is counted. Not during a walkthrough of Help (help/Walk.tsx), whose words are enough. */
export function useTip(id: Id, on = true): boolean {
  const [shown, setShown] = useState(false)
  useLayoutEffect(() => {
    const due = on && !('walk' in document.documentElement.dataset) && tipDue(store.data.state?.tips, id)
    setShown(due)
    if (due) store.countTip(id)
  }, [id, on])
  return on && shown
}

/** A tip over what is there: it comes and goes softly and takes no room. A screen reader has the words of the control itself. */
export function Tip({ id, on, className, children }: { id: Id; on: boolean; className: string; children: ReactNode }) {
  const el = useRef<HTMLSpanElement>(null)
  const shown = useTip(id, on)
  return useFades(shown, el) ? <span ref={el} className={`tip-line ${className}`} data-gone={!shown || undefined} aria-hidden="true">{children}</span> : null
}
