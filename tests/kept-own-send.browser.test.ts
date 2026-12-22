// A chat shown from this device's kept page, a message sent there with no connection, and the chat left before the hub
// had caught it up: it came back as that one message, the rest gone until the hub answered (offline, for good).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('a chat left before it was caught up comes back whole, with what he sent there', async () => {
  const here = await f.demo.kimaki.threads.create({ name: 'Kept here' }), there = await f.demo.kimaki.threads.create({ name: 'Elsewhere' })
  const first = await here.send('one'), second = await here.send('two'), other = await there.send('other')
  const p = await f.page('desktop'), context = p.context()
  const said = async () => (await p.locator('.chat .message .markdown').allInnerTexts()).map((t) => t.trim())
  const go = (id: string) => p.evaluate((to) => { location.hash = `#/c/${to}` }, id)
  const visit = async (id: string, message: string) => { await f.go(p, `#/c/${id}`); await p.locator(`#m-${message}`).waitFor(); await p.waitForTimeout(1_000) }
  try {
    await visit(here.id, second.id)
    await visit(there.id, other.id)
    await p.reload()
    await p.locator(`#m-${other.id}`).waitFor()
    await context.setOffline(true)
    await go(here.id)
    await p.locator(`#m-${second.id}`).waitFor()
    await p.locator('.composer textarea').fill('mine')
    await p.locator('.composer textarea').press('Enter')
    await p.locator('.message', { hasText: 'mine' }).waitFor()
    // The hub's page of the chat does not come; his message goes.
    await context.route(`**/client/channels/${here.id}/messages*`, (r) => (r.request().method() === 'GET' ? r.abort() : r.fallback()))
    const gone = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/channels/${here.id}/messages`), { timeout: 20_000 })
    await context.setOffline(false)
    await go(there.id)
    await gone
    await p.waitForTimeout(500)
    await go(here.id)
    await expect.poll(said).toEqual(['one', 'two', 'mine'])
    expect(await p.locator(`#m-${first.id}`).count()).toBe(1)
    // And whole, once the hub answers.
    await here.send('three')
    await context.unroute(`**/client/channels/${here.id}/messages*`)
    await p.reload()
    await expect.poll(said).toEqual(['one', 'two', 'mine', 'three'])
  } finally { await context.close() }
}, 60_000)
