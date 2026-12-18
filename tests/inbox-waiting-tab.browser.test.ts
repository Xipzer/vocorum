// The Inbox comes back on the tab he left it on (tab-memory.ts), but the bell that says something
// new waits for him opens where it waits, For you, as Agents opens on Waiting. Once he has seen it
// there, his own tab comes back again.
import { expect, test } from 'vitest'
import { engine, ready, startFold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

test.skipIf(!ready)('a request that arrived since he left the Inbox on Bookmarks opens it on For you; seen, Bookmarks comes back', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const selected = () => p.locator('.inbox-tabs [role=tab][aria-selected=true]').innerText()
    const bell = p.locator('.inbox-button').first()
    const leaveOn = async (tab: RegExp) => {
      await p.getByRole('tab', { name: tab }).click()
      await expect.poll(selected).toMatch(tab)
      await p.keyboard.press('Escape')
      await p.locator('.inbox-tabs').waitFor({ state: 'detached' })
    }
    await bell.click()
    await leaveOn(/^Bookmarks/)
    const before = await bell.getAttribute('aria-label')
    await f.hub.requests.create({ method: 'POST', route: `/client/guilds/${f.demo.website.guildId}/invites`, body: { username: 'sampleguest' }, reason: 'Sample request', origin: 'fixture' })
    await expect.poll(() => bell.getAttribute('aria-label')).not.toBe(before)
    await bell.click()
    await expect.poll(selected).toMatch(/^For you/)
    await p.locator('.inbox-panel').getByText('Sample request').waitFor()
    await leaveOn(/^Bookmarks/)
    await bell.click()
    await expect.poll(selected).toMatch(/^Bookmarks/)
  } finally { await f.stop() }
}, 40_000)
