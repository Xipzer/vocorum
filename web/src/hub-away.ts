// While the hub restarts (an update takes about three seconds) it is away: requests fail and the
// event socket closes until it is back. Two rules hold for that gap. What failed to load in it is
// asked for again once the hub is back (`onReconnect`, `useFailed`), or he is back (`onBack`). An action he took in it waits
// for the hub and then happens, or says plainly that it did not (`whenHubAnswers`). "Back" is the
// sign the app already has: a new connection's hello, which the store passes on as 'RESYNC'.

import { useEffect, useState, useSyncExternalStore } from 'react'
import { ApiError, RESTART_MS } from './api.ts'
import { store } from './store.ts'

// A planned restart: before it closes the sockets the hub says HUB_RESTARTING ({update}: an update
// is installing), which comes the same way whether the page holds its socket or the app's shell
// holds it. Until the hub is back (or RESTART_MS, after which it is away as after a fault) the gap
// is shown as the hub restarting, not as "Can't reach the hub" (film 1, X129). A hub that dies says nothing.
let restart: { update: boolean; until: number } | null = null
const restartListeners = new Set<() => void>()
const tellRestart = () => void restartListeners.forEach((tell) => tell())
store.onEvent((type, d: { update?: boolean } | null) => {
  if (type === 'HUB_RESTARTING') restart = { update: d?.update === true, until: performance.now() + RESTART_MS }
  else if (type === 'RESYNC' && restart) restart = null
  else return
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

/** Runs `run` each time the hub is back after a gap. Returns the way to stop. */
export const onReconnect = (run: () => void) => {
  const off = store.onEvent((type) => void (type === 'RESYNC' && run()))
  return () => void off()
}

/**
 * Runs `run` each time the hub is back after a gap, and each time he comes back to the app: the page
 * is shown again, or the app says it is at the front again (`vocorum:resumed`). What failed while he
 * was away or offline is asked for again then, once each time, never in a loop while it still fails.
 */
export const onBack = (run: () => void) => {
  const shown = () => void (document.visibilityState === 'visible' && run())
  const off = onReconnect(run)
  document.addEventListener('visibilitychange', shown)
  window.addEventListener('vocorum:resumed', run)
  return () => {
    off()
    document.removeEventListener('visibilitychange', shown)
    window.removeEventListener('vocorum:resumed', run)
  }
}

/** A failed flag that clears when the hub is back, so what failed is shown, and asked for, again. */
export function useFailed(): [boolean, (failed: boolean) => void] {
  const [failed, setFailed] = useState(false)
  useEffect(() => (failed ? onReconnect(() => setFailed(false)) : undefined), [failed])
  return [failed, setFailed]
}

// Connections made since the first action asked, so an action can tell whether the hub came back
// after its own try failed: a try that failed slowly may end after the hub is already back.
let hellos = 0
let counting = false
const count = () => {
  if (counting) return
  counting = true
  onReconnect(() => void hellos++)
}

// A connection newer than the `since`th, or false when `until` passes first.
function backSince(since: number, until: number): Promise<boolean> {
  if (hellos > since) return Promise.resolve(true)
  return new Promise((done) => {
    const stop = onReconnect(() => {
      window.clearTimeout(timer)
      stop()
      done(true)
    })
    const timer = window.setTimeout(() => {
      stop()
      done(false)
    }, Math.max(0, until - performance.now()))
  })
}

// The hub did not answer: the request never reached it (0), or a proxy in front answered for it
// while it restarted. Any other answer is the hub's own and is passed on as it is.
const away = (error: unknown) => error instanceof ApiError && [0, 502, 503, 504].includes(error.status)

/** How long an action waits for the hub: a minute, or for Stop, a few restarts' worth. A run told
 * to stop much later than he asked has done what he wanted stopped, so he is told it did not. */
export const WAIT_MS = 60_000
export const STOP_WAIT_MS = 10_000

/**
 * An action on the hub that must not fail silently. While the hub is away it waits for it, at most
 * `within` milliseconds, and then runs; `act` may run more than once, so it must be safe to repeat
 * (archive, pin, stop). When the hub stays away it rejects with `notDone` and why, for the caller's
 * usual way of saying an action failed.
 */
export async function whenHubAnswers<T>(act: () => Promise<T>, notDone: string, within = WAIT_MS): Promise<T> {
  count()
  const until = performance.now() + within
  let seen = hellos
  if (!store.data.online && !(await backSince(seen, until))) throw new ApiError(0, `${notDone} Can't reach the hub.`)
  for (;;) {
    seen = hellos
    try {
      return await act()
    } catch (error) {
      if (!away(error)) throw error
      if (!(await backSince(seen, until))) throw new ApiError(0, `${notDone} Can't reach the hub.`)
    }
  }
}
