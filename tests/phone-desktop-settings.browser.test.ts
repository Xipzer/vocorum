// A phone has no columns to widen or fold, so Appearance does not offer to reset their widths there.
// A computer still has the row.
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('Appearance on a phone has no Column widths; on a computer it does', async () => {
  const f = await startFold()
  try {
    const p = await f.page('phone')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Appearance$/ }).tap()
    const content = p.locator('.settings-push.page .settings-content')
    await content.getByText('Linked sessions in the channel list').first().waitFor()
    expect(await content.getByText('Column widths').count()).toBe(0)
    await p.context().close()
    const d = await f.page('desktop')
    await f.go(d, `#/c/${f.demo.website.id}`)
    await d.getByRole('button', { name: 'Settings', exact: true }).click()
    await d.getByRole('button', { name: 'User settings' }).click()
    const layer = d.getByRole('dialog', { name: 'User settings' })
    await layer.locator('.settings-nav-item', { hasText: /^Appearance$/ }).click()
    await layer.getByText('Column widths').first().waitFor()
  } finally { await f.stop() }
}, 60_000)
