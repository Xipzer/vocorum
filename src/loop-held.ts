// The hub answers everybody on one thread. With VOCORUM_DEBUG=1: one line whenever that thread was held, how long, and
// how much of it was work. The rest is waiting, for the disk as a rule, and nobody is answered during either.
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
