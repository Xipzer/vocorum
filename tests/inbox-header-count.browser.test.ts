// The Inbox header's count is the shown tab's: For you counts what waits there, Unreads its chats
// (the number on its tab), Mentions the unread ones. A request waiting in For you is not added to
// the count of another tab.
import { expect, test } from 'vitest'
import { engine, ready, startFold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

test.skipIf(!ready)('the header counts the shown tab, not every tab at once', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await f.hub.requests.create({ method: 'POST', route: `/client/guilds/${f.demo.website.guildId}/invites`, body: { username: 'sampleguest' }, reason: 'Sample request', origin: 'fixture' })
    await p.locator('.inbox-button').first().click()
    const panel = p.locator('.inbox-panel')
    const count = async () => {
      const c = panel.locator('.panel-count')
      return (await c.count()) ? Number(await c.first().innerText()) : 0
    }
    await panel.getByRole('tab', { name: /^For you/ }).click()
    await panel.getByText('Sample request').waitFor()
    const you = await count()
    expect(you).toBeGreaterThanOrEqual(1)
    const unreads = panel.getByRole('tab', { name: /^Unreads/ })
    await unreads.click()
    const label = Number((await unreads.innerText()).match(/\d+/)?.[0] ?? 0)
    await expect.poll(count).toBe(label)
    const mentions = panel.getByRole('tab', { name: /^Mentions/ })
    await mentions.click()
    const unread = Number((await mentions.locator('[title]').getAttribute('title').catch(() => null))?.match(/\d+/)?.[0] ?? 0)
    await expect.poll(count).toBe(unread)
    await panel.getByRole('tab', { name: /^For you/ }).click()
    await expect.poll(count).toBe(you)
  } finally { await f.stop() }
}, 40_000)
