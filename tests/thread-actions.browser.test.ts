// A thread's menu as Discord's: Mute Thread for a while, its notification level, and Join or
// Leave Thread (a twin thread member; a thread you left leaves your sidebar unless it is open).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice
let browser: Browser

async function open(hash: string, phone = false): Promise<Page> {
  const c = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1584, height: 991 }, ...(phone && { hasTouch: true, isMobile: true, deviceScaleFactor: 3 }), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const k = owner.cookie!.indexOf('=')
  await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  p.setDefaultTimeout(8000)
  await p.goto(`${owner.origin}/${hash}`)
  await p.locator('.sidebar .channel', { hasText: 'kimaki' }).first().waitFor()
  return p
}

beforeAll(async () => {
  if (!ready) return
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

test.skipIf(!ready)('the thread menu mutes for a while, sets the level, and joins and leaves the thread', async () => {
  const id = demo.thread.id
  const member = () => t.hub.twin.prisma.threadMember.findUnique({ where: { channelId_userId: { channelId: id, userId: t.config.ownerUserId } } })
  const p = await open(`#/c/${demo.kimaki.id}`)
  const row = p.locator(`.sidebar [data-nav="${id}"]`)
  const menu = async () => {
    await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Notification Settings/ }).waitFor()
  }

  await menu()
  await p.getByRole('menuitem', { name: 'Mute Thread' }).click()
  expect(await p.locator('.sheet-fly .sheet-item').allInnerTexts()).toEqual(['For 15 Minutes', 'For 1 Hour', 'For 3 Hours', 'For 8 Hours', 'For 24 Hours', 'Until I turn it back on'])
  const before = Date.now()
  await p.getByRole('menuitem', { name: 'For 15 minutes' }).click()
  await expect.poll(async () => (await owner.json('/client/notifications')).settings[id]?.muted_until ?? 0).toBeGreaterThan(0)
  const until = (await owner.json('/client/notifications')).settings[id].muted_until
  expect(until).toBeGreaterThanOrEqual(before + 15 * 60_000 - 1000)
  expect(until).toBeLessThanOrEqual(Date.now() + 15 * 60_000)
  await expect.poll(() => row.getAttribute('class')).toContain('muted')

  await menu()
  await p.getByRole('menuitem', { name: /Unmute Thread/ }).click()
  await expect.poll(async () => (await owner.json('/client/notifications')).settings[id]?.muted_until ?? null).toBeNull()

  await menu()
  await p.getByRole('menuitem', { name: /^Notification Settings/ }).click()
  expect(await p.locator('.sheet-fly .sheet-item').allInnerTexts()).toEqual(['All Messages', 'Only @mentions', 'Nothing'])
  await p.getByRole('menuitemradio', { name: 'All messages' }).click()
  await expect.poll(async () => (await owner.json('/client/notifications')).settings[id]?.level).toBe('all')

  // The bot started the thread and the owner never joined it: it can be left all the same,
  // and only a left thread offers Join.
  expect(await member()).toBeNull()
  await menu()
  expect(await p.getByRole('menuitem', { name: 'Join Thread' }).count()).toBe(0)
  await p.getByRole('menuitem', { name: 'Leave Thread' }).click()
  await row.waitFor({ state: 'detached' })
  expect(await member()).toBeNull()
  expect((await owner.json('/client/state')).left_threads).toEqual([id])
  await p.getByRole('button', { name: 'Undo', exact: true }).click()
  await row.waitFor()
  await expect.poll(async () => (await owner.json('/client/state')).left_threads).toEqual([])
  await menu()
  await p.getByRole('menuitem', { name: 'Leave Thread' }).click()
  await row.waitFor({ state: 'detached' })
  await expect.poll(async () => (await owner.json('/client/state')).left_threads).toEqual([id])

  // Open, a left thread shows; its More menu joins it again and it stays after you move on.
  await visit(p, `${owner.origin}/#/c/${id}`)
  await row.waitFor()
  await p.getByRole('button', { name: 'More', exact: true }).click()
  await p.getByRole('menuitem', { name: 'Join Thread' }).click()
  await expect.poll(member).not.toBeNull()
  await visit(p, `${owner.origin}/#/c/${demo.kimaki.id}`)
  await p.locator('.sidebar .channel.active', { hasText: 'kimaki' }).waitFor()
  await row.waitFor()
  expect((await owner.json('/client/state')).left_threads).toEqual([])
  expect((await owner.fetch(`/client/channels/${demo.kimaki.id}/thread-members/@me`, { method: 'PUT' })).status).toBe(400)
}, 60_000)

test.skipIf(!ready)('a channel and a category mute and set their level from their own menu, as on Discord', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  const settings = async () => (await owner.json('/client/notifications')).settings
  const channel = p.locator(`.sidebar [data-nav="${demo.website.id}"]`)
  // As Discord's, Copy Channel ID is a Developer Mode item.
  await channel.click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
  expect(await p.getByRole('menuitem', { name: 'Copy Channel ID' }).count()).toBe(0)
  await p.keyboard.press('Escape')
  await p.evaluate(() => localStorage.setItem('developer-mode', '1'))
  await channel.click({ button: 'right' })
  expect(await p.locator('.sheet-item').allInnerTexts()).toEqual(expect.arrayContaining(['Mute Channel', expect.stringMatching(/^Notification Settings/), 'Copy Link', 'Copy Channel ID']))
  await p.getByRole('menuitem', { name: 'Mute Channel' }).click()
  await p.getByRole('menuitem', { name: 'For 1 hour' }).click()
  await expect.poll(async () => (await settings())[demo.website.id]?.muted_until ?? 0).toBeGreaterThan(Date.now())
  await channel.click({ button: 'right' })
  await p.getByRole('menuitem', { name: /Unmute Channel/ }).click()
  await expect.poll(async () => (await settings())[demo.website.id]?.muted_until ?? null).toBeNull()
  await channel.click({ button: 'right' })
  // As Discord's, the item says the level in force under its name.
  expect(await p.getByRole('menuitem', { name: /Notification Settings/ }).innerText()).toContain('Only @mentions')
  await p.getByRole('menuitem', { name: /Notification Settings/ }).click()
  // A channel in a category follows the category until it has its own level.
  expect(await p.locator('.sheet-fly .sheet-item').allInnerTexts()).toEqual([expect.stringMatching(/^Use Category Default/), 'All Messages', 'Only @mentions', 'Nothing'])
  await p.getByRole('menuitemradio', { name: 'Nothing' }).click()
  await expect.poll(async () => (await settings())[demo.website.id]?.level).toBe('nothing')

  const category = p.locator('.sidebar .category-name', { hasText: 'workstation' })
  await category.click({ button: 'right' })
  expect(await p.locator('.sheet-item').allInnerTexts()).toEqual(['Mark As Read', 'Create Channel', 'Edit Category', 'Collapse Category', 'Collapse All Categories', 'Mute Category', expect.stringMatching(/^Notification Settings/), 'Delete Category', 'Copy Category ID'])
  await p.getByRole('menuitem', { name: 'Mute Category' }).click()
  await p.getByRole('menuitem', { name: 'Until I turn it back on' }).click()
  const id = (await owner.json('/client/state')).channels.find((c: { name: string; type: number }) => c.type === 4 && c.name === 'workstation').id
  await expect.poll(async () => (await settings())[id]?.muted_until ?? 0).toBeGreaterThan(Date.now() + 365 * 86_400_000)
  // The left click still folds it.
  expect(await category.getAttribute('aria-expanded')).toBe('true')
  await category.click()
  expect(await category.getAttribute('aria-expanded')).toBe('false')
  await p.context().close()
})

test.skipIf(!ready)('on desktop a second menu opens beside its item with a chevron, and the keys walk in and out of it', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  await p.evaluate(() => localStorage.setItem('developer-mode', '1'))
  const channel = p.locator(`.sidebar [data-nav="${demo.website.id}"]`)
  const mute = p.getByRole('menuitem', { name: 'Mute Channel' })
  const fly = p.locator('.sheet-fly')
  await channel.click({ button: 'right' })
  // A chevron on the items that open a menu, none on the rest.
  expect(await mute.locator('.sheet-more').count()).toBe(1)
  expect(await p.getByRole('menuitem', { name: 'Copy Channel ID' }).locator('.sheet-more').count()).toBe(0)
  expect(await mute.getAttribute('aria-haspopup')).toBe('menu')
  // Hover opens it beside the menu, which stays open, its first item level with the item.
  await mute.hover()
  await fly.getByRole('menuitem', { name: 'For 1 hour' }).waitFor()
  const parent = (await p.locator('.sheet:not(.sheet-fly)').boundingBox())!
  const item = (await mute.boundingBox())!
  const box = (await fly.boundingBox())!
  const first = (await fly.locator('.sheet-item').first().boundingBox())!
  expect(Math.round(box.x - (parent.x + parent.width))).toBe(4)
  expect(Math.round(first.y)).toBe(Math.round(item.y))
  expect(await mute.getAttribute('aria-expanded')).toBe('true')
  // Another item closes it; the next one with a menu swaps it.
  await p.getByRole('menuitem', { name: 'Copy Channel ID' }).hover()
  await fly.waitFor({ state: 'detached' })
  await p.getByRole('menuitem', { name: /^Notification Settings/ }).hover()
  await fly.getByRole('menuitemradio', { name: 'Nothing' }).waitFor()
  await p.keyboard.press('Escape')
  await p.getByRole('menu').first().waitFor({ state: 'detached' })

  // Keys: right or Enter goes in on its first item, up and down stay in it, left and Esc come back.
  await channel.click({ button: 'right' })
  await mute.focus()
  await p.keyboard.press('ArrowRight')
  await expect.poll(() => p.evaluate(() => document.activeElement?.textContent)).toBe('For 15 Minutes')
  await p.keyboard.press('ArrowDown')
  await expect.poll(() => p.evaluate(() => document.activeElement?.textContent)).toBe('For 1 Hour')
  await p.keyboard.press('ArrowLeft')
  await fly.waitFor({ state: 'detached' })
  await expect.poll(() => p.evaluate(() => document.activeElement?.textContent)).toBe('Mute Channel')
  await p.keyboard.press('Enter')
  await expect.poll(() => p.evaluate(() => document.activeElement?.textContent)).toBe('For 15 Minutes')
  await p.keyboard.press('Escape')
  await fly.waitFor({ state: 'detached' })
  expect(await mute.isVisible()).toBe(true)
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Escape')
  await p.getByRole('menu').first().waitFor({ state: 'detached' })

  // Near the right edge it opens on the left, and near the bottom it moves up to stay in.
  await p.setViewportSize({ width: 1000, height: 600 })
  await channel.click({ button: 'right', position: { x: 5, y: 5 } })
  await p.evaluate(() => { const m = document.querySelector('.sheet') as HTMLElement; m.style.left = `${innerWidth - m.offsetWidth - 8}px`; m.style.top = `${innerHeight - m.offsetHeight - 8}px` })
  await p.getByRole('menuitem', { name: /^Notification Settings/ }).hover()
  await fly.waitFor()
  const left = (await fly.boundingBox())!, host = (await p.locator('.sheet:not(.sheet-fly)').boundingBox())!
  expect(Math.round(left.x + left.width)).toBe(Math.round(host.x - 4))
  expect(left.y + left.height).toBeLessThanOrEqual(600 - 8 + 0.5)
  await p.context().close()
})

test.skipIf(!ready)('on desktop the message menu starts with four quick reactions, the ones used last first', async () => {
  const p = await open(`#/c/${demo.thread.id}`)
  await demo.thread.send('zz-quick-row')
  const msg = p.locator('.message').filter({ has: p.getByText('zz-quick-row', { exact: true }) })
  await msg.click({ button: 'right' })
  const tiles = p.locator('.sheet-lead .sheet-quick')
  // None used yet: the toolbar's own and a heart.
  expect(await tiles.evaluateAll((b) => b.map((e) => e.getAttribute('aria-label')))).toEqual(['React 👍', 'React ✅', 'React 👀', 'React ❤️'])
  expect(Math.round((await p.locator('.sheet').boundingBox())!.width)).toBe(222)
  const first = (await tiles.first().boundingBox())!
  expect([Math.round(first.width), Math.round(first.height)]).toEqual([44, 44])
  await p.keyboard.press('Escape')
  await p.evaluate(() => localStorage.setItem('emoji:recent', JSON.stringify(['🎉', '<:x:1>', '👀', '🔥'])))
  await msg.click({ button: 'right' })
  expect(await tiles.evaluateAll((b) => b.map((e) => e.getAttribute('aria-label')))).toEqual(['React 🎉', 'React 👀', 'React 🔥', 'React 👍'])
  await tiles.first().click()
  await p.getByRole('menu').first().waitFor({ state: 'detached' })
  await msg.locator('.reaction.me').first().waitFor()
  expect(await msg.locator('.reaction.me').first().getAttribute('aria-label')).toMatch(/^🎉/)
  await p.context().close()
})

test.skipIf(!ready)('on desktop the quick switcher sits at the window middle under its heading, as on Discord', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  await p.setViewportSize({ width: 1600, height: 1000 })
  await p.keyboard.press('Control+k')
  const card = (await p.locator('.switcher').boundingBox())!
  expect([Math.round(card.width), Math.round(card.y)]).toEqual([680, 297])
  const title = p.getByRole('heading', { name: 'Search for servers, channels or DMs' })
  const head = (await title.boundingBox())!
  expect(Math.round(card.y - (head.y + head.height))).toBe(12)
  expect(Math.abs(head.x + head.width / 2 - (card.x + card.width / 2))).toBeLessThan(1)
  await p.keyboard.press('Escape')
  await p.context().close()
})

test.skipIf(!ready)('the hover toolbar has Forward as on Discord: Reply on another person message, Edit on your own', async () => {
  const p = await open(`#/c/${demo.website.id}`)
  const theirs = await demo.website.send('zz-their-toolbar')
  const mine = await owner.json(`/client/channels/${demo.website.id}/messages`, { method: 'POST', json: { content: 'zz-my-toolbar' } })
  const labels = async (id: string) => {
    await p.locator(`#m-${id}`).hover()
    const bar = p.locator(`#m-${id} .message-actions`)
    await bar.waitFor()
    return (await bar.getByRole('button').evaluateAll((b) => b.map((e) => e.getAttribute('aria-label')))).filter((l) => !l?.startsWith('React '))
  }
  expect(await labels(theirs.id)).toEqual(['Add Reaction', 'Reply', 'Forward', 'More'])
  expect(await labels(mine.id)).toEqual(['Add Reaction', 'Edit', 'Forward', 'More'])
  await p.locator(`#m-${mine.id} .message-actions`).getByRole('button', { name: 'Forward' }).click()
  await p.getByRole('dialog', { name: /Forward/ }).waitFor()
  await p.context().close()
})

test.skipIf(!ready)('on desktop User Settings grows in over 270 ms and out over 100 ms as on Discord, at once with reduced motion', async () => {
  for (const reduced of [false, true]) {
    const p = await open(`#/c/${demo.kimaki.id}`)
    if (!reduced) await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).or(p.getByRole('menuitem', { name: 'User settings' })).first().click()
    const card = p.locator('.settings-layer.dialog')
    await card.waitFor()
    const timing = () => card.evaluate((el) => [getComputedStyle(el).animationName, Math.round(parseFloat(getComputedStyle(el).animationDuration) * 1000)])
    expect(await timing()).toEqual(['card-in', reduced ? 0 : 270])
    await card.evaluate((el) => el.closest('.settings-scrim')!.setAttribute('data-leaving', ''))
    expect(await timing()).toEqual(['card-out', reduced ? 0 : 100])
    await p.context().close()
  }
})

test.skipIf(!ready)('at 3840 every User Settings page is one centred column of the reading width', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  await p.setViewportSize({ width: 3840, height: 2160 })
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).or(p.getByRole('menuitem', { name: 'User settings' })).first().click()
  const card = p.locator('.settings-layer.dialog')
  const page = async (name: string) => {
    await card.locator('.settings-nav-item', { hasText: name }).click()
    await expect.poll(() => card.locator('.settings-head h2').innerText()).toBe(name)
    return card.evaluate((el) => {
      const body = el.querySelector('.settings-body')!.getBoundingClientRect()
      const c = el.querySelector('.settings-content')!
      const r = c.getBoundingClientRect()
      return { cols: getComputedStyle(c).columnCount, width: Math.round(r.width), off: Math.round(r.left - body.left - (body.right - r.right)) }
    })
  }
  for (const name of ['Updates', 'Devices', 'Notifications']) expect(await page(name), name).toEqual({ cols: 'auto', width: 1200, off: expect.toSatisfy((n: number) => Math.abs(n) <= 16) })
  await p.context().close()
})

test.skipIf(!ready)('on a phone a second menu still takes the place of the sheet, with no chevron', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`, true)
  await p.getByRole('button', { name: 'Channels' }).first().tap().catch(() => {})
  const channel = p.locator(`.sidebar [data-nav="${demo.website.id}"]`)
  await channel.click({ button: 'right' })
  const mute = p.getByRole('menuitem', { name: 'Mute Channel' })
  expect(await mute.locator('.sheet-more').count()).toBe(0)
  await mute.click()
  await p.getByRole('menuitem', { name: 'For 1 hour' }).waitFor()
  expect(await p.locator('.sheet-fly').count()).toBe(0)
  expect(await p.getByRole('menuitem', { name: 'Copy Channel ID' }).count()).toBe(0)
  await p.context().close()
})

test.skipIf(!ready)('on a touch phone the user menu and the message box suggestions are rows a finger can pick', async () => {
  const p = await open(`#/c/${demo.thread.id}`, true)
  const box = p.locator('.composer textarea').first()
  const heights = (sel: string) => p.locator(sel).evaluateAll((rows) => rows.filter((r) => (r as HTMLElement).offsetParent).map((r) => Math.round(r.getBoundingClientRect().height)))
  for (const start of ['/', '@']) {
    await box.fill(start)
    await p.locator('.slash-item').first().waitFor()
    expect(Math.min(...(await heights('.slash-item')))).toBeGreaterThanOrEqual(44)
  }
  await box.fill('')
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  // His own profile sheet (a phone opens it from his name): the rows his status opens.
  await p.locator('.user-panel-me').tap()
  await p.locator('.self-sheet button.profile-presence').tap()
  await p.locator('.sheet[role=menu] .sheet-item').first().waitFor()
  expect(Math.min(...(await heights('.sheet[role=menu] .sheet-item')))).toBeGreaterThanOrEqual(44)
  await p.context().close()
})

test.skipIf(!ready)('the server menu creates a channel or a category in a dialog over the chat, as on Discord, and opens the new channel', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  await p.locator('.side-title').click()
  const items = await p.locator('.sheet-item').allInnerTexts()
  expect(items.slice(0, 4)).toEqual(['Invite to Server', 'Server Settings', 'Create Channel', 'Create Category'])
  await p.getByRole('menuitem', { name: 'Create Channel' }).click()
  const dialog = p.getByRole('dialog', { name: 'Create Channel' })
  await dialog.waitFor()
  // Over the chat, not in settings: the chat is still there behind it.
  expect(await p.locator('.settings-layer').count()).toBe(0)
  // Discord's types, Text chosen, each with its line; the name has the focus and Create waits for one.
  const types = dialog.getByRole('radiogroup', { name: 'Channel Type' })
  expect(await types.getByRole('radio').evaluateAll((all) => all.map((r) => [(r as HTMLInputElement).value, (r as HTMLInputElement).checked]))).toEqual([['0', true], ['2', false], ['15', false], ['5', false]])
  expect(await types.innerText()).toContain('Send messages, images, GIFs, emoji, opinions, and puns')
  const name = dialog.getByRole('textbox', { name: 'Channel Name' })
  expect(await name.evaluate((el) => el === document.activeElement)).toBe(true)
  const create = dialog.getByRole('button', { name: 'Create Channel' })
  expect(await create.isDisabled()).toBe(true)
  // Escape leaves without creating.
  await p.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await p.locator('.side-title').click()
  await p.getByRole('menuitem', { name: 'Create Channel' }).click()
  await dialog.getByRole('switch', { name: 'Private Channel' }).click()
  await name.fill('Launch Plans')
  if (process.env['SHOTS']) await p.screenshot({ path: process.env['SHOTS'] + '/create-channel.png' })
  await p.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  // As on Discord the new channel opens; it is private to its maker.
  await p.getByPlaceholder('Message #launch-plans').waitFor()
  const made = ((await p.evaluate(() => fetch('/client/state').then((r) => r.json()))) as { channels: Array<{ name: string; type: number; permission_overwrites?: unknown[] }> }).channels.find((c) => c.name === 'launch-plans')!
  expect(made.type).toBe(0)
  expect(made.permission_overwrites?.length).toBe(2)
  // A category: the same dialog without types, and the chat stays where it is.
  await p.locator('.side-title').click()
  await p.getByRole('menuitem', { name: 'Create Category' }).click()
  const category = p.getByRole('dialog', { name: 'Create Category' })
  expect(await category.getByRole('radiogroup').count()).toBe(0)
  await category.getByRole('textbox', { name: 'Category Name' }).fill('Side Projects')
  await category.getByRole('button', { name: 'Create Category' }).click()
  await category.waitFor({ state: 'detached' })
  await p.locator('.sidebar .category-name', { hasText: 'Side Projects' }).waitFor()
  await p.getByPlaceholder('Message #launch-plans').waitFor()
  await p.context().close()
})

test.skipIf(!ready)('in the @ list the everyone and here rows line up with the people above them: the same glyph column, name column and height', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  await p.locator('.composer textarea').first().fill('@')
  await p.locator('.slash-item').first().waitFor()
  const rows = await p.locator('.slash-item').evaluateAll((all) => all.map((row) => {
    const box = (e: Element | null) => (e ? Math.round(e.getBoundingClientRect().left - row.getBoundingClientRect().left) : null)
    return { name: row.querySelector('.slash-name')!.textContent, height: Math.round(row.getBoundingClientRect().height), glyph: box(row.querySelector('.suggest-glyph')), text: box(row.querySelector('.slash-name')) }
  }))
  expect(rows.map((r) => r.name).slice(-2)).toEqual(['everyone', 'here'])
  expect(rows.length).toBeGreaterThan(2)
  expect(new Set(rows.map((r) => r.height)).size).toBe(1)
  expect(new Set(rows.map((r) => r.glyph)).size).toBe(1)
  expect(new Set(rows.map((r) => r.text)).size).toBe(1)
  expect(rows[0]!.glyph).not.toBeNull()
  // Picked, it is still what Discord reads: the word with its at sign.
  if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}/at-list.png`, clip: { x: 336, y: 640, width: 700, height: 351 } })
  await p.locator('.slash-item', { has: p.locator('.slash-name', { hasText: /^everyone$/ }) }).click()
  expect(await p.locator('.composer textarea').first().inputValue()).toBe('@everyone ')
  await p.context().close()
})

test.skipIf(!ready)("a category's + opens Create Channel in that category, as on Discord, for people who can manage its channels", async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  const category = p.locator('.sidebar .category', { has: p.locator('.category-name', { hasText: 'workstation' }) })
  const name = category.locator('.category-name')
  const add = category.getByRole('button', { name: 'Create Channel' })
  // At the header's right edge and on its line (the fold arrow's): the header is the row it was.
  const [arrow, plus, list] = [(await name.locator('svg').boundingBox())!, (await add.locator('svg').boundingBox())!, (await p.locator('.sidebar .channel-list').first().boundingBox())!]
  expect(Math.abs(plus.y + plus.height / 2 - (arrow.y + arrow.height / 2))).toBeLessThanOrEqual(1)
  // Discord's: the glyph ends 16px in from the list's right edge.
  expect(Math.round(list.x + list.width - (plus.x + plus.width))).toBe(16)
  // A click opens the dialog and leaves the category as it was: not folded.
  await add.click()
  const dialog = p.getByRole('dialog', { name: 'Create Channel' })
  await dialog.waitFor()
  expect(await dialog.locator('.modal-sub').innerText()).toBe('in workstation')
  expect(await name.getAttribute('aria-expanded')).toBe('true')
  await dialog.getByRole('textbox', { name: 'Channel Name' }).fill('Release Notes')
  await p.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  // The new channel is in that category, and open.
  await p.getByPlaceholder('Message #release-notes').waitFor()
  await category.locator('.channel', { hasText: 'release-notes' }).waitFor()
  const state = (await p.evaluate(() => fetch('/client/state').then((r) => r.json()))) as { channels: Array<{ id: string; name: string; type: number; parent_id?: string | null }> }
  const made = state.channels.find((c) => c.name === 'release-notes')!
  expect(made.parent_id).toBe(state.channels.find((c) => c.type === 4 && c.name?.toLowerCase().includes('workstation'))!.id)
  // The server menu's Create channel still makes one outside every category, with no "in" line.
  await p.locator('.side-title').click()
  await p.getByRole('menuitem', { name: 'Create Channel' }).click()
  expect(await dialog.locator('.modal-sub').count()).toBe(0)
  await p.keyboard.press('Escape')
  await p.context().close()
})

test.skipIf(!ready)("MENU-011: a channel row's menu has Discord's items in Discord's order; Move to, Duplicate, Create Text Channel and Delete Channel act", async () => {
  const guild = t.config.guildId
  const shelf = await owner.json<{ id: string }>(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'Shelf', type: 4 } })
  const source = await owner.json<{ id: string }>(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'menu-source', type: 0, parent_id: demo.website.parentId, topic: 'the menu source' } })
  const p = await open(`#/c/${demo.kimaki.id}`)
  await p.evaluate(() => localStorage.setItem('developer-mode', '1'))
  const row = p.locator(`.sidebar [data-nav="${source.id}"]`)
  const menu = async () => {
    await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
    return (await p.locator('.sheet-item').allInnerTexts()).map((x) => x.split('\n')[0]!.trim())
  }
  // Discord's order (DR/11-channel-context-menu.png); Vocorum's own three sit before Delete Channel.
  expect(await menu()).toEqual(['Mark As Read', 'Invite to Server', 'Pin Channel to Top', 'Copy Link', 'Mute Channel', 'Notification Settings', 'Move to', 'Edit Channel', 'Duplicate Channel', 'Create Text Channel', 'Show as Output Feed', 'Open on Another Device', 'Threads', 'Delete Channel', 'Copy Channel ID'])
  expect(await p.getByRole('menuitem', { name: 'Delete Channel' }).evaluate((el) => el.className)).toMatch(/\bred\b/)

  // Move to: the server's other categories; the channel goes in the one picked.
  await p.getByRole('menuitem', { name: 'Move to' }).click()
  // Every other category of the server (an earlier test may have made more), never the one it is in.
  const targets = (await p.locator('.sheet-fly .sheet-item').allInnerTexts()).map((x) => x.trim())
  expect(targets).toContain('Shelf')
  expect(targets).not.toContain('workstation')
  await p.locator('.sheet-fly').getByRole('menuitem', { name: 'Shelf' }).click()
  const state = () => p.evaluate(() => fetch('/client/state').then((r) => r.json())) as Promise<{ channels: Array<{ id: string; name: string; type: number; parent_id: string | null; topic: string | null; permission_overwrites?: unknown[] }> }>
  await expect.poll(async () => (await state()).channels.find((c) => c.id === source.id)?.parent_id).toBe(shelf.id)

  // Duplicate Channel: the create dialog with its name; the copy keeps the type, topic and category.
  await menu()
  await p.getByRole('menuitem', { name: 'Duplicate Channel' }).click()
  const dialog = p.getByRole('dialog', { name: 'Create Channel' })
  expect(await dialog.getByRole('textbox', { name: 'Channel Name' }).inputValue()).toBe('menu-source')
  await dialog.getByRole('textbox', { name: 'Channel Name' }).fill('menu-copy')
  await dialog.getByRole('button', { name: 'Create Channel' }).click()
  await dialog.waitFor({ state: 'detached' })
  await expect.poll(async () => (await state()).channels.find((c) => c.name === 'menu-copy')).toMatchObject({ type: 0, parent_id: shelf.id, topic: 'the menu source' })

  // Create Text Channel: the same create dialog, in the row's category.
  await p.goto(`${owner.origin}/#/c/${demo.kimaki.id}`)
  await menu()
  await p.getByRole('menuitem', { name: 'Create Text Channel' }).click()
  await dialog.waitFor()
  expect(await dialog.innerText()).toContain('in Shelf')
  await p.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // Delete Channel asks first, on the channel's own Delete page.
  await menu()
  await p.getByRole('menuitem', { name: 'Delete Channel' }).click()
  await p.getByText('Type the channel name to confirm').waitFor()
  await p.context().close()
})
