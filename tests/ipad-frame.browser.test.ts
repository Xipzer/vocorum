// The frame of the app on an iPad, read off the drawn screen: the list and what is open beside it stand
// on one card under the status bar, with the same line on every edge, and the two cards at its foot, his
// panel and the message box, are one shape on one level (Xipz, 22 Dec: "borders missing, top areas dont
// look right, input area and the profile area dont even align in height").
// (The colour step between list and chat was their only edge. Discord's iPad list has the chat's own
// colour, so the edge went the day ours got it too; and the card's top line and corner lay under the bar.)

import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType } from 'discord.js'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, ready, screenBars, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
let thread = '', room = '', forum = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'The frame' })
  await f.hub.twin.simulateThreadMember({ channelId: t.id, userId: f.owner, joined: true })
  for (let i = 0; i < 30; i++) await t.send(`Line ${i} of a thread long enough to scroll under the header.`)
  thread = t.id
  const make = async (type: ChannelType.GuildVoice | ChannelType.GuildForum, name: string) => (await f.demo.kimaki.guild.channels.create({ type, name })).id
  room = await make(ChannelType.GuildVoice, 'frame-room')
  forum = await make(ChannelType.GuildForum, 'frame-forum')
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

/** The drawn page: a colour at a point, and how far it is from another's. */
async function drawn(p: Page) {
  const src = `data:image/png;base64,${(await p.screenshot()).toString('base64')}`
  const { width, data } = await p.evaluate(async (src) => {
    const img = new Image(); img.src = src; await img.decode()
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
    const g = c.getContext('2d')!; g.drawImage(img, 0, 0)
    const d = g.getImageData(0, 0, img.width, img.height).data
    let s = ''; for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768))
    return { width: img.width, data: btoa(s) }
  }, src)
  const bytes = Buffer.from(data, 'base64')
  const at = (x: number, y: number) => [...bytes.subarray((Math.round(y) * width + Math.round(x)) * 4, (Math.round(y) * width + Math.round(x)) * 4 + 3)]
  const far = (a: number[], b: number[]) => a.reduce((n, v, i) => n + Math.abs(v - b[i]!), 0)
  /** A line drawn at this point: unlike the ground on both its sides. */
  const line = (x: number, y: number, across: 'x' | 'y') => {
    const [a, b] = across === 'x' ? [at(x - 2, y), at(x + 2, y)] : [at(x, y - 2), at(x, y + 2)]
    return Math.min(far(at(x, y), a), far(at(x, y), b))
  }
  return { at, far, line }
}

const read = (p: Page) => p.evaluate(() => {
  const box = (s: string) => {
    const el = document.querySelector(s)
    if (!el?.getClientRects().length) return null
    const r = el.getBoundingClientRect(), c = getComputedStyle(el)
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, ground: c.backgroundColor, line: c.borderBottomColor, corner: c.borderBottomLeftRadius }
  }
  const head = document.querySelector('.thread-search-tools')
  const under = head?.getClientRects().length ? head.getBoundingClientRect().bottom - parseFloat(getComputedStyle(head, '::after').bottom) - 1 : null
  return {
    screen: { width: innerWidth, height: innerHeight },
    list: box('.sidebar .side-main'), rows: box('.side-main .channel-list'), chat: box('.app > .chat'), header: box('.app > .chat > .chat-header'),
    title: box('.sidebar .side-title-pill'), panel: box('.sidebar .user-panel'), dock: box('.app > .chat .footer'), under,
  }
})

/** Every edge of the card, on the page as it stands. */
async function edges(p: Page, bar: number, { gradient = false, folded = false } = {}) {
  const r = await read(p), px = await drawn(p), chat = r.chat!, header = r.header!
  const { height, width } = r.screen
  expect.soft(chat.top, 'the card starts under the status bar').toBe(bar)
  expect.soft(px.line(width - 60, bar, 'y'), "the card's top line, over the chat").toBeGreaterThan(2)
  if (!gradient) expect.soft(px.at(width / 2, bar / 2), "the bar's strip is the rail's ground").toEqual(px.at(4, height - 4))
  expect.soft(header.height, 'one header row, whatever is open').toBe(55)
  expect.soft(px.line(chat.left + 6, header.bottom - 1, 'y'), "the header's line, from the list").toBeGreaterThan(2)
  expect.soft(px.line(width - 6, header.bottom - 1, 'y'), "the header's line, to the screen's edge").toBeGreaterThan(2)
  const start = folded ? chat.left : r.list!.left
  expect.soft(px.far(px.at(start + 1, bar + 1), px.at(start - 6, bar + 1)), "the card's corner is round: the rail's ground shows in it").toBeLessThan(gradient ? 8 : 3)
  expect.soft(px.line(start, height / 2, 'x'), "the card's left line").toBeGreaterThan(2)
  if (folded) return r
  const list = r.list!
  expect.soft(list.top).toBe(bar)
  expect.soft(px.line(list.left + 90, bar, 'y'), "the card's top line, over the list").toBeGreaterThan(2)
  for (const y of [bar + 12, header.bottom + 20, height / 2, r.panel!.top + 10, height - 5])
    expect.soft(px.line(chat.left, y, 'x'), `the line between list and chat at ${y}`).toBeGreaterThan(2)
  expect.soft(px.line(list.left + 40, r.under!, 'y'), 'the line under Search').toBeGreaterThan(2)
  expect.soft((r.title!.top + r.title!.bottom) / 2, "the list's title stands level with the header's").toBe((header.top + header.bottom - 1) / 2)
  if (!gradient) {
    const one = px.at(chat.left, height / 2)
    for (const [what, at] of [['top', px.at(width - 60, bar)], ['header', px.at(width - 6, header.bottom - 1)], ['Search', px.at(list.left + 40, r.under!)]] as const)
      expect.soft(at, `one line everywhere: ${what}`).toEqual(one)
  }
  expect.soft(r.rows!.bottom, "the list runs beneath the panel to the screen's foot").toBe(height)
  return r
}

/** His panel and the message box: one level, one height, one look, and the same room at their sides. */
function foot(r: Awaited<ReturnType<typeof read>>, lifted = false) {
  const panel = r.panel!, dock = r.dock!
  if (!lifted) expect.soft({ top: dock.top, bottom: dock.bottom }, 'level').toEqual({ top: panel.top, bottom: panel.bottom })
  expect.soft(dock.height).toBe(panel.height)
  expect.soft([dock.ground, dock.corner], 'one ground and corner').toEqual([panel.ground, panel.corner])
  // A box being written in has the line of one.
  if (!lifted) expect.soft(dock.line, 'one line').toBe(panel.line)
  const line = r.chat!.left + 1
  expect.soft(r.chat!.right - dock.right, 'the same room left and right of the message box').toBe(dock.left - line)
  expect.soft(r.chat!.left - panel.right, "his panel stands as far from the line as the message box").toBe(dock.left - line)
}

const LAND = { width: 1376, height: 1032 }, STAND = { width: 1032, height: 1376 }
const LOOKS = [
  ...['vocorum', 'light', 'ash', 'dark', 'onyx'].map((theme) => [theme, { theme }] as const),
  ['Crimson Moon', { theme: 'dark', themeGradient: 'crimson-moon' }] as const,
  ['Mint Apple', { theme: 'light', themeGradient: 'mint-apple' }] as const,
]
for (const [name, storage] of LOOKS) test.skipIf(!behaviour)(`${name}: every edge of the card, and a level foot, both ways up`, async () => {
  for (const size of [LAND, STAND]) {
    const p = await f.page(size, { ...storage }, { touch: true, ios: true })
    try {
      await screenBars(p, { top: 32, bottom: 20 })
      await f.go(p, `#/c/${thread}`)
      await p.locator('.messages .message').last().waitFor()
      foot(await edges(p, 32, { gradient: 'themeGradient' in storage }))
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!behaviour)('dark: the Dashboard, a voice room and a forum stand on the same card; folded, the chat has it alone', async () => {
  const p = await f.page(LAND, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await screenBars(p, { top: 32, bottom: 20 })
    for (const at of [NO_CHAT, `#/c/${room}`, `#/c/${forum}`]) {
      await f.go(p, at)
      await p.locator('.app > .chat > .chat-header').waitFor()
      await edges(p, 32)
    }
    await f.go(p, `#/c/${thread}`)
    await p.evaluate(() => localStorage.setItem('column:side', JSON.stringify({ width: 264, collapsed: true })))
    await p.reload()
    await p.locator('.messages .message').last().waitFor()
    const r = await edges(p, 32, { folded: true })
    expect.soft(r.chat!.right - r.dock!.right).toBe(r.dock!.left - r.chat!.left - 1)
    // His panel is his picture alone on the rail; what its buttons open is in his profile then.
    const panel = p.locator('.sidebar .user-panel')
    expect.soft(await panel.locator('button').filter({ visible: true }).count()).toBe(1)
    expect.soft([r.panel!.left, r.panel!.right], 'clear of both sides of the rail').toEqual([8, 64])
    expect.soft(await panel.evaluate((el) => { const c = el.getBoundingClientRect(), a = el.querySelector('.avatar')!.getBoundingClientRect(); return a.left + a.width / 2 - c.left - c.width / 2 }), 'his picture in its middle').toBe(0)
    await panel.locator('.user-panel-me').tap()
    await p.locator('.self-sheet .profile-row', { hasText: 'Agents' }).tap()
    const agents = p.locator('.app > .side-panel, .side-panel').filter({ hasText: 'Agents' }).first()
    await agents.waitFor()
    await expect.poll(() => agents.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 32 && r.right <= innerWidth && r.bottom <= innerHeight && r.width > 300 })).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('dark: with the keyboard up the card stands as it did and the message box keeps its shape', async () => {
  const p = await f.page(LAND, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await screenBars(p, { top: 32, bottom: 20 })
    await f.go(p, `#/c/${thread}`)
    await p.locator('.composer textarea').focus()
    await appKeyboard(p, 420)
    await expect.poll(async () => (await read(p)).dock!.bottom).toBeLessThanOrEqual(LAND.height - 420)
    const r = await read(p)
    expect.soft(r.chat!.top).toBe(32)
    expect.soft(r.header!.top, 'the header stays').toBe(33)
    foot(r, true)
  } finally { await p.context().close() }
}, 60_000)

// Where its last row stops above his panel: list-end.browser.test.ts.
test.skipIf(!behaviour)('dark: rows go softly under Search and beneath the panel', async () => {
  const p = await f.page(LAND, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread}`)
    const mask = await p.locator('.side-main .channel-list').evaluate((el) => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage)
    expect(mask).toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\).*rgba\(0, 0, 0, 0\) calc/)
  } finally { await p.context().close() }
}, 60_000)
