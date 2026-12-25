// Settings, Devices: which device was added on which, and what is said of them when that one is signed out.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, type Fold } from './fold-kit.ts'

const check = test.skipIf(!ready)
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) check(`a device that is signed out names the ones added on it (${size})`, async () => {
  const p = await f.page(size, {}, size === 'desktop' ? {} : { touch: true, ios: true }), at = Date.now() - 3 * 24 * 60 * 60_000
  let devices = [['desk', 'Desk'], ['iphone', 'iPhone'], ['ipad', 'iPad', 'iphone'], ['mac', 'Mac']].map(([id, name, added_on]) => ({ id, name, created_at: at, last_seen_at: at, current: id === 'desk', online: id === 'desk', push: true, ...(added_on && { added_on }), ...(id === 'iphone' && { invited: ['Sam', 'Eva'], passes: 1 }) }))
  await p.route('**/client/devices', (r) => r.fulfill({ json: { devices } }))
  await p.route('**/client/devices/*', (r) => { const id = r.request().url().split('/').at(-1); devices = devices.filter((d) => d.id !== id); return r.fulfill({ json: { revoked: id, signed_out: false } }) })
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (size === 'desktop') await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
  else {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
  }
  await p.locator('.settings-nav-item, .settings-phone-row').filter({ hasText: /^Devices$/ }).first().click()
  const row = (name: string) => p.locator('.settings-list-row', { has: p.locator('.settings-label', { hasText: new RegExp(`^${name}$`) }) })
  await row('iPad').getByText(/Added .+ on iPhone/).waitFor()
  await still(p, `device-lost-list-${size}`)
  await row('iPhone').getByRole('button', { name: 'Sign out' }).click()
  await p.getByText('Sign out iPhone?').waitFor()
  await p.locator('.settings-list-row', { hasText: 'Sign out iPhone?' }).getByRole('button', { name: 'Sign out' }).click()
  await p.getByText('iPhone is signed out. iPad was added on it: sign that out too if iPhone is lost. Sam and Eva were invited on it: if that wasn’t you, remove them. A pass was made on it: if that wasn’t you, end it in Passes.').waitFor()
  await still(p, `device-lost-said-${size}`)
  expect(await row('iPhone').count()).toBe(0)
  await p.context().close()
}, 60_000)
