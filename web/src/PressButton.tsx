import { useEffect, useRef, useState, type ButtonHTMLAttributes, type MouseEvent } from 'react'
import type { IconName } from './icons.tsx'
import { Waits } from './WaitRing.tsx'

/** What a press asks of the hub: under way from the press until its promise ends, and no second time meanwhile.
    `failed`: it ended in `false` (what `useFeedback().run` gives for a refusal, whose reason that shows) or threw. One
    that ended in null was called off by himself: neither done nor failed. */
export function usePressed() {
  const [is, setIs] = useState<{ on: boolean; failed: boolean | null }>({ on: false, failed: false })
  const going = useRef(false), here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const press = async (act: () => unknown) => {
    if (going.current) return
    const answer = act()
    if (!(answer instanceof Promise)) return
    going.current = true
    setIs({ on: true, failed: false })
    let failed: boolean | null = true
    try { const said: unknown = await answer; failed = said === null ? null : said === false } finally {
      going.current = false
      if (here.current) setIs({ on: false, failed })
    }
  }
  return { ...is, press }
}

/** A button whose press goes to the hub: the ring runs in it until the answer, and a refusal ends in the cross.
    `busy`: something is under way here, by this button or by one beside it, which is off meanwhile. */
export function PressButton({ onPress, icon, busy, stray, disabled, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { onPress: () => unknown; icon?: IconName; busy?: boolean; /** A press that is none of this button's. */ stray?: (e: MouseEvent) => boolean }) {
  const { on, failed, press } = usePressed()
  return <button type="button" {...rest} disabled={!on && (disabled || busy)} aria-disabled={on || undefined} onClick={(e) => { if (!stray?.(e)) void press(onPress) }}><Waits icon={icon} on={on} failed={failed}>{children}</Waits></button>
}
