// MEN0184: a scheduled message is edited where it stands in Scheduled, in the box a sent one is
// edited in. The words he typed are kept until he saves them or puts them away.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, still, stills, behaviour, type Fold } from './fold-kit.ts'
import { NO_CHAT, wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Row = { id: string; next_at: number }
const make = (p: Page, body: object): Promise<Row> => p.evaluate(async (json) =>
  (await fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })).json(), { kind: 'message', channel_id: f.demo.website.id, ...body })
const kept = async (id: string) => String((await f.hub.store.db.execute({ sql: 'SELECT content FROM schedules WHERE id = ?', args: [id] })).rows[0]?.['content'])
const inAnHour = () => Date.now() + 3_600_000
const row = (p: Page, text: string) => p.locator('.reminder-row.scheduled').filter({ hasText: text })
const box = (p: Page) => p.locator('.scheduled-list .edit-box textarea')
async function scheduled(p: Page, size: 'desktop' | 'phone') {
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.agents-button').first().click()
  await p.getByRole('tab', { name: 'Scheduled' }).click()
}
async function edit(p: Page, text: string, size: 'desktop' | 'phone') {
  const it = row(p, text)
  await it.waitFor()
  if (size === 'desktop') {
    await it.hover()
    await it.getByRole('button', { name: 'Edit scheduled message' }).click()
  } else {
    const at = (await it.boundingBox())!, touch = await p.context().newCDPSession(p)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x + 80, y: at.y + at.height / 2 }] })
    await p.getByRole('menuitem', { name: 'Edit Message' }).waitFor()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.waitForTimeout(400)
    await p.getByRole('menuitem', { name: 'Edit Message' }).tap()
  }
  await box(p).waitFor()
}

test.skipIf(!behaviour)('new words are saved with Enter and shown; Escape leaves them as they were', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  const s = await make(p, { content: 'Meet at five', at: inAnHour() })
  await scheduled(p, 'desktop')
  await edit(p, 'Meet at five', 'desktop')
  expect(await box(p).inputValue()).toBe('Meet at five')
  expect(await box(p).evaluate((el) => el === document.activeElement)).toBe(true)
  await box(p).fill('Meet at nine')
  await box(p).press('Escape')
  // The words are left, not the panel they are in; pressed again, the panel.
  await row(p, 'Meet at five').waitFor()
  expect(await box(p).count()).toBe(0)
  await p.keyboard.press('Escape')
  await expect.poll(() => p.locator('.agents-panel').count()).toBe(0)
  await scheduled(p, 'desktop')
  await edit(p, 'Meet at five', 'desktop')
  // It is as tall as its words.
  await box(p).fill('One line\n'.repeat(6))
  expect(await box(p).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
  await box(p).fill('Meet at six')
  await box(p).press('Enter')
  await row(p, 'Meet at six').waitFor()
  await expect.poll(() => box(p).count()).toBe(0)
  expect(await kept(s.id)).toBe('Meet at six')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour || engine === 'webkit')('a phone has Cancel and Save under the words, not the names of keys', async () => {
  const p = await f.page('phone', {})
  await f.go(p, NO_CHAT)
  const s = await make(p, { content: 'Call the studio', at: inAnHour() })
  await scheduled(p, 'phone')
  await edit(p, 'Call the studio', 'phone')
  const hint = p.locator('.agents-panel .edit-box .subtext')
  expect((await hint.innerText()).trim()).toBe('Cancel • Save')
  await box(p).fill('Call the studio at noon')
  await hint.getByRole('button', { name: 'save' }).tap()
  await row(p, 'Call the studio at noon').waitFor()
  expect(await kept(s.id)).toBe('Call the studio at noon')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('what he typed is kept while the list is away, after another device\'s change and after the message went', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  const s = await make(p, { content: 'Lunch today', at: inAnHour() })
  await scheduled(p, 'desktop')
  await edit(p, 'Lunch today', 'desktop')
  await box(p).fill('Lunch tomorrow')
  await p.getByRole('tab', { name: 'Running' }).click()
  await p.getByRole('tab', { name: 'Scheduled' }).click()
  expect(await box(p).inputValue()).toBe('Lunch tomorrow')
  // Another device saves first: its words are shown before his replace them.
  await p.evaluate((id) => fetch(`/client/schedules/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Lunch on Friday' }) }), s.id)
  await box(p).press('Enter')
  await p.getByText('Changed on another device to: Lunch on Friday. Save again to keep yours.').waitFor()
  expect(await kept(s.id)).toBe('Lunch on Friday')
  expect(await box(p).inputValue()).toBe('Lunch tomorrow')
  await f.hub.schedules.runDue(s.next_at)
  await p.getByText('No longer scheduled').waitFor()
  expect(await box(p).inputValue()).toBe('Lunch tomorrow')
  await p.locator('.scheduled-list .edit-box').getByRole('button', { name: 'cancel' }).click()
  await expect.poll(() => p.getByText('No longer scheduled').count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a hub that cannot change the words is not offered them', async () => {
  const p = await f.page('desktop', {})
  await p.route('**/client/state*', async (r) => {
    const res = await wholeState(r), state = await res.json()
    await r.fulfill({ response: res, json: { ...state, features: state.features?.filter((x: string) => x !== 'schedule-edit') } })
  })
  await f.go(p, NO_CHAT)
  await make(p, { content: 'Older hub', at: inAnHour() })
  await scheduled(p, 'desktop')
  await row(p, 'Older hub').hover()
  await row(p, 'Older hub').getByRole('button', { name: 'Cancel scheduled message' }).waitFor()
  expect(await row(p, 'Older hub').getByRole('button', { name: 'Edit scheduled message' }).count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: editing a scheduled message, ${size}, ${theme}`, async () => {
    const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
    await f.go(p, NO_CHAT)
    if (theme === 'vocorum' && size === 'desktop') {
      await make(p, { content: 'Morning all. The build from last night is on the test phones, please try the new list before lunch and say what feels slow', at: inAnHour() })
      await make(p, { content: 'Weekly numbers', cron: '0 9 * * 1' })
    }
    await scheduled(p, size)
    await row(p, 'Weekly numbers').waitFor()
    if (size === 'desktop') await row(p, 'Morning all').hover()
    await still(p, `schedule-edit-row-${size}-${theme}`)
    await edit(p, 'Morning all', size)
    await still(p, `schedule-edit-open-${size}-${theme}`)
    await p.context().close()
  }, 60_000)
