// One window sends for every window of the app. What becomes of a message has to reach the window it was
// written in: words held back as a likely secret, a refusal, and a Delete pressed elsewhere.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea')
const write = async (p: Page, text: string) => {
  await box(p).fill(text)
  await box(p).press('Enter')
}
const kept = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('outbox:send:')).length)
const rows = (p: Page, mark: string) => p.locator('.messages .message').filter({ hasText: mark })
const onHub = (p: Page, channel: string, mark: string) => p.evaluate(async ([channel, mark]) =>
  ((await (await fetch(`/client/channels/${channel}/messages?limit=50`)).json()) as { messages: Array<{ content: string }> }).messages
    .map(m => m.content).filter(c => c.includes(mark!)), [channel!, mark!])
const secret = (r: Route) => r.fulfill({ status: 409, json: { error: 'This looks like a secret', reason: 'looks_secret', spans: [{ start: 4, end: 15, kind: 'api_key' }] } })

/** Two windows: `here` on one chat, and `there` on another, whose first send is with the hub until `on` is called. */
async function pair(answer: (r: Route) => Promise<void> | void) {
  const here = await f.page('desktop'), site = f.demo.website.id, thread = f.demo.thread.id
  await f.go(here, `#/c/${site}`)
  const there = await here.context().newPage()
  const gate = Promise.withResolvers<void>()
  let busy = true
  await there.route('**/client/channels/*/messages', async r => {
    if (r.request().method() !== 'POST') return r.fallback()
    if (!busy) return answer(r)
    busy = false
    await gate.promise
    return r.fallback()
  })
  // Whichever window has the turn, the hub's word is the same: `here` can come to it as `there` has just had it.
  await here.route('**/client/channels/*/messages', r => r.request().method() === 'POST' ? answer(r) : r.fallback())
  await there.goto(here.url().replace(site, thread))
  await box(there).waitFor()
  await write(there, 'zz-busy')
  await expect.poll(() => kept(there)).toBe(1)
  return { here, there, site, on: () => gate.resolve() }
}

test.skipIf(!behaviour)('words another window had held back as a secret come back to the box they were written in', async () => {
  const { here, there, site, on } = await pair(secret)
  try {
    await write(here, 'key zz-secret-1 here')
    await expect.poll(() => kept(here)).toBe(2)
    on()
    await here.getByText('Send anyway').waitFor({ timeout: 5_000 })
    expect(await box(here).inputValue()).toBe('key zz-secret-1 here')
    expect(await rows(here, 'zz-secret-1').count()).toBe(0)
    expect(await kept(here)).toBe(0)
    await box(here).press('End')
    await box(here).pressSequentially(' next')
    await here.reload()
    await expect.poll(() => box(here).inputValue()).toBe('key zz-secret-1 here next')
    expect(await box(there).inputValue()).toBe('')
    expect(await onHub(here, site, 'zz-secret-1')).toEqual([])
  } finally { await here.context().close() }
}, 60_000)

test.skipIf(!behaviour)('written in a window that has closed since: the words are kept where they were', async () => {
  const { here, there, site, on } = await pair(secret)
  try {
    await write(here, 'key zz-secret-2 here')
    await expect.poll(() => kept(here)).toBe(2)
    await here.close()
    on()
    await expect.poll(() => kept(there)).toBe(0)
    await there.evaluate(id => { location.hash = `#/c/${id}` }, site)
    await expect.poll(() => box(there).inputValue()).toBe('key zz-secret-2 here')
  } finally { await there.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the window is closed at once after Send: the message goes, and its words are not in the box too', async () => {
  const { here, there, site, on } = await pair((r) => r.fallback())
  try {
    await write(here, 'zz-closed')
    await expect.poll(() => kept(here)).toBe(2)
    await here.close()
    on()
    await expect.poll(() => onHub(there, site, 'zz-closed')).toEqual(['zz-closed'])
    await there.evaluate(id => { location.hash = `#/c/${id}` }, site)
    await rows(there, 'zz-closed').waitFor()
    expect(await box(there).inputValue()).toBe('')
  } finally { await there.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the same words typed again while the first are on their way stay in the box, at a new start and with another window opened', async () => {
  const { here, site, on } = await pair((r) => r.fallback())
  try {
    await write(here, 'zz-again')
    await expect.poll(() => kept(here)).toBe(2)
    await expect.poll(() => here.evaluate(() => new Promise<number>((done) => {
      const open = indexedDB.open('vocorum-just-sent')
      open.onsuccess = () => { const all = open.result.transaction('sent').objectStore('sent').count(); all.onsuccess = () => { open.result.close(); done(all.result) } }
    }))).toBe(2)
    expect(await box(here).inputValue()).toBe('')
    await box(here).fill('zz-again')
    await here.reload()
    await rows(here, 'zz-again').waitFor()
    const more = await here.context().newPage()
    await more.goto(here.url())
    await rows(more, 'zz-again').waitFor()
    await more.waitForTimeout(500)
    expect([await box(here).inputValue(), await box(more).inputValue()]).toEqual(['zz-again', 'zz-again'])
    on()
    await expect.poll(() => onHub(here, site, 'zz-again')).toEqual(['zz-again'])
    expect([await box(here).inputValue(), await box(more).inputValue()]).toEqual(['zz-again', 'zz-again'])
  } finally { await here.context().close() }
}, 60_000)

// The page can end as the message is confirmed, before its second copy (just-sent.ts) is taken away.
test.skipIf(!behaviour)('a copy that outlived its message takes nothing out of the box at the next start, and is not sent again', async () => {
  const p = await f.page('desktop')
  const copies = () => p.evaluate(() => new Promise<number>((done) => {
    const open = indexedDB.open('vocorum-just-sent')
    open.onsuccess = () => { const all = open.result.transaction('sent').objectStore('sent').count(); all.onsuccess = () => { open.result.close(); done(all.result) } }
  }))
  let posts = 0
  p.on('request', (r) => { if (r.method() === 'POST' && /\/messages$/.test(r.url())) posts++ })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    for (const next of ['Fix', 'Fix the footer', 'Something else']) {
      await p.evaluate(() => { IDBObjectStore.prototype.delete = (() => {}) as never })
      await write(p, 'Fix the footer')
      await expect.poll(() => kept(p)).toBe(0)
      await expect.poll(copies).toBe(1)
      await box(p).fill(next)
      const before = posts
      await p.reload()
      await box(p).waitFor()
      // The start has looked at it once it is taken away.
      await expect.poll(copies).toBe(0)
      expect([await box(p).inputValue(), posts - before]).toEqual([next, 0])
      await box(p).fill('')
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the window it was written in shows another chat by then: the words and the file come back where the chat is open', async () => {
  const { here, there, site, on } = await pair(secret)
  const file = there.locator('li.upload-tile[aria-label="held.txt"]')
  try {
    await here.locator('.composer input[type=file]').setInputFiles({ name: 'held.txt', mimeType: 'text/plain', buffer: Buffer.from('held') })
    await write(here, 'key zz-secret-3 here')
    await expect.poll(() => kept(here)).toBe(2)
    // While its file goes up it is not yet for the other window to send: this one would, once it is there.
    await expect.poll(() => here.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.startsWith('outbox:send:') && v.includes('"attachments"')))).toBe(true)
    await here.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.thread.id)
    await there.evaluate(id => { location.hash = `#/c/${id}` }, site)
    await expect.poll(() => rows(there, 'zz-secret-3').count()).toBe(1)
    on()
    await there.getByText('Send anyway').waitFor({ timeout: 5_000 })
    expect(await box(there).inputValue()).toBe('key zz-secret-3 here')
    expect(await file.count()).toBe(1)
    expect(await kept(there)).toBe(0)
    await there.reload()
    await file.waitFor()
    expect(await box(there).inputValue()).toBe('key zz-secret-3 here')
    expect(await onHub(there, site, 'zz-secret-3')).toEqual([])
  } finally { await here.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a refusal met by another window marks the message here, and deleting it there takes it away here', async () => {
  const { here, there, site, on } = await pair(r => r.fulfill({ status: 500, json: { error: 'The hub had a fault' } }))
  try {
    await write(here, 'zz-refused words')
    on()
    await expect.poll(() => rows(here, 'zz-refused').getByText('Retry').count(), { timeout: 5_000 }).toBe(1)
    await there.evaluate(id => { location.hash = `#/c/${id}` }, site)
    await rows(there, 'zz-refused').getByText('Delete').click()
    await expect.poll(() => rows(there, 'zz-refused').count()).toBe(0)
    await expect.poll(() => rows(here, 'zz-refused').count(), { timeout: 6_000 }).toBe(0)
    expect(await kept(here)).toBe(0)
  } finally { await here.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a message written in one window stands in the other too, where that chat was read before', async () => {
  const { here, there, site, on } = await pair(r => r.fulfill({ status: 500, json: { error: 'The hub had a fault' } }))
  try {
    await there.evaluate(id => { location.hash = `#/c/${id}` }, site)
    await there.getByPlaceholder('Message #website').waitFor()
    await there.locator('.messages .message').first().waitFor()
    await write(here, 'zz-both windows')
    await expect.poll(() => rows(there, 'zz-both').count(), { timeout: 3_000 }).toBe(1)
    on()
    await rows(there, 'zz-both').getByText('Retry').waitFor({ timeout: 5_000 })
    await here.close()
    await rows(there, 'zz-both').getByText('Delete').click()
    await expect.poll(() => rows(there, 'zz-both').count()).toBe(0)
    expect(await kept(there)).toBe(0)
  } finally { await there.context().close() }
}, 60_000)

test.skipIf(!behaviour)('sent by another window: one message here, and it stays', async () => {
  const { here, site, on } = await pair(r => r.fallback())
  try {
    await write(here, 'zz-plain words')
    on()
    await expect.poll(() => kept(here)).toBe(0)
    await here.waitForTimeout(3_500)
    expect(await rows(here, 'zz-plain').count()).toBe(1)
    expect(await rows(here, 'zz-plain').evaluateAll(all => all.filter(r => r.classList.contains('sending')).length)).toBe(0)
    expect(await onHub(here, site, 'zz-plain')).toEqual(['zz-plain words'])
  } finally { await here.context().close() }
}, 60_000)
