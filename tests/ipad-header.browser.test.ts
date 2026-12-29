// An iPad's chat header, as Discord's there: the glyph, the whole name and a ›, a tap on it opens
// the options; Workspace and Search at the right; the rest of the buttons are in the options.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, engine, overlayOn, ready, safeArea, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour ideas and daily digest' })
  await t.send('First note.')
  thread = t.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`iPad app, ${theme}: keep the rail, title and draft usable across rotation and Split View`, async () => {
    const p = await f.page({ width: 820, height: 1180 }, { theme }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${thread}`)
      await overlayOn(p)
      const box = p.locator('.composer textarea')
      const title = p.locator('.chat-header .chat-title')
      await box.fill('Keep this draft')
      for (const [width, height, bar, keyboard] of [[820, 1180, 24, 350], [1180, 820, 32, 290], [600, 820, 24, 260], [768, 1024, 24, 0]] as const) {
        const top = engine === 'chromium' ? bar : 0
        await p.setViewportSize({ width, height })
        if (top) await safeArea(p, { top, bottom: 20 })
        await appKeyboard(p, keyboard)
        await expect.poll(() => box.evaluate(el => Math.round(el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(height - keyboard)
        expect(await box.inputValue()).toBe('Keep this draft')
        const header = (await p.locator('.chat-header').boundingBox())!
        if (width < 768) {
          // The list lies beneath the chat, where a swipe back uncovers it: the chat covers all of it, and no press reaches it.
          expect(await p.locator('.app > .chat').evaluate((el) => { const b = el.getBoundingClientRect(); return [b.left, b.right] })).toEqual([0, width])
          expect(await p.evaluate(({ width, height }) => {
            const reached: string[] = []
            for (let x = 1; x < width; x += 20) for (let y = 1; y < height; y += 20) if (document.elementFromPoint(x, y)?.closest('.sidebar')) reached.push(`${x},${y}`)
            return reached
          }, { width, height })).toEqual([])
          expect(header.width).toBe(width)
          continue
        }
        const side = (await p.locator('.sidebar').boundingBox())!
        expect(header.x, 'beside the line that ends the list').toBe(side.x + side.width + 1)
        expect.soft((await p.locator('.sidebar .rail').boundingBox())!.y, 'scrolling servers stay below the clock').toBeGreaterThanOrEqual(top)
        // Beside the list on the narrowest iPad a long name ends in its dots.
        expect(await title.locator('.title-text').evaluate(el => Math.min(el.scrollWidth, 220) <= el.clientWidth)).toBe(true)
        expect.soft(await title.evaluate(el => {
          const r = el.closest('.chat-titles')!.getBoundingClientRect()
          return r.height >= 44 && [1, r.height - 1].every(dy => el.contains(document.elementFromPoint(r.left + 40, r.top + dy)))
        }), 'the name and the line under it are one touch target, 44pt tall').toBe(true)
      }
      await title.tap()
      const page = p.locator('.app > .channel-panel')
      await page.waitFor()
      expect(await page.getByRole('tab').allInnerTexts()).toEqual(['Agent', 'Members', 'Media', 'Pins', 'Links', 'Files'])
    } finally { await p.context().close() }
  }, 60_000)
}

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: the header keeps the whole title, Talk, Workspace and Search at the right, a tap on the title opens the channel's page and its More the options`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${thread}`)
    const title = p.locator('.chat-header .chat-title')
    await title.waitFor()
    expect(await title.locator('.title-text').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    expect(await title.evaluate((el) => [...el.querySelectorAll('svg')].map((g) => getComputedStyle(g).display !== 'none'))).toEqual([true, true])
    const shown = await p.locator('.chat-header button').evaluateAll((all) => all.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getAttribute('aria-label')))
    expect(shown).toEqual(['Harbour ideas and daily digest: options', 'Talk', 'Workspace', 'Search messages'])
    // The channel's own page, as Discord's; the rest of the options are under its More.
    await title.tap()
    await p.locator('.channel-panel').waitFor()
    await p.getByRole('button', { name: 'More options' }).tap()
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    // What left the header is on the page (its agent, Members and Pins its tabs, Notifications and Search at its top), and
    // what the page has no place for is here.
    for (const name of ['Agent', 'Members', 'Pins']) expect(await p.locator('.channel-panel').getByRole('tab', { name }).count()).toBe(1)
    for (const name of ['Notifications', 'Search']) expect(await p.locator('.channel-panel .panel-head').getByRole('button', { name }).count()).toBe(1)
    expect(await sheet.getByRole('menuitem', { name: 'Threads', exact: true }).count()).toBe(1)
    await p.context().close()
  }, 60_000)
}
