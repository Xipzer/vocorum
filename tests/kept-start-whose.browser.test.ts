// What the app opens on without the hub (kept-start.browser.test.ts): whose it is, what a link or an alert opens on it, and
// who is refused.

import { expect, test } from 'vitest'
import { behaviour } from './fold-kit.ts'
import { pairedDevice, NO_CHAT, rewriteState } from './helpers.ts'
import { f, HUB, start, since, whole, pageKept, putAway, note, card, chat, say, kept } from './kept-start-kit.ts'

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
for (const moved of [false, true]) test.skipIf(!behaviour)(`the hub is another one than what the device kept: ${moved ? 'a chat he went to meanwhile was the other one\'s, and is left' : 'the chat in the address opens all the same'}`, async () => {
  const { p } = await kept()
  const here = `#/c/${f.demo.thread.id}`, answer = Promise.withResolvers<void>()
  await rewriteState(p, (state) => ({ ...state, bot: { ...state.bot, id: '1234567' } }))
  await p.route('**/client/state', async (r) => { await answer.promise; await r.fallback() })
  await p.reload()
  await chat(p).waitFor()
  if (moved) {
    await p.locator(`.channel-list [data-nav="${f.demo.kimaki.id}"]`).first().click()
    await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${f.demo.kimaki.id}`)
  }
  const other = p.waitForResponse('**/client/state')
  answer.resolve()
  await other
  await expect.poll(async () => (await start(p))?.owner.startsWith('1234567:'), { timeout: 12_000 }).toBe(true)
  expect(new URL(p.url()).hash).toBe(moved ? '#/channels' : here)
  if (!moved) await chat(p).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a link to a message leads to it also when the hub is another one than what the device kept', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Linked from outside' })
  const m = await say('The words of the link', thread.id)
  await say(Array.from({ length: 80 }, (_, i) => `Line ${i} after it`).join('\n'), thread.id)
  const { p } = await kept('phone')
  const answer = Promise.withResolvers<void>(), hash = () => new URL(p.url()).hash
  await p.goto('about:blank')
  await rewriteState(p, (state) => ({ ...state, bot: { ...state.bot, id: '1234567' } }))
  await p.route('**/client/state', async (r) => { await answer.promise; await r.fallback() })
  await p.goto(`${f.origin}/#/c/${thread.id}/${m.id}`)
  // Used up by the page that stands on what the device kept.
  await expect.poll(hash).toBe(`#/c/${thread.id}`)
  answer.resolve()
  await expect.poll(async () => (await start(p))?.owner.startsWith('1234567:'), { timeout: 12_000 }).toBe(true)
  await p.locator(`#m-${m.id}`).waitFor()
  await expect.poll(() => p.locator(`#m-${m.id}`).evaluate((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight }), { timeout: 6000 }).toBe(true)
  expect(hash()).toBe(`#/c/${thread.id}`)
  await p.context().close()
}, 60_000)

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

test.skipIf(!behaviour)('the message of an alert is waited for while the read that brings it is still to come', async () => {
  const { p, lose, back } = await kept('phone')
  await p.goto('about:blank'); await lose()
  const m = await say('The words of the alert'); for (const n of [1, 2]) await say(`After it ${n}`)
  let refused = 0
  await p.route(`**/channels/${f.demo.thread.id}/messages?*`, (r) => refused++ < 2 ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.fallback())
  await p.goto(`${f.origin}/#/c/${f.demo.thread.id}/${m.id}`)
  await note(p).waitFor({ timeout: 9000 })
  await back()
  const told = p.getByText('That message is no longer here').waitFor({ timeout: 20_000 }).then(() => 'gone', () => 'nothing')
  await p.locator(`#m-${m.id}`).waitFor({ timeout: 20_000 })
  await expect.poll(() => p.locator(`#m-${m.id}`).evaluate((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight }), { timeout: 6000 }).toBe(true)
  expect(refused).toBeGreaterThan(1)
  expect(await p.getByText('That message is no longer here').count()).toBe(0)
  await p.context().close()
  expect(await told).toBe('nothing')
}, 90_000)

test.skipIf(!behaviour)('an alert whose message was taken back says so once the hub is there, and the chat stands at its newest', async () => {
  const { p, lose, back } = await kept('phone')
  await p.goto('about:blank'); await lose()
  const m = await say('Taken back again'), last = await say('The last words')
  await pairedDevice(f.hub, 'other').then((d) => d.json(`/client/channels/${f.demo.thread.id}/messages/${m.id}`, { method: 'DELETE' }))
  await p.goto(`${f.origin}/#/c/${f.demo.thread.id}/${m.id}`)
  await note(p).filter({ hasText: 'Last updated' }).waitFor({ timeout: 9000 })
  await p.waitForTimeout(1500)
  await back()
  await p.getByText('That message is no longer here').first().waitFor({ timeout: 20_000 })
  await expect.poll(() => p.locator(`#m-${last.id}`).evaluate((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight }), { timeout: 6000 }).toBe(true)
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
  await p.route('**/client/auth/status', (r) => r.fulfill({ status: 403, json: { error: 'This Tailscale account may not use this hub' } }))
  await p.route('**/client/state', (r) => r.fulfill({ status: 403, json: { error: 'This Tailscale account may not use this hub' } }))
  await back()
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
  await p.evaluate(() => { const now = Date.now; Date.now = () => now() + 3 * 3_600_000 })
  await putAway(p)
  await expect.poll(async () => (await since(p))?.write).toBe((await start(p))!.write)
  expect((await since(p))!.at - Date.now()).toBeLessThan(60_000)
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
    // Of what changed since: both go on from the same one.
    const { write } = (await start(p))!
    await Promise.all([putAway(p), putAway(other)])
    await expect.poll(async () => (await since(p))?.write).toBe(write)
    expect([(await start(p))!.write, await whole(p)]).toEqual([write, true])
    for (let n = 0; n < 4; n++) {
      // The device let go of it: both keep all of it anew.
      await p.evaluate(() => new Promise<void>((done) => { const open = indexedDB.open('vocorum-start'); open.onsuccess = () => { const tx = open.result.transaction('start', 'readwrite'); tx.objectStore('start').clear(); tx.oncomplete = () => { open.result.close(); done() } } }))
      await Promise.all([putAway(p), putAway(other)])
      await expect.poll(async () => Boolean(await start(p)), { timeout: 10_000 }).toBe(true)
      await p.waitForTimeout(1500)
      expect(await whole(p), `round ${n}`).toBe(true)
    }
  } finally { await other.close(); await p.context().close() }
}, 90_000)

// The hub got a new address (vocorum setup --name) or was set up again: the app's shell refuses its certificate from then on.
// Before, the open window waited under "Restarting the hub" and then under "Couldn't connect", and never said why.
test.skipIf(!behaviour)('a hub whose certificate changed is said as such, in an open window and at a start over kept chats, and it goes on once it is right', async () => {
  const { p, refuse, back } = await kept()
  const changed = p.getByRole('heading', { name: 'Your hub’s certificate has changed' })
  await refuse(502, { error: "The hub's certificate has changed since this app was paired. If you didn't change the hub, don't continue. Otherwise pair the app again.", reason: 'certificate' })
  await changed.waitFor({ timeout: 25_000 })
  await p.reload()
  await changed.waitFor({ timeout: 6000 })
  await back()
  await chat(p).waitFor({ timeout: 20_000 })
  expect(await changed.count()).toBe(0)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('adding the device again is left in peace, and takes the kept chats only once it is added', async () => {
  const { p, lose, refuse } = await kept()
  await lose()
  await p.reload()
  await chat(p).waitFor({ timeout: 6000 })
  await refuse(502, { error: 'The certificate is another one.', reason: 'certificate' })
  await p.getByRole('button', { name: 'Add this device again' }).click({ timeout: 25_000 })
  const login = p.locator('.login')
  await login.waitFor()
  // The network changed, as when he comes back from the app that shows the code.
  await p.evaluate(() => window.dispatchEvent(new Event('online')))
  await p.waitForTimeout(7000)
  expect([await login.count(), await p.locator('.hub-unreachable').count()]).toEqual([1, 0])
  expect(await start(p)).not.toBe(null)
  await p.context().close()
}, 90_000)

// The app's shell says 401 for a refusal that passes too. What the device kept stands by then, and does not say that he was in.
for (const passes of [true, false]) test.skipIf(!behaviour)(`a start the hub refuses ${passes ? 'once for a moment keeps what the device has' : 'for good leaves none of it, once it is said again'}`, async () => {
  const { p } = await kept()
  const { write } = (await start(p))!
  await p.goto('about:blank')
  let refusals = 0, loads = 0
  await p.route(HUB, async (r) => {
    if (passes && (refusals >= 2 || !/auth\/status|client\/state$/.test(r.request().url()))) return r.continue()
    refusals++
    await new Promise((on) => setTimeout(on, 500))
    await r.fulfill({ status: 401, json: { error: 'This device was signed out of the hub. Pair it again.' } })
  })
  p.on('load', () => { loads++ })
  await p.goto(`${f.origin}/#/c/${f.demo.thread.id}`)
  await chat(p).waitFor()
  await expect.poll(() => refusals).toBeGreaterThanOrEqual(2)
  await p.waitForTimeout(3000)
  expect({ chat: await chat(p).count(), page: await pageKept(p), start: (await start(p))?.write, loads }).toEqual({ chat: 1, page: true, start: write, loads: 1 })
  if (!passes) {
    await p.getByText('Sign in with passkey').waitFor({ timeout: 20_000 })
    await p.getByText('This device was signed out.', { exact: true }).waitFor()
    await p.waitForTimeout(1500)
    expect({ chat: await chat(p).count(), page: await pageKept(p), start: await start(p), loads }).toEqual({ chat: 0, page: false, start: null, loads: 2 })
  }
  await p.context().close()
}, 60_000)

// Last here: the window's device, which every test above shares, is gone after it.
test.skipIf(!behaviour)('an open window whose device is signed out from another one leaves the chat at once, and keeps none of it', async () => {
  const { p } = await kept()
  const device = (await f.hub.store.listDevices()).find((d) => d.name === 'desktop' && !d.revokedAt)!
  const other = await pairedDevice(f.hub, 'other')
  expect((await other.fetch(`/client/devices/${device.id}`, { method: 'DELETE' })).status).toBe(200)
  await p.getByText('Sign in with passkey').waitFor({ timeout: 6000 })
  expect(await chat(p).count()).toBe(0)
  expect(await start(p)).toBe(null)
  await p.context().close()
}, 60_000)
