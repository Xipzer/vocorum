// A permission refresh holds the member list back while it is checked, but the Members panel and a
// profile open from it stay, and Escape still takes focus back to the row.
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('a permission refresh while a profile is open keeps it and its way back', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Members' }).first().click()
    const row = p.locator('.panel-body button.member', { hasText: 'owner' })
    await row.click()
    const sheet = p.locator('.profile-sheet')
    await sheet.waitFor()
    const before = await sheet.elementHandle()
    const read = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', {})
    await read
    await p.waitForTimeout(300)
    expect(await before!.evaluate(el => el.isConnected)).toBe(true)
    await p.keyboard.press('Escape')
    await expect.poll(() => p.evaluate(() => (document.activeElement as HTMLElement | null)?.closest('button.member')?.textContent ?? document.activeElement?.tagName)).toContain('owner')
  } finally { await f.stop() }
}, 40_000)
