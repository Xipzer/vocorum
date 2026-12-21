// Agents > Scheduled: what could not be sent. The cross puts a failed message away, and says so when
// the hub will not; a repeat that missed its last time says why, and stops once one is sent.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, still, stills, behaviour, type Fold } from './fold-kit.ts'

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
  await f.go(p, '#/overview')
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
  expect(await it.getByRole('alert').innerText()).toBe('Could not cancel this message.')
  await p.unroute('**/client/schedules/*')
  await it.getByRole('button', { name: 'Dismiss' }).click()
  await expect.poll(() => it.count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a repeat that missed its last time says when and why until the next one is sent', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, '#/overview')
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

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: a failed message and a repeat that missed, ${size}, ${theme}`, async () => {
    const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
    await f.go(p, '#/overview')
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
    await p.context().close()
  }, 60_000)
