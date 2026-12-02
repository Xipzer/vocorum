// Opening a chat, as in Discord: the newest message sits just above the message box, a short
// history stacks up from there, and enough history is loaded to fill the window at its real
// height (a 4K screen too), before any "Load earlier messages" shows. Coming back to a chat
// the reader had scrolled up in puts them back where they were.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let owner: Awaited<ReturnType<typeof pairedDevice>>

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'fill')
  fs.mkdirSync(shots, { recursive: true })
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

const TV = { width: 3840, height: 2160 }
const LAPTOP = { width: 1440, height: 900 }
const PNG = fs.readFileSync(path.resolve(import.meta.dirname, '../apps/desktop/src-tauri/icons/128x128@2x.png'))

async function open(viewport: { width: number; height: number }, channelId: string, route?: (page: Page) => Promise<unknown>) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  await route?.(page)
  await visit(page, `${owner.origin}/#/c/${channelId}`)
  return { ctx, page, list: page.locator('.chat-history') }
}

// Where the newest row ends, against the bottom of the list (the message box is under it); and whether the list overflows.
const where = (page: Page) => page.evaluate(() => {
  const list = document.querySelector<HTMLElement>('.chat-history')!
  const rows = [...list.querySelectorAll<HTMLElement>(':scope > div:first-child > *')]
  const last = rows.at(-1)!.getBoundingClientRect()
  const box = list.getBoundingClientRect()
  return { gap: Math.round(box.bottom - last.bottom), overflow: list.scrollHeight - list.clientHeight, pane: list.clientHeight, fromEnd: list.scrollHeight - list.clientHeight - list.scrollTop }
})

// Every frame from the first message on screen, until the list is still for half a second.
async function frames(page: Page) {
  return page.evaluate(() => new Promise<{ gap: number; overflow: number; edge: boolean }[]>(resolve => {
    const out: { gap: number; overflow: number; edge: boolean }[] = []
    let still = 0, last = ''
    const tick = () => {
      const list = document.querySelector<HTMLElement>('.chat-history')
      const rows = list ? [...list.querySelectorAll<HTMLElement>(':scope > div:first-child > *')] : []
      if (list && list.querySelector('[id^="m-"]')) {
        const f = { gap: Math.round(list.getBoundingClientRect().bottom - rows.at(-1)!.getBoundingClientRect().bottom), overflow: list.scrollHeight - list.clientHeight, edge: Boolean(list.querySelector('.history-edge')) }
        const key = JSON.stringify(f) + list.querySelectorAll('[id^="m-"]').length
        still = key === last ? still + 1 : 0
        last = key
        out.push(f)
        if (still > 30 && !list.querySelector('.history-skeleton')) return resolve(out)
      }
      if (out.length < 3000) requestAnimationFrame(tick)
      else resolve(out)
    }
    requestAnimationFrame(tick)
  }))
}

// The bottom gap with the list at rest: its own padding, and the status line's room when that shows.
const SNUG = 40

test.skipIf(!ready)('a short chat stacks from the bottom: its newest message sits on the message box', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Twelve lines' })
  for (let i = 0; i < 12; i++) await th.send(`short ${i}`)
  for (const viewport of [TV, LAPTOP]) {
    const { ctx, page } = await open(viewport, th.id)
    try {
      await page.locator('.channel-start').waitFor()
      await page.waitForTimeout(300)
      const at = await where(page)
      expect(at.overflow).toBe(0)
      expect(at.gap).toBeGreaterThanOrEqual(0)
      expect(at.gap).toBeLessThanOrEqual(SNUG)
      // The start of the thread is above its first message, the empty room above that.
      const start = await page.locator('.channel-start').boundingBox()
      const top = await page.locator('.chat-history').boundingBox()
      expect(start!.y - top!.y).toBeGreaterThan(viewport.height / 5)
      await page.screenshot({ path: path.join(shots, `fill-short-${viewport.width}.png`) })
    } finally { await ctx.close() }
  }
}, 120_000)

test.skipIf(!ready)('a long agent chat fills the window at its height on opening, with no empty band and no "Load earlier messages" meanwhile', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Three hundred steps' })
  // An agent thread: most messages fold into "N steps", so one page is a few rows.
  for (let i = 0; i < 300; i++) {
    if (i % 10 === 9) await th.send(Array.from({ length: 6 }, (_, j) => `Relay ${i}.${j}: ${'a long relay line that wraps across the width of the chat, '.repeat(j % 3 + 1)}`).join('\n'))
    else await th.send(`-# ┣ shell _step ${i}_`)
  }
  for (const viewport of [TV, LAPTOP]) {
    const { ctx, page } = await open(viewport, th.id)
    try {
      await page.locator('.chat-history [id^="m-"]').first().waitFor()
      const seen = await frames(page)
      // From the first frame with messages, the newest sits on the box: never an empty band under it.
      for (const f of seen) expect(f.gap).toBeLessThanOrEqual(SNUG)
      // "Load earlier messages" does not show while the window is still being filled.
      const firstOverflow = seen.findIndex(f => f.overflow > 0)
      expect(seen.slice(0, firstOverflow < 0 ? seen.length : firstOverflow).some(f => f.edge)).toBe(false)
      const at = await where(page)
      // Half a pane more than the pane holds, so the reader has history to scroll into at once.
      expect(at.overflow).toBeGreaterThanOrEqual(at.pane / 2)
      expect(at.fromEnd).toBeLessThanOrEqual(1)
      await expect.poll(() => page.locator('.history-edge').count()).toBe(1)
      await page.screenshot({ path: path.join(shots, `fill-long-${viewport.width}.png`) })
    } finally { await ctx.close() }
  }
}, 240_000)

test.skipIf(!ready)('images that load late leave no gap under the newest message', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Late images' })
  for (let i = 0; i < 30; i++) {
    if (i % 5 === 0) await th.send({ content: `picture ${i}`, files: [{ name: `p${i}.png`, attachment: PNG }] })
    else await th.send(`-# ┣ shell _step ${i}_`)
  }
  await th.send('The newest line')
  let release = () => {}
  const held = new Promise<void>(r => { release = r })
  const { ctx, page } = await open(TV, th.id, (p) => p.route(/\.png/, async route => { await held; await route.continue() }))
  try {
    await page.locator('.chat-history [id^="m-"]').first().waitFor()
    await page.waitForTimeout(300)
    expect((await where(page)).gap).toBeLessThanOrEqual(SNUG)
    release()
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.chat-history img')].filter(i => i.src.includes('.png')).every(i => i.complete && i.naturalWidth > 0))).toBe(true)
    await page.waitForTimeout(300)
    const at = await where(page)
    expect(at.gap).toBeLessThanOrEqual(SNUG)
    expect(at.fromEnd).toBeLessThanOrEqual(1)
  } finally { await ctx.close() }
}, 120_000)

test.skipIf(!ready)('back in a chat they had scrolled up in, the reader is where they left it; from the bottom, at the bottom', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Come back to me' })
  const sent = []
  for (let i = 0; i < 150; i++) sent.push(await th.send(`place ${i}\nA second line for place ${i}.`))
  const other = await demo.kimaki.threads.create({ name: 'Somewhere else' })
  await other.send('elsewhere')
  const { ctx, page, list } = await open(LAPTOP, th.id)
  try {
    await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await page.waitForTimeout(300)
    const box = (await list.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(60) }
    await page.waitForTimeout(500)
    const top = () => list.evaluate(el => {
      const view = el.getBoundingClientRect().top
      const row = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].find(n => n.getBoundingClientRect().top >= view)!
      return { id: row.id, y: Math.round(row.getBoundingClientRect().top - view) }
    })
    const left = await top()
    expect((await where(page)).fromEnd).toBeGreaterThan(500)
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, other.id)
    await page.locator('.chat-history').getByText('elsewhere').waitFor()
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
    await page.locator(`#${left.id}`).waitFor()
    await page.waitForTimeout(300)
    expect(await top()).toEqual(left)
    // To the bottom, away and back: at the bottom.
    await page.keyboard.press('End')
    await list.focus()
    await page.keyboard.press('End')
    await expect.poll(async () => (await where(page)).fromEnd).toBeLessThanOrEqual(1)
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, other.id)
    await page.locator('.chat-history').getByText('elsewhere').waitFor()
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
    await page.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await page.waitForTimeout(300)
    expect((await where(page)).fromEnd).toBeLessThanOrEqual(1)
  } finally { await ctx.close() }
}, 120_000)
