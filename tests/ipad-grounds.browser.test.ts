// An iPad shows Discord's iPad app, which is its iPhone app on a larger screen: a sheet's cards are
// lighter than the sheet and its grip shows, and a whole page lies one step over the chat's ground, with
// no line down the screen's edge (Discord's iPad stills of 12 and 22 Dec: sheet and page #242429, cards
// #2d2d32, words #fbfbfb, times #96979e). Ours gave an iPad a computer's colours, whose cards are darker
// than the sheet: a theme's touch colours were asked for by width. Discord's themes, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('Line of the deploy')
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const IPAD = { width: 1376, height: 1032 }, PHONE = { width: 390, height: 844 }
const open = async (size: { width: number; height: number }, theme: string) => {
  const p = await f.page(size, { theme }, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
  await p.locator('.chat .message').first().waitFor()
  return p
}
const TOKENS = ['--sheet', '--group', '--group-line', '--menu-bg', '--menu-rule', '--time-text', '--members-head', '--message-text', '--channel-link']
const tokens = (p: Page) => p.evaluate((names) => {
  const s = getComputedStyle(document.documentElement)
  return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n).trim()]))
}, TOKENS)
/** A colour's lightness, 0 to 255, of what an element is painted with. */
const paint = (p: Page, sel: string, of: 'backgroundColor' | 'color' = 'backgroundColor') => p.locator(sel).filter({ visible: true }).first().evaluate((el, of) => {
  const [r = 0, g = 0, b = 0] = (getComputedStyle(el)[of].match(/[\d.]+/g) ?? []).map(Number)
  return { rgb: `${r},${g},${b}`, light: Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b) }
}, of)

for (const theme of ['dark', 'ash', 'onyx', 'light']) test.skipIf(!ready)(`${theme}: an iPad's sheets, menus and words have the iPhone app's colours`, async () => {
  const phone = await open(PHONE, theme), ipad = await open(IPAD, theme)
  try {
    expect(await tokens(ipad)).toEqual(await tokens(phone))
  } finally { await phone.context().close(); await ipad.context().close() }
}, 60_000)

test.skipIf(!ready)('dark, an iPad: a sheet, its cards and its grip, a whole page and the words are Discord\'s', async () => {
  const p = await open(IPAD, 'dark')
  try {
    expect((await paint(p, '.chat .message .content, .chat .message .markdown', 'color')).rgb).toBe('251,251,251')
    expect((await paint(p, '.chat .message-time', 'color')).rgb).toBe('150,151,158')
    const line = p.locator('.chat .message', { hasText: 'Line of the deploy' }).first()
    const at = (await line.boundingBox())!
    await line.dispatchEvent('contextmenu', { clientX: at.x + 80, clientY: at.y + at.height / 2, button: 2 })
    await p.locator('.sheet-layer .sheet-group').first().waitFor()
    const [sheet, card, grip] = [await paint(p, '.sheet-layer .sheet'), await paint(p, '.sheet-layer .sheet-group'), await paint(p, '.sheet-layer .grab')]
    expect(sheet.rgb).toBe('36,36,41')
    expect(card.rgb).toBe('45,45,50')
    expect(grip.light - sheet.light, 'the grip shows on the sheet').toBeGreaterThanOrEqual(20)
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    for (const [from, page] of [['.chat-header .chat-title', '.channel-panel'], ['.user-panel > .inbox-button', '.inbox-panel']] as const) {
      await p.locator(from).filter({ visible: true }).first().tap()
      expect((await paint(p, `${page}.whole-page`)).rgb, page).toBe('36,36,41')
      expect(await p.locator(`${page}.whole-page`).evaluate((el) => getComputedStyle(el, '::before').content), `${page}: no line down the screen's edge`).toBe('none')
      await p.locator(`${page}.whole-page > .panel-head > .panel-back`).tap()
      await p.locator(page).waitFor({ state: 'detached' })
    }
  } finally { await p.context().close() }
}, 60_000)
