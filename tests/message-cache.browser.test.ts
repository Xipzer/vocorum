// The chats a device opened lately are kept on it (web/src/message-cache.ts): opened again after
// the app restarted, a chat shows its messages from its first frame, while the hub is still on
// its way, and then shows what the hub has in the same place; signed out, nothing is kept.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ChannelType, type TextChannel, type ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let kept: ThreadChannel
let other: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  kept = await f.demo.kimaki.threads.create({ name: 'Kept on the device' })
  for (let i = 0; i < 30; i++) await kept.send(`Kept line ${i}`)
  other = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  await other.send('Elsewhere.')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const rows = (p: Page) => p.locator('.chat .messages .message')
const keptDb = (p: Page) => p.evaluate(() => new Promise<number>((resolve) => {
  const r = indexedDB.open('vocorum-messages')
  r.onsuccess = () => {
    const db = r.result
    if (!db.objectStoreNames.contains('pages')) { db.close(); return resolve(0) }
    const c = db.transaction('pages').objectStore('pages').count()
    c.onsuccess = () => { db.close(); resolve(c.result) }
    c.onerror = () => { db.close(); resolve(-1) }
  }
  r.onerror = () => resolve(-1)
}))

test.skipIf(!behaviour)('a short chat this device kept from its first message on opens with its start above it, and no grey rows for what is not there', async () => {
  const short = (await f.demo.website.guild.channels.create({ name: 'short-notes', type: ChannelType.GuildText })) as TextChannel
  const first = await short.send('The first line.'), gone = await short.send('A line that goes.')
  await short.send('The second line.')
  const p = await f.page('desktop')
  await f.go(p, `#/c/${short.id}`)
  await rows(p).filter({ hasText: 'The second line.' }).waitFor()
  await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await p.route(`**/client/channels/${short.id}/messages*`, async (r) => { await held; await r.continue() })
  await p.addInitScript(() => {
    const grey: string[] = []
    Object.assign(window, { grey })
    const look = () => {
      if (document.querySelector('.chat .messages .message') && document.querySelector('.chat .history-skeleton')) grey.push('rows')
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  const start = p.getByRole('heading', { name: 'Welcome to #short-notes!' })
  try {
    await p.reload()
    await rows(p).filter({ hasText: 'The second line.' }).waitFor()
    await start.waitFor({ timeout: 2000 })
    expect(await p.evaluate(() => (window as unknown as { grey: string[] }).grey.length)).toBe(0)
    // Long gone on from there: the hub's newest page does not reach it, and what is between is asked for.
    for (let i = 0; i < 60; i++) await short.send(`Later line ${i}`)
    // What it kept of before that page is asked for again: it was edited and deleted while the app was closed.
    await first.edit('The first line, edited.')
    await gone.delete()
    release()
    await rows(p).filter({ hasText: 'Later line 59' }).waitFor()
    await p.unroute(`**/client/channels/${short.id}/messages*`)
    await expect.poll(async () => {
      await p.locator('.chat .messages').evaluate((el) => { el.scrollTop = 0 })
      return start.isVisible()
    }, { timeout: 15_000, interval: 300 }).toBe(true)
    await rows(p).getByText('The first line, edited.').waitFor()
    expect(await rows(p).filter({ hasText: 'A line that goes.' }).count()).toBe(0)
    for (const text of ['The second line.', 'Later line 0', 'Later line 30']) expect(await rows(p).getByText(text, { exact: true }).count()).toBe(1)
  } finally { release(); await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a chat this device opened before shows from its first frame, then what the hub has, and nothing is kept after sign-out', async () => {
  // A device of its own: this test signs it out at the end.
  const p = await f.page({ width: 1440, height: 900 })
  await p.addInitScript(() => {
    const read = IDBIndex.prototype.getAll
    IDBIndex.prototype.getAll = function (...args) {
      if (this.objectStore.transaction.db.name === 'vocorum-messages') performance.mark('full-page-read')
      return read.apply(this, args)
    }
  })
  await f.go(p, `#/c/${kept.id}`)
  await rows(p).filter({ hasText: 'Kept line 29' }).waitFor()
  // Kept a moment after it shows.
  await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
  // Opening the cache reads the saved messages once. Saving a page needs only eviction metadata.
  expect(await p.evaluate(() => performance.getEntriesByName('full-page-read').length)).toBe(1)
  await f.go(p, `#/c/${other.id}`)
  await rows(p).filter({ hasText: 'Elsewhere.' }).waitFor()

  // Meanwhile a message arrives that this device has not seen.
  await kept.send('Arrived while away')
  // The app starts again (memory empty) and the hub is slow to answer that chat.
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await p.route(`**/client/channels/${kept.id}/messages*`, async (r) => { await held; await r.continue() })
  await p.reload()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  // Every frame from the moment it is opened: was a kept message on screen, or the skeleton?
  // The previous chat can still be on screen after the route changes.
  // Record the actual heading and rows in the same animation frame.
  type Frame = { title: string; rows: number; last: boolean; loading: boolean }
  await p.evaluate(() => {
    const seen: Frame[] = []
    ;(window as unknown as { __frames: typeof seen }).__frames = seen
    const tick = () => {
      const chat = document.querySelector('.chat')
      seen.push({
        title: chat?.querySelector('.title-text')?.textContent ?? '',
        rows: chat?.querySelectorAll('.messages .message').length ?? 0,
        last: !!chat?.querySelector('.messages')?.textContent?.includes('Kept line 29'),
        loading: !!chat?.querySelector('.history-skeleton[aria-label="Loading messages"]'),
      })
      if (seen.length < 400) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, kept.id)
  await rows(p).filter({ hasText: 'Kept line 29' }).waitFor({ timeout: 3000 })
  await p.waitForFunction(() => (window as unknown as { __frames: Frame[] }).__frames.some(f => f.title === 'Kept on the device'))
  const frames = await p.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)
  const first = frames.find(f => f.title === 'Kept on the device')
  expect(first).toEqual({ title: 'Kept on the device', rows: 30, last: true, loading: false })
  expect(await rows(p).filter({ hasText: 'Arrived while away' }).count()).toBe(0)
  // The hub answers: what it has takes its place, the new message included, the kept ones once each.
  release()
  await rows(p).filter({ hasText: 'Arrived while away' }).waitFor()
  expect(await rows(p).filter({ hasText: 'Kept line 29' }).count()).toBe(1)
  await p.unroute(`**/client/channels/${kept.id}/messages*`)

  // Signed out: the kept chats go with the session. (Its own device: the fold's shared session stays.)
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'Log Out' }).click()
  await p.getByRole('dialog', { name: 'Log Out' }).getByRole('button', { name: 'Log Out' }).click()
  await p.getByLabel('Pairing code').waitFor()
  expect(await keptDb(p)).toBe(0)
  await p.context().close()
})

// A phone at launch can take longer than the chat waits to read what it kept. The kept page came too late
// then and was never drawn for that opening: a skeleton until the hub answered, or "Could not load messages".
test.skipIf(!behaviour)('a kept chat shows as soon as the device has read it, though the read is slow and the hub silent', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${kept.id}`)
    await rows(p).filter({ hasText: 'Kept line 29' }).waitFor()
    await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
    await p.addInitScript(() => {
      const open = IDBFactory.prototype.open
      IDBFactory.prototype.open = function (...args) {
        const request = open.apply(this, args)
        if (args[0] !== 'vocorum-messages') return request
        let heard: ((e: Event) => void) | null = null
        Object.defineProperty(request, 'onsuccess', { set: (run) => { heard = run } })
        request.addEventListener('success', (e) => setTimeout(() => { performance.mark('kept-read'); heard?.(e) }, 1200))
        return request
      }
    })
    let asked = 0
    await p.route(`**/client/channels/${kept.id}/messages*`, () => { asked++ })
    await p.reload()
    await rows(p).filter({ hasText: 'Kept line 29' }).waitFor({ timeout: 6000 })
    expect(await p.evaluate(() => performance.getEntriesByName('kept-read').length)).toBe(1)
    // The hub was asked before the read ended, and again for the catch-up.
    expect(asked).toBeGreaterThanOrEqual(2)
    await p.unroute(`**/client/channels/${kept.id}/messages*`)
  } finally { await p.context().close() }
}, 60_000)

// Kept at most every 1.5 s: put away sooner, the app's newest page was not kept.
test.skipIf(!behaviour)('a chat read just before the app is put away is kept', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    const t = await f.demo.kimaki.threads.create({ name: 'Read in passing' })
    await t.send('Seen for a moment.')
    await f.go(p, `#/c/${t.id}`)
    await rows(p).filter({ hasText: 'Seen for a moment.' }).waitFor()
    await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
    await t.send('And one more before leaving.')
    await rows(p).filter({ hasText: 'And one more before leaving.' }).waitFor()
    await p.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const texts = () => p.evaluate((id) => new Promise<string>((resolve) => {
      const r = indexedDB.open('vocorum-messages')
      r.onsuccess = () => {
        const all = r.result.transaction('pages').objectStore('pages').getAll()
        all.onsuccess = () => { r.result.close(); resolve(JSON.stringify(all.result.find((e: { channelId: string }) => e.channelId === id)?.messages ?? '')) }
      }
    }), t.id)
    await expect.poll(texts, { timeout: 600 }).toContain('And one more before leaving.')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat the hub refuses does not come up from the device after the refusal', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${kept.id}`)
    await rows(p).filter({ hasText: 'Kept line 29' }).waitFor()
    await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
    await p.addInitScript(() => {
      const open = IDBFactory.prototype.open
      IDBFactory.prototype.open = function (...args) {
        const request = open.apply(this, args)
        if (args[0] !== 'vocorum-messages') return request
        let heard: ((e: Event) => void) | null = null
        Object.defineProperty(request, 'onsuccess', { set: (run) => { heard = run } })
        request.addEventListener('success', (e) => {
          const late = setInterval(() => { if ('refused' in window) { clearInterval(late); performance.mark('kept-read'); heard?.(e) } }, 50)
        })
        return request
      }
    })
    await p.route(`**/client/channels/${kept.id}/messages*`, (r) => r.fulfill({ status: 403, contentType: 'application/json', body: '{"message":"Missing Access","code":50001}' }))
    // The device's copy comes after the hub's no, however slow this computer is.
    const refused = p.waitForResponse((r) => r.status() === 403 && r.url().includes(`/client/channels/${kept.id}/messages`))
    await p.reload()
    await refused
    await p.waitForTimeout(300)
    await p.evaluate(() => Object.assign(window, { refused: true }))
    await p.waitForFunction(() => performance.getEntriesByName('kept-read').length === 1)
    await p.waitForTimeout(500)
    expect(await rows(p).filter({ hasText: 'Kept line' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// Every kept page counted as one with earlier messages, so a short chat opened again showed loading
// lines above its first message, which jumped as the hub's answer put the chat's beginning there.
test.skipIf(!behaviour)('a kept chat that is whole shows its beginning at once, and its first message stays where it is', async () => {
  const short = await f.demo.kimaki.threads.create({ name: 'Short and whole' })
  await short.send('The only line here')
  const p = await f.page('phone', {}, { touch: true })
  await f.go(p, `#/c/${short.id}`)
  const line = rows(p).filter({ hasText: 'The only line here' })
  await line.waitFor()
  await p.waitForTimeout(1800)
  await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)

  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await p.route(`**/client/channels/${short.id}/messages*`, async (r) => { await held; await r.continue() })
  await p.reload()
  await line.waitFor()
  await p.waitForTimeout(500)
  const top = () => line.evaluate((el) => Math.round(el.getBoundingClientRect().top))
  const before = await top()
  expect(await p.locator('.chat .history-skeleton, .chat .fetching-room').count()).toBe(0)
  const answered = p.waitForResponse((r) => r.url().includes(`/client/channels/${short.id}/messages`))
  release()
  await answered
  await p.waitForTimeout(500)
  expect(await top()).toBe(before)
}, 60_000)
