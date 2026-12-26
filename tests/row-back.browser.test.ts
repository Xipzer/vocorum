// Back to a list a message was opened from: the row he opened stands where he left it, on a phone and an iPad, in each
// list of a chat's page.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, room = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const c = await f.demo.website.threads.create({ name: 'Orchard plan' })
  room = c.id
  for (let i = 0; i < 45; i++) {
    const m = await c.send(`Tree ${i} https://example.com/tree-${i}`)
    await m.pin()
  }
}, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

for (const [name, size] of [['a phone', 'phone'], ['an iPad', { width: 1032, height: 1376 }]] as const) for (const tab of ['Links', 'Pins'])
  test.skipIf(!behaviour)(`${name}: Back to ${tab} finds the row he opened where he left it`, async () => {
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${room}`)
      await p.locator('.chat-header .chat-title').tap()
      await p.getByRole('tab', { name: tab }).tap()
      const row = () => p.locator('.channel-panel [data-place]').filter({ hasText: /tree-12(?!\d)/ }).locator('visible=true').first()
      // On the list's second page: Back has both pages again.
      if (tab === 'Links') await p.locator('.channel-panel [data-place]').last().evaluate((el) => el.scrollIntoView())
      await row().waitFor()
      await row().evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await p.waitForTimeout(500)
      const top = () => row().evaluate((el) => Math.round(el.getBoundingClientRect().top))
      const was = await top()
      await (tab === 'Pins' ? row().getByRole('button', { name: 'Jump to message' }) : row()).tap()
      await p.locator('.message.highlight', { hasText: 'Tree 12 ' }).waitFor()
      await p.waitForTimeout(600)
      if (name === 'a phone') await p.locator('.chat-header .menu').first().tap()
      else await p.goBack()
      await row().waitFor()
      await expect.poll(async () => Math.abs(await top() - was)).toBeLessThanOrEqual(2)
    } finally { await p.context().close() }
  }, 60_000)
