// What he typed in a form is his until he has finished with it: sent and taken, or cancelled. A form that
// closed before that (another chat opened, swiped away, or closed while the hub had yet to answer) opens again as he left
// it, and a refusal that comes once it is closed is said. Per account, in this page's memory; words worth
// writing twice (`lasting`) also on the device, as a draft is, and gone from it at sign-out with the drafts.

import { useEffect, useMemo, useReducer, useRef, useState, type SetStateAction } from 'react'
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
  const first = useRef<T>(null)
  const [value, setValue] = useState<T>(() => reopened(first.current = start(), at.get()))
  const form = useRef({ open: false, sending: false, away: false })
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
      if (isCalledOff(error) && !form.current.away) at.drop()
      if (!form.current.open && at.mine()) store.fail(because(notDone, error))
      throw error
    } finally {
      form.current.sending = false
    }
  }
  /** He cancelled it: what he typed goes, unless it is on its way to the hub. One that still waits for the hub is not sent.
   *  `undo`: what the notice says went, and how the form opens again: with Undo it does, as he left it. */
  const cancel = (undo?: { says: string; open: () => void }) => {
    // It closes with this: a refusal is not for the form any more.
    form.current.open = false
    if (making) callOff(making)
    if (form.current.sending) return
    at.drop()
    const was = latest.current
    if (!undo || JSON.stringify(was) === JSON.stringify(first.current)) return
    store.notice(undo.says, { label: 'Undo', run: () => {
      if (!at.mine()) return
      at.set(was)
      undo.open()
    } })
  }
  /** He closed it: with `away` (Dialog.tsx) by a swipe or a press beside it, which can be a slip. Then nothing is sent either, and
   *  what he typed stays. */
  const leave = (away: boolean) => {
    if (!away) return cancel()
    Object.assign(form.current, { open: false, away: true })
    if (making) callOff(making)
  }
  return { value, change, send, cancel, leave, waiting }
}

/** Minutes for which a secret or an amount he typed and left stays where it was typed: enough for a slip. */
export const LIES = 10
const forgets = new Map<string, ReturnType<typeof setTimeout>>()
/**
 * As useState, for what he types in a form that he can leave by mistake: it is there as he opens it again, until `done` (sent,
 * saved or cancelled). `place`: which form it is, and about what: a computer by its registration, for its name can be another's by then.
 * The fourth is for what would be done twice: called as it is sent, whatever comes of it, the form that is open has it still and none
 * opened later. `minutes`: for how long after he left, for what should not
 * lie about.
 */
export function useTyped<T>(place: string, start: T, minutes?: number): [T, (next: SetStateAction<T>) => void, () => void, () => void] {
  const at = useMemo(() => ({ ...keptAt<{ typed: T }>(place), sent: undefined as { typed: T } | undefined }), [place])
  const [, drawn] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    clearTimeout(forgets.get(at.key))
    return () => { if (minutes && at.get()) forgets.set(at.key, setTimeout(at.drop, minutes * 60_000)) }
  }, [at, minutes])
  const read = () => { const was = at.get() ?? at.sent; return was ? was.typed : start }
  const leave = (sent?: { typed: T }) => { at.sent = sent; at.drop(); drawn() }
  return [read(), (next) => { at.set({ typed: next instanceof Function ? next(read()) : next }); drawn() }, () => leave(), () => leave({ typed: read() })]
}
