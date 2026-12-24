// What was just chosen in a control the hub has to agree to: it stands there from the press on, until the hub has
// answered, and goes back when that was a refusal. `onChange` says so by the promise it returns, or the page by `saving`
// (then also for the controls that wait beside it). Until then the control takes no second choice.

import { useLayoutEffect, useState } from 'react'

export function useWish<T>(kept: T, onChange: ((value: T) => unknown) | undefined, saving = false) {
  const [wish, setWish] = useState<{ value: T; sent: boolean } | null>(null)
  const held = saving || wish?.sent === true
  useLayoutEffect(() => { if (wish && !held) setWish(null) }, [wish, held])
  const choose = (value: T) => {
    if (held) return
    const answer = onChange?.(value)
    const mine = { value, sent: answer instanceof Promise }
    setWish(mine)
    const done = () => setWish((now) => (now === mine ? { value, sent: false } : now))
    if (answer instanceof Promise) answer.then(done, done)
  }
  const pressed = held && wish !== null
  return { value: pressed ? wish.value : kept, held, pressed, choose }
}
