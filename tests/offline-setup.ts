// Every browser test file: Chromium cut off from the internet, and a test that asked for an outside
// address fails, naming it (keepBrowsersOffline in helpers.ts). Its hubs are reached as Tailscale
// Serve puts them, one that asks in a page's place is answered whole (answersWhole), and a call whose microphone could not start (its worklet script refused) fails
// the test (serveLikeTailscale). SLOW_PAGE=8 slows its pages, to prove a fix for a failure that
// comes with load (slowPages in helpers.ts). It begins when it has a place (browser-place.ts). Every test file, of any kind,
// is ended when it stands still (hang-watch.ts).
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest'
import { browserPlace, sayWaiting } from './browser-place.ts'
import { watchForHangs } from './hang-watch.ts'

// Hubs in tests never fetch a link preview from the internet (link-previews.ts).
process.env['VOCORUM_PREVIEW_FETCH'] = 'off'
// Nor do they read this machine's systemd units: a test that wants services names its own stand-in.
process.env['VOCORUM_SYSTEMCTL'] ??= '/bin/false'
// Nor the programs agents left running here (started-programs.ts).
process.env['VOCORUM_PROC'] ??= '/nonexistent'
// Nor does a command here tell the hub this machine runs to read its files again: nobody listens on port 9.
process.env['VOCORUM_PORT'] ??= '9'
// Nor does one that names no hub mean the hub of this computer, whose people and servers are real.
process.env['VOCORUM_DIR'] ??= path.join(os.tmpdir(), 'no-hub')

// Here, not in a hook: a hook has a time limit, and the file's own begin after this. Of the hooks at the end the first
// one named runs last.
if (expect.getState().testPath?.includes('.browser.')) afterAll(await browserPlace({ wait: sayWaiting }))

let browsers: () => Iterable<import('playwright-core').Browser> = () => []
const watch = watchForHangs({ name: path.relative(process.cwd(), expect.getState().testPath ?? 'a test'), browsers: () => browsers() })
afterAll(watch.over)
for (const how of ['log', 'info', 'warn', 'error'] as const) {
  const say = console[how]
  console[how] = (...words: unknown[]) => { watch.sign(); say.apply(console, words) }
}
beforeEach((context) => watch.begins(expect.getState().currentTestName ?? context.task.name, context))
afterEach(watch.ends)

let take: (() => string[]) | undefined
let refusedWorklets: (() => string[]) | undefined

beforeAll(async () => {
  if (!expect.getState().testPath?.includes('.browser.')) return
  const helpers = await import('./helpers.ts')
  await helpers.keepBrowsersOffline()
  browsers = () => helpers.launched
  await helpers.slowPages()
  await helpers.answersWhole()
  take = helpers.takeOutside
  await helpers.serveLikeTailscale()
  refusedWorklets = helpers.takeRefusedWorklets
})

const check = () => {
  const urls = [...new Set(take?.() ?? [])]
  if (urls.length) throw new Error(`Asked for outside addresses (blocked; stub them or declare them with expectOutside):\n${urls.join('\n')}`)
  const worklets = refusedWorklets?.() ?? []
  if (worklets.length) throw new Error(`A call's microphone could not start: the hub refused its audio worklet, so it went listen-only:\n${worklets.join('\n')}`)
}
afterEach(check)
afterAll(check)
