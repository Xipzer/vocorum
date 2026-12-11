// An iPad's chat header, as Discord's there: the glyph, the whole name and a ›, a tap on it opens
// the options; Search alone at the right; the rest of the buttons are in the options.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Vocorum ideas and daily digest' })
  await t.send('First note.')
  thread = t.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: the header keeps the whole title, Search alone at the right, a tap on the title opens the channel's page and its More the options`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${thread}`)
    const title = p.locator('.chat-header .chat-title')
    await title.waitFor()
    expect(await title.locator('.title-text').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    expect(await title.evaluate((el) => [...el.querySelectorAll('svg')].map((g) => getComputedStyle(g).display !== 'none'))).toEqual([true, true])
    const shown = await p.locator('.chat-header button').evaluateAll((all) => all.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getAttribute('aria-label')))
    expect(shown).toEqual(['Vocorum ideas and daily digest: options', 'Search messages'])
    // The channel's own page, as Discord's; the rest of the options are under its More.
    await title.tap()
    await p.locator('.channel-panel').waitFor()
    await p.getByRole('button', { name: 'More options' }).tap()
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    // What left the header is here.
    for (const name of ['Threads', 'Notifications', 'Pinned messages', 'Members']) expect(await sheet.getByRole('menuitem', { name }).count()).toBe(1)
    await p.context().close()
  }, 60_000)
}
