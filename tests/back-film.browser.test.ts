// Leaving a conversation and the member list on a phone, against Discord's iPhone app frame by
// frame (film 1, 12 Dec, evidence/astra-film-01-2026-12-12: both apps on the same iPhone; rows
// X106, X050).
// - Back to the list: Discord's conversation goes off to the right on drawn frames of
//   12/20/30/41/52/63/73/82/90/96% (six runs), at rest by about 200 ms. Ours was off in 4 to 7
//   frames, 19% across in its first (--nav's curve, which the iPhone draws from its second frame).
// - The member list (a whole-height drawer) goes down off the screen 217 ms after it sets off;
//   ours went on the message sheet's 160 ms, over nearly twice the way.
// Run in Chromium and WebKit (FOLD_ENGINE=webkit): taps and Back only, no Chromium-only input.
// The member list has no X on a touch screen (SheetDismiss): Back puts it away, on the same leave.
// The curve tests read the animations paused at chosen times: they check --nav-back and
// --popsheet-out-whole against the film's numbers, which those were fitted to, at an ideal 60 Hz.
// The iPhone drawing the curve's second frame first is taken from the film. The drawn-frame tests
// let each motion run and judge the frames the page draws (drawn-frames.ts); a page that stalls
// must fail them.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { judge, stall, startFilm, stopFilm } from './drawn-frames.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const FRAME = 1000 / 60

async function phone(): Promise<Page> {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-history .message').last().waitFor()
  await p.waitForTimeout(300)
  return p
}

// Every animation `selector`'s element gets from now on is held at its start, to be read at each frame's time.
const holdAnimations = (p: Page, selector: string) => p.evaluate((selector) => {
  const animate = Element.prototype.animate
  Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
    const a = animate.apply(this, args)
    if (this.matches(selector)) a.pause()
    return a
  }
  document.addEventListener('transitionrun', (e) => {
    const el = e.target as Element
    if (el.matches(selector)) for (const a of el.getAnimations()) a.pause()
  }, true)
}, selector)

test.skipIf(!behaviour)('phone, as the app, the curve: Back to the list slides the conversation off on Discord\'s drawn frames', async () => {
  const p = await phone()
  try {
    await holdAnimations(p, '.app > .chat')
    await p.locator('.chat-header .menu').first().tap()
    await expect.poll(() => p.evaluate(() => document.querySelector('.app > .chat')?.getAnimations().length ?? 0)).toBeGreaterThan(0)
    const across = (t: number) => p.evaluate((t) => {
      const chat = document.querySelector('.app > .chat')!
      for (const a of chat.getAnimations()) a.currentTime = t
      return +(chat.getBoundingClientRect().left / innerWidth).toFixed(3)
    }, t)
    // The iPhone draws the curve's second frame first: Discord's first ten drawn frames.
    const discord = [0.12, 0.20, 0.30, 0.41, 0.52, 0.63, 0.73, 0.82, 0.90, 0.96]
    const ours: number[] = []
    for (let k = 0; k < discord.length; k++) ours.push(await across((k + 2) * FRAME))
    console.log('back', JSON.stringify({ ours, discord }))
    for (let k = 0; k < discord.length; k++) expect(Math.abs(ours[k]! - discord[k]!), `drawn frame ${k + 1}`).toBeLessThanOrEqual(0.04)
    expect(await across(150), 'still on the screen at 150 ms').toBeLessThan(0.9)
    expect(await across(199.9), 'off by 200 ms').toBeGreaterThanOrEqual(0.99)
    // Let go, it ends on the list.
    await p.evaluate(() => { for (const a of document.querySelector('.app > .chat')!.getAnimations()) a.play() })
    await expect.poll(() => p.evaluate(() => document.querySelector('.sidebar')?.getBoundingClientRect().left ?? null)).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('phone, as the app, the curve: the member list goes down off the screen on Discord\'s time, not the message sheet\'s', async () => {
  const p = await phone()
  try {
    await p.locator('.chat-header .chat-title').tap()
    const sheet = '.sheet-layer.phone > .sheet.panel-sheet'
    await p.locator(`${sheet} .member`).first().waitFor()
    await expect.poll(() => p.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0)
    const rest = await p.locator(sheet).evaluate((el) => el.getBoundingClientRect().top)
    const height = await p.locator(sheet).evaluate((el) => el.getBoundingClientRect().height)
    await holdAnimations(p, sheet)
    await p.goBack()
    await expect.poll(() => p.evaluate((s) => document.querySelector(s)?.getAnimations().length ?? 0, sheet)).toBeGreaterThan(0)
    const down = (t: number) => p.evaluate(({ s, t, rest, height }) => {
      const el = document.querySelector(s)!
      for (const a of el.getAnimations()) a.currentTime = t
      return +((el.getBoundingClientRect().top - rest) / height).toFixed(3)
    }, { s: sheet, t, rest, height })
    // Discord's, pulled down: 6/8/17/28/41/52/63/71/79/85/89% of the way in its first eleven frames.
    const discord = [0.06, 0.08, 0.17, 0.28, 0.41, 0.52, 0.63, 0.71, 0.79, 0.85, 0.89]
    const ours: number[] = []
    for (let k = 0; k < discord.length; k++) ours.push(await down((k + 1) * FRAME))
    console.log('members', JSON.stringify({ ours, discord }))
    for (let k = 0; k < discord.length; k++) expect(Math.abs(ours[k]! - discord[k]!), `drawn frame ${k + 1}`).toBeLessThanOrEqual(0.05)
    expect(await down(200), 'still on the screen at 200 ms').toBeLessThan(0.99)
    expect(await down(219.9), 'off by 220 ms').toBeGreaterThanOrEqual(0.99)
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const slow of [false, true]) test.skipIf(!behaviour)(`phone, as the app, drawn frames: Back and the member list's close are drawn frame by frame where their curves say${slow ? ', and a page that stalls fails it' : ''}`, async () => {
  const p = await phone()
  try {
    // The member list, down off the screen from its Close.
    const sheet = '.sheet-layer.phone > .sheet.panel-sheet'
    await p.locator('.chat-header .chat-title').tap()
    await p.locator(`${sheet} .member`).first().waitFor()
    await expect.poll(() => p.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0)
    const box = (await p.locator(sheet).evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, height: r.height } }))
    if (slow) await stall(p)
    await startFilm(p, sheet)
    await p.goBack()
    await p.locator(sheet).waitFor({ state: 'detached' })
    const down = judge(await stopFilm(p), 220, (d) => (d.rect!.top - box.top) / box.height)
    // Back to the list.
    await startFilm(p, '.app > .chat')
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.sidebar.open').waitFor()
    await p.waitForTimeout(400)
    const back = judge(await stopFilm(p), 200, (d) => d.rect!.left / d.rect!.width)
    console.log(slow ? 'stalled' : 'drawn', JSON.stringify({ down, back }))
    if (slow) {
      expect(down.ok, 'a stalled close is caught').toBe(false)
      expect(back.ok, 'a stalled Back is caught').toBe(false)
    } else if (engine === 'webkit') {
      expect(down).toMatchObject({ ok: true })
      // WebKit here (Linux, headless, painting in software) spends 110 to 130 ms drawing the frame
      // after Back sets off: its script takes 2 ms, and rel364 does the same. The frames it does
      // draw are where the curve says and come in time; the count and the gaps are not asked.
      expect(back).toMatchObject({ worstOff: expect.any(Number) })
      expect(back.worstOff).toBeLessThanOrEqual(0.03)
      expect(back.late).toBeLessThanOrEqual(70)
    } else {
      expect(down).toMatchObject({ ok: true })
      expect(back).toMatchObject({ ok: true })
    }
  } finally {
    await p.context().close()
  }
}, 60_000)
