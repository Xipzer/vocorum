// A phone: one touch is one gesture (web/src/gesture.ts), and a layer that is open owns every
// touch (web/src/layers.ts). Each case here is one Xipz saw on his iPhone: a finger held a little
// too long on its way into a swipe opened the message's sheet, selected its words and started the
// navigation, all at once; and with a sheet open, what was behind it was still scrolled, swiped,
// selected and pressed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let thread: Awaited<ReturnType<typeof demo.kimaki.threads.create>>

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open' })
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  thread = await demo.kimaki.threads.create({ name: 'One gesture' })
  for (let i = 0; i < 30; i++) await thread.send(`Paragraph ${i} of what the agent wrote, long enough to wrap onto a second line on a phone and to be worth selecting.`)
  browser = await chromium.launch({ executablePath })
  origin = `http://localhost:${hub.port}`
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function phone() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion: 'no-preference' })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${thread.id}`)
  await page.locator('.messages .message', { hasText: 'Paragraph 29' }).waitFor()
  await page.waitForTimeout(600)
  return { page, cdp: await context.newCDPSession(page) }
}
const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
// The finger goes from one point to another in steps, as a real one does.
async function move(page: Page, cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, steps = 12, ms = 16) {
  for (let i = 1; i <= steps; i++) {
    await touch(cdp, 'touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps })
    await page.waitForTimeout(ms)
  }
}
// Where things are: the chat's place on the screen, how far its messages are scrolled, what is selected, what is open.
const state = (page: Page) => page.evaluate(() => ({
  chatX: Math.round(document.querySelector('.app > .chat')!.getBoundingClientRect().x),
  scrolled: Math.round(document.querySelector('.messages')!.scrollTop),
  selected: getSelection()?.toString() ?? '',
  sheets: document.querySelectorAll('.sheet-layer').length,
  list: Boolean(document.querySelector('.sidebar.open')),
  hash: location.hash,
}))
// The middle of a message's words, well inside the screen.
async function words(page: Page, text: string) {
  const b = (await page.locator('.messages .message .markdown', { hasText: text }).boundingBox())!
  return { x: Math.round(b.x + Math.min(b.width, 300) / 2), y: Math.round(b.y + b.height / 2) }
}

test.skipIf(!ready)('a finger held on a message until its sheet opens, then moved: the sheet is all that happens', async () => {
  const { page, cdp } = await phone()
  const before = await state(page)
  const at = await words(page, 'Paragraph 27')
  await touch(cdp, 'touchStart', at)
  await page.locator('.sheet-layer.phone .sheet').waitFor()
  // On to the right, the swipe back to the list: the chat stays where it is.
  await move(page, cdp, at, { x: at.x + 220, y: at.y })
  let now = await state(page)
  expect(now.chatX, 'the chat does not follow the finger').toBe(before.chatX)
  expect(now.selected, 'nothing is selected').toBe('')
  // And up, the scroll: the messages stay where they are.
  await move(page, cdp, { x: at.x + 220, y: at.y }, { x: at.x + 220, y: at.y - 260 })
  await touch(cdp, 'touchEnd')
  await page.waitForTimeout(700)
  now = await state(page)
  expect(now.scrolled, 'the messages did not scroll').toBe(before.scrolled)
  expect(now.chatX).toBe(before.chatX)
  expect(now.list, 'no navigation').toBe(false)
  expect(now.hash).toBe(before.hash)
  expect(now.selected).toBe('')
  expect(now.sheets, 'the sheet is open, and only one').toBe(1)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a flick that is then held: the swipe has the touch, so no sheet opens and nothing is selected', async () => {
  const { page, cdp } = await phone()
  const at = await words(page, 'Paragraph 27')
  const from = { x: 40, y: at.y }
  await touch(cdp, 'touchStart', from)
  await move(page, cdp, from, { x: 120, y: at.y }, 4, 16)
  // Held there for longer than a long press takes.
  await page.waitForTimeout(900)
  const now = await state(page)
  expect(now.sheets, 'no sheet').toBe(0)
  expect(now.selected, 'nothing is selected').toBe('')
  expect(now.chatX, 'the chat follows the finger').toBeGreaterThan(40)
  await touch(cdp, 'touchEnd')
  await page.waitForTimeout(700)
  expect((await state(page)).sheets).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('where a long press opens something, its words are not selectable; what is typed still is', async () => {
  const { page, cdp } = await phone()
  const select = await page.evaluate(() => {
    const of = (s: string) => { const el = document.querySelector(s); return el ? getComputedStyle(el).userSelect : 'missing' }
    return { pressed: document.querySelector('.message')!.hasAttribute('data-press'), words: of('.message[data-press] .markdown'), box: of('.composer textarea') }
  })
  expect(select).toEqual({ pressed: true, words: 'none', box: 'text' })
  // Held on the words themselves: the sheet, and no selection under it.
  const at = await words(page, 'Paragraph 28')
  await touch(cdp, 'touchStart', at)
  await page.locator('.sheet-layer.phone .sheet').waitFor()
  await page.waitForTimeout(300)
  await touch(cdp, 'touchEnd')
  await page.waitForTimeout(500)
  const now = await state(page)
  expect(now.selected).toBe('')
  expect(now.sheets).toBe(1)
  // The words are still to be had: Copy Text is in the sheet.
  await expect.poll(() => page.locator('.sheet-layer.phone .sheet-item', { hasText: 'Copy Text' }).count()).toBe(1)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('with a sheet open, the app behind it takes no touch: no press, no scroll, no swipe, no long press, no selection', async () => {
  const { page, cdp } = await phone()
  const at = await words(page, 'Paragraph 27')
  await touch(cdp, 'touchStart', at)
  await page.locator('.sheet-layer.phone .sheet').waitFor()
  await page.waitForTimeout(100)
  await touch(cdp, 'touchEnd')
  await page.waitForTimeout(500)
  const before = await state(page)
  // A layer with a hole in it, as one built carelessly later would have: every touch now lands on
  // the app behind. The layer stack refuses them there, whatever the layer is.
  const hole = await page.addStyleTag({ content: '.sheet-layer, .sheet-layer * { pointer-events: none !important }' })
  const menu = (await page.getByRole('button', { name: 'Channels' }).boundingBox())!
  expect(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest('#root')), [menu.x + menu.width / 2, menu.y + menu.height / 2]), 'the touch does land behind').toBe(true)
  // A tap on the header's button behind: the list does not open.
  await page.touchscreen.tap(menu.x + menu.width / 2, menu.y + menu.height / 2)
  await page.waitForTimeout(500)
  expect((await state(page)).list, 'a button behind is not pressed').toBe(false)
  // A scroll of the messages behind.
  const top = await words(page, 'Paragraph 22')
  await touch(cdp, 'touchStart', top)
  await move(page, cdp, top, { x: top.x, y: top.y + 200 })
  await touch(cdp, 'touchEnd')
  await page.waitForTimeout(400)
  expect((await state(page)).scrolled, 'the messages behind do not scroll').toBe(before.scrolled)
  // A swipe back behind.
  await touch(cdp, 'touchStart', { x: 30, y: top.y })
  await move(page, cdp, { x: 30, y: top.y }, { x: 260, y: top.y })
  expect((await state(page)).chatX, 'the chat behind does not follow the finger').toBe(before.chatX)
  await touch(cdp, 'touchEnd')
  await page.waitForTimeout(600)
  // A long press on a message behind: no second sheet, and nothing selected.
  await touch(cdp, 'touchStart', top)
  await page.waitForTimeout(900)
  await touch(cdp, 'touchEnd')
  await page.waitForTimeout(400)
  let now = await state(page)
  expect(now.sheets, 'no second sheet').toBe(1)
  expect(now.selected).toBe('')
  expect(now.list).toBe(false)
  expect(now.hash).toBe(before.hash)
  // The sheet gone, the app is the finger's again.
  await page.evaluate((el) => (el as Element).remove(), hole)
  await page.touchscreen.tap(195, 60)
  await expect.poll(() => page.locator('.sheet-layer').count()).toBe(0)
  await page.waitForTimeout(500)
  await page.touchscreen.tap(menu.x + menu.width / 2, menu.y + menu.height / 2)
  await expect.poll(async () => (await state(page)).list).toBe(true)
  now = await state(page)
  expect(now.sheets).toBe(0)
  await page.context().close()
}, 90_000)
