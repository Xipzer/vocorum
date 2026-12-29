// The app takes its window away as he closes it, and lets the page go only once that says that all it keeps is on the device
// (closing.rs, page_kept). Before, the list of chats was cut off in the middle, and at the next start with no hub in reach
// the newest threads were missing. The app stands in: at the page's word its page ends, at that moment.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function app(features: string[]) {
  const p = await f.page('desktop', {}, { ios: features, touch: false }), context = p.context(), said: string[] = []
  await context.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.99', platform: 'linux', paired: true, signedOut: false, origin: 'https://attic.example.com:47443', pendingLink: null, features } }))
  let kept = () => {}
  await context.exposeFunction('said_', (cmd: string) => { said.push(cmd); kept() })
  await context.addInitScript(() => {
    const w = window as any, inner = w.__TAURI_INTERNALS__.invoke
    // Each piece of the list takes its time, as on a disk with other work.
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'start') for (let i = 0; i < 40; i++) this.count()
      return put.apply(this, args)
    }
    let hidden = false
    Object.defineProperty(document, 'hidden', { get: () => hidden })
    Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') })
    w.leave = () => { hidden = true; document.dispatchEvent(new Event('visibilitychange')) }
    // More often than once a minute the list is not kept.
    w.later = () => { const now = performance.now.bind(performance); performance.now = () => now() + 120_000 }
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: unknown) => { if (cmd !== 'page_kept') return inner(cmd, args); await w.said_(cmd) }
  })
  return { p, said, word: () => new Promise<void>((done) => { kept = done }) }
}
const listed = (p: Page, name: string) => p.locator('.sidebar').getByText(name, { exact: true })

test.skipIf(!behaviour)('the page says when all it keeps is on the device: let go at that word, it opens with his newest thread and no hub', async () => {
  const { p, said, word } = await app(['close-keeps'])
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat .message').first().waitFor()
  // Enough people and chats that it is kept in several steps.
  for (let i = 0; i < 12; i++) await f.demo.kimaki.threads.create({ name: `Tide ${i}` })
  const thread = await f.demo.kimaki.threads.create({ name: 'Made just before' })
  await thread.send('Its first words')
  await listed(p, 'Made just before').first().waitFor()
  said.length = 0
  const context = p.context(), kept = word()
  await p.evaluate(() => { (window as any).later(); (window as any).leave() })
  await kept
  await p.close()
  await context.route('**/client/**', (r) => r.abort())
  const next = await context.newPage()
  await next.goto(`${f.origin}/#/c/${f.demo.thread.id}`)
  await next.locator('.chat .message').first().waitFor({ timeout: 15_000 })
  await listed(next, 'Made just before').first().waitFor({ timeout: 5000 })
  await context.close()
}, 90_000)

test.skipIf(!behaviour)('it says so each time it is put away, also with nothing to keep, and not to an app that does not ask', async () => {
  for (const features of [['close-keeps'], ['close-waits']]) {
    const { p, said } = await app(features)
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat .message').first().waitFor()
    said.length = 0
    for (let i = 1; i <= 2; i++) {
      await p.evaluate(() => (window as any).leave())
      if (features[0] === 'close-keeps') await expect.poll(() => said.length).toBe(i)
      else await p.waitForTimeout(1000)
    }
    expect(said.length).toBe(features[0] === 'close-keeps' ? 2 : 0)
    await p.context().close()
  }
}, 90_000)
