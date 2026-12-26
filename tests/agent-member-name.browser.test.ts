// The agents of a hub write as one bot. Settings, Members calls it what the chat calls the agent where there is one
// computer, and names the computers where there are more: its own account name is nothing he has seen.
import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'

test.skipIf(!behaviour)('Settings, Members calls the agent of the only computer by the name it has in the chat', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const chat = await p.locator('.message .author').first().innerText()
    await p.locator('.side-head .side-title').first().click()
    await p.getByRole('menuitem', { name: 'Server Settings' }).click()
    await p.locator('.settings-nav-item', { hasText: 'Members' }).first().click()
    const bot = p.locator('.settings-member', { hasText: 'Bot' }).locator('.settings-label')
    await expect.poll(async () => (await bot.first().innerText()).split('\n')[0]).toBe(chat)
  } finally { await f.stop() }
}, 90_000)
