// A key that takes 100 ms or more to show says in the page's log (web/src/perf.ts) where the time went: before the page was
// told of the press, or until its letter came. Numbers only, never the letter.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Key = { type: string; ms: number; parts?: { wait: number; input?: number } }

test.skipIf(!behaviour)('a slow key says how long the page was kept from it and when its letter came', async (ctx) => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (!(await p.evaluate(() => PerformanceObserver.supportedEntryTypes.includes('event')))) return ctx.skip()
  const box = p.locator('.composer textarea, .composer [contenteditable]').first()
  await box.click()
  const slowKeys = () => p.evaluate(() => (window as unknown as { perfLog: () => { slow: Key[] } }).perfLog().slow.filter((s) => s.type === 'keydown' && s.ms >= 100))
  const seen = async (n: number) => { await expect.poll(async () => (await slowKeys()).length, { timeout: 10_000 }).toBe(n); return (await slowKeys()).at(-1)! }

  // Its own handlers take long: it is told at once, and the letter waits for them.
  await p.evaluate(() => window.addEventListener('keydown', () => { const end = performance.now() + 250; while (performance.now() < end); }, { once: true }))
  await p.keyboard.press('q')
  const held = await seen(1)
  expect(held.parts!.input).toBeGreaterThanOrEqual(240)
  expect(held.parts!.input! - held.parts!.wait).toBeGreaterThanOrEqual(240)

  // The page is busy with something else as the key goes down. (Chromium in this test window reports only the first slow key.)
  if (engine === 'webkit') {
    await p.evaluate(() => { setTimeout(() => { const end = performance.now() + 600; while (performance.now() < end); }, 50) })
    await p.waitForTimeout(150)
    await p.keyboard.press('z')
    const late = await seen(2)
    expect(late.parts!.wait).toBeGreaterThanOrEqual(100)
    expect(late.parts!.input).toBeGreaterThanOrEqual(late.parts!.wait)
    expect(Object.keys(late.parts!).sort()).toEqual(['input', 'wait'])
  }
  await p.context().close()
}, 60_000)
