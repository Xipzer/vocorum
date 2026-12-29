// A finger that lies on the screen holds nothing open. Escape closes what is open at its first press, as with no finger there, and
// breaks off only what goes with the finger. And what goes by itself (its message taken away, Back) goes from under the finger, from
// where that had it: it stood there until it was gone in one frame, or came up again. Phone and iPad (one with keys has both), both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { fingerDown, holdRow } from './hold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = { phone: 'phone', iPad: { width: 1180, height: 820 } } as const
const open = async (size: keyof typeof SIZES) => {
  const p = await f.page(SIZES[size], {}, { touch: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  return p
}
const SHEET = '.sheet-layer .sheet'
const box = async (p: Page, what: string) => (await p.locator(what).first().boundingBox())!
const top = async (p: Page, card: string) => Math.round((await box(p, card)).y)
/** Where it stands once it has come to rest. */
const rests = async (p: Page, card: string) => {
  let at = NaN
  await expect.poll(async () => { const was = at; at = await top(p, card); return at === was }, { interval: 120 }).toBe(true)
  return at
}
const gone = (p: Page, card: string) => p.locator(card).first().waitFor({ state: 'detached', timeout: 2500 })
/** The menu of a message of its own, opened by a hold and come to rest. */
const menu = async (p: Page, words: string) => {
  const said = await f.demo.website.send(words), row = p.locator(`#m-${said.id}`)
  await row.getByText(words).waitFor()
  await p.waitForTimeout(400)
  await holdRow(row)
  await p.locator(SHEET).getByText('Copy Text').waitFor()
  return { said, row, at: await rests(p, SHEET) }
}
const middle = async (p: Page, what: string) => {
  const b = await box(p, what)
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + Math.min(b.height / 2, 20)) }
}
/** It goes under the finger, `by` drawn down already and drawn on meanwhile where `on`: down all the way, from where the finger had it. */
const goesDown = async (p: Page, card: string, from: { x: number; y: number }, by: number, go: () => unknown, on = false) => {
  const finger = await fingerDown(p, from)
  if (by) await finger.to({ x: from.x, y: from.y + by })
  const at = await top(p, card)
  await p.evaluate((card) => {
    // Four times as slow, from its very start: a busy computer draws no frame at all of a way of 250 ms.
    const slow = (a: Animation) => { a.playbackRate = 0.25 }, animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, ...how: Parameters<typeof animate>) { const a = animate.apply(this, how); slow(a); return a }
    new MutationObserver(() => document.getAnimations().forEach(slow)).observe(document, { attributes: true, attributeFilter: ['data-leaving'], subtree: true })
    const tops: number[] = [], look = () => {
      const el = document.querySelector(card)
      if (!el) return
      tops.push(Math.round(el.getBoundingClientRect().top))
      requestAnimationFrame(look)
    }
    Object.assign(window, { tops })
    look()
  }, card)
  await go()
  if (on) await finger.to({ x: from.x, y: from.y + by + 80 })
  await gone(p, card)
  await finger.up()
  const { tops, foot } = await p.evaluate(() => ({ tops: (window as unknown as { tops: number[] }).tops, foot: innerHeight }))
  expect(tops[0], 'from where the finger had it').toBeGreaterThanOrEqual(at - 1)
  expect(tops.filter((y, i) => i && y < tops[i - 1]! - 1), `never up again: ${tops.join(' ')}`).toEqual([])
  expect(tops.filter((y) => y > at + 5 && y < foot - 5), `seen on its way: ${tops.join(' ')}`).not.toEqual([])
  expect(await p.evaluate(() => document.documentElement.hasAttribute('data-pulled')), 'no card counts as drawn any more').toBe(false)
}

for (const size of ['phone', 'iPad'] as const) {
  test.skipIf(!behaviour)(`${size}: Escape closes what is open at its first press while a finger lies on it`, async () => {
    const p = await open(size)
    try {
      for (const on of ['.sheet-item', '.grab']) {
        await menu(p, `Escape with a finger on ${on} ${size}`)
        const finger = await fingerDown(p, await middle(p, `${SHEET} ${on}`))
        await p.keyboard.press('Escape')
        await gone(p, SHEET)
        await finger.up()
        expect(p.url(), 'the chat stays').toContain(f.demo.website.id)
      }
      await p.keyboard.press('Control+,')
      const settings = '.settings-layer'
      await p.locator(settings).waitFor()
      await p.waitForTimeout(500)
      const b = await box(p, settings), finger = await fingerDown(p, { x: b.x + b.width / 2, y: b.y + b.height / 2 })
      await p.keyboard.press('Escape')
      await gone(p, settings)
      await finger.up()
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: Escape only breaks off what goes with the finger, and the next one closes it`, async () => {
    const p = await open(size)
    try {
      const { at } = await menu(p, `Drawn down ${size}`), from = await middle(p, `${SHEET} .grab`), finger = await fingerDown(p, from)
      await finger.to({ x: from.x, y: from.y + 60 })
      expect(await top(p, SHEET)).toBeGreaterThan(at + 30)
      await p.keyboard.press('Escape')
      await expect.poll(() => top(p, SHEET)).toBe(at)
      await p.waitForTimeout(400)
      expect(await p.locator(SHEET).count()).toBe(1)
      await p.keyboard.press('Escape')
      await gone(p, SHEET)
      await finger.up()
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: the menu of a message that is taken away goes from under the finger`, async () => {
    const p = await open(size)
    try {
      for (const [how, by, on] of [['held still', 0, false], ['drawn down', 60, false], ['drawn on as it goes', 0, true]] as const) {
        const { said, row } = await menu(p, `Taken away, ${how}, ${size}`)
        await goesDown(p, SHEET, await middle(p, `${SHEET} .grab`), by, () => said.delete(), on)
        await expect.poll(() => row.count()).toBe(0)
      }
    } finally { await p.context().close() }
  }, 60_000)
}

const list = async (p: Page) => { if (!await p.locator('.sidebar.open').count()) await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(500) }
const CARDS: Array<[string, string, (p: Page) => Promise<unknown>]> = [
  ['the page of a channel', SHEET, (p) => p.locator('.app > .chat .chat-title').first().tap()],
  ['the settings of a channel', '.settings-layer', async (p) => { await list(p); await holdRow(p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`)); await p.getByRole('menuitem', { name: 'Edit Channel' }).tap() }],
  ['a dialog', '.overlay > .modal', async (p) => { await list(p); await p.locator('.side-title').first().tap(); await p.getByRole('menuitem', { name: 'Create Channel' }).tap() }],
  ['a panel', '.machines-panel', async (p) => { await list(p); await p.locator('.user-panel > .machines-button').tap() }],
  ['the drawer of +', '.attach-sheet', (p) => p.getByRole('button', { name: 'Add to message' }).tap()],
]
for (const [what, card, enter] of CARDS) test.skipIf(!behaviour)(`phone: ${what}, half drawn off as Back closes it, goes on from there`, async () => {
  const p = await open('phone')
  try {
    await enter(p)
    await p.locator(card).first().waitFor()
    await rests(p, card)
    await goesDown(p, card, await middle(p, card), 60, () => p.evaluate(() => history.back()))
  } finally { await p.context().close() }
}, 60_000)
