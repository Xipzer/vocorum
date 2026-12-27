// In a browser on the hub's own computer no network lies between the page and the hub: that there is none is not why the hub
// does not answer, and an agent's page is not taken from an address that nothing has answered from. Whoever sets a hub up
// opens it there first.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

const PAGES = 'https://pages.example.test:8443', NETWORK = 'Check this device is on your network.'
vi.mock('react', () => ({ useSyncExternalStore: (_: unknown, now: () => unknown) => now() }))
vi.mock('../web/src/api.ts', () => ({ onMissed: () => {} }))
vi.mock('../web/src/store.ts', () => ({ store: { subscribe: () => () => {}, data: { state: { pages_origin: PAGES }, online: false, eventsClosed: true } } }))
afterEach(() => { vi.unstubAllGlobals() })

/** A page at `address` whose hub is gone: why, as it says, where it takes an agent's page from, and what who signs in there is told to look at. It had
 *  a page from the pages' own address before. */
async function lost(address: string, onLine: boolean, app = false) {
  vi.resetModules()
  vi.stubGlobal('location', new URL(address))
  vi.stubGlobal('navigator', { onLine, userAgent: '' })
  vi.stubGlobal('localStorage', { getItem: () => PAGES })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: () => 0, clearTimeout: () => {} }, app && { __TAURI_INTERNALS__: {} }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: () => ({ setAttribute: () => {} }), body: { append: () => {} } }))
  const { useWhyAway } = await import('../web/src/why-away.ts'), { pagesOrigin } = await import('../web/src/page-address.ts'), { loginError } = await import('../web/src/login.ts')
  window.dispatchEvent(new Event(onLine ? 'online' : 'offline'))
  return { why: useWhyAway(), pages: pagesOrigin(), look: loginError(new TypeError('Failed to fetch')).replace("Can't reach the hub. ", '') }
}

test.each(['http://localhost:4300/', 'http://127.0.0.1:4300/', 'http://127.0.0.2:4300/', 'http://[::1]:4300/'])('at %s a missing network is no reason', async (address) => {
  expect(await lost(address, false)).toEqual({ why: null, pages: null, look: 'Check that Vocorum is running on this computer.' })
})

test.each(['https://hub.example.test/', 'http://192.0.2.7:4300/', 'https://localhost.example.test/', 'https://127.0.0.1.example.test/'])('at %s, on another device, it is', async (address) => {
  expect(await lost(address, false)).toEqual({ why: 'offline', pages: PAGES, look: NETWORK })
  expect(await lost(address, true)).toEqual({ why: null, pages: null, look: NETWORK })
})

test('nor does anything change in the app, whose pages have such an address on every device', async () => {
  expect(await lost('hub://localhost/', false, true)).toEqual({ why: 'offline', pages: null, look: NETWORK })
  expect(await lost('hub://localhost/', true, true)).toEqual({ why: null, pages: null, look: NETWORK })
})

// A part of the page that asked the browser itself would be wrong on that computer again.
test('one place asks the browser whether there is a network', () => {
  const web = path.resolve(import.meta.dirname, '../web/src')
  const asks = fs.readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && /navigator\.onLine/.test(fs.readFileSync(path.join(web, file), 'utf8')))
  expect(asks).toEqual(['native.ts'])
})
