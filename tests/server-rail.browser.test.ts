// The order of the servers in the rail, as Discord's: dragged with a mouse, held and dragged with a finger, or moved
// with the keyboard; a green line shows where one lands, and the order is kept on the hub for all his devices.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
const id: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const name of ['Alpha', 'Bravo', 'Cedar', 'Delta']) id[name] = (await f.hub.store.addGuild(name)).id
  await f.hub.reload()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const tile = (p: Page, name: string) => p.locator(`.rail [data-server="${id[name]}"]`)
const middle = async (p: Page, name: string) => { const r = (await tile(p, name).boundingBox())!; return { x: r.x + r.width / 2, y: r.y + r.height / 2, height: r.height } }
/** The four, in the order shown (the demo's own server stands among them). */
const shown = (p: Page) => p.locator('.rail [data-server]').evaluateAll((els, names) => els.map((el) => names[(el as HTMLElement).dataset['server']!]).filter(Boolean).join(' '), Object.fromEntries(Object.entries(id).map(([name, x]) => [x, name])))
const owner = () => f.hub.options.config.ownerUserId
const kept = async () => (await f.hub.store.serverOrder(owner())).items.map((x) => Object.keys(id).find((n) => id[n] === x)).filter(Boolean).join(' ')
/** Every test starts from this order. */
async function order(...names: string[]) {
  await f.hub.store.changeServerOrder(owner(), (items) => [...names.map((n) => id[n]!), ...items.filter((x) => !names.some((n) => id[n] === x))])
}
async function open(size: Parameters<Fold['page']>[0] = 'desktop', motion = false) {
  const p = await f.page(size)
  if (motion) await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await tile(p, 'Delta').waitFor({ state: 'attached' })
  return p
}

test.skipIf(!behaviour)('a server dragged with the mouse: a line where it lands, its place empty, and the order on every device', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await open('desktop', true), other = await open()
  try {
    expect(await p.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false)
    const from = await middle(p, 'Delta'), to = await middle(p, 'Bravo')
    await p.mouse.move(from.x + 5, from.y + 5)
    await p.mouse.down()
    await p.mouse.move(from.x + 7, from.y + 5)
    expect(await p.locator('.rail-ghost').count()).toBe(0)
    await p.mouse.move(to.x + 5, to.y - 8, { steps: 6 })
    await expect.poll(() => tile(p, 'Bravo').getAttribute('data-drop')).toBe('before')
    expect(await tile(p, 'Delta').getAttribute('data-lifted')).toBe('pointer')
    // The picture is where it was taken: 5 px right of and below its middle.
    const g = (await p.locator('.rail-ghost').boundingBox())!
    expect(Math.abs(g.x + g.width / 2 - to.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(g.y + g.height / 2 - (to.y - 13))).toBeLessThanOrEqual(1)
    // The line lies in the middle of the gap above Bravo.
    const line = await tile(p, 'Bravo').evaluate((el) => { const s = getComputedStyle(el, '::after'); return el.getBoundingClientRect().top + parseFloat(s.top) + parseFloat(s.height) / 2 })
    const above = await tile(p, 'Alpha').evaluate((el) => el.getBoundingClientRect().bottom)
    expect(line).toBeCloseTo((above + to.y - to.height / 2) / 2, 0)
    expect(await shown(p)).toBe('Alpha Bravo Cedar Delta')
    const at = p.url()
    // Let go: the ones it passed glide, and nothing is opened by the lift.
    await p.evaluate(() => { const w = window as any; w.glides = 0; const animate = Element.prototype.animate; Element.prototype.animate = function (...a) { if ((this as HTMLElement).dataset?.['server']) w.glides++; return animate.apply(this, a) } })
    await p.mouse.up()
    expect(await shown(p)).toBe('Alpha Delta Bravo Cedar')
    expect(await p.evaluate(() => (window as any).glides)).toBeGreaterThanOrEqual(2)
    await expect.poll(() => p.locator('.rail-ghost').count()).toBe(0)
    expect(await tile(p, 'Delta').getAttribute('data-lifted')).toBeNull()
    expect(p.url()).toBe(at)
    await expect.poll(kept).toBe('Alpha Delta Bravo Cedar')
    await expect.poll(() => shown(other)).toBe('Alpha Delta Bravo Cedar')
    await other.reload()
    await tile(other, 'Delta').waitFor()
    expect(await shown(other)).toBe('Alpha Delta Bravo Cedar')
    // A press that does not move still opens the server.
    await tile(p, 'Cedar').click()
    await expect.poll(() => tile(p, 'Cedar').getAttribute('aria-current')).toBe('true')
  } finally { await p.context().close(); await other.context().close() }
}, 90_000)

test.skipIf(!behaviour)('Escape, or letting go away from the rail, leaves the order as it was', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await open()
  try {
    const from = await middle(p, 'Alpha'), to = await middle(p, 'Cedar')
    await p.mouse.move(from.x, from.y)
    await p.mouse.down()
    await p.mouse.move(to.x, to.y + 8, { steps: 4 })
    await expect.poll(() => tile(p, 'Cedar').getAttribute('data-drop')).toBe('after')
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.rail-ghost').count()).toBe(0)
    await p.mouse.up()
    await p.mouse.move(from.x, from.y)
    await p.mouse.down()
    await p.mouse.move(to.x + 400, to.y, { steps: 4 })
    await expect.poll(() => p.locator('.rail [data-drop]').count()).toBe(0)
    await p.mouse.up()
    await expect.poll(() => p.locator('.rail-ghost').count()).toBe(0)
    expect(await shown(p)).toBe('Alpha Bravo Cedar Delta')
    expect(await kept()).toBe('Alpha Bravo Cedar Delta')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the keyboard: Ctrl+D takes the server with the focus, arrows and Space place it, and it is said', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await open()
  try {
    const said = p.locator('.rail-said')
    await tile(p, 'Alpha').focus()
    await p.keyboard.press('Control+d')
    expect(await said.innerText()).toMatch(/^Alpha picked up, place \d of \d\./)
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('ArrowDown')
    expect(await tile(p, 'Delta').getAttribute('data-drop')).toBe('before')
    await p.keyboard.press('Space')
    expect(await shown(p)).toBe('Bravo Cedar Alpha Delta')
    expect(await said.innerText()).toMatch(/^Alpha is at place \d of \d/)
    expect(await tile(p, 'Alpha').evaluate((el) => el === document.activeElement)).toBe(true)
    await expect.poll(kept).toBe('Bravo Cedar Alpha Delta')
    await p.keyboard.press('Control+d')
    await p.keyboard.press('ArrowUp')
    await p.keyboard.press('Escape')
    expect(await p.locator('.rail [data-lifted], .rail [data-drop]').count()).toBe(0)
    expect(await shown(p)).toBe('Bravo Cedar Alpha Delta')
    // Without Ctrl+D the keys are what they were: Enter opens it.
    await p.keyboard.press('Enter')
    await expect.poll(() => tile(p, 'Alpha').getAttribute('aria-current')).toBe('true')
  } finally { await p.context().close() }
}, 60_000)

// A finger is a CDP touch, which only Chromium has.
test.skipIf(!behaviour || engine !== 'chromium')('phone: held it shows its menu; moved on from there the menu goes and the server comes along', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await open('phone')
  try {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await tile(p, 'Alpha').waitFor()
    const cdp = await p.context().newCDPSession(p)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const from = await middle(p, 'Alpha'), to = await middle(p, 'Cedar')
    const menu = p.locator('.sheet-layer .sheet')
    await touch('touchStart', from.x, from.y)
    await menu.waitFor()
    // Still held: the menu stays, and so it does as the finger lifts.
    await touch('touchMove', from.x, from.y + 4)
    await touch('touchEnd')
    await p.waitForTimeout(300)
    expect(await menu.count()).toBe(1)
    expect(await p.locator('.rail-ghost').count()).toBe(0)
    await p.keyboard.press('Escape')
    await expect.poll(() => menu.count()).toBe(0)
    await touch('touchStart', from.x, from.y)
    await menu.waitFor()
    const top = await p.locator('.rail').evaluate((el) => el.scrollTop)
    for (let i = 1; i <= 8; i++) await touch('touchMove', from.x, from.y + ((to.y + 8 - from.y) * i) / 8)
    await expect.poll(() => tile(p, 'Cedar').getAttribute('data-drop')).toBe('after')
    await expect.poll(() => menu.count()).toBe(0)
    expect(await p.locator('.rail-ghost').count()).toBe(1)
    expect(await p.locator('.rail').evaluate((el) => el.scrollTop)).toBe(top)
    await touch('touchEnd')
    await expect.poll(() => shown(p)).toBe('Bravo Cedar Alpha Delta')
    await expect.poll(kept).toBe('Bravo Cedar Alpha Delta')
    expect(await p.locator('.rail').getAttribute('data-held')).toBeNull()
    // A finger that moves at once scrolls or does nothing: it never takes a server along.
    await touch('touchStart', from.x, from.y)
    for (let i = 1; i <= 4; i++) await touch('touchMove', from.x, from.y + i * 20)
    expect(await p.locator('.rail-ghost').count()).toBe(0)
    await touch('touchEnd')
    expect(await shown(p)).toBe('Bravo Cedar Alpha Delta')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the hub away, or saying no: the order he made stays shown until it is kept, or goes back', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await f.page('desktop')
  const { away, back } = await hubGap(f, p)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await tile(p, 'Delta').waitFor()
  try {
    await away()
    const drag = async (name: string, over: string, dy: number) => {
      const from = await middle(p, name), to = await middle(p, over)
      await p.mouse.move(from.x, from.y)
      await p.mouse.down()
      await p.mouse.move(to.x, to.y + dy, { steps: 4 })
      await p.mouse.up()
    }
    await drag('Delta', 'Alpha', -8)
    await expect.poll(() => shown(p)).toBe('Delta Alpha Bravo Cedar')
    await drag('Cedar', 'Alpha', -8)
    await p.waitForTimeout(500)
    expect(await shown(p)).toBe('Delta Cedar Alpha Bravo')
    expect(await kept()).toBe('Alpha Bravo Cedar Delta')
    await back()
    await expect.poll(kept, { timeout: 20_000 }).toBe('Delta Cedar Alpha Bravo')
    expect(await shown(p)).toBe('Delta Cedar Alpha Bravo')
    await p.route('**/client/server-order', (route) => route.fulfill({ status: 500, json: { error: 'Not now' } }))
    await drag('Bravo', 'Delta', -8)
    await expect.poll(() => shown(p)).toBe('Delta Cedar Alpha Bravo')
    await p.getByText('The server was not moved.').first().waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a rail longer than the window scrolls as a server is held near its end', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  for (let i = 0; i < 8; i++) await f.hub.store.addGuild(`More ${i}`)
  await f.hub.reload()
  const p = await open({ width: 1200, height: 640 })
  try {
    const rail = p.locator('.rail')
    expect(await rail.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20)
    await rail.evaluate((el) => { el.scrollTop = 0 })
    const from = await middle(p, 'Alpha')
    await p.mouse.move(from.x, from.y)
    await p.mouse.down()
    const foot = await rail.evaluate((el) => el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).scrollPaddingBottom))
    await p.mouse.move(from.x, foot - 10, { steps: 4 })
    await expect.poll(() => rail.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
    await p.mouse.move(from.x, 20, { steps: 4 })
    await expect.poll(() => rail.evaluate((el) => el.scrollTop)).toBe(0)
    await p.keyboard.press('Escape')
    await p.mouse.up()
  } finally { await p.context().close() }
}, 60_000)
