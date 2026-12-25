// Getting back to the newest message. Touch screens get Discord iOS's square button over the
// composer's right edge; a fine pointer keeps the "You're viewing older messages" bar.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, oldBoard, pairedDevice, startTestHub, waitFor, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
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
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let thread: string
let channel = 0

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'jump')
  const long = await demo.kimaki.threads.create({ name: 'A long thread to scroll back through' })
  for (let i = 0; i < 40; i++) await long.send(`Entry ${i}\nThe second line of entry ${i}.\nAnd a third line, so the thread runs several screens.`)
  thread = long.id
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// unfocused: the window is behind another one, so the app reads nothing by itself (it reads a
// chat only while its window has focus) and only what the person does marks it read.
// glide: the system does not ask for reduced motion, so the list eases as it does for most people.
async function open(viewport: { width: number; height: number }, touch: boolean, channelId: string, { unfocused = false, glide = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, colorScheme: 'dark', reducedMotion: glide ? 'no-preference' : 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  // The bar's time is checked in 24-hour, whatever the test machine's language.
  await ctx.addInitScript(() => localStorage.setItem('timeFormat', '24'))
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  if (unfocused) {
    // A new document gets Playwright's focus emulation back, so start on another chat, put the
    // window behind, then move to this chat inside the app.
    await visit(page, `${owner.origin}/#/c/${thread}`)
    await page.locator('.chat-history .message').first().waitFor()
    await (await ctx.newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await (await ctx.newPage()).bringToFront()
    expect(await page.evaluate(() => document.hasFocus())).toBe(false)
    await page.evaluate(id => { location.hash = `#/c/${id}` }, channelId)
    await page.locator('.chat-history .message', { hasText: 'Reading 28' }).waitFor()
    return page
  }
  await visit(page, `${owner.origin}/#/c/${channelId}`)
  await page.locator('.chat-history .message').first().waitFor()
  return page
}
// A channel read up to its third message, then 26 more: "26 new messages since <the fourth's time>". It opens at
// the message he read last. On a phone the bar goes once the New messages line is in view, unless more is new than
// is loaded: there it takes 170 more ("149+").
// The two tests of the bar each make two of these and open three pages: they get 60 s.
async function unreadChannel(more = 26) {
  const ch = await demo.kimaki.guild.channels.create({ name: `catch-up-${channel++}`, parent: demo.kimaki.parentId })
  const sent = []
  for (let i = 0; i < 3 + more; i++) sent.push(await ch.send(`Reading ${i}\nA second line for reading ${i}.\nA third line, so the new ones run past a screen.`))
  await owner.json('/client/read', { method: 'PUT', json: { read: { [ch.id]: sent[2]!.id } } })
  return { id: ch.id, read: sent[2]!, first: sent[3]!, last: sent.at(-1)! }
}
const readTo = async (id: string) => (await hub.store.readState(t.config.ownerUserId))[id]
// On from the message he read last, past the first new one, short of the end.
const scrollOn = async (page: Page) => {
  await page.locator('.messages').evaluate(el => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 500, bubbles: true })); el.scrollTop += 500 })
  await pageWait(page, 300)
}
const scrollUp = (page: Page) => page.locator('.messages').evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
const fromBottom = (page: Page) => page.locator('.messages').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
// Conditions are checked in the page on every animation frame, however late frames come;
// hub-side ones are polled for as long as a busy machine may need.
const atBottom = (page: Page) => page.waitForFunction(() => { const el = document.querySelector('.messages'); return !!el && el.scrollHeight - el.clientHeight - el.scrollTop < 4 }, null, { polling: 'raf' })
const gone = (page: Page, selector: string) => page.waitForFunction(s => !document.querySelector(s), selector, { polling: 'raf' })
const inView = (page: Page, id: string) => page.waitForFunction(id => { const r = document.getElementById(`m-${id}`)?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight }, id, { polling: 'raf' })
const hubPoll = { timeout: 15_000 }
// A number of the page's own animation frames: a settle that scales with how fast the page runs.
// Not for an unfocused window: behind another one it draws about a frame a second.
const frames = (page: Page, n: number) => page.evaluate(n => new Promise<void>(done => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
// Time on the page's own timers (the app batches its read receipts on these).
const pageWait = (page: Page, ms: number) => page.evaluate(ms => new Promise<void>(done => setTimeout(done, ms)), ms)

test.skipIf(!ready)('touch: a square button over the composer\'s right edge takes you back to the newest message', async () => {
  const page = await open({ width: 390, height: 844 }, true, thread)
  await atBottom(page)
  await gone(page, '.present-button')
  await scrollUp(page)
  const button = page.getByRole('button', { name: 'Jump to present' })
  await button.waitFor()
  expect(await button.count()).toBe(1)
  expect(await page.locator('.present-bar').isVisible()).toBe(false)
  const box = (await button.boundingBox())!
  const composer = (await page.locator('.composer').boundingBox())!
  const pill = (await page.locator('.composer-box').boundingBox())!
  const footer = (await page.locator('.footer').boundingBox())!
  const look = await button.evaluate(el => {
    const s = getComputedStyle(el), f = getComputedStyle(document.querySelector('.composer-box')!)
    return { radius: s.borderTopLeftRadius, border: s.borderTopWidth, fill: s.backgroundColor, boxFill: f.backgroundColor, text: (el as HTMLElement).innerText }
  })
  expect([box.width, box.height]).toEqual([40, 40])
  expect(look).toMatchObject({ radius: '7px', border: '1px', text: '' })
  // In the message box's fill, its right edge on the box's and the composer's.
  expect(look.fill).toBe(look.boxFill)
  expect(box.x + box.width).toBe(composer.x + composer.width)
  expect(box.x + box.width).toBe(pill.x + pill.width)
  // 8px above the typing line's 24px over the footer, so it never sits over the composer or that line.
  expect(footer.y - (box.y + box.height)).toBe(32)

  await button.tap()
  await atBottom(page)
  await gone(page, '.present-button')
  await page.context().close()
})

// Discord's iPhone message box: a rounded box floating on the chat, 16pt from each side, 58pt
// tall for one line with 16pt corners, its own fill and rule. It grows upward from a fixed bottom,
// and the newest message clears it, with the keyboard closed and open.
test.skipIf(!ready)('phone: the message box floats on the chat as Discord iOS draws it', async () => {
  const page = await open({ width: 390, height: 844 }, true, thread)
  await atBottom(page)
  const pill = page.locator('.composer-box')
  const shape = () => pill.evaluate(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el), f = getComputedStyle(el.closest('.footer')!)
    return { left: r.left, right: innerWidth - r.right, top: r.top, bottom: r.bottom, height: r.height, radius: s.borderTopLeftRadius, fill: s.backgroundColor, ring: s.boxShadow, footerFill: f.backgroundColor, footerRule: f.borderTopWidth }
  })
  const one = await shape()
  expect(one).toMatchObject({ left: 16, right: 16, height: 58, radius: '16px', footerFill: 'rgba(0, 0, 0, 0)', footerRule: '0px' })
  expect(one.fill).not.toBe('rgba(0, 0, 0, 0)')
  expect(one.ring).toMatch(/ 0px 0px 0px 1px inset$/)
  expect(844 - one.bottom).toBe(10)
  // The newest message sits wholly above the box.
  const lastBottom = () => page.locator('.chat-history .message').last().evaluate(el => el.getBoundingClientRect().bottom)
  expect(await lastBottom()).toBeLessThanOrEqual(one.top)
  // Keyboard open: the box rides 10pt above it and the newest message still clears it.
  await page.locator('.composer textarea').focus()
  // The window itself ends at the keyboard (an app that resizes its web view): the app is that size already.
  await page.setViewportSize({ width: 390, height: 844 - 336 })
  await page.waitForFunction(() => 508 - document.querySelector('.composer-box')!.getBoundingClientRect().bottom === 10, null, { polling: 'raf' })
  await atBottom(page)
  const open1 = await shape()
  expect(await lastBottom()).toBeLessThanOrEqual(open1.top)
  // Three lines: the box grows upward, its bottom and sides stay, Send stays on the last line.
  await page.locator('.composer textarea').fill('One\nTwo\nThree')
  const three = await shape()
  expect(three).toMatchObject({ left: 16, right: 16, bottom: open1.bottom })
  // Three 22pt lines, the first centred 24pt below the top and the last 29pt above the bottom.
  expect(three.height).toBe(24 + 2 * 22 + 29)
  const first = await page.locator('.composer textarea').evaluate(el => el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop) + 11)
  expect(first - three.top).toBe(24)
  const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!
  expect(send.y + send.height / 2).toBe(three.bottom - 29)
  await atBottom(page)
  expect(await lastBottom()).toBeLessThanOrEqual(three.top)
  await page.context().close()
})

test.skipIf(!ready)('desktop: the older-messages bar stays', async () => {
  const page = await open({ width: 1584, height: 991 }, false, thread)
  await scrollUp(page)
  await page.locator('.present-bar').waitFor()
  expect(await page.locator('.present-button').isVisible()).toBe(false)
  expect(await page.getByRole('button', { name: 'Jump to present' }).count()).toBe(1)
  await page.locator('.present-bar').getByRole('button', { name: 'Jump to present' }).click()
  await atBottom(page)
  await gone(page, '.present-bar')
  await page.context().close()
})

async function newBar(page: Page, first: { id: string; createdAt: Date }, count = '26') {
  const bar = page.locator('.new-bar')
  await bar.waitFor()
  const time = await page.evaluate(iso => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }), first.createdAt.toISOString())
  expect(await page.locator('.new-bar-jump').innerText()).toBe(`${count} new messages since ${time}`)
  const box = (await bar.boundingBox())!, header = (await page.locator('.chat-header').boundingBox())!, list = (await page.locator('.messages').boundingBox())!
  expect(box.y).toBe(header.y + header.height)
  // Fill and text from the accent tokens, readable at 4.5:1 or better.
  const contrast = await bar.evaluate(el => {
    const s = getComputedStyle(el)
    const lum = (c: string) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
    const [a, b] = [lum(s.backgroundColor), lum(s.color)].sort((x, y) => y - x)
    return (a! + 0.05) / (b! + 0.05)
  })
  expect(contrast).toBeGreaterThanOrEqual(4.5)
  return { bar, box, list }
}

test.skipIf(!ready)('touch: the new-messages bar spans the chat under the header, jumps to the first new message, and its X reads the channel', async () => {
  const { id, first } = await unreadChannel(170)
  const page = await open({ width: 390, height: 844 }, true, id)
  const { bar, box, list } = await newBar(page, first, '149+')
  await scrollOn(page)
  expect([box.x, box.width, box.height]).toEqual([list.x, list.width, 45])
  expect(await page.locator('.new-bar-read').isVisible()).toBe(false)

  await page.locator('.new-bar-jump').tap()
  await inView(page, first.id)

  await page.context().close()

  // Dismissing: the X marks the channel read and the bar does not come back. The window is
  // unfocused, so reading at the bottom does not mark it read first and only the X can.
  const again = await unreadChannel(170)
  const next = await open({ width: 390, height: 844 }, true, again.id, { unfocused: true })
  await newBar(next, again.first, '149+')
  await pageWait(next, 1000)
  expect(await readTo(again.id)).toBe(again.read.id)
  expect(await next.evaluate(() => document.hasFocus())).toBe(false)
  // A click event straight to the X, so the window stays unfocused and nothing else can read.
  await next.getByRole('button', { name: 'Mark as read' }).dispatchEvent('click')
  await gone(next, '.new-bar')
  await expect.poll(() => readTo(again.id), hubPoll).toBe(again.last.id)
  // Scrolled away from the end, the app has handled the scroll once its square button is up
  // (the same render would bring the bar back). No count of frames here: this window is behind
  // another one, and draws about one a second.
  await scrollUp(next)
  await next.getByRole('button', { name: 'Jump to present' }).waitFor()
  expect(await next.locator('.new-bar, .new-divider').count()).toBe(0)
  await next.context().close()
}, 60_000)

test.skipIf(!ready)('desktop: the new-messages bar reads "Mark As Read" at its right', async () => {
  const { id, first } = await unreadChannel()
  const page = await open({ width: 1584, height: 991 }, false, id)
  const { bar, box } = await newBar(page, first)
  await scrollOn(page)
  expect(box.height).toBe(34)
  expect(await page.locator('.new-bar-close').isVisible()).toBe(false)
  await page.locator('.new-bar-jump').click()
  await inView(page, first.id)
  await page.context().close()

  // Unfocused, as above: only "Mark as read" can read the channel.
  const again = await unreadChannel()
  const next = await open({ width: 1584, height: 991 }, false, again.id, { unfocused: true })
  await newBar(next, again.first)
  await pageWait(next, 1000)
  expect(await readTo(again.id)).toBe(again.read.id)
  expect(await next.evaluate(() => document.hasFocus())).toBe(false)
  // A click event straight to the X, so the window stays unfocused and nothing else can read.
  await next.getByRole('button', { name: 'Mark as read' }).dispatchEvent('click')
  await gone(next, '.new-bar')
  await expect.poll(() => readTo(again.id), hubPoll).toBe(again.last.id)
  await next.context().close()
}, 60_000)

// With motion allowed the browser eases the list up to the first new message. The first step of
// that scroll is still within a few px of the end, and is not the reader arriving there: the
// New messages line stays, the list is not put back, and the message keeps its highlight.
test.skipIf(!ready)('with motion allowed, the bar\'s jump keeps the New messages line and the first new message highlighted', async () => {
  const { id, first } = await unreadChannel()
  const page = await open({ width: 1584, height: 991 }, false, id, { glide: true })
  try {
    await page.locator('.new-bar').waitFor()
    await scrollOn(page)
    // The row as it is before the jump, and each change of its highlight from here on.
    await page.evaluate(id => {
      const row = document.getElementById(`m-${id}`)!
      const seen = { row, on: 0, off: 0, back: 0 }
      Object.assign(window, { jumped: seen })
      new MutationObserver(() => { if (row.classList.contains('highlight')) seen.on ||= performance.now(); else if (seen.on) seen.off ||= performance.now() }).observe(row, { attributes: true, attributeFilter: ['class'] })
      const list = document.querySelector('.messages')!
      let away = false
      list.addEventListener('scroll', () => { const gap = list.scrollHeight - list.clientHeight - list.scrollTop; if (gap > 3) away = true; else if (away) seen.back++ })
    }, first.id)
    await page.locator('.new-bar-jump').click()
    await inView(page, first.id)
    // Until the list has stopped.
    await page.locator('.messages').evaluate(el => new Promise<void>(done => {
      let last = el.scrollTop, n = 0
      const tick = () => { n = el.scrollTop === last ? n + 1 : 0; last = el.scrollTop; if (n > 20) done(); else requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    }))
    const after = await page.evaluate(id => {
      const seen = (window as unknown as { jumped: { row: HTMLElement; on: number; off: number; back: number } }).jumped
      const row = document.getElementById(`m-${id}`), r = row?.getBoundingClientRect()
      return { same: row === seen.row, lit: seen.on > 0, shown: seen.off ? seen.off - seen.on : Infinity, back: seen.back, inView: !!r && r.top >= 0 && r.bottom <= innerHeight, lines: document.querySelectorAll('.new-divider').length }
    }, first.id)
    // The same row, lit for its whole 1.8 s (or still lit), in view, under its New messages line.
    expect(after).toMatchObject({ same: true, lit: true, back: 0, inView: true, lines: 1 })
    expect(after.shown).toBeGreaterThanOrEqual(1800)
    expect(await fromBottom(page)).toBeGreaterThan(3)
  } finally { await page.context().close() }
}, 60_000)

// A link to a message that is already in view near the end (a board's source link to the
// latest message) cannot scroll the list, so no scroll event says the reader is still there.
test.skipIf(!ready)('from the bottom, a jump to a message near the end keeps the reader followed, also with a board carrier after the last message', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Jumps near the end' })
  const sent = []
  for (let i = 0; i < 40; i++) sent.push(await th.send(`Near ${i}\nThe second line of near ${i}.\nAnd a third line.`))
  await oldBoard(hub, await th.send('Board updated'))
  const page = await open({ width: 1584, height: 991 }, false, th.id)
  try {
    await atBottom(page)
    // The last message shown (the carrier after it has no row), then the one before it.
    for (const target of [sent.at(-1)!, sent.at(-2)!]) {
      await page.evaluate(([id, m]) => { location.hash = `#/c/${id}/${m}` }, [th.id, target.id])
      await page.locator(`#m-${target.id}.highlight`).waitFor()
      await frames(page, 10)
      const next = await th.send(`After the jump to ${target.id}\nSecond line.\nThird line.`)
      await page.locator(`#m-${next.id}`).waitFor({ state: 'attached' })
      await frames(page, 10)
      expect(await fromBottom(page)).toBeLessThanOrEqual(3)
    }
  } finally { await page.context().close() }
}, 60_000)

// A jump to a message far back reads the stretch around it (one page after it, one before its
// successor: store.loadJumpWindow), without walking the history between. It is one reader's errand:
// when they leave the chat or jump somewhere else, it lands nowhere and nothing reads on from it.
test.skipIf(!ready)('a jump far back stops loading pages when its chat is left, and when another jump starts', async () => {
  const far = await demo.kimaki.threads.create({ name: 'A long way back' })
  const other = await demo.kimaki.threads.create({ name: 'Somewhere else' })
  const elsewhere = await other.send('Elsewhere')
  // A thousand old messages (twenty pages), then a few new ones.
  const start = Date.now() - 3_600_000
  const old = Array.from({ length: 1000 }, (_, i) => ({ id: ((BigInt(start + i) - 1420070400000n) << 22n).toString(), channelId: far.id, authorId: t.config.ownerUserId, timestamp: new Date(start + i), content: `Archived ${i}` }))
  for (let i = 0; i < old.length; i += 200) await hub.twin.prisma.message.createMany({ data: old.slice(i, i + 200) })
  const tail = []
  for (let i = 0; i < 3; i++) tail.push(await far.send(`Recent ${i}`))
  const page = await open({ width: 1584, height: 991 }, false, other.id)
  try {
    // Pages read before a message are counted (each jump's window reads one), and one can be held on its way.
    let asked = 0, pending = 0, holdOn = 0
    let reached = () => {}, release = () => {}
    await page.route(u => u.pathname === `/client/channels/${far.id}/messages` && u.searchParams.has('before'), async route => {
      pending++
      if (++asked === holdOn) await new Promise<void>(r => { release = r; reached() })
      await route.continue()
    })
    page.on('requestfinished', r => { if (r.url().includes(`/client/channels/${far.id}/messages?`) && r.url().includes('before=')) pending-- })
    const holdPage = (n: number) => { holdOn = n; return new Promise<void>(r => { reached = r }) }
    // The held page is in, and none follows it for a second of the page's own time.
    const settled = async () => {
      release()
      await waitFor(() => pending === 0)
      await pageWait(page, 1000)
      return asked
    }

    // The window's page is on its way when the reader leaves.
    let held = holdPage(1)
    await page.evaluate(([id, m]) => { location.hash = `#/c/${id}/${m}` }, [far.id, old[0]!.id])
    await held
    await page.evaluate(id => { location.hash = `#/c/${id}` }, other.id)
    await page.locator(`#m-${elsewhere.id}`).waitFor()
    expect(await settled()).toBe(1)

    // Back in the thread and far back again: its page is on its way when they jump to a message on screen.
    held = holdPage(2)
    await page.evaluate(([id, m]) => { location.hash = `#/c/${id}/${m}` }, [far.id, old[0]!.id])
    await held
    await page.evaluate(([id, m]) => { location.hash = `#/c/${id}/${m}` }, [far.id, tail[1]!.id])
    await page.locator(`#m-${tail[1]!.id}.highlight`).waitFor()
    expect(await settled()).toBe(2)
    await inView(page, tail[1]!.id)
    // The latest button also supersedes an unfinished jump. The older page
    // arriving afterwards must neither pull us back nor start another read.
    // A jump's window holds one page: the reader scrolls up (older pages load) until the bar offers the present.
    const latest = page.locator('.present-bar button')
    const box = (await page.locator('.chat-history').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 20 && !(await latest.isVisible()); i++) {
      await page.mouse.wheel(0, -box.height)
      await pageWait(page, 150)
    }
    await latest.waitFor()
    // The wheel's own pages are in, and it asks for no other.
    let read = -1
    while (read !== asked) {
      await waitFor(() => pending === 0)
      read = asked
      await pageWait(page, 1000)
    }
    held = holdPage(read + 1)
    await page.evaluate(([id, m]) => { location.hash = `#/c/${id}/${m}` }, [far.id, old[0]!.id])
    await held
    await latest.click()
    await atBottom(page)
    expect(await settled()).toBe(read + 1)
    await inView(page, tail[2]!.id)
    expect(await page.locator('.snackbar[role=alert]').count()).toBe(0)
  } finally { await page.context().close() }
}, 120_000)

test.skipIf(!ready)('retry after a live arrival keeps the original link and leaves the hidden tail unread', async () => {
  const far = await demo.kimaki.threads.create({ name: 'Retry a message link' })
  const start = Date.now() - 3_600_000
  const old = Array.from({ length: 70 }, (_, i) => ({ id: ((BigInt(start + i) - 1420070400000n) << 22n).toString(), channelId: far.id, authorId: t.config.ownerUserId, timestamp: new Date(start + i), content: `Archived ${i}\nMore text\nAnother line` }))
  await hub.twin.prisma.message.createMany({ data: old })
  await far.send('Newest saved row')
  const seen = old[0]!.id, target = old[10]!.id
  await owner.json('/client/read', { method: 'PUT', json: { read: { [far.id]: seen } } })
  // The retry returns a snapshot from before either live message. The target
  // is on the next page, which must load without a second navigation.
  const path = `/client/channels/${far.id}/messages`
  const snapshot = await owner.json(`${path}?limit=50`)
  const page = await open({ width: 1600, height: 1000 }, false, thread)
  let attempts = 0, fail = () => {}, recover = () => {}
  const first = new Promise<void>(r => { fail = r }), retry = new Promise<void>(r => { recover = r })
  try {
    // Its newest page: the stretch round the target is asked for beside it.
    await page.route(u => u.pathname === path && !u.searchParams.has('before') && !u.searchParams.has('after'), async route => {
      if (++attempts === 1) { await first; return route.fulfill({ status: 500, body: 'Unavailable' }) }
      await retry
      await route.fulfill({ json: snapshot })
    })
    await page.evaluate(h => { location.hash = h }, `#/c/${far.id}/${target}`)
    await waitFor(() => attempts === 1)
    const a = await far.send('During first request')
    await page.locator(`#m-${a.id}`).waitFor()
    fail()
    const button = page.getByRole('alert').filter({ hasText: "Couldn't load the messages." }).getByRole('button', { name: 'Retry' })
    await button.waitFor()
    await button.click()
    await waitFor(() => attempts === 2)
    const b = await far.send('During retry')
    await page.locator(`#m-${b.id}`).waitFor()
    recover()
    await page.locator(`#m-${target}.highlight`).waitFor()
    await inView(page, target)
    await pageWait(page, 600) // Beyond the batched read receipt.
    expect(await page.locator(`#m-${a.id}`).count()).toBe(1)
    expect(await page.locator(`#m-${b.id}`).count()).toBe(1)
    expect(await readTo(far.id)).toBe(seen)
    await page.getByRole('button', { name: 'Jump to present' }).click()
    await expect.poll(() => readTo(far.id), hubPoll).toBe(b.id)
  } finally { fail(); recover(); await page.context().close() }
}, 60_000)

// Discord's glide, as the app eases it (the same curve as the paging keys).
const GLIDE_MS = 580
const curve = (s: number, a: number, b: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3
const ease = (t: number) => {
  let lo = 0, hi = 1
  for (let i = 0; i < 20; i++) { const s = (lo + hi) / 2; if (curve(s, 0.23, 0.23) < t) lo = s; else hi = s }
  return curve((lo + hi) / 2, 0.04, 1)
}

// Every other test here asks for reduced motion and moves the list by script. This one is the
// reader's own way: the wheel up, a click on the bar, and the list gliding down.
test.skipIf(!ready)('desktop: Jump to present glides down over 580 ms, the bar goes with the click and stays away, and the reader is followed from there', async () => {
  const th = await demo.kimaki.threads.create({ name: 'Gliding back down' })
  for (let i = 0; i < 40; i++) await th.send(`Glide ${i}\nThe second line of glide ${i}.\nAnd a third line, so the thread runs several screens.`)
  const page = await open({ width: 1584, height: 991 }, false, th.id, { glide: true })
  try {
    await atBottom(page)
    const list = page.locator('.messages')
    const box = (await list.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -500)
    const bar = page.locator('.present-bar')
    await bar.waitFor()
    // The wheel has come to rest, more than a screen above the end.
    await list.evaluate(el => new Promise<void>(r => {
      let last = el.scrollTop, n = 0
      const tick = () => { n = el.scrollTop === last ? n + 1 : 0; last = el.scrollTop; if (n > 10) r(); else requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    }))
    expect(await fromBottom(page)).toBeGreaterThan(1000)

    // One sample per frame on the page's clock: where the list is and whether the bar shows.
    // Armed before the click; it ends ten frames after the list is at the end.
    type Frame = { t: number; top: number; left: number; bar: number }
    await list.evaluate(el => new Promise<void>(armed => {
      ;(window as { glided?: Promise<Frame[]> }).glided = new Promise(resolve => {
        const frames: Frame[] = []
        let after = -1
        const tick = (t: number) => {
          const left = el.scrollHeight - el.clientHeight - el.scrollTop
          frames.push({ t, top: el.scrollTop, left, bar: document.querySelectorAll('.present-bar').length })
          if (frames.length === 1) armed()
          if (after < 0 && left <= 1) after = 10
          if (after === 0 || t - frames[0]!.t > 10_000) return resolve(frames)
          if (after > 0) after--
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
    }))
    await bar.getByRole('button', { name: 'Jump to present' }).click()
    const frames = await page.evaluate(() => (window as { glided?: Promise<Frame[]> }).glided!)
    const from = frames[0]!.top, to = frames.at(-1)!.top
    expect(frames.at(-1)!.left).toBeLessThanOrEqual(1)
    // Discord's 580 ms glide, not a jump: the click came after the first frame and before the
    // first that moved, so each frame's progress lies on the curve between those two starts.
    const go = frames.findIndex(f => f.top !== from)
    expect(go).toBeGreaterThan(0)
    const between = frames.slice(go).map((f, i) => [(f.top - from) / (to - from), ease(Math.min(1, Math.max(0, frames[go + i - 1]!.t - frames[go]!.t) / GLIDE_MS)), ease(Math.min(1, (f.t - frames[0]!.t) / GLIDE_MS))])
    for (const [done, least, most] of between) {
      expect(done).toBeGreaterThanOrEqual(least! - 0.02)
      expect(done).toBeLessThanOrEqual(most! + 0.02)
    }
    expect(between.some(([done]) => done! > 0.02 && done! < 0.98)).toBe(true)
    // The bar goes with the click and does not come back while the list is still far from the end.
    const off = frames.findIndex(f => f.bar === 0)
    expect(off).toBeGreaterThan(0)
    expect(off).toBeLessThanOrEqual(go + 1)
    expect(frames.slice(off).filter(f => f.bar !== 0)).toEqual([])

    // At the end the reader is followed again: a message, then typing, and the list stays there.
    const next = await th.send('After the glide\nA second line.\nAnd a third.')
    await th.sendTyping()
    await page.locator(`#m-${next.id}`).waitFor({ state: 'attached' })
    await page.locator('.footer-line', { hasText: 'is working' }).waitFor()
    await frames10(page)
    expect(await fromBottom(page)).toBeLessThanOrEqual(1)

    // A message that arrives while the list is gliding does not break the glide: it ends at the new end.
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -500)
    await bar.waitFor()
    const during = th.send('Arrived during the glide\nA second line.\nAnd a third.')
    await bar.getByRole('button', { name: 'Jump to present' }).click()
    await page.locator(`#m-${(await during).id}`).waitFor({ state: 'attached' })
    await atBottom(page)
    await gone(page, '.present-bar')
    const last = await th.send('And one after it\nA second line.\nAnd a third.')
    await page.locator(`#m-${last.id}`).waitFor({ state: 'attached' })
    await frames10(page)
    expect(await fromBottom(page)).toBeLessThanOrEqual(1)
  } finally { await page.context().close() }
}, 60_000)
const frames10 = (page: Page) => frames(page, 10)
