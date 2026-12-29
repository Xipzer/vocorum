// iOS stops the storage of the page some milliseconds after the app was put away: what is on its way there by then is kept, and what
// still waits for an answer stands still until he is back, and is undone. So all that is saved at leaving goes there at once.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

/** The storage as it is once `window.stopped` is set: nothing is begun any more, and what had not been sent whole is undone. */
const storageStops = (p: Page) => p.addInitScript(() => {
  const { transaction } = IDBDatabase.prototype, { commit } = IDBTransaction.prototype, { open } = IDBFactory.prototype
  const begun = new Set<IDBTransaction>(), refused = () => new DOMException('The storage has stopped', 'InvalidStateError')
  const here = Object.assign(window as unknown as { stopped: boolean; stop: () => void; look: <T>(look: () => T) => T }, {
    stopped: false,
    stop: () => { here.stopped = true; for (const tx of begun) try { tx.abort() } catch { /* over already */ } },
    look: <T,>(look: () => T) => { const was = here.stopped; here.stopped = false; try { return look() } finally { here.stopped = was } },
  })
  IDBDatabase.prototype.transaction = function (...how) {
    if (here.stopped) throw refused()
    const tx = transaction.apply(this, how)
    begun.add(tx)
    tx.addEventListener('complete', () => begun.delete(tx))
    return tx
  }
  IDBTransaction.prototype.commit = function () { begun.delete(this); commit.call(this) }
  IDBFactory.prototype.open = function (...how) { if (here.stopped) throw refused(); return open.apply(this, how) }
})
const kept = (p: Page) => p.evaluate(async (id) => {
  const { look } = window as unknown as { look: <T>(look: () => T) => T }
  const all = (name: string, store: string) => new Promise<Array<[unknown, unknown]>>((done) => {
    const r = look(() => indexedDB.open(name))
    r.onsuccess = () => {
      if (!r.result.objectStoreNames.contains(store)) { r.result.close(); return done([]) }
      const read = look(() => r.result.transaction(store)).objectStore(store), values = read.getAll(), keys = read.getAllKeys()
      keys.onsuccess = () => { r.result.close(); done(keys.result.map((key, i) => [key, values.result[i]])) }
    }
  })
  const of = (rows: Array<[unknown, unknown]>, key: string) => { const is = rows.find(([k]) => String(k).endsWith(key))?.[1]; return is ? JSON.stringify(is) : '' }
  const start = await all('vocorum-start', 'start')
  return { messages: of(await all('vocorum-messages', 'pages'), `:${id}`), start: of(start, 'last') && of(start, 'last').slice(0, 200) + of(start, 'since') }
}, f.demo.thread.id)

/** Put away, and the storage stops one step after `sign`. What the page has sent there by then is on its way. */
const leavesAndStops = (p: Page, sign: 'blur' | 'hidden') => p.evaluate(async (sign) => {
  const step = () => new Promise<void>((done) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => done(); port2.postMessage(0) })
  const { stop } = window as unknown as { stop: () => void }
  window.dispatchEvent(new Event('blur'))
  if (sign === 'blur') { await step(); stop() }
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  await step()
  stop()
}, sign)

/** He looks at another app for a moment and comes back. */
const looksAway = async (p: Page) => {
  const put = (hidden: boolean) => p.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await put(true)
  await p.waitForTimeout(1200)
  await put(false)
  await p.waitForTimeout(1200)
}

for (const [sign, again] of [['blur', false], ['hidden', false], ['blur', true]] as const) test.skipIf(!behaviour)(`iPhone: an agent's last words and the list he sees are on the device as he leaves${again ? ' a second time' : ''}, though the storage stops right after ${sign}`, async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await storageStops(p)
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat .message').last().waitFor()
    // Once all of it is there, only what changed is kept.
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    await expect.poll(async () => { const now = await kept(p); return now.messages.length > 0 && now.start.length > 0 }, { timeout: 20_000 }).toBe(true)
    await p.waitForTimeout(1500)
    if (again) await looksAway(p)
    const before = await kept(p), last = `Said just before he left${again ? ' again' : ''}, ${sign}.`
    await f.demo.thread.send(last)
    await p.locator('.chat .message', { hasText: last }).waitFor()
    expect((await kept(p)).messages).not.toContain(last)
    await leavesAndStops(p, sign)
    await expect.poll(async () => (await kept(p)).messages, { timeout: 3000 }).toContain(last)
    expect((await kept(p)).start).not.toBe(before.start)
  } finally { await p.context().close() }
}, 60_000)
