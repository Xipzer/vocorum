// A step a frame takes in the history is one of the whole app: his next Back went to where the frame had been, or, with the
// frame gone, to nothing at all; WebKit has shown the frame's address in place of the app. So no frame of ours adds one: not
// when it is loaded a second time, and not by what the page in it does.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

const PAGE = `<!doctype html><title>Report</title><body><h1>Report</h1><a href="#end">To the end</a> <a href="https://example.com/more">More</a>
<button onclick="history.pushState({ tab: 2 }, '')">Tab</button><button onclick="history.back()">Back in here</button><p id="told"></p>
<div style="height: 3000px"></div><h2 id="end">End</h2>
<script>addEventListener('popstate', (e) => { told.textContent = 'state ' + JSON.stringify(e.state) })</script>`
let f: Fold, work: ThreadChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Ship it' })
  await work.send('The report is up.')
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/report`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Report' }, body: PAGE })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}, 120_000)
afterAll(async () => { await f?.stop() })

const inside = (p: Page) => p.frameLocator('.wsp-frame')
/** The report beside the thread, opened from it; `twice`: the first lines of its frame do not come, and are asked for again. */
async function open(p: Page, twice = false) {
  let asked = 0
  if (twice) await p.route('**/w/**/frame*', (r) => (asked++ ? r.fallback() : r.fulfill({ contentType: 'text/html', body: 'Not this' })))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  for (const to of [`#/c/${work.id}`, `#/c/${work.id}?w=report`]) {
    await p.evaluate((hash) => { location.hash = hash }, to)
    await expect.poll(() => p.evaluate(() => location.hash)).toContain(to)
  }
  await inside(p).getByRole('heading', { name: 'Report' }).waitFor({ timeout: 20_000 })
  if (twice) expect(asked).toBe(2)
}
const length = (p: Page) => p.evaluate(() => history.length)
/** Back closes the page, and Back again is where he was before the thread. */
async function goesBack(p: Page) {
  await p.evaluate(() => history.back())
  await expect.poll(() => [p.url().split('#')[1], p.frames().length]).toEqual([`/c/${work.id}`, 1])
  await p.evaluate(() => history.back())
  await expect.poll(() => p.url().split('#')[1]).toBe(`/c/${f.demo.kimaki.id}`)
}

for (const [name, size, touch] of [['a phone', { width: 393, height: 852 }, true], ['a computer', { width: 1366, height: 900 }, false]] as const) {
  test.skipIf(!behaviour)(`${name}: a page whose frame is loaded twice costs no Back`, async () => {
    const p = await f.page(size, {}, { touch })
    await open(p, true)
    if (touch) {
      // Its list over it and away again: the entry under it is the page's.
      await p.locator('.workspace-pop .wsp-title').tap()
      await p.locator('.wsl-sheet').waitFor()
      await p.evaluate(() => history.back())
      await expect.poll(() => p.locator('.wsl-sheet').count()).toBe(0)
      await inside(p).getByRole('heading', { name: 'Report' }).waitFor()
    }
    await goesBack(p)
    await p.context().close()
  }, 90_000)

  test.skipIf(!behaviour)(`${name}: what a page does with its own address costs no Back`, async () => {
    const p = await f.page(size, {}, { touch })
    await open(p)
    const before = await length(p), y = () => inside(p).locator('body').evaluate(() => scrollY)
    const press = (words: string) => inside(p).getByText(words, { exact: true }).click()
    await press('To the end')
    await expect.poll(y).toBeGreaterThan(1000)
    expect(await inside(p).locator(':target').innerText()).toBe('End')
    await inside(p).locator('body').evaluate(() => scrollTo(0, 0))
    await press('Tab')
    // The page's own Back is the page's: to its last step, and at its first to nothing.
    await press('Back in here')
    await expect.poll(() => inside(p).locator('#told').innerText()).toBe('state null')
    for (let i = 0; i < 3; i++) await inside(p).locator('body').evaluate(() => history.back())
    await p.waitForTimeout(300)
    expect([await length(p), p.url().includes('w=report')]).toEqual([before, true])
    await goesBack(p)
    await p.context().close()
  }, 90_000)
}

test.skipIf(!behaviour)('a link out of a page asks whether to open it, and the page stays', async () => {
  const p = await f.page('desktop')
  await open(p)
  await inside(p).getByText('More').click()
  const ask = p.getByRole('dialog', { name: 'Open this link?' })
  await ask.waitFor()
  expect(await ask.innerText()).toContain('example.com')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => ask.count()).toBe(0)
  expect(await inside(p).getByRole('heading', { name: 'Report' }).count()).toBe(1)
  await goesBack(p)
  await p.context().close()
}, 60_000)

test('every frame that shows a page or a site is a Frame', () => {
  const src = path.resolve(import.meta.dirname, '../web/src')
  const own = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx$/.test(file) && fs.readFileSync(path.join(src, file), 'utf8').includes('<iframe'))
  expect(own).toEqual(['Frame.tsx'])
})
