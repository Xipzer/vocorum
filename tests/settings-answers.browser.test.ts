// What stands on a page of Settings to be pressed keeps its place as the hub answers: what comes by an answer of its own stands below
// it, or comes with what is above it, or has its height from the start. The next tap was on something else otherwise. The choices of
// Backup: night-copy.
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import type { Locator, Page, Route } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

const check = test.skipIf(!behaviour), SIZES = ['desktop', 'phone'] as const
type Size = typeof SIZES[number]
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })
const pages: Page[] = []
afterEach(async () => { for (const p of pages.splice(0)) await p.context().close() })

const to = (p: Page, section: string) => p.evaluate((section) => { location.hash = `#/settings/${section}` }, section)
const open = async (size: Size, section: string | null, ready: (p: Page) => Promise<unknown>) => {
  const p = await f.page(size)
  pages.push(p)
  await ready(p)
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (section) await to(p, section)
  return { p, page: p.locator(size === 'phone' ? '.settings-push.page .settings-content' : '.settings-content') }
}
/** An answer that waits until it is let go. */
const held = () => {
  let go = () => {}
  const wait = new Promise<void>((done) => { go = done })
  return { go, answers: (json: unknown) => async (r: Route) => { await wait; await r.fulfill({ json }).catch(() => {}) } }
}
/** Where it stood in each frame from now on, on its page. */
const watch = async (el: Locator) => {
  const seen = await el.evaluateHandle((el) => {
    const seen = new Set<number>(), look = () => { if (!el.isConnected) return; seen.add(Math.round(el.getBoundingClientRect().top)); requestAnimationFrame(look) }
    look()
    return seen
  })
  return () => seen.evaluate((seen) => [...seen])
}

const HEALTH = { checked_at: Date.now(), rows: [
  { id: 'hub', group: 'hub', state: 'done', title: 'Hub running', line: 'Answers in 18 ms.' },
  { id: 'service', group: 'hub', state: 'todo', title: 'After a restart', line: 'The hub does not come back by itself.' },
  { id: 'security-level', group: 'security', state: 'done', title: 'Security level', line: 'Level 4 of 4.' },
] }
const TALK = { state: 'on', strength: 'light', options: [{ id: 'best', recommended: true, off: null, download_gb: 3.7, memory_gb: 3 }, { id: 'light', recommended: false, off: null, download_gb: 0, memory_gb: 1 }] }
const NOTES = { state: 'on', off: null, download_gb: 0 }
const EXTRAS = [{ id: 'backup', state: 'off', line: 'A copy every night' }, { id: 'updates', state: 'off', line: 'By themselves, at night' }]
for (const size of SIZES) check(`${size}: in Setup and health what is fine stays where it is as Talk, Voice notes and what is not on yet come, and opened again those stand at once`, async () => {
  let [talk, notes, extras] = [held(), held(), held()]
  const { p, page } = await open(size, 'health', async (p) => {
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: HEALTH }))
    await p.route('**/client/talk/setup', (r) => talk.answers(TALK)(r))
    await p.route('**/client/voice-notes/setup', (r) => notes.answers(NOTES)(r))
    await p.route('**/client/setup/extras', (r) => extras.answers(EXTRAS)(r))
  })
  const fine = page.getByRole('button', { name: /^\d fine$/ }), at = (name: string) => page.locator('.settings-heading, .settings-label').getByText(name, { exact: true })
  await fine.waitFor()
  const stood = await watch(fine)
  for (const [answer, name] of [[extras, 'Not on yet'], [notes, 'Voice notes'], [talk, 'Talk']] as const) {
    expect(await at(name).count(), name).toBe(0)
    answer.go()
    await at(name).first().waitFor()
    await p.waitForTimeout(400)
  }
  expect(await stood(), 'where it stood').toHaveLength(1)
  // The hub is asked again, and what it said last is there.
  ;[talk, notes, extras] = [held(), held(), held()]
  await p.reload()
  await to(p, 'health')
  await fine.waitFor()
  for (const name of ['Not on yet', 'Voice notes', 'Talk']) expect(await at(name).count(), name).toBe(1)
}, 60_000)

for (const size of SIZES) check(`${size}: in Permissions of a channel the choices stay where they are as it differs from its category, and is the same again`, async () => {
  const guild = f.demo.website.guildId, client = await pairedDevice(f.hub, `permissions ${size}`)
  const make = (name: string, more: object) => client.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name, permission_overwrites: [{ id: guild, type: 0, deny: '2048', allow: '0' }], ...more } }) as Promise<{ id: string }>
  const category = await make(`Harbour ${size}`, { type: 4 }), channel = await make(`tides-${size}`, { type: 0, parent_id: category.id })
  const say = (deny: string) => client.json(`/client/channels/${channel.id}/permissions/${guild}`, { method: 'PUT', json: { type: 0, allow: '0', deny } })
  const { p, page } = await open(size, null, async () => {})
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator(`.sidebar [data-nav="${channel.id}"]`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Edit Channel' }).click()
  await p.locator('.settings-layer').getByRole('button', { name: 'Permissions', exact: true }).click()
  const own = page.getByRole('switch', { name: 'Private Channel' }), review = page.getByRole('button', { name: 'Review permissions' })
  await own.waitFor()
  const stood = await watch(own)
  for (const [deny, differs] of [['1024', 1], ['2048', 0]] as const) {
    await say(deny)
    await expect.poll(() => review.count()).toBe(differs)
    await p.waitForTimeout(300)
  }
  expect(await stood(), 'where it stood').toHaveLength(1)
}, 60_000)

const toDevices = async (p: Page) => {
  await p.keyboard.press('Control+,')
  await p.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
}
check('desktop: what adds a device comes with the devices', async () => {
  const devices = held(), list = [{ id: 'desk', name: 'Studio', current: true, created_at: 0, last_seen_at: 0, online: true }, ...['Attic', 'Kitchen', 'Porch'].map((name) => ({ id: name, name, current: false, created_at: 0, last_seen_at: 0 }))]
  const { p, page } = await open('desktop', null, (p) => p.route('**/client/devices', devices.answers({ devices: list })))
  const make = page.getByRole('button', { name: 'Make a code' })
  await toDevices(p)
  await p.evaluate(() => {
    const seen = new Set<number>(), look = () => {
      for (const el of document.querySelectorAll('.settings-content button')) if (el.textContent === 'Make a code') seen.add(Math.round(el.getBoundingClientRect().top))
      requestAnimationFrame(look)
    }
    Object.assign(window, { stood: seen })
    look()
  })
  await p.waitForTimeout(300)
  devices.go()
  await page.getByText('Attic').waitFor()
  await make.waitFor()
  await p.waitForTimeout(300)
  expect(await p.evaluate(() => [...(window as unknown as { stood: Set<number> }).stood]), 'where it stood').toHaveLength(1)
}, 60_000)

check('desktop: a code he made there stays while devices that did not come are asked for again', async () => {
  const devices = held()
  let asked = 0
  const { p, page } = await open('desktop', null, async (p) => {
    await p.route('**/client/devices', (r) => (asked++ ? devices.answers({ devices: [] })(r) : r.fulfill({ status: 500, json: { error: 'It is busy.' } })))
    await p.route('**/client/setup/reach', (r) => r.fulfill({ json: { state: 'open', network: 'tailscale', again: false, failed: null, browser: null } }))
    await p.route('**/client/devices/pair', (r) => r.fulfill({ json: { id: 'a', places: 1, taken: [], open: true, until: Date.now() + 600_000, code: 'ABCDEF', expires_at: Date.now() + 600_000, qr: 'http://203.0.113.7:47080/?code=ABCDEF', hub: { name: 'hub.example.com', short: 'desk' }, app_link: null } }))
    await p.route('**/client/codes/*', (r) => r.fulfill({ json: { id: 'a', places: 1, taken: [], open: true, until: Date.now() + 600_000 } }))
  })
  await toDevices(p)
  await page.getByRole('button', { name: 'Make a code' }).click()
  const code = page.locator('.oneoff-code').first()
  await code.waitFor()
  await code.evaluate((el) => { el.dataset['seen'] = '' })
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect.poll(() => asked).toBe(2)
  await p.waitForTimeout(300)
  expect(await page.locator('.oneoff-code[data-seen]').count()).toBe(1)
}, 60_000)
