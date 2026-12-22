// Forum tags in the browser: a bot's tags show as chips on the post cards, the row above
// the feed filters by tag, a new post picks its tags (moderated ones only for moderators),
// and the forum's settings add a tag.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { test, expect } from 'vitest'
import { ChannelType, Client, GatewayIntentBits, type ForumChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS']

async function open(browser: Browser, device: TestDevice, login: string, url: string, viewport = { width: 1584, height: 991 }) {
  const c = await browser.newContext({ viewport, extraHTTPHeaders: { 'tailscale-user-login': login }, serviceWorkers: 'block' })
  const k = device.cookie!.indexOf('=')
  await c.addCookies([{ name: device.cookie!.slice(0, k), value: device.cookie!.slice(k + 1), url: device.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  await p.goto(url)
  return p
}

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('forum tags show on cards, filter the feed, and are picked for a new post', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), browser = await chromium.launch({ executablePath: chrome })
  const minted = await t.hub.store.addBot('desktop'); await t.hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`); await ready
  try {
    const guild = await bot.guilds.fetch(t.config.guildId)
    const forum = (await guild.channels.create({ name: 'ideas', type: ChannelType.GuildForum, topic: 'Ideas and bugs for the app' })) as ForumChannel
    await forum.setAvailableTags([{ name: 'bug', emoji: { id: null, name: '🐛' } }, { name: 'feature', emoji: { id: null, name: '✨' } }, { name: 'docs' }, { name: 'staff pick', moderated: true, emoji: { id: null, name: '📌' } }])
    const id = (name: string) => forum.availableTags.find((tag) => tag.name === name)!.id
    await forum.threads.create({ name: 'Crash when opening settings', message: { content: 'It closes at once' }, appliedTags: [id('bug')] })
    await forum.threads.create({ name: 'Dark mode for the docs', message: { content: 'Too bright at night' }, appliedTags: [id('feature'), id('docs'), id('staff pick')] })
    await forum.threads.create({ name: 'A question without tags', message: { content: 'How do I start?' } })

    const p = await open(browser, owner, LOGIN, `${owner.origin}/#/c/${forum.id}`)
    const card = (name: string) => p.locator('.forum-post', { hasText: name })
    await card('Dark mode for the docs').waitFor()
    expect(await card('Dark mode for the docs').locator('.forum-tag').allTextContents()).toEqual(['feature', 'docs', 'staff pick'])
    expect(await card('Crash when opening settings').locator('.forum-tag').allTextContents()).toEqual(['bug'])
    expect(await card('A question without tags').locator('.forum-tag').count()).toBe(0)
    if (shots) await p.screenshot({ path: path.join(shots, 'forum-tags-desktop.png') })

    // The filter row: a chip shows only posts with that tag; two chips, posts with either.
    const filter = p.getByRole('group', { name: 'Filter by tag' })
    await filter.getByRole('button', { name: 'bug' }).click()
    await expect.poll(() => p.locator('.forum-post').count()).toBe(1)
    await filter.getByRole('button', { name: 'docs' }).click()
    await expect.poll(() => p.locator('.forum-post').count()).toBe(2)
    expect(await card('A question without tags').count()).toBe(0)
    // The Tags dropdown lists every tag and clears the filter.
    await filter.getByRole('button', { name: /^Tags/ }).click()
    expect(await p.getByRole('menuitemcheckbox').locator('.sheet-item-text').allTextContents()).toEqual(['bug', 'feature', 'docs', 'staff pick'])
    if (shots) await p.screenshot({ path: path.join(shots, 'forum-tags-filtered.png') })
    await p.getByRole('menuitem', { name: 'Clear' }).click()
    await expect.poll(() => p.locator('.forum-post').count()).toBe(3)
    await p.keyboard.press('Escape')
    await p.getByRole('menu').waitFor({ state: 'detached' })

    // A new post with tags, from the picker; the owner (Manage Threads) is offered the moderated one.
    await p.getByRole('button', { name: 'New post' }).click()
    const picker = p.getByRole('group', { name: 'Tags', exact: true })
    expect(await picker.locator('.forum-tag').allTextContents()).toEqual(['bug', 'feature', 'docs', 'staff pick'])
    await p.getByRole('textbox', { name: 'Post title' }).fill('Search misses old posts')
    await picker.getByRole('button', { name: 'bug' }).click()
    await p.getByRole('textbox', { name: 'First message' }).fill('Nothing older than a week')
    if (shots) await p.screenshot({ path: path.join(shots, 'forum-tags-new-post.png') })
    await p.getByRole('button', { name: 'Post', exact: true }).click()
    await p.locator('.message', { hasText: 'Nothing older than a week' }).waitFor()
    await p.goto(`${owner.origin}/#/c/${forum.id}`)
    expect(await card('Search misses old posts').locator('.forum-tag').allTextContents()).toEqual(['bug'])

    // The forum's settings: someone with Manage Channels adds a tag, and the filter row has it.
    await p.locator(`[data-nav="${forum.id}"]`).hover()
    await p.locator(`[data-nav="${forum.id}"] .row-gear`).click()
    const dialog = p.getByRole('dialog', { name: 'Channel settings' })
    await dialog.getByRole('textbox', { name: 'New tag name' }).fill('question')
    await dialog.getByRole('button', { name: 'Add tag' }).click()
    await dialog.locator('.forum-tag-row input[aria-label="Tag name"]').nth(4).waitFor()
    if (shots) await dialog.screenshot({ path: path.join(shots, 'forum-tags-settings.png') })
    await p.keyboard.press('Escape')
    await filter.getByRole('button', { name: 'question' }).waitFor()
    await expect.poll(() => forum.availableTags.map((tag) => tag.name)).toEqual(['bug', 'feature', 'docs', 'staff pick', 'question'])

    // On a phone, the same row and chips.
    const phone = await open(browser, owner, LOGIN, `${owner.origin}/#/c/${forum.id}`, { width: 390, height: 844 })
    await phone.locator('.forum-post', { hasText: 'Dark mode for the docs' }).waitFor()
    if (shots) await phone.screenshot({ path: path.join(shots, 'forum-tags-phone.png') })

    // Someone without Manage Threads is not offered the moderated tag.
    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'robin@example.test' })
    await t.hub.reload()
    const robin = new TestDevice(t.hub, { 'tailscale-user-login': 'robin@example.test' })
    await robin.pair(invite.code)
    const r = await open(browser, robin, 'robin@example.test', `${robin.origin}/#/c/${forum.id}`)
    await r.getByRole('button', { name: 'New post' }).click()
    expect(await r.getByRole('group', { name: 'Tags', exact: true }).locator('.forum-tag').allTextContents()).toEqual(['bug', 'feature', 'docs', 'question'])
  } finally { await browser.close(); await bot.destroy(); await t.cleanup() }
}, 90_000)
