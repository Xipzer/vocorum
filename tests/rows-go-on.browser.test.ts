// A change in a chat that comes while an earlier one is still on its way, or in a row that is made anew: what is in the rows
// goes on from where it is drawn (rows-go.ts).
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { engine, ready, type Fold } from './fold-kit.ts'
import { foldsWithScenes, NOW, type Seed } from './scenes-kit.ts'

let f: Fold, s: Seed
beforeAll(async () => {
  if (ready) ({ f, s } = (await foldsWithScenes(1))[0]!)
  vi.useRealTimers()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

/** Each glide the app makes from now on is held at its start: what is seen then stands where it stood before the change. */
const held = (p: Page) => p.evaluate(() => {
  const { animate } = Element.prototype
  Element.prototype.animate = function (...how) { const run = animate.apply(this, how); run.playbackRate = 0; return run }
})
const y = (p: Page, css: string) => p.evaluate((css) => Math.round(document.querySelector(css)!.getBoundingClientRect().top * 10) / 10, css)

// A question's own padding goes with its answer, and its words go 6 px up in their row. The next message can come while they are
// on their way, or in the same frame.
test.skipIf(!ready)('Commit changes, and the next message comes at once: the words of the question stay, then glide', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  // The answer can have the time of the scenes: what is not news stands there at once.
  await p.clock.setFixedTime(NOW)
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const press = p.getByRole('button', { name: 'Commit changes' })
    await press.waitFor()
    await p.waitForTimeout(1500)
    const id = await press.evaluate((el) => el.closest('.message')!.id), words = `#${id} .paragraph`, was = await y(p, words)
    await held(p)
    await press.click()
    await p.locator('.chat-history .message', { hasText: 'and pushed' }).waitFor()
    await p.waitForTimeout(700)
    expect(await y(p, words) - was).toBeCloseTo(0, 0)
  } finally { await p.context().close() }
}, 60_000)

// The card is made from the message's words and made anew as the hub tells of the job, as high as before: other parts, which
// were unknown as it opened.
test.skipIf(!ready)('the hub tells of a job late, and it is opened at the end of a chat: its name stays, then glides', async () => {
  const p = await f.page({ width: 1440, height: 700 }, {}, { motion: true })
  try {
    await p.route('**/jobs*', async (r) => { await new Promise((done) => setTimeout(done, 900)); await r.continue() })
    await f.go(p, `#/c/${s.jobs.id}`)
    const name = '.job-outcome.failed .job-label'
    await p.locator(name).waitFor()
    await p.waitForTimeout(2200)
    const was = await y(p, name)
    await held(p)
    await p.locator('.job-outcome.failed summary').click()
    await p.waitForTimeout(700)
    expect(await y(p, name) - was).toBeCloseTo(0, 0)
  } finally { await p.context().close() }
}, 60_000)

// WebKit kept no room for the scrollbar: the first change that made the chat scroll made it narrower too, which counts as another
// layout.
test.skipIf(!ready || engine !== 'webkit')('a chat grows past its pane for the first time: what is in it stays, then glides', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  try {
    await f.go(p, `#/c/${s.jobs.id}`)
    const first = '.chat-history .message'
    await p.locator('.job-outcome.failed').waitFor()
    await p.waitForTimeout(1500)
    const was = await y(p, first)
    await held(p)
    await p.locator('.job-outcome.failed summary').click()
    await p.waitForTimeout(700)
    expect(await y(p, first) - was).toBeCloseTo(0, 0)
  } finally { await p.context().close() }
}, 60_000)
