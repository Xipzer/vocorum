// The box that had the keyboard has it in the next page too, when a page moves to a new build (web/src/keyboard-back.ts): where his
// caret was, and with the words he had marked.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFresh, type Fresh, type InApp } from './fresh-kit.ts'

let fresh: Fresh
beforeAll(async () => { if (ready) fresh = await startFresh() }, 90_000)
afterAll(async () => { await fresh?.stop() })

const BOX = '.chat .composer textarea', SEARCH = '.sidebar .search input', EDIT = '.edit-box textarea'
/** With no features it moves as a page in a browser does: once it is hidden, also from under words in a box. */
const open = (name: string, features: string[] = []) => fresh.inApp(name, features, { computer: true })
const moves = async (app: InApp) => {
  await app.fetched(8)
  await app.reconnect()
  await app.hidden(true)
  await expect.poll(() => app.loads(), { timeout: 15_000 }).toBe(1)
  await app.page.locator('.messages .message').first().waitFor({ state: 'attached' })
}
const mark = (page: Page, box: string, from: number, to: number) => page.locator(box).evaluate((el: HTMLTextAreaElement, [from, to]) => { el.focus(); el.setSelectionRange(from!, to!) }, [from, to])
/** What has the keyboard, and the words marked in it. */
const inUse = (page: Page) => page.evaluate(() => {
  const el = document.activeElement
  return el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? [el.closest('.edit-box') ? 'edit' : el.closest('.sidebar') ? 'search' : 'message', el.value, el.selectionStart, el.selectionEnd] : null
})
const comesBack = async (app: InApp) => {
  await app.hidden(false)
  await app.page.waitForTimeout(300)
}

test.skipIf(!ready)('in the message box he goes on where he was, over the words he had marked', async () => {
  const app = await open('keys-message')
  const { page } = app
  try {
    await page.locator(BOX).fill('one two three')
    await mark(page, BOX, 4, 7)
    await moves(app)
    await comesBack(app)
    expect(await inUse(page)).toEqual(['message', 'one two three', 4, 7])
    await page.keyboard.type('2')
    expect(await page.locator(BOX).inputValue()).toBe('one 2 three')
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('in the search he goes on in the search, with its words', async () => {
  const app = await open('keys-search')
  const { page } = app
  try {
    await page.locator(SEARCH).fill('web')
    await mark(page, SEARCH, 1, 1)
    await moves(app)
    await comesBack(app)
    expect(await inUse(page)).toEqual(['search', 'web', 1, 1])
    await page.keyboard.type('x')
    expect([await page.locator(SEARCH).inputValue(), await page.locator(BOX).inputValue()]).toEqual(['wxeb', ''])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('a message he was editing is open again, and he goes on in it', async () => {
  const app = await open('keys-edit')
  const { page } = app
  try {
    await page.locator(BOX).fill('the pots are red')
    await page.keyboard.press('Enter')
    await page.locator('.messages .message:not(.local)', { hasText: 'the pots are red' }).waitFor()
    await page.waitForTimeout(1_000)
    await page.keyboard.press('ArrowUp')
    await page.locator(EDIT).fill('the pots are blue')
    await mark(page, EDIT, 4, 8)
    await moves(app)
    await comesBack(app)
    await expect.poll(() => inUse(page), { timeout: 5_000 }).toEqual(['edit', 'the pots are blue', 4, 8])
    await page.keyboard.type('jars')
    expect([await page.locator(EDIT).inputValue(), await page.locator(BOX).inputValue()]).toEqual(['the jars are blue', ''])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('in the app, which moves while he is away: the empty message box has the keyboard as he comes back', async () => {
  const app = await open('keys-app', ['resumed'])
  const { page } = app
  try {
    await page.locator(BOX).click()
    await app.fetched(8)
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 15_000 }).toBe(1)
    await page.locator('.messages .message').first().waitFor({ state: 'attached' })
    await comesBack(app)
    expect(await inUse(page)).toEqual(['message', '', 0, 0])
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('nothing takes the keyboard where nothing had it, nor once he has pressed elsewhere meanwhile', async () => {
  const app = await open('keys-elsewhere')
  const { page } = app
  try {
    await page.locator(BOX).fill('one two three')
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await moves(app)
    await comesBack(app)
    await page.waitForTimeout(1_000)
    expect(await inUse(page)).toBeNull()
    await mark(page, BOX, 4, 7)
    let go = () => {}
    const held = new Promise<void>((resolve) => { go = resolve })
    await page.route(/\/client\/state\b/, async (r) => { await held; await r.continue().catch(() => {}) })
    await app.fetched(9)
    await app.reconnect()
    await app.hidden(true)
    await expect.poll(() => app.loads(), { timeout: 15_000 }).toBe(2)
    await app.hidden(false)
    await page.mouse.click(700, 300)
    go()
    await page.locator('.messages .message').first().waitFor()
    await page.waitForTimeout(1_500)
    expect(await inUse(page)).toBeNull()
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('a page that was to end and stayed leaves nothing behind for a later one', async () => {
  const app = await fresh.inApp('keys-stayed', [], { computer: true })
  const { page } = app
  try {
    // What such a page had noted.
    await page.locator(BOX).fill('one two three')
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur()
      sessionStorage.setItem('keyboard:had', JSON.stringify({ url: location.hash, box: 'message', long: 13, from: 4, to: 7, way: 'none', lent: false }))
    })
    await moves(app)
    await comesBack(app)
    await page.waitForTimeout(1_000)
    expect(await inUse(page)).toBeNull()
  } finally { await app.ctx.close() }
}, 60_000)

test.skipIf(!ready)('on a phone the keys stay down', async () => {
  const app = await fresh.inApp('keys-phone', [])
  const { page } = app
  try {
    await page.locator(BOX).fill('one two three')
    await moves(app)
    await comesBack(app)
    await page.waitForTimeout(1_000)
    expect([await inUse(page), await page.locator(BOX).inputValue()]).toEqual([null, 'one two three'])
  } finally { await app.ctx.close() }
}, 60_000)
