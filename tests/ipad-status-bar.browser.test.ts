// An iPad draws the app under its status bar (the web view is the whole screen). The list and the chat
// stand on a card that starts under the bar, so their top rows are their plain height with nothing under
// the clock; a page over the whole screen keeps the bar's room in its own head (01-tokens-base.css,
// --bar-room; the card's edges are ipad-frame.browser.test.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, safeArea, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Under the status bar' })
  await f.hub.twin.simulateThreadMember({ channelId: t.id, userId: f.owner, joined: true })
  for (let i = 0; i < 40; i++) await t.send(`Line ${i} of a thread long enough to scroll under the header.`)
  thread = t.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) } }

for (const [size, bar] of [[{ width: 1366, height: 1024 }, 32], [{ width: 834, height: 1210 }, 24], [{ width: 1180, height: 820 }, 0]] as const) {
  // The status bar is a CDP safe-area override, which only Chromium has.
  test.skipIf(!behaviour || (bar > 0 && engine !== 'chromium'))(`iPad ${size.width}x${size.height}, status bar ${bar}: the top rows start under the bar, on one level`, async () => {
    const p = await f.page(size, {}, { touch: true })
    if (bar) await (await p.context().newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: bar, topMax: bar } })
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .chat-title').waitFor()
    await p.locator('.messages .message').last().waitFor()
    const row = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--header').trim())
    expect(row).toBe('55px')
    const header = await p.locator('.chat-header').evaluate(rect)
    const title = await p.locator('.chat-header .chat-title').evaluate(rect)
    const list = await p.locator('.sidebar .side-title-pill').evaluate(rect)
    expect(header.height, 'the header is its row alone').toBe(55)
    expect(header.top, "under the bar and the card's line").toBe(bar + 1)
    expect(title.top, 'nothing of the header is under the bar').toBeGreaterThanOrEqual(bar)
    expect(title.bottom).toBeLessThanOrEqual(header.bottom)
    expect((list.top + list.bottom) / 2, 'the list\'s title is level with the header').toBe((header.top + header.bottom - 1) / 2)
    // The messages start under the header, not behind it.
    expect((await p.locator('.chat-history').evaluate(rect)).top).toBeGreaterThanOrEqual(header.bottom)
    // The chat's page and its member list keep clear of the bar, and so does the menu over it.
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-layer .sheet .sheet-title').waitFor()
    await expect.poll(async () => (await p.locator('.sheet-layer .sheet .panel-back').evaluate(rect)).top, { message: "the menu's Back is under no bar" }).toBeGreaterThanOrEqual(bar)
    await p.locator('.sheet-layer .sheet .panel-back').tap()
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    const members = p.locator('.channel-panel')
    await members.waitFor()
    const first = await members.locator('.member, .members-group, .member-row').first().evaluate(rect)
    expect(first.top, 'the members start under the header').toBeGreaterThanOrEqual(bar)
    // A form sheet (search: Panels.tsx panelForm) keeps clear of the bar too.
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Search messages' }).tap()
    const panel = p.locator('.app > .side-panel.search-panel')
    await panel.waitFor()
    const inside = await panel.evaluate((el) => Math.round(Math.min(...[...el.children].filter((c) => (c as HTMLElement).offsetParent).map((c) => c.getBoundingClientRect().top))))
    expect(inside, 'nothing of a panel is under the bar').toBeGreaterThanOrEqual(bar)
    // Direct Search is a centred card. Its header starts at the card's inner edge
    // even on a screen with a status bar above the card.
    const card = await panel.evaluate(el => el.getBoundingClientRect().top + el.clientTop)
    expect((await panel.locator(':scope > .panel-head').evaluate(rect)).top).toBe(Math.round(card))
    await p.context().close()
  }, 60_000)
}

// A whole page carries the status bar in its header. Giving it a column's padding
// as well moved both the header and everything beneath it down by a second bar.
for (const theme of ['vocorum', 'dark']) for (const kind of ['channel', 'thread']) {
  test.skipIf(!behaviour)(`iPad app, ${theme}: ${kind} details and nested Search reserve one status bar`, async () => {
    for (const size of [{ width: 1032, height: 1376 }, { width: 1376, height: 1032 }]) {
      const p = await f.page(size, { theme }, { ios: true, touch: true })
      try {
        await f.go(p, `#/c/${kind === 'channel' ? f.demo.website.id : thread}`)
        const chat = p.locator('.chat-header').first()
        await chat.locator('.chat-title').tap()
        const details = p.locator('.app > .channel-panel.whole-page')
        const search = p.locator('.app > .search-panel.whole-page')
        await details.locator('.panel-back').first().waitFor()
        await p.evaluate(() => document.fonts.ready.then(() => undefined))
        const base = (await chat.evaluate(rect)).height
        for (const page of [details, search]) {
          if (page === search) await details.getByRole('button', { name: 'Search', exact: true }).tap()
          const head = page.locator(':scope > .panel-head')
          const content = page.locator('.panel-body').first()
          await content.waitFor()
          expect.soft(await page.evaluate((el) => [el.clientLeft, el.clientTop, el.getBoundingClientRect().left]), 'its edge is the screen\'s, with no line').toEqual([0, 0, 0])
          let start = 0
          for (const bar of engine === 'chromium' ? [0, 24, 32] : [0]) {
            if (engine === 'chromium') await safeArea(p, { top: bar, bottom: 20 })
            await expect.poll(async () => (await chat.evaluate(rect)).top).toBe(bar + 1)
            const top = (await content.evaluate(rect)).top
            if (!bar) start = top
            const at = `${size.width} ${page === search ? 'Search' : 'details'} bar ${bar}`
            expect.soft((await head.evaluate(rect)).bottom, at).toBe(base + bar)
            expect.soft(top - start, at).toBe(bar)
          }
        }
        await search.locator(':scope > .panel-head > .panel-back').tap()
        await search.waitFor({ state: 'hidden' })
        const [head, under] = [await details.locator(':scope > .panel-head').evaluate(rect), await chat.evaluate(rect)]
        // The page starts at the screen's edge, the chat's header under the card's line.
        expect.soft(head.bottom).toBe(under.bottom - 1)
      } finally { await p.context().close() }
    }
  }, 60_000)
}

// Settings, the whole screen on an iPad (his 13:19, 20 Dec: "the search bar almost touches the top"):
// its search field, its page and its close keep the room they have in a window with no bar (26, 60 and
// 60 px) under the bar, as Discord's iPad pages start under it. It stood 2 px under a 24 px bar.
for (const [size, bar] of [[{ width: 820, height: 1180 }, 24], [{ width: 1180, height: 820 }, 24], [{ width: 1376, height: 1032 }, 32]] as const) {
  test.skipIf(!behaviour || engine !== 'chromium')(`iPad ${size.width}x${size.height}, status bar ${bar}: Settings starts under the bar`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await (await p.context().newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: bar, topMax: bar } })
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .chat-title').waitFor()
    await p.locator('.user-panel-me').filter({ visible: true }).first().tap()
    await p.locator('.sheet-layer').getByRole('button', { name: /settings/i }).filter({ visible: true }).first().tap()
    const layer = p.locator('.settings-layer')
    await layer.locator('.settings-search').waitFor()
    await p.waitForFunction(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).every((a) => a.playState !== 'running'))
    const at = await layer.evaluate((el) => {
      const top = (s: string) => { const e = [...el.querySelectorAll(s)].find((x) => x.getClientRects().length); return e ? Math.round(e.getBoundingClientRect().top) : null }
      return { layer: Math.round(el.getBoundingClientRect().top), search: top('.settings-search'), close: top('.settings-close'), title: top('.settings-content > *') }
    })
    expect(at.layer, 'the page is the whole screen, under the bar too').toBe(0)
    expect(at).toMatchObject({ search: bar + 26 })
    expect(at.close!, 'its close clears the bar').toBeGreaterThanOrEqual(bar + 16)
    expect(at.title!, 'its page starts under the bar').toBeGreaterThanOrEqual(bar + 60)
    await p.context().close()
  }, 60_000)
}
