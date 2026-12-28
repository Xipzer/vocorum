// The order of the servers in the rail, as Discord's: dragged with a mouse, held and dragged with a finger, or moved
// with the keyboard; a green line shows where one lands, and the order is kept on the hub for all his devices.
// One server on another makes a folder, which opens and closes, has a name and a colour, and goes with its last server.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { held, watchHeld } from './holds-kit.ts'
import { hubGap } from './hub-gap.ts'
import { isFolder } from '../src/server-order.ts'

let f: Fold
const id: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  for (const name of ['Alpha', 'Bravo', 'Cedar', 'Delta']) id[name] = (await f.hub.store.addGuild(name)).id
  await f.hub.reload()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const tile = (p: Page, name: string) => p.locator(`.rail [data-server="${id[name]}"]`)
const middle = async (p: Page, name: string) => { const r = (await tile(p, name).boundingBox())!; return { x: r.x + r.width / 2, y: r.y + r.height / 2, height: r.height } }
/** The four, in the order shown (the demo's own server stands among them). */
const shown = (p: Page) => p.locator('.rail [data-server]').evaluateAll((els, names) => els.map((el) => names[(el as HTMLElement).dataset['server']!]).filter(Boolean).join(' '), Object.fromEntries(Object.entries(id).map(([name, x]) => [x, name])))
const owner = () => f.hub.options.config.ownerUserId
const called = (x: string) => Object.keys(id).find((n) => id[n] === x)
/** A folder in brackets. */
const kept = async () => (await f.hub.store.serverOrder(owner())).items.map((x) => (isFolder(x) ? `[${x.servers.map(called).join(' ')}]` : called(x))).filter(Boolean).join(' ')
/** Every test starts from this order. */
async function order(...names: Array<string | string[]>) {
  const servers = Object.values(id)
  await f.hub.store.changeServerOrder(owner(), (items) => [
    ...names.map((n, i) => (typeof n === 'string' ? id[n]! : { id: `folder00${i}`, name: null, color: null, servers: n.map((x) => id[x]!) })),
    ...items.filter((x) => !isFolder(x) && !servers.includes(x)),
  ])
}
async function open(size: Parameters<Fold['page']>[0] = 'desktop') {
  const p = await f.page(size)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await tile(p, 'Delta').waitFor({ state: 'attached' })
  return p
}

for (const size of ['desktop', 'phone', { width: 1032, height: 1376 }] as const) test.skipIf(!behaviour)(`${typeof size === 'string' ? size : 'iPad'}: nothing between two servers is empty, also in a folder and round it`, async () => {
  await order('Alpha', ['Bravo', 'Cedar'], 'Delta')
  const p = await open(size)
  try {
    if (size === 'phone') { await p.getByRole('button', { name: 'Channels' }).first().tap(); await p.locator('.sidebar.open').waitFor() }
    await p.locator('.rail [data-folder] > .rail-item').first().click()
    await tile(p, 'Cedar').waitFor()
    await atRest(p, '.rail')
    const gaps = await p.locator('.rail .rail-item:visible').evaluateAll((all) => all.slice(1).map((el, i) => {
      const over = all[i]!, a = over.getBoundingClientRect(), b = el.getBoundingClientRect(), x = a.x + a.width / 2, px = Math.round(b.top - a.bottom)
      const at = Array.from({ length: Math.max(0, px) }, (_, n) => document.elementFromPoint(x, Math.round(a.bottom) + n))
      return { px, nobodys: at.filter((one) => !over.contains(one) && !el.contains(one)).length }
    }))
    // The line under the first tile parts two groups: that room, larger than any between two servers, stays empty.
    const room = size === 'desktop' ? 12 : 16
    expect(gaps.filter((g) => g.px <= room && g.nobodys)).toEqual([])
    expect(gaps.filter((g) => g.px <= room).length).toBeGreaterThan(4)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a server dragged with the mouse: a line where it lands, its place empty, and the order on every device', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await open(), other = await open()
  try {
    expect(await p.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false)
    const from = await middle(p, 'Delta'), to = await middle(p, 'Bravo')
    await p.mouse.move(from.x + 5, from.y + 5)
    await p.mouse.down()
    await p.mouse.move(from.x + 7, from.y + 5)
    expect(await p.locator('.rail-ghost').count()).toBe(0)
    await p.mouse.move(to.x + 5, to.y - 14, { steps: 6 })
    await expect.poll(() => tile(p, 'Bravo').getAttribute('data-drop')).toBe('before')
    expect(await tile(p, 'Delta').getAttribute('data-lifted')).toBe('pointer')
    // The picture is where it was taken: 5 px right of and below its middle.
    const g = (await p.locator('.rail-ghost').boundingBox())!
    expect(Math.abs(g.x + g.width / 2 - to.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(g.y + g.height / 2 - (to.y - 19))).toBeLessThanOrEqual(1)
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
    await p.mouse.move(to.x, to.y + 14, { steps: 4 })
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
    expect(await said.innerText()).toMatch(/^Alpha picked up\./)
    const heard = []
    for (let i = 0; i < 4; i++) { await p.keyboard.press('ArrowDown'); heard.push(await said.innerText()) }
    expect(heard).toEqual(['with Bravo in a new folder', 'before Cedar', 'with Cedar in a new folder', 'before Delta'])
    expect(await tile(p, 'Delta').getAttribute('data-drop')).toBe('before')
    await p.keyboard.press('Space')
    expect(await shown(p)).toBe('Bravo Cedar Alpha Delta')
    expect(await said.innerText()).toBe('Alpha moved before Delta')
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
    for (let i = 1; i <= 8; i++) await touch('touchMove', from.x, from.y + ((to.y + 20 - from.y) * i) / 8)
    await expect.poll(() => tile(p, 'Cedar').getAttribute('data-drop')).toBe('after')
    await expect.poll(() => menu.count()).toBe(0)
    expect(await p.locator('.rail-ghost').count()).toBe(1)
    expect(await p.locator('.rail').evaluate((el) => el.scrollTop)).toBe(top)
    await touch('touchEnd')
    await expect.poll(() => shown(p)).toBe('Bravo Cedar Alpha Delta')
    await expect.poll(kept).toBe('Bravo Cedar Alpha Delta')
    expect(await p.locator('.rail').getAttribute('data-held')).toBeNull()
    await atRest(p, '.rail-ghost, .rail [data-server]')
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
      await atRest(p, '.rail-ghost, .rail [data-server]')
      const from = await middle(p, name), to = await middle(p, over)
      await p.mouse.move(from.x, from.y)
      await p.mouse.down()
      await p.mouse.move(to.x, to.y + dy, { steps: 4 })
      await p.mouse.up()
    }
    await drag('Delta', 'Alpha', -14)
    await expect.poll(() => shown(p)).toBe('Delta Alpha Bravo Cedar')
    await drag('Cedar', 'Alpha', -14)
    await p.waitForTimeout(500)
    expect(await shown(p)).toBe('Delta Cedar Alpha Bravo')
    expect(await kept()).toBe('Alpha Bravo Cedar Delta')
    await back()
    await expect.poll(kept, { timeout: 20_000 }).toBe('Delta Cedar Alpha Bravo')
    expect(await shown(p)).toBe('Delta Cedar Alpha Bravo')
    await p.route('**/client/server-order', (route) => route.fulfill({ status: 500, json: { error: 'Not now' } }))
    await drag('Bravo', 'Delta', -14)
    await expect.poll(() => shown(p)).toBe('Delta Cedar Alpha Bravo')
    await p.getByText('The server was not moved').first().waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a picture of the hub taken before his move, that comes after it, takes nothing back', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await f.page('desktop')
  const { away, back } = await hubGap(f, p)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await tile(p, 'Delta').waitFor()
  try {
    let read = () => {}, give = () => {}
    const taken = new Promise<void>((r) => { read = r }), given = new Promise<void>((r) => { give = r })
    await away()
    // The page comes back and reads the state; its answer is still on the way as he moves a server.
    await p.route((url) => url.pathname === '/client/state', async (route) => { const answer = await route.fetch(); read(); await given; await route.fulfill({ response: answer }) })
    await back()
    await taken
    await atRest(p, '.rail-ghost, .rail [data-server]')
    const from = await middle(p, 'Delta'), to = await middle(p, 'Alpha')
    await p.mouse.move(from.x, from.y)
    await p.mouse.down()
    await p.mouse.move(to.x, to.y - 14, { steps: 4 })
    await p.mouse.up()
    await expect.poll(kept).toBe('Delta Alpha Bravo Cedar')
    await p.waitForTimeout(500)
    const here = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
    give()
    await here
    await p.waitForTimeout(500)
    expect(await shown(p)).toBe('Delta Alpha Bravo Cedar')
  } finally { await p.context().close() }
}, 90_000)

let longer: Promise<string[]> | undefined
const long = () => longer ??= (async () => {
  const more: string[] = []
  for (let i = 0; i < 8; i++) more.push((await f.hub.store.addGuild(`More ${i}`)).id)
  await f.hub.reload()
  return more
})()
test.skipIf(!behaviour)('a rail longer than the window scrolls as a server is held near its end', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  await long()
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

const folder = (p: Page) => p.locator('.rail > .rail-folder')
const mark = (p: Page) => folder(p).locator('.rail-item').first()
const drag = async (p: Page, from: { x: number; y: number }, to: { x: number; y: number }) => {
  await p.mouse.move(from.x, from.y)
  await p.mouse.down()
  await p.mouse.move(to.x, to.y, { steps: 6 })
}
const inside = (p: Page) => folder(p).locator('[data-server]').evaluateAll((els, names) => els.map((el) => names[(el as HTMLElement).dataset['server']!]).join(' '), Object.fromEntries(Object.entries(id).map(([name, x]) => [x, name])))

test.skipIf(!behaviour)('one server on another makes a folder; in, out and within it; the last one out takes it along', async () => {
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  const p = await open(), other = await open()
  // What the hub refused stands beside the order, so a lost move says why.
  const refused: string[] = []
  p.on('response', (r) => { if (r.url().endsWith('/client/server-order') && !r.ok()) void r.text().then((text) => refused.push(`${r.status()} ${text}`)) })
  const stands = async () => [await kept(), ...refused].join(' ')
  try {
    await drag(p, await middle(p, 'Delta'), await middle(p, 'Bravo'))
    await expect.poll(() => tile(p, 'Bravo').getAttribute('data-drop')).toBe('on')
    expect(await p.locator('.tip').innerText()).toBe('Bravo')
    await p.mouse.up()
    await expect.poll(stands).toBe('Alpha [Bravo Delta] Cedar')
    await expect.poll(() => folder(other).count()).toBe(1)
    await expect.poll(() => p.locator('.rail-ghost').count()).toBe(0)
    // Closed: two small tiles, and the servers themselves are not there. A press opens it, on this device alone.
    expect(await folder(p).locator('.rail-mini').count()).toBe(2)
    expect(await tile(p, 'Bravo').count()).toBe(0)
    expect(await mark(p).getAttribute('aria-expanded')).toBe('false')
    // Into the closed folder.
    const at = async () => { const r = (await mark(p).boundingBox())!; return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
    await drag(p, await middle(p, 'Cedar'), await at())
    await expect.poll(() => folder(p).getAttribute('data-drop')).toBe('on')
    await p.mouse.up()
    await expect.poll(stands).toBe('Alpha [Bravo Delta Cedar]')
    await expect.poll(() => p.locator('.rail-ghost').count()).toBe(0)
    await mark(p).click()
    await tile(p, 'Bravo').waitFor()
    expect(await inside(p)).toBe('Bravo Delta Cedar')
    expect(await folder(other).getAttribute('data-open')).toBeNull()
    await expect.poll(() => p.evaluate(() => document.querySelector('.rail')!.getAnimations({ subtree: true }).length)).toBe(0)
    // Within it: Cedar before Bravo.
    const bravo = await middle(p, 'Bravo')
    await drag(p, await middle(p, 'Cedar'), { x: bravo.x, y: bravo.y - 14 })
    await expect.poll(() => tile(p, 'Bravo').getAttribute('data-drop')).toBe('before')
    await p.mouse.up()
    await expect.poll(stands).toBe('Alpha [Cedar Bravo Delta]')
    await expect.poll(() => p.evaluate(() => document.querySelectorAll('.rail-ghost').length + document.querySelector('.rail')!.getAnimations({ subtree: true }).length)).toBe(0)
    // Out of it, above Alpha.
    const alpha = await middle(p, 'Alpha')
    await drag(p, await middle(p, 'Delta'), { x: alpha.x, y: alpha.y - 17 })
    await expect.poll(() => tile(p, 'Alpha').getAttribute('data-drop')).toBe('before')
    await p.mouse.up()
    await expect.poll(stands).toBe('Delta Alpha [Cedar Bravo]')
    await expect.poll(() => p.evaluate(() => document.querySelectorAll('.rail-ghost').length + document.querySelector('.rail')!.getAnimations({ subtree: true }).length)).toBe(0)
    // The whole folder, above both.
    const top = await middle(p, 'Delta')
    await drag(p, await at(), { x: top.x, y: top.y - 14 })
    await expect.poll(() => tile(p, 'Delta').getAttribute('data-drop')).toBe('before')
    await p.mouse.up()
    await expect.poll(stands).toBe('[Cedar Bravo] Delta Alpha')
    expect(await folder(p).getAttribute('data-open')).toBe('true')
    await expect.poll(() => p.locator('.rail-ghost').count()).toBe(0)
    // The keyboard takes the two out, one after the other: with one left it is still there, as Discord's.
    for (const [name, left] of [['Cedar', 1], ['Bravo', 0]] as const) {
      await tile(p, name).focus()
      await p.keyboard.press('Control+d')
      for (let i = 0; i < 9 && !/^after /.test(await p.locator('.rail-said').innerText()); i++) await p.keyboard.press('ArrowDown')
      await p.keyboard.press('Space')
      await expect.poll(() => folder(p).count()).toBe(left)
      expect(await tile(p, name).evaluate((el) => el === document.activeElement)).toBe(true)
    }
    await expect.poll(stands).toBe('Delta Alpha Cedar Bravo')
  } finally { await p.context().close(); await other.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a closed folder says what its servers would; its menu, its name and its colour', async () => {
  await order('Alpha', ['Bravo', 'Cedar'], 'Delta')
  const p = await f.page('desktop')
  try {
    // Something new in one of them, and mentions in both.
    const channel = (guild: string, n: number) => ({ id: `99000000000000000${n}`, type: 0, name: `news-${n}`, guild_id: id[guild], position: 0, permissions: '1024', last_message_id: `99000000000000001${n}`, last_author_id: '1' })
    await rewriteState(p, (state) => ({ ...state, channels: [...state.channels, channel('Bravo', 1), channel('Cedar', 2)], mentions: { ...state.mentions, '990000000000000001': 2, '990000000000000002': 3 } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await mark(p).waitFor()
    expect(await mark(p).locator('.count-badge').innerText()).toBe('5')
    expect(await mark(p).getAttribute('class')).toContain('unread')
    expect(await mark(p).getAttribute('aria-label')).toBe('Folder: Bravo, Cedar, 5 mentions')
    await mark(p).click()
    await tile(p, 'Bravo').waitFor()
    expect(await mark(p).locator('.count-badge').count()).toBe(0)
    expect(await tile(p, 'Cedar').locator('.count-badge').innerText()).toBe('3')
    await mark(p).click({ button: 'right' })
    const items = p.locator('.sheet-layer .sheet-item')
    await items.first().waitFor()
    expect((await items.allInnerTexts()).map((t) => t.trim())).toEqual(['Mark Folder As Read', 'Folder Settings', 'Close All Folders'])
    await p.getByRole('menuitem', { name: 'Close All Folders' }).click()
    await expect.poll(() => folder(p).getAttribute('data-open')).toBeNull()
    await mark(p).click({ button: 'right' })
    expect((await items.allInnerTexts()).map((t) => t.trim())).toEqual(['Mark Folder As Read', 'Folder Settings'])
    await p.getByRole('menuitem', { name: 'Folder Settings' }).click()
    await p.getByLabel('Folder Name').fill('Machines')
    await p.getByRole('button', { name: '#e74c3c' }).click()
    // Every colour lies within the dialog.
    const card = (await p.getByRole('dialog').boundingBox())!, last = (await p.locator('.folder-settings .colour-swatch').last().boundingBox())!
    expect(last.x + last.width).toBeLessThanOrEqual(card.x + card.width - 16)
    await p.getByRole('button', { name: 'Done' }).click()
    await expect.poll(async () => (await f.hub.store.serverOrder(owner())).items.find(isFolder)).toMatchObject({ name: 'Machines', color: 0xe74c3c })
    await expect.poll(() => mark(p).getAttribute('aria-label')).toBe('Machines, folder, 5 mentions')
    await mark(p).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Mark Folder As Read' }).click()
    await expect.poll(() => mark(p).getAttribute('class')).not.toContain('unread')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('Ctrl+1 to 9 and Ctrl+Alt with the arrows go by his order, into a closed folder too', async () => {
  await order(['Cedar', 'Bravo'], 'Alpha', 'Delta')
  const p = await open()
  try {
    // 1 is Direct messages.
    await p.keyboard.press('Control+3')
    await expect.poll(() => p.locator('.rail').getAttribute('data-open')).toBe(id['Bravo'])
    expect(await mark(p).getAttribute('class')).toContain('active')
    await p.keyboard.press('Control+Alt+ArrowDown')
    await expect.poll(() => tile(p, 'Alpha').getAttribute('aria-current')).toBe('true')
    expect(await mark(p).getAttribute('class')).not.toContain('active')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('from chat to chat the rail is not drawn again', async () => {
  const p = await open()
  try {
    const drawn = () => p.evaluate(() => (window as unknown as { perfLog: () => { draws: Record<string, number> } }).perfLog().draws)
    const to = async (chat: { id: string; name: string }) => { await p.locator('.sidebar .channel', { hasText: chat.name }).first().click(); await p.waitForFunction((c) => location.hash === `#/c/${c}`, chat.id); await p.waitForTimeout(600) }
    await to(f.demo.website); await to(f.demo.kimaki)
    const before = await drawn()
    for (let i = 0; i < 3; i++) { await to(f.demo.website); await to(f.demo.kimaki) }
    const after = await drawn(), more = (part: string) => (after[part] ?? 0) - (before[part] ?? 0)
    console.log('RAIL', JSON.stringify({ rail: more('server-rail'), list: more('sidebar') }))
    expect(more('sidebar')).toBeGreaterThan(3)
    expect(more('server-rail')).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a mute that runs out shows its server unread, with nothing else new', async () => {
  const p = await open(), home = f.demo.kimaki.guildId
  const mute = (until: number | null) => p.evaluate(async ({ home, until }) => (await fetch(`/client/notifications/${home}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ muted_until: until }) })).ok, { home, until })
  try {
    await tile(p, 'Alpha').click()
    await expect.poll(() => tile(p, 'Alpha').evaluate((el) => (el.closest('.rail-item') ?? el).className)).toContain('active')
    const until = Date.now() + 8000
    expect(await mute(until)).toBe(true)
    await f.demo.website.send('Under the mute')
    const unread = () => p.locator(`.rail [data-server="${home}"]`).evaluate((el) => Boolean(el.closest('.unread') ?? el.querySelector('.unread')))
    await p.waitForTimeout(2500)
    if (Date.now() < until - 500) expect(await unread()).toBe(false)
    await expect.poll(unread, { timeout: 15_000 }).toBe(true)
    expect(Date.now()).toBeGreaterThanOrEqual(until)
  } finally { await mute(null); await p.context().close() }
}, 60_000)

// As Discord's (MOT005): a server that joins grows into its place, one that leaves shrinks where it stood. A folder that closes takes nothing away.
for (const motion of [true, 'reduced'] as const) test.skipIf(!behaviour)(`a server joins and leaves the rail${motion === true ? '' : ', with Reduce motion at once'}`, async () => {
  await order('Alpha', ['Bravo', 'Cedar'], 'Delta')
  const p = await f.page('desktop', {}, { motion })
  // What moves in the rail, frame by frame: how large a tile is, and one that is on its way out.
  const watch = () => p.evaluate(() => {
    const seen = { small: {} as Record<string, number>, gone: [] as number[] }
    Object.assign(window, { seen, slid: false })
    const look = () => {
      for (const el of document.querySelectorAll<HTMLElement>('.rail .rail-item')) {
        const now = el.getAnimations().length ? new DOMMatrix(getComputedStyle(el).transform).a : 1
        if (el.inert) seen.gone.push(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)
        else if (el.dataset['server'] && now !== 1) seen.small[el.dataset['server']] = Math.min(seen.small[el.dataset['server']] ?? 1, now)
      }
      const plus = document.querySelector('.rail [data-foot="add"]')!
      if (plus.getAnimations().length && new DOMMatrix(getComputedStyle(plus).transform).f < -1) Object.assign(window, { slid: true })
      requestAnimationFrame(look)
    }
    look()
  })
  const seen = () => p.evaluate(() => (window as unknown as { seen: { small: Record<string, number>; gone: number[] } }).seen)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await tile(p, 'Delta').waitFor()
    await watch()
    await mark(p).click()
    await tile(p, 'Bravo').waitFor()
    await mark(p).click()
    await expect.poll(() => tile(p, 'Bravo').count()).toBe(0)
    await p.waitForTimeout(400)
    expect(await seen()).toEqual({ small: {}, gone: [] })
    id['Echo'] = (await f.hub.store.addGuild('Echo')).id
    await f.hub.reload()
    await tile(p, 'Echo').waitFor()
    await p.waitForTimeout(500)
    const joined = await seen()
    // What stands under the servers makes way with them.
    expect(await p.evaluate(() => (window as unknown as { slid: boolean }).slid)).toBe(motion === true)
    expect(Object.keys(joined.small)).toEqual(motion === true ? [id['Echo']] : [])
    if (motion === true) expect(joined.small[id['Echo']!]).toBeLessThan(0.9)
    const stood = (await middle(p, 'Echo')).y
    await (f.hub as unknown as { removeGuild: (id: string) => Promise<unknown> }).removeGuild(id['Echo']!)
    await expect.poll(() => tile(p, 'Echo').count()).toBe(0)
    await p.waitForTimeout(500)
    const { gone } = await seen()
    if (motion === true) { expect(gone.length).toBeGreaterThan(0); for (const y of gone) expect(Math.abs(y - stood)).toBeLessThan(1) } else expect(gone).toEqual([])
    expect(await p.locator('.rail .rail-item[inert]').count()).toBe(0)
  } finally { delete id['Echo']; await p.context().close() }
}, 60_000)

// (The last one: it puts the further servers into his order.)
test.skipIf(!behaviour)('of a long rail what he sees stays as a server joins at its top, is put at its end on another device, and leaves', async () => {
  const more = await long()
  await order('Alpha', 'Bravo', 'Cedar', 'Delta')
  // (One that is not in his order yet stands first.)
  await f.hub.store.changeServerOrder(owner(), (items) => [...items.filter((x) => isFolder(x) || !more.includes(x)), ...more])
  const p = await open({ width: 1200, height: 360 }), other = await open({ width: 1200, height: 900 })
  const stays = async (what: () => Promise<unknown>) => {
    await watchHeld(p, '.rail')
    await what()
    expect(await held(p)).toMatchObject({ moved: [], went: [] })
  }
  const ends = (id: string) => p.locator('.rail [data-server]').evaluateAll((all, id) => all.findIndex((el) => el.getAttribute('data-server') === id) - all.length, id)
  try {
    await p.locator('.rail').evaluate((el) => { el.scrollTop = 200 })
    await p.waitForTimeout(400)
    await stays(async () => {
      id['Echo'] = (await f.hub.store.addGuild('Echo')).id
      await f.hub.reload()
      await expect.poll(() => shown(p)).toBe('Echo Alpha Bravo Cedar Delta')
    })
    await stays(async () => {
      await tile(other, 'Echo').focus()
      await other.keyboard.press('Control+d')
      for (let i = 0; i < 40 && !(await other.locator('.rail-said').innerText()).startsWith('after '); i++) await other.keyboard.press('ArrowDown')
      await other.keyboard.press('Space')
      await expect.poll(() => ends(id['Echo']!)).toBe(-1)
    })
    await stays(async () => {
      await (f.hub as unknown as { removeGuild: (id: string) => Promise<unknown> }).removeGuild(id['Echo']!)
      await expect.poll(() => tile(p, 'Echo').count()).toBe(0)
    })
  } finally { delete id['Echo']; await p.context().close(); await other.context().close() }
}, 60_000)
