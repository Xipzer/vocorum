// An iPad draws the app under its status bar (the web view is the whole screen), so every row at
// the top of the screen keeps the bar's room above what it shows: the chat's header, a panel's
// head and the list's title end on one line, and nothing of theirs is under the clock.
// (At 768px and wider one rule gave these rows a flat 49px: the chat header's content was pushed
// under its own bottom edge by the bar's room, and the messages showed through beneath.)

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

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
  test.skipIf(!behaviour || (bar > 0 && engine !== 'chromium'))(`iPad ${size.width}x${size.height}, status bar ${bar}: the top rows keep the bar's room and end on one line`, async () => {
    const p = await f.page(size, {}, { touch: true })
    if (bar) await (await p.context().newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top: bar, topMax: bar } })
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .chat-title').waitFor()
    await p.locator('.messages .message').last().waitFor()
    const row = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--header').trim())
    expect(row).toBe('49px')
    const header = await p.locator('.chat-header').evaluate(rect)
    const title = await p.locator('.chat-header .chat-title').evaluate(rect)
    const list = await p.locator('.sidebar .side-title').evaluate(rect)
    expect(header.height, 'the header is its row and the bar\'s room').toBe(49 + bar)
    expect(title.top, 'nothing of the header is under the bar').toBeGreaterThanOrEqual(bar)
    expect(title.bottom).toBeLessThanOrEqual(header.bottom)
    expect(list.bottom, 'the list\'s title and the header end on one line').toBe(header.bottom)
    // The messages start under the header, not behind it.
    expect((await p.locator('.chat-history').evaluate(rect)).top).toBeGreaterThanOrEqual(header.bottom)
    // The member list, which hangs under the header, starts at its bottom edge.
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-layer .sheet').getByRole('menuitem', { name: 'Members' }).tap()
    const members = p.locator('.app > .members-panel')
    await members.waitFor()
    const first = await members.locator('.member, .members-group, .member-row').first().evaluate(rect)
    expect(first.top, 'the members start under the header').toBeGreaterThanOrEqual(header.bottom)
    // A panel that is a column of the app (search) keeps the bar's room too.
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Search messages' }).tap()
    const panel = p.locator('.app > .side-panel.search-panel')
    await panel.waitFor()
    const inside = await panel.evaluate((el) => Math.round(Math.min(...[...el.children].filter((c) => (c as HTMLElement).offsetParent).map((c) => c.getBoundingClientRect().top))))
    expect(inside, 'nothing of a panel is under the bar').toBeGreaterThanOrEqual(bar)
    expect(inside).toBeLessThanOrEqual(bar + 1)
    await p.context().close()
  }, 60_000)
}
