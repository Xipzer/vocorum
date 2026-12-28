// On a page too narrow for two buttons beside the words a row has one thing at its right, and what more there is to do stands on the
// page behind it (SettingsKit.tsx, Behind): pushed in over its section as that is over the list, and taken off by Back and by a finger.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState, shownTexts } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const page = '.settings-push.page:not(.behind)', behind = '.settings-behind > .behind'
const still = (p: Page) => p.waitForFunction(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))
const open = async (section: string, size: 'phone' | { width: number; height: number } = 'phone', before?: (p: Page) => Promise<unknown>) => {
  const p = await f.page(size)
  await before?.(p)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().click()
  await p.locator('.user-panel-me').click()
  await p.locator('.profile-dock button').click()
  await p.locator('.settings-phone-row', { hasText: new RegExp(`^${section}$`) }).first().click()
  await p.locator(`${page} .settings-group`).first().waitFor()
  await still(p)
  return { p, content: p.locator(`${page} .settings-content`), over: p.locator(behind) }
}

test.skipIf(!behaviour)('Back from a section is one step, to the list, also where a page before this one has left its entries', async () => {
  // As a reload or an update leaves them. React numbers what is open from the start again: each of its numbers was taken before.
  const { p } = await open('Notifications', 'phone', (p) => p.addInitScript(() => {
    if (history.state === null) history.replaceState({ layers: Array.from({ length: 999 }, (_, n) => `_r_${n.toString(32)}_`) }, '')
  }))
  try {
    await p.goBack()
    await p.locator(page).waitFor({ state: 'detached' })
    await p.locator('.settings-phone-list').waitFor()
    await p.goBack()
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    await p.locator('.app').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a secret has one line in the list; its page has the rest, and goes with it', async () => {
  const secret = (name: string, more: object = {}) => ({ name, machines: [], created_at: 0, updated_at: 0, last_used: null, ...more })
  let secrets = [secret('LIGHTHOUSE_API_KEY'), secret('WEATHER_TOKEN')]
  const { p, content, over } = await open('Secrets', 'phone', async (p) => {
    await p.route('**/client/secrets', (r) => r.fulfill({ json: { secrets } }))
    await p.route('**/client/secrets/WEATHER_TOKEN', (r) => { secrets = secrets.slice(0, 1); return r.fulfill({ status: 204 }) })
  })
  try {
    const rows = content.locator('.settings-item')
    await expect.poll(() => shownTexts(rows.locator('.settings-name'))).toEqual(['LIGHTHOUSE_API_KEY', 'WEATHER_TOKEN'])
    for (const row of await rows.all()) expect((await row.boundingBox())!.height).toBeLessThanOrEqual(64)
    expect(await content.locator('input, .button').count()).toBe(0)
    await content.getByRole('button', { name: 'WEATHER_TOKEN' }).tap()
    await over.getByText('Last used').waitFor()
    // What it lies over is not read out, and has no press.
    expect(await p.locator(page).getAttribute('aria-hidden')).toBe('true')
    await over.getByRole('button', { name: 'Remove' }).tap()
    const ask = p.getByRole('alertdialog')
    await ask.getByText('Agents can no longer use it.').waitFor()
    await ask.getByRole('button', { name: 'Remove' }).tap()
    await over.waitFor({ state: 'detached' })
    await expect.poll(() => shownTexts(rows.locator('.settings-name'))).toEqual(['LIGHTHOUSE_API_KEY'])
    expect(await p.locator(page).getAttribute('aria-hidden')).toBeNull()
    await content.getByRole('button', { name: 'Add a secret' }).tap()
    await over.getByRole('textbox', { name: 'Name' }).waitFor()
    // Back takes off that page alone.
    await p.goBack()
    await over.waitFor({ state: 'detached' })
    await content.getByRole('button', { name: 'Add a secret' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Escape takes off one page at a time, as Back does', async () => {
  const { p, content, over } = await open('Secrets', 'phone', (p) => p.route('**/client/secrets', (r) => r.fulfill({ json: { secrets: [] } })))
  try {
    await content.getByRole('button', { name: 'Add a secret' }).tap()
    await over.getByRole('textbox', { name: 'Name' }).focus()
    await p.keyboard.press('Escape')
    await over.waitFor({ state: 'detached' })
    await content.getByRole('button', { name: 'Add a secret' }).waitFor()
    await p.keyboard.press('Escape')
    await content.waitFor({ state: 'detached' })
    await p.locator('.settings-phone-row').first().waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('My Account: what he types stays open on the page; the pencil is on his picture, and his colour is a row', async () => {
  const { p, content, over } = await open('My Account')
  try {
    for (const name of ['Display Name', 'Bio', 'Device name']) await content.getByRole('textbox', { name }).waitFor()
    // An empty field says what it is for, or what shows in its place.
    expect(await content.getByRole('textbox', { name: 'Display Name' }).getAttribute('placeholder')).toBe('owner')
    expect(await content.getByRole('textbox', { name: 'Bio' }).getAttribute('placeholder')).toBe('Something about you. Links can be pressed.')
    expect(await shownTexts(content.locator('.settings-item .settings-name'))).toEqual(['Name colour'])
    expect(await content.locator('.button').count()).toBe(0)
    await content.getByRole('button', { name: 'Name colour' }).tap()
    await over.getByRole('button', { name: '#3498db' }).tap()
    await over.getByRole('button', { name: 'Back' }).tap()
    await over.waitFor({ state: 'detached' })
    await content.getByRole('img', { name: '#3498db' }).waitFor()
    await content.getByRole('button', { name: 'Change Avatar' }).tap()
    await over.getByRole('button', { name: 'Choose a picture' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

// Whatever its picture stands on, a pencil on it: where the page has room a small menu, else the page behind.
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a server's picture is changed and removed at the picture: ${size}`, async () => {
  const p = await f.page(size), wrote: string[] = []
  try {
    await rewriteState(p, (s) => ({ ...s, guild: { ...s.guild, icon: 'made-up' }, guilds: s.guilds.map((g) => ({ ...g, icon: 'made-up' })) }))
    await p.route('**/client/guild-icons/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="teal"/></svg>' }))
    await p.route('**/client/guilds/*/icon', (r) => { wrote.push(r.request().method()); return r.fulfill({ status: 503, json: { error: 'Not now' } }) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') {
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      await p.locator('.profile-dock button').tap()
      await p.locator('.settings-phone-row', { hasText: /^Overview$/ }).first().tap()
      await p.locator(`${page} .settings-server`).waitFor()
      await still(p)
    } else {
      await p.locator('.side-title').first().click()
      await p.getByRole('menuitem', { name: /Server Settings/ }).click()
    }
    const picture = p.getByRole('button', { name: 'Change Icon' })
    await picture.click()
    const rows = size === 'phone' ? p.locator(`${behind} .act`) : p.getByRole('menuitem')
    await rows.first().waitFor()
    expect(await shownTexts(rows)).toEqual(size === 'phone' ? ['Choose a picture', 'Remove'] : ['Change Icon', 'Remove Icon'])
    const picks = p.waitForEvent('filechooser')
    await rows.first().click()
    await picks
    if (size === 'desktop') await picture.click()
    await rows.last().click()
    await p.getByText('Not now').waitFor()
    expect(wrote).toEqual(['DELETE'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a device is renamed on its page, and the list has the new name', async () => {
  const { p, content, over } = await open('Devices')
  try {
    expect(await content.locator('.button').count()).toBe(0)
    await content.locator('.settings-item.opens:has(.settings-device)').first().tap()
    await over.getByRole('button', { name: 'Rename' }).tap()
    await over.getByRole('textbox', { name: 'Device name' }).fill('Desk upstairs')
    await over.getByRole('button', { name: 'Save' }).tap()
    await expect.poll(() => over.getByRole('heading', { level: 3 }).innerText()).toBe('Desk upstairs')
    await over.getByRole('button', { name: 'Log Out' }).waitFor()
    await over.getByRole('button', { name: 'Back' }).tap()
    await over.waitFor({ state: 'detached' })
    await content.getByRole('button', { name: 'Desk upstairs' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('a finger from the left edge takes off the page behind a row, then its section', async () => {
  const { p, content, over } = await open('Devices', 'phone', (p) => p.emulateMedia({ reducedMotion: 'no-preference' }))
  try {
    const cdp = await p.context().newCDPSession(p), left = (of: string) => p.locator(of).evaluate((el) => Math.round(el.getBoundingClientRect().left))
    const drag = async (to: number, lift = true) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 8, y: 420 }] })
      for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 8 + ((to - 8) * i) / 10, y: 420 }] }); await p.waitForTimeout(30) }
      if (lift) { await p.waitForTimeout(150); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
    }
    await content.locator('.settings-item.opens:has(.settings-device)').first().tap()
    await over.waitFor()
    await still(p)
    await drag(108, false)
    expect(Math.abs((await left(behind)) - 100)).toBeLessThanOrEqual(2)
    expect(await left(page)).toBeLessThan(0)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => left(behind)).toBe(0)
    await still(p)
    // Past a third it is off, and its section is there at once: no move of its own after the finger's.
    await p.evaluate(() => { const w = window as unknown as { begun: string[] }; w.begun = []; addEventListener('animationstart', (e) => w.begun.push(e.animationName), true) })
    await drag(260)
    await over.waitFor({ state: 'detached' })
    expect(await left(page)).toBe(0)
    expect(await p.evaluate(() => (window as unknown as { begun: string[] }).begun.filter((name) => name.startsWith('settings-')))).toEqual([])
    await content.getByRole('button', { name: 'Add a device' }).waitFor()
    await drag(260)
    await p.locator(page).waitFor({ state: 'detached' })
    await p.locator('.settings-phone-row').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the page decides, not the device: with room beside the words the buttons stand in the row', async () => {
  const { p, content } = await open('Devices', { width: 700, height: 900 })
  try {
    const row = content.locator('.settings-list-row').first()
    await row.waitFor()
    expect(await shownTexts(row.locator('.settings-actions .button'))).toEqual(['Rename', 'Log Out'])
    expect(await content.locator('.settings-item.opens').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
