// A channel row's menu (a hold on touch, a right click with a mouse) has Invite people, as Discord's:
// on touch it is the way in, since the row's invite icon shows only under a hovering pointer.
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('a channel row\'s menu offers Invite people, which opens the people to invite', async () => {
  const f = await startFold()
  try {
    const p = await f.page({ width: 1024, height: 1366 }, {}, { touch: true, ios: true })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.sidebar .channel-list .channel').first().click({ button: 'right' })
    const item = p.locator('.sheet-layer .sheet-item', { hasText: 'Invite people' })
    await item.waitFor()
    await item.click()
    await p.getByRole('dialog', { name: 'Server settings' }).waitFor()
  } finally { await f.stop() }
}, 40_000)
