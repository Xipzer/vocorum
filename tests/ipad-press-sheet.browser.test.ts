// An iPad, as Discord's there: what a long press opens is a sheet card, centred and of a fixed
// width with the page dimmed behind it, not a menu at the finger. It is the Sheet's own rule for
// a sheet opened at a point on a touch tablet, so every long press has it: a channel's row (headed
// by the server's picture and the channel's name), a thread's row, a message, a reaction.

import type { CDPSession, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Live deal board' })
  await t.send('First note.')
  await (await f.demo.kimaki.send('Shipped.')).react('🎉')
  thread = t.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function hold(p: Page, cdp: CDPSession, selector: string) {
  const b = (await p.locator(selector).first().boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
  await p.locator('.sheet-layer .sheet').waitFor()
  await p.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.waitForTimeout(500)
}
// The open sheet: whether it is the centred card, and where it stands. A long one reaches under the foot of the glass until
// it is drawn up (tests/ipad-parts), so its foot is the glass's.
const card = (p: Page) => p.locator('.sheet-layer .sheet').evaluate((el) => {
  const r = el.getBoundingClientRect(), layer = el.closest('.sheet-layer')!
  return { card: layer.matches('.phone.tablet'), width: Math.round(r.width), centre: Math.round(r.left + r.width / 2), bottom: Math.min(innerHeight, Math.round(r.bottom)), dim: getComputedStyle(layer, '::before').backgroundColor !== 'rgba(0, 0, 0, 0)' }
})

for (const size of [{ width: 1376, height: 1032 }, { width: 1032, height: 1376 }, { width: 834, height: 1210 }]) {
  // Its long presses are touches sent through CDP, which only Chromium has.
  test.skipIf(!behaviour || engine !== 'chromium')(`iPad ${size.width}x${size.height}: a long press on a channel, a thread, a message and a reaction each opens a centred sheet card`, async () => {
    const p = await f.page(size, {}, { touch: true })
    const cdp = await p.context().newCDPSession(p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.messages .message').first().waitFor()
    // Discord's iPad sheet is 500pt wide either way up (its stills of 12 Dec, 1376 and 1032 wide).
    const wide = 500
    const shape = { card: true, width: wide, centre: size.width / 2, bottom: size.height, dim: true }
    // A channel's row: the server's picture and the channel's name at its head, Threads among its rows.
    await hold(p, cdp, `.sidebar [data-nav="${f.demo.kimaki.id}"]`)
    const sheet = p.locator('.sheet-layer .sheet')
    expect(await card(p)).toEqual(shape)
    expect(await sheet.locator('.sheet-title').innerText()).toBe('#kimaki')
    expect(await sheet.locator('.sheet-badge .sheet-guild').evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] })).toEqual([48, 48])
    expect(await sheet.getByRole('menuitem', { name: 'Threads', exact: true }).count()).toBe(1)
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    // A thread's row. Read and idle, it is behind #kimaki's "N older" (LIST-009): unfolded first.
    await p.locator('.sidebar .channel.older[aria-label*="#kimaki"]').tap()
    await hold(p, cdp, `.sidebar [data-nav="${thread}"]`)
    expect(await card(p)).toEqual(shape)
    expect(await sheet.locator('.sheet-title').innerText()).toBe('Live deal board')
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    // A message: the phone's sheet (its reactions first), centred.
    await hold(p, cdp, '.messages .message .markdown')
    expect(await card(p)).toMatchObject({ card: true, width: wide, centre: size.width / 2, dim: true })
    expect(await sheet.locator('.sheet-lead .sheet-quick').count()).toBeGreaterThan(0)
    // A reaction: who reacted. (Its own width for a phone undid the card's: a strip 206 wide, left of the middle.)
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    await hold(p, cdp, '.messages .message .reaction')
    expect(await p.locator('.sheet.reactions-sheet').count()).toBe(1)
    expect(await card(p)).toMatchObject({ card: true, width: wide, centre: size.width / 2, dim: true })
    // A menu opened from a control in a chat's own page fills the screen as that page does (his ruling,
    // 20 Dec), over the page: Back is to the page. ipad-forms.browser has its rows.
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await sheet.waitFor()
    await expect.poll(async () => { const r = (await sheet.boundingBox())!; return [r.x, r.y, r.width, r.height].map(Math.round) }).toEqual([0, 0, size.width, size.height])
    expect(await p.locator('.channel-panel').count(), 'the page is still behind it').toBe(1)
    await p.context().close()
  }, 60_000)
}

test.skipIf(!behaviour)('a computer: a right click on a channel is still a menu at the pointer', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).click({ button: 'right' })
  await p.locator('.sheet-layer .sheet').waitFor()
  const at = await card(p)
  expect(at.card).toBe(false)
  expect(at.width).toBeLessThan(320)
  await p.context().close()
}, 60_000)
