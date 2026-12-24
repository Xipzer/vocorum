// The roles on a person's card: everybody sees them, and the X and "+ Role" are there for exactly those the hub lets him
// change, as in Settings, Members. FOLD_SHOTS takes the card on each size.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { P } from '../src/access.ts'
import { behaviour, engine, ready, signedContext, startFold, still, stills, type Fold } from './fold-kit.ts'
import { memberDevice, pairedDevice, type TestDevice } from './helpers.ts'

const SIZES = { desktop: [1440, 900], tablet: [1180, 820], phone: [390, 844] } as const
type Size = keyof typeof SIZES
let f: Fold, guild: string, owner: TestDevice
const who: Record<string, { device: TestDevice; userId: string }> = {}, id: Record<string, string> = {}
const held = async (name: string) => ((await owner.json('/client/state')).members[guild] as Array<{ user_id: string; roles: string[] }>).find((m) => m.user_id === who[name]!.userId)!.roles.map((r) => Object.keys(id).find((k) => id[k] === r)).sort()

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  guild = f.hub.options.config.guildId
  owner = await pairedDevice(f.hub, 'desk')
  for (const [name, permissions, color] of [['no-kimaki', 0n, 0], ['Helpers', P.SEND_MESSAGES, 0x3ba55d], ['Painters', 0n, 0xf59e0b], ['Pruners', P.MANAGE_CHANNELS, 0], ['Mods', P.MANAGE_GUILD | P.MANAGE_ROLES | P.SEND_MESSAGES, 0x5865f2], ['Chiefs', P.ADMINISTRATOR, 0xed4245]] as const)
    id[name] = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name, permissions: String(permissions), color } })).id
  await owner.json(`/client/guilds/${guild}/roles`, { method: 'PATCH', json: Object.values(id).map((role, i) => ({ id: role, position: i + 1 })) })
  for (const [name, roles] of Object.entries({ mod: ['Mods'], sam: [], robin: ['Chiefs'], kim: ['Helpers', 'Painters', 'no-kimaki'] })) {
    who[name] = await memberDevice(f.hub, name)
    if (roles.length) await owner.json(`/client/guilds/${guild}/members/${who[name]!.userId}/roles`, { method: 'PUT', json: { roles: roles.map((r) => id[r]) } })
  }
  who['owner'] = { device: owner, userId: f.owner }
}, 120_000)
afterAll(async () => { await f?.stop() })

async function as(name: string, size: Size) {
  const [width, height] = SIZES[size], { device } = who[name]!, touch = size !== 'desktop'
  const context = await f.browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': device.tailscaleLogin! }, ...(touch && { hasTouch: true }), ...(size === 'phone' && engine !== 'webkit' && { isMobile: true }) })
  await signedContext(context, device.cookie!, f.origin, device.tailscaleLogin!)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`${f.origin}/#/c/${f.demo.website.id}`)
  await p.locator('.composer').first().waitFor()
  return p
}
/** From the list of members beside the chat. */
async function card(p: Page, size: Size, name: string) {
  if (size === 'desktop') await p.locator('.chat-header').getByRole('button', { name: 'Members' }).click()
  else await p.locator('.chat-header .chat-title').first().tap()
  const row = p.locator('.member', { hasText: name }).filter({ visible: true }).first()
  await (size === 'desktop' ? row.click() : row.tap())
  const shown = p.locator('.sheet').filter({ has: p.locator('.profile-name') })
  await shown.waitFor()
  return shown
}
const offers = async (box: ReturnType<Page['locator']>, name: string) => ({
  taken: (await box.getByRole('button', { name: new RegExp(`^Remove .* from ${name}$`) }).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).sort(),
  given: (await box.getByLabel(`Add a role to ${name}`, { exact: true }).locator('option:not([value=""])').allInnerTexts()).sort(),
})

for (const viewer of ['owner', 'mod', 'robin', 'sam']) test.skipIf(!behaviour)(`${viewer} is offered on a card what Settings, Members offers, and sees every role`, async () => {
  for (const name of ['kim', 'robin', 'mod']) {
    const p = await as(viewer, 'desktop'), shown = await card(p, 'desktop', name)
    expect(await shown.getByRole('list', { name: 'Roles' }).getByRole('listitem').allTextContents()).toEqual({ kim: ['Painters', 'Helpers', 'no-kimaki'], robin: ['Chiefs'], mod: ['Mods'] }[name])
    const here = await offers(shown, name)
    if (viewer === 'sam') expect(here).toEqual({ taken: [], given: [] })
    else {
      await p.keyboard.press('Escape')
      await p.locator('.side-title').first().click()
      await p.getByRole('menuitem', { name: 'Server Settings' }).click()
      await p.getByRole('dialog').getByRole('button', { name: 'Members', exact: true }).click()
      const row = p.locator('.settings-member').filter({ has: p.getByRole('list', { name: `Roles of ${name}`, exact: true }) })
      await row.waitFor()
      expect(here, name).toEqual(await offers(row, name))
    }
    // Below his highest role alone, never the owner's two, and none with a right he has not.
    if (viewer === 'mod' && name === 'kim') expect(here).toEqual({ taken: ['Remove Helpers from kim', 'Remove Painters from kim'], given: [] })
    if (viewer === 'mod' && name === 'robin') expect(here).toEqual({ taken: [], given: [] })
    await p.context().close()
  }
}, 120_000)

for (const size of ['desktop', 'tablet', 'phone'] as const) test.skipIf(!behaviour)(`a role is taken and given on the card, ${size}; what the hub refuses says so and stands as it was`, async () => {
  const p = await as('owner', size), shown = await card(p, size, 'kim'), press = async (name: string) => { const b = shown.getByRole('button', { name }); await (size === 'desktop' ? b.click() : b.tap()) }
  const chips = shown.getByRole('list', { name: 'Roles' }).getByRole('listitem')
  // As wide as its words, whatever the longest role in it.
  const add = (await shown.getByLabel('Add a role to kim').boundingBox())!
  const words = await shown.getByText('+ Role', { exact: true }).first().evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const { x, width } = r.getBoundingClientRect(); return { x, width } })
  expect([Math.round(words.x - add.x), Math.round(add.x + add.width - words.x - words.width)]).toEqual([12, 12])
  expect(Math.round(add.height)).toBe(size === 'desktop' ? 24 : 32)
  await press('Remove Painters from kim')
  await expect.poll(() => chips.allTextContents()).toEqual(['Helpers', 'no-kimaki'])
  await expect.poll(() => held('kim')).toEqual(['Helpers', 'no-kimaki'])
  await shown.getByLabel('Add a role to kim').selectOption({ label: 'Painters' })
  await expect.poll(() => chips.allTextContents()).toEqual(['Painters', 'Helpers', 'no-kimaki'])
  await expect.poll(() => held('kim')).toEqual(['Helpers', 'Painters', 'no-kimaki'])
  await p.route('**/members/*/roles', (r) => r.fulfill({ status: 403, json: { error: 'That role is above yours' } }))
  await press('Remove Helpers from kim')
  await shown.getByText('That role is above yours').waitFor()
  expect(await chips.allTextContents()).toEqual(['Painters', 'Helpers', 'no-kimaki'])
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'tablet', 'phone'] as const) test.skipIf(!stills)(`stills: ${size}`, async () => {
  for (const [viewer, name] of [['owner', 'kim'], ['owner', 'sam'], ['mod', 'kim'], ['sam', 'kim']] as const) {
    const p = await as(viewer, size), shown = await card(p, size, name)
    await p.waitForTimeout(500)
    await still(p, `roles-${size}-${viewer}-${name}`, size === 'phone' ? undefined : shown)
    await p.context().close()
  }
}, 120_000)
