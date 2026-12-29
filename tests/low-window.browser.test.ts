// A window low and narrow as a laptop's at 150 % or a page at 200 % makes it: all of the app can still be reached with a mouse.
import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { PICTURE } from './surfaces-kit.ts'

test.skipIf(!behaviour)('files in the message box leave the text in the window, also under a reply', async () => {
  const f = await startFold({ glass: { width: 911, height: 480, scale: 1.5 } })
  try {
    const p = await f.page('desktop', { theme: 'dark' }), box = p.locator('.composer textarea').first()
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('input[type=file]').first().setInputFiles([PICTURE, PICTURE])
    await p.locator('.upload-tile').nth(1).waitFor()
    const foot = () => box.evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom))
    await expect.poll(foot).toBeGreaterThan(7)
    await p.locator('.app > .chat .message .markdown').last().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reply', exact: true }).click()
    await p.locator('.reply-bar').waitFor()
    await expect.poll(foot).toBeGreaterThan(7)
    // A tile keeps room for its name and its three buttons.
    expect(await p.locator('.upload-tile').first().evaluate((el) => [...el.querySelectorAll('.upload-actions, .upload-tile-name')].every((x) => x.getBoundingClientRect().height > 15))).toBe(true)
  } finally { await f.stop() }
}, 60_000)

test.skipIf(!behaviour)('a menu that stands at half its height is drawn up by the wheel, and scrolls to its last row', async () => {
  const f = await startFold({ glass: { width: 640, height: 360, scale: 2 } })
  try {
    const p = await f.page('desktop', { theme: 'dark' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.app > .chat .message .markdown').last().click({ button: 'right' })
    await p.locator('.sheet.half').waitFor()
    await p.mouse.move(320, 300)
    await p.mouse.wheel(0, 100)
    await p.locator('.sheet:not(.half)').waitFor()
    await p.mouse.wheel(0, 2000)
    await expect.poll(() => p.locator('.sheet .sheet-item').last().evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
  } finally { await f.stop() }
}, 60_000)
