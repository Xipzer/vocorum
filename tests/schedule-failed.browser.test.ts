// Agents > Scheduled: what could not be sent. The cross puts a failed message away, and says so when
// the hub will not; a repeat that missed its last time says why, and stops once one is sent.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, still, stills, behaviour, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const make = (p: Page, body: object): Promise<{ id: string; next_at: number }> => p.evaluate(async (json) =>
  (await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })).json(), { kind: 'message', channel_id: f.demo.website.id, ...body })
async function run(at: number, sent: boolean) {
  const api = f.hub.api, post = api.postMessage
  if (!sent) api.postMessage = async () => { throw new Error('You cannot send messages here') }
  try { await f.hub.schedules.runDue(at) } finally { api.postMessage = post }
}
async function scheduled(p: Page) {
  await p.locator('.agents-button').first().click()
  await p.getByRole('tab', { name: 'Scheduled' }).click()
}
const row = (p: Page, text: string) => p.locator('.reminder-row.scheduled').filter({ hasText: text })

test.skipIf(!behaviour)('the cross puts a failed message away, and a hub that keeps it is said on the row', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  const s = await make(p, { content: 'Send the invoice', at: Date.now() + 3_600_000 })
  await run(s.next_at, false)
  await scheduled(p)
  const it = row(p, 'Send the invoice')
  await it.getByText('Not sent').waitFor()
  // A hub from before this refuses it.
  await p.route('**/client/schedules/*', (r) => r.fulfill({ status: 404, json: { error: 'Unknown schedule' } }))
  await it.hover()
  await it.getByRole('button', { name: 'Dismiss' }).click()
  await it.getByRole('alert').waitFor()
  expect(await it.getByRole('alert').innerText()).toBe('Not dismissed.')
  await p.unroute('**/client/schedules/*')
  await it.getByRole('button', { name: 'Dismiss' }).click()
  await expect.poll(() => it.count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a repeat that missed its last time says when and why until the next one is sent', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  const s = await make(p, { content: 'Weekly numbers', cron: '0 9 * * 1' })
  await scheduled(p)
  const it = row(p, 'Weekly numbers'), why = it.locator('.reminder-error')
  await it.waitFor()
  expect(await why.count()).toBe(0)
  await run(s.next_at, false)
  await expect.poll(() => why.innerText().catch(() => '')).toMatch(/^Not sent .+: You cannot send messages here$/)
  await run(s.next_at + 7 * 86_400_000, true)
  await expect.poll(() => why.count()).toBe(0)
  await p.context().close()
}, 60_000)

const posted = (content: string) => f.hub.twin.prisma.message.count({ where: { channelId: f.demo.website.id, content } })
async function failed(p: Page, content: string) {
  const s = await make(p, { content, at: Date.now() + 3_600_000 })
  await run(s.next_at, false)
  await scheduled(p)
  await row(p, content).getByText('Not sent').waitFor()
  return s
}

test.skipIf(!behaviour)('Send now posts a failed message once and its row goes; Send later puts it back among the waiting', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  await failed(p, 'Send me now')
  await row(p, 'Send me now').getByRole('button', { name: 'Send now' }).dblclick()
  await expect.poll(() => row(p, 'Send me now').count()).toBe(0)
  await expect.poll(() => posted('Send me now')).toBe(1)
  const s = await make(p, { content: 'Send me later', at: Date.now() + 3_600_000 })
  await run(s.next_at, false)
  const it = row(p, 'Send me later')
  await it.getByRole('button', { name: 'Send later' }).click()
  await p.getByRole('menuitem', { name: /Tomorrow/ }).click()
  await it.getByText(/Tomorrow 0?9:00/).waitFor()
  expect(await it.getByRole('button', { name: /^Send (now|later)$/ }).count()).toBe(0)
  expect(await posted('Send me later')).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('one that may have been sent opens its chat first, and goes only when he presses again', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  const s = await failed(p, 'Was it sent')
  await f.hub.store.db.execute({ sql: 'UPDATE schedules SET due_at = NULL WHERE id = ?', args: [s.id] })
  await row(p, 'Was it sent').getByRole('button', { name: 'Send now' }).click()
  await expect.poll(() => p.evaluate(() => location.hash)).toContain(f.demo.website.id)
  expect(await posted('Was it sent')).toBe(0)
  // Back in the list, also after it was read again: it still asks.
  if (!await row(p, 'Was it sent').count()) await scheduled(p)
  const it = row(p, 'Was it sent')
  await it.getByText('This message may have been sent. Check the chat before you send it again.').waitFor()
  await it.getByRole('button', { name: 'Send again' }).click()
  await expect.poll(() => it.count()).toBe(0)
  await expect.poll(() => posted('Was it sent')).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a press whose answer is lost is not repeated by itself', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  await failed(p, 'Lost answer')
  let asked = 0
  await p.route('**/client/schedules/*', (r) => { asked++; return r.abort() })
  await row(p, 'Lost answer').getByRole('button', { name: 'Send now' }).click()
  await row(p, 'Lost answer').getByRole('alert').waitFor()
  await p.waitForTimeout(1500)
  expect(asked).toBe(1)
  expect(await posted('Lost answer')).toBe(0)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: a failed message and a repeat that missed, ${size}, ${theme}`, async () => {
    const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
    await f.go(p, NO_CHAT)
    if (!await row(p, 'x').count() && theme === 'vocorum' && size === 'desktop') {
      const a = await make(p, { content: 'Send the invoice to the studio', at: Date.now() + 3_600_000 }), b = await make(p, { content: 'Weekly numbers', cron: '0 9 * * 1' })
      await run(a.next_at, false)
      await run(b.next_at, false)
      await make(p, { content: 'Good morning everyone', at: Date.now() + 86_400_000 })
    }
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    await scheduled(p)
    await row(p, 'Weekly numbers').waitFor()
    await still(p, `schedule-failed-${size}-${theme}`)
    const later = row(p, 'Send the invoice').getByRole('button', { name: 'Send later' })
    if (await later.count()) {
      await later.click()
      await still(p, `schedule-later-${size}-${theme}`)
      await p.keyboard.press('Escape')
      await p.route('**/client/schedules/*', (r) => r.fulfill({ status: 409, json: { error: 'This message may have been sent.', reason: 'may_have_sent' } }))
      await row(p, 'Send the invoice').getByRole('button', { name: 'Send now' }).click()
      await p.waitForTimeout(500)
      await still(p, `schedule-unsure-chat-${size}-${theme}`)
      if (!await row(p, 'Send the invoice').isVisible().catch(() => false)) {
        if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
        await scheduled(p)
      }
      await row(p, 'Send the invoice').getByRole('alert').waitFor()
      await still(p, `schedule-unsure-${size}-${theme}`)
    }
    await p.context().close()
  }, 60_000)
