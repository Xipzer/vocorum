// Create Channel with its agent (R165): the line under the name plans the folder, a half-typed one is never taken,
// what the folder shares is said before Create, and a failure leaves nothing and says so.
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, ready, startFold, type Fold, type Size } from './fold-kit.ts'
import { folderKimaki } from './folder-kimaki.ts'
import { memberDevice, shownText, shownTexts, waitFor } from './helpers.ts'
import { madeWhole, watchMade, wayBack } from './holds-kit.ts'
import { initHub } from '../src/config.ts'

let f: Fold
let guild: string
let category: string
let maple: Awaited<ReturnType<typeof folderKimaki>>
let friend: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  guild = f.hub.options.config.guildId
  maple = await folderKimaki(f.hub, 'maple', '/srv/Projects')
  category = (await f.hub.twin.simulateChannelCreate({ guildId: guild, name: 'maple', type: 4 })).id
  friend = (await memberDevice(f.hub, 'robin')).userId
  await f.hub.twin.prisma.role.create({ data: { id: '990009', guildId: guild, name: 'Kimaki', permissions: '0', position: 4 } as never })
  await f.hub.twin.prisma.guildMember.update({ where: { guildId_userId: { guildId: guild, userId: friend } }, data: { roles: JSON.stringify(['990009']) } })
  f.hub.access.invalidate()
}, 120_000)
afterEach(async () => {
  if (!ready) return
  maple.silent = 0; maple.pause = 0; maple.copiedTo = null
  await f.hub.discordCopy.set('hub', false)
  maple.folders.clear(); maple.rows.clear(); maple.asked.length = 0
  f.hub.machineProjects.waitMs = 20_000
})
afterAll(async () => {
  await maple?.stop()
  if (f) await f.stop()
})

const SHOTS = process.env['CHANNEL_AGENT_SHOTS']
const shot = async (p: Page, name: string) => { if (SHOTS) { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }) } }
const channelsNamed = (name: string) => f.hub.twin.prisma.channel.findMany({ where: { name } })

async function opened(size: Size = 'desktop', app = {}) {
  const p = await f.page(size, {}, app as never)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.category-head', { hasText: 'maple' }).waitFor({ state: 'attached' })
  if (size === 'desktop') await p.locator('.category', { hasText: 'maple' }).or(p.locator('div:has(> .category-head)', { hasText: 'maple' })).first().getByRole('button', { name: 'Create Channel' }).click()
  else {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.category-head', { hasText: 'maple' }).getByRole('button').first().click({ button: 'right' })
    await p.getByText('Create Channel').first().click()
  }
  const d = p.getByRole('dialog', { name: 'Create Channel' })
  await d.waitFor()
  return { p, d, name: d.getByLabel('Channel Name'), line: d.locator('.channel-agent-head'), create: d.getByRole('button', { name: 'Create Channel' }) }
}

test.skipIf(!behaviour)('a name is enough: folder, agent and channel are made, and the channel opens', async () => {
  const { p, d, name, line, create } = await opened()
  try {
    await name.fill('Tide Timetable')
    await expect.poll(() => shownText(line)).toMatch(/Maple\s+Projects\/tide-timetable$/)
    await shot(p, '1-line')
    maple.pause = 700
    await create.click()
    await d.locator('.channel-agent-steps li[data-at="now"]', { hasText: 'Folder' }).waitFor()
    await shot(p, '3-steps')
    await expect.poll(() => d.count()).toBe(0)
    const [made] = await channelsNamed('tide-timetable')
    expect(new URL(p.url()).hash).toBe(`#/c/${made!.id}`)
    expect(made!.parentId).toBe(category)
    expect(maple.rows.get(made!.id)?.directory).toBe('/srv/Projects/tide-timetable')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a computer that did not answer, or a hub that was away, is asked again without a change of the name', async () => {
  const { p, d, name, create, line } = await opened()
  try {
    let away = true
    await p.route('**/client/machines/maple/projects/check*', (r) => (away ? r.abort() : r.fallback()))
    await name.fill('harbour')
    await d.getByText('Did not answer').waitFor()
    expect(await create.isDisabled()).toBe(true)
    away = false
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await expect.poll(() => create.isDisabled()).toBe(false)
    expect(await shownText(line)).toMatch(/Projects\/harbour$/)
    // The hub is there and the computer alone is silent: it is asked again by itself.
    away = true
    await name.fill('harbour-two')
    await d.getByText('Did not answer').waitFor()
    away = false
    await expect.poll(() => create.isDisabled(), { timeout: 12_000 }).toBe(false)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('what he types looks for folders; only a row he presses is taken', async () => {
  for (const dir of ['tide-api', 'tide-old', 'site']) maple.folders.add(`/srv/Projects/${dir}`)
  const { p, d, name, line, create } = await opened()
  try {
    await name.fill('ideas')
    await line.click()
    const folder = d.getByLabel('Folder')
    await folder.fill('tide')
    await expect.poll(() => shownTexts(d.locator('.channel-agent-hits button'))).toEqual([expect.stringMatching(/^tide\s+New folder$/), 'tide-api', 'tide-old'])
    await shot(p, '2-open')
    expect(await shownText(line)).toMatch(/Projects\/ideas$/)
    // Closed without a press: nothing changed.
    await line.click()
    expect(await shownText(line)).toMatch(/Projects\/ideas/)
    await line.click()
    await folder.fill('tide')
    await d.getByRole('button', { name: 'tide-api' }).click()
    await expect.poll(() => shownText(line)).toMatch(/Projects\/tide-api/)
    // Enter in the field takes the first row and creates nothing.
    await folder.fill('plans')
    await folder.press('Enter')
    await expect.poll(() => shownText(line)).toMatch(/Projects\/plans/)
    expect(maple.ops()).not.toContain('bind')
    await create.click()
    await expect.poll(() => d.count()).toBe(0)
    expect([...maple.rows.values()].map((r) => r.directory)).toEqual(['/srv/Projects/plans'])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a folder that is there already is not taken by itself, and whose it is is said', async () => {
  maple.folders.add('/srv/Projects/boatyard')
  maple.rows.set(f.demo.website.id, { directory: '/srv/Projects/boatyard', guild_id: guild, made: false })
  const { p, d, name, line, create } = await opened()
  try {
    await name.fill('boatyard')
    await d.getByText('This folder is there already.').waitFor()
    expect(await create.isDisabled()).toBe(true)
    await shot(p, '4-taken')
    await d.getByRole('button', { name: 'Use boatyard-2' }).click()
    await expect.poll(() => shownText(line)).toMatch(/Projects\/boatyard-2$/)
    await line.click()
    await d.getByLabel('Folder').fill('boatyard')
    await d.locator('.channel-agent-hits button').first().click()
    await line.click()
    await expect.poll(() => shownText(line)).toMatch(/Same folder as #website\. robin can then work in it\.$/)
    await shot(p, '5-shared')
    // Private: who reads it on Discord all the same.
    maple.copiedTo = f.demo.website.id
    await f.hub.discordCopy.set('hub', true)
    await d.getByRole('switch', { name: 'Private Channel' }).click()
    await expect.poll(() => shownText(line)).toMatch(/Same folder as #website\. Also copied to #website on Discord, where robin can read it\.$/)
    await shot(p, '6-private')
    maple.copiedTo = '55'
    await d.getByRole('switch', { name: 'Private Channel' }).click()
    await expect.poll(() => shownText(line)).toMatch(/robin can then work in it\.$/)
    await d.getByRole('switch', { name: 'Private Channel' }).click()
    await expect.poll(() => shownText(line)).toMatch(/Same folder as #website\. Also copied to Discord\.$/)
    await create.click()
    await expect.poll(() => d.count()).toBe(0)
    expect(maple.rows.size).toBe(2)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('no agent: a plain channel; a computer that does not answer: nothing is made, and he can try again', async () => {
  const { p, d, name, line, create } = await opened()
  try {
    await name.fill('quiet')
    await expect.poll(() => shownText(line)).toMatch(/Projects\/quiet$/)
    f.hub.machineProjects.waitMs = 300
    maple.silent = 2
    await create.click()
    await expect.poll(() => shownText(d.getByRole('alert'))).toBe('Maple did not answer. Nothing was made.')
    await shot(p, '7-failed')
    expect([maple.rows.size, (await channelsNamed('quiet')).length]).toEqual([0, 0])
    await line.click()
    await d.getByText('No agent').last().click()
    await line.click()
    await expect.poll(() => shownText(line)).toBe('Add an agent')
    await shot(p, '6-none')
    await create.click()
    await expect.poll(() => d.count()).toBe(0)
    await waitFor(async () => (await channelsNamed('quiet')).length === 1)
    expect(maple.rows.size).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('under no category the agent of #general is there by itself, and its channel has it', async () => {
  const general = (await f.hub.twin.simulateChannelCreate({ guildId: guild, name: 'lounge', type: 0 })).id
  initHub(f.hub.options.paths, { generalAgent: { machine: 'maple', channelId: general } })
  await f.hub.reload()
  const { p, d, name, line, create } = await opened()
  try {
    await name.fill('oak')
    await expect.poll(() => shownText(line)).toMatch(/Projects\/oak$/)
    await p.keyboard.press('Escape')
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Create Channel' }).click()
    await d.waitFor()
    await name.fill('Tea Shop')
    await expect.poll(() => shownText(line)).toMatch(/Maple\s+Projects\/tea-shop$/)
    await create.click()
    await expect.poll(() => d.count()).toBe(0)
    const [made] = await channelsNamed('tea-shop')
    expect(made!.parentId).toBeNull()
    expect(maple.rows.get(made!.id)?.directory).toBe('/srv/Projects/tea-shop')
  } finally {
    await p.context().close()
    initHub(f.hub.options.paths, { generalAgent: null })
    await f.hub.reload()
  }
}, 60_000)

for (const [width, height, keyboard] of [[320, 568, 260], [390, 844, 336]] as const) test.skipIf(!behaviour)(`a phone of ${width} with its keyboard open: the line, the folders found and Create are in sight`, async () => {
  for (const dir of ['tide-api', 'tide-old']) maple.folders.add(`/srv/Projects/${dir}`)
  const { p, d, name, line, create } = await opened({ width, height }, { ios: true, touch: true, scale: 2 })
  const seen = async (at: typeof line) => {
    const [box, foot] = [await at.boundingBox(), await d.locator('.modal-footer').boundingBox()]
    return !!box && !!foot && box.y >= 0 && box.y + box.height <= foot.y + 1 && foot.y + foot.height <= height - keyboard + 1
  }
  try {
    await name.tap()
    await appKeyboard(p, keyboard)
    await name.fill('Tide Timetable')
    await expect.poll(() => seen(line)).toBe(true)
    await shot(p, `small-${width}-name`)
    await line.tap()
    await d.getByLabel('Folder').tap()
    await appKeyboard(p, keyboard)
    await d.getByLabel('Folder').fill('tide')
    await expect.poll(() => seen(d.locator('.channel-agent-hits button').first())).toBe(true)
    await expect.poll(() => seen(d.locator('.channel-agent-hits button').nth(1))).toBe(true)
    await shot(p, `small-${width}-folder`)
    expect(await create.isVisible()).toBe(true)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('while no computer opens folders for channels, nothing of it shows: a channel is made as before', async () => {
  const old = await startFold()
  const pine = await folderKimaki(old.hub, 'pine', '/srv/Projects', ['projects'])
  const id = old.hub.options.config.guildId
  await old.hub.twin.simulateChannelCreate({ guildId: id, name: 'pine', type: 4 })
  try {
    for (const size of ['desktop', 'phone'] as const) {
      const p = await old.page(size)
      await old.go(p, `#/c/${old.demo.website.id}`)
      await expect.poll(() => old.hub.sessions.machines().then((all) => all.find((m) => m.name === 'pine')?.features ?? [])).toContain('projects')
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.category-head', { hasText: 'pine' }).getByRole('button').first().click({ button: 'right' })
      await p.getByText('Create Channel').first().click()
      const d = p.getByRole('dialog', { name: 'Create Channel' })
      await d.getByLabel('Channel Name').fill(`plain-${size}`)
      await p.waitForTimeout(500)
      expect(await d.locator('.channel-agent, .channel-agent-head').count()).toBe(0)
      await d.getByRole('button', { name: 'Create Channel' }).click()
      await expect.poll(() => d.count()).toBe(0)
      await expect.poll(() => old.hub.twin.prisma.channel.count({ where: { name: `plain-${size}` } })).toBe(1)
      await p.context().close()
    }
    expect(pine.ops().filter((op) => op !== 'list')).toEqual([])
  } finally {
    await pine.stop()
    await old.stop()
  }
}, 90_000)

test.skipIf(!behaviour)('Duplicate Channel starts with the folder of the one it copies', async () => {
  const { p, d, name, line, create } = await opened()
  try {
    await name.fill('Atlas')
    await expect.poll(() => shownText(line)).toMatch(/Projects\/atlas$/)
    await create.click()
    await expect.poll(() => d.count()).toBe(0)
    await p.locator('.channel', { hasText: 'atlas' }).first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Duplicate Channel' }).click()
    await expect.poll(() => shownText(line)).toMatch(/Projects\/atlas\s+Same folder as #atlas\./)
    await name.fill('atlas-two')
    await create.click()
    await expect.poll(() => d.count()).toBe(0)
    const [two] = await channelsNamed('atlas-two')
    expect(maple.rows.get(two!.id)?.directory).toBe('/srv/Projects/atlas')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('Server settings: the same dialog, with the category to choose; Edit Channel says where its agent works', async () => {
  const { p, d } = await opened()
  try {
    await p.keyboard.press('Escape')
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    const settings = p.locator('.settings-layer')
    await settings.getByRole('button', { name: 'Channels', exact: true }).click()
    await settings.getByRole('button', { name: 'Create Channel' }).click()
    await d.waitFor()
    await d.getByLabel('Channel Name').fill('Roadmap')
    await expect.poll(() => shownText(d.locator('.channel-agent-head'))).toBe('Add an agent')
    await d.getByRole('combobox', { name: 'Category' }).selectOption({ label: 'maple' })
    await expect.poll(() => shownText(d.locator('.channel-agent-head'))).toMatch(/Projects\/roadmap$/)
    await shot(p, '9-settings')
    await d.getByRole('button', { name: 'Create Channel' }).click()
    await expect.poll(() => d.count()).toBe(0)
    await settings.getByRole('button', { name: 'Edit roadmap' }).click()
    const facts = p.locator('.settings-facts')
    await expect.poll(() => shownText(facts)).toMatch(/Project folder\s+\/srv\/Projects\/roadmap\s+Machine\s+Maple/)
    await shot(p, '10-edit')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('the projects folder of a computer is changed in Setup and health, and new channels follow at once', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel').getByRole('button', { name: /settings/i }).last().click()
    await p.locator('.settings-layer').getByRole('button', { name: 'Setup and health' }).click()
    // What is fine is one line, until he wants it.
    await p.locator('.settings-layer').getByRole('button', { name: / fine/ }).click()
    const row = p.locator('[data-check="projects maple"]')
    await row.getByRole('button', { name: 'Change folder' }).click()
    const d = p.getByRole('dialog', { name: 'Projects folder' })
    await d.getByText('on Maple').waitFor()
    expect(await d.getByLabel('New projects go in').inputValue()).toBe('/srv/Projects')
    await shot(p, '11-root')
    await d.getByLabel('New projects go in').fill('/srv/Code')
    await d.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => d.count()).toBe(0)
    await expect.poll(() => shownText(row)).toContain('/srv/Code')
    expect(maple.root).toBe('/srv/Code')
  } finally {
    maple.root = '/srv/Projects'
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a computer that is away: it is said, and the channel is not made without its agent by accident', async () => {
  await maple.stop()
  await waitFor(() => !f.hub.queues.connected('maple'))
  const { p, d, name, line, create } = await opened()
  try {
    await name.fill('later')
    await expect.poll(() => shownText(line)).toMatch(/Offline$/)
    expect(await create.isDisabled()).toBe(true)
    await line.click()
    await d.getByText('No agent').last().click()
    expect(await create.isDisabled()).toBe(false)
    await shot(p, '8-away')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('what the line opens on a low screen is seen whole after one move', async () => {
  const { p, line } = await opened('desktop', { motion: true })
  try {
    await p.setViewportSize({ width: 1200, height: 520 })
    await line.waitFor()
    await p.waitForTimeout(500)
    await watchMade(p, { first: '.channel-agent.open', last: '.channel-agent-body', over: '.modal-body .field:has(.channel-agent) > .field-label' })
    await line.click()
    const went = await madeWhole(p)
    await shot(p, 'low-open')
    expect(Math.abs(went.room.under - 24), JSON.stringify(went.room)).toBeLessThanOrEqual(1)
    expect(went.by).toBeGreaterThan(20)
    expect(wayBack(went.over)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)
