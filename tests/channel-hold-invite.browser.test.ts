// A channel row's menu (a hold on touch, a right click with a mouse) has an invite, as Discord's: on
// touch it is the way in, since the row's invite icon shows only under a hovering pointer. It says
// what it does: it opens the server's people to invite, so it reads Invite to Server (batch510 N4).
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('a channel row\'s menu offers Invite to Server, which opens the server\'s people to invite', async () => {
  const f = await startFold()
  try {
    const p = await f.page({ width: 1024, height: 1366 }, {}, { touch: true, ios: true })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.sidebar .channel-list .channel').first().click({ button: 'right' })
    await p.locator('.sheet-layer .sheet-item').first().waitFor()
    expect(await p.locator('.sheet-layer .sheet-item', { hasText: 'Invite to Channel' }).count()).toBe(0)
    const item = p.locator('.sheet-layer .sheet-item', { hasText: 'Invite to Server' })
    await item.waitFor()
    await item.click()
    await p.getByRole('dialog', { name: 'Server settings' }).waitFor()
  } finally { await f.stop() }
}, 40_000)
