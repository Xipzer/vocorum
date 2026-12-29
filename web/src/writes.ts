// What he does with a press, and how it meets a hub that is away (a restart, a dropped connection). Each write in
// api.ts says once which of three it is:
//   repeated: the same again changes nothing more (a pin, a mute, a name), so it goes again after a lost answer.
//   attempted: it makes or presses something, under an id by which the hub knows it again (src/attempts.ts). It goes
//     again after a lost answer, and pressing the same again then is still the same attempt.
//   sentOnce: the hub would do it twice. It waits before it is sent, and after that is never sent again.
// Writes on one thing go one after the other, whatever else waits, and one not sent yet gives way to a later one
// that sets the same. A wait ends (WAIT_MS), is shown (Waits.tsx), and can be called off; none outlives the page or
// the account it was pressed in.
// `call` alone is for reads, signing in, deleting, what costs money, who may do what, and what has its own way
// back: messages, edits, voice notes and uploads (outbox.ts, voice-outbox.ts), commands, deletes with Undo
// (deferred-delete.ts), and settings that read the hub again before they trust an answer.

import { ApiError, call, within } from './api.ts'
import { lostByReload } from './busy.ts'
import { because, UNSURE } from './failure.ts'
import { writer } from './input-owner.ts'

export const WAIT_MS = 60_000
// An agent's button: his hub is back within about 20 s of a restart. The hub then waits for the bot, at most until
// 15 s after its own start (src/hub.ts botBack), so a press reaches the bot within 45 s or not at all.
export const PRESS_WAIT_MS = 30_000
// Connected and silent: the connection died without a word.
const ANSWER_MS = 40_000
// Shorter than this it is not shown as waiting.
const SHOWN_MS = 600

/** The hub did not answer: the request never reached it (0), or a proxy in front answered for it while it restarted. */
export const hubAway = (error: unknown) => error instanceof ApiError && [0, 502, 503, 504].includes(error.status)

/** He called it off or a later press took its place (nothing to say, no text), or `text` says why it was not sent. */
export const calledOff = (text = '') => new ApiError(0, text, 'called-off')
export const isCalledOff = (error: unknown) => error instanceof ApiError && error.reason === 'called-off'
// A 503 with the hub's own reason in it is an answer ("Pins or permissions are changing. Try again."): it was reached.
// The app around the page answers in the same shape when it was not, in these words.
const answered = (error: unknown) => {
  const said = error instanceof ApiError && (error.body as { error?: unknown } | null | undefined)?.error
  return typeof said === 'string' && !said.startsWith("Can't reach the hub")
}
/** The failure of what he pressed, said by name, and why: "The message was not pinned. Can't reach the hub." */
export const notDoneFor = (error: unknown, notDone: string): unknown =>
  isCalledOff(error) || (error instanceof ApiError && error.message === UNSURE) ? error : hubAway(error) && !answered(error) ? new ApiError(0, `${notDone} Can't reach the hub.`) : new Error(because(notDone, error), { cause: error })
export const orNotDone = <T>(action: Promise<T>, notDone: string): Promise<T> => action.catch((error) => { throw notDoneFor(error, notDone) })
export const neverSent = (error: unknown) => error instanceof ApiError && error.reason === 'called-off' && error.message !== UNSURE

type Init = RequestInit & { json?: unknown }
// A word: under an attempt id, which a hub that says it (features) knows again. From another one it is sent once.
type Again = boolean | string
type Asked = {
  /** What it is about: writes on one thing keep their order. */
  thing: string
  /** Which of several on that thing: they do not wait for each other, nor is one another's attempt. A message's buttons
   *  can be replaced, under the same id too, while the press on an old one is still out. */
  apart?: string
  /** What of it is set: one not sent yet gives way to a later one that sets the same. */
  sets?: string
  wait?: number
  /** Asked while it waits, and just before it is sent: why it is not wanted any more. */
  gone?: () => string | undefined
  /** With `gone`: a try whose answer was lost goes no more either. Only what is wanted now counts, however often it was asked for. */
  last?: boolean
  /** Sent along by one that waited: what he saw as he pressed, for the hub to compare. */
  late?: () => object
  /** The hub's word for knowing this one by its attempt id. */
  known?: string
  /** The one status that says it was done. */
  status?: number
  /** Told the id it goes under. */
  begun?: ((attempt: string) => void) | undefined
  /** The id it went under before this page was opened, from a form whose words outlive the page (kept.ts). */
  as?: string | undefined
}
export type Held = { again: Again; until: number; off: AbortSignal; gone?: () => string | undefined; waits: (on: boolean) => void; unsure: () => void }
/** `send` is told whether it goes again after a lost answer. */
type Hold = <T>(send: (again: boolean) => Promise<T>, held: Held) => Promise<T>
// hub-away.ts, which knows when the hub is back.
let hold: Hold = (send) => send(false)
// Said to the app around the page (hub.rs), which ends such a one as soon as there is a new line for it, and any other only
// once the old line is proven dead.
export const ASKED_AGAIN = { 'x-vocorum-again': '1' }
export const holdWrites = (by: Hold) => { hold = by }

class Press {
  readonly off = new AbortController()
  /** On its way to the hub: it cannot be called back. */
  sending = false
  by: Promise<unknown> | undefined
  private timer = 0
  constructor(readonly thing: string, readonly sets: string | undefined, readonly owner: ReturnType<typeof writer>) {}
  waits(on: boolean) {
    window.clearTimeout(this.timer)
    if (on && !waiting.has(this)) this.timer = window.setTimeout(() => { waiting.add(this); changed() }, SHOWN_MS)
    else if (!on && waiting.delete(this)) changed()
  }
}

const waiting = new Set<Press>()
let shown: readonly Press[] = []
const watchers = new Set<() => void>()
const changed = () => { shown = [...waiting]; waits.changed() }
/** What waits for the hub now, for Waits.tsx. */
export const waits = {
  watch: (tell: () => void) => { watchers.add(tell); return () => void watchers.delete(tell) },
  now: () => shown,
  changed: () => { for (const tell of [...watchers]) tell() },
}
/** Calls off what waits: about one thing, or all of it. What is on its way to the hub is not called back. */
export function callOff(thing?: string) {
  for (const line of lines.values()) for (const press of line) if ((thing === undefined || press.thing === thing) && !press.sending) press.off.abort()
}

const lines = new Map<string, Array<Press & { done?: Promise<void> }>>()
lostByReload(() => lines.size > 0)
function write<T>(again: Again, path: string, init: Init, { thing, apart, sets, wait = WAIT_MS, gone, last, late, status }: Asked): Promise<T> {
  const owner = writer(), until = Date.now() + wait
  const press: Press & { done?: Promise<void> } = new Press(thing, sets, owner)
  const order = apart === undefined ? thing : `${thing}\0${apart}`
  const line = lines.get(order) ?? []
  // Another account's, still on its way, is nothing this one waits for or takes the place of.
  const own = line.filter((p) => p.owner === owner)
  const before = own.at(-1)?.done
  const replaced = sets === undefined ? [] : own.filter((p) => p.sets === sets && !p.sending)
  // unsure: tried while the page was connected, and not answered. The hub may have it, so nothing here says it was not
  // sent: it goes again, and the hub, which knows an attempt and compares what he saw, says what became of it.
  let lost = false, waited = false, unsure = false
  const unwanted = gone && (() => (unsure ? undefined : gone()))
  const send = async (again: boolean) => {
    if (press.off.signal.aborted) throw calledOff()
    if (writer() !== owner) throw calledOff('Not sent. Another account is signed in here now.')
    const why = unwanted?.()
    if (why !== undefined) throw calledOff(why)
    press.sending = true
    try {
      return await within(ANSWER_MS, (signal) => call<T>(path, { ...init, ...(again && { headers: { ...init.headers, ...ASKED_AGAIN } }), ...(waited && late && { json: { ...(init.json as object), ...late() } }), signal }, status))
    } catch (error) {
      // Gone already, after a try whose answer was lost: that try removed it.
      if (lost && init.method === 'DELETE' && error instanceof ApiError && error.status === 404) return undefined as T
      lost ||= hubAway(error)
      throw error
    } finally {
      press.sending = false
    }
  }
  const held: Held = { again, until, off: press.off.signal, gone: unwanted, waits: (on) => { waited ||= on; press.waits(on) }, unsure: () => { unsure = !last } }
  const run = async () => {
    if (before) {
      press.waits(true)
      await before
    }
    return hold(send, held)
  }
  const sent = run().catch((error) => { throw unsure && isCalledOff(error) && !error.message && writer() === owner ? calledOff(UNSURE) : error }).finally(() => press.waits(false))
  press.done = sent.then(() => {}, () => {}).then(() => {
    line.splice(line.indexOf(press), 1)
    if (!line.length) lines.delete(order)
  })
  line.push(press)
  lines.set(order, line)
  // The later one's answer is the earlier one's too; its refusal is said once.
  const mine = sent.catch((error) => { if (!press.by) throw error; return press.by.catch(() => { throw calledOff() }) }) as Promise<T>
  for (const earlier of replaced) {
    earlier.by = mine
    earlier.off.abort()
  }
  return mine
}

// What a body sets: the names at its top. A PUT and a DELETE on one path are two answers to one question.
const setsOf = (init: Init) => (init.method === 'POST' ? undefined : Object.keys((init.json as object | undefined) ?? {}).sort().join())

export const repeated = <T>(path: string, init: Init, asked: Partial<Asked> = {}) => write<T>(true, path, init, { thing: path, sets: setsOf(init), ...asked })
export const sentOnce = <T>(path: string, init: Init) => write<T>(false, path, init, { thing: path })

// Attempts the hub has not answered, by what they ask. For ATTEMPT_MS the same asked again is the same attempt;
// after that it is a new one, as an agent's button may be pressed again to do its work again.
const ATTEMPT_MS = 2 * 60_000
const unanswered = new Map<string, { id: string; until: number }>()
export async function attempted<T>(path: string, json: object, asked: Partial<Asked> = {}): Promise<T> {
  const what = JSON.stringify([writer(), path, json, asked.apart])
  const kept = unanswered.get(what)
  const id = kept && Date.now() < kept.until ? kept.id : asked.as ?? crypto.randomUUID()
  unanswered.set(what, { id, until: Infinity })
  asked.begun?.(id)
  try {
    const answer = await write<T>(asked.known ?? 'attempts', path, { method: 'POST', json: { ...json, attempt: id } }, { thing: path, ...asked })
    unanswered.delete(what)
    return answer
  } catch (error) {
    if (hubAway(error)) unanswered.set(what, { id, until: Date.now() + ATTEMPT_MS })
    else unanswered.delete(what)
    throw error
  }
}
