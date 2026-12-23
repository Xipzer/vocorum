// The hub's last answer kept on the device in its pieces (web/src/kept-answer.ts): the app's next start asks only for
// what changed, the pieces and their order always agree, nothing older stays among them, and it goes with a sign-out.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 40; i++) await f.demo.kimaki.threads.create({ name: `Kept thread ${i}` })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Shelf = { owner: string; at: number; named: string[]; held: string[]; text: string }
/** What lies on the device: the pieces its order names, those that are there, and all their words. */
const shelf = (p: Page) => p.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'vocorum-start')) return null
  return new Promise<Shelf | null>((done) => {
    const open = indexedDB.open('vocorum-start')
    open.onerror = () => done(null)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('answer')) { db.close(); return done(null) }
      const store = db.transaction('answer').objectStore('answer'), head = store.get('order'), keys = store.getAllKeys(), all = store.getAll()
      all.onsuccess = () => {
        db.close()
        done(head.result ? { owner: head.result.owner, at: head.result.at, named: head.result.order.map(String).sort(), held: keys.result.map(String).filter((k) => k !== 'order').sort(), text: JSON.stringify(all.result) } : null)
      }
    }
  })
})
const asks = (p: Page) => {
  const list: string[] = []
  p.on('request', (r) => { if (r.url().endsWith('/client/state')) list.push(r.headers()['x-vocorum-state'] ?? '') })
  return list
}
async function open(hash = `#/c/${f.demo.thread.id}`) {
  const p = await f.page('desktop')
  await f.go(p, hash)
  await p.getByText('The reducer skipped turns with').waitFor()
  await expect.poll(() => shelf(p), { timeout: 15_000 }).not.toBe(null)
  return p
}

test.skipIf(!behaviour)('the next start says what is held and gets the rest; what it no longer names is off the device', async () => {
  const p = await open(), room = await f.demo.kimaki.guild.channels.create({ name: 'before-the-change', type: 0, parent: f.demo.kimaki.parentId })
  try {
    await p.reload()
    await expect.poll(async () => (await shelf(p))!.text.includes('before-the-change'), { timeout: 15_000 }).toBe(true)
    await p.goto('about:blank')
    await room.setName('after-the-change')
    const since = asks(p), answer = p.waitForResponse((r) => r.url().endsWith('/client/state'))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const reply = await (await answer).json()
    expect(since[0]).toMatch(/^v3\.\d{4}\.[\w-]{40,}$/)
    expect(reply.channels).toBeUndefined()
    expect(JSON.stringify(reply)).toContain('after-the-change')
    expect(reply.checkpoint.pieces.threads.some((ref: unknown) => typeof ref === 'number' || typeof (ref as unknown[])[0] === 'number')).toBe(true)
    await p.locator('.sidebar .channel', { hasText: 'after-the-change' }).waitFor()
    await expect.poll(async () => (await shelf(p))!.text.includes('after-the-change'), { timeout: 15_000 }).toBe(true)
    const now = (await shelf(p))!
    expect(now.text).not.toContain('before-the-change')
    expect(now.held).toEqual(now.named)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('two windows that keep it at the same moment leave one whole answer', async () => {
  const p = await open(), other = await p.context().newPage()
  try {
    await f.go(other, `#/c/${f.demo.website.id}`)
    for (let n = 0; n < 3; n++) {
      const before = (await shelf(p))!.at
      await f.demo.kimaki.threads.create({ name: `Between them ${n}` })
      await Promise.all([p.reload(), other.reload()])
      await expect.poll(async () => (await shelf(p))!.at > before, { timeout: 15_000 }).toBe(true)
      await p.waitForTimeout(1500)
      const now = (await shelf(p))!
      expect(now.held, `round ${n}`).toEqual(now.named)
      expect(now.text).toContain(`Between them ${n}`)
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('signed out in another window half-way through the write: nothing of it stays', async () => {
  const p = await f.page('desktop')
  try {
    await p.addInitScript(() => {
      const put = IDBObjectStore.prototype.put
      let n = 0
      IDBObjectStore.prototype.put = function (...a: [unknown, IDBValidKey?]) {
        // The sign-out of another window: he is forgotten first, then the database asked for.
        if (this.name === 'answer' && ++n === 4) { (window as unknown as { cut: boolean }).cut = true; localStorage.removeItem('messagesOwner') }
        return put.apply(this, a as never)
      }
    })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.waitForFunction(() => (window as unknown as { cut?: boolean }).cut, null, { timeout: 15_000 })
    await p.waitForTimeout(800)
    expect(await shelf(p)).toBe(null)
    expect(await p.evaluate(() => new Promise((done) => { const o = indexedDB.open('vocorum-start'); o.onsuccess = () => { o.result.transaction('answer').objectStore('answer').count().onsuccess = (e) => { o.result.close(); done((e.target as IDBRequest).result) } } }))).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what was kept of another person is not told to the hub; a sign-out takes it all', async () => {
  const p = await open()
  try {
    await p.goto('about:blank')
    const since = asks(p)
    await p.addInitScript(() => { if (!sessionStorage.getItem('once')) { sessionStorage.setItem('once', '1'); localStorage.setItem('messagesOwner', '1:2') } })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    expect(since[0]).toBe('v3')
    await expect.poll(async () => (await shelf(p))?.owner, { timeout: 15_000 }).not.toBe('1:2')
    await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false } }))
    await p.reload()
    await expect.poll(() => shelf(p), { timeout: 10_000 }).toBe(null)
  } finally { await p.context().close() }
}, 60_000)
