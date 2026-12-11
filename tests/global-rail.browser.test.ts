// The Dashboard and Mentions cover every server, so they sit on the rail between the line under
// Direct messages and a second line above the servers, not at the top of one server's channel
// list. Scheduled, which asks nothing of him, is a button in the user panel beside Services. Mentions lists every server's, each marked with its server, with a
// chooser to narrow it to one.
// FOLD_SHOTS=before|after takes the stills for the pair (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let friendsGeneral = ''
const ROUTINES = { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: [
  { id: 'r1', prompt: 'Run the weekly test suite', schedule: '0 9 * * 1 (UTC)', channel_id: '', thread_id: null, agent: 'build', model: null, next_run: new Date(Date.now() + 86_400_000).toISOString(), status: 'active' },
  { id: 'r2', prompt: 'Tidy the release notes', schedule: '0 17 * * 5 (UTC)', channel_id: '', thread_id: null, agent: 'build', model: null, next_run: new Date(Date.now() + 172_800_000).toISOString(), status: 'active' },
] }] }

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const friends = await f.hub.store.addGuild('Friends')
  await f.hub.reload()
  friendsGeneral = (await f.hub.twin.prisma.channel.findMany({ where: { guildId: friends.id, type: 0 } }))[0]!.id
  // Two more sessions waiting on him, a mention in each server.
  for (const name of ['Migrate the parser', 'Review the cover']) {
    const t = await f.demo.kimaki.threads.create({ name })
    await t.send(`Started on ${name.toLowerCase()}.\n-# *kimaki ⋅ main ⋅ 1m 2s ⋅ 9% ⋅ claude-opus-5-5*`)
    await t.send('**Question:** Should the docs move too?')
    await f.hub.sessions.recompute(t.id)
  }
  // Sent once he has been here: a hub he first opens starts with everything read.
  const first = await f.page()
  await f.go(first, '#/overview')
  await first.context().close()
  await f.demo.website.send(`<@${f.owner}> the deploy needs your login`)
  await f.hub.twin.simulateUserMessage({ channelId: friendsGeneral, userId: f.demo.bot.user!.id, content: `<@${f.owner}> are you around tonight?` })
  await f.hub.search.flush()
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function open(size: 'desktop' | 'phone' = 'desktop') {
  const p = await f.page(size)
  await p.route('**/client/routines', (r) => r.fulfill({ json: ROUTINES }))
  // This machine's own services stay out of the stills.
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [] } }))
  return p
}
const rail = (p: Page) => p.getByRole('navigation', { name: 'Servers' })
const entry = (p: Page, name: string) => rail(p).locator(`.rail-global[aria-label^="${name}"]`)
// What the rail shows, top to bottom: each icon's name, and the line as "|".
const order = (p: Page) => rail(p).evaluate((el) => [...el.children].map((c) => (c.classList.contains('rail-line') ? '|' : (c.getAttribute('aria-label') ?? '').split(',')[0])))

test.skipIf(!behaviour)('the rail: Direct messages, a line, Dashboard, Mentions, a line, then the servers; Scheduled in the user panel', async () => {
  const p = await open()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.user-panel > .scheduled-button').locator('.count-badge').waitFor()
  // Two lines: main's under Direct messages, and the new one between the global entries and the servers.
  const names = await order(p)
  expect(names.slice(0, 5)).toEqual(['Direct messages', '|', 'Dashboard', 'Mentions', '|'])
  expect(names.slice(5)).toEqual([f.hub.options.config.guildName, 'Friends'])
  // The counts stay on the icons: three need him (the demo's own question and two more), a
  // mention in each server, two routines (grey).
  await expect.poll(() => entry(p, 'Dashboard').locator('.rail-badge').textContent()).toBe('3')
  await expect.poll(() => entry(p, 'Mentions').locator('.rail-badge').textContent()).toBe('2')
  expect(await entry(p, 'Dashboard').getAttribute('aria-label')).toBe('Dashboard, 3 need you')
  expect(await p.locator('.user-panel > .scheduled-button').locator('.count-badge').textContent()).toBe('2')
  expect(await p.locator('.user-panel > .scheduled-button').locator('.count-badge').getAttribute('class')).toContain('quiet')
  // Gone from the channel list, which now starts with the server's own rows.
  for (const name of ['Dashboard', 'Mentions', 'Scheduled']) expect(await p.locator('.channel-list .channel-name', { hasText: new RegExp(`^${name}$`) }).count()).toBe(0)
  const gap = await p.locator('.channel-list').evaluate((list) => (list.querySelector('.category, .channel') as HTMLElement).getBoundingClientRect().top - list.getBoundingClientRect().top)
  expect(gap).toBeLessThan(8)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('rail entries: their routes, the selected pill, the shortcuts', async () => {
  const p = await open()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const active = () => rail(p).locator('.rail-item.active').getAttribute('aria-label')
  await expect.poll(active).toMatch(new RegExp(`^${f.hub.options.config.guildName}`))
  await entry(p, 'Dashboard').click()
  await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/overview')
  await expect.poll(active).toMatch(/^Dashboard/)
  expect(await rail(p).locator('.rail-item.active').count()).toBe(1)
  await entry(p, 'Mentions').click()
  await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/inbox')
  await expect.poll(active).toMatch(/^Mentions/)
  // Scheduled is a panel, opened from the user panel; the rail keeps its pick.
  await p.locator('.user-panel > .scheduled-button').click()
  await p.locator('.panel-section', { hasText: 'Routines on Workstation' }).waitFor()
  await p.keyboard.press('Escape')
  await expect.poll(active).toMatch(/^Mentions/)
  // A link straight to a route picks its icon.
  await f.go(p, '#/overview')
  await expect.poll(active).toMatch(/^Dashboard/)
  // Ctrl+I still opens the inbox; Ctrl+Alt+Down still walks the servers only.
  await p.keyboard.press('Control+i')
  await p.locator('.panel-title', { hasText: 'Inbox' }).waitFor()
  await p.keyboard.press('Escape')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.keyboard.press('Control+Alt+ArrowDown')
  await expect.poll(active).toMatch(/^Friends/)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Mentions lists every server, marked with its server; a chooser narrows it to one', async () => {
  const p = await open()
  await f.go(p, '#/inbox')
  const rows = p.locator('.mentions-page .cm-row')
  await expect.poll(() => rows.count()).toBe(2)
  // Each chat is a group, headed by its place and server.
  const group = (text: string) => p.locator('.cm-group', { has: p.locator('.cm-row', { hasText: text }) }).locator('.cm-server')
  expect(await group('are you around tonight?').textContent()).toBe('Friends')
  expect(await group('the deploy needs your login').textContent()).toBe(f.hub.options.config.guildName)
  await p.getByRole('button', { name: 'Server: All servers' }).click()
  await p.getByRole('menuitemradio', { name: 'Friends' }).click()
  await expect.poll(() => rows.count()).toBe(1)
  expect(await rows.textContent()).toContain('are you around tonight?')
  // One server: its name is in the chooser, not on every group.
  expect(await p.locator('.cm-where').textContent()).not.toContain('Friends')
  await p.getByRole('button', { name: 'Server: Friends' }).click()
  await p.getByRole('menuitemradio', { name: 'All servers' }).click()
  await expect.poll(() => rows.count()).toBe(2)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('phone: the same entries, in the same order, on the drawer’s rail', async () => {
  const p = await open('phone')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .icon-button.menu').click()
  await p.locator('.user-panel > .scheduled-button').waitFor()
  expect((await order(p)).slice(0, 5)).toEqual(['Direct messages', '|', 'Dashboard', 'Mentions', '|'])
  await entry(p, 'Mentions').click()
  await p.locator('.chat-title', { hasText: 'Mentions' }).waitFor()
  await expect.poll(() => p.locator('.sidebar.open').count()).toBe(0)
  await p.context().close()
}, 60_000)

// The pair: the same moments on main and on this branch.
async function scheduled(p: Page) {
  const row = p.locator('.channel.overview-row', { hasText: 'Scheduled' })
  await (await row.count() ? row : p.locator('.user-panel > .scheduled-button')).click()
  await p.locator('.panel-section', { hasText: 'Routines on Workstation' }).waitFor()
}

test.skipIf(!stills)('stills at 1440', async () => {
  const p = await open()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.waitForTimeout(800)
  await still(p, '01-channel')
  await f.go(p, '#/overview')
  await p.locator('.ov-item').first().waitFor()
  await still(p, '02-overview')
  await f.go(p, '#/inbox')
  await p.locator('.mentions-page :is(.cm-row, .mention-row)').first().waitFor()
  await still(p, '03-mentions')
  const chooser = p.locator('.mention-scope')
  if (await chooser.count()) {
    await chooser.click()
    await p.locator('.sheet-item').first().waitFor()
    await still(p, '04-mentions-chooser')
    await p.getByRole('menuitemradio', { name: 'Friends' }).click()
    await still(p, '05-mentions-one-server')
  }
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await scheduled(p)
  await still(p, '06-scheduled')
  await p.keyboard.press('Escape')
  const overview = p.locator('.rail-global').first()
  if (await overview.count()) {
    await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await overview.hover()
    await p.locator('.tip').waitFor()
    await p.waitForTimeout(300)
    await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/${process.env['FOLD_SHOTS']}-07-tooltip.png` })
  }
  await p.context().close()
}, 90_000)

test.skipIf(!stills)('stills on a phone', async () => {
  const p = await open('phone')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .icon-button.menu').click()
  await p.waitForTimeout(600)
  await still(p, '08-phone-drawer')
  await f.go(p, '#/inbox')
  await p.locator('.mentions-page :is(.cm-row, .mention-row)').first().waitFor()
  await still(p, '09-phone-mentions')
  await p.context().close()
}, 90_000)
