// Layout at the breakpoints' edges in the built PWA, measured: a docked panel never crushes the
// chat just past 1100px, the header's actions stay reachable with the member list open, and from
// 2400px popouts keep their own sizes and float over a layout that does not move.
// Needs `pnpm build:web` and a Playwright Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath) && fs.existsSync(path.join(webDir, 'index.html'))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let cookie: string

const open = async (width: number, height: number, storage: Record<string, string> = {}) => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const i = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await ctx.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v) }, storage)
  const p = await ctx.newPage()
  p.setDefaultTimeout(8000)
  return p
}
const box = async (p: Page, selector: string) => {
  const b = (await p.locator(selector).boundingBox())!
  return { left: Math.round(b.x), right: Math.round(b.x + b.width), width: Math.round(b.width) }
}
const thread = async (p: Page, id: string) => {
  await visit(p, `${origin}/#/c/${id}`)
  await p.locator('.app > .chat .composer textarea').waitFor()
}
const popout = async (p: Page, trigger: string | RegExp, panel: string) => {
  await p.getByRole('button', { name: trigger, exact: true }).first().click()
  await p.locator(`${panel}.popout`).waitFor()
  return box(p, `${panel}.popout`)
}
const look = async (p: Page) => {
  await thread(p, demo.thread.id)
  await p.locator('.chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
  await p.locator('.side-panel.workspace .ws-row', { hasText: 'notes.txt' }).click()
  await p.locator('.side-panel.workspace.look').waitFor()
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  origin = `http://localhost:${hub.port}`
  cookie = (await pairedDevice(hub, 'Edge desk')).cookie!
  await demo.thread.send({ content: 'Notes from the run', files: [{ name: 'notes.txt', attachment: Buffer.from('plain file') }] })
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('from 2400px popouts and an output at full size keep their own widths', async () => {
  for (const width of [2399, 2560]) {
    const p = await open(width, 1440)
    try {
      await thread(p, demo.kimaki.id)
      expect((await popout(p, 'Threads', '.threads-panel')).width, `Threads at ${width}`).toBe(556)
      await p.keyboard.press('Escape')
      expect((await popout(p, 'Pinned messages', '.pins-panel')).width, `Pinned at ${width}`).toBe(422)
      await p.keyboard.press('Escape')
      expect((await popout(p, /^Inbox/, '.inbox-panel')).width, `Inbox at ${width}`).toBe(562)
      await p.keyboard.press('Escape')
      await look(p)
      expect((await box(p, '.side-panel.workspace.look')).width, `Look at ${width}`).toBe(900)
      // The split view is a docked column: it grows with a wide screen and never narrows at 2400px.
      await thread(p, demo.kimaki.id)
      await p.locator('.thread-card').first().click()
      await p.locator('.side-panel.split-panel .composer textarea').waitFor()
      expect((await box(p, '.side-panel.split-panel')).width, `split at ${width}`).toBe(width < 2400 ? 560 : Math.round(width * 0.22))
    } finally {
      await p.context().close()
    }
  }
}, 90_000)

test.skipIf(!ready)('from 2400px a popout floats: the Activity column, an open Workspace and the chat stay where they are', async () => {
  for (const width of [2560, 3440]) {
    // The Activity column opened from its button, and from 3200px the Workspace column beside a
    // session, chosen in Settings.
    const p = await open(width, 1440, { wideWorkspace: 'on', activityColumn: 'on' })
    try {
      await thread(p, demo.thread.id)
      const columns = async () => ({
        chat: await box(p, '.app > .chat'),
        activity: await box(p, '.activity-pane'),
        // From 3200px a session's Workspace stands beside the Activity column until closed.
        workspace: width >= 3200 ? await box(p, '.side-panel.workspace') : null,
      })
      await p.getByRole('complementary', { name: 'Activity' }).waitFor()
      if (width >= 3200) await p.getByRole('complementary', { name: 'Workspace' }).waitFor()
      const before = await columns()
      expect(before.activity.width).toBe(Math.round(width * 0.22))
      for (const [trigger, panel] of [['Threads', '.threads-panel'], ['Pinned messages', '.pins-panel'], [/^Inbox/, '.inbox-panel']] as const) {
        const at = await box(p, `.chat-header [aria-label='Threads']`)
        const pop = await popout(p, trigger, panel)
        expect(await columns(), `${panel} at ${width}`).toEqual(before)
        // It hangs from where its trigger was when it was pressed.
        expect(await box(p, `.chat-header [aria-label='Threads']`)).toEqual(at)
        if (panel !== '.inbox-panel') expect(pop.right).toBeLessThanOrEqual(before.chat.right)
        await p.keyboard.press('Escape')
        await p.locator(`${panel}.popout`).waitFor({ state: 'detached' })
        expect(await columns()).toEqual(before)
      }
    } finally {
      await p.context().close()
    }
  }
}, 90_000)

test.skipIf(!ready)('with the member list open, Workspace, Linked sessions and Services are on the toolbar or under More, never neither', async () => {
  // The last case folds them: a wide channel list leaves the header itself too narrow.
  for (const [width, side] of [[1101, 264], [1200, 264], [1240, 264], [1101, 480], [900, 264]] as const) {
    const p = await open(width, 800, { 'column:side': JSON.stringify({ width: side, collapsed: false }) })
    try {
      await thread(p, demo.thread.id)
      const header = p.locator('.app > .chat > .chat-header')
      await header.getByRole('button', { name: 'Members', exact: true }).click()
      await p.locator('.members-panel').waitFor()
      // Up to 1100px the member list floats over the chat's right side, toolbar included.
      if (width <= 1100) await p.locator('.members-panel').getByRole('button', { name: 'Close', exact: true }).click()
      const onToolbar = async (name: RegExp) => (await header.getByRole('button', { name }).filter({ visible: true }).count()) > 0
      const shown = { workspace: await onToolbar(/^Workspace$/), links: await onToolbar(/^Linked sessions/), services: await onToolbar(/^Services/) }
      await header.getByRole('button', { name: 'More', exact: true }).click()
      await p.getByRole('menuitem', { name: 'Copy link' }).waitFor()
      const listed = async (name: RegExp) => (await p.getByRole('menuitem', { name }).count()) > 0
      const under = { workspace: await listed(/^Workspace( · needs you)?$/), links: await listed(/^Linked sessions/), services: await listed(/^Services/) }
      for (const key of ['workspace', 'links', 'services'] as const) expect(shown[key] !== under[key], `${key} at ${width}px with a ${side}px list: toolbar ${shown[key]}, More ${under[key]}`).toBe(true)
      // The header runs on over the member list, so it has the room: they stay on the toolbar.
      if (width > 1100 && side === 264) expect(shown).toEqual({ workspace: true, links: true, services: true })
      else expect(under).toEqual({ workspace: true, links: true, services: true })
    } finally {
      await p.context().close()
    }
  }
}, 90_000)

test.skipIf(!ready)('just past 1100px an output at full size and the split view dock only while the chat keeps 480px', async () => {
  const cases = [
    // window, channel list folded, then how each panel sits and what the chat keeps
    { width: 1101, folded: false, look: 'floats', split: 'floats' },
    { width: 1180, folded: false, look: 'floats', split: 'floats' },
    { width: 1280, folded: false, look: 'floats', split: 'docked' },
    { width: 1366, folded: false, look: 'floats', split: 'docked' },
    { width: 1440, folded: false, look: 'docked', split: 'docked' },
    { width: 1101, folded: true, look: 'floats', split: 'docked' },
    { width: 1280, folded: true, look: 'docked', split: 'docked' },
  ] as const
  for (const c of cases) {
    const p = await open(c.width, 800, { 'column:side': JSON.stringify({ width: 264, collapsed: c.folded }) })
    try {
      const rail = c.folded ? 72 : 336
      const sits = async (panel: string, how: 'floats' | 'docked') => {
        const at = `${panel} at ${c.width}px, list ${c.folded ? 'folded' : 'open'}`
        const chat = await box(p, '.app > .chat')
        const side = await box(p, panel)
        expect(chat.width, at).toBeGreaterThanOrEqual(480)
        expect(side.right, at).toBe(c.width)
        if (how === 'docked') expect(side.left, at).toBe(chat.right)
        // Floating, it lies over the chat, which keeps the whole window beside the lists.
        else expect([chat.width, side.left < chat.right], at).toEqual([c.width - rail, true])
        expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), at).toBe(0)
      }
      await look(p)
      await sits('.side-panel.workspace.look', c.look)
      await thread(p, demo.kimaki.id)
      await p.locator('.thread-card').first().click()
      await p.locator('.side-panel.split-panel .composer textarea').waitFor()
      await sits('.side-panel.split-panel', c.split)
    } finally {
      await p.context().close()
    }
  }
}, 120_000)

test.skipIf(!ready)('from 2400px server settings stay one centred group, and the user dialog grows with the window without a jump', async () => {
  const settled = (p: Page) => p.locator('.settings-layer').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}))
  // A group is a column: never wider than a reading measure, however wide the screen.
  const widest = (p: Page) => p.locator('.settings-content > :not(.settings-title)').evaluateAll((els) => Math.max(...els.map((el) => Math.round(el.getBoundingClientRect().width))))
  const dialog = async (width: number, height: number) => {
    const p = await open(width, height)
    try {
      await thread(p, demo.thread.id)
      await p.getByRole('button', { name: 'Settings', exact: true }).click()
      await p.getByRole('button', { name: 'User settings' }).click()
      await p.locator('.settings-layer.dialog .settings-group').first().waitFor()
      await settled(p)
      const b = (await p.locator('.settings-layer.dialog').boundingBox())!
      expect(await widest(p), `user settings at ${width}`).toBeLessThanOrEqual(700)
      return [Math.round(b.width), Math.round(b.height)] as const
    } finally {
      await p.context().close()
    }
  }
  expect(await dialog(2399, 1440)).toEqual([1400, 912])
  expect(await dialog(2400, 1440)).toEqual([1400, 912])
  const [w, h] = await dialog(2560, 1440)
  expect(w).toBeGreaterThan(1400)
  expect(w).toBeLessThan(2400)
  expect(h).toBeGreaterThan(912)
  expect(await dialog(3840, 2160)).toEqual([2400, 1320])

  for (const width of [2400, 3840]) {
    const p = await open(width, width === 3840 ? 2160 : 1440)
    try {
      await thread(p, demo.thread.id)
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server settings' }).click()
      const at: number[] = []
      // A page with one group and a page with six: the nav stays where it is between them.
      for (const page of ['Overview', 'Permissions']) {
        await p.locator('.settings-nav-item', { hasText: page }).click()
        await p.getByRole('heading', { name: page === 'Overview' ? 'Server overview' : page, exact: true }).waitFor()
        await settled(p)
        const nav = await box(p, '.settings-nav')
        const close = await box(p, '.settings-tools')
        // As much room left of the nav as right of the close button (its 24px margin included).
        expect(Math.abs(nav.left - (width - close.right - 24)), `${page} at ${width}`).toBeLessThanOrEqual(1)
        expect(nav.left, `${page} at ${width}`).toBeLessThan(width * 0.2)
        expect(await widest(p), `${page} at ${width}`).toBeLessThanOrEqual(700)
        at.push(nav.left)
      }
      expect(at[0]).toBe(at[1])
    } finally {
      await p.context().close()
    }
  }
}, 120_000)

test.skipIf(!ready)('the search panel keeps a results column about as wide as Discord\'s at every desktop width', async () => {
  for (const [width, expected] of [[1600, 380], [2560, 420], [3840, 420]] as const) {
    const p = await open(width, 1200)
    try {
      await thread(p, demo.kimaki.id)
      await p.keyboard.press('Control+f')
      await p.getByPlaceholder('Search messages').waitFor()
      expect((await box(p, '.side-panel:has([placeholder="Search messages"])')).width, `search at ${width}`).toBe(expected)
    } finally {
      await p.context().close()
    }
  }
}, 90_000)
