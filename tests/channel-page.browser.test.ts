// A channel's own page, as Discord's on a phone and an iPad: a tap on its name in the header opens
// it (Back; Search, Notifications, Edit and More; what the channel is; its topic; tabs). The tabs
// are Discord's: Members, Media, Pins, Threads, Links, Files; Members, Pins and Threads are the
// panels themselves, shown under the page's head, and Members opens with Invite Members and crowns
// the server's owner. One page for both: full screen on a phone and on a touch tablet. A
// computer's header keeps its own buttons.

import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Live deal board' })
  await t.send('First note.')
  thread = t.id
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  await f.demo.kimaki.send({ content: 'The harbour at dawn', files: [new AttachmentBuilder(png, { name: 'harbour.png' })] })
  await f.demo.kimaki.send('The flamingo docs: https://example.com/flamingo')
  await f.demo.kimaki.send({ content: 'release notes', files: [new AttachmentBuilder(Buffer.from('notes'), { name: 'release-notes.pdf' })] })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const box = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } })

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

for (const [name, size] of [['a phone', { width: 440, height: 956 }], ['an iPad', { width: 1376, height: 1032 }]] as const) {
  inBoth(`${name}: a tap on the channel's name opens its page, with Members, Pins and Threads as tabs`, async (app) => {
    const p = await f.page(size, {}, { touch: true, ...app })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    const page = p.locator('.app > .channel-panel')
    await page.waitFor()
    await p.waitForTimeout(600)
    // The whole screen, on both.
    expect(await box(p, '.app > .channel-panel')).toEqual({ left: 0, top: 0, width: size.width, height: size.height })
    // Its head: Back first, then Search, Notifications, Edit and More; no close at its end.
    expect(await page.locator('.panel-head button').evaluateAll((all) => all.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getAttribute('aria-label')))).toEqual(['Close panel', 'Search', 'Notifications', 'Edit channel', 'More options'])
    // What it is.
    expect(await page.locator('.channel-page-name').innerText()).toBe('kimaki')
    expect(await page.locator('.channel-page-kind').innerText()).toBe('Text Channel')
    expect(await page.locator('.channel-page-topic').innerText()).toContain('~/code/kimaki')
    // Its tabs, Discord's six, Members first: the member list itself, opening with Invite Members
    // (it goes to Settings, Members), then Discord's "Online — N", the server's owner crowned.
    expect(await page.getByRole('tab').allInnerTexts()).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    expect(await page.getByRole('tab', { name: 'Members' }).getAttribute('aria-selected')).toBe('true')
    await page.locator('.member').first().waitFor()
    expect(await page.locator('.panel-body > *').first().innerText()).toBe('Invite Members')
    expect(await page.locator('.panel-section').first().innerText()).toMatch(/^Online —\s+\d+$/)
    expect(await page.locator('.member .owner-crown').count()).toBe(1)
    // As Discord's there: the Invite row and each member's row are 56pt, the members of a group in
    // one card 16pt from the page's sides with 12pt corners, the picture 12pt into it.
    const rows = await page.locator('.invite-row, .member-card, .member-card > .member').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return { kind: el.className.split(' ')[0], left: Math.round(r.left), right: Math.round(innerWidth - r.right), height: Math.round(r.height), radius: getComputedStyle(el).borderTopLeftRadius } }))
    expect(rows.filter((r) => r.kind === 'invite-row').map((r) => [r.left, r.right, r.height, r.radius])).toEqual([[16, 16, 56, '12px']])
    expect(rows.filter((r) => r.kind === 'member-card').every((r) => r.left === 16 && r.right === 16 && r.radius === '12px')).toBe(true)
    expect(rows.filter((r) => r.kind === 'member').every((r) => r.height === 56)).toBe(true)
    expect(await page.locator('.member-card > .member').count()).toBe(await page.locator('.member').count())
    const face = await page.locator('.member-card .avatar').first().evaluate((el) => Math.round(el.getBoundingClientRect().left))
    expect(face).toBe(28)
    expect(await page.locator('.member', { has: p.locator('.owner-crown') }).getByRole('img', { name: 'Server Owner' }).count()).toBe(1)
    // Media, Links and Files: what this channel holds, as Search's tabs of those names list it.
    await page.getByRole('tab', { name: 'Media' }).tap()
    await expect.poll(() => page.locator('.search-media-tile').count()).toBe(1)
    // A tile is a copy about its own size from the hub, not the original (asked once the tile knows its size).
    await expect.poll(() => page.locator('.search-media-tile img').getAttribute('src')).toMatch(/^\/attachments\/.*[?&]width=\d+$/)
    await page.getByRole('tab', { name: 'Links' }).tap()
    await page.locator('.find-row', { hasText: 'https://example.com/flamingo' }).waitFor()
    await page.getByRole('tab', { name: 'Files' }).tap()
    await page.locator('.find-row', { hasText: 'release-notes.pdf' }).waitFor()
    expect(await page.locator('.find-row', { hasText: 'harbour.png' }).count()).toBe(0)
    await page.getByRole('tab', { name: 'Members' }).tap()
    // The panels bring no second frame or head of their own.
    expect(await p.locator('.side-panel').count()).toBe(1)
    expect(await page.locator('.panel-head').count()).toBe(1)
    await page.getByRole('tab', { name: 'Pins' }).tap()
    await page.getByText('No pinned messages').waitFor()
    await page.getByRole('tab', { name: 'Threads' }).tap()
    await page.locator('.thread-group', { hasText: 'Live deal board' }).waitFor()
    // A thread chosen there opens, and the page goes with the chat it was about.
    await page.locator('.thread-group').getByText('Live deal board').tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${thread}`)
    await expect.poll(() => p.locator('.channel-panel').count()).toBe(0)
    // A thread's page: "Thread in #channel", and no Threads tab.
    await p.locator('.chat-header .chat-title').waitFor()
    await p.waitForTimeout(800)
    await p.locator('.chat-header .chat-title').tap()
    await page.waitFor()
    expect(await page.locator('.channel-page-name').innerText()).toBe('Live deal board')
    expect(await page.locator('.channel-page-kind').innerText()).toBe('Thread in #kimaki')
    expect(await page.getByRole('tab').allInnerTexts()).toEqual(['Members', 'Media', 'Pins', 'Links', 'Files'])
    // A thread's members: no Invite Members row and no crown, as Discord's.
    await page.locator('.member').first().waitFor()
    expect(await page.locator('.invite-row').count()).toBe(0)
    expect(await page.locator('.owner-crown').count()).toBe(0)
    // More: the page goes and the chat's options open (Workspace, Linked sessions and the rest).
    await page.getByRole('button', { name: 'More options' }).tap()
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    expect(await p.locator('.channel-panel').count()).toBe(0)
    for (const item of ['Workspace', 'Linked sessions']) expect(await sheet.getByRole('menuitem', { name: item }).count(), item).toBe(1)
    await p.keyboard.press('Escape')
    // Back leaves the page for the chat.
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    await p.locator('.chat-header .chat-title').tap()
    await page.waitFor()
    await p.waitForTimeout(500)
    await page.getByRole('button', { name: 'Close panel' }).tap()
    await expect.poll(() => p.locator('.channel-panel').count()).toBe(0)
    await p.context().close()
  }, 90_000)
}

test.skipIf(!behaviour)('a computer: the name in the header opens no page, and the panels are as they were', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .chat-title').click()
  await p.waitForTimeout(400)
  expect(await p.locator('.channel-panel').count()).toBe(0)
  await p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click()
  await p.locator('.side-panel.members-panel .member').first().waitFor()
  // The member column: the owner crowned, and no Invite Members row (that is the page's).
  expect(await p.locator('.members-panel .owner-crown').count()).toBe(1)
  expect(await p.locator('.members-panel .invite-row').count()).toBe(0)
  expect(await p.locator('.members-panel .member-card').count()).toBe(0)
  await p.context().close()
}, 60_000)

// FOLD_SHOTS takes the page on a phone and an iPad in both themes: Members, then each of Media,
// Links and Files that the build has.
for (const theme of ['vocorum', 'dark'] as const)
  for (const [device, size] of [['phone', { width: 440, height: 956 }], ['ipad', { width: 1376, height: 1032 }]] as const)
    test.skipIf(!stills)(`stills: the channel page, ${device}, ${theme} theme`, async () => {
      const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').tap()
      const page = p.locator('.app > .channel-panel')
      await page.locator('.member').first().waitFor()
      await still(p, `channel-members-${device}-${theme}`)
      for (const tab of ['Media', 'Links', 'Files']) {
        if (!(await page.getByRole('tab', { name: tab }).count())) continue
        await page.getByRole('tab', { name: tab }).tap()
        await page.locator('.search-media-tile, .find-row').first().waitFor()
        await still(p, `channel-${tab.toLowerCase()}-${device}-${theme}`)
      }
      await p.context().close()
    }, 90_000)
