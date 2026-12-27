// The settings and windows that ask the hub first: the mark, or a row in outline where the page stands already, and what was there last
// at once when the page is opened again (loading-states.browser.test.ts has the rule).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

async function held(p: Page, url: RegExp) {
  let hold = true
  const waiting: Route[] = []
  await p.route(url, (r) => (hold && r.request().method() === 'GET' ? void waiting.push(r) : r.fallback()))
  return { hold: () => { hold = true }, free: async () => { hold = false; for (const r of waiting.splice(0)) await r.fallback().catch(() => {}) } }
}
const outline = (p: Page, label: string) => p.getByRole('status', { name: label, exact: true })
const settings = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Open settings' }).click()
}
const page = (p: Page, name: string) => p.locator('.settings-layer').getByRole('button', { name, exact: true }).first().click()

for (const [name, url, label, there] of [
  ['Devices', /\/client\/devices$/, 'Loading your devices', '.settings-list-row .settings-online:not(.outlines *)'],
  ['Secrets', /\/client\/secrets$/, 'Loading your secrets', 'text=No secrets yet.'],
  ['Setup and health', /\/client\/setup\/health/, 'Checking setup and health', '.settings-health-row:not(.outlines *)'],
  ['Updates', /\/client\/devices$/, 'Loading your devices', null],
] as const) test.skipIf(!behaviour)(`computer: ${name} waits and is there at once the second time`, async () => {
  const p = await f.page('desktop')
  try {
    const read = await held(p, url)
    await settings(p)
    await page(p, name)
    await outline(p, label).waitFor()
    if (there) expect(await p.locator(there).count()).toBe(0)
    await read.free()
    await outline(p, label).waitFor({ state: 'detached' })
    if (!there) return
    await p.locator(there).first().waitFor()
    read.hold()
    await page(p, 'My Account')
    await page(p, name)
    await p.locator(there).first().waitFor()
    expect(await outline(p, label).count()).toBe(0)
    await read.free()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: who reacted has as many lines as there are people, and a new one does not blank the list', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Signal flags' })
  const post = await thread.send('Which flag?')
  await post.react('👍')
  const p = await f.page('desktop')
  try {
    const read = await held(p, new RegExp(`/messages/${post.id}/reactions/`))
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(`#m-${post.id}`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reactions', exact: true }).click()
    const wait = outline(p, 'Loading reactions')
    await wait.waitFor()
    expect(await wait.locator('.reactions-user').count()).toBe(1)
    const row = await wait.locator('.reactions-user').first().evaluate((el) => el.getBoundingClientRect().height)
    await read.free()
    const user = p.locator('.reactions-user:not(.outlines *)').first()
    await user.waitFor()
    expect(Math.abs((await user.evaluate((el) => el.getBoundingClientRect().height)) - row)).toBeLessThanOrEqual(1)
    // Someone else presses it too: the first stays in sight while the list is read again.
    read.hold()
    await p.locator(`#m-${post.id} .reaction`).first().evaluate((el) => (el as HTMLElement).click())
    await p.locator('.reactions-tab .num', { hasText: '2' }).waitFor()
    expect(await user.count()).toBe(1)
    expect(await wait.count()).toBe(0)
    await read.free()
    await expect.poll(() => p.locator('.reactions-user').count()).toBe(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: Linked sessions says it is reading', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Two boats' })
  const other = await f.demo.kimaki.threads.create({ name: 'The other boat' })
  await other.send('Ready.')
  await thread.send(`See <#${other.id}>.`)
  const p = await f.page('desktop')
  try {
    const read = await held(p, new RegExp(`/channels/${thread.id}/links$`))
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).click()
    await p.getByRole('menuitem', { name: /^Linked Sessions/ }).click()
    await outline(p, 'Loading linked sessions').waitFor()
    await read.free()
    await outline(p, 'Loading linked sessions').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: secrets and devices that could not be read say so with Retry, and come by themselves when the hub is back', async () => {
  const p = await f.page('desktop')
  try {
    const hub = await hubGap(f, p)
    let down = true
    await p.route(/\/client\/(devices|secrets)$/, (r) => (down && r.request().method() === 'GET' ? r.abort('internetdisconnected') : r.fallback()))
    await settings(p)
    await page(p, 'Secrets')
    const note = p.locator('.settings-layer .not-loaded', { hasText: "Couldn't load your secrets." })
    await note.waitFor()
    expect(await p.getByText('No secrets yet.').count()).toBe(0)
    down = false
    await note.getByRole('button', { name: 'Retry' }).click()
    await p.getByText('No secrets yet.').waitFor()
    down = true
    await page(p, 'Devices')
    await p.locator('.settings-layer .not-loaded', { hasText: "Couldn't load your devices." }).waitFor()
    down = false
    await hub.away()
    await hub.back()
    await p.locator('.settings-list-row .settings-online:not(.outlines *)').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: unread cards that could not be read say so once, with Retry', async () => {
  const names = ['North pier', 'South pier']
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    let down = true
    await p.route(/\/messages\?/, (r) => (down ? r.abort('internetdisconnected') : r.fallback()))
    for (const name of names) await (await f.demo.kimaki.threads.create({ name })).send(`Word from the ${name}.`)
    await p.getByRole('button', { name: /^Inbox/ }).first().click()
    await p.getByRole('tab', { name: /^Unreads/ }).click()
    const note = p.locator('.not-loaded', { hasText: "Couldn't load the unread messages." })
    await note.waitFor()
    expect(await note.count()).toBe(1)
    down = false
    await note.getByRole('button', { name: 'Retry' }).click()
    await p.locator('.unread-chat .cm-row', { hasText: 'Word from the South pier.' }).waitFor()
    await note.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: the devices under Updates and the mentions of a chat stay when they cannot be read again, under a note that says what was not read', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Three buoys' })
  await thread.send(`<@${f.owner}> the third buoy is loose.`)
  const p = await f.page('desktop')
  try {
    let down = false
    await p.route(/\/client\/(devices|inbox)(\?|$)/, (r) => (down && r.request().method() === 'GET' ? r.abort('internetdisconnected') : r.fallback()))
    // The demo's own devices are browsers; the card lists apps.
    await p.route(/\/client\/devices$/, async (r) => {
      if (down || r.request().method() !== 'GET') return r.fallback()
      const { devices } = await (await r.fetch()).json() as { devices: Array<Record<string, unknown>> }
      await r.fulfill({ json: { devices: devices.map((d) => ({ ...d, kind: 'app' })) } })
    })
    await f.go(p, `#/c/${thread.id}`)
    const mentions = async () => {
      await p.getByRole('button', { name: 'Notification Settings', exact: true }).click()
      await p.getByRole('menuitem', { name: 'Mentions in this chat' }).click()
    }
    await mentions()
    const row = p.locator('.mention-row', { hasText: 'the third buoy is loose' })
    await row.waitFor()
    await p.keyboard.press('Escape')
    await row.waitFor({ state: 'detached' })
    down = true
    await mentions()
    await p.locator('.not-loaded', { hasText: "Couldn't load your mentions." }).waitFor()
    expect(await row.count()).toBe(1)
    down = false
    await p.getByRole('button', { name: 'Open settings' }).click()
    await page(p, 'Updates')
    const device = p.locator('.update-devices summary')
    await device.first().waitFor()
    await page(p, 'My Account')
    down = true
    await page(p, 'Updates')
    const note = p.locator('.updates-page .not-loaded', { hasText: "Couldn't load your devices." })
    await note.waitFor()
    expect(await device.count()).toBeGreaterThan(0)
    // One left and right edge with the card above it.
    const [a, b] = [await note.boundingBox(), await p.locator('.update-auto').boundingBox()]
    expect(Math.abs(a!.width - b!.width)).toBeLessThanOrEqual(1)
    // Read in one moment: the note may still be pushing the card down.
    const room = () => p.evaluate(() => document.querySelector('.update-devices')!.getBoundingClientRect().top - document.querySelector('.updates-page .not-loaded')!.getBoundingClientRect().bottom)
    await expect.poll(room, { message: 'room between the note and the card' }).toBeGreaterThanOrEqual(8)
    down = false
    await note.getByRole('button', { name: 'Retry' }).click()
    await note.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
