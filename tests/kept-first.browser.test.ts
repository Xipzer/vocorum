// While the hub's first answer is on its way the app stands on what this device kept (kept-start.ts): what he left is there
// at once, nothing on it moves as the answer lands, and what he presses meanwhile is asked for there and then.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const STATE = /\/client\/state$/
/** Leaves the app for a while: what it shows is kept. */
const leave = async (p: Page) => {
  await p.evaluate(() => {
    const now = performance.now.bind(performance)
    performance.now = () => now() + 120_000
    window.dispatchEvent(new Event('pagehide'))
  })
  await p.waitForTimeout(1200)
  await p.goto('about:blank')
}
/** The next start's state waits until `land`. */
async function heldState(p: Page) {
  let land = () => {}
  const gate = new Promise<void>((go) => { land = go })
  await p.route(STATE, async (r) => { await gate; await r.continue() })
  return { land, landed: () => p.waitForResponse(STATE) }
}
/** Where each row of the list, the chat's name and each message stands. */
const places = (p: Page) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.sidebar [data-nav], .chat-header .chat-title, .category-name, .message[id]')].flatMap((e, i) => {
  const { left, top, width, height } = e.getBoundingClientRect()
  return width && height ? [[e.dataset['nav'] ?? (e.id || `${e.className} ${i}`), [left, top, height].map(Math.round).join()]] : []
})))
const messages = (p: Page) => p.locator('.chat .message')

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`a slow hub: the chat he left is there before it answers, and nothing moves as it does (${size})`, async () => {
  const p = await f.page(size), { website, thread } = f.demo
  try {
    // A closed thread's card says who wrote last in it, from the copy too.
    const begun = await website.send(`Tide tables ${size}`), closed = await begun.startThread({ name: 'Closed since long' })
    await closed.send(`The last words in there ${size}`)
    await closed.setArchived(true)
    await f.go(p, `#/c/${website.id}`)
    await p.locator('.thread-card', { hasText: `The last words in there ${size}` }).waitFor()
    for (const [id, words] of [[website.id, `The last words in there ${size}`], [thread.id, 'The reducer skipped turns with']] as const) {
      await p.goto('about:blank')
      await f.go(p, `#/c/${id}`)
      await p.getByText(words).first().waitFor()
      await p.waitForTimeout(1500)
      await leave(p)
      const { land, landed } = await heldState(p)
      await p.goto(`${f.origin}/#/c/${id}`)
      await p.getByText(words).first().waitFor()
      await p.waitForTimeout(400)
      const before = await places(p)
      expect(Object.keys(before).length).toBeGreaterThan(size === 'phone' ? 4 : 8)
      // Not a word of a line that is only a moment late, and nobody is said to be there.
      const said = await p.evaluate(() => ({ line: document.querySelectorAll('.offline-notice').length, at: performance.now() }))
      if (said.at < 2000) expect(said.line).toBe(0)
      expect(await p.locator('.presence.online, .st.busy, .typing').count()).toBe(0)
      const there = landed()
      land()
      await there
      if (size === 'phone' && id === website.id) await p.locator('.sub-online .presence').waitFor()
      await p.waitForTimeout(1200)
      const after = await places(p)
      expect(Object.fromEntries(Object.entries(after).filter(([key]) => key in before))).toEqual(Object.fromEntries(Object.entries(before).filter(([key]) => key in after)))
      expect(Object.keys(before).filter((key) => !(key in after))).toEqual([])
      await p.unroute(STATE)
    }
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a chat he presses before the state is in is asked for at once, kept or not, and has what is new', async () => {
  const p = await f.page('desktop'), { website, thread } = f.demo
  try {
    // Of the first nothing is kept, of the second its page is.
    const never = await website.threads.create({ name: 'Never opened here' })
    await never.send('Not read on this device yet')
    await f.go(p, `#/c/${website.id}`)
    await messages(p).first().waitFor()
    await f.go(p, `#/c/${thread.id}`)
    await p.getByText('The reducer skipped turns with').waitFor()
    await p.waitForTimeout(1500)
    await leave(p)
    const said = `Said while it was closed ${Date.now()}`
    await website.send(said)
    const { land } = await heldState(p)
    await p.goto(`${f.origin}/#/c/${thread.id}`)
    await p.getByText('The reducer skipped turns with').waitFor()
    for (const id of [never.id, website.id]) {
      const asked = p.waitForRequest((r) => r.url().includes(`/client/channels/${id}/messages`), { timeout: 5000 })
      await p.locator(`.sidebar [data-nav="${id}"]`).click()
      await asked
    }
    await messages(p).first().waitFor()
    land()
    await p.getByText(said).waitFor()
    expect(await p.evaluate(() => location.hash)).toBe(`#/c/${website.id}`)
    await p.locator(`.sidebar [data-nav="${never.id}"]`).click()
    await p.getByText('Not read on this device yet').first().waitFor()
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a chat of which nothing is kept stands before the state is in, at the place he read to on another device', async () => {
  const p = await f.page('desktop'), { website, thread } = f.demo
  try {
    const other = await website.threads.create({ name: 'Read on the other one' }), ids: string[] = []
    const send = async (to: number) => { while (ids.length < to) ids.push((await other.send(`Line ${ids.length + 1} of sixty`)).id) }
    await send(14)
    const read = (line: number) => p.evaluate(async ([channel, message]) => (await fetch('/client/read', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read: { [channel!]: message } }) })).status, [other.id, ids[line - 1]!])
    await f.go(p, `#/c/${thread.id}`)
    await p.getByText('The reducer skipped turns with').waitFor()
    expect(await read(14)).toBeLessThan(300)
    await send(60)
    await p.waitForTimeout(1500)
    await leave(p)
    await p.goto(`${f.origin}/favicon.svg`)
    expect(await read(20)).toBeLessThan(300)
    const { land, landed } = await heldState(p)
    await p.goto(`${f.origin}/#/c/${other.id}`)
    const line = p.locator('.new-divider')
    await line.waitFor()
    const next = () => line.evaluate((e) => { while (e && !e.nextElementSibling) e = e.parentElement!; return (e.nextElementSibling as HTMLElement).innerText })
    expect(await next()).toContain('Line 21 of sixty')
    await p.waitForTimeout(400)
    const before = await places(p), there = landed()
    land()
    await there
    await p.waitForTimeout(1200)
    const after = await places(p)
    // Older ones may come in above meanwhile, and the first then goes on from one of them, without its name: what
    // stood stays where it stood.
    const stood = ids.map((id) => `m-${id}`).filter((key) => before[key]).slice(1)
    expect(stood.length).toBeGreaterThan(30)
    for (const key of stood) expect(after[key], key).toBe(before[key])
    expect(await next()).toContain('Line 21 of sixty')
  } finally { await p.context().close() }
}, 120_000)
