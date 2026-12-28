// Motion that never ends (here an agent's working dots and the busy halo in the list) holds still
// while the app's window is not the one in use, and moves again when it is: a page held still draws
// no frames at all, where the dots alone made it draw at the display's full rate (web/src/still.ts).
//
// On a display faster than 120 Hz the same motion goes in 60 steps a second, so the browser draws 60
// frames a second and not the display's 360, and the page itself does nothing for them. `fast` is a browser with no frame-rate
// cap, standing for such a display: left alone it draws thousands of frames a second for the dots.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let fast: Fold
let busy: ThreadChannel
let fastBusy: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  busy = await f.demo.kimaki.threads.create({ name: 'Rebuild the index' })
  await busy.send('Rebuilding the index.')
  fast = await startFold({ args: ['--disable-frame-rate-limit', '--disable-gpu-vsync'] })
  fastBusy = await fast.demo.kimaki.threads.create({ name: 'Rebuild the index' })
  await fastBusy.send('Rebuilding the index.')
}, 240_000)
afterAll(async () => { if (f) await f.stop(); if (fast) await fast.stop() })

// Existing bots signal work through the gateway without negotiating activity-v1.
// Check the real sidebar transition before focusing the thread, then its dots.
async function open(f: Fold, busy: ThreadChannel): Promise<Page> {
  const p = await f.page('desktop')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const row = p.locator(`.sidebar [data-nav="${busy.id}"][data-thread-row]`).first()
  // An idle, read thread starts under Older. Its first typing pulse must
  // bring it into the list without needing a visit to the thread.
  await busy.sendTyping()
  await row.waitFor()
  await expect.poll(() => row.getAttribute('data-thread-activity')).toBe('busy')
  // Navigate without leaving a hover animation over the row during tracing.
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, busy.id)
  await p.locator('.working-dots i').first().waitFor()
  expect(await row.getAttribute('data-thread-activity')).toBe('busy')
  await p.waitForFunction(() => document.getAnimations().every((a) => a.effect?.getComputedTiming().iterations === Infinity || a.playState !== 'running'))
  return p
}
// How far the endless motion has run, summed over every such animation.
const ran = (p: Page) => p.evaluate(() => document.getAnimations().filter((a) => (a.effect?.getComputedTiming().iterations ?? 1) === Infinity).reduce((t, a) => t + Number(a.currentTime ?? 0), 0))
const states = (p: Page) => p.evaluate(() => [...new Set(document.getAnimations().filter((a) => (a.effect?.getComputedTiming().iterations ?? 1) === Infinity).map((a) => a.playState))])
const steps = (p: Page) => p.evaluate(() => [...new Set(document.getAnimations().filter((a) => a.effect?.getTiming().iterations === Infinity).map((a) => String(a.effect!.getTiming().easing).split('(')[0]))])
// Apple's systems draw the whole screen at its full rate for a layer with an endless motion, paused or not (still.ts). In steps
// it is on none. Those that are otherwise:
const misplaced = (p: Page) => p.evaluate(() => document.getAnimations().filter((a) => a.effect?.getTiming().iterations === Infinity && (a.playState === 'paused') !== a.effect!.getTiming().easing!.startsWith('steps(')).map((a) => `${(a as CSSAnimation).animationName} ${a.playState} ${a.effect!.getTiming().easing}`))
const recalcs = async (p: Page) => {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Performance.enable')
  const { metrics } = await cdp.send('Performance.getMetrics')
  await cdp.detach()
  return metrics.find((m) => m.name === 'RecalcStyleCount')!.value
}
// Frames the page drew in half a second, from the compositor's own count.
async function frames(p: Page) {
  const cdp = await p.context().newCDPSession(p)
  const drawn: string[] = []
  cdp.on('Tracing.dataCollected', ((e: { value: Array<{ name: string }> }) => { for (const v of e.value) if (v.name === 'DrawFrame') drawn.push(v.name) }) as never)
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['disabled-by-default-devtools.timeline.frame'] } })
  await p.waitForTimeout(500)
  const done = new Promise<void>((resolve) => cdp.once('Tracing.tracingComplete', () => resolve()))
  await cdp.send('Tracing.end')
  await done
  await cdp.detach()
  return drawn.length
}

test.skipIf(!behaviour)('paused, endless motion is on no layer; it looks as it did, and goes on from there on its own', async () => {
  const p = await open(f, busy)
  try {
    await focus(p, true)
    expect(await states(p)).toEqual(['running'])
    expect(await misplaced(p)).toEqual([])
    const looks = () => p.evaluate(() => [...document.querySelectorAll('.working-dots i')].map((el) => { const { opacity, transform } = getComputedStyle(el), { a, f } = new DOMMatrix(transform); return [Number(opacity), a, f] }))
    await focus(p, false)
    // Paused a moment after it is asked to.
    await p.evaluate(async () => { await Promise.all(document.getAnimations().map((a) => a.ready)) })
    expect(await states(p)).toEqual(['paused'])
    expect(await misplaced(p)).toEqual([])
    const held = await looks(), at = await ran(p)
    // In steps it stands where its last picture was: between where it was a picture ago and where it is.
    const own = (back: number) => p.evaluate((back) => { for (const a of document.getAnimations()) if (a.effect?.getTiming().iterations === Infinity) { a.effect.updateTiming({ easing: 'linear' }); a.currentTime = Number(a.currentTime) - back } }, back)
    await own(0)
    const now = await looks()
    await own(1000 / 60)
    const before = await looks()
    expect(held.length).toBe(3)
    for (const [i, dot] of held.entries()) for (const [n, x] of dot.entries()) {
      expect(x).toBeGreaterThan(Math.min(now[i]![n]!, before[i]![n]!) - 0.05)
      expect(x).toBeLessThan(Math.max(now[i]![n]!, before[i]![n]!) + 0.05)
    }
    await own(-1000 / 60)
    await focus(p, true)
    expect(await states(p)).toEqual(['running'])
    expect(await misplaced(p)).toEqual([])
    expect(await ran(p)).toBeGreaterThanOrEqual(at)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('endless motion holds still while the window is not in use, and moves again when it is', async () => {
  const p = await open(f, busy)
  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  // In use: the dots move, and the page draws.
  await expect.poll(() => p.evaluate(() => document.documentElement.hasAttribute('data-still'))).toBe(!(await p.evaluate(() => document.hasFocus())))
  // Another window takes the focus.
  await p.evaluate(() => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false }); window.dispatchEvent(new Event('blur')) })
  await expect.poll(() => p.evaluate(() => document.documentElement.hasAttribute('data-still'))).toBe(true)
  expect(await states(p)).toEqual(['paused'])
  // What begins meanwhile is held too.
  await p.evaluate(() => { const last = [...document.querySelectorAll('.working-dots')].at(-1)!; last.after(last.cloneNode(true)) })
  await p.waitForTimeout(100)
  expect(await states(p)).toEqual(['paused'])
  // The frame that shows them held is the last one, but for the working time beside them: one frame a second.
  await p.waitForTimeout(200)
  expect(await frames(p)).toBeLessThanOrEqual(1)
  // Back to the app: the same motion runs on from where it held.
  await p.evaluate(() => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true }); window.dispatchEvent(new Event('focus')) })
  await expect.poll(() => p.evaluate(() => document.documentElement.hasAttribute('data-still'))).toBe(false)
  expect(await states(p)).toEqual(['running'])
  expect(await frames(p)).toBeGreaterThan(5)
  await p.context().close()
})

const focus = (p: Page, on: boolean) => p.evaluate((on) => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => on }); window.dispatchEvent(new Event(on ? 'focus' : 'blur')) }, on)

test.skipIf(!behaviour)('on a display faster than 120 Hz endless motion moves at 60 steps a second, and the page draws no more', async () => {
  const p = await open(fast, fastBusy)
  await focus(p, true)
  // The display's rate is read from a few frames, then the motion goes in steps.
  await expect.poll(() => steps(p)).toEqual(['steps'])
  expect(await states(p)).toEqual(['running'])
  // All of it on one beat: two that change by turns would draw twice as often.
  expect(await p.evaluate(() => document.getAnimations().filter((a) => a.effect!.getTiming().iterations === Infinity).every((a) => { const beat = Number(a.startTime) / (1000 / 60); return Math.abs(beat - Math.round(beat)) < 0.01 }))).toBe(true)
  // The page is not woken for a step.
  const styles = await recalcs(p)
  await p.waitForTimeout(500)
  expect((await recalcs(p)) - styles).toBeLessThanOrEqual(6)
  const before = await ran(p)
  const drawn = await frames(p)
  expect(await ran(p)).toBeGreaterThan(before + 400)
  expect(drawn).toBeGreaterThan(10)
  expect(drawn).toBeLessThanOrEqual(45)
  // Not in use: nothing is drawn.
  await focus(p, false)
  await p.waitForTimeout(200)
  const held = await ran(p)
  expect(await frames(p)).toBeLessThanOrEqual(1)
  expect(await ran(p)).toBe(held)
  // In use again: on from where it held.
  await focus(p, true)
  await p.waitForTimeout(100)
  const again = await frames(p)
  expect(again).toBeGreaterThan(10)
  expect(again).toBeLessThanOrEqual(45)
  // Motion that starts later goes in steps too, and motion its rule no longer names is gone for good.
  await p.addStyleTag({ content: '@keyframes probe-pulse { 50% { opacity: 0.4 } } .probe-pulse { animation: probe-pulse 1s linear infinite; animation-play-state: var(--ambient, running); }' })
  await p.evaluate(() => { const el = document.createElement('div'); el.id = 'probe'; el.className = 'probe-pulse'; el.textContent = 'probe'; document.body.append(el) })
  const probe = () => p.evaluate(() => document.getElementById('probe')!.getAnimations().map((a) => [a.playState, Number(a.currentTime)] as const))
  await p.waitForTimeout(300)
  const first = await probe()
  expect(first.map(([s]) => s)).toEqual(['running'])
  expect(await steps(p)).toEqual(['steps'])
  await p.waitForTimeout(300)
  expect((await probe())[0]![1]).toBeGreaterThan(first[0]![1] + 150)
  await p.evaluate(() => { document.getElementById('probe')!.className = '' })
  await p.waitForTimeout(300)
  expect(await probe()).toEqual([])
  await p.context().close()
})

// The outlines above a chat stand for the page before the loaded one: always there, and out of view while he reads the
// newest. (A display of any rate; `fast` is the one whose motion goes in steps.)
test.skipIf(!behaviour).each(['60 Hz', 'fast'])('endless motion out of view holds still, and moves as it comes into view (%s)', async (rate) => {
  const own = rate === 'fast' ? fast : f, p = await own.page('desktop')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await own.go(p, `#/c/${own.demo.thread.id}`)
  await focus(p, true)
  await p.addStyleTag({ content: '@keyframes probe-pulse { 50% { opacity: 0.4 } } #probe > i { position: absolute; top: 3000px; display: block; height: 40px; width: 40px; background: red; animation: probe-pulse 1s linear infinite; animation-play-state: var(--ambient, running); }' })
  await p.evaluate(() => { const el = document.createElement('div'); el.id = 'probe'; el.style.cssText = 'position: fixed; inset: 0 auto auto 0; width: 80px; height: 300px; overflow: auto'; el.innerHTML = '<i></i>'; document.body.append(el) })
  const time = () => p.evaluate(() => Number(document.querySelector('#probe > i')!.getAnimations()[0]!.currentTime))
  const runs = async () => { const was = await time(); await p.waitForTimeout(300); return (await time()) - was }
  await expect.poll(runs).toBe(0)
  const inSteps = () => p.evaluate(() => document.querySelector('#probe > i')!.getAnimations()[0]!.effect!.getTiming().easing!.startsWith('steps('))
  expect(await inSteps()).toBe(true)
  await p.evaluate(() => { document.getElementById('probe')!.scrollTop = 5000 })
  await expect.poll(runs).toBeGreaterThan(150)
  if (rate !== 'fast') expect(await inSteps()).toBe(false)
  const on = await time()
  await p.evaluate(() => { document.getElementById('probe')!.scrollTop = 0 })
  await expect.poll(runs).toBe(0)
  // On from where it held, not ahead by the time it was away.
  const held = await time()
  expect(held).toBeGreaterThanOrEqual(on)
  await p.waitForTimeout(1500)
  await p.evaluate(() => { document.getElementById('probe')!.scrollTop = 5000 })
  await p.waitForTimeout(200)
  expect(await time()).toBeLessThan(held + 1200)
  await p.context().close()
})

// A list that loads starts two motions on each of its shapes in one frame. Read and written one by one, each had the
// page's styles worked out anew.
test.skipIf(!behaviour)('motions that start together are all read before one of them is changed', async () => {
  const p = await open(f, busy)
  try {
    const told = await p.evaluate(async () => {
      const told: string[] = [], proto = KeyframeEffect.prototype, { getKeyframes, setKeyframes } = proto
      proto.getKeyframes = function () { told.push('r'); return getKeyframes.call(this) }
      proto.setKeyframes = function (frames) { told.push('w'); setKeyframes.call(this, frames) }
      const room = document.createElement('div')
      room.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:99'
      room.innerHTML = '<div class="outlines"></div>'.repeat(12)
      document.body.append(room)
      while (told.filter((t) => t === 'w').length < 12) { told.push(' '); await new Promise((r) => requestAnimationFrame(r)) }
      room.remove()
      Object.assign(proto, { getKeyframes, setKeyframes })
      return told.join('').split(' ').filter(Boolean)
    })
    expect(told.filter((frame) => !/^r+w+$/.test(frame)), 'frames in which one was read after another was written').toEqual([])
    expect(Math.max(...told.map((frame) => frame.length)), 'more than one in a frame').toBeGreaterThan(2)
  } finally { await p.context().close() }
}, 60_000)
