// No network lies between the hub and who sits at its own computer, in a browser or in the app: that there is none is not why
// the hub does not answer, an agent's page is not taken from an address that nothing has answered from, and that computer does
// not sleep while he looks at it. Whoever sets a hub up opens it there first.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const PAGES = 'https://pages.example.test:8443', NETWORK = 'Check this device is on your network.', RUNNING = 'Check that Vocorum is running on this computer.'
const LOCAL = 'https://localhost:47443', NAMED = 'https://hub.example.test:47443'
const hub = vi.hoisted(() => ({ missed: (_said: string | null, _took: number, _broke: boolean) => {}, data: {} as { state: Record<string, unknown>; online: boolean; eventsClosed: boolean } }))
vi.mock('react', () => ({ useSyncExternalStore: (_: unknown, now: () => unknown) => now() }))
vi.mock('../web/src/api.ts', () => ({ onAnswered: () => {}, onMissed: (tell: typeof hub.missed) => { hub.missed = tell } }))
vi.mock('../web/src/store.ts', () => ({ store: { subscribe: () => () => {}, data: hub.data } }))
beforeEach(() => {
  vi.useFakeTimers()
  // The page has been open for a while.
  vi.advanceTimersByTime(60_000)
  Object.assign(hub.data, { state: { pages_origin: PAGES, hub_owner: true, hub_computer: { kind: 'Mac', sleeps: true } }, online: false, eventsClosed: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A page whose hub at `address` is gone, in a browser or in the app (whose pages have an address of its own on every device): why, as it
 *  says, where it takes an agent's page from, what who signs in is told to look at, and what the hub's computer is called. It had a page
 *  from the pages' own address before. `answers`: how a question to the hub ended, in the app's word for it, after that long, and
 *  whether it broke off by itself. */
async function lost(address: string, onLine: boolean, app = false) {
  vi.resetModules()
  vi.stubGlobal('location', new URL(app ? 'hub://localhost/' : address))
  vi.stubGlobal('navigator', { onLine, userAgent: '' })
  vi.stubGlobal('localStorage', { getItem: () => PAGES })
  vi.stubGlobal('fetch', async () => Response.json({ origin: address }))
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer) }, app && { __TAURI_INTERNALS__: {} }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: () => ({ setAttribute: () => {}, remove: () => {} }), body: { append: () => {} } }))
  const { hubComputer, useWhyAway } = await import('../web/src/why-away.ts'), { pagesOrigin } = await import('../web/src/page-address.ts'), { loginError } = await import('../web/src/login.ts')
  await (await import('../web/src/native.ts')).appReady
  const browserSays = (is: boolean) => { vi.stubGlobal('navigator', { onLine: is, userAgent: '' }); window.dispatchEvent(new Event(is ? 'online' : 'offline')) }
  browserSays(onLine)
  return {
    why: () => useWhyAway(), pages: () => pagesOrigin(), browserSays,
    look: () => loginError(new TypeError('Failed to fetch')).replace("Can't reach the hub. ", ''),
    computer: () => hubComputer(hub.data as never),
    answers: (said: string | null, took: number, broke = false) => { vi.advanceTimersByTime(took); hub.missed(said, took, broke); return useWhyAway() },
  }
}

test.each(['http://localhost:4300', 'http://127.0.0.1:4300', 'http://127.0.0.2:4300', 'http://[::1]:4300'])('at %s a missing network is no reason, and nothing sleeps', async (address) => {
  const page = await lost(address, false)
  expect([page.why(), page.pages(), page.look(), page.computer()]).toEqual([null, null, RUNNING, 'This computer'])
  expect(page.answers(null, 13_000)).toBe(null)
})

test.each(['https://hub.example.test', 'http://192.0.2.7:4300', 'https://localhost.example.test', 'https://127.0.0.1.example.test'])('at %s, on another device, both can be', async (address) => {
  const page = await lost(address, false)
  expect([page.why(), page.pages(), page.look(), page.computer()]).toEqual(['offline', PAGES, NETWORK, 'Your Mac'])
  page.browserSays(true)
  expect([page.why(), page.pages(), page.look()]).toEqual(['unsure', null, NETWORK])
  expect(page.answers(null, 13_000)).toBe('asleep')
})

test('the app is on the hub\'s own computer where its hub has such an address, not where its pages have one', async () => {
  const here = await lost(LOCAL, false, true)
  expect([here.why(), here.look(), here.computer()]).toEqual([null, RUNNING, 'This computer'])
  expect(here.answers('silent', 13_000)).toBe(null)
  const elsewhere = await lost(NAMED, false, true)
  expect([elsewhere.why(), elsewhere.look(), elsewhere.computer()]).toEqual(['offline', NETWORK, 'Your Mac'])
  expect((await lost(NAMED, true, true)).answers('silent', 13_000)).toBe('asleep')
})

test.each([['a browser', false], ['the app', true]])('the hub tells %s that it is on its own computer, by whatever name it was opened there', async (_, app) => {
  hub.data.state['device'] = { here: true }
  const page = await lost(NAMED, false, app)
  expect([page.why(), page.look(), page.computer()]).toEqual([null, RUNNING, 'This computer'])
  expect(page.answers(null, 13_000)).toBe(null)
  // The app looks for a network first, and there is none that would be needed.
  expect(page.answers('offline', 5)).toBe(null)
})

test('a browser at the hub\'s own port hears that nobody takes its questions there', async () => {
  hub.data.state['device'] = { here: true }
  const page = await lost(LOCAL, true)
  expect(page.answers(null, 2000, true)).toBe('unsure')
  vi.advanceTimersByTime(8001)
  expect(page.why()).toBe('stopped')
  // Given up here: somebody takes them, and stands still.
  expect(page.answers(null, 4000)).toBe(null)
})

test.each([['where something else may stand in between', LOCAL, false], ['at a name, which may not be found', NAMED, true]])('%s a question that breaks off says nothing of the hub', async (_, address, here) => {
  if (here) hub.data.state['device'] = { here }
  const page = await lost(address, true)
  expect(page.answers(null, 5, true)).toBe(null)
  vi.advanceTimersByTime(8001)
  expect(page.why()).toBe(null)
})

test('what the app says of its line comes before what the browser says, on every device', async () => {
  const page = await lost(NAMED, false, true)
  expect(page.answers('refused', 5)).toBe('unsure')
  vi.advanceTimersByTime(8001)
  expect(page.why()).toBe('stopped')
  expect(page.answers('off-tailnet', 5)).toBe('no-tailnet')
  expect(page.answers('silent', 13_000)).toBe('asleep')
  // Another network, or none any more: what the app said of the last one is over, and an app that says nothing leaves it to the browser.
  page.browserSays(false)
  expect(page.why()).toBe('offline')
  expect(page.answers(null, 5)).toBe('offline')
  page.browserSays(true)
  expect(page.answers('offline', 5)).toBe('offline')
})

test('of the phone\'s own network the app knows more than its browser', async () => {
  const page = await lost(NAMED, false, true), says = (path: string) => { window.dispatchEvent(new CustomEvent('vocorum:network', { detail: { path } })); return page.why() }
  expect(says('up cellular')).toBe('unsure')
  expect(says('down')).toBe('offline')
  page.browserSays(true)
  expect(says('down')).toBe('offline')
})

// A part of the page that asked the browser itself would be wrong on that computer again.
test('one place asks the browser whether there is a network', () => {
  const web = path.resolve(import.meta.dirname, '../web/src')
  const asks = fs.readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && /navigator\.onLine/.test(fs.readFileSync(path.join(web, file), 'utf8')))
  expect(asks).toEqual(['why-away.ts'])
})
