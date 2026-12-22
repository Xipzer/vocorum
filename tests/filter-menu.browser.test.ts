import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { settle } from './touch-kit.ts'

// The list's filter by status and a forum's by tag: one menu, a sheet under a finger. He ticks several rows in it, and a
// tap beside it closes it and does nothing else. The rows were 32pt high, and that tap also opened the thread it fell on.
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const menu = '.mark-options, .sheet-layer:not([data-leaving]) .sheet'
for (const [name, view, options] of [['iPhone', 'phone', { touch: true, ios: true }], ['iPad', { width: 1376, height: 1032 }, { touch: true, ios: true }]] as const)
  describe.skipIf(!ready)(name, () => {
    test('a tap beside the filter closes it and opens nothing', async () => {
      const p = await f.page(view, {}, options)
      try {
        await f.go(p, `#/c/${f.demo.kimaki.id}`)
        if (name === 'iPhone') await p.locator('.chat-header .menu').first().tap()
        await settle(p)
        await p.locator('.side-filter .mark-trigger').tap()
        await p.locator(menu).waitFor()
        await settle(p)
        const box = (await p.locator(menu).boundingBox())!
        // A row of the list with nothing of the menu over it.
        const beside = await p.locator('.sidebar .channel-list [data-nav]').evaluateAll((all, m) => {
          for (const el of all) {
            const r = el.getBoundingClientRect(), x = r.left + 50, y = r.top + r.height / 2
            if (y > 130 && y < innerHeight - 130 && !(x > m.x - 4 && x < m.x + m.width + 4 && y > m.y - 4 && y < m.y + m.height + 4)) return { x, y }
          }
          return null
        }, box)
        expect(beside).not.toBeNull()
        const at = p.url()
        await p.touchscreen.tap(beside!.x, beside!.y)
        await p.locator(menu).waitFor({ state: 'detached' })
        await settle(p)
        expect(p.url()).toBe(at)
        if (name === 'iPhone') expect(await p.locator('.sidebar.open').count()).toBe(1)
      } finally { await p.context().close() }
    }, 60_000)

    test('its rows are high enough for a finger, and it stays while he ticks them', async () => {
      const p = await f.page(view, {}, options)
      try {
        await f.go(p, `#/c/${f.demo.kimaki.id}`)
        if (name === 'iPhone') await p.locator('.chat-header .menu').first().tap()
        await settle(p)
        await p.locator('.side-filter .mark-trigger').tap()
        const rows = p.locator(menu).locator('label, [role=menuitemcheckbox]')
        await rows.first().waitFor()
        await settle(p)
        expect(Math.min(...await rows.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(44)
        // The mark of a status is a whole dot, not the half that shows at the edge of the list.
        expect(await rows.locator('.mark-swatch').evaluateAll((all) => all.map((el) => [el.clientWidth + 2 * el.clientLeft, el.clientHeight + 2 * el.clientTop, getComputedStyle(el).borderTopLeftRadius]))).toEqual(Array(5).fill([10, 10, '50%']))
        // The line between two rows begins where the row does, and not a third of the way in as where rows have an icon.
        if (name === 'iPhone') expect(await rows.evaluateAll((all) => all.slice(2).map((el) => Math.round(parseFloat(getComputedStyle(el, '::before').left) - (el.firstElementChild!.getBoundingClientRect().left - el.getBoundingClientRect().left))))).toEqual([0, 0, 0, 0])
        // A tick is as dark on the accent as the bar for "some of them" is.
        expect(await rows.evaluateAll((all) => all.filter((el) => getComputedStyle(el.querySelector('.sheet-check svg')!).color !== getComputedStyle(el.querySelector('.sheet-check')!).color).length)).toBe(0)
        const ticks = () => rows.evaluateAll((all) => all.map((el) => el.getAttribute('aria-checked')))
        expect(await ticks()).toEqual(['true', 'true', 'true', 'true', 'true', 'true'])
        await rows.filter({ hasText: 'Working' }).tap()
        await rows.filter({ hasText: 'Quiet' }).tap()
        expect(await ticks()).toEqual(['mixed', 'false', 'true', 'true', 'true', 'false'])
        await rows.filter({ hasText: 'All statuses' }).tap()
        expect(await ticks()).toEqual(['true', 'true', 'true', 'true', 'true', 'true'])
      } finally { await p.context().close() }
    }, 60_000)
  })

test.skipIf(!ready)('computer: the keyboard ticks its rows, and Escape gives the key back to the control', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const control = p.locator('.side-filter .mark-trigger')
    await control.focus()
    await p.keyboard.press('Enter')
    const rows = p.getByRole('menuitemcheckbox')
    await rows.first().waitFor()
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Enter')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Space')
    expect(await rows.evaluateAll((all) => all.map((el) => el.getAttribute('aria-checked')))).toEqual(['mixed', 'false', 'false', 'true', 'true', 'true'])
    await p.keyboard.press('Escape')
    await p.getByRole('menu').waitFor({ state: 'detached' })
    expect(await control.evaluate((el) => el === document.activeElement)).toBe(true)
    expect(await control.getAttribute('data-filtered')).toBe('true')
  } finally { await p.context().close() }
}, 60_000)
