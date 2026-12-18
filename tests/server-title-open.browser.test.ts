// The server name opens the server's menu, as Discord's: while the menu is open the name keeps its
// pill and says so (aria-expanded), and on a computer its chevron turns up; closed, both go back.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const look = (p: Page) => p.locator('.sidebar .side-title').first().evaluate(el => ({
  expanded: el.getAttribute('aria-expanded'),
  pill: getComputedStyle(el.querySelector('.side-title-pill')!).backgroundColor,
  turned: getComputedStyle(el.querySelector('.side-title-pill > svg')!).transform,
}))

for (const way of ['click', 'Enter', 'right click'] as const) test.skipIf(!behaviour)(`a computer: the server name shows its menu is open (${way})`, async () => {
  const p = await f.page({ width: 1600, height: 1000 }, { theme: 'dark' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const title = p.locator('.sidebar .side-title').first()
    const menu = p.locator('.sheet-layer .sheet')
    await p.waitForTimeout(500)
    const shut = await look(p)
    expect(shut).toMatchObject({ expanded: 'false', turned: 'none' })
    if (way === 'click') await title.click()
    else if (way === 'right click') await title.click({ button: 'right' })
    else { await title.focus(); await p.keyboard.press('Enter') }
    await menu.waitFor()
    await p.mouse.move(800, 600)
    const open = await look(p)
    console.log('measure', engine, way, JSON.stringify({ shut, open }))
    expect(open.expanded).toBe('true')
    expect(open.pill).not.toBe(shut.pill)
    expect(open.turned).not.toBe('none')
    // Another menu (a channel's) is not the server name's.
    await p.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    expect(await look(p)).toEqual(shut)
    await p.locator('.sidebar .channel-list .channel').first().click({ button: 'right' })
    await menu.waitFor()
    expect((await look(p)).expanded).toBe('false')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: the open menu holds the pill; the chevron that leads on does not turn', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const title = p.locator('.sidebar.open .side-title').first()
    await title.tap()
    await p.locator('.sheet-layer .sheet').waitFor()
    const open = await title.evaluate(el => ({ expanded: el.getAttribute('aria-expanded'), turned: getComputedStyle(el.querySelector('.side-title-pill > svg')!).transform }))
    expect(open).toEqual({ expanded: 'true', turned: 'none' })
  } finally { await p.context().close() }
}, 60_000)
