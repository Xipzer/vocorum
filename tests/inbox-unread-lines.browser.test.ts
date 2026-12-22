// A chat's card in Unreads follows its newest messages, however many he has not read, and reads the
// chat once: what arrives, changes or goes after that comes from the live events.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function open() {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  await p.locator('.user-panel > .inbox-button').click()
  await p.getByRole('tab', { name: /Unreads/ }).click()
  return p
}
const card = (p: Page) => p.locator('.unread-chat').filter({ hasText: '#website' })
const top = (p: Page) => card(p).locator('.cm-text').allInnerTexts().then((all) => all.map((t) => t.trim()))
const badge = (p: Page) => card(p).locator('.inbox-title .count-badge').innerText({ timeout: 2000 }).catch(() => '')
const more = (p: Page) => card(p).locator('.unread-more').innerText({ timeout: 2000 }).catch(() => '')
function reads(p: Page) {
  const seen: string[] = []
  p.on('request', (r) => { if (r.url().includes(`/channels/${f.demo.website.id}/messages?`)) seen.push(r.url()) })
  return seen
}

test.skipIf(!behaviour)('past a hundred unread the card still shows the newest lines, says 99+ and has not read the chat again', async () => {
  const p = await open()
  const asked = reads(p)
  const sent = []
  for (let i = 0; i < 120; i++) sent.push(await f.demo.website.send(`Line ${i}`))
  await expect.poll(() => top(p), { timeout: 20_000 }).toEqual(['Line 119', 'Line 118', 'Line 117'])
  expect(await badge(p)).toBe('99+')
  expect(await more(p)).toBe('97+ more unread messages')
  expect(asked.length).toBeLessThanOrEqual(2)

  // An edit and a delete show in place; under the deleted line the next one comes up.
  await sent[118]!.edit('Line 118, corrected')
  await expect.poll(() => top(p)).toEqual(['Line 119', 'Line 118, corrected', 'Line 117'])
  await sent[119]!.delete()
  await expect.poll(() => top(p)).toEqual(['Line 118, corrected', 'Line 117', 'Line 116'])

  // Opened with that many already waiting: the same, and the link goes to the first unread one.
  await p.reload()
  await p.locator('.user-panel > .inbox-button').waitFor()
  if (!await p.getByRole('tab', { name: /Unreads/ }).count()) await p.locator('.user-panel > .inbox-button').click()
  await p.getByRole('tab', { name: /Unreads/ }).click()
  await expect.poll(() => top(p), { timeout: 20_000 }).toEqual(['Line 118, corrected', 'Line 117', 'Line 116'])
  expect([await badge(p), await more(p)]).toEqual(['99+', '97+ more unread messages'])
  await card(p).locator('.unread-more').click()
  await expect.poll(() => p.evaluate(() => location.hash)).toContain(f.demo.website.id)
  await expect.poll(() => p.locator('.messages').getByText('Line 0', { exact: true }).isVisible(), { timeout: 15_000 }).toBe(true)
  await p.context().close()
}, 120_000)

test.skipIf(!behaviour)('under a hundred the count is exact, and a message that arrives while the card is being read is kept', async () => {
  const p = await open()
  if (await card(p).count()) await card(p).getByRole('button', { name: 'Mark read' }).click()
  await expect.poll(() => card(p).count()).toBe(0)
  const held = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>()
  await p.route(`**/channels/${f.demo.website.id}/messages?*`, async (r) => {
    const answer = await r.fetch()
    asked.resolve()
    await held.promise
    await r.fulfill({ response: answer })
  })
  for (let i = 0; i < 4; i++) await f.demo.website.send(`Early ${i}`)
  await asked.promise
  const late = await f.demo.website.send('Late')
  await late.edit('Late, edited')
  await expect.poll(() => p.evaluate(() => document.querySelectorAll('.unread-chat').length)).toBeGreaterThan(0)
  await p.waitForTimeout(300)
  held.resolve()
  await expect.poll(() => top(p)).toEqual(['Late, edited', 'Early 3', 'Early 2'])
  expect([await badge(p), await more(p)]).toEqual(['5', '2 more unread messages'])
  await p.context().close()
}, 90_000)
