/** Runs `tell` as `elapsed` (ms) comes to each full second, by its own reading and never by counting: a page held up for
 *  a while says the right second at once after it, and the next one on time. Returns what stops it. */
export function eachSecond(elapsed: () => number, tell: () => void) {
  let timer: ReturnType<typeof setTimeout>
  const wait = () => { timer = setTimeout(() => { wait(); tell() }, 1000 - (Math.max(0, elapsed()) % 1000) + 4) }
  wait()
  return () => clearTimeout(timer)
}
