// While the hub restarts (an update takes about three seconds) it is away: requests fail and the
// event socket closes until it is back. Two rules hold for that gap. What failed to load in it is
// asked for again once the hub is back (`onReconnect`, `useFailed`), or he is back (`onBack`). An action he took in it waits
// for the hub and then happens, or says plainly that it did not (`whenHubAnswers`, which api.ts's own
// writes go through). "Back" is the
// sign the app already has: a new connection's hello, which the store passes on as 'RESYNC'.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ApiError, awayBy, call, onAnswered, onUnsure, RESTART_MS, within } from './api.ts'
import { alarmSaid, lineAnswers, lineHoped, onLineHoped } from './line-back.ts'
import { store, useStore } from './store.ts'
import { hubIsBack, hubRestarts } from './voice.ts'
import { calledOff, holdWrites, hubAway, isCalledOff, WAIT_MS, type Held } from './writes.ts'

export { orNotDone } from './writes.ts'

// A planned restart: before it closes the sockets the hub says HUB_RESTARTING ({update}: an update
// is installing), which comes the same way whether the page holds its socket or the app's shell
// holds it. Until the hub is back (or RESTART_MS, after which it is away as after a fault) the gap
// is shown as the hub restarting, not as "Can't reach the hub" (film 1, X129). A hub that dies says nothing.
let restart: { update: boolean; until: number } | null = null
const restartListeners = new Set<() => void>()
const tellRestart = () => void restartListeners.forEach((tell) => tell())
store.onEvent((type, d: { update?: boolean } | null) => {
  if (type === 'HUB_RESTARTING') {
    restart = { update: d?.update === true, until: performance.now() + RESTART_MS }
    hubRestarts(RESTART_MS)
  } else if (type === 'RESYNC' && restart) {
    restart = null
    hubIsBack()
  } else return
  tellRestart()
})

/** The planned restart the hub is in, if it said so and is not yet back; null after RESTART_MS. */
export function useHubRestarting(): { update: boolean } | null {
  const now = useSyncExternalStore((tell) => {
    restartListeners.add(tell)
    return () => void restartListeners.delete(tell)
  }, () => restart)
  // The cap passing is a change too: the notice turns into the alarm then.
  const [, expired] = useState(0)
  useEffect(() => {
    if (!now) return
    const timer = window.setTimeout(() => expired((n) => n + 1), Math.max(0, now.until - performance.now()))
    return () => window.clearTimeout(timer)
  }, [now])
  return now && performance.now() < now.until ? now : null
}

// What he looks at says itself that the hub is away, or that this address is over (EveryBrowser.tsx): the pill says nothing beside it.
let sayers = 0
const sayerListeners = new Set<() => void>()
/** Until what this returns is called. */
export function saysAwayItself() {
  const change = (by: number) => { sayers += by; sayerListeners.forEach((tell) => tell()) }
  change(1)
  return () => change(-1)
}
export const useSaidThere = () => useSyncExternalStore((tell) => {
  sayerListeners.add(tell)
  return () => void sayerListeners.delete(tell)
}, () => sayers > 0)

// Out of reach for longer than a quick reconnect takes, or opened on what the device kept. One clock for the whole app,
// so the note at the top and a message he sends meanwhile say it together. Until then nothing shows that the hub is away
// (`quiet` in the store). A restart the hub announced gets longer: it comes with every update, and is over by then.
const AWAY_SAID_MS = 3000, RESTART_SAID_MS = 10_000
// A start on what the device kept: until then the hub can still come, and nothing says that it is slow, or gone.
const START_SAID_MS = 2000
const began = performance.now()
let awaySaid = false, awayTimer: number | undefined, awaySince: number | undefined
const awayListeners = new Set<() => void>()
const sayAway = (said: boolean) => {
  if (said !== awaySaid) {
    awaySaid = said
    if (said) store.unheard()
    awayListeners.forEach((tell) => tell())
  }
  alarmSaid(said && !lineHoped() && Boolean(store.data.eventsClosed))
}
const watchAway = () => {
  const { online, keptAt, state, quiet } = store.data
  // Back, and still quiet: what the hub knows is on its way. If it does not come, the quiet ends all the same.
  if ((online && !quiet) || !state || keptAt !== undefined) {
    window.clearTimeout(awayTimer)
    awayTimer = awaySince = undefined
    const left = began + START_SAID_MS - performance.now()
    if (keptAt === undefined || awaySaid || left <= 0) return sayAway(keptAt !== undefined)
    awayTimer = window.setTimeout(watchAway, left)
    return
  }
  const now = performance.now(), since = (online ? undefined : awaySince) ?? now
  if (online) (awaySince = undefined, sayAway(false))
  else awaySince = since
  // It answers already, or he is only just back: not away. What it said of the line before is no word of it now.
  if (!online && lineHoped()) {
    window.clearTimeout(awayTimer)
    awayTimer = undefined
    return sayAway(false)
  }
  if (!awaySaid) awayTimer ??= window.setTimeout(() => {
    awayTimer = undefined
    sayAway(!store.data.online)
    store.quietOver()
  }, Math.max(0, since + (restart ? RESTART_SAID_MS : AWAY_SAID_MS) - now))
}
store.subscribe(watchAway)
onLineHoped(watchAway)
// Until it is said, a read that met no hub is asked again. Before the page has anything of the hub's, its start decides.
awayBy(() => !store.data.state || ((!store.data.online || store.data.keptAt !== undefined) && awaySaid), () => !store.data.online)
const onAwaySaid = (tell: () => void) => {
  awayListeners.add(tell)
  return () => void awayListeners.delete(tell)
}
/** Whether the app says now that the hub is away; `on` false: this one does not ask. */
export const useAwaySaid = (on = true) => useSyncExternalStore(onAwaySaid, () => on && awaySaid)
/** Whether it is known to be near all the same (line-back.ts), whatever is shown from before. */
export const useLineHoped = () => useSyncExternalStore(onLineHoped, lineHoped)
/** Whether it has answered since, and only its events are not there yet. */
export const useLineAnswers = () => useSyncExternalStore(onLineHoped, lineAnswers)

/** Whether the hub's events are gone: what cannot be read now has not failed, it comes as they do. `on` false: this one does not ask. */
export const useHubGone = (on = true) => useStore((d) => on && !d.online)

/** Runs `run` each time the hub is back after a gap. Returns the way to stop. */
export const onReconnect = (run: () => void) => {
  const off = store.onEvent((type) => void (type === 'RESYNC' && run()))
  return () => void off()
}

/**
 * Runs `run` each time the hub is back after a gap, and each time he comes back to the app: the page
 * is shown again, or the app says it is at the front again (`vocorum:resumed`). What failed while he
 * was away or offline is asked for again then, once each time, never in a loop while it still fails. `early`: the hub's
 * first answer counts too (line-back.ts), and its events can need a while more. Only for what is read anew as they come:
 * what was asked before them can be let go as they do, and would not be asked again.
 */
export const onBack = (run: () => void, early = false) => {
  const shown = () => void (document.visibilityState === 'visible' && run())
  const off = onReconnect(run)
  document.addEventListener('visibilitychange', shown)
  window.addEventListener('vocorum:resumed', run)
  if (early) window.addEventListener('vocorum:line-heard', run)
  return () => {
    off()
    window.removeEventListener('vocorum:line-heard', run)
    document.removeEventListener('visibilitychange', shown)
    window.removeEventListener('vocorum:resumed', run)
  }
}

/**
 * What could not be read is read again by itself once the hub or he is back. It listens as the note is drawn, and so
 * does `useFailed`: a plain effect comes after the paint, and who was back by then was not heard, so the note stayed.
 */
export function useWhenBack(failed: boolean, again: () => void) {
  const latest = useRef(again)
  latest.current = again
  useLayoutEffect(() => (failed ? onBack(() => latest.current()) : undefined), [failed])
}

// A change whose answer was cut off may have been made (api.ts). What a page keeps of its own, beside the state that is read
// anew then (store.ts), is read anew too: once for all that end together, and without the hub as soon as it is back.
const lists = new Set<() => void>()
let owed = false, soon: ReturnType<typeof setTimeout> | undefined
const readOwed = () => {
  if (!owed || !store.data.online) return
  owed = false
  for (const read of [...lists]) read()
}
onUnsure(() => {
  owed = true
  soon ??= setTimeout(() => { soon = undefined; readOwed() }, 1000)
})
onReconnect(readOwed)
// Set on another of his devices.
store.onEvent((type, data) => { if (type === 'SETTINGS_CHANGED' && data.by !== store.data.state?.device.id) for (const read of [...lists]) read() })

/** Runs `read` once a change that got no answer may have been made, and once one was made on another of his devices. Returns the way to stop. */
export const onCut = (read: () => void) => {
  lists.add(read)
  return () => void lists.delete(read)
}
export function useWhenCut(read: () => void) {
  const latest = useRef(read)
  latest.current = read
  useLayoutEffect(() => onCut(() => latest.current()), [])
}

/** A failed flag that clears when the hub is back, so what failed is shown, and asked for, again. */
export function useFailed(): [boolean, (failed: boolean) => void] {
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => (failed ? onReconnect(() => setFailed(false)) : undefined), [failed])
  return [failed, setFailed]
}

// Connections made since the page opened, so an action can tell whether the hub came back after its own
// try failed: a try that failed slowly may end after the hub is already back.
let hellos = 0
onReconnect(() => void hellos++)

// True once the hub is heard: a connection newer than the `since`th, or an answer to any request of this
// page. False when `until` passes first. By the clock on the wall: a phone that slept through it wakes with its
// timers unspent, and an hour later is no time to press an agent's button. Called off (`off`), or no longer
// wanted (`gone`), it fails at once.
function heard(since: number, { until, off, gone }: Pick<Held, 'until' | 'off' | 'gone'>): Promise<boolean> {
  if (hellos > since) return Promise.resolve(true)
  return new Promise((done, fail) => {
    const ends: Array<() => unknown> = []
    const end = (then: () => void) => { for (const stop of ends.splice(0)) stop(); then() }
    const back = (is: boolean) => end(() => done(is && Date.now() < until))
    const look = () => { const why = gone?.(); if (why !== undefined) end(() => fail(calledOff(why))) }
    const cancel = () => end(() => fail(calledOff()))
    if (off?.aborted) return cancel()
    const timer = window.setTimeout(() => back(false), Math.max(0, until - Date.now()))
    ends.push(() => window.clearTimeout(timer), onReconnect(() => back(true)), onAnswered(() => back(true)))
    off?.addEventListener('abort', cancel)
    ends.push(() => off?.removeEventListener('abort', cancel))
    if (!gone) return
    window.addEventListener('hashchange', look)
    ends.push(() => window.removeEventListener('hashchange', look), store.subscribe(look))
    look()
  })
}

// Still connected after a failed try: a restart closes the connection in the same moment, so this is how
// long that is waited for before the failure is taken as one of that request alone.
const DROP_MS = 1000
function dropped(since: number): Promise<boolean> {
  const gone = () => !store.data.online || hellos > since
  if (gone()) return Promise.resolve(true)
  return new Promise((done) => {
    const end = () => {
      window.clearTimeout(timer)
      stop()
      done(gone())
    }
    const stop = store.subscribe(() => void (gone() && end()))
    const timer = window.setTimeout(end, DROP_MS)
  })
}

// The socket can outlive the network by half a minute (a phone between wifi and mobile data): what failed while it
// still looks connected may have failed alone, or with everything else. One question to the hub tells which.
const ASK_MS = 5000, ASK_EVERY_MS = 2000
const inReach = () => within(ASK_MS, (signal) => call('/client/auth/status', { signal, once: true })).then(() => true, (error) => !hubAway(error))

let asked: Promise<boolean> | undefined
/**
 * Runs `say` once it is time to say that something met no hub, and gives the way to call that off. It is said with the app's
 * own word that the hub is away, so of a restart that is over by then nothing is said. While the line still stands the hub is
 * asked: in reach, it was that request alone, and that is said at once. A hub that leaves closes its doors up to two seconds
 * before its line, and says only then that it restarts: one that does not answer has as long as a line that is gone, counted
 * from `since`, the first of a row of misses.
 */
export function whenMissSaid(say: () => void, since = performance.now()): () => void {
  const stands = () => store.data.online && !(restart && performance.now() < restart.until)
  const left = since + AWAY_SAID_MS - performance.now()
  if (awaySaid || (left <= 0 && stands())) {
    say()
    return () => {}
  }
  let over = false
  const end = () => {
    over = true
    window.clearTimeout(timer)
    off()
  }
  const now = () => {
    if (over) return
    end()
    say()
  }
  const off = onAwaySaid(() => void (awaySaid && now()))
  const timer = window.setTimeout(() => void (stands() && now()), Math.max(0, left))
  if (stands()) void (asked ??= inReach().finally(() => { asked = undefined })).then((is) => void (is && stands() && now()))
  return end
}

/** For Stop, a few restarts' worth. A run told to stop much later than he asked has done what he wanted
 * stopped, so he is told it did not. */
export const STOP_WAIT_MS = 10_000

/**
 * An action on the hub that must not be dropped because the hub is away for a moment: it waits for the hub, at
 * most `within` milliseconds. `again`: it may run more than once, so it is tried at once and, having met the
 * hub leaving, again when the hub is back; without it the action waits before its one try. When the hub stays
 * away it fails as it would have at once, for the caller's usual way of saying so. The app's own writes come
 * here by themselves (writes.ts).
 */
export async function whenHubAnswers<T>(act: () => Promise<T>, { again = true, within: limit = WAIT_MS, ...held }: { again?: boolean; within?: number } & Partial<Held> = {}): Promise<T> {
  const { off, gone, waits, unsure, until = Date.now() + limit } = held
  const back = async (since: number) => {
    waits?.(true)
    // A socket that never closed says no hello when the network is back: an answer does.
    const asks = window.setInterval(() => void (store.data.online && inReach()), ASK_EVERY_MS)
    try { return await heard(since, { until, off: off!, gone }) } finally { window.clearInterval(asks); waits?.(false) }
  }
  const away = () => new ApiError(0, "Can't reach the hub.")
  if (!again) {
    if ((!store.data.online && !(await back(hellos))) || Date.now() >= until) throw away()
    return act()
  }
  for (let alone = false; ;) {
    const seen = hellos, connected = store.data.online
    if (Date.now() >= until) throw away()
    try {
      return await act()
    } catch (error) {
      if (connected && hubAway(error) && !isCalledOff(error)) unsure?.()
      if (!hubAway(error) || isCalledOff(error)) throw error
      // It failed by itself with the hub there: a connection that had died in the pool, or an answer cut off, and then
      // it may well be done. Once more tells which; what fails twice is said.
      if (!(await dropped(seen)) && (await inReach())) {
        if (alone || (error as ApiError).status) throw error
        alone = true
      } else if (!(await back(seen))) throw error
    }
  }
}
// An older hub does not know an attempt again: there it is sent once.
holdWrites((send, held) => {
  const again = typeof held.again === 'string' ? Boolean(store.data.state?.features?.includes(held.again)) : held.again
  return whenHubAnswers(() => send(again), { ...held, again })
})
