// What he typed in a form is his until he has finished with it: sent and taken, or cancelled. A form that
// closed before that (another chat opened, or closed while the hub had yet to answer) opens again as he left
// it, and a refusal that comes once it is closed is said. Per account, in this page's memory; words worth
// writing twice (`lasting`) also on the device, as a draft is, and gone from it at sign-out with the drafts.

import { useEffect, useRef, useState } from 'react'
import { writer } from './input-owner.ts'
import { keepText } from './keep-text.ts'
import { store } from './store.ts'
import { because } from './failure.ts'
import { useWaiting } from './Waits.tsx'
import { callOff, isCalledOff } from './writes.ts'

const kept = new Map<string, unknown>()

const ON_DEVICE = 'form:'
const MOST = 20
type Lasting<T> = (value: T) => T | null
// What was left out of it opens as in a new form, also one field among several.
const fields = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v)
const reopened = <T extends object>(start: T, had: T | undefined): T => ({ ...start, ...Object.fromEntries(Object.entries(had ?? {}).map(([k, v]) => {
  const was = start[k as keyof T]
  return [k, fields(v) && fields(was) ? Object.assign({}, was, v) : v]
})) })
const words = (key: string) => { try { return localStorage.getItem(ON_DEVICE + key) } catch { return null } }
function write(key: string, value: unknown) {
  try {
    if (value === null) return localStorage.removeItem(ON_DEVICE + key)
    // One more than it keeps: those left longest go.
    if (words(key) === null) {
      const at = (k: string) => { try { return Number(JSON.parse(localStorage.getItem(k)!).at) || 0 } catch { return 0 } }
      const all = Object.keys(localStorage).filter((k) => k.startsWith(ON_DEVICE)).sort((a, b) => at(b) - at(a))
      for (const k of all.slice(MOST - 1)) localStorage.removeItem(k)
    }
    keepText(ON_DEVICE + key, JSON.stringify({ at: Date.now(), value }))
  } catch { /* kept for as long as this page is open */ }
}

/**
 * What is kept at `place` for the account of now: what it is, and what it is about. `lasting`: what of it the
 * device keeps too, null for nothing.
 */
export function keptAt<T>(place: string, lasting?: Lasting<T>) {
  const key = `${writer()}\0${place}`
  return {
    key,
    /** That account is still the one here. */
    mine: () => key.startsWith(`${writer()}\0`),
    get: () => {
      if (kept.has(key) || !lasting) return kept.get(key) as T | undefined
      try { return (JSON.parse(words(key) ?? 'null')?.value ?? undefined) as T | undefined } catch { return undefined }
    },
    set: (value: T) => {
      kept.set(key, value)
      if (lasting) write(key, lasting(value))
    },
    drop: () => {
      kept.delete(key)
      if (lasting) write(key, null)
    },
  }
}

/**
 * The values of the form at `place`. `making`: what sending it makes (writes.ts), so that `waiting` says when that
 * waits for the hub, and `cancel` calls it off; null for a form that sends another way. `lasting`: as above.
 */
export function useKept<T extends object>(place: string, start: () => T, making: string | null, lasting?: Lasting<T>) {
  const waiting = useWaiting(making)
  const [at] = useState(() => keptAt<T>(place, lasting))
  const [value, setValue] = useState<T>(() => reopened(start(), at.get()))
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
      if (!form.current.open && at.mine()) store.fail(because(notDone, error))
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
