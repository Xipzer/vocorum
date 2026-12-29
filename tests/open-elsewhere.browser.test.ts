// "Open on Another Device": from a chat's menu and from the Workspace's list on one device, a notice on the
// other that opens the place once he presses it, and not before.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.website.send({ content: 'The plan', files: [new AttachmentBuilder(Buffer.from('# Beds\n\nRoses first.'), { name: 'beds.md' })] })
}, 90_000)
afterAll(async () => { await f?.stop() })

const LABEL = 'Open on Another Device'
const item = (p: Page, name: string | RegExp) => p.locator('.sheet-layer').getByRole('menuitem', { name })
const offer = (p: Page) => p.locator('.open-here')

test.skipIf(!behaviour)('a chat goes from the phone to the computer, and opens there when he presses it', async () => {
  const phone = await f.page('phone', { theme: 'dark' }), desk = await f.page('desktop', { theme: 'light' })
  await f.go(phone, '#/channels')
  await f.go(desk, NO_CHAT)
  await phone.locator('.sidebar .channel', { hasText: 'website' }).click({ button: 'right' })
  await item(phone, LABEL).click()
  await item(phone, 'desktop').waitFor()
  if (process.env['LOOK']) { await phone.waitForTimeout(400); await phone.screenshot({ path: `${process.env['LOOK']}/list-390.png` }) }
  await item(phone, 'desktop').click()
  await phone.getByText('Sent to desktop').waitFor()
  await offer(desk).waitFor()
  expect(await offer(desk).innerText()).toMatch(/From phone\s+Open website/)
  // The sign of the device beside its name, in the colour of that, as in Settings.
  expect(await offer(desk).evaluate((el) => getComputedStyle(el.querySelector('.device-sign')!).color === getComputedStyle(el.querySelector('.notice-head')!).color)).toBe(true)
  if (process.env['LOOK']) { await desk.waitForTimeout(400); await desk.screenshot({ path: `${process.env['LOOK']}/offer-1440.png` }) }
  // It takes nothing over, and it stays longer than a message's notice would.
  await desk.waitForTimeout(5500)
  expect(await desk.evaluate(() => location.hash)).toBe(NO_CHAT)
  await offer(desk).getByRole('button', { name: /Open website/ }).click()
  await desk.locator('.message', { hasText: 'The plan' }).waitFor()
  expect(await offer(desk).count()).toBe(0)
  await phone.context().close(); await desk.context().close()
}, 90_000)

test.skipIf(!behaviour)('a file goes from the Workspace on the computer to the phone', async () => {
  const phone = await f.page('phone', { theme: 'dark' }), desk = await f.page('desktop', { theme: 'dark' })
  await f.go(phone, `#/c/${f.demo.kimaki.id}`)
  await f.go(desk, `#/c/${f.demo.website.id}`)
  await desk.locator('.message .file-link, .message .text-file-name').first().click()
  await desk.locator('.wsp-head').waitFor()
  await desk.locator('.wsp-head').getByRole('button', { name: /beds/ }).first().click()
  await item(desk, LABEL).click()
  await item(desk, 'phone').waitFor()
  if (process.env['LOOK']) { await desk.waitForTimeout(400); await desk.screenshot({ path: `${process.env['LOOK']}/list-1440.png` }) }
  await item(desk, 'phone').click()
  await offer(phone).waitFor()
  expect(await offer(phone).innerText()).toMatch(/From desktop\s+Open beds\.md/)
  // Its name has the whole line, up to the cross.
  expect(await offer(phone).locator('.notice-head b').evaluate((el) => { el.textContent = 'From the desktop in the shed'; return el.scrollWidth <= el.clientWidth })).toBe(true)
  if (process.env['LOOK']) { await phone.waitForTimeout(400); await phone.screenshot({ path: `${process.env['LOOK']}/offer-390.png` }) }
  await offer(phone).getByRole('button', { name: /Open beds/ }).tap()
  await phone.locator('.wsp-body', { hasText: 'Roses first.' }).waitFor()
  await phone.context().close()
  // Nobody there now: the list says so, and nothing is sent.
  await expect.poll(async () => f.hub.events.connections().length).toBe(1)
  await desk.locator('.wsp-head').getByRole('button', { name: /beds/ }).first().click()
  await item(desk, LABEL).click()
  await item(desk, 'No other device has Vocorum open').waitFor()
  await desk.context().close()
}, 90_000)

test.skipIf(!behaviour)("a file goes from its own menu in the chat", async () => {
  const phone = await f.page('phone', { theme: 'dark' }), desk = await f.page('desktop', { theme: 'dark' })
  await f.go(phone, `#/c/${f.demo.kimaki.id}`)
  await f.go(desk, `#/c/${f.demo.website.id}`)
  await desk.locator('.message').getByText('beds.md').first().click({ button: 'right' })
  await item(desk, LABEL).click()
  await item(desk, 'phone').click()
  await offer(phone).getByRole('button', { name: /Open beds/ }).tap()
  await phone.locator('.wsp-body', { hasText: 'Roses first.' }).waitFor()
  await phone.context().close(); await desk.context().close()
}, 60_000)

test.skipIf(!behaviour)('put away with its X, it is gone and nothing opened', async () => {
  const phone = await f.page('phone', { theme: 'dark' }), desk = await f.page('desktop', { theme: 'dark' })
  await f.go(phone, `#/c/${f.demo.kimaki.id}`)
  await f.go(desk, `#/c/${f.demo.website.id}`)
  const id = f.hub.events.connections().find((c) => c.name === 'phone')!.deviceId
  expect(await desk.evaluate(async ([to, chat]) => (await (await fetch(`/client/devices/${to}/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: `#/c/${chat}` }) })).json()), [id, f.demo.website.id] as const)).toEqual({ reached: true })
  await offer(phone).getByRole('button', { name: 'Dismiss' }).tap()
  expect(await offer(phone).count()).toBe(0)
  expect(await phone.evaluate(() => location.hash)).toContain(f.demo.kimaki.id)
  await phone.context().close(); await desk.context().close()
}, 60_000)
