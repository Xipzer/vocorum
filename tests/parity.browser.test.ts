// Discord parity in the built PWA: muted rows in the sidebar, silent messages, the app icon badge.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { MessageFlags } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice, visit, wholeState } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice
let browser: Browser

async function open(hash: string, width = 1584, height = 991, init?: () => void): Promise<Page> {
  const c = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('=')
  await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  if (init) await p.addInitScript(init)
  await p.goto(`${owner.origin}/${hash}`)
  await p.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' }).waitFor()
  return p
}

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

test.skipIf(!ready)('a muted channel is greyed with no unread mark, and its mentions still count', async () => {
  await owner.json(`/client/notifications/${demo.website.id}`, { method: 'PUT', json: { muted_until: Date.now() + 3_600_000 } })
  const p = await open(`#/c/${demo.thread.id}`)
  const website = p.locator('.sidebar .channel', { has: p.locator('.channel-name', { hasText: /^website$/ }) })
  const kimaki = p.locator('.sidebar .channel', { has: p.locator('.channel-name', { hasText: /^kimaki$/ }) })
  await demo.kimaki.send('Build passed.')
  // The page waits for each message to arrive (expect.poll alone gives up after a second).
  await p.locator('.sidebar .channel.unread', { has: p.locator('.channel-name', { hasText: /^kimaki$/ }) }).waitFor()
  expect(await kimaki.getAttribute('class')).toContain('unread')
  await demo.website.send('Deploy finished.')
  await demo.website.send(`<@${t.config.ownerUserId}> the preview is up.`)
  await website.locator('.badge', { hasText: /^1$/ }).waitFor()
  expect(await website.getAttribute('class')).toContain('muted')
  expect(await website.getAttribute('class')).not.toContain('unread')
  expect(await website.locator('.badge').textContent()).toBe('1')
  expect(await website.evaluate((el) => getComputedStyle(el).color)).toMatch(/0\.55\)$/)
  await p.screenshot({ path: path.join(shots, 'muted-desktop.png'), animations: 'disabled' })
  await p.context().close()
}, 45_000)

test.skipIf(!ready)('a silent message shows the crossed bell, and "@silent " sends one', async () => {
  await demo.kimaki.send({ content: 'Nightly backup done.', flags: MessageFlags.SuppressNotifications })
  await demo.kimaki.send('Loud news.')
  const p = await open(`#/c/${demo.kimaki.id}`)
  // A follow-on row: the bell sits by the time in the gutter, shown on hover.
  const quiet = p.locator('.message', { hasText: 'Nightly backup done.' })
  await quiet.hover()
  await quiet.locator('.row-time .silent-mark').hover()
  await p.getByRole('tooltip').filter({ hasText: /^Silent message$/ }).waitFor()
  expect(await p.locator('.message', { hasText: 'Loud news.' }).locator('.silent-mark').count()).toBe(0)
  await p.locator('.composer textarea').fill('@silent Ship it quietly.')
  await p.locator('.composer textarea').press('Enter')
  const mine = p.locator('.message', { hasText: 'Ship it quietly.' })
  await mine.locator('.message-head .silent-mark').waitFor()
  expect(await mine.textContent()).not.toContain('@silent')
  await expect.poll(async () => (await owner.json(`/client/channels/${demo.kimaki.id}/messages?limit=5`)).messages.find((m: { content: string }) => m.content === 'Ship it quietly.')?.flags, { timeout: 15_000 }).toBe(MessageFlags.SuppressNotifications)
  await p.screenshot({ path: path.join(shots, 'silent-desktop.png'), animations: 'disabled' })
  await p.context().close()
}, 45_000)

test.skipIf(!ready)('scheduling "@silent " text asks for a silent message without the prefix', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  await p.locator('.composer textarea').fill('@silent Ship it later.')
  const asked = p.waitForRequest((r) => r.url().endsWith('/client/schedules') && r.method() === 'POST')
  await p.getByRole('button', { name: 'Add to message' }).click()
  await p.getByRole('menuitem', { name: 'Schedule message' }).click()
  await p.getByRole('menuitem', { name: /In 1 Hour/ }).click()
  expect((await asked).postDataJSON()).toMatchObject({ kind: 'message', content: 'Ship it later.', flags: MessageFlags.SuppressNotifications })
  await p.context().close()
}, 45_000)

test.skipIf(!ready)('the app icon and tab title follow the same inbox count without losing the channel name', async () => {
  const p = await open(`#/c/${demo.website.id}`, 1584, 991, () => {
    const w = window as unknown as { badges: Array<number | null> }
    w.badges = []
    Object.assign(navigator, { setAppBadge: async (n: number) => void w.badges.push(n), clearAppBadge: async () => void w.badges.push(null) })
  })
  const last = () => p.evaluate(() => (window as unknown as { badges: Array<number | null> }).badges.at(-1))
  // The icon counts each thing once, as the user panel does (lesser point 2): the bell's
  // count and the robot's (agents waiting on him) together.
  const icon = (kind: string) => p.locator(`.${kind}-button`).evaluate(button => Number(button.querySelector('.num')?.textContent ?? 0))
  const inbox = async () => (await icon('inbox')) + (await icon('agents'))
  // Opening the channel reads its previous mentions only when history is
  // visible. Both counts can agree on the old total before that happens.
  await p.locator('.messages .message').last().waitFor()
  await expect.poll(async () => (await last()) !== undefined && (await last()) === ((await inbox()) || null), { timeout: 15_000 }).toBe(true)
  const before = await inbox()
  await expect.poll(() => p.title()).toContain(`#${demo.website.name}`)
  const place = (await p.title()).replace(/^\(\d+\) /, '')
  await demo.kimaki.send(`<@${t.config.ownerUserId}> one more thing.`)
  await expect.poll(last, { timeout: 15_000 }).toBe(before + 1)
  expect(await inbox()).toBe(before + 1)
  await expect.poll(() => p.title()).toBe(`(${before + 1}) ${place}`)
  // A waiting agent taken off the Inbox is still on the robot, so still on the icon and in the title.
  const robot = await icon('agents')
  expect(robot).toBeGreaterThan(0)
  await p.locator('.inbox-button').click()
  await p.locator('.inbox-panel .ov-dismiss').first().click()
  await expect.poll(() => p.locator('.inbox-panel .ov-dismiss').count()).toBe(0)
  expect(await icon('agents')).toBe(robot)
  await p.waitForTimeout(300)
  expect(await last()).toBe(await inbox())
  await expect.poll(async () => await p.title() === `(${await inbox()}) ${place}`).toBe(true)
  await p.context().close()
}, 45_000)

test.skipIf(!ready)('signing out clears the app icon badge', async () => {
  const device = await pairedDevice(t.hub, 'badge')
  const c = await browser.newContext({ viewport: { width: 1584, height: 991 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = device.cookie!.indexOf('=')
  await c.addCookies([{ name: device.cookie!.slice(0, k), value: device.cookie!.slice(k + 1), url: device.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  await p.addInitScript(() => {
    const w = window as unknown as { badges: Array<number | null> }
    w.badges = []
    Object.assign(navigator, { setAppBadge: async (n: number) => void w.badges.push(n), clearAppBadge: async () => void w.badges.push(null) })
  })
  await visit(p, `${device.origin}/#/c/${demo.website.id}`)
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'Log Out' }).click()
  // It asks first.
  await p.getByRole('alertdialog', { name: /^Log out/ }).getByRole('button', { name: 'Log Out' }).click()
  // The page reloads on the sign-in screen: the badge of the session that ended is cleared there.
  await p.getByLabel('Pairing code').waitFor()
  await expect.poll(() => p.evaluate(() => (window as unknown as { badges: Array<number | null> }).badges.at(-1))).toBe(null)
  await c.close()
}, 45_000)

test.skipIf(!ready)('a message that lands while the state reloads keeps its unread mark and mention', async () => {
  const guild = await demo.bot.guilds.fetch(t.config.guildId)
  const news = (await guild.channels.create({ name: 'late-news', parent: demo.kimaki.parentId })) as import('discord.js').TextChannel
  const p = await open(`#/c/${demo.thread.id}`)
  const row = p.locator('.sidebar .channel', { has: p.locator('.channel-name', { hasText: /^late-news$/ }) })
  await row.waitFor()
  expect(await row.getAttribute('class')).not.toContain('unread')
  // Hold the next state load with a snapshot taken before the message.
  let taken!: () => void, release!: () => void
  const snapshot = new Promise<void>((resolve) => (taken = resolve))
  const released = new Promise<void>((resolve) => (release = resolve))
  await p.route('**/client/state', async (route) => {
    const response = await wholeState(route)
    taken()
    await released
    await route.fulfill({ response })
  })
  t.hub.events.send('ACCESS_CHANGED', { guild_id: t.config.guildId }, { guildId: t.config.guildId })
  await snapshot
  await news.send(`<@${t.config.ownerUserId}> arrived during the reload.`)
  await p.locator('.sidebar .channel.unread', { has: p.locator('.channel-name', { hasText: /^late-news$/ }) }).waitFor()
  const loaded = p.waitForResponse((r) => r.url().endsWith('/client/state'))
  release()
  await loaded
  await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await row.getAttribute('class')).toContain('unread')
  expect(await row.locator('.badge').textContent()).toBe('1')
  await p.context().close()
}, 45_000)

test.skipIf(!ready)('a channel made while two state loads are out stays through the first one landing', async () => {
  // State loads are answered at once (the snapshot is taken then) but handed to the app only
  // when the test says.
  const p = await open(`#/c/${demo.kimaki.id}`, undefined, undefined, () => {
    const w = window as unknown as { held: Array<() => void>; hold: boolean }
    w.held = []
    w.hold = false
    const real = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const response = await real(input, init)
      if (!w.hold || !String(input).endsWith('/client/state')) return response
      await new Promise<void>((resolve) => w.held.push(resolve))
      return response
    }
  })
  const held = () => p.evaluate(() => (window as unknown as { held: unknown[] }).held.length)
  const release = () => p.evaluate(() => (window as unknown as { held: Array<() => void> }).held.shift()!())
  const settle = () => p.evaluate(() => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 50)))
  await p.evaluate(() => void ((window as unknown as { hold: boolean }).hold = true))
  // Two loads, both asked for before the channel exists.
  t.hub.events.send('ACCESS_CHANGED', { guild_id: t.config.guildId }, { guildId: t.config.guildId })
  await expect.poll(held).toBe(1)
  t.hub.events.send('ACCESS_CHANGED', { guild_id: t.config.guildId }, { guildId: t.config.guildId })
  await expect.poll(held).toBe(2)
  const guild = await demo.bot.guilds.fetch(t.config.guildId)
  const made = await guild.channels.create({ name: 'made-meanwhile', parent: demo.kimaki.parentId })
  const row = p.locator('.sidebar .channel', { hasText: 'made-meanwhile' })
  await row.waitFor()
  // The first snapshot, older than the channel, lands while the second is still out: the channel stays.
  await release()
  await settle()
  expect(await row.count()).toBe(1)
  // And when the second lands.
  await release()
  await settle()
  expect(await row.count()).toBe(1)
  await made.delete()
  await p.context().close()
}, 45_000)

// Holds the page's next state load with a snapshot taken when it was asked for.
async function holdState(p: Page) {
  let taken!: () => void, release!: () => void
  const snapshot = new Promise<void>((resolve) => (taken = resolve))
  const released = new Promise<void>((resolve) => (release = resolve))
  await p.route('**/client/state', async (route) => {
    const response = await wholeState(route)
    taken()
    await released
    await route.fulfill({ response })
  }, { times: 1 })
  t.hub.events.send('ACCESS_CHANGED', { guild_id: t.config.guildId }, { guildId: t.config.guildId })
  await snapshot
  return async () => {
    const loaded = p.waitForResponse((r) => r.url().endsWith('/client/state'))
    release()
    await loaded
    await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
}
const readTo = async (channelId: string) => (await t.hub.store.readState(t.config.ownerUserId))[channelId]
const seenLocally = (p: Page, channelId: string) => p.evaluate(({ id, key }) => JSON.parse(localStorage.getItem(key) ?? '{}')[id] as string | undefined, {
  id: channelId, key: `seen:${t.config.botUserId}:${t.config.ownerUserId}`,
})

test.skipIf(!ready)('a message read as it lands stays read when a state reload taken before it comes in afterwards', async () => {
  const thread = await demo.kimaki.threads.create({ name: 'Read during a reload' })
  for (let i = 0; i < 5; i++) await thread.send(`Earlier line ${i}`)
  const p = await open(`#/c/${thread.id}`)
  const row = p.locator(`.sidebar [data-nav="${thread.id}"]`)
  await row.waitFor()
  await p.locator('.chat-history .message', { hasText: 'Earlier line 4' }).waitFor()
  const release = await holdState(p)
  const message = await thread.send('Read as it lands, during the reload.')
  await p.locator(`#m-${message.id}`).waitFor()
  // Read at the bottom of the open thread, and the hub has the read before the old snapshot lands.
  await expect.poll(() => readTo(thread.id), { timeout: 15_000 }).toBe(message.id)
  expect(await row.getAttribute('class')).not.toContain('unread')
  await release()
  expect(await seenLocally(p, thread.id)).toBe(message.id)
  expect(await row.getAttribute('class')).not.toContain('unread')
  await p.context().close()
}, 45_000)

test.skipIf(!ready)('a read still on its way to the hub is not undone by a state reload', async () => {
  const thread = await demo.kimaki.threads.create({ name: 'Read on its way' })
  let last = await thread.send('Earlier line 0')
  for (let i = 1; i < 5; i++) last = await thread.send(`Earlier line ${i}`)
  const p = await open(`#/c/${thread.id}`)
  const row = p.locator(`.sidebar [data-nav="${thread.id}"]`)
  await p.locator('.chat-history .message', { hasText: 'Earlier line 4' }).waitFor()
  // Opening read the thread to its end; the hub has that position for the snapshot to carry.
  await expect.poll(() => readTo(thread.id), { timeout: 15_000 }).toBe(last.id)
  const badge = p.locator('.rail-item.active .rail-badge')
  const before = await badge.allTextContents()
  // The next read request leaves the page and is held before the hub sees it.
  let sent!: () => void, pass!: () => void
  const leaving = new Promise<void>((resolve) => (sent = resolve))
  const passed = new Promise<void>((resolve) => (pass = resolve))
  await p.route('**/client/read', async (route) => {
    sent()
    await passed
    await route.continue()
  })
  const message = await thread.send(`<@${t.config.ownerUserId}> Read as it lands, the receipt still on its way.`)
  await p.locator(`#m-${message.id}`).waitFor()
  await leaving
  try {
    const release = await holdState(p)
    await release()
    expect(await seenLocally(p, thread.id)).toBe(message.id)
    expect(await row.getAttribute('class')).not.toContain('unread')
    // An old mention count is no more current than the old read position.
    expect(await badge.allTextContents()).toEqual(before)
  } finally { pass() }
  await expect.poll(() => readTo(thread.id), { timeout: 15_000 }).toBe(message.id)
  await p.context().close()
}, 45_000)

test.skipIf(!ready)('a channel read on another device stays read when a state reload taken before that comes in afterwards', async () => {
  const guild = await demo.bot.guilds.fetch(t.config.guildId)
  const elsewhere = (await guild.channels.create({ name: 'read-elsewhere', parent: demo.kimaki.parentId })) as import('discord.js').TextChannel
  // Read up to an earlier message, so the hub has a position for the old snapshot to carry.
  const earlier = await elsewhere.send('Read before.')
  await owner.json('/client/read', { method: 'PUT', json: { read: { [elsewhere.id]: earlier.id } } })
  const p = await open(`#/c/${demo.thread.id}`)
  const message = await elsewhere.send('Read on the other device.')
  const unread = p.locator(`.sidebar [data-nav="${elsewhere.id}"].unread`)
  await unread.waitFor()
  const release = await holdState(p)
  await owner.json('/client/read', { method: 'PUT', json: { read: { [elsewhere.id]: message.id } } })
  await unread.waitFor({ state: 'detached' })
  await release()
  expect(await seenLocally(p, elsewhere.id)).toBe(message.id)
  expect(await unread.count()).toBe(0)
  await p.context().close()
}, 45_000)

// Mark unread moves the read position back. The mentions after it are unread again, and the
// channel's row says so at once, as it would after a reload.
test.skipIf(!ready)('Mark unread at a message that mentions you shows the red count at once, and reading again takes it away', async () => {
  const guild = await demo.bot.guilds.fetch(t.config.guildId)
  const channel = (await guild.channels.create({ name: 'marked-unread', parent: demo.kimaki.parentId })) as import('discord.js').TextChannel
  const me = `<@${t.config.ownerUserId}>`
  await channel.send('Nothing for anyone.')
  const first = await channel.send(`${me} the first one for you.`)
  await channel.send('Nothing again.')
  const second = await channel.send(`${me} and a second one.`)
  const last = await channel.send('The last line.')
  const p = await open(`#/c/${channel.id}`)
  await p.locator(`#m-${last.id}`).waitFor()
  await expect.poll(() => readTo(channel.id), { timeout: 15_000 }).toBe(last.id)
  const row = p.locator(`.sidebar [data-nav="${channel.id}"]`)
  const count = () => row.locator('.badge').count().then((n) => (n ? row.locator('.badge').innerText() : ''))
  const onHub = async () => (await owner.json('/client/state')).mentions?.[channel.id] ?? 0
  expect(await count()).toBe('')
  const markUnread = async (id: string) => {
    await p.locator(`#m-${id}`).click({ button: 'right' })
    await p.locator('.sheet-item', { hasText: 'Mark unread' }).click()
  }
  // From the second mention: one. From the first: both. Each as the hub counts it.
  await markUnread(second.id)
  await expect.poll(count).toBe('1')
  await expect.poll(onHub, { timeout: 15_000 }).toBe(1)
  await markUnread(first.id)
  await expect.poll(count).toBe('2')
  await expect.poll(onHub, { timeout: 15_000 }).toBe(2)
  expect(await row.getAttribute('class')).toContain('unread')
  // Elsewhere the row keeps it; back in the channel, at its end, it is read and the count goes.
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, demo.thread.id)
  await p.locator('.chat-title', { hasText: 'Fix footer on short turns' }).waitFor()
  await expect.poll(count).toBe('2')
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, channel.id)
  await p.locator(`#m-${last.id}`).waitFor()
  await expect.poll(() => readTo(channel.id), { timeout: 15_000 }).toBe(last.id)
  await expect.poll(count).toBe('')
  expect(await onHub()).toBe(0)
  await p.context().close()
}, 60_000)
