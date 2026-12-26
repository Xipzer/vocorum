// Beside a test file (hang-watch.ts), in a thread of its own, so that a file which stands still in one call is seen too.
// Asks every few seconds what the file's process and all it started have used. Linux tells that; elsewhere only the
// time limit counts.
import fs from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'

const { pid, quiet, most, every, grace, signs, whys, name } = workerData, seen = new Int32Array(signs)
const stat = (p) => { try { return fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ').pop().split(' ') } catch { return null } }

/** Everything it started that still runs, what those started before it. */
function started(of = pid) {
  let tasks = []
  try { tasks = fs.readdirSync(`/proc/${of}/task`) } catch { /* It is over, or this is not Linux. */ }
  return tasks.flatMap((t) => { try { return fs.readFileSync(`/proc/${of}/task/${t}/children`, 'utf8').split(' ').filter(Boolean) } catch { return [] } }).flatMap((p) => [...started(p), p])
}
/** Hundredths of a second of processor since it was asked last. */
let had = new Map()
function used() {
  const now = new Map(), linux = stat(pid)
  if (!linux) return Infinity
  let sum = 0
  for (const p of [pid, ...started()]) {
    const s = stat(p)
    if (s) { now.set(p, Number(s[11]) + Number(s[12])); sum += Math.max(0, now.get(p) - (had.get(p) ?? 0)) }
  }
  had = now
  return sum
}

let began = Date.now(), last = began, since = began, spent = 0, words = 0
let current = '', ended = 0
parentPort.on('message', (m) => { current = m })
const kill = (list) => { for (const p of list) try { process.kill(Number(p), 'SIGKILL') } catch { /* It is over. */ } }
used()
setInterval(() => {
  const now = Date.now(), gap = now - last, cpu = used(), said = Atomics.load(seen, 0)
  last = now
  if (ended) {
    // Its own time limits and its end are given a while; then the file goes as a whole.
    if (now - ended > grace) { fs.writeSync(2, `HUNG ${name}: it did not end by itself either and was stopped\n`); process.kill(pid, 'SIGKILL') }
    return
  }
  // The whole computer slept, or was too busy to ask: that time says nothing of the file.
  if (gap > every * 4) { began += gap; since = now; spent = 0; return }
  spent += cpu
  if (said !== words || spent > (quiet / 10) * 0.04) { words = said; since = now; spent = 0 }
  const why = now - began > most ? 2 : now - since > quiet ? 1 : 0
  if (!why) return
  ended = now
  Atomics.store(seen, 1, why)
  fs.writeSync(2, `HUNG ${name}${current && ` > ${current}`}: ${whys[why - 1]}; it is ended with what it started\n`)
  parentPort.postMessage('hung')
  // Time for a picture; then its browsers and hubs go, and what waits for them fails at its own line.
  setTimeout(() => kill(started()), Math.min(5000, grace / 2))
}, every)
