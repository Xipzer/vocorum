// Settings, as Discord's: Log Out asks first (from the settings list and the user menu); a Reduce
// motion switch in Accessibility that stops animations whatever the system says and follows it
// when off; Devices can sign out every other device at once, after a confirm. FOLD_SHOTS takes
// each in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Two more of his devices, for Sign out of all other devices.
  for (const name of ['Old laptop', 'Spare phone']) await f.hub.store.createDevice(name, f.owner)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function settings(page: string, theme: 'vocorum' | 'dark' = 'vocorum', size: 'desktop' | 'phone' = 'desktop') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  // The gear opens the user menu; User Settings opens the settings (Log Out is in both).
  if (page !== 'Log Out') await p.getByRole('button', { name: 'User Settings' }).click()
  await p.getByRole('button', { name: page, exact: true }).first().click()
  return p
}

test.skipIf(!behaviour)('Log Out asks first; Cancel keeps him signed in', async () => {
  const p = await settings('Log Out')
  const dialog = p.getByRole('dialog', { name: 'Log Out' })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => dialog.count()).toBe(0)
  expect(await p.getByLabel('Pairing code').count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Log Out that the hub refuses says so in its dialog, and can be pressed again', async () => {
  const p = await settings('Log Out')
  const dialog = p.getByRole('dialog', { name: 'Log Out' })
  await p.route('**/client/auth/logout', (r) => r.fulfill({ status: 500, json: { error: 'disk' } }))
  await dialog.getByRole('button', { name: 'Log Out' }).click()
  await dialog.getByRole('alert').filter({ hasText: 'You are still logged in.' }).waitFor()
  expect(await dialog.getByRole('button', { name: 'Log Out' }).isEnabled()).toBe(true)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Reduce motion: on, motion stops whatever the system says; off, it follows the system', async () => {
  const p = await settings('Accessibility')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const reduced = () => p.evaluate(() => [document.documentElement.dataset['motion'] ?? null, getComputedStyle(document.documentElement).getPropertyValue('--nav').trim()])
  // Off: what the system says, taken up when it changes.
  await expect.poll(async () => (await reduced())[0]).toBe(null)
  const system = await reduced()
  await p.getByRole('switch', { name: 'Reduce motion' }).click()
  expect(await reduced()).toEqual(['reduce', '0ms'])
  expect(await p.evaluate(() => localStorage.getItem('reduce-motion'))).toBe('on')
  // Kept across a reload.
  await p.reload()
  await p.locator('.composer textarea').first().waitFor()
  expect(await reduced()).toEqual(['reduce', '0ms'])
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User Settings' }).click()
  await p.getByRole('button', { name: 'Accessibility', exact: true }).first().click()
  await p.getByRole('switch', { name: 'Reduce motion' }).click()
  expect(await reduced()).toEqual(system)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Devices: Sign out of all other devices asks, then signs out every other one', async () => {
  const p = await settings('Devices')
  // A device that was added and never came.
  await p.locator('.settings-list-row', { hasText: 'Old laptop' }).getByText('Not used yet', { exact: false }).waitFor()
  const button = p.getByRole('button', { name: 'Sign out of all other devices' })
  await button.click()
  await p.getByRole('button', { name: 'Sign out', exact: true }).last().click()
  await p.getByText(/devices? (is|are) signed out/).waitFor()
  expect(await p.locator('.settings-list-row').count()).toBe(1)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: Log Out, Accessibility and Devices, ${theme} theme`, async () => {
    const p: Page = await settings('Accessibility', theme)
    await p.getByRole('switch', { name: 'Reduce motion' }).waitFor()
    await still(p, `settings-motion-${theme}`)
    await p.getByRole('button', { name: 'Devices', exact: true }).first().click()
    await p.locator('.settings-list-row').first().waitFor()
    await still(p, `settings-devices-${theme}`)
    await p.getByRole('button', { name: 'Log Out', exact: true }).first().click()
    await p.getByRole('dialog', { name: 'Log Out' }).waitFor()
    await still(p, `settings-logout-${theme}`)
    await p.context().close()
  }, 90_000)
