// A phone's member list is a drawer, as Discord's iPhone app (his film, 12 Dec 17:19, item 107):
// a tap on the chat's name brings its page (Members first) up from the foot of the screen as a
// sheet at its whole height, the chat kept under it, dimmed, its head in view above the sheet's
// top; dragged down it goes, Back closes it, and a member tapped in it opens their profile over
// it. The Members item of the chat's options opens the member list as the same drawer. An iPad
// and a computer keep their page and column. Run as the iPhone and iPad app (touch, ios).

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, safeArea, startFold, stills, still, type Fold, engine } from './fold-kit.ts'
import { shownText } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const PHONE = { width: 440, height: 956 }
const IPAD = { width: 1376, height: 1032 }
const drawer = '.sheet-layer.phone > .sheet.panel-sheet'

type Touch = { send: (type: string, points: { x: number; y: number }[]) => Promise<unknown> }
const touch = async (p: Page): Promise<Touch> => {
  const cdp = await p.context().newCDPSession(p)
  return { send: (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints }) }
}
const drag = async (t: Touch, p: Page, x: number, from: number, to: number, steps = 8) => {
  await t.send('touchStart', [{ x, y: from }])
  for (let i = 1; i <= steps; i++) { await t.send('touchMove', [{ x, y: from + ((to - from) * i) / steps }]); await p.waitForTimeout(16) }
  await t.send('touchEnd', [])
  await p.waitForTimeout(600)
}
const rect = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) } })

async function openPage(p: Page) {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .chat-title').tap()
  await p.locator(drawer).waitFor()
  await p.locator(`${drawer} .member`).first().waitFor()
  await p.waitForTimeout(500)
}

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: the chat\'s name opens its page as a drawer over the chat at its whole height; a member opens their profile over it; dragged down it goes', async () => {
  const p = await f.page(PHONE, {}, { touch: true, ios: true })
  try {
    await openPage(p)
    const hash = await p.evaluate(() => location.hash)
    // The page is in the drawer, not a page of the app: the chat stays where it was under it.
    expect(await p.locator('.app > .side-panel').count()).toBe(0)
    expect(await p.locator('.app > section.chat .chat-header').count()).toBe(1)
    expect(await p.evaluate(() => getComputedStyle(document.querySelector('.app > section.chat')!).transform)).toBe('none')
    expect(await p.evaluate(() => location.hash)).toBe(hash)
    // Its whole height from the first: its foot on the screen's, its top a little way down, the
    // chat's head in view (dimmed) above it.
    const at = await rect(p, drawer)
    expect(at.bottom).toBe(PHONE.height)
    expect(at.top).toBeGreaterThan(0)
    expect(at.top).toBeLessThanOrEqual(PHONE.height * 0.1)
    expect(await p.evaluate((top) => document.elementFromPoint(200, top / 2)?.matches('.sheet-layer.phone') ?? false, at.top)).toBe(true)
    // The page itself, as the full-screen page had it: its head (Back first), what it is, its tabs, Members chosen.
    const sheet = p.locator(drawer)
    expect(await sheet.locator('.panel-head button').evaluateAll((all) => all.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getAttribute('aria-label')))).toEqual(['Close panel', 'Search', 'Notifications', 'Edit channel', 'More options'])
    expect(await sheet.locator('.channel-page-name').innerText()).toBe('kimaki')
    expect(await sheet.getByRole('tab', { name: 'Members' }).getAttribute('aria-selected')).toBe('true')
    expect(await shownText(sheet.locator('.panel-section').first())).toMatch(/^Online —\s+\d+$/)
    // A member's rows as the page's: 16pt in from the sides.
    const card = await rect(p, `${drawer} .member-card`)
    expect([card.left, PHONE.width - card.right]).toEqual([16, 16])
    // A member: their profile, over the drawer and the whole screen, the drawer still under it.
    await sheet.locator('.member').first().tap()
    const profile = p.locator('.sheet.profile-sheet')
    await profile.waitFor()
    await p.waitForTimeout(500)
    expect((await rect(p, '.sheet.profile-sheet')).bottom).toBe(PHONE.height)
    expect(await profile.evaluate((el) => el.closest('.sheet-layer')!.getBoundingClientRect().top)).toBe(0)
    // A drag on the profile moves the profile, not the drawer under it.
    const t = await touch(p)
    const head = (await profile.boundingBox())!
    await drag(t, p, head.x + head.width / 2, head.y + 40, head.y + 400)
    await expect.poll(() => p.locator('.sheet.profile-sheet').count()).toBe(0)
    expect((await rect(p, drawer)).top).toBe(at.top)
    // Dragged down a little it springs back; dragged down past the mark it goes, the chat as it was.
    const grip = (await sheet.locator('.panel-head').boundingBox())!
    await drag(t, p, grip.x + grip.width / 2, grip.y + 20, grip.y + 80)
    expect((await rect(p, drawer)).top).toBe(at.top)
    await drag(t, p, grip.x + grip.width / 2, grip.y + 20, grip.y + 500)
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    expect(await p.locator('.app > section.chat .chat-header').count()).toBe(1)
    expect(await p.evaluate(() => location.hash)).toBe(hash)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone, as the app: Back closes the drawer, and the chat\'s Members opens the member list as the same drawer', async () => {
  const p = await f.page(PHONE, {}, { touch: true, ios: true })
  try {
    await openPage(p)
    await p.evaluate(() => history.back())
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    expect(await p.locator('.app > section.chat .chat-header').count()).toBe(1)
    // The chat's options (More on its page): Members is the member list, in the drawer.
    await openPage(p)
    await p.locator(drawer).getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-layer .sheet').getByRole('menuitem', { name: 'Members' }).tap()
    await p.locator(`${drawer} .members-panel .member`).first().waitFor()
    expect(await p.locator('.app > .side-panel').count()).toBe(0)
    expect(await p.locator(`${drawer} .panel-head .panel-title`).innerText()).toContain('Members')
    expect((await rect(p, drawer)).bottom).toBe(PHONE.height)
    await p.locator(drawer).getByRole('button', { name: 'Close panel' }).tap()
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: a pull down that starts on a member row takes the drawer away and opens no profile', async () => {
  const p = await f.page(PHONE, {}, { touch: true, ios: true })
  try {
    await openPage(p)
    const t = await touch(p)
    const row = (await p.locator(`${drawer} .member`).first().boundingBox())!
    // His pull (film 609.72): 125pt down in about 60 ms, from a member's row.
    await drag(t, p, row.x + 120, row.y + row.height / 2, row.y + row.height / 2 + 300, 4)
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    expect(await p.locator('.sheet.profile-sheet').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: a pull down and to the side moves the drawer down only; nothing slides sideways', async () => {
  const p = await f.page(PHONE, {}, { touch: true, ios: true })
  try {
    await openPage(p)
    const t = await touch(p)
    const head = (await p.locator(`${drawer} .panel-head`).boundingBox())!
    // His pull at 398.13 went 81pt sideways as it went 203pt down; the page then jumped 63px to the
    // right. In the drawer only the drawer moves, and only down.
    const places = () => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.app > *, .sheet-layer .sheet, .sheet-layer .side-panel')].map((el) => Math.round(el.getBoundingClientRect().left)))
    const before = await places()
    const sideways = async () => (await places()).filter((x, i) => x !== before[i])
    const x = head.x + 120, y = head.y + 30
    await t.send('touchStart', [{ x, y }])
    const seen: number[] = []
    for (let i = 1; i <= 10; i++) {
      await t.send('touchMove', [{ x: x + i * 8, y: y + i * 9 }])
      await p.waitForTimeout(16)
      seen.push(...(await sideways()))
    }
    expect((await rect(p, drawer)).top).toBeGreaterThan(16 + 40)
    await t.send('touchEnd', [])
    await p.waitForTimeout(600)
    seen.push(...(await sideways()))
    expect(seen).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone, as the app, motion on: the drawer rises from the foot on the drawers\' clock, decelerating, with no overshoot', async () => {
  const p = await f.page(PHONE, {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').waitFor()
    await p.evaluate(() => new MutationObserver(() => { for (const a of document.getAnimations()) a.pause() }).observe(document.body, { childList: true, subtree: true }))
    await p.locator('.chat-header .chat-title').tap()
    await p.locator(drawer).waitFor()
    const timing = await p.evaluate(() => {
      const css = getComputedStyle(document.documentElement)
      const a = document.querySelector('.sheet.panel-sheet')!.getAnimations().find((x) => (x as CSSAnimation).animationName === 'sheet-in')!
      const t = a.effect!.getTiming()
      return { ms: Number(t.duration), ease: getComputedStyle(document.querySelector('.sheet.panel-sheet')!).animationTimingFunction, want: { ms: ((v) => parseFloat(v) * (v.endsWith('ms') ? 1 : 1000))(css.getPropertyValue('--sheet-move').trim()), ease: css.getPropertyValue('--sheet-ease').trim() } }
    })
    expect(timing.ms).toBe(timing.want.ms)
    const curve = (v: string) => v.replace(/[^\d.,]/g, '').split(',').map(Number)
    expect(curve(timing.ease)).toEqual(curve(timing.want.ease))
    // Where its top is, frame by frame: from the foot, always moving up, never past its place.
    const tops: number[] = []
    for (let ms = 0; ms <= timing.ms; ms += 16) tops.push(await p.evaluate((ms) => {
      for (const a of document.getAnimations()) { a.pause(); a.currentTime = ms }
      return document.querySelector('.sheet.panel-sheet')!.getBoundingClientRect().top
    }, ms))
    expect(tops[0]).toBeGreaterThanOrEqual(PHONE.height - 2)
    for (let i = 1; i < tops.length; i++) expect(tops[i]).toBeLessThanOrEqual(tops[i - 1]! + 0.01)
    expect(Math.min(...tops)).toBeGreaterThanOrEqual(16 - 0.5)
    expect(tops.at(-1)).toBeCloseTo(16, 0)
    // Decelerating: faster over its first fifth of the time than over the next two fifths, and
    // those faster than the last two.
    const at = (f: number) => tops[Math.round((tops.length - 1) * f)]!
    const speed = (a: number, b: number) => (at(a) - at(b)) / (b - a)
    expect(speed(0, 0.2)).toBeGreaterThan(speed(0.2, 0.6))
    expect(speed(0.2, 0.6)).toBeGreaterThan(speed(0.6, 1))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPad, as the app, and a computer keep their page and column', async () => {
  const p = await f.page(IPAD, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.app > .channel-panel .member').first().waitFor()
    expect(await p.locator('.sheet-layer').count()).toBe(0)
  } finally { await p.context().close() }
  const d = await f.page('desktop')
  try {
    await f.go(d, `#/c/${f.demo.kimaki.id}`)
    await d.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click()
    await d.locator('.app > .side-panel.members-panel .member').first().waitFor()
    expect(await d.locator('.sheet-layer').count()).toBe(0)
  } finally { await d.context().close() }
}, 90_000)

// FOLD_SHOTS: the gesture filmed as the app on a phone with the iPhone's insets, motion on, in
// both themes: the tap on the name, the drawer on its way up and at rest, a member's profile over
// it, and a drag down part of the way.
for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the member drawer, phone, ${theme} theme`, async () => {
    const p = await f.page(PHONE, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true, ios: true })
    try {
      await safeArea(p, { top: 62, bottom: 34 })
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.waitForTimeout(800)
      await still(p, `members-drawer-${theme}-0-chat`)
      await p.evaluate(() => new MutationObserver(() => { for (const a of document.getAnimations()) a.pause() }).observe(document.body, { childList: true, subtree: true }))
      await p.locator('.chat-header .chat-title').tap()
      await p.locator(drawer).waitFor()
      for (const ms of [40, 90, 160, 360]) {
        await p.evaluate((ms) => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = ms } }, ms)
        await still(p, `members-drawer-${theme}-1-up-${String(ms).padStart(3, '0')}`)
      }
      await p.evaluate(() => { for (const a of document.getAnimations()) a.finish() })
      await p.locator(`${drawer} .member`).first().waitFor()
      await still(p, `members-drawer-${theme}-2-open`)
      await p.locator(`${drawer} .member`).first().tap()
      await p.locator('.sheet.profile-sheet').waitFor()
      await p.evaluate(() => { for (const a of document.getAnimations()) a.finish() })
      await still(p, `members-drawer-${theme}-3-profile`)
      await p.evaluate(() => history.back())
      await expect.poll(() => p.locator('.sheet.profile-sheet').count()).toBe(0)
      const t = await touch(p)
      const grip = (await p.locator(`${drawer} .panel-head`).boundingBox())!
      await t.send('touchStart', [{ x: grip.x + 200, y: grip.y + 20 }])
      for (let i = 1; i <= 8; i++) { await t.send('touchMove', [{ x: grip.x + 200, y: grip.y + 20 + i * 40 }]); await p.waitForTimeout(16) }
      await still(p, `members-drawer-${theme}-4-drag`)
      await t.send('touchEnd', [])
    } finally { await p.context().close() }
  }, 90_000)
