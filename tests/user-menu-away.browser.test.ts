// A press outside the user menu puts it away and does only that; what he presses next is heard.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const open = async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await p.locator('.user-panel-me').click()
  await expect.poll(() => p.locator('.user-panel-me').getAttribute('aria-expanded')).toBe('true')
  return { p, row: p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).first() }
}
const shut = (p: Awaited<ReturnType<typeof open>>['p']) => expect.poll(() => p.locator('.user-panel-me').getAttribute('aria-expanded')).toBe('false')

test.skipIf(!behaviour)('a right-click on a channel with the user menu open: the first pick in the channel\'s menu works', async () => {
  const { p, row } = await open()
  try {
    await row.click({ button: 'right' })
    const item = p.getByRole('menuitem', { name: 'Mute Channel' })
    await item.waitFor()
    await shut(p)
    await item.click()
    await p.getByRole('menuitem', { name: 'For 15 minutes' }).waitFor({ timeout: 1500 })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a press that puts the menu away opens nothing under it, however long it is held', async () => {
  const { p, row } = await open()
  try {
    const at = (await row.boundingBox())!
    await p.mouse.move(at.x + 40, at.y + at.height / 2)
    await p.mouse.down()
    await p.waitForTimeout(1000)
    await p.mouse.up()
    await shut(p)
    await p.waitForTimeout(300)
    expect(await p.evaluate(() => location.hash)).toContain(f.demo.kimaki.id)
    // The next press is his again.
    await row.click()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain(f.demo.website.id)
  } finally { await p.context().close() }
}, 60_000)
