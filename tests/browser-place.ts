// One line for every browser test file on this computer, whoever started its run: as many run at once as half of the
// cores, a quarter when it is overloaded, and the others wait their turn, first come, first served. A run started beside ten others otherwise fails on
// waits, and slows them all. VOCORUM_TEST_PLACES sets the number, 0 is no line. A run that has to be done by a time (the
// night's) names with VOCORUM_TEST_FIRST how many of its files go to the front: their tickets begin with "-", which sorts first.
// A file's ticket stands in one folder and is named by when it came; it has a place while fewer than that many
// living ones came before it. A process that was killed leaves its ticket: the next to look removes it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { alive, space, startOf } from './run-tmp.ts'

// Not the run's own temporary folder: all runs of this person share it.
const FOLDER = path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', `vocorum-places-${process.getuid?.() ?? 'me'}`)
// How long a ticket counts: one that hangs, or one of another sandbox, whose process cannot be asked.
const HUNG = 60 * 60_000, OTHER = 10 * 60_000

// The computer's own, not this run's: one that is held to a part of the processor (CPUQuota) is told fewer. It counted two places
// for all runs, and never had one while others stood in line.
const cores = os.cpus().length
/** The places there are now: a file that runs keeps its own when they become fewer. */
export const placesAt = (load: number) => Math.max(2, Math.floor(cores / (load > 2 * cores ? 4 : 2)))

/** The processes of the living tickets that came before this one, the oldest first, up to `most`. */
function ahead(folder: string, mine: string, most: number) {
  const before: string[] = []
  for (const name of fs.readdirSync(folder).sort()) {
    if (name >= mine || before.length >= most) break
    const m = /^-?(\d+)-(\d+)-(\d+)-(\d+)$/.exec(name)
    if (!m) continue
    const here = m[2] === space(), age = Date.now() - Number(m[1])
    if (age < (here ? HUNG : OTHER) && (!here || alive(Number(m[3]), m[4]!))) before.push(m[3]!)
    else fs.rmSync(path.join(folder, name), { force: true })
  }
  return before
}

/** Waits for a place and returns what gives it back. A folder that cannot be used stops no test. */
export async function browserPlace({ folder = FOLDER, places = process.env['VOCORUM_TEST_PLACES'], first = process.env['VOCORUM_TEST_FIRST'], wait = (_oldest: string) => {} }: { folder?: string; places?: number | string; first?: number | string; wait?: (oldest: string) => void } = {}) {
  if (places !== undefined && !(Number(places) > 0)) return () => {}
  const name = `${String(Date.now()).padStart(15, '0')}-${space()}-${process.pid}-${startOf(process.pid)}`
  let ticket = ''
  const back = () => { try { fs.rmSync(ticket, { force: true }) } catch { /* The next to look removes it. */ } }
  try {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    // Before an ordinary ticket come the living ones that go first: while there are too many, this one is ordinary too.
    const most = Number(first) || 0, mine = most > 0 && ahead(folder, '.', most).length < most ? `-${name}` : name
    fs.writeFileSync(ticket = path.join(folder, mine), '')
    process.once('exit', back)
    for (let told = false; ; told = true) {
      const now = places === undefined ? placesAt(os.loadavg()[0]!) : Number(places), before = ahead(folder, mine, now)
      if (before.length < now) break
      if (!told) wait(before[0]!)
      await new Promise((r) => setTimeout(r, 500))
    }
  } catch { back() }
  return back
}

/** Said once by a run, by the first of its files that waits. */
export function sayWaiting(oldest: string) {
  try {
    fs.closeSync(fs.openSync(path.join(os.tmpdir(), 'waits-for-a-place'), 'wx'))
    // Not through vitest, which keeps a file's words until it is over.
    fs.writeSync(2, `Waiting for other browser tests on this computer, the oldest is process ${oldest}. First come, first served; no test loses time by it.\n`)
  } catch { /* Said already. */ }
}
