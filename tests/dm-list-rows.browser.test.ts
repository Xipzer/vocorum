// The Messages list on a phone, as Discord's iPhone one (his crawl 2130/010, size-phone-discord.md):
// under the title Search, Add Friends and New Message; each row the name and how long ago, then who
// said what last ("You: ..."), kept right as messages come, change and go. A computer's list keeps
// its search field, its "Direct messages" head and its one-line rows, as Discord's desktop.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { pairedDevice } from './helpers.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let owner: Awaited<ReturnType<typeof pairedDevice>>
let dm = ''
let first = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  owner = await pairedDevice(f.hub, 'dm-maker')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })).id
  first = (await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'The **latch** is ordered.' } })).id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const messages = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.rail-item[aria-label="Direct messages"]').first().tap()
  await p.locator('.dm-list').waitFor()
}
const font = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => getComputedStyle(el).fontSize)

for (const width of [390, 430])
  test.skipIf(!behaviour)(`a phone at ${width}: Discord's Messages head and two-line rows that follow the chat`, async () => {
    const p = await f.page({ width, height: width === 430 ? 932 : 844 }, { theme: 'dark' }, { touch: true })
    try {
      await messages(p)
      const head = p.locator('.side-head')
      expect(await head.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim()))).toEqual(['Find a conversation', 'Add Friends', 'New message'])
      expect(await p.locator('.dm-list .dm-head').count()).toBe(0)
      expect(await head.getByRole('textbox').count()).toBe(0)
      // Search: the field in the buttons' place, focused; Cancel puts them back.
      await head.getByRole('button', { name: 'Find a conversation' }).tap()
      const field = head.getByRole('textbox', { name: 'Find a conversation' })
      await expect.poll(() => field.evaluate((el) => el === document.activeElement)).toBe(true)
      await field.fill('zzz')
      await p.getByText('No conversations match').waitFor()
      await head.getByRole('button', { name: 'Cancel' }).tap()
      await head.getByRole('button', { name: 'Add Friends' }).waitFor()
      const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
      await row.waitFor()
      // The row: the name and how long ago on one line, what was said last under it.
      expect(await row.locator('.dm-ago').innerText()).toBe('now')
      expect((await row.locator('.dm-last').innerText()).trim()).toBe('You: The latch is ordered.')
      const rect = (l: typeof row) => l.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect)
      const [name, ago, last, box] = await Promise.all([rect(row.locator('.channel-name')), rect(row.locator('.dm-ago')), rect(row.locator('.dm-last')), rect(row)])
      expect(last.top).toBeGreaterThanOrEqual(name.bottom - 1)
      expect(Math.abs((ago.top + ago.bottom) / 2 - (name.top + name.bottom) / 2)).toBeLessThan(3)
      expect(box.right - ago.right).toBeLessThanOrEqual(20)
      expect([await font(p, '.dm-row .channel-name'), await font(p, '.dm-row .dm-last'), await font(p, '.dm-row .dm-ago')]).toEqual(['16px', '14px', '12px'])
      // Live: a new message takes the line, an edit changes it, a deletion gives it back to the one before.
      const next = await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'Fitting it Monday.' } })
      await expect.poll(() => row.locator('.dm-last').innerText()).toBe('You: Fitting it Monday.')
      await owner.json(`/client/channels/${dm}/messages/${next.id}`, { method: 'PATCH', json: { content: 'Fitting it Tuesday.' } })
      await expect.poll(() => row.locator('.dm-last').innerText()).toBe('You: Fitting it Tuesday.')
      expect((await owner.fetch(`/client/channels/${dm}/messages/${next.id}`, { method: 'DELETE' })).status).toBe(204)
      await expect.poll(() => row.locator('.dm-last').innerText()).toBe('You: The latch is ordered.')
      expect(first).toBeTruthy()
    } finally { await p.context().close() }
  }, 90_000)

// An iPad's list is the phone's, as Discord's iPad one (DI/ipad/005): the same head and two-line rows.
test.skipIf(!behaviour)('an iPad: the Messages list has Discord\'s head and two-line rows', async () => {
  const p = await f.page({ width: 1180, height: 820 }, { theme: 'dark' }, { touch: true })
  try {
    await f.go(p, `#/c/${dm}`)
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    await row.waitFor()
    const head = p.locator('.side-head')
    expect(await head.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim()))).toEqual(['Find a conversation', 'Add Friends', 'New message'])
    expect(await head.locator('.side-title').innerText()).toMatch(/^Messages\s*$/)
    await expect.poll(() => row.locator('.dm-last').innerText()).toMatch(/^You: /)
    expect(await row.locator('.dm-ago').count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: the list keeps its field, its head and one-line rows', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${dm}`)
    await p.locator('.dm-list .dm-row', { hasText: 'robin' }).waitFor()
    expect(await p.locator('.side-head').getByRole('textbox', { name: 'Find a conversation' }).count()).toBe(1)
    expect(await p.locator('.dm-list .dm-head').count()).toBe(1)
    expect(await p.locator('.dm-list .dm-last, .dm-list .dm-ago').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
