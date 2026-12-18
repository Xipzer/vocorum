import { expect, test } from 'vitest'
import { ready, shots, stage, startFold } from './fold-kit.ts'

test.skipIf(!ready)('phone app: only a created invite can be shared, and the link matches its code', async () => {
  const f = await startFold()
  try {
    const p = await f.page('phone', {}, { ios: true })
    await p.addInitScript(() => {
      const record = (url: string) => { document.body.dataset.inviteMatches = String(url === `${location.origin}/#pair=${document.querySelector('.settings-code code')?.textContent}`) }
      Object.defineProperty(navigator, 'share', { value: async ({ url }: ShareData) => record(url!) })
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (url: string) => record(url) } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Members$/ }).first().tap()
    await p.locator('.settings-content').getByRole('button', { name: 'Invite a person' }).tap()
    const share = p.getByRole('button', { name: 'Share invite' })
    expect(await share.count()).toBe(0)
    await p.getByRole('textbox', { name: 'Username' }).fill('testguest')
    await p.getByRole('button', { name: 'Create invite' }).tap()
    const card = p.locator('.settings-code')
    await card.getByRole('img', { name: 'Pairing QR code' }).waitFor()
    if (stage) for (const theme of ['vocorum', 'dark']) {
      await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
      await card.screenshot({ path: `${shots}/invite-${stage}-${theme}.png`, mask: [card.locator('code, svg.settings-qr')], maskColor: '#444', animations: 'disabled' })
    }
    expect(await share.count()).toBe(1)
    for (const button of [share, card.getByRole('button', { name: 'Copy link' })]) {
      await p.evaluate(() => { delete document.body.dataset.inviteMatches })
      await button.tap()
      expect(await p.locator('body').getAttribute('data-invite-matches')).toBe('true')
    }
  } finally { await f.stop() }
}, 60_000)
