// Phones: a settings section is pushed over the list as the app pushes a conversation over its
// list (iOS's navigation stack), and Back takes it off the way it came. The list stays beneath:
// it is not made again, keeps its scroll, and nothing is laid out for either move.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, longProfile, ready, safeArea, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) await longProfile((f = await startFold()).hub) }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const open = async (motion: 'no-preference' | 'reduce', theme = 'vocorum') => {
  const p = await f.page('phone', { theme })
  await p.emulateMedia({ reducedMotion: motion })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel-me').tap()
  await p.locator('.profile-dock button').tap()
  await p.locator('.settings-phone-list').waitFor()
  await p.waitForFunction(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).length === 0)
  return p
}
// The moves under way in the layer: name, length in ms, and what they change.
const moves = (p: Page) => p.evaluate(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).map((a) => {
  const props = new Set((a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)))
  return { name: (a as CSSAnimation).animationName, ms: Number(a.effect!.getComputedTiming().duration), ease: (a.effect as KeyframeEffect).getKeyframes()[0]!.easing, props: [...props].sort().join(' ') }
}).sort((a, b) => a.name.localeCompare(b.name)))
// Held from its own first frame: asked for from out here, a busy computer had it over before the word came.
const holds = (p: Page) => p.evaluate(() => {
  const pause = (e: Event) => {
    const layer = document.querySelector('.settings-layer')!
    if (!layer.contains(e.target as Node)) return
    removeEventListener('animationstart', pause, true)
    for (const a of layer.getAnimations({ subtree: true })) a.pause()
  }
  addEventListener('animationstart', pause, true)
})
const held = (p: Page) => p.waitForFunction(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).some((a) => a.playState === 'paused'))
const run = (p: Page, part: number) => p.evaluate((part) => { for (const a of document.querySelector('.settings-layer')!.getAnimations({ subtree: true })) a.currentTime = Number(a.effect!.getComputedTiming().duration) * part }, part)
const left = (p: Page, selector: string) => p.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().left))
const list = '.settings-push.list', page = '.settings-push.page'

test.skipIf(!ready || engine !== 'chromium')('Settings stays inset below the status bar and keeps its own drawer head', async () => {
  const p = await open('reduce')
  try {
    const head = p.locator('.settings-layer.menu-drawer .settings-push.list .settings-phone-head')
    const position = () => head.evaluate(el => {
      const { top, height } = el.getBoundingClientRect()
      return [top, height]
    })
    expect(await position()).toEqual([16, 84])
    await safeArea(p, { top: 62, bottom: 34 })
    await expect.poll(position).toEqual([72, 84])
  } finally { await p.context().close() }
}, 35_000)

test.skipIf(!ready)('a section is pushed in from the right over the list, and Back takes it off again, on the app\'s navigation move', async () => {
  const p = await open('no-preference')
  // The list scrolled a little: it is still there, as it was, after the trip.
  const scrolled = await p.locator('.settings-phone-list').evaluate((el) => { el.scrollTop = 60; return el.scrollTop })
  expect(scrolled).toBe(60)
  await p.locator('.settings-phone-list').evaluate((el) => { (el as HTMLElement & { same?: boolean }).same = true })
  const laid = () => p.locator(list).evaluate((el) => [(el as HTMLElement).offsetLeft, (el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight].join(' '))
  const before = await laid()

  await holds(p)
  await p.locator('.settings-phone-row', { hasText: /^Appearance$/ }).tap()
  await p.locator(page).waitFor()
  await held(p)
  const entry = await moves(p)
  const { ms, ease } = entry[0]!
  expect(ms, 'the Page speed').toBe(370)
  expect(entry).toEqual([
    { name: 'settings-list-under', ms, ease, props: 'filter transform visibility' },
    { name: 'settings-page-in', ms, ease, props: 'transform' },
  ])
  // At its start the page stands wholly off the right edge and the list is where it was.
  await run(p, 0)
  expect([await left(p, page), await left(p, list)]).toEqual([390, 0])
  // At its end the list has dimmed as little as Discord's, whose list is at 90% as Back sets off.
  const lit = () => p.locator(list).evaluate((el) => Number(/brightness\(([\d.]+)\)/.exec(getComputedStyle(el).filter)?.[1] ?? 1))
  await run(p, 0.999)
  expect(await lit()).toBeCloseTo(0.9, 1)
  // Under way both show: the page part of the way in, the list giving way to the left.
  await run(p, 0.5)
  const [pageAt, listAt] = [await left(p, page), await left(p, list)]
  expect(pageAt).toBeGreaterThan(0)
  expect(pageAt).toBeLessThan(390)
  expect(listAt).toBeLessThan(0)
  expect(listAt).toBeGreaterThan(-117)
  expect(await p.locator(list).evaluate((el) => getComputedStyle(el).visibility)).toBe('visible')
  // The list beneath is out of reach, and the page's Back has the focus.
  expect(await p.locator(list).evaluate((el) => [el.hasAttribute('data-away'), el.getAttribute('aria-hidden')])).toEqual([true, 'true'])
  expect(await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Back')
  await p.evaluate(() => { for (const a of document.querySelector('.settings-layer')!.getAnimations({ subtree: true })) a.finish() })
  // Covered, the list is not drawn; its own box never changed.
  await expect.poll(() => p.locator(list).evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden')
  expect([await left(p, page), await laid()]).toEqual([0, before])
  await expect.poll(() => p.locator('.settings-layer').getByRole('heading', { level: 1 }).allInnerTexts()).toEqual(['Appearance'])

  await holds(p)
  await p.locator(page).getByRole('button', { name: 'Back' }).tap()
  await p.locator(`${page}.off`).waitFor()
  await held(p)
  const exit = await moves(p)
  const back = exit[0]!.ms
  expect(back, 'the Page speed, both ways').toBe(ms)
  expect(exit).toEqual([
    { name: 'settings-list-back', ms: back, ease, props: 'filter transform' },
    { name: 'settings-page-out', ms: back, ease, props: 'transform' },
  ])
  await run(p, 0)
  expect(await lit()).toBeCloseTo(0.9, 2)
  // The page going off still shows what it showed, out of reach; the list is back in reach.
  await run(p, 0.5)
  expect(await p.locator(`${page} .settings-content`).innerText()).toContain('Themes')
  expect(await p.locator(page).evaluate((el) => el.hasAttribute('data-away'))).toBe(true)
  expect(await p.locator(list).evaluate((el) => [el.hasAttribute('data-away'), getComputedStyle(el).visibility])).toEqual([false, 'visible'])
  expect(await left(p, page)).toBeGreaterThan(0)
  expect(await left(p, list)).toBeLessThan(0)
  await p.evaluate(() => { for (const a of document.querySelector('.settings-layer')!.getAnimations({ subtree: true })) a.finish() })
  // Gone when its move ends. The list is the one that was there, at its scroll, and does not
  // run its opening move again.
  await p.locator(page).waitFor({ state: 'detached' })
  expect(await p.locator('.settings-phone-list').evaluate((el) => [(el as HTMLElement & { same?: boolean }).same, el.scrollTop])).toEqual([true, scrolled])
  expect([await left(p, list), await laid()]).toEqual([0, before])
  expect((await moves(p)).map((m) => m.name)).not.toContain('settings-push')
  await p.context().close()
}, 60_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!ready || engine !== 'chromium')('a finger from the left edge takes a section off as Back does: it follows the finger, short of a third it springs back (SET0088)', async () => {
  const p = await open('no-preference')
  await p.locator('.settings-phone-row', { hasText: 'Appearance' }).first().tap()
  await p.locator(page).waitFor()
  await p.waitForFunction(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).length === 0)
  const cdp = await p.context().newCDPSession(p)
  const drag = async (to: number, lift = true) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 8, y: 420 }] })
    for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 8 + ((to - 8) * i) / 10, y: 420 }] }); await p.waitForTimeout(30) }
    if (lift) { await p.waitForTimeout(150); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
  }
  // Mid-way: the page where the finger is, the list rising beneath it.
  await drag(108, false)
  expect(Math.abs((await left(p, page)) - 100)).toBeLessThanOrEqual(2)
  expect(await left(p, list)).toBeLessThan(0)
  expect(await p.locator(list).evaluate((el) => Number(/brightness\(([\d.]+)\)/.exec(getComputedStyle(el).filter)?.[1]))).toBeCloseTo(0.93, 1)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  // Short of a third: back where it was, still the section.
  await expect.poll(() => left(p, page)).toBe(0)
  await p.waitForFunction(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).length === 0)
  await p.locator(page).getByRole('heading', { name: 'Appearance' }).waitFor()
  // Past a third: the list.
  await drag(260)
  await p.locator(page).waitFor({ state: 'detached' })
  expect(await left(p, list)).toBe(0)
  await p.locator('.settings-phone-list').waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('with reduced motion the section and the list change places at once', async () => {
  const p = await open('reduce')
  await p.locator('.settings-phone-row', { hasText: /^Appearance$/ }).tap()
  await p.locator(page).waitFor()
  expect([await moves(p), await left(p, page)]).toEqual([[], 0])
  await p.locator(page).getByRole('button', { name: 'Back' }).tap()
  await p.locator(page).waitFor({ state: 'detached' })
  expect([await moves(p), await left(p, list)]).toEqual([[], 0])
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`Settings return: scroll and focus follow the chosen row and page, ${theme}`, async () => {
    const p = await open('reduce', theme)
    try {
      const row = p.getByRole('button', { name: 'Appearance', exact: true })
      const menu = p.locator('.settings-phone-list')
      const content = p.locator('.settings-push.page .settings-content')
      await menu.evaluate(el => { el.scrollTop = 84 })
      await row.tap()
      await content.evaluate(el => { el.scrollTop = 170 })
      expect(await content.evaluate(el => el.scrollTop)).toBe(170)
      await p.keyboard.press('Escape')
      await row.waitFor()
      expect(await menu.evaluate(el => el.scrollTop)).toBe(84)
      expect.soft(await row.evaluate(el => document.activeElement === el)).toBe(true)
      await row.tap()
      expect(await content.evaluate(el => el.scrollTop)).toBe(170)
    } finally { await p.context().close() }
  }, 30_000)

  // The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
  test.skipIf(!ready || engine !== 'chromium')(`Settings return: pull from a section follows the finger and keeps the profile, ${theme}`, async () => {
    const reduce = theme === 'dark'
    const p = await open(reduce ? 'reduce' : 'no-preference', theme)
    try {
      const layer = p.locator('.settings-layer')
      const profile = p.locator('.self-sheet > .sheet-scroll')
      await profile.evaluate(el => { el.scrollTop = 47 })
      await p.getByRole('button', { name: 'Appearance', exact: true }).tap()
      await p.locator(page).waitFor()
      await p.waitForFunction(() => !document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).length)
      const cdp = await p.context().newCDPSession(p)
      const top = () => layer.evaluate(el => Math.round(el.getBoundingClientRect().top))
      const y = await top()
      const pull = async (by: number, cancel = false) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 94, y: y + 101 }] })
        for (let i = 1; i <= 8; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 94, y: y + 101 + by * i / 8 }] })
          await p.waitForTimeout(18)
        }
        const delta = await top() - y
        await cdp.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
        return delta
      }
      expect.soft(await pull(120, true)).toBe(120)
      await expect.poll(top).toBe(y)
      expect(await profile.evaluate(el => !!el.closest('[data-away]'))).toBe(true)
      expect.soft(await pull(480)).toBe(480)
      await layer.waitFor({ state: 'detached', timeout: 1400 })
      expect(await profile.evaluate(el => [!!el.closest('[data-away]'), el.scrollTop])).toEqual([false, 47])
      await p.keyboard.press('Escape')
      await profile.waitFor({ state: 'detached', timeout: 1500 })
    } finally { await p.context().close() }
  }, 30_000)
}

test.skipIf(!ready)('Settings return: header Back dismisses the nested invitation before its section', async () => {
  const p = await open('reduce')
  try {
    await p.getByRole('button', { name: 'Members', exact: true }).tap()
    const invite = p.getByRole('button', { name: 'Invite a person', exact: true })
    const username = p.getByRole('textbox', { name: 'Username' })
    await invite.tap()
    await username.fill('unsent_reader')
    await p.locator('.settings-behind > .behind').getByRole('button', { name: 'Back' }).tap()
    await username.waitFor({ state: 'detached' })
    expect(await invite.isVisible()).toBe(true)
    await invite.tap()
    expect(await username.inputValue()).toBe('unsent_reader')
    await p.keyboard.press('Escape')
    await username.waitFor({ state: 'detached' })
    expect(await invite.isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 20_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!ready || engine !== 'chromium')('Settings return: with reduced motion too, a partial pull goes with the finger, and is back at once', async () => {
  const p = await open('reduce', 'dark')
  try {
    const layer = p.locator('.settings-layer')
    const top = () => layer.evaluate(el => el.getBoundingClientRect().top)
    const y = await top()
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 110, y: y + 214 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 110, y: y + 328 }] })
    await p.waitForTimeout(60)
    expect.soft(await top()).toBe(y + 114)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await expect.poll(top).toBe(y)
  } finally { await p.context().close() }
}, 20_000)
