// The app opened with no hub in reach: on a device he is signed in on it opens on what the device kept
// (kept-start.ts and message-cache.ts), says how old that is, and what he writes waits and goes once.
// Before, it showed only "Can't reach the hub". Nobody else is ever shown it, and it goes with a sign-out.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, NO_CHAT } from './helpers.ts'

let f: Fold
const shots = process.env['HUB_SCREENSHOTS']
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const HUB = '**/client/**'
type Kept = { owner: string; at: number; write: string }
/** The head of what the device kept; `put`: kept in its place first. */
const start = (p: Page, put?: Kept) => p.evaluate(async (put) => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-start')) return null
  return new Promise<Kept | null>((done) => {
    const open = indexedDB.open('vocorum-start')
    open.onerror = () => done(null)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('start')) { db.close(); return done(null) }
      const store = db.transaction('start', put ? 'readwrite' : 'readonly').objectStore('start')
      if (put) store.put(put, 'last')
      const row = store.get('last')
      row.onsuccess = () => { db.close(); done(row.result ?? null) }
    }
  })
}, put)
/** Whether every piece the head names is there. */
const whole = (p: Page) => p.evaluate(() => new Promise<boolean>((done) => {
  const open = indexedDB.open('vocorum-start')
  open.onsuccess = () => {
    const store = open.result.transaction('start').objectStore('start')
    store.get('last').onsuccess = (e) => {
      const head = (e.target as IDBRequest).result as { write: string; pieces: number }
      store.count(IDBKeyRange.bound([head.write], [head.write, []])).onsuccess = (n) => { open.result.close(); done((n.target as IDBRequest).result === head.pieces) }
    }
  }
}))
/** Put away, over a minute after it was last kept: more often it is not. */
const putAway = (p: Page) => p.evaluate(() => {
  const now = performance.now.bind(performance)
  performance.now = () => now() + 120_000
  window.dispatchEvent(new Event('pagehide'))
})
const note = (p: Page) => p.locator('.offline-notice')
const card = (p: Page) => p.getByRole('heading', { name: "Can't reach the hub" })
const chat = (p: Page) => p.getByText('The reducer skipped turns with')
/** Written from another device of his. */
const say = (content: string, channel = f.demo.thread.id) => pairedDevice(f.hub, 'other').then((d) => d.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })) as Promise<{ id: string }>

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
  // Put away later it is written anew; signed out, it is not.
  const { write } = (await start(p))!
  await putAway(p)
  await expect.poll(async () => (await start(p))!.write).not.toBe(write)
  await p.evaluate(() => {
    localStorage.removeItem('messagesOwner')
    return new Promise((done) => { const r = indexedDB.deleteDatabase('vocorum-start'); r.onsuccess = r.onerror = r.onblocked = done })
  })
  await putAway(p)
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

// An alert is most often pressed on a phone whose private network is still waking: the app starts on what it
// kept while the hub is on its way.
test.skipIf(!behaviour)('an alert pressed on a cold start with a hub that comes late lands on its message', async () => {
  const { p, lose, back } = await kept('phone')
  await p.goto('about:blank'); await lose()
  const m = await say('The words of the alert'); for (const n of [1, 2]) await say(`After it ${n}`)
  await p.goto(`${f.origin}/#/c/${f.demo.thread.id}/${m.id}`)
  await note(p).filter({ hasText: 'Last updated' }).waitFor({ timeout: 9000 })
  await p.waitForTimeout(3000)
  await back()
  await p.locator(`#m-${m.id}`).waitFor({ timeout: 20_000 })
  await expect.poll(() => p.locator(`#m-${m.id}`).evaluate((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight }), { timeout: 6000 }).toBe(true)
  expect(await p.locator('.snackbar').count()).toBe(0)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('an alert of a chat the device does not know yet opens it once the hub is there', async () => {
  const { p, lose, back } = await kept('phone')
  await p.goto('about:blank'); await lose()
  const made = await f.demo.kimaki.threads.create({ name: 'quite-new' })
  await say('First words of a new thread', made.id)
  await p.goto(`${f.origin}/#/c/${made.id}`)
  await note(p).filter({ hasText: 'Last updated' }).waitFor({ timeout: 9000 })
  await p.waitForTimeout(2000)
  expect(await p.getByText('Channel unavailable').count()).toBe(0)
  await back()
  await p.getByText('First words of a new thread').first().waitFor({ timeout: 20_000 })
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a hub that is back and refuses him says so', async () => {
  const { p, lose, back } = await kept('phone')
  await lose(); await p.reload()
  await note(p).filter({ hasText: 'Last updated' }).waitFor({ timeout: 9000 })
  await back()
  await p.route('**/client/auth/status', (r) => r.fulfill({ status: 403, json: { error: 'This Tailscale account may not use this hub' } }))
  await p.route('**/client/state', (r) => r.fulfill({ status: 403, json: { error: 'This Tailscale account may not use this hub' } }))
  await p.getByText('may not use this hub').waitFor({ timeout: 15_000 })
  expect(await chat(p).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('what he read after the last save is still read, and is still told', async () => {
  const { p, lose, back } = await kept('desktop')
  const id = f.demo.thread.id
  const before = (await start(p))!
  // Read since, and told to the hub.
  const one = await f.demo.thread.send('Read and told')
  await expect.poll(async () => (await f.hub.store.readState(f.owner))[id], { timeout: 10_000 }).toBe(one.id)
  // Read, and never told: the hub went just then.
  await p.route('**/client/**', (r) => r.request().method() === 'GET' ? r.fallback() : r.abort())
  const two = await f.demo.thread.send('Read and not told')
  await p.getByText('Read and not told').waitFor()
  const journal = () => p.evaluate((id) => Object.entries(localStorage).filter(([k]) => k.startsWith('pendingReads:') && k.includes(id)).map(([, v]) => JSON.parse(v)), id)
  await expect.poll(async () => (await journal()).some((r) => r.at === two.id), { timeout: 8000 }).toBe(true)
  expect((await f.hub.store.readState(f.owner))[id]).toBe(one.id)
  // The computer went off: what the app writes as it is closed is never written.
  await p.unroute('**/client/**'); await lose()
  await start(p, before)
  await p.evaluate(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a) { if (this.name === 'start') throw new Error('off'); return put.apply(this, a as [any, any]) } })
  await p.goto('about:blank'); await p.goto(`${f.origin}/${NO_CHAT}`)
  await note(p).filter({ hasText: 'Last updated' }).waitFor({ timeout: 9000 })
  await back()
  await expect.poll(async () => (await f.hub.store.readState(f.owner))[id], { timeout: 15_000 }).toBe(two.id)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('what it was last told is as old as the hub\'s last word, not as the moment the app was put away', async () => {
  const { p, lose } = await kept()
  await lose()
  const { write } = (await start(p))!
  await p.evaluate(() => { const now = Date.now; Date.now = () => now() + 3 * 3_600_000 })
  await putAway(p)
  await expect.poll(async () => (await start(p))!.write).not.toBe(write)
  expect((await start(p))!.at - Date.now()).toBeLessThan(60_000)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('signed out in another window just as this one keeps it: nothing is left', async () => {
  const { p } = await kept()
  await p.evaluate(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name, v) {
      if (name === 'vocorum-start') { IDBFactory.prototype.open = open; localStorage.removeItem('messagesOwner'); this.deleteDatabase(name) }
      return open.call(this, name, v)
    }
  })
  await putAway(p)
  await p.waitForTimeout(1000)
  expect(await start(p)).toBe(null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('two windows put away at the same moment leave one whole start, not a half of each', async () => {
  const { p } = await kept()
  const other = await p.context().newPage()
  try {
    await f.go(other, `#/c/${f.demo.thread.id}`)
    await chat(other).waitFor()
    for (let n = 0; n < 4; n++) {
      const before = (await start(p))!.write
      await Promise.all([putAway(p), putAway(other)])
      await expect.poll(async () => (await start(p))!.write !== before, { timeout: 10_000 }).toBe(true)
      await p.waitForTimeout(1500)
      expect(await whole(p), `round ${n}`).toBe(true)
    }
  } finally { await other.close(); await p.context().close() }
}, 90_000)
