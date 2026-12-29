// Every browser test file: Chromium cut off from the internet, and a test that asked for an outside
// address fails, naming it (keepBrowsersOffline in helpers.ts). Its hubs are reached as Tailscale
// Serve puts them, one that asks in a page's place is answered whole (answersWhole), and a call whose microphone could not start (its worklet script refused) fails
// the test (serveLikeTailscale). SLOW_PAGE=8 slows its pages, to prove a fix for a failure that
// comes with load (slowPages in helpers.ts). It begins when it has a place (browser-place.ts). Every test file, of any kind,
// is ended when it stands still (hang-watch.ts).
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest'
import { browserPlace, sayWaiting } from './browser-place.ts'
import { watchForHangs } from './hang-watch.ts'
import { keepHubTime } from './hub-time.ts'
import { keepHubsOffline, takeAsked } from './no-net.ts'

// Hubs in tests reach nothing outside of this computer (no-net.ts), and never try to for a link preview (link-previews.ts).
keepHubsOffline()
keepHubTime()
process.env['VOCORUM_PREVIEW_FETCH'] = 'off'
// Nor do they read this machine's systemd units: a test that wants services names its own stand-in.
process.env['VOCORUM_SYSTEMCTL'] ??= '/bin/false'
// Nor the programs agents left running here (started-programs.ts).
process.env['VOCORUM_PROC'] ??= '/nonexistent'
// Nor the person's own Kimaki: its login is a real one, and each hub of a test asked Discord with it.
process.env['VOCORUM_THEIR_KIMAKI'] ??= '/nonexistent'
// Nor does a command here tell the hub this machine runs to read its files again: nobody listens on port 9.
process.env['VOCORUM_PORT'] ??= '9'
// Nor does one that names no hub mean the hub of this computer, whose people and servers are real.
process.env['VOCORUM_DIR'] ??= path.join(os.tmpdir(), 'no-hub')

// A bot that is ended while its connection is still being made: discord.js takes its own listener off and leaves the socket, so
// the error of a hub that goes at that moment has nobody, belongs to no test and fails the whole run. Of that one connection alone.
const { WebSocketShard } = createRequire(createRequire(import.meta.url).resolve('discord.js'))('@discordjs/ws') as { WebSocketShard: { prototype: { connection: WebSocket | null; destroy: (options?: object) => Promise<void> } } }
const endShard = WebSocketShard.prototype.destroy
WebSocketShard.prototype.destroy = function (options) {
  if (this.connection?.readyState === WebSocket.CONNECTING) this.connection.addEventListener('error', () => {})
  return endShard.call(this, options)
}

// Here, not in a hook: a hook has a time limit, and the file's own begin after this. Of the hooks at the end the first
// one named runs last.
const inBrowser = expect.getState().testPath?.includes('.browser.') === true
if (inBrowser) afterAll(await browserPlace({ wait: sayWaiting }))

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
  if (!inBrowser) return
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
  const names = takeAsked()
  // The hub of a browser's test asks as its pages are opened, and is refused as without a connection: that is said, and is no failure yet.
  if (names.length && !inBrowser) throw new Error(`Asked for outside of the browser (refused; give its hub a stand-in): ${names.join(', ')}`)
  const urls = [...new Set(take?.() ?? [])]
  if (urls.length) throw new Error(`Asked for outside addresses (blocked; stub them or declare them with expectOutside):\n${urls.join('\n')}`)
  const worklets = refusedWorklets?.() ?? []
  if (worklets.length) throw new Error(`A call's microphone could not start: the hub refused its audio worklet, so it went listen-only:\n${worklets.join('\n')}`)
}
afterEach(check)
afterAll(check)
