/** Runs `tell` as `elapsed` (ms) comes to each full second, by its own reading and never by counting: a page held up for
 *  a while says the right second at once after it, and the next one on time. Returns what stops it. */
export function eachSecond(elapsed: () => number, tell: () => void) {
  let timer: ReturnType<typeof setTimeout>
  const wait = () => { timer = setTimeout(() => { wait(); tell() }, 1000 - (Math.max(0, elapsed()) % 1000) + 4) }
  const off = asSeen((seen) => {
    clearTimeout(timer)
    if (seen) wait()
  }, tell)
  return () => { clearTimeout(timer); off() }
}

/** Runs `tell` every `ms` while the page is seen, and at once as it is seen again. All that ask for the same time are told
 *  together, by one timer: a page of many ages is woken and drawn once for all of them. */
export function every(ms: number, tell: () => void) {
  let clock = clocks.get(ms)
  if (!clock) {
    const told = new Set<() => void>(), all = () => { for (const each of [...told]) each() }
    let timer: ReturnType<typeof setInterval>
    const off = asSeen((seen) => {
      clearInterval(timer)
      if (seen) timer = setInterval(all, ms)
    }, all)
    clocks.set(ms, clock = { told, stop: () => { clearInterval(timer); off() } })
  }
  const { told, stop } = clock, each = () => tell()
  told.add(each)
  return () => {
    if (!told.delete(each) || told.size) return
    stop()
    clocks.delete(ms)
  }
}
const clocks = new Map<number, { told: Set<() => void>; stop: () => void }>()

// `goes` now and as the page is hidden or seen; `tell` too as it is seen again, for what it shows is old.
function asSeen(goes: (seen: boolean) => void, tell: () => void) {
  if (typeof document === 'undefined') { goes(true); return () => {} }
  const look = () => {
    goes(!document.hidden)
    if (!document.hidden) tell()
  }
  goes(!document.hidden)
  document.addEventListener('visibilitychange', look)
  return () => document.removeEventListener('visibilitychange', look)
}
