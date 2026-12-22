// A phone's sheet (Agents here) is a dialog over the app: while it is open the app beside it is held
// (inert) and the keys are its own. On its way out it is neither: from the moment it starts to slide
// away, by a tap on the dim or by a pull that flings it down, the app is let go and a shortcut opens
// what it names. (It stayed a held dialog until its slide had ended, so Ctrl+I was swallowed by a
// sheet that was going: panel-dismiss's "a closing bottom drawer".) The slide is made long here, so
// what is read is read while the sheet is still on its way. Chromium: the finger is the browser's
// own touch input (touch-kit.ts). Synthetic channels on a test hub.
// And on its way out the sheet itself takes nothing more: it is hidden from a screen reader, and a
// finger on what is still drawn of it presses nothing, in it or behind it (both engines).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { finger } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

// What the page holds inert beside the sheet, as a list that can be compared.
const heldNow = (p: Page) => p.evaluate(() => [...document.querySelectorAll('[inert]:not(.agents-panel), #root[aria-hidden], .app > [aria-hidden=true]:not(.agents-panel, .panel-shield)')].map((el) => `${el.tagName.toLowerCase()}.${el.className}`).sort())

// The Agents sheet open over a phone's list and at rest, and what was held before it opened.
async function sheetOpen(p: Page) {
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .menu').tap()
  await p.locator('.sidebar.open').waitFor()
  const before = await heldNow(p)
  await p.locator('.user-panel > .agents-button').tap()
  const sheet = p.locator('.agents-panel')
  await sheet.waitFor()
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}))
  expect(await sheet.getAttribute('role')).toBe('dialog')
  // Open, it holds the app beside it.
  expect((await heldNow(p)).length).toBeGreaterThan(before.length)
  // Its way out takes long enough to be read on the way.
  await p.evaluate(() => document.documentElement.style.setProperty('--nav', '6000ms'))
  return { sheet, before }
}

// Still sliding away: there, and moving.
const onItsWay = (p: Page) => p.locator('.agents-panel').evaluate((el) => el.getAnimations().some((a) => ['panel-move', 'sheet-go'].includes(a.id) && a.playState === 'running'))

for (const way of ['a tap on the dim', 'a pull that flings it down'] as const)
  test.skipIf(!behaviour || engine !== 'chromium')(`a phone's sheet on its way out by ${way} has let the app go, and a shortcut is the app's`, async () => {
    const p = await f.page('phone', {}, { ios: true })
    try {
      const { sheet, before } = await sheetOpen(p)
      if (way === 'a tap on the dim') {
        const title = (await p.locator('.sidebar .side-title-pill').boundingBox())!
        await p.touchscreen.tap(title.x + title.width / 2, title.y + title.height / 2)
      } else {
        const head = (await sheet.locator('.panel-head').boundingBox())!
        const hand = await finger(p, { x: head.x + head.width / 2 })
        const y = head.y + head.height / 2
        await hand.down(y)
        for (let i = 1; i <= 8; i++) await hand.move(y + i * 40, undefined, { quick: true })
        await hand.up({ quick: true })
      }
      await expect.poll(() => onItsWay(p)).toBe(true)
      expect.soft(await heldNow(p), 'held while it slides away').toEqual(before)
      expect.soft(await sheet.evaluate((el) => [el.hasAttribute('data-away'), el.getAttribute('aria-hidden')]), 'the sheet itself, going').toEqual([true, 'true'])
      await p.keyboard.press('Control+i')
      await p.locator('.inbox-panel').waitFor({ timeout: 4_000 })
      expect(await p.locator('.inbox-panel').count()).toBe(1)
    } finally { await p.context().close() }
  }, 45_000)

// A control of the sheet under a finger while it slides away: "Open to answer" opened its thread
// from a sheet that had already given focus back, and left focus on nothing.
test.skipIf(!behaviour)('a tap on a control of a phone’s sheet that is on its way out runs nothing', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    const now = new Date().toISOString()
    const sessions = [{ id: f.demo.thread.id, title: 'Release notes for 2.4', machine: 'Studio', state: 'waiting', since: now, question: 'Which version name?' }]
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 0, waiting: 1, failed: 0 }], sessions } }))
    const { sheet } = await sheetOpen(p)
    await sheet.getByRole('tab', { name: /^Waiting/ }).tap()
    const answer = sheet.locator('.ov-open').first()
    await answer.waitFor()
    const here = await p.evaluate(() => location.hash)
    // Every finger and click the page gets, and the clicks that reach the control.
    await answer.evaluate((el) => {
      addEventListener('touchstart', () => { document.body.dataset['touches'] = String(Number(document.body.dataset['touches'] ?? 0) + 1) }, true)
      addEventListener('click', () => { document.body.dataset['clicks'] = String(Number(document.body.dataset['clicks'] ?? 0) + 1) }, true)
      el.addEventListener('click', () => { document.body.dataset['ran'] = '1' }, true)
    })
    const title = (await p.locator('.sidebar .side-title-pill').boundingBox())!
    await p.touchscreen.tap(title.x + title.width / 2, title.y + title.height / 2)
    await expect.poll(() => onItsWay(p)).toBe(true)
    await expect.poll(() => p.evaluate(() => document.body.dataset['clicks'])).toBe('1')
    const focus = () => p.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()}.${a.className}` : 'none' })
    const given = await focus()
    // Where the control is now, still on the screen: the finger goes there.
    const at = (await answer.boundingBox())!
    expect(at.y + at.height / 2).toBeLessThan(844)
    await p.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2)
    // The finger came down on what is still drawn of the sheet: neither the control nor what lies behind it is pressed.
    await expect.poll(() => p.evaluate(() => document.body.dataset['touches'])).toBe('2')
    await p.waitForTimeout(150)
    expect(await p.evaluate(() => document.body.dataset['clicks'])).toBe('1')
    expect(await p.evaluate(() => document.body.dataset['ran'])).toBeUndefined()
    expect(await sheet.evaluate((el) => [el.hasAttribute('data-away'), el.getAttribute('aria-hidden')])).toEqual([true, 'true'])
    expect(await p.evaluate(() => location.hash)).toBe(here)
    // The slide ends: he is where he was, and focus is where the close had put it.
    await sheet.evaluate((el) => { for (const a of el.getAnimations()) a.finish() })
    await sheet.waitFor({ state: 'detached' })
    expect(await p.evaluate(() => location.hash)).toBe(here)
    expect(await focus()).toBe(given)
  } finally { await p.context().close() }
}, 45_000)
