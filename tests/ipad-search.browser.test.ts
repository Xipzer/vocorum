// Search on an iPad is Discord's iPad page however it was opened (Xipz, 22 Dec 00:24: "search on iPad may be
// broken at the top? it's not even the correct UI/UX anyways"): the whole window, Back and the place he came
// from in the field, which is ready to type; a thread's Search has only a thread's tabs.
// Before, each opener had to say it was a page and only the channel page did: the chat's magnifier hung a
// computer's panel, cut square at its top, in the middle of a dimmed app.
// Numbers are Discord's (his still, 1376 x 1032, the bar 32). Synthetic messages on a test hub, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, screenBars, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 6; i++) await f.demo.website.send(`Line ${i} of the deploy`)
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const SEARCH = '.app > .search-panel.whole-page'
const open = async (at: string, size = { width: 1376, height: 1032 }) => {
  const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
  await screenBars(p, { top: 32, bottom: 20 })
  await f.go(p, `#/c/${at}`)
  await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
  await p.waitForTimeout(400)
  return p
}
const magnifier = (p: Page) => p.locator('.chat-header [aria-label="Search messages"]:visible').first()
const settled = (p: Page, sel: string) => p.locator(sel).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))).then(() => undefined))
const tabs = (p: Page) => p.locator(`${SEARCH} .search-tab`).evaluateAll((els) => els.map((e) => (e.firstChild?.textContent ?? '').trim()))
const box = (p: Page, sel: string) => p.locator(sel).first().evaluate((el) => {
  const r = el.getBoundingClientRect()
  return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) }
})
test.skipIf(!ready)("an iPad: a thread's Search is Discord's page, line by line", async () => {
  const p = await open(f.demo.thread.id)
  try {
    await magnifier(p).tap()
    await p.locator(SEARCH).waitFor()
    await settled(p, SEARCH)
    expect(await box(p, SEARCH)).toEqual({ left: 0, top: 0, right: 1376, bottom: 1032 })
    expect(await p.locator('.panel-shield').evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor)), 'nothing is dimmed behind a page').toEqual(['rgba(0, 0, 0, 0)'])
    const back = await box(p, `${SEARCH} .panel-back`)
    expect((back.left + back.right) / 2).toBe(24)
    expect(await box(p, `${SEARCH} .search-page-field`)).toEqual({ left: 42, top: 56, right: 1307, bottom: 98 })
    const options = await box(p, `${SEARCH} .search-options`)
    expect((options.left + options.right) / 2).toBe(1340)
    const tab = await box(p, `${SEARCH} .search-tab.on`)
    expect([tab.left, tab.bottom]).toEqual([16, 146])
    expect(await box(p, `${SEARCH} .member-card`)).toMatchObject({ left: 16, top: 197, right: 1360 })
    // A thread has no threads, and Discord's opens on its people.
    expect(await tabs(p)).toEqual(['Members', 'Media', 'Pins', 'Links', 'Files'])
    expect(await p.locator(`${SEARCH} .search-tab.on`).innerText()).toBe('Members')
    // Ready to type, in the place he came from.
    expect(await p.locator(`${SEARCH} .search-chip`).innerText()).toContain('Fix footer on short turns')
    expect(await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search messages')
    await p.locator(`${SEARCH} .panel-back`).tap()
    await p.locator(SEARCH).waitFor({ state: 'detached' })
    expect(await magnifier(p).evaluate((el) => el === document.activeElement), 'focus goes back to what opened it').toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// A thread's page said one person, Search inside it four, everyone of the server (Chat Touch, 22 Dec).
test.skipIf(!ready)("a thread's Search lists who is in the thread, as its own page does", async () => {
  const p = await open(f.demo.thread.id)
  try {
    const read = () => p.evaluate(async (id) => ((await (await fetch(`/client/channels/${id}/thread-members`)).json()) as { user_ids: string[] }).user_ids.length, f.demo.thread.id)
    const inThread = await read()
    const server = await f.hub.twin.prisma.guildMember.count({ where: { guildId: f.demo.website.guildId } })
    expect(inThread).toBeGreaterThan(0)
    expect(server).toBeGreaterThan(inThread)
    await magnifier(p).tap()
    const rows = p.locator(`${SEARCH} .member-card .member`)
    await rows.first().waitFor()
    expect(await rows.count()).toBe(inThread)
  } finally { await p.context().close() }
}, 60_000)

for (const size of [{ width: 1376, height: 1032 }, { width: 1032, height: 1376 }, { width: 834, height: 1194 }]) test.skipIf(!ready)(`an iPad ${size.width} wide: a channel's Search is the same page, and the chip's × widens it to the server`, async () => {
  const p = await open(f.demo.website.id, size)
  try {
    await magnifier(p).tap()
    await p.locator(SEARCH).waitFor()
    await settled(p, SEARCH)
    expect(await box(p, SEARCH)).toEqual({ left: 0, top: 0, right: size.width, bottom: size.height })
    expect(await tabs(p)).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    await p.locator(`${SEARCH} input`).fill('deploy')
    await expect.poll(() => tabs(p)).toEqual(['Messages', 'Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    await p.locator(`${SEARCH} button.result`).first().waitFor()
    await p.locator(`${SEARCH} .search-clear`).tap()
    await p.locator(`${SEARCH} .search-clear`).tap()
    await expect.poll(() => tabs(p)).toEqual(['Recent', 'Members', 'Channels', 'Media', 'Pins', 'Links', 'Files'])
    expect(await p.locator(`${SEARCH} .search-tabs`).evaluate((el) => el.scrollWidth - el.clientWidth), 'every tab is in view').toBeLessThanOrEqual(0)
  } finally { await p.context().close() }
}, 60_000)
