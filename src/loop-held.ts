// The hub answers everybody on one thread. With VOCORUM_DEBUG=1: one line whenever that thread was held, how long, and
// how much of it was work. The rest is waiting, for the disk as a rule, and nobody is answered during either.
import { onFlushed } from 'discord-digital-twin/src/log-sync'

const LOOK_MS = 250
const HELD_MS = 150

export function watchLoop(say: (line: string) => void = console.log): () => void {
  // This thread's own time; Node 22 knows only that of the whole program.
  const spent = () => { const { user, system } = (process.threadCpuUsage ?? process.cpuUsage).call(process); return (user + system) / 1000 }
  let due = performance.now() + LOOK_MS, worked = spent()
  const timer = setInterval(() => {
    const now = performance.now(), work = spent(), held = now - due
    if (held >= HELD_MS) say(`[loop] held ${Math.round(held)} ms, ${Math.round(Math.min(work - worked, held))} of it at work`)
    due = now + LOOK_MS
    worked = work
  }, LOOK_MS)
  timer.unref()
  return () => clearInterval(timer)
}

const SLOW_MS = 1000
const SUM_MS = 10 * 60_000

// A message is told only once it is on the disk (log-sync.ts), so a slow flush makes everybody wait for the news. One line
// for each that took a second, and every ten minutes how long they take as a rule.
export function watchFlushes(say: (line: string) => void = console.log, every = SUM_MS): () => void {
  const took = new Map<string, number[]>()
  const unwatch = onFlushed((file, ms) => {
    const all = took.get(file)
    if (all) all.push(ms)
    else took.set(file, [ms])
    if (ms >= SLOW_MS) say(`[disk] ${file}: a flush took ${Math.round(ms)} ms`)
  })
  const timer = setInterval(() => {
    for (const [file, all] of took) {
      const by = all.sort((a, b) => a - b), at = (part: number) => Math.round(by[Math.floor((by.length - 1) * part)]!)
      say(`[disk] ${file}: ${by.length} flushes, half under ${at(0.5)} ms, 99 in 100 under ${at(0.99)}, longest ${at(1)}`)
    }
    took.clear()
  }, every)
  timer.unref()
  return () => {
    clearInterval(timer)
    unwatch()
  }
}
