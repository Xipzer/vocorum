// The Dashboard and Mentions cover every server, so they sit on the rail between the line under
// Direct messages and a second line above the servers, not at the top of one server's channel
// list. Scheduled lives in Agents, Services in Machines. Mentions lists every server's, each marked with its server, with a
// chooser to narrow it to one.
// FOLD_SHOTS=before|after takes the stills for the pair (fold-kit.ts).

import { openDashboardTab } from './dashboard-tab.ts'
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
// What the rail shows, top to bottom: each icon's name, and the line as "|".
const order = (p: Page) => rail(p).evaluate((el) => [...el.children].map((c) => (c.classList.contains('rail-line') ? '|' : (c.getAttribute('aria-label') ?? '').split(',')[0])))

test.skipIf(!behaviour)('the rail keeps the servers; Agents, Machines and Inbox sit with the other global controls', async () => {
  const p = await open()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.agents-button').waitFor()
  const names = await order(p)
  expect(names).toEqual(['Direct messages', '|', f.hub.options.config.guildName, 'Friends', 'Add a Server'])
  // The counts stay on the icons, each thing once, where it belongs (lesser point 2, 19 Dec): the
  // three agents that need him (the demo's own question and two more) on the robot, and on the bell
  // the mention in each server only (it counted the three agents again, 5).
  await expect.poll(() => p.locator('.agents-button .count-badge').textContent()).toBe('3')
  await expect.poll(() => p.locator('.inbox-button .count-badge').textContent()).toBe('2')
  expect(await p.locator('.inbox-button').getAttribute('aria-label')).toBe('Inbox: 2 waiting for you')
  expect(await p.locator('.agents-button').getAttribute('aria-label')).toBe('Agents: 3 need you')
  expect(await p.locator('.user-panel > .scheduled-button, .user-panel > .services-button').count()).toBe(0)
  // Gone from the channel list, which now starts with the server's own rows.
  for (const name of ['Dashboard', 'Mentions', 'Scheduled']) expect(await p.locator('.channel-list .channel-name', { hasText: new RegExp(`^${name}$`) }).count()).toBe(0)
  const gap = await p.locator('.channel-list').evaluate((list) => (list.querySelector('.category, .channel') as HTMLElement).getBoundingClientRect().top - list.getBoundingClientRect().top)
  expect(gap).toBeLessThan(8)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('panels and an old Mentions link preserve the selected chat and server', async () => {
  const p = await open()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const active = () => rail(p).locator('.rail-item.active').getAttribute('aria-label')
  await expect.poll(active).toMatch(new RegExp(`^${f.hub.options.config.guildName}`))
  await p.locator('.agents-button').click()
  await p.getByRole('tab', { name: 'Waiting' }).click()
  await expect.poll(() => p.locator('.agents-panel .ov-item').count()).toBe(3)
  expect(await rail(p).locator('.rail-item.active').count()).toBe(1)
  await p.keyboard.press('Escape')
  await p.evaluate(() => { location.hash = '#/inbox' })
  await p.locator('.inbox-panel .mentions-page').waitFor()
  expect(await p.getByRole('tab', {name: 'Mentions'}).getAttribute('aria-selected')).toBe('true')
  expect(await p.evaluate(() => location.hash)).toBe(`#/c/${f.demo.kimaki.id}`)
  await expect.poll(active).toMatch(new RegExp(`^${f.hub.options.config.guildName}`))
  await p.keyboard.press('Escape')
  // Scheduled lives in Agents; the rail keeps its pick.
  await openDashboardTab(p, 'Scheduled')
  await p.locator('.panel-section', { hasText: 'Routines on Workstation' }).waitFor()
  await p.keyboard.press('Escape')
  await expect.poll(active).toMatch(new RegExp(`^${f.hub.options.config.guildName}`))
  // Ctrl+I still opens the inbox; Ctrl+Alt+Down still walks the servers only.
  await p.keyboard.press('Control+i')
  await p.locator('.panel-title', { hasText: 'Inbox' }).waitFor()
  expect(await p.locator('.inbox-panel').getByRole('tab', { name: 'Scheduled' }).count()).toBe(0)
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
  await p.locator('.agents-button').waitFor()
  expect(await order(p)).toEqual(['Direct messages', '|', f.hub.options.config.guildName, 'Friends', 'Add a Server'])
  await p.locator('.user-panel .machines-button').tap()
  await p.locator('.machines-panel').getByRole('tab', {name: 'Logs'}).tap()
  // A phone's drawer has no X (SheetDismiss): Back puts it away.
  await p.goBack()
  await p.locator('.machines-panel').waitFor({ state: 'detached' })
  const agents = await openDashboardTab(p, 'Scheduled', true)
  await agents.locator('.routine').nth(1).waitFor()
  await p.goBack()
  await agents.waitFor({ state: 'detached' })
  await p.locator('.user-panel .inbox-button').tap()
  // A phone's Inbox has no tabs (Discord Notifications, 19 Dec): the mentions are rows of its one page.
  await p.locator('.inbox-panel .notif').first().waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('desktop voice buttons keep mute and deafen across a reload; Settings opens directly', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const bar = p.locator('.user-audio')
    // Muted until he unmutes (you-bar-parity); his unmute is then kept across the reload.
    await bar.getByRole('button', { name: 'Unmute', exact: true }).click()
    await bar.getByRole('button', { name: 'Deafen', exact: true }).click()
    await p.reload()
    await bar.getByRole('button', { name: 'Undeafen', exact: true }).click()
    await bar.getByRole('button', { name: 'Mute', exact: true }).click()
    await bar.getByRole('button', { name: 'Microphone options' }).click()
    await p.locator('.sheet').getByText('Noise suppression: standard').waitFor()
    await p.keyboard.press('Escape')
    await bar.getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-layer').waitFor()
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('Scheduled from a channel keeps that scope in Agents until All scheduled', async () => {
  const p = await f.page('desktop')
  try {
    await p.route('**/client/routines', r => r.fulfill({ json: { machines: [{ ...ROUTINES.machines[0], routines: ROUTINES.machines[0]!.routines.map((routine, i) => ({ ...routine, channel_id: i ? f.demo.website.id : f.demo.kimaki.id })) }] } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).click()
    await p.getByRole('menuitem', { name: /^Scheduled/ }).click()
    const panel = p.locator('.agents-panel')
    await panel.locator('.schedule-scope').waitFor()
    expect(await panel.getByRole('tab', { name: 'Scheduled' }).getAttribute('aria-selected')).toBe('true')
    await expect.poll(() => panel.locator('.routine').count()).toBe(1)
    expect(await panel.locator('.routine').innerText()).toContain('weekly')
    await panel.getByRole('button', { name: 'All scheduled' }).click()
    await expect.poll(() => panel.locator('.routine').count()).toBe(2)
  } finally { await p.context().close() }
})

// The pair: the same moments on main and on this branch.
async function scheduled(p: Page) {
  await openDashboardTab(p, 'Scheduled')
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
