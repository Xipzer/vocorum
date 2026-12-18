// Phones: Bookmarks and Reminders open from For you's More menu over the Inbox. Back takes him to For
// you with focus on More, where he went in, not on the page body.
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

for (const child of ['Bookmarks', 'Reminders'] as const) test.skipIf(!ready)(`Back from ${child} puts focus on More`, async () => {
  const f = await startFold()
  try {
    const p = await f.page('phone')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel > .inbox-button').tap()
    const panel = p.locator('.inbox-panel')
    await panel.getByRole('button', { name: 'More', exact: true }).focus()
    await p.keyboard.press('Enter')
    await p.getByRole('menuitem', { name: child }).focus()
    await p.keyboard.press('Enter')
    await panel.locator('.panel-title, h2', { hasText: child }).or(panel.getByText(`No ${child.toLowerCase()}`)).first().waitFor()
    await p.goBack()
    await panel.getByRole('button', { name: 'More', exact: true }).waitFor()
    await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('More')
  } finally { await f.stop() }
}, 40_000)
