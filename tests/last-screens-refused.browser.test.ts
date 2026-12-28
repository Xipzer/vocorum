// The last screens of his chats are fetched for the device alone (last-screens.ts). One that takes nothing must not have them
// fetched over and over, on a phone's line and battery. Minutes pass here on the page's own clock.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, WebSocketRoute } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** With a device that refuses each screen, and when each chat was asked for on the page's clock (s). `full`: as one without room does. */
async function opened(name: string, full: boolean) {
  // The unread rows next to where he is are read ahead of him (next-chats.ts): this one is further off.
  for (let i = 0; i < 5; i++) await (await f.demo.kimaki.threads.create({ name: `Next to him, ${name} ${i}` }) as ThreadChannel).send('Something')
  const t = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  await t.send('Kept nowhere')
  for (let i = 0; i < 5; i++) await (await f.demo.kimaki.threads.create({ name: `Later than ${name} ${i}` }) as ThreadChannel).send('Something')
  const p = await f.page('desktop'), asked: number[] = [], lines = new Set<WebSocketRoute>(), held: { until?: Promise<void> } = {}
  await p.routeWebSocket('**/client/events', (line) => { line.connectToServer(); lines.add(line); line.onClose(() => void lines.delete(line)) })
  await p.clock.install()
  await p.addInitScript((full) => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name !== 'screens') return put.apply(this, args)
      if (!full) throw new DOMException('Not now', 'UnknownError')
      const asked = put.apply(this, args)
      Object.defineProperty(this.transaction, 'error', { value: new DOMException('No room', 'QuotaExceededError') })
      this.transaction.abort()
      return asked
    }
  }, full)
  await p.route(`**/channels/${t.id}/messages**`, async (r) => { asked.push(await p.evaluate(() => performance.now() / 1000)); await held.until; await r.continue().catch(() => {}) })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  return { p, t, asked, lines, held }
}
/** So many seconds of the page, in small steps: what each one asks for is answered before the next. The hub's pulse keeps to this clock too, or
 *  the line counts as dead. */
const pass = async ({ p, lines }: { p: Page; lines: Set<WebSocketRoute> }, seconds: number) => {
  for (let s = 0; s < seconds; s += 2) {
    if (s % 10 === 0) for (const line of lines) line.send(JSON.stringify({ t: 'PULSE' }))
    await p.clock.fastForward(2000)
    await p.waitForTimeout(40)
  }
}

test.skipIf(!behaviour)('from a device that refuses them, chats are asked for at growing distances, up to five minutes', async () => {
  const page = await opened('The refused', false), { p, asked } = page
  try {
    await pass(page, 25 * 60)
    const waits = asked.slice(1).map((at, i) => at - asked[i]!), said = waits.map((w) => w.toFixed(0)).join(' ')
    expect(waits.length, said).toBeGreaterThan(6)
    expect(waits.length, said).toBeLessThan(14)
    for (let i = 0; i < 6; i++) expect(waits[i]!, said).toBeGreaterThan(2.9 * 2 ** i)
    expect(Math.min(...waits.slice(-2)), said).toBeGreaterThan(290)
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('from a full device they are asked for no more, and what he opens himself is there', async () => {
  const page = await opened('No room', true), { p, t, asked } = page
  try {
    await pass(page, 60)
    const before = asked.length
    await pass(page, 12 * 60)
    expect(asked.length - before, `${asked}`).toBe(0)
    await f.go(p, `#/c/${t.id}`)
    await p.locator('.chat-history').getByText('Kept nowhere').waitFor({ timeout: 15_000 })
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!behaviour)('a new line has them looked at soon, also where a question from before it is still open after many that failed', async () => {
  const page = await opened('Open over a gap', false), { p, asked, lines, held } = page
  try {
    let came = () => {}
    // Many failed: the next look is minutes away.
    await pass(page, 8 * 60)
    held.until = new Promise<void>((done) => { came = done })
    const before = asked.length
    for (let i = 0; i < 40 && asked.length === before; i++) await pass(page, 10)
    expect(asked.length, `${asked}`).toBe(before + 1)
    for (const line of [...lines]) { lines.delete(line); await line.close() }
    for (let i = 0; i < 30 && !lines.size; i++) await pass(page, 2)
    expect(lines.size).toBe(1)
    await p.waitForTimeout(500)
    const back = await p.evaluate(() => performance.now() / 1000)
    came()
    held.until = undefined
    await pass(page, 60)
    expect(asked.filter((at) => at > back).length, `back at ${back}, asked at ${asked}`).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 180_000)
