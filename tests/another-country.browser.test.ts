// Somebody whose hub, phone and computer stand in three time zones, and whose device may have a clock that is wrong: what the
// hub says of a time is held against the hub's clock (web/src/hub-clock.ts), and a day is the reader's own.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubTellsTime } from './hub-time.ts'

const MIN = 60_000, HOUR = 60 * MIN
let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  hubTellsTime(true)
  await f.hub.requests.create({ method: 'POST', route: `/client/guilds/${f.demo.website.guildId}/invites`, body: { username: 'sam' }, reason: 'Sam helps', origin: 'fixture' })
}, 180_000)
afterAll(async () => { hubTellsTime(false); await f?.stop() })

const menu = async (p: Page, words: string, ...items: string[]) => {
  await p.locator('.message').filter({ has: p.getByText(words, { exact: true }) }).click({ button: 'right' })
  for (const name of items) await p.locator('.sheet-item', { hasText: name }).click()
}

for (const [name, wrong] of [['an hour ahead', HOUR], ['four minutes behind', -4 * MIN], ['an hour behind', -HOUR]] as const) test.skipIf(!behaviour)(`a computer whose clock is ${name}`, async () => {
  const p = await f.page('desktop', {}, { zone: 'Asia/Kolkata' }), words = `the kettle, ${name}`
  await p.clock.install({ time: Date.now() + wrong })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    // What an agent asks for is there, and his to answer.
    await p.locator('.inbox-button').first().click()
    await p.locator('.inbox-panel').getByRole('button', { name: 'Deny' }).waitFor()
    await p.keyboard.press('Escape')
    // A reminder comes in as many minutes as it says.
    await f.demo.thread.send(words)
    await p.getByText(words, { exact: true }).waitFor()
    const answer = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/client/schedules'))
    await menu(p, words, 'Create Reminder', 'In 20 Minutes')
    const reply = await answer
    expect(reply.status(), await reply.text()).toBeLessThan(300)
    expect(Math.abs((await reply.json() as { next_at: number }).next_at - Date.now() - 20 * MIN)).toBeLessThan(30_000)
    // What he sends stands under what was there, and stays there.
    const box = p.locator('.composer-input, .composer textarea, .composer [contenteditable]').first()
    await box.click(); await p.keyboard.type(`mine, ${name}`); await p.keyboard.press('Enter')
    const last = () => p.locator('.message').last().innerText()
    await expect.poll(last).toContain(`mine, ${name}`)
    // A code for another device lives as long as the hub lets it, and is not made again and again.
    let codes = 0
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/client/devices/pair')) codes++ })
    await p.evaluate(() => { location.hash = '#/settings/add-device' })
    await expect.poll(() => codes).toBeGreaterThan(0)
    await p.waitForTimeout(3500)
    expect(codes).toBe(1)
    expect(await p.getByText('The code expired', { exact: false }).count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a search for today means the day it is where he is', async () => {
  // At any hour one of the two has another day than London.
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const p = await f.page('desktop', {}, { zone })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.keyboard.press('Control+f')
      await p.keyboard.type('after:')
      const row = p.locator('.search-panel, .search-page, [role=dialog], .chat').getByText('today', { exact: true }).first()
      await row.waitFor()
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(Date.now())
      expect(await p.getByText(day, { exact: true }).count(), `${zone}: ${day}`).toBeGreaterThan(0)
    } finally { await p.context().close() }
  }
}, 60_000)
