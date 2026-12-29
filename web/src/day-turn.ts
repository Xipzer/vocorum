// A page stands open for days: "Today" over the messages, "yesterday" and every hour on it were right when they were drawn. As the
// day turns, or the device comes to another time zone, all of it is written again.
import { useSyncExternalStore } from 'react'
import { keptTimeFormat, lookAtTimes, onTimes, saveTimeFormat, timesNow } from './time-format.ts'
import { fromOtherWindow } from './other-window.ts'

const LOOK_MS = 30_000
let watching = 0, stop = () => {}
function watch() {
  let timer: number
  const look = () => {
    window.clearTimeout(timer)
    if (document.hidden) return
    // At midnight itself; and now and then before, for a zone changes without a word, and a computer that slept wakes past midnight.
    timer = window.setTimeout(look, Math.min(LOOK_MS, new Date().setHours(24, 0, 0, 0) - Date.now() + 1))
    lookAtTimes()
  }
  document.addEventListener('visibilitychange', look)
  look()
  return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', look) }
}
const subscribe = (l: () => void) => {
  const off = onTimes(l)
  if (watching++ === 0) stop = watch()
  return () => { off(); if (--watching === 0) stop() }
}
/** Changes with the time format, the day and the time zone: for what holds "Today" or an hour and is not drawn again by itself. */
export const useTimes = () => useSyncExternalStore(subscribe, timesNow)
fromOtherWindow(['timeFormat'], () => saveTimeFormat(keptTimeFormat()))
