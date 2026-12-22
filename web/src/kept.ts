// What he typed in a form is his until he has finished with it: sent and taken, or cancelled. A form that
// closed before that (another chat opened, or closed while the hub had yet to answer) opens again as he left
// it, and a refusal that comes once it is closed is said. In this page's memory only, per account.

import { useEffect, useRef, useState } from 'react'
import { writer } from './input-owner.ts'
import { store } from './store.ts'
import { useWaiting } from './Waits.tsx'
import { callOff, isCalledOff } from './writes.ts'

const kept = new Map<string, unknown>()

/** What is kept at `place` for the account of now: what it is, and what it is about. */
export function keptAt<T>(place: string) {
  const key = `${writer()}\0${place}`
  return {
    key,
    /** That account is still the one here. */
    mine: () => key.startsWith(`${writer()}\0`),
    get: () => kept.get(key) as T | undefined,
    set: (value: T) => void kept.set(key, value),
    drop: () => void kept.delete(key),
  }
}

/**
 * The values of the form at `place`. `making`: what sending it makes (writes.ts), so that `waiting` says when that
 * waits for the hub, and `cancel` calls it off; null for a form that sends another way.
 */
export function useKept<T extends object>(place: string, start: () => T, making: string | null) {
  const waiting = useWaiting(making)
  const [at] = useState(() => keptAt<T>(place))
  const [value, setValue] = useState<T>(() => at.get() ?? start())
  const form = useRef({ open: false, sending: false })
  useEffect(() => {
    const it = form.current
    it.open = true
    return () => { it.open = false }
  }, [])
  const latest = useRef(value)
  const change = (part: Partial<T>) => {
    latest.current = { ...latest.current, ...part }
    at.set(latest.current)
    setValue(latest.current)
  }
  /** The request that sends it. `notDone` says what a failure means to someone no longer looking at the form. */
  const send = async <R>(request: Promise<R>, notDone: string): Promise<R> => {
    form.current.sending = true
    at.set(latest.current)
    try {
      const answer = await request
      at.drop()
      return answer
    } catch (error) {
      if (isCalledOff(error)) at.drop()
      if (!form.current.open && at.mine()) store.fail(isCalledOff(error) ? error : `${notDone} ${(error as Error).message}`)
      throw error
    } finally {
      form.current.sending = false
    }
  }
  /** He cancelled it: what he typed goes, unless it is on its way to the hub. One that still waits for the hub is not sent. */
  const cancel = () => {
    // It closes with this: a refusal is not for the form any more.
    form.current.open = false
    if (making) callOff(making)
    if (!form.current.sending) at.drop()
  }
  return { value, change, send, cancel, waiting }
}
