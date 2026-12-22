// Discord's Add a Server at the foot of the rail, and Leave Server in a server's menu: made once with its name and
// icon and then open; a refusal is said in the dialog and keeps what was typed; one's own server cannot be left.

import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, signedContext, startFold, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const add = (p: Page) => p.locator('.rail').getByRole('button', { name: 'Add a Server' })
const card = (p: Page) => p.getByRole('dialog', { name: 'Create Your Server' })
const tile = (p: Page, id: string) => p.locator(`.rail [data-server="${id}"]`)
const guild = async (name: string) => (await f.hub.store.listGuilds()).find((g) => g.name === name)

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`${size}: a server is made with its name and icon, and opens`, async () => {
    const p = await f.page(size), name = `Garden ${size}`
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await add(p).click()
      // Discord's own suggestion: his name's server.
      await expect.poll(() => card(p).getByLabel('Server Name').inputValue()).toMatch(/.'s server$/)
      await card(p).getByLabel('Server Name').fill(name)
      await card(p).locator('input[type=file]').setInputFiles(path.resolve('web/public/icon-192.png'))
      await card(p).getByRole('button', { name: 'Change icon' }).locator('img').waitFor()
      await card(p).getByRole('button', { name: 'Create', exact: true }).click()
      await card(p).waitFor({ state: 'detached' })
      const made = (await guild(name))!
      // Playwright's WebKit hands a request on without a file's bytes.
      if (engine === 'chromium') expect(made.icon).toBeTruthy()
      await expect.poll(() => tile(p, made.id).getAttribute('aria-current')).toBe('true')
      if (engine === 'chromium') await tile(p, made.id).locator('img').waitFor()
      expect(await p.locator('.side-title').first().innerText()).toContain(name)
      expect((await f.hub.store.listGuilds()).filter((g) => g.name === name)).toHaveLength(1)
    } finally { await p.context().close() }
  }, 45_000)

test.skipIf(!behaviour)('an icon that does not arrive is said, and the server is there and open all the same', async () => {
  const p = await f.page('desktop')
  try {
    await p.route('**/client/guilds/*/icon', (r) => r.fulfill({ status: 500, json: { error: 'Internal error' } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await add(p).click()
    await card(p).getByLabel('Server Name').fill('Plain')
    await card(p).locator('input[type=file]').setInputFiles(path.resolve('web/public/icon-192.png'))
    await card(p).getByRole('button', { name: 'Create', exact: true }).click()
    await p.getByText('The server was created without its icon.').first().waitFor()
    await card(p).waitFor({ state: 'detached' })
    await expect.poll(async () => tile(p, (await guild('Plain'))!.id).getAttribute('aria-current')).toBe('true')
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a name that is taken is said in the dialog, with what was typed still there', async () => {
  const p = await f.page('desktop')
  await f.hub.store.addGuild('Taken')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await add(p).click()
    const name = card(p).getByLabel('Server Name')
    await name.fill('taken')
    await name.press('Enter')
    await card(p).getByText('There is already a server with this name.').waitFor()
    expect(await name.inputValue()).toBe('taken')
    await name.fill('')
    expect(await card(p).getByRole('button', { name: 'Create', exact: true }).isDisabled()).toBe(true)
    await p.keyboard.press('Escape')
    await card(p).waitFor({ state: 'detached' })
    expect(new URL(p.url()).hash).toContain(f.demo.kimaki.id)
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('after a taken name another one is made; and once it is made, a read that fails keeps no dialog that says otherwise', async () => {
  const p = await f.page('desktop')
  await f.hub.store.addGuild('Used')
  let away = false, tried = 0
  await p.route((url) => url.pathname === '/client/state', (r) => (away ? (tried++, r.abort()) : r.continue()))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await add(p).click()
    const name = card(p).getByLabel('Server Name')
    await name.fill('used')
    await name.press('Enter')
    await card(p).getByText('There is already a server with this name.').waitFor()
    away = true
    await name.fill('Unused')
    await name.press('Enter')
    await expect.poll(() => guild('Unused')).toBeTruthy()
    await expect.poll(() => tried).toBeGreaterThan(0)
    await card(p).waitFor({ state: 'detached' })
    away = false
    await p.reload()
    await tile(p, (await guild('Unused'))!.id).waitFor()
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a member leaves from the icon\'s menu, after a question; the owner is not offered it, nor a member Add a Server', async () => {
  const club = await f.hub.store.addGuild('Book club')
  await f.hub.reload()
  const casey = await memberDevice(f.hub, 'casey')
  await f.hub.twin.addGuildMember({ guildId: club.id, userId: casey.userId })
  f.hub.access.invalidate()
  const context = await f.browser.newContext({ viewport: { width: 1200, height: 800 }, extraHTTPHeaders: { 'tailscale-user-login': 'casey@example.test' } })
  await signedContext(context, casey.device.cookie!, f.origin, 'casey@example.test')
  const p = await context.newPage(), own = await f.page('desktop')
  try {
    await p.goto(`${f.origin}/#/c/${f.demo.kimaki.id}`)
    await tile(p, club.id).waitFor()
    expect(await add(p).count()).toBe(0)
    const leave = p.getByRole('menuitem', { name: 'Leave Server' }), ask = p.getByRole('dialog', { name: "Leave 'Book club'" })
    await tile(p, club.id).click({ button: 'right' })
    await leave.click()
    await ask.getByRole('button', { name: 'Cancel' }).click()
    // Gone from the page: on its way out it is no dialog any more, but its place is taken.
    await p.locator('.confirm-layer').waitFor({ state: 'detached' })
    expect(await tile(p, club.id).count()).toBe(1)
    await tile(p, club.id).click({ button: 'right' })
    await leave.click()
    await ask.getByRole('button', { name: 'Leave Server' }).click()
    await tile(p, club.id).waitFor({ state: 'detached' })
    expect(await f.hub.access.guild(casey.userId, club.id)).toBeFalsy()

    await f.go(own, `#/c/${f.demo.kimaki.id}`)
    await tile(own, club.id).click({ button: 'right' })
    await own.getByRole('menuitem', { name: 'Mark As Read' }).waitFor()
    expect(await own.getByRole('menuitem', { name: 'Leave Server' }).count()).toBe(0)
  } finally { await context.close(); await own.context().close() }
}, 60_000)
