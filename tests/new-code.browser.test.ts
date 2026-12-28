// The codes the owner sends, on the page: each card brings the other device in, someone who was here is invited again by
// the name he types, anyone's row makes a new code, and signing out the only device says how to come back.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const WAYS = (code: string) => ({ hub: { name: 'hub.example.test', short: 'desk' }, link: `http://hub.example.test:47080/?code=${code}&h=hub.example.test&p=47443&fp=${'ab'.repeat(32)}` })
async function members(size: 'desktop' | 'phone' = 'desktop', { reached = true, section = 'Members' }: { reached?: boolean; section?: string } = {}) {
  const p = await f.page(size, { theme: 'dark' })
  const asked: string[] = []
  const answer = async (route: any) => {
    if (route.request().method() === 'GET') return route.continue()
    asked.push(`${new URL(route.request().url()).pathname.split('/').pop()} ${route.request().postData()}`)
    const response = await route.fetch(), json = await response.json()
    await route.fulfill({ response, json: { ...json, ...(json.code && reached && { ways: WAYS(json.code) }) } })
  }
  await p.route('**/client/guilds/*/invites', answer)
  await p.route('**/client/users/*/welcome', answer)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: new RegExp(`^${section}$`) }).first().tap()
  } else {
    if (section === 'Members') {
      await p.locator('.side-head .side-title').first().click()
      await p.getByRole('menuitem', { name: 'Server Settings' }).click()
    } else {
      await p.locator('.user-panel').getByRole('button', { name: /settings/i }).first().click()
      await p.getByRole('button', { name: 'User Settings' }).click()
    }
    await p.locator('.settings-nav-item', { hasText: section }).first().click()
  }
  return { p, asked, page: p.locator('.settings-content') }
}
const card = (p: Page) => p.locator('.settings-code')
const shoot = async (p: Page, name: string) => { if (stage) await p.screenshot({ path: `${shots}/${stage}-${name}.png`, animations: 'disabled' }) }
const row = (p: Page, name: string) => p.locator('.settings-member', { hasText: name })

test.skipIf(!ready)('someone who was here: his name brings him back, with the code to send', async () => {
  const rob = await memberDevice(f.hub, 'rob')
  const { p, asked, page } = await members()
  await row(p, 'rob').waitFor()
  await p.evaluate((id) => fetch(`/client/people/${id}/end`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), rob.userId)
  await expect.poll(() => row(p, 'rob').count()).toBe(0)
  await page.getByRole('button', { name: 'Invite a person' }).click()
  await page.getByRole('textbox', { name: 'Username' }).fill('rob')
  await page.getByRole('button', { name: 'Create invite' }).click()
  await page.getByText('You invited rob before.').waitFor()
  expect(await card(p).count()).toBe(0)
  await expect.poll(() => page.getByRole('button', { name: 'Create invite' }).count()).toBe(0)
  await shoot(p, 'known')
  await page.getByRole('button', { name: 'Invite again' }).click()
  await card(p).getByRole('img', { name: 'QR code of the link' }).waitFor()
  expect(await card(p).innerText()).toMatch(/Hub: desk[^]*For rob\s+Ends tomorrow/)
  expect(asked.at(-1)).toBe(`invites {"user_id":"${rob.userId}"}`)
  await row(p, 'rob').waitFor()
  await shoot(p, 'taken-back')
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`a new code from his row, whoever he is: where he is still signed in, it asks first (${size})`, async () => {
  const name = `una${size}`, una = await memberDevice(f.hub, name)
  const { p, asked } = await members(size), phone = size === 'phone'
  // On a phone it stands on the page behind his row.
  await (phone ? p.locator('.settings-item', { hasText: name }) : row(p, name).getByRole('button', { name: `More for ${name}` })).click()
  await p.getByRole(phone ? 'button' : 'menuitem', { name: 'New sign-in code' }).click()
  const ask = p.getByRole('alertdialog', { name: `New code for ${name}?` })
  await ask.getByText('It signs out the device they are signed in on.').waitFor()
  await shoot(p, `still-${size}`)
  expect((await una.device.fetch('/client/state')).status).toBe(200)
  await ask.getByRole('button', { name: 'New code' }).click()
  await card(p).getByRole('img', { name: 'QR code of the link' }).waitFor()
  expect(asked).toEqual(['welcome {"again":false}', 'welcome {"again":true}'])
  expect((await una.device.fetch('/client/state')).status).not.toBe(200)
  await expect.poll(() => card(p).evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
  await shoot(p, `row-${size}`)
  // It runs out while it stands there: the next one is a press away.
  if (size === 'desktop') {
    await p.clock.install({ time: Date.now() })
    await p.clock.setSystemTime(Date.now() + 25 * 3_600_000)
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await row(p, name).getByText('The code expired.').waitFor()
    await p.clock.setSystemTime(Date.now())
    await row(p, name).getByRole('button', { name: 'New code' }).click()
    await expect.poll(() => asked.length).toBe(3)
    await card(p).getByRole('img', { name: 'QR code of the link' }).waitFor()
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a hub only this computer reaches: the code without a picture and a link that lead nowhere', async () => {
  const { p, page } = await members('desktop', { reached: false })
  await page.getByRole('button', { name: 'Invite a person' }).click()
  await page.getByRole('textbox', { name: 'Username' }).fill('kim')
  await page.getByRole('button', { name: 'Create invite' }).click()
  await card(p).getByText('Only this computer reaches the hub', { exact: false }).waitFor()
  expect(await card(p).getByRole('img').count()).toBe(0)
  expect(await card(p).getByRole('button').allTextContents()).toEqual(['End link'])
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('signing out the only device says how to come back', async () => {
  const { p, page } = await members('desktop', { section: 'Devices' })
  const only = async (route: any) => { const response = await route.fetch(), json = await response.json(); await route.fulfill({ response, json: { ...json, devices: json.devices.filter((d: any) => d.current) } }) }
  const own = () => page.getByRole('button', { name: 'Log Out', exact: true }).first().click()
  await own()
  await p.getByRole('alertdialog', { name: 'Log out this device?' }).getByText('You will need a new pairing code.').waitFor()
  await p.keyboard.press('Escape')
  await p.getByRole('alertdialog').waitFor({ state: 'detached' })
  await p.route('**/client/devices', only)
  await p.locator('.settings-nav-item', { hasText: 'Accessibility' }).first().click()
  await p.locator('.settings-nav-item', { hasText: 'Devices' }).first().click()
  await own()
  const last = p.locator('.confirm-card')
  await last.getByText('Log out your only device?').waitFor()
  await last.getByText('To come back, run this on the hub’s computer:').waitFor()
  await last.getByRole('button', { name: /^Copy vocorum pair \w/ }).waitFor()
  await shoot(p, 'only')
  await p.context().close()
}, 60_000)
