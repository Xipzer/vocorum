// The same in the page: one request the hub never answers must not hold back what is typed after it.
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

const write = async (p: Page, text: string) => {
  const box = p.locator('.composer textarea')
  await box.fill(text)
  await box.press('Enter')
}
const onHub = (p: Page, channel: string, mark: string) => p.evaluate(async ([channel, mark]) =>
  ((await (await fetch(`/client/channels/${channel}/messages?limit=50`)).json()) as { messages: Array<{ content: string }> }).messages
    .map(m => m.content).filter(c => c.startsWith(mark!)).sort(), [channel!, mark!])
const waiting = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('outbox:send:')).length)
const first = (p: Page, on: (r: Route) => Promise<void> | void) => {
  let posts = 0
  return p.route('**/client/channels/*/messages', r => r.request().method() !== 'POST' ? r.fallback() : posts++ ? r.fallback() : on(r))
}

for (const [how, end] of [
  ['its wait ends', (p: Page) => p.clock.runFor(25_000)],
  ['the connection returns', async (p: Page) => {
    await p.clock.runFor(4_000)
    await p.evaluate(() => void dispatchEvent(new Event('online')))
  }],
] as const) test.skipIf(!behaviour)(`one send never answered: every message goes, once, when ${how}`, async () => {
  const p = await f.page('phone'), thread = f.demo.thread.id, site = f.demo.website.id, mark = `zz-${how.slice(0, 3)}-`
  try {
    await p.clock.install()
    await first(p, () => {})
    await f.go(p, `#/c/${thread}`)
    await write(p, `${mark}1`)
    await write(p, `${mark}2`)
    await p.evaluate(id => { location.hash = `#/c/${id}` }, site)
    await p.getByPlaceholder('Message #website').waitFor()
    await write(p, `${mark}3`)
    await expect.poll(() => waiting(p)).toBe(3)
    expect(await onHub(p, site, mark)).toEqual([])
    await end(p)
    await expect.poll(() => waiting(p), { timeout: 10_000 }).toBe(0)
    expect(await onHub(p, thread, mark)).toEqual([`${mark}1`, `${mark}2`])
    expect(await onHub(p, site, mark)).toEqual([`${mark}3`])
    expect(await p.locator('.messages .message.sending').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the hub has the message and its answer never comes: the next one goes at once', async () => {
  const p = await f.page('phone'), thread = f.demo.thread.id
  try {
    await first(p, async r => { await r.fetch() })
    await f.go(p, `#/c/${thread}`)
    await write(p, 'zz-echo-1')
    await write(p, 'zz-echo-2')
    await expect.poll(() => waiting(p), { timeout: 10_000 }).toBe(0)
    expect(await onHub(p, thread, 'zz-echo')).toEqual(['zz-echo-1', 'zz-echo-2'])
  } finally { await p.context().close() }
}, 60_000)
