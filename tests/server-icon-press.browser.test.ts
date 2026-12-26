// A server's icon in the rail, as Discord's: on a phone a long press shows its name over Mark As
// Read, Notifications and More Options beside the icon, and More Options is the server's menu; on a
// computer a right click is the server's menu. A tap still opens the server.

import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { rewriteState } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const server = '.rail .rail-item:has(.rail-guild:not(.rail-home, .rail-dm, .rail-face, .rail-add))'

test.skipIf(!behaviour)('a long server rail scrolls to its last icon above the user panel', async () => {
  const p = await f.page({ width: 1024, height: 680 }, { 'developer-mode': '1' })
  try {
    const extra = Array.from({ length: 24 }, (_, i) => ({ id: String(1000 + i), name: `Dock ${i}`, icon: null }))
    await rewriteState(p, state => ({ ...state, guilds: [...state.guilds, ...extra] }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const icons = p.locator(server), last = icons.last()
    // A locator click would first scroll even a clipped rail into view.
    const reachable = (icon: typeof last) => icon.evaluate(el => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    expect(await reachable(last)).toBe(false)
    await icons.first().hover()
    await p.mouse.wheel(0, 2000)
    await expect.poll(() => reachable(last)).toBe(true)
    // And Add a Server under it.
    await expect.poll(() => reachable(p.locator('.rail .rail-item').last())).toBe(true)
    await last.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Server ID' }).waitFor()
    await p.keyboard.press('Escape')
    // Tabbing past the bottom must not leave focus under the floating panel.
    await icons.first().focus()
    const count = await icons.count()
    for (let i = 1; i < count; i++) {
      await p.keyboard.press('Tab')
      expect(await reachable(icons.nth(i))).toBe(true)
    }
  } finally { await p.context().close() }
}, 60_000)

// The hold is a CDP touch, which only Chromium has.
test.skipIf(!behaviour || engine !== 'chromium')('phone: a long press on a server icon shows its name, Mark As Read, Notifications and More Options beside it; More Options is its menu', async () => {
  const p = await f.page('phone', { 'developer-mode': '1' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const icon = p.locator(server).first()
    await icon.waitFor()
    const name = (await icon.getAttribute('aria-label'))!.split(',')[0]!
    const r = (await icon.boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const card = p.locator('.sheet-layer:not(.phone) .sheet')
    await card.waitFor()
    expect(await card.locator('.sheet-title').innerText()).toBe(name)
    expect(await card.locator('.sheet-item').allInnerTexts()).toEqual(['Mark As Read', 'Notifications', 'More Options'])
    // Beside the icon, not over it, and inside the screen.
    const c = (await card.boundingBox())!
    const g = (await icon.locator('.rail-guild').boundingBox())!
    expect(c.x).toBeGreaterThanOrEqual(g.x + g.width)
    expect(c.x + c.width).toBeLessThanOrEqual(390)
    // Discord's card (iPhone capture 009): 12 beside the icon and level with it, 220 wide, the name 44 over a rule of 4,
    // rows 44 with a hair between; an envelope, a bell and a wheel, solid and in the words' own ink.
    expect([c.x - g.x - g.width, c.y - g.y, c.width]).toEqual([12, 0, 220])
    expect(await card.evaluate((el) => ({ high: ['.sheet-head', ...[1, 2, 3].map((n) => `.sheet-item:nth-of-type(${n})`)].map((q) => el.querySelector(q)!.getBoundingClientRect().height), solid: [...el.querySelectorAll('.sheet-item > svg')].every((s) => s.getAttribute('fill') === 'currentColor'), ink: [...el.querySelectorAll('.sheet-item > svg')].every((s) => getComputedStyle(s).color === getComputedStyle(s.parentElement!).color) })))
      .toEqual({ high: [48, 44, 45, 45], solid: true, ink: true })
    await card.locator('.sheet-item', { hasText: 'More Options' }).tap()
    const menu = p.locator('.sheet-layer.phone .sheet')
    await menu.waitFor()
    expect(await menu.locator('.sheet-item').allInnerTexts()).toEqual(expect.arrayContaining(['Mark As Read', 'Copy Server ID']))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine !== 'chromium')("an iPad: the held icon's card is the phone's, with one hair round it", async () => {
  const p = await f.page({ width: 1032, height: 1376 }, { 'developer-mode': '1' }, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const icon = p.locator(server).first(), r = (await icon.boundingBox())!, g = (await icon.locator('.rail-guild').boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
    const card = p.locator('.sheet-layer.pop .sheet')
    try { await card.waitFor() } finally { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
    const c = (await card.boundingBox())!
    expect([c.x - g.x - g.width, c.y - g.y, c.width, c.height]).toEqual([12, 0, 220, 182])
    expect(await card.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px')
  } finally { await p.context().close() }
}, 60_000)

// Discord's iPhone app, 120 fps: one spring both ways, from half its size at the icon.
test.skipIf(!behaviour || engine !== 'chromium')('phone: the menu grows out of the held icon and goes back into it, and a row of it opens its sheet at once', async () => {
  const p = await f.page('phone', { 'developer-mode': '1' })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const icon = p.locator(server).first()
    await icon.waitFor()
    const r = (await icon.boundingBox())!, g = (await icon.locator('.rail-guild').boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    // The menu's moves held at their first frame, as it comes (`:not`: as it goes).
    const held = (selector: string) => p.evaluate((selector) => new Promise<void>((done) => {
      const look = () => {
        const layer = document.querySelector(selector)
        if (!layer) return requestAnimationFrame(look)
        for (const a of layer.getAnimations({ subtree: true })) a.pause()
        done()
      }
      look()
    }), selector)
    const press = async (then: string) => {
      const holding = held(then)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
      try { await holding } finally { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
    }
    const at = (ms: number) => p.evaluate((ms) => {
      const layer = document.querySelector('.sheet-layer.pop')!, card = layer.querySelector<HTMLElement>('.sheet')!
      for (const a of layer.getAnimations({ subtree: true })) a.currentTime = ms
      const box = card.getBoundingClientRect()
      return { size: box.width / card.offsetWidth, shown: Number(getComputedStyle(card).opacity), dark: Number(getComputedStyle(layer, '::before').opacity), left: box.left, top: box.top }
    }, ms)
    await press('.sheet-layer.pop')
    const rest = await at(299.9)
    expect(rest.size).toBeCloseTo(1, 2)
    for (const [ms, part] of [[0, 0], [33, 0.21], [89, 0.67], [139, 0.88]] as const) {
      const now = await at(ms)
      expect(now.size, `its size at ${ms} ms`).toBeCloseTo(0.5 + part / 2, 1)
      expect(Math.abs(now.shown - part), `shown at ${ms} ms`).toBeLessThan(0.05)
      expect(Math.abs(now.dark - part), `the dark at ${ms} ms`).toBeLessThan(0.05)
      // It stays beside the icon, level with it.
      expect(Math.abs(now.left - rest.left)).toBeLessThan(1)
      expect(Math.abs(now.top - rest.top)).toBeLessThan(1)
    }
    expect(rest.left).toBeGreaterThanOrEqual(g.x + g.width)
    // Back: the same way in, a little quicker. Once it is open: closed before, it goes from the size it has.
    const play = () => p.evaluate(() => { for (const a of document.getAnimations()) a.play() })
    await play()
    await p.evaluate(() => Promise.all(document.querySelector('.sheet-layer.pop')!.getAnimations({ subtree: true }).map((a) => a.finished)))
    const going = held('.sheet-layer.pop[data-leaving]')
    await p.evaluate(() => history.back())
    await going
    for (const [ms, part] of [[0, 1], [44, 0.68], [88, 0.32], [132, 0.12]] as const) {
      const now = await at(ms)
      expect(now.size, `its size ${ms} ms into going`).toBeCloseTo(0.5 + part / 2, 1)
      expect(Math.abs(now.shown - part), `shown ${ms} ms into going`).toBeLessThan(0.05)
      expect(Math.abs(now.left - rest.left)).toBeLessThan(1)
    }
    await play()
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    // A row's sheet rises as the menu goes, not after it.
    await press('.sheet-layer.pop')
    await play()
    const leaving = held('.sheet-layer.pop[data-leaving]')
    await p.locator('.sheet-layer.pop .sheet-item', { hasText: 'More Options' }).tap()
    await leaving
    await p.locator('.sheet-layer.phone .sheet-item', { hasText: 'Copy Server ID' }).waitFor()
    expect(await p.locator('.sheet-layer.pop[data-leaving]').count()).toBe(1)
    await play()
    await p.locator('.sheet-layer.pop').waitFor({ state: 'detached' })
    // One Back closes it and leaves the list as it was.
    await p.evaluate(() => history.back())
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    await icon.waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a tap on a server icon still opens the server and shows no menu', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator(server).first().tap()
    await p.waitForTimeout(300)
    expect(await p.locator('.sheet-layer').count()).toBe(0)
    expect(await p.locator(server).first().getAttribute('aria-current')).toBe('true')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a computer: a right click on a server icon is the server's menu", async () => {
  const p = await f.page('desktop', { 'developer-mode': '1' })
  // WebKit gets live events only through a paired socket; without one the hub drops it and the menu retires.
  if (engine === 'webkit') await pairedEvents(f, p)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator(server).first().click({ button: 'right' })
    const menu = p.locator('.sheet-layer .sheet')
    await menu.waitFor()
    // WebKit's innerText keeps a trailing line break from the item's inner layout.
    expect((await menu.locator('.sheet-item').allInnerTexts()).map(t => t.trim())).toEqual(expect.arrayContaining(['Notification Settings', 'Mark As Read', 'Copy Server ID']))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a computer: a right click on the list's own ground is the server's short menu, on a row the row's", async () => {
  const p = await f.page('desktop')
  if (engine === 'webkit') await pairedEvents(f, p)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const rows = p.locator('.sheet .sheet-item'), list = (await p.locator('.channel-list').boundingBox())!, last = (await p.locator('.channel-list .channel').last().boundingBox())!
    await p.mouse.click(list.x + 60, (last.y + last.height + list.y + list.height) / 2, { button: 'right' })
    await expect.poll(async () => (await rows.allInnerTexts()).map((t) => t.trim())).toEqual(['Hide Muted Channels', 'Create Channel', 'Create Category', 'Invite to Server'])
    await p.keyboard.press('Escape')
    await rows.first().waitFor({ state: 'detached' })
    await p.locator(`.channel[data-nav="${f.demo.website.id}"]`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Edit Channel' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("the open server's mark is one piece at any scale of the screen", async () => {
  for (const scale of [1, 1.25, 1.5, 2.625, 3]) {
    const p = await f.page('desktop', {}, { scale })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const box = (await p.locator('.rail-item.active .rail-pip').boundingBox())!
      const { data, info } = await sharp(await p.screenshot({ clip: { x: 0, y: box.y, width: 4, height: box.height }, animations: 'disabled' })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      // Down its left half, clear of its round ends: one colour.
      const seen = new Set<string>()
      for (let y = Math.ceil(info.height / 10); y < info.height * 0.9; y++) seen.add([...data.subarray((y * info.width + 1) * 3, (y * info.width + 1) * 3 + 3)].join())
      expect([...seen], `${scale}`).toHaveLength(1)
    } finally { await p.context().close() }
  }
}, 60_000)
