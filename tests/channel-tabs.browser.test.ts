// A channel's tabs read the same on its page and in Search within it: one order, Members first, after
// Search's Recent and, with words typed, after Messages in Recent's place; the chosen tab is always wholly in view in its strip, on a
// 390pt phone too; and a machine's own bot has one name in every list of people. Synthetic messages on
// a test hub; the phone opened as the iPhone app, Discord Dark, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 6; i++) await f.demo.website.send(`Line ${i} of the deploy`)
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const phone = async (width = 390) => {
  const p = await f.page({ width, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
  await p.waitForTimeout(400)
  return p
}
const names = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).evaluateAll(els => els.map(e => (e.firstChild?.textContent ?? e.textContent ?? '').trim()))
const search = async (p: Page) => {
  await p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap()
  await p.locator('.search-panel .search-tab').first().waitFor()
  await p.waitForTimeout(300)
}
const type = async (p: Page, words: string) => {
  await p.locator('.search-panel input').first().fill(words)
  await p.keyboard.press('Enter')
  await p.locator('.search-panel .search-tab', { hasText: 'Messages' }).first().waitFor()
  await p.waitForTimeout(500)
}
// How much of a tab lies outside its strip's visible box, in points (0 when wholly in view).
const outside = (p: Page, label: string) => p.locator('.search-panel .search-tab', { hasText: label }).first().evaluate((tab) => {
  const strip = tab.closest('.search-tabs')!.getBoundingClientRect(), r = tab.getBoundingClientRect()
  return Math.round(Math.max(0, strip.left - r.left) + Math.max(0, r.right - Math.min(strip.right, innerWidth)))
})

test.skipIf(!ready)("a phone: Search in a channel has its page's tabs in its page's order, Messages first once he types", async () => {
  const p = await phone()
  try {
    await p.locator('.chat-header .chat-title').filter({ visible: true }).first().tap()
    await p.locator('.channel-page-tabs [role=tab]').first().waitFor()
    const page = await names(p, '.channel-page-tabs [role=tab]')
    await p.goBack()
    await p.locator('.panel-sheet').waitFor({ state: 'detached' })
    await search(p)
    expect(await names(p, '.search-panel .search-tab')).toEqual(['Recent', ...page])
    await type(p, 'deploy')
    expect(await names(p, '.search-panel .search-tab')).toEqual(['Messages', ...page])
    // Members, which the strip used to push off a 390pt screen, is wholly in view.
    expect(await outside(p, 'Members')).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a narrow phone: the tab he chose stays wholly in view when words change the strip under it', async () => {
  // 320pt: with words typed, the strip is wider than the screen in any order.
  const p = await phone(320)
  try {
    await search(p)
    await p.locator('.search-panel .search-tab', { hasText: 'Threads' }).first().tap()
    await p.waitForTimeout(300)
    expect(await outside(p, 'Threads')).toBe(0)
    // Words put Messages at the strip's start and push Threads along; it stays chosen, and in view.
    await type(p, 'deploy')
    await expect.poll(() => p.locator('.search-panel .search-tab.on').first().innerText()).toBe('Threads')
    expect(await outside(p, 'Threads')).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a phone: a machine's bot has the same name in Search's Members as in the channel's", async () => {
  const p = await phone()
  try {
    await p.locator('.chat-header .chat-title').filter({ visible: true }).first().tap()
    await p.locator('.panel-sheet .member').first().waitFor()
    const listed = (await names(p, '.panel-sheet .member .member-line > b')).sort()
    await p.goBack()
    await p.locator('.panel-sheet').waitFor({ state: 'detached' })
    await search(p)
    // Search opens on Recent (its Suggested channels are .search-place rows too): Members is picked.
    await p.locator('.search-panel .search-tab', { hasText: 'Members' }).first().tap()
    await p.locator('.search-panel .search-head', { hasText: /^Online/ }).waitFor()
    expect((await names(p, '.search-panel .member-card .member .member-line > b')).sort()).toEqual(listed)
    expect(listed).toContain('Workstation')
  } finally { await p.context().close() }
}, 60_000)
