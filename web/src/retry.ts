// The one clock of a retry: while `waiting`, it counts the seconds to the next try and runs the try
// when they are out. What a countdown shows is read from the same clock that makes the try, so the
// two cannot disagree. It reads the time left from the hour of the next try, not from how often it
// ticked: a tab the browser slows down still tries on time, and shows what is really left.

import { useEffect, useRef, useState } from 'react'

/** How long the app waits between two tries to reach the hub. */
export const RETRY_MS = 5000

/** Whole seconds left to the next try (`every` in seconds while not waiting). */
export function useRetry(waiting: boolean, run: () => void, every = RETRY_MS): number {
  const whole = Math.round(every / 1000)
  const [left, setLeft] = useState(whole)
  const fn = useRef(run)
  fn.current = run
  useEffect(() => {
    setLeft(whole)
    if (!waiting) return
    let at = performance.now() + every
    const timer = window.setInterval(() => {
      const now = Math.max(0, Math.round((at - performance.now()) / 1000))
      if (now > 0) return setLeft(now)
      at = performance.now() + every
      setLeft(whole)
      fn.current()
    }, 1000)
    return () => window.clearInterval(timer)
  }, [waiting, every, whole])
  return left
}
