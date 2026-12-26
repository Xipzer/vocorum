// A test file that stands still holds up all that wait for its run. One that has said nothing and used next to no
// processor for 90 s, or runs for over six minutes in a round, is ended: its case is red as "Hung", at the line it was at,
// with a picture of each open page, and what is left of the file is left out. The hook that says so fails too, so a round's
// second try takes the whole file (retry-case.mjs in Max). By hand and at night the long walks go through all their cases
// (inTurn in helpers.ts): half an hour. VOCORUM_TEST_MOST=<minutes> for a longer one, 0 for no watch.
// A case that means to wait quietly for longer says something meanwhile: a console.log a minute is enough.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'

const QUIET_MS = 90_000, KEEP = 40, mostMinutes = () => Number(process.env['VOCORUM_TEST_MOST'] ?? (process.env['VOCORUM_ROUND'] ? 6 : 30))
// As they are now: a test may stop the clock.
const later = setTimeout
type Page = { url(): string; screenshot(options: { path: string; timeout: number }): Promise<unknown> }
type Browser = { contexts(): Array<{ pages(): Page[] }> }
type How = { name: string; quiet?: number; most?: number; every?: number; grace?: number; folder?: string; browsers?: () => Iterable<Browser> }

/** Where the pictures go: a folder that outlives the run's own. */
const pictures = () => process.env['VOCORUM_HUNG_DIR'] ?? path.join(process.platform === 'win32' ? os.homedir() : '/tmp', `vocorum-hung-${process.getuid?.() ?? 'me'}`)

async function show(folder: string, name: string, browsers: Iterable<Browser>) {
  const said: string[] = []
  try {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    const old = fs.readdirSync(folder).filter((f) => f.endsWith('.png')).sort()
    for (const f of old.slice(0, Math.max(0, old.length - KEEP))) fs.rmSync(path.join(folder, f), { force: true })
    const pages = [...browsers].flatMap((b) => b.contexts()).flatMap((c) => c.pages()).slice(0, 6), stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
    await Promise.all(pages.map(async (p, i) => {
      const file = path.join(folder, `${stamp}-${path.basename(name).replace(/\W+/g, '-')}-${i + 1}.png`)
      await p.screenshot({ path: file, timeout: 3000 }).then(() => said.push(file), () => said.push(`no picture of ${p.url()}: it does not answer`))
    }))
  } catch { /* A folder that cannot be used costs the picture, not the end of the file. */ }
  return said
}

export function watchForHangs({ name, quiet = QUIET_MS, most = mostMinutes() * 60_000, every = 5000, grace = 60_000, folder = pictures(), browsers = () => [] }: How) {
  // What it said last, by number, and why it is ended: read at once, also by a file that stood still in one call until now.
  const signs = new SharedArrayBuffer(8), seen = new Int32Array(signs), end = new AbortController()
  const whys = [`nothing said and next to no processor used for ${Math.round(quiet / 1000)} s`, `it ran for over ${Math.round(most / 60_000)} minutes`]
  const hung = () => { const why = whys[Atomics.load(seen, 1) - 1]; return why && `Hung: ${why}` }
  const sign = () => void Atomics.add(seen, 0, 1)
  let told = false
  const thread = most > 0 ? new Worker(new URL('./hang-thread.mjs', import.meta.url), { execArgv: [], workerData: { pid: process.pid, quiet, most, every, grace, signs, whys, name } }) : undefined
  thread?.unref()
  // A watch that cannot run fails no test.
  thread?.on('error', () => {})
  thread?.on('message', () => {
    // What the file started is about to go: a call left over that waits for it is no error of its own.
    for (const event of ['unhandledRejection', 'uncaughtException']) { process.removeAllListeners(event); process.on(event, () => {}) }
    void show(folder, name, browsers()).then((said) => { for (const s of said) process.stderr.write(`HUNG ${name}: ${s}\n`) })
    // Once its browser is gone the case fails by itself, at the line it was at. One that waits for something else is ended here.
    later(() => end.abort(new Error(hung())), Math.min(5000, grace / 2) + Math.min(2000, grace / 4))
  })
  return {
    sign,
    /** A case begins: what is said of a hang names it, and vitest ends it when the signal says so. */
    begins(title: string, context: { signal: AbortSignal; skip(note?: string): void }) {
      sign()
      if (hung()) return context.skip('the file was ended before it, as hung')
      thread?.postMessage(title)
      context.signal = AbortSignal.any([context.signal, end.signal])
    },
    /** A case is over. The one that hung says so beside its own error. */
    ends() {
      sign()
      const why = hung()
      if (why && !told) { told = true; throw new Error(why) }
    },
    over: () => void thread?.terminate(),
  }
}
