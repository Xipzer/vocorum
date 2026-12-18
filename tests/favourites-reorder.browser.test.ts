// Favourites move within their own sibling list on every device. Shared channel order
// is a separate operation for people who can manage channels.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
const shots = process.env['HUB_SCREENSHOTS']
const memberLogin = 'reorder-reader@example.test'
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser
let owner: TestDevice
let reader: TestDevice
let readerId: string
const contexts: BrowserContext[] = []
const ids: Record<string, string> = {}

async function view(login: string, code: string, size = { width: 1584, height: 991 }): Promise<Page> {
  const phone = size.width < 768
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': login }, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: size, isMobile: phone, hasTouch: phone })
  contexts.push(context)
  const p = await context.newPage()
  p.setDefaultTimeout(6000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(owner.origin)
  await p.getByLabel('Pairing code').fill(code)
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel', { hasText: 'alpha' }).first().waitFor({ state: 'attached' })
  return p
}

const group = (p: Page, name: string) => p.locator('.sidebar .category', { has: p.locator('.category-name', { hasText: name }) })
const order = (p: Page) => group(p, 'Projects').locator('.channel .channel-name').allTextContents()

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub, 'desktop')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: memberLogin })
  await t.hub.refreshLogins()
  reader = new TestDevice(t.hub, { 'tailscale-user-login': memberLogin })
  await reader.pair(invite.code)
  readerId = invite.user.id
  ids['Projects'] = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'Projects', type: 4 } })).id
  for (const name of ['alpha', 'beta', 'gamma']) ids[name] = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name, parent_id: ids['Projects'] } })).id
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterEach(async () => {
  await Promise.all(contexts.splice(0).map((c) => c.close()))
})
afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

check('a favourite moves the original channel on both devices and survives a reload', async () => {
  const desk = await view(LOGIN, await t.hub.store.createPairing('desk'))
  const laptop = await view(LOGIN, await t.hub.store.createPairing('laptop'))
  await group(desk, 'Projects').locator('.channel', { hasText: 'beta' }).click({ button: 'right' })
  await desk.getByRole('menuitem', { name: 'Add to Favorites' }).click()
  for (const page of [desk, laptop]) {
    await expect.poll(() => order(page)).toEqual(['beta', 'alpha', 'gamma'])
    expect(await group(page, 'Favorites').count()).toBe(0)
    expect(await page.locator(`.sidebar [data-nav="${ids['beta']}"]`).count()).toBe(1)
  }
  await owner.json(`/client/channels/${ids['beta']}/messages`, { method: 'POST', json: { content: 'ship it' } })
  await group(laptop, 'Projects').locator('.channel.unread', { hasText: 'beta' }).waitFor()
  if (shots) await desk.screenshot({ path: path.join(shots, 'favorites-1584.png') })
  await laptop.reload()
  await expect.poll(() => order(laptop)).toEqual(['beta', 'alpha', 'gamma'])
  await group(laptop, 'Projects').locator('.channel', { hasText: 'beta' }).click({ button: 'right' })
  await laptop.getByRole('menuitem', { name: 'Remove from Favorites' }).click()
  await expect.poll(() => order(desk)).toEqual(['alpha', 'beta', 'gamma'])
  expect((await owner.json('/client/state')).favourites).toEqual([])
}, 60_000)

check('a drag puts a channel where the line shows, for good; a person without Manage Channels cannot drag', async () => {
  const p = await view(LOGIN, await t.hub.store.createPairing('drag'))
  expect(await order(p)).toEqual(['alpha', 'beta', 'gamma'])
  const projects = group(p, 'Projects')
  await projects.locator('.channel', { hasText: 'gamma' }).dragTo(projects.locator('.channel', { hasText: 'alpha' }), { targetPosition: { x: 40, y: 4 } })
  await expect.poll(() => order(p)).toEqual(['gamma', 'alpha', 'beta'])
  const positions = (await owner.json<{ channels: Array<{ id: string; position: number }> }>('/client/state')).channels
  const at = (name: string) => positions.find((c) => c.id === ids[name])!.position
  expect(at('gamma') < at('alpha') && at('alpha') < at('beta')).toBe(true)
  await p.reload()
  await p.locator('.sidebar .channel', { hasText: 'alpha' }).first().waitFor()
  expect(await order(p)).toEqual(['gamma', 'alpha', 'beta'])
  expect(await projects.locator('.category-name').getAttribute('draggable')).toBe('true')

  const member = await view(memberLogin, await t.hub.store.createPairing('reader browser', { userId: readerId }))
  expect(await member.locator('.sidebar [draggable="true"]').count()).toBe(0)
  expect((await reader.fetch(`/client/guilds/${t.config.guildId}/channels`, { method: 'PATCH', json: [{ id: ids['beta'], position: 0 }] })).status).toBe(403)
}, 60_000)

check('Alt+Down passes a favourited channel once and reaches the channels below it', async () => {
  await owner.json(`/client/favourites/${ids['alpha']}`, { method: 'PUT' })
  const desk = await view(LOGIN, await t.hub.store.createPairing('keys'))
  await group(desk, 'Projects').locator('.channel', { hasText: 'alpha' }).locator('.channel-pin').waitFor()
  await visit(desk, `${owner.origin}/#/c/${ids['alpha']}`)
  const seen: string[] = []
  for (let i = 0; i < 4 && !seen.includes(ids['gamma']!); i++) {
    await desk.keyboard.press('Alt+ArrowDown')
    seen.push(await desk.evaluate(() => location.hash.slice(4)))
  }
  expect(seen).toContain(ids['gamma'])
  expect(new Set(seen).size).toBe(seen.length)
  await owner.json(`/client/favourites/${ids['alpha']}`, { method: 'DELETE' })
})

check('pins follow their own category folds and do not spill between servers', async () => {
  const friends = await t.hub.store.addGuild('Friends')
  await t.hub.reload()
  const lounge = (await owner.json(`/client/guilds/${friends.id}/channels`, { method: 'POST', json: { name: 'lounge' } })).id
  await owner.json(`/client/favourites/${ids['alpha']}`, { method: 'PUT' })
  await owner.json(`/client/favourites/${lounge}`, { method: 'PUT' })
  const p = await view(LOGIN, await t.hub.store.createPairing('fold'))
  const folded = (name: string) => group(p, name).locator('.category-name').evaluate((el) => el.classList.contains('collapsed'))
  await group(p, 'Projects').locator('.channel', { hasText: 'alpha' }).locator('.channel-pin').waitFor()
  await group(p, 'Projects').locator('.category-name').click()
  await expect.poll(() => folded('Projects')).toBe(true)

  await p.locator('.rail').getByRole('button', { name: 'Friends' }).click()
  await p.locator('.sidebar .channel', { hasText: 'lounge' }).first().waitFor()
  expect(await p.locator('.sidebar .channel-pin').count()).toBe(1)
  expect(await p.locator(`.sidebar [data-nav="${ids['alpha']}"]`).count()).toBe(0)

  await p.locator('.rail').getByRole('button', { name: (await owner.json('/client/state')).guild.name, exact: true }).click()
  await group(p, 'Projects').waitFor()
  expect(await folded('Projects')).toBe(true)
  expect(await p.locator(`.sidebar [data-nav="${lounge}"]`).count()).toBe(0)
  await p.locator('.side-title').click()
  await p.getByRole('menuitem', { name: 'Collapse all categories' }).click()
  await expect.poll(() => folded('Projects')).toBe(true)
  expect(await group(p, 'Favorites').count()).toBe(0)
  await owner.json(`/client/favourites/${ids['alpha']}`, { method: 'DELETE' })
  await owner.json(`/client/favourites/${lounge}`, { method: 'DELETE' })
}, 60_000)
