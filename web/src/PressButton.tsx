import { useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react'
import type { IconName } from './icons.tsx'
import { Waits } from './WaitRing.tsx'

/** What a press asks of the hub: under way from the press until its promise ends, and no second time meanwhile.
    `failed`: it ended in `false` (what `useFeedback().run` gives for a refusal, whose reason that shows) or threw. */
export function usePressed() {
  const [is, setIs] = useState({ on: false, failed: false })
  const going = useRef(false), here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const press = async (act: () => unknown) => {
    if (going.current) return
    const answer = act()
    if (!(answer instanceof Promise)) return
    going.current = true
    setIs({ on: true, failed: false })
    let failed = true
    try { failed = (await answer) === false } finally {
      going.current = false
      if (here.current) setIs({ on: false, failed })
    }
  }
  return { ...is, press }
}

/** A button whose press goes to the hub: the ring runs in it until the answer, and a refusal ends in the cross. */
export function PressButton({ onPress, icon, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { onPress: () => unknown; icon?: IconName }) {
  const { on, failed, press } = usePressed()
  return <button type="button" {...rest} aria-disabled={on || undefined} onClick={() => void press(onPress)}><Waits icon={icon} on={on} failed={failed}>{children}</Waits></button>
}
