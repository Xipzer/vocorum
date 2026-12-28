// An agent's words as it thinks come some ten to twenty times a second, a handful at a time, and were drawn
// so: in jumps. They are uncovered letter by letter between two sends (web/src/reveal.ts), and the page
// holds all of them from the start.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

const WORDS = 'The docs build spends most of its time in the image step. Resizing them once and keeping the results would take it from four minutes to under one. The gallery page uses the full files through a lightbox, so those need to stay and only the copies inside the text shrink. '.repeat(3)
const EACH = 30, SENDS = 20
let f: Fold
let thread: string
let seq = 0
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Speed up the docs build' })
  thread = t.id
  await t.send('-# ┣ shell _Build the docs site_')
  await t.send('-# thinking · 12s · Resize the images before the build')
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function reason(run: string, from: number, to: number) {
  const r = await fetch(`${f.hub.localUrl}/hub/live/${thread}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ run, seq: ++seq, reasoning: { block: 'b1', offset: from, text: WORDS.slice(from, to) }, tools: [] }) })
  expect(r.status).toBe(200)
}

async function watch(run: string, motion: 'no-preference' | 'reduce') {
  const p = await f.page('phone', { 'vocorum.steps.reasoning': '1' }, { ios: true })
  await p.emulateMedia({ reducedMotion: motion })
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${thread}`)
  await p.locator('.message').first().waitFor()
  await (await f.demo.kimaki.threads.fetch(thread))!.sendTyping()
  await reason(run, 0, EACH)
  const box = p.locator('.steps-live .step-reasoning.live')
  await box.waitFor()
  await p.evaluate(() => {
    const seen: number[] = [], held: number[] = []
    Object.assign(window, { seen, held })
    const look = () => {
      const el = document.querySelector('.steps-live .step-reasoning.live')
      const marks = (CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.get('arriving')!
      if (el) { held.push(el.textContent!.length); seen.push(el.textContent!.length - [...marks].reduce((n, r) => n + r.toString().length, 0)) }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  for (let i = 1; i < SENDS; i++) {
    await reason(run, i * EACH, (i + 1) * EACH)
    await p.waitForTimeout(100)
  }
  return { p, box }
}
const moves = (p: Page, of: 'seen' | 'held') => p.evaluate((of) => { const all = (window as unknown as Record<string, number[]>)[of]!; return all.slice(1).map((n, i) => n - all[i]!).filter((n) => n) }, of)

test.skipIf(!ready)('words come in letter by letter between two sends, and rest once they have caught up', async () => {
  const { p, box } = await watch('a', 'no-preference')
  try {
    if (process.env['REVEAL_STILL']) await box.screenshot({ path: `${process.env['REVEAL_STILL']}-${engine}.png` })
    await expect.poll(() => p.evaluate(() => [...(CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.get('arriving')!].length)).toBe(0)
    const seen = await moves(p, 'seen'), held = await moves(p, 'held')
    expect(Math.min(...seen)).toBeGreaterThan(0)
    expect(seen.length).toBeGreaterThan(held.length * 2)
    expect([...seen].sort((a, b) => a - b)[seen.length >> 1]).toBeLessThan(EACH / 2)
    expect((await box.innerText()).trim()).toBe(WORDS.slice(0, EACH * SENDS).trim())
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('with Reduce motion each send is there at once', async () => {
  const { p } = await watch('b', 'reduce')
  try {
    expect(await moves(p, 'seen')).toEqual(await moves(p, 'held'))
  } finally { await p.context().close() }
}, 60_000)

// At each new line the lines above went out of sight and slid back in as the box grew; and once it was as tall as it gets,
// all of them went up a line in one frame.
test.skipIf(!ready)('a new line takes no line out of sight while the box grows, and at its full height the lines go up to make room', async () => {
  const p = await f.page('phone', { 'vocorum.steps.reasoning': '1' }, { ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${thread}`)
  await p.locator('.message').first().waitFor()
  await (await f.demo.kimaki.threads.fetch(thread))!.sendTyping()
  await reason('c', 0, EACH)
  const box = p.locator('.steps-live .step-reasoning.live')
  await box.waitFor()
  // It opened with all of the last thought in it, and is as tall as the first words of this one.
  await expect.poll(() => box.evaluate((el) => el.clientHeight)).toBeLessThan(60)
  await p.evaluate(() => {
    const seen = { lost: 0, growing: 0, ups: [] as number[] }
    Object.assign(window, { lines: seen })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, ...how: Parameters<typeof animate>) {
      const a = animate.apply(this, how), el = this.closest('.step-reasoning.live')
      // Where the first line stands as the move begins, against where it was the frame before.
      if (el) seen.ups.push(new DOMMatrix(getComputedStyle(this).transform).m42 - (el.scrollTop - was))
      return a
    }
    let was = 0
    const look = () => {
      const el = document.querySelector('.steps-live .step-reasoning.live')
      if (el) {
        if (el.clientHeight < 162) { seen.growing++; if (el.scrollTop) seen.lost++ }
        was = el.scrollTop
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  try {
    for (let i = 1; i < SENDS; i++) {
      await reason('c', i * EACH, (i + 1) * EACH)
      await p.waitForTimeout(100)
    }
    await expect.poll(() => box.evaluate((el) => [el.clientHeight, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)])).toEqual([162, 0])
    const { lost, growing, ups } = await p.evaluate(() => (window as unknown as { lines: { lost: number; growing: number; ups: number[] } }).lines)
    expect(growing).toBeGreaterThan(5)
    expect(lost).toBe(0)
    expect(ups.length).toBeGreaterThan(0)
    // Each begins where the lines stood: with one still under way, further down by what is left of that.
    for (const up of ups) expect(up).toBeGreaterThanOrEqual(-0.5)
  } finally { await p.context().close() }
}, 60_000)
