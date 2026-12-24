// Layout at the breakpoints' edges in the built PWA, measured: a docked panel never crushes the
// chat just past 1100px, the header's actions stay reachable with the member list open, and on a
// large window popouts keep their own sizes and float over a layout that does not move, while
// docked columns and the settings dialog grow with the window in one line (no wide mode, no step).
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

// A docked column's one rule (15-side-panels.css): 380px up to 1920px, a straight line to 22% of the window, then that share.
const docked = (width: number) => Math.max(380, Math.min(380 + Math.max(0, width - 1920) * 0.285, width * 0.22))

test.skipIf(!ready)('on a large window popouts keep their own widths, and the split view grows without a step', async () => {
  const split: number[] = []
  for (const width of [1920, 2399, 2400, 2574, 3840]) {
    const p = await open(width, 1440)
    try {
      await thread(p, demo.kimaki.id)
      expect((await popout(p, 'Threads', '.threads-panel')).width, `Threads at ${width}`).toBe(556)
      await p.keyboard.press('Escape')
      expect((await popout(p, 'Pinned Messages', '.pins-panel')).width, `Pinned at ${width}`).toBe(422)
      await p.keyboard.press('Escape')
      expect((await popout(p, /^Inbox/, '.inbox-panel')).width, `Inbox at ${width}`).toBe(562)
      await p.keyboard.press('Escape')
      // The split view is a docked column: 560px until a docked column is wider than that, then as wide as one.
      await thread(p, demo.kimaki.id)
      await p.locator('.thread-card').first().click()
      await p.locator('.side-panel.split-panel .composer textarea').waitFor()
      split.push((await box(p, '.side-panel.split-panel')).width)
      expect(split.at(-1), `split at ${width}`).toBe(Math.round(Math.max(560, docked(width))))
    } finally {
      await p.context().close()
    }
  }
  // 1920, 2399, 2400, 2574, 3840: the same on both sides of the old breakpoint, then growing.
  expect(split).toEqual([560, 560, 560, 566, 845])
}, 150_000)

test.skipIf(!ready)('a docked column grows with the window in one line: no step at 2400px and no ceiling', async () => {
  const widths = [1440, 1920, 2200, 2399, 2400, 2574, 3200, 3840, 5120]
  const measured: number[] = []
  for (const width of widths) {
    const p = await open(width, 1300)
    try {
      await thread(p, demo.thread.id)
      expect(await p.locator('.wide-screen').count()).toBe(0)
      await p.getByRole('button', { name: /^Linked sessions/ }).first().click()
      await p.locator('.app > .side-panel').waitFor()
      const w = (await p.locator('.app > .side-panel').boundingBox())!.width
      expect(Math.abs(w - docked(width)), `docked at ${width}: ${w}`).toBeLessThan(0.5)
      measured.push(w)
    } finally {
      await p.context().close()
    }
  }
  // What it was at 1440 and 1920, and what the wide mode gave at 2574, 3200 and 3840.
  expect(measured.map(Math.round)).toEqual([380, 380, 460, 517, 517, 566, 704, 845, 1126])
  // One pixel of window never moves it by a pixel: the 148px jump at 2400px is gone.
  expect(measured[4]! - measured[3]!).toBeLessThan(1)
  for (let i = 2; i < measured.length; i++) expect(measured[i]!, `at ${widths[i]}`).toBeGreaterThanOrEqual(measured[i - 1]!)
}, 150_000)

test.skipIf(!ready)('on a large window a popout floats: the chat stays where it is', async () => {
  for (const width of [2560, 3440]) {
    // (The Workspace is a popover over the chat: workspace-popover.browser.test.ts.)
    const p = await open(width, 1440)
    try {
      await thread(p, demo.thread.id)
      const columns = async () => ({ chat: await box(p, '.app > .chat') })
      await p.locator('.app > .chat .composer textarea').waitFor()
      const before = await columns()
      for (const [trigger, panel] of [['Threads', '.threads-panel'], ['Pinned Messages', '.pins-panel'], [/^Inbox/, '.inbox-panel']] as const) {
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

test.skipIf(!ready)('with the member list open, Workspace and Linked sessions are on the toolbar or under More, never neither; Services is in neither (the user panel has it)', async () => {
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
      const shown = { workspace: await onToolbar(/^Workspace$/), links: await onToolbar(/^Linked sessions/) }
      expect(await onToolbar(/^Services/)).toBe(false)
      await header.getByRole('button', { name: 'More', exact: true }).click()
      await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
      const listed = async (name: RegExp) => (await p.getByRole('menuitem', { name }).count()) > 0
      const under = { workspace: await listed(/^Workspace( · needs you)?$/), links: await listed(/^Linked sessions/) }
      expect(await listed(/^Services/)).toBe(false)
      for (const key of ['workspace', 'links'] as const) expect(shown[key] !== under[key], `${key} at ${width}px with a ${side}px list: toolbar ${shown[key]}, More ${under[key]}`).toBe(true)
      // The header runs on over the member list, so it has the room: they stay on the toolbar.
      if (width > 1100 && side === 264) expect(shown).toEqual({ workspace: true, links: true })
      else expect(under).toEqual({ workspace: true, links: true })
    } finally {
      await p.context().close()
    }
  }
}, 90_000)

test.skipIf(!ready)('just past 1100px the split view docks only while the chat keeps 480px', async () => {
  const cases = [
    // window, channel list folded, then how each panel sits and what the chat keeps
    { width: 1101, folded: false, split: 'floats' },
    { width: 1180, folded: false, split: 'floats' },
    { width: 1280, folded: false, split: 'docked' },
    { width: 1366, folded: false, split: 'docked' },
    { width: 1440, folded: false, split: 'docked' },
    { width: 1101, folded: true, split: 'docked' },
    { width: 1280, folded: true, split: 'docked' },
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
      await thread(p, demo.kimaki.id)
      await p.locator('.thread-card').first().click()
      await p.locator('.side-panel.split-panel .composer textarea').waitFor()
      await sits('.side-panel.split-panel', c.split)
    } finally {
      await p.context().close()
    }
  }
}, 120_000)

test.skipIf(!ready)('on a large window server settings stay one centred group around one column, and the user dialog grows with the window without a jump or a ceiling', async () => {
  const settled = (p: Page) => p.locator('.settings-layer').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}))
  // A row, inside the column's padding: 696px up to a 1920px window, and never past where a name and its switch are one
  // line (1200px with the padding). How the column grows between: tests/settings-wide.browser.test.ts.
  const row = (width: number) => (width <= 1920 ? 700 : 1120)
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
      expect(await widest(p), `user settings at ${width}`).toBeLessThanOrEqual(row(width))
      return [Math.round(b.width), Math.round(b.height)] as const
    } finally {
      await p.context().close()
    }
  }
  // One rule (settings.css): 1400x912 up to 2400px, then 1.25px wider and 0.51px taller for each pixel of window.
  expect(await dialog(1440, 900)).toEqual([1360, 820])
  expect(await dialog(1920, 1080)).toEqual([1400, 912])
  expect(await dialog(2399, 1440)).toEqual([1400, 912])
  expect(await dialog(2400, 1440)).toEqual([1400, 912])
  expect(await dialog(2574, 1447)).toEqual([1618, 1001])
  expect(await dialog(3200, 1800)).toEqual([2400, 1320])
  // It used to stop at 2400x1320 from 3200px.
  expect(await dialog(3840, 2160)).toEqual([3200, 1646])

  for (const [width, column] of [[2400, 1002], [3840, 1200]] as const) {
    const p = await open(width, width === 3840 ? 2160 : 1440)
    try {
      await thread(p, demo.thread.id)
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      const at: number[] = []
      // A page with one group and a page with six: the nav stays where it is between them.
      for (const page of ['Overview', 'Permissions']) {
        await p.locator('.settings-nav-item', { hasText: page }).click()
        await p.getByRole('heading', { name: page, exact: true }).waitFor()
        await settled(p)
        const nav = await box(p, '.settings-nav')
        const close = await box(p, '.settings-tools')
        // As much room left of the nav as right of the close button (its 24px margin included).
        expect(Math.abs(nav.left - (width - close.right - 24)), `${page} at ${width}`).toBeLessThanOrEqual(1)
        // One column between the nav and the close button, never columns side by side.
        const content = await box(p, '.settings-content')
        expect(Math.round(content.width), `${page} at ${width}`).toBe(column)
        expect(await p.locator('.settings-content').evaluate((el) => getComputedStyle(el).columnCount)).toBe('auto')
        expect(await widest(p), `${page} at ${width}`).toBeLessThanOrEqual(row(width))
        at.push(nav.left)
      }
      expect(at[0]).toBe(at[1])
    } finally {
      await p.context().close()
    }
  }
}, 120_000)

test.skipIf(!ready)('the search panel keeps a results column about as wide as Discord\'s, growing slowly with a large window', async () => {
  // 380px up to 1920px, then 6.1% of each pixel past it: 420px at 2574px (what the wide mode gave), no step at 2400px.
  for (const [width, expected] of [[1600, 380], [1920, 380], [2399, 409], [2400, 409], [2574, 420], [3840, 497]] as const) {
    const p = await open(width, 1200)
    try {
      await thread(p, demo.kimaki.id)
      await p.keyboard.press('Control+f')
      await p.getByRole('textbox', { name: 'Search messages' }).waitFor()
      expect((await box(p, '.side-panel.search-panel')).width, `search at ${width}`).toBe(expected)
    } finally {
      await p.context().close()
    }
  }
}, 90_000)
