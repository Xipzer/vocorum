// The app opened with no hub in reach: on a device he is signed in on it opens on what the device kept
// (kept-start.ts and message-cache.ts), says how old that is, and what he writes waits and goes once.
// Before, it showed only "Can't reach the hub". Nobody else is ever shown it, and it goes with a sign-out.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const shots = process.env['HUB_SCREENSHOTS']
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const HUB = '**/client/**'
const start = (p: Page) => p.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-start')) return null
  return new Promise<{ owner: string; at: number } | null>((done) => {
    const open = indexedDB.open('vocorum-start')
    open.onerror = () => done(null)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('start')) { db.close(); return done(null) }
      const row = db.transaction('start').objectStore('start').get('last')
      row.onsuccess = () => { db.close(); done(row.result ?? null) }
    }
  })
})
const note = (p: Page) => p.locator('.offline-notice')
const card = (p: Page) => p.getByRole('heading', { name: "Can't reach the hub" })
const chat = (p: Page) => p.getByText('The reducer skipped turns with')

/** A page that was open on the thread with the hub there, and then lost it. */
async function kept(size: 'desktop' | 'phone' = 'desktop') {
  const p = await f.page(size)
  let away = false
  await p.routeWebSocket('**/client/events', (client) => { if (away) client.close(); else client.connectToServer() })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await chat(p).waitFor()
  await expect.poll(async () => Boolean(await start(p)), { timeout: 12_000 }).toBe(true)
  await p.waitForTimeout(1800) // the chat's own page (message-cache.ts)
  return { p, lose: async () => { away = true; await p.route(HUB, (r) => r.abort()) }, back: async () => { away = false; await p.unroute(HUB) } }
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`with no hub in reach the app opens on his last chat, and what he writes goes once when it is back (${size})`, async () => {
  const { p, lose, back } = await kept(size)
  await lose()
  await p.reload()
  await chat(p).waitFor({ timeout: 6000 })
  await note(p).filter({ hasText: /Couldn’t connect to the hub\. Last updated \d/ }).waitFor()
  expect(await card(p).count()).toBe(0)
  const words = `Written with no hub ${size}`
  await p.locator('.footer textarea').fill(words)
  if (size === 'desktop') await p.locator('.footer textarea').press('Enter')
  else await p.getByRole('button', { name: 'Send', exact: true }).click()
  await p.getByText(words).first().waitFor()
  // Said once, at the top, and in full: no second notice over the box, on what he just wrote.
  expect(await p.locator('.snackbar').count()).toBe(0)
  expect(await note(p).evaluate((n) => [...n.querySelectorAll('span')].some((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline'))).toBe(false)
  // Nothing drawn from the device pretends to be live.
  expect(await p.locator('.presence.online, .st.busy, .typing').count()).toBe(0)
  if (shots) await p.screenshot({ path: `${shots}/kept-start-${size}.png` })
  const sent = () => f.hub.twin.prisma.message.count({ where: { content: words } })
  expect(await sent()).toBe(0)
  await back()
  await expect.poll(sent, { timeout: 20_000 }).toBe(1)
  await expect.poll(() => note(p).count(), { timeout: 20_000 }).toBe(0)
  await chat(p).waitFor()
  await p.waitForTimeout(1500)
  expect(await sent()).toBe(1)
  expect(await p.locator('.message').filter({ hasText: words }).count()).toBeGreaterThan(0)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a hub that does not answer is not waited for, and one that is only slow does not open on old lists that then change', async () => {
  const { p } = await kept()
  // Four seconds slow: the app opens once, on the hub's own answer.
  await p.route(HUB, async (r) => { await new Promise((done) => setTimeout(done, 4000)); await r.fallback() })
  await p.addInitScript(() => new MutationObserver(() => { if (document.querySelector('.offline-age')) document.documentElement.dataset['kept'] = 'shown' }).observe(document, { childList: true, subtree: true }))
  await p.reload()
  await p.locator('.footer textarea').waitFor({ timeout: 15_000 })
  expect(await p.evaluate(() => document.documentElement.dataset['kept'])).toBe(undefined)
  await p.unroute(HUB)
  await p.route(HUB, () => {})
  await p.reload()
  await chat(p).waitFor({ timeout: 9000 })
  await note(p).filter({ hasText: 'Last updated' }).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a device signed out meanwhile shows it no longer than until the hub says so, and keeps none of it', async () => {
  const { p, lose, back } = await kept()
  await lose()
  await p.reload()
  await chat(p).waitFor({ timeout: 6000 })
  await back()
  await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  await p.route('**/client/state', (r) => r.fulfill({ status: 401, json: { error: 'Sign in' } }))
  await p.getByText('Sign in with passkey').waitFor({ timeout: 15_000 })
  expect(await chat(p).count()).toBe(0)
  expect(await start(p)).toBe(null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a window left open after a sign-out in another writes nothing back', async () => {
  const { p } = await kept()
  // Put away two minutes later, it is written anew; signed out, it is not.
  const { at } = (await start(p))!
  await p.evaluate(() => {
    const now = performance.now.bind(performance)
    let later = 120_000
    performance.now = () => now() + later
    window.addEventListener('pagehide', () => { later += 120_000 }, { capture: true })
  })
  await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect.poll(async () => (await start(p))!.at).toBeGreaterThan(at)
  await p.evaluate(() => {
    localStorage.removeItem('messagesOwner')
    return new Promise((done) => { const r = indexedDB.deleteDatabase('vocorum-start'); r.onsuccess = r.onerror = r.onblocked = done })
  })
  await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await p.waitForTimeout(800)
  expect(await start(p)).toBe(null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('another person, one from over two weeks ago, or half of it, is not shown', async () => {
  const { p, lose } = await kept()
  await lose()
  const owner = await p.evaluate(() => localStorage.getItem('messagesOwner')!)
  await p.addInitScript(() => localStorage.setItem('messagesOwner', '20:999'))
  await p.reload()
  await card(p).waitFor()
  expect(await chat(p).count()).toBe(0)
  // Nor half of it: a piece is missing.
  await p.addInitScript(([who]) => localStorage.setItem('messagesOwner', who!), [owner])
  await p.evaluate(() => new Promise((done) => {
    const open = indexedDB.open('vocorum-start')
    open.onsuccess = () => {
      const tx = open.result.transaction('start', 'readwrite'), store = tx.objectStore('start'), keys = store.getAllKeys()
      keys.onsuccess = () => void store.delete(keys.result.find((k) => Array.isArray(k))!)
      tx.oncomplete = () => { open.result.close(); done(null) }
    }
  }))
  await p.reload()
  await card(p).waitFor()
  expect(await chat(p).count()).toBe(0)
  await p.addInitScript(([who]) => {
    localStorage.setItem('messagesOwner', who!)
    const now = Date.now
    Date.now = () => now() + 15 * 86_400_000
  }, [owner])
  await p.reload()
  await card(p).waitFor()
  expect(await chat(p).count()).toBe(0)
  await p.context().close()
}, 60_000)
