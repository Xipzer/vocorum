// Phones: Back from a Settings page and in again comes back where he was on it, also on a page
// whose list is read again on the way in and arrives after the page is drawn.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const devices = Array.from({ length: 40 }, (_, n) => ({ id: `d${n}`, name: `Sample device ${n + 1}`, created_at: 1_700_000_000_000, last_seen_at: 1_700_000_000_000, current: n === 0, online: false, push: false }))

for (const motion of ['no-preference', 'reduce'] as const) test.skipIf(!ready)(`a late Devices list comes back where he left it, ${motion}`, async () => {
  const p = await f.page('phone')
  try {
    await p.emulateMedia({ reducedMotion: motion })
    let reads = 0
    await p.route('**/client/devices', async r => {
      if (r.request().method() !== 'GET') return r.fallback()
      if (++reads > 1) await new Promise(resolve => setTimeout(resolve, 400))
      await r.fulfill({ json: { devices } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-list').waitFor()
    const row = p.locator('.settings-phone-row', { hasText: /^Devices$/ })
    const content = p.locator('.settings-push.page .settings-content')
    await row.tap()
    await p.getByText('Sample device 40').waitFor({ state: 'attached' })
    const left = await content.evaluate(el => { el.scrollTop = 600; return el.scrollTop })
    expect(left).toBe(600)
    await p.goBack()
    await content.waitFor({ state: 'detached' })
    await row.tap()
    await p.getByText('Sample device 40').waitFor({ state: 'attached' })
    expect(reads).toBeGreaterThan(1)
    await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeCloseTo(600, -1)
  } finally { await p.context().close() }
}, 40_000)
