// Agents write in many chats at once, and each message anywhere reaches every page. What does not show it is not drawn:
// neither the window, nor the server rail and the channel list of a server that is unread already. A row of the list that
// turns unread or gets another name is drawn alone.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const log = (p: Page) => p.evaluate(() => {
  const { draws, totals } = (window as unknown as { perfLog: () => { draws: Record<string, number>; totals: Record<string, { n: number }> } }).perfLog()
  return { app: draws['app'] ?? 0, rail: draws['server-rail'] ?? 0, list: draws['sidebar'] ?? 0, rows: draws['list-row'] ?? 0, told: Object.values(totals).reduce((sum, t) => sum + t.n, 0) }
})
const quiet = async (p: Page) => { let was = await log(p); for (;;) { await p.waitForTimeout(400); const now = await log(p); if (now.told === was.told && now.rows === was.rows) return now; was = now } }

test.skipIf(!behaviour)('messages in a chat that is unread already draw no rail and no list; the first one does', async () => {
  const p = await f.page('desktop')
  try {
    const thread = await f.demo.kimaki.threads.create({ name: 'Print the postcards' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`.channel-list [data-nav="${thread.id}"]`)
    await row.waitFor()
    let n = 0
    const say = async () => {
      const text = `Postcard ${++n} is printed`
      await f.demo.bot.rest.post(`/channels/${thread.id}/messages`, { body: { content: text } })
      await expect.poll(() => p.evaluate((id) => (window as unknown as { perfLog: () => unknown }) && document.querySelector(`.channel-list [data-nav="${id}"]`) !== null, thread.id)).toBe(true)
    }
    await quiet(p)
    await say()
    await expect.poll(() => row.getAttribute('class')).toMatch(/unread/)
    const before = await quiet(p)
    for (let i = 0; i < 6; i++) await say()
    await expect.poll(async () => (await log(p)).told).toBeGreaterThan(before.told)
    const after = await quiet(p)
    expect({ app: after.app - before.app, rail: after.rail - before.rail, list: after.list - before.list }).toEqual({ app: 0, rail: 0, list: 0 })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat that turns unread, is read or is renamed draws its own row of the list and no other, pinned ones too', async () => {
  const p = await f.page('desktop')
  try {
    const { kimaki, website } = f.demo
    const [pinned, also, other] = await Promise.all(['Paint the hull', 'Mend the nets', 'Count the oars'].map((name) => kimaki.threads.create({ name })))
    await f.go(p, `#/c/${website.id}`)
    const row = (id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
    for (const [id, item] of [[pinned!.id, 'Add to Favorites'], [also!.id, 'Add to Favorites'], [kimaki.id, 'Pin Channel to Top']] as const) {
      await row(id).click({ button: 'right' })
      await p.getByText(item).click()
      await row(id).locator('.channel-pin').waitFor()
    }
    await p.mouse.move(900, 400)
    const eleven = await other!.send('Eleven')
    await expect.poll(() => row(other!.id).getAttribute('class')).toMatch(/unread/)
    const rows = await p.locator('.channel-list [data-nav]').count()
    expect(rows).toBeGreaterThan(6)
    const steps: Array<[string, () => Promise<unknown>, () => Promise<void>]> = [
      // As his other device says it.
      ['read', () => p.evaluate(([id, at]) => fetch('/client/read', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read: { [id!]: at } }) }), [other!.id, eleven.id]), () => expect.poll(() => row(other!.id).getAttribute('class')).not.toMatch(/unread/)],
      ['unread', () => other!.send('Twelve'), () => expect.poll(() => row(other!.id).getAttribute('class')).toMatch(/unread/)],
      ['renamed', () => other!.setName('Count the paddles'), () => expect.poll(() => row(other!.id).innerText()).toContain('Count the paddles')],
    ]
    for (const [what, act, done] of steps) {
      const before = await quiet(p)
      await act()
      await done()
      const after = await quiet(p)
      expect(after.rows - before.rows, what).toBeGreaterThan(0)
      expect(after.rows - before.rows, what).toBeLessThanOrEqual(3)
    }
  } finally { await p.context().close() }
}, 90_000)
