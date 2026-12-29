// What an animation moved is let go once it is off the page. WebKit keeps an element for as long as the app is open once a
// script has had an animation of it in hand, cancelled or not, unless that animation gives up its effect: every chat that
// had slid in on a phone stayed in memory with all its rows (web/src/let-go.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const ids: string[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const name of ['First', 'Second']) {
    const t = await f.demo.kimaki.threads.create({ name })
    await t.send(`Words of ${name}`)
    ids.push(t.id)
  }
}, 60_000)
afterAll(async () => { await f?.stop() })

type W = { had: Animation[] }
/** Every animation a script gets, as the browser gives it. */
const watched = async () => {
  const p = await f.page('phone', { theme: 'vocorum' })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.addInitScript(() => {
    const had: Animation[] = (window as unknown as W).had = [], { animate, getAnimations } = Element.prototype
    Element.prototype.animate = function (...a) { const got = animate.apply(this, a); had.push(got); return got }
    Element.prototype.getAnimations = function (...a) { const got = getAnimations.apply(this, a); had.push(...got); return got }
  })
  return p
}
const holds = (p: Page) => p.evaluate(() => (window as unknown as W).had.filter((a) => { const el = (a.effect as KeyframeEffect | null)?.target; return el && !el.isConnected }).length)
const go = async (p: Page, i: number) => {
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, ids[i]!)
  await p.locator('.messages', { hasText: `Words of ${i ? 'Second' : 'First'}` }).first().waitFor()
}

test.skipIf(!behaviour)('a chat that slid in is let go once he has left it', async () => {
  const p = await watched()
  try {
    await f.go(p, `#/c/${ids[0]}`)
    for (const i of [1, 0, 1, 0]) await go(p, i)
    expect(await p.evaluate(() => (window as unknown as W).had.length)).toBeGreaterThan(3)
    await expect.poll(() => holds(p), { timeout: 10_000 }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what is still on the page keeps its place and its motion', async () => {
  const p = await watched()
  try {
    await f.go(p, `#/c/${ids[0]}`)
    expect(await p.evaluate(async () => {
      const put = (css = '') => { const el = document.createElement('div'); el.style.cssText = css; document.body.append(el); return el }
      const moved = [{ transform: 'none' }, { transform: 'translateX(40px)' }]
      const rests = put(), runs = put(), spins = put('animation: send-turn 1s linear infinite'), shown = put()
      rests.animate(moved, { duration: 50, fill: 'forwards' })
      const long = runs.animate(moved, 60_000), short = shown.animate(moved, 50)
      const [turning] = spins.getAnimations()
      await new Promise((r) => setTimeout(r, 2500))
      return [getComputedStyle(rests).transform, long.playState, Boolean(long.effect), turning?.playState, Boolean(turning?.effect), Boolean(short.effect)]
    })).toEqual(['matrix(1, 0, 0, 1, 40, 0)', 'running', true, 'running', true, true])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what left the page and came back moves again, by a script and by the stylesheet', async () => {
  const p = await watched()
  try {
    await f.go(p, `#/c/${ids[0]}`)
    expect(await p.evaluate(async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), x = (el: Element) => new DOMMatrix(getComputedStyle(el).transform).m41
      const el = document.createElement('div'), spin = document.createElement('div')
      spin.style.animation = 'send-turn 1s linear infinite'
      document.body.append(el, spin)
      const moved = [{ transform: 'none' }, { transform: 'translateX(400px)' }]
      const first = el.animate(moved, { duration: 60_000, fill: 'both' })
      spin.getAnimations()
      el.remove(); spin.remove()
      await wait(2000)
      const gone = first.effect
      document.body.append(el, spin)
      // Turned round half way: from where it is, back.
      const again = el.animate(moved, { duration: 400, fill: 'both' })
      await wait(200)
      const half = x(el)
      again.reverse()
      await again.finished
      return [gone, half > 0, x(el), spin.getAnimations().map((a) => a.playState)]
    })).toEqual([null, true, 0, ['running']])
  } finally { await p.context().close() }
}, 60_000)

// letGoMoved() stands in the browser's own animate() and getAnimations(), so whoever calls them goes through it. What is left
// is an animation made by hand, and one of them taken before it stands there.
test('no script gets an animation past the shared place', () => {
  const src = path.resolve(import.meta.dirname, '../web/src'), past: string[] = []
  for (const name of fs.readdirSync(src, { recursive: true }) as string[]) {
    if (!/\.tsx?$/.test(name)) continue
    // One of no element moves nothing: it is asked how far its like has come (motion.ts).
    const words = fs.readFileSync(path.join(src, name), 'utf8').replaceAll('new Animation(new KeyframeEffect(null, ', '')
    if (/new (Animation|KeyframeEffect)\(/.test(words)) past.push(name)
    if (/prototype\.(animate|getAnimations)\b/.test(words) && !['let-go.ts', 'perf.ts'].includes(name)) past.push(name)
  }
  expect(past).toEqual([])
  expect(fs.readFileSync(path.join(src, 'main.tsx'), 'utf8')).toMatch(/\n\n(programRan\(\)\n)?letGoMoved\(\)\n/)
})
