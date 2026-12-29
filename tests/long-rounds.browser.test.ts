// WebKit wakes the page at the end of every round of an endless CSS animation once anything listens for one, so
// web/src/still.ts makes the rounds of a minute one. Whoever looks sees no difference: each sign is drawn as its
// stylesheet alone draws it, at every moment, and ends, holds and starts as before. Motion in steps gains nothing by it
// and stays as it is. So does what turns in depth, the loading V: Apple's compositor drew its long round standing, and
// that no test in a page can see, whose computed styles went on as if it turned.
// FOLD_ENGINE=webkit runs it in the engine it is for.

import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

// A sign is taken as it starts, which a busy computer's WebKit tells a second late.
const soon = <T>(get: () => Promise<T>) => expect.poll(get, { timeout: 10_000 })

let f: Fold
let p: Page

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
}, 120_000)
beforeEach(async () => {
  if (!behaviour) return
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.evaluate(() => document.documentElement.removeAttribute('data-lowfps'))
  await inUse(true)
})
afterAll(async () => { await f?.stop() })

const inUse = (on: boolean) => p.evaluate((on) => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => on }); window.dispatchEvent(new Event(on ? 'focus' : 'blur')) }, on)

// The signs that go on without end, by their own class names, away from the app's own.
const SIGNS = `<span class="working-dots"><i></i><i></i><i></i></span><span class="busy-dot"></span><span class="mark-halo" data-visible></span>
  <span class="rec-dot">.</span><span class="loading-rows">.</span><span class="presence"><b></b><b></b><b></b></span><span class="send-mark pending"><svg></svg></span><span class="mark"></span>`
const put = () => p.evaluate((html) => {
  document.getElementById('signs')?.remove()
  const el = document.createElement('div')
  el.id = 'signs'
  el.style.cssText = 'position: fixed; inset: 100px auto auto 100px; z-index: 9999'
  el.innerHTML = html
  document.body.append(el)
}, SIGNS)
type Said = { name: string; state: string; iterations: number; aMinute: number; time: number }
const signs = () => p.evaluate(() => document.getElementById('signs')!.getAnimations({ subtree: true }).map((a): Said => {
  const { duration, iterations } = a.effect!.getComputedTiming()
  return { name: (a as CSSAnimation).animationName, state: a.playState, iterations: iterations!, aMinute: 60_000 / Number(duration), time: Number(a.currentTime) }
}))
// A sign seen in someone's row goes in steps everywhere, and the V turns in depth.
const JOINED = (s: Said) => s.name !== 'status-dots' && s.name !== 'mark-flip'
const NAMES = ['breathe-ring', 'breathe-ring', 'mark-flip', 'rec-blink', 'send-turn', 'skeleton-breathe', 'status-dots', 'status-dots', 'status-dots', 'working-dot', 'working-dot', 'working-dot']

test.skipIf(!behaviour)('an endless motion ends no more than one round a minute, one that turns in depth keeps its own', async () => {
  await put()
  await soon(async () => (await signs()).map((s) => s.name).sort()).toEqual(NAMES)
  await soon(async () => Math.max(...(await signs()).filter(JOINED).map((s) => s.aMinute))).toBeLessThanOrEqual(1)
  expect(Object.fromEntries((await signs()).filter((s) => !JOINED(s)).map((s) => [s.name, Math.round(s.aMinute)]))).toEqual({ 'mark-flip': 33, 'status-dots': 50 })
  expect((await signs()).every((s) => s.state === 'running' && s.iterations === Infinity)).toBe(true)
})

// Beside it the same signs, compared before still.ts hears of their start. In one page: a WebKit short of time draws a page to its
// last frame, each page to its own. `lowfps`: the Linux app, whose signs go in a few steps (animation-timing-function,
// which counts anew in each part of a round).
test.skipIf(!behaviour).each([false, true])('it is drawn as its stylesheet draws it (in steps: %s)', async (lowfps) => {
  await p.evaluate((on) => { document.documentElement.toggleAttribute('data-lowfps', on) }, lowfps)
  await put()
  await soon(async () => (await signs()).length).toBe(NAMES.length)
  // Each is taken as it starts, the last dot 0.3 s after the first.
  await soon(async () => [...new Set((await signs()).filter((s) => s.aMinute > 1).map((s) => s.name))].sort()).toEqual(lowfps ? ['breathe-ring', 'mark-flip', 'status-dots', 'working-dot'] : ['mark-flip', 'status-dots'])
  const off = await p.evaluate((html) => {
    const plain = document.createElement('div')
    plain.style.cssText = document.getElementById('signs')!.style.cssText
    plain.innerHTML = html
    document.body.append(plain)
    const all = (root: Element) => root.getAnimations({ subtree: true }).map((a) => ({ a, el: (a.effect as KeyframeEffect).target!, pseudo: (a.effect as KeyframeEffect).pseudoElement, name: (a as CSSAnimation).animationName, delay: a.effect!.getTiming().delay! }))
      .sort((x, y) => x.name.localeCompare(y.name) || x.delay - y.delay || x.el.className.length - y.el.className.length)
    const here = all(document.getElementById('signs')!), there = all(plain)
    const looks = ({ el, pseudo }: (typeof here)[0]) => { const s = getComputedStyle(el, pseudo), m = new DOMMatrix(s.transform === 'none' ? '' : s.transform); return [Number(s.opacity), m.a, m.b, m.d, m.f, s.scale === 'none' ? 1 : parseFloat(s.scale)] }
    const alone = there.every(({ a }) => Number(a.effect!.getComputedTiming().duration) < 60_000)
    for (const { a } of [...here, ...there]) a.pause()
    const worst: Record<string, number> = {}
    // The first rounds, some on the way, and over the end of the long one.
    const moments = [0, 30_000, 58_000].flatMap((from) => Array.from({ length: from === 58_000 ? 32 : 16 }, (_, i) => from + i * 187.3))
    let moved = 0
    here.forEach((h, i) => {
      const t = there[i]!, seen = new Set<string>()
      for (const at of moments) {
        h.a.currentTime = t.a.currentTime = at
        const x = looks(h), y = looks(t)
        seen.add(String(y))
        worst[`${h.name} ${t.name} ${h.delay}`] = Math.max(worst[`${h.name} ${t.name} ${h.delay}`] ?? 0, ...x.map((v, j) => Math.abs(v - y[j]!)))
      }
      if (seen.size > 2) moved++
    })
    plain.remove()
    return { alone, count: [here.length, there.length], moved, unlike: Object.entries(worst).filter(([, d]) => !(d < 0.002)) }
  }, SIGNS)
  expect(off).toEqual({ alone: true, count: [NAMES.length, NAMES.length], moved: NAMES.length, unlike: [] })
}, 60_000)

// Paused it goes in steps, or Apple's systems draw the whole screen for it (still.ts): sixty a second of its own time, however
// long its round, or it would stand elsewhere than it was. Held as it starts, before its rounds are joined, and once they are.
test.skipIf(!behaviour)('joined while it moves, in steps while it is paused, and joined again', async () => {
  const said = () => p.evaluate(() => Object.fromEntries(document.getElementById('signs')!.getAnimations({ subtree: true }).map((a) => {
    const { easing, duration } = a.effect!.getTiming(), steps = /^steps\((\d+)/.exec(easing!)
    return [(a as CSSAnimation).animationName, `${a.playState}, ${steps ? `${Math.round(Number(duration) / Number(steps[1]))} ms a step` : easing}, ${Number(duration) >= 60_000 ? 'joined' : 'its own rounds'}`]
  })))
  const all = (how: string) => Object.fromEntries(NAMES.map((name) => [name, `${how}, ${JOINED({ name } as Said) ? 'joined' : 'its own rounds'}`]))
  await p.evaluate((html) => {
    document.getElementById('signs')?.remove()
    const el = document.body.appendChild(document.createElement('div'))
    el.id = 'signs'
    el.innerHTML = html
    // So that each has started by the time it is held, also one with a delay.
    for (const a of el.getAnimations({ subtree: true })) a.currentTime = 500
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false })
    window.dispatchEvent(new Event('blur'))
  }, SIGNS)
  await soon(said).toEqual(all('paused, 17 ms a step'))
  for (let round = 0; round < 2; round++) {
    await inUse(true)
    await soon(said).toEqual(all('running, linear'))
    await inUse(false)
    await soon(said).toEqual(all('paused, 17 ms a step'))
  }
}, 60_000)

test.skipIf(!behaviour)('it ends with its sign, holds with the window, and stands still while motion is reduced', async () => {
  await put()
  await soon(async () => (await signs()).filter((s) => JOINED(s) && s.aMinute <= 1).length).toBe(NAMES.filter((name) => JOINED({ name } as Said)).length)
  // Held where it is while the window is not in use, and on from there.
  await inUse(false)
  await soon(async () => [...new Set((await signs()).map((s) => s.state))]).toEqual(['paused'])
  await p.evaluate(() => Promise.all(document.getElementById('signs')!.getAnimations({ subtree: true }).map((a) => a.ready)))
  const held = (await signs()).map((s) => s.time)
  await p.waitForTimeout(400)
  expect((await signs()).map((s) => s.time)).toEqual(held)
  await inUse(true)
  await soon(async () => (await signs()).every((s, i) => s.state === 'running' && s.time > held[i]!)).toBe(true)
  expect(Math.max(...(await signs()).map((s, i) => s.time - held[i]!))).toBeLessThan(5000)
  // Reduced while it runs: over at once, and at its rest. Asked for again: it moves, a round a minute.
  const rests = () => p.evaluate(() => [...document.querySelectorAll('#signs .rec-dot, #signs .loading-rows')].map((el) => getComputedStyle(el).opacity))
  await p.emulateMedia({ reducedMotion: 'reduce' })
  await soon(async () => (await signs()).filter((s) => s.state === 'running')).toEqual([])
  expect(await rests()).toEqual(['1', '1'])
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await soon(async () => (await signs()).map((s) => `${s.name} ${s.state} ${!JOINED(s) || s.aMinute <= 1}`).sort()).toEqual(NAMES.map((n) => `${n} running true`))
  // Its rule names it no more: gone, with nothing of the minute left.
  expect(await p.evaluate(() => { const el = document.querySelector('#signs .working-dots')!; el.className = ''; return el.getAnimations({ subtree: true }).length })).toBe(0)
}, 60_000)
