// Jobs in the Waiting panel: a row opens and closes in place, with motion, even when the job's
// card is loaded in the open chat. Only Jump moves the chat.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import fs from 'node:fs'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function seed(name: string) {
  const thread = await f.demo.kimaki.threads.create({ name })
  const message = await thread.send('Packing the public tree')
  await thread.send('Second line of the thread')
  const response = await fetch(`${f.origin}/hub/jobs/${thread.id}/directory`, {
    method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'Vocorum public source checks', message_id: message.id, value: 1, max: 5, unit: 'checks', detail: 'Checking the licence notices' }),
  })
  expect(response.ok).toBe(true)
  return { thread, message }
}

// The row's height on each frame for a while after the next press lands, however long the
// press takes to arrive (a loaded WebKit can take longer than the motion).
const frames = async (p: Page, ms: number) => {
  const line = p.locator('.waiting-jobs').locator('.job-entry, .job-line').first()
  await line.evaluate((el, ms) => {
    const w = window as unknown as { __rows: Promise<number[]> }
    w.__rows = new Promise<number[]>(done => el.addEventListener('click', () => {
      const out: number[] = [], start = performance.now()
      const step = () => { out.push(Math.round(el.getBoundingClientRect().height * 10) / 10); performance.now() - start < ms ? requestAnimationFrame(step) : done(out) }
      requestAnimationFrame(step)
    }, { once: true }))
  }, ms)
  return { read: () => p.evaluate(() => (window as unknown as { __rows: Promise<number[]> }).__rows) }
}

for (const touch of [false, true]) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`Jobs: a row expands in place with its card loaded, and only Jump pages (${theme}, ${touch ? 'phone' : 'desktop'})`, async () => {
    const { thread, message } = await seed(`Jobs ${theme} ${touch}`)
    const p = await f.page(touch ? 'phone' : 'desktop', { theme }, touch ? { ios: true, touch: true } : {})
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${thread.id}`)
      const card = p.locator(`#m-${message.id} .job-card`)
      await card.waitFor()
      await p.locator('.strip-count').click()
      const jobs = p.locator('.waiting-jobs')
      const line = jobs.locator('.job-line')
      await line.waitFor()
      // The row's surface: its button, and the report under it when open.
      const surface = jobs.locator('.job-entry, .job-line').first()
      const closed = (await surface.boundingBox())!.height
      const press = () => touch ? line.tap() : line.click()
      const opening = await frames(p, 420)
      await press()
      const open = await opening.read()
      await expect.poll(() => line.getAttribute('aria-expanded')).toBe('true')
      expect(await p.locator(`#m-${message.id}.highlight`).count()).toBe(0)
      expect(await jobs.isVisible()).toBe(true)
      await jobs.getByText('Checking the licence notices').waitFor()
      const tall = (await surface.boundingBox())!.height
      expect(tall).toBeGreaterThan(closed + 12)
      // In between, not in one frame. Headless WebKit draws only a few frames in the 240 ms: one short of the end counts.
      expect(open.some(h => h > closed + 2 && h < tall - 0.5)).toBe(true)
      const closing = await frames(p, 420)
      await press()
      const shut = await closing.read()
      expect(await line.getAttribute('aria-expanded')).toBe('false')
      expect(shut.some(h => h > closed + 2 && h < tall - 0.5)).toBe(true)
      const log = process.env['FRAMES_TO']
      if (log) fs.appendFileSync(log, JSON.stringify({ engine, theme, touch, closed, tall, open: open.slice(0, 20), shut: shut.slice(0, 18) }) + '\n')
      await expect.poll(async () => (await surface.boundingBox())!.height).toBeLessThan(closed + 1)
      expect(await jobs.getByText('Checking the licence notices').count()).toBe(0)
      // Jump stays the way to the card.
      await press()
      const jump = jobs.getByRole('button', { name: 'Jump to job in chat' })
      if (touch) await jump.tap()
      else { await line.hover(); await jump.click() }
      await p.locator(`#m-${message.id}.highlight .job-card`).waitFor({ timeout: 4500 })
    } finally { await p.context().close() }
  }, 40_000)
}

test.skipIf(!ready)('Jobs: with reduced motion a row opens and closes at once', async () => {
  const { thread } = await seed('Jobs reduced')
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.strip-count').click()
    const line = p.locator('.waiting-jobs .job-line')
    const surface = p.locator('.waiting-jobs').locator('.job-entry, .job-line').first()
    const closed = (await surface.boundingBox())!.height
    const opening = await frames(p, 200)
    await line.click()
    const open = await opening.read()
    const tall = (await surface.boundingBox())!.height
    expect(open.filter(h => h > closed + 2 && h < tall - 2)).toEqual([])
    await line.click()
    expect((await surface.boundingBox())!.height).toBeLessThan(closed + 1)
  } finally { await p.context().close() }
}, 30_000)
