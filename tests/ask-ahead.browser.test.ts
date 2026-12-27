// What a start asks the hub first is asked by the small script in the page's head (web/public/theme.js), while the big one is
// still being read, and the page takes those answers as its own (web/src/ahead.ts): nothing is asked twice, and nothing
// is taken that this page would have asked in other words.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const next = (p: Page) => p.evaluate(() => localStorage.getItem('askAhead'))
const FIRST = /\/client\/(auth\/status|state|channels\/\d+\/messages.*)$/
/** The first questions of a start, in turn; `script` once the big script is handed over, which `held` ms wait for. */
function listen(p: Page) {
  const asked: string[] = []
  p.on('request', (r) => {
    // As the line greets, the state is asked for once more, by the name of the last answer.
    if (FIRST.test(r.url()) && !/^v3-/.test(r.headers()['x-vocorum-state'] ?? '')) asked.push(FIRST.exec(r.url())![1]!.replace(/\?.*|\d+/g, '').replace('//', '/'))
  })
  return asked
}
const slowScript = (p: Page, asked: string[], held = 1500) => p.route(/\/assets\/index-[^/]*\.js$/, async (r) => {
  await new Promise((done) => setTimeout(done, held))
  asked.push('script')
  await r.continue()
})
async function kept() {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.getByText('The reducer skipped turns with').waitFor()
  await expect.poll(() => next(p), { timeout: 15_000 }).not.toBe(null)
  // The first page here did not know yet what this person has: from its second start on it asks as the ones after it.
  await start(p)
  await p.getByText('The reducer skipped turns with').waitFor()
  await p.waitForTimeout(1500)
  return p
}
const start = async (p: Page) => {
  await p.goto('about:blank')
  await f.go(p, `#/c/${f.demo.thread.id}`)
}

test.skipIf(!behaviour)('a start asks before its script is read, each question once, and shows what is new', async () => {
  const p = await kept()
  try {
    await p.goto('about:blank')
    const said = `Said while it was closed ${Date.now()}`
    await f.demo.thread.send(said)
    const asked = listen(p)
    await slowScript(p, asked)
    await start(p)
    await p.getByText(said).waitFor()
    await p.waitForTimeout(1000)
    expect(asked.slice(0, 4).sort()).toEqual(['auth/status', 'channels/messages', 'script', 'state'])
    expect(asked[3]).toBe('script')
    expect(asked.filter((one) => one === 'state')).toHaveLength(1)
    expect(await p.evaluate(() => Object.keys((window as any).askedAhead))).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('what this page would ask in other words it asks itself, and one refused or cut off again', async () => {
  const p = await kept()
  try {
    // Another answer's name: the state of that one is not taken, and the page's own question brings the right one.
    await p.evaluate(() => localStorage.setItem('askAhead', JSON.stringify({ ...JSON.parse(localStorage.getItem('askAhead')!), state: 'v3' })))
    const other = listen(p)
    await start(p)
    await p.getByText('The reducer skipped turns with').waitFor()
    await p.locator('.sidebar .channel').first().waitFor()
    expect(other.filter((one) => one === 'state')).toHaveLength(2)

    await expect.poll(async () => JSON.parse((await next(p))!).state, { timeout: 15_000 }).toMatch(/^v3\.\d{4}\../)
    await p.goto('about:blank')
    let refused = 0, cut = 0
    await p.route(/\/client\/state$/, (r) => (refused++ ? r.continue() : r.fulfill({ status: 503, body: '' })))
    await p.route(/\/client\/channels\/\d+\/messages/, (r) => (cut++ ? r.continue() : r.abort()))
    await start(p)
    await p.getByText('The reducer skipped turns with').waitFor()
    expect(refused).toBeGreaterThan(1)
    expect(cut).toBeGreaterThan(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a page that asks for its chat in other words teaches the next start, and what nobody took is let go', async () => {
  const p = await kept()
  try {
    // As after an update whose page adds something to that question, or no longer does.
    const more = JSON.parse((await next(p))!).more
    await p.evaluate(() => localStorage.setItem('askAhead', JSON.stringify({ ...JSON.parse(localStorage.getItem('askAhead')!), more: '&nobody=1' })))
    await p.goto('about:blank')
    const ended: string[] = [], began = Date.now()
    p.on('requestfailed', (r) => { if (r.url().includes('&nobody=1')) ended.push(r.url()) })
    await p.route(/&nobody=1/, () => {})
    await start(p)
    await p.getByText('The reducer skipped turns with').waitFor()
    await expect.poll(async () => JSON.parse((await next(p))!).more, { timeout: 5000 }).toBe(more)
    await expect.poll(() => ended.length, { timeout: 15_000 }).toBe(1)
    expect(Date.now() - began).toBeGreaterThan(9000)
    await p.goto('about:blank')
    await start(p)
    await p.getByText('The reducer skipped turns with').waitFor()
    // All of them were its own questions.
    expect(await p.evaluate(() => Object.keys((window as any).askedAhead))).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('nobody is asked for who is not signed in here, nor in a guest\'s page', async () => {
  const p = await kept()
  try {
    const before = (await next(p))!, home = new URL(p.url()).origin
    await p.goto('about:blank')
    await p.goto(`${home}/view-as/1234567890`)
    expect(await p.evaluate(() => 'askedAhead' in window)).toBe(false)
    await p.goto('about:blank')
    await p.goto(`${home}/favicon.svg`)
    // Somebody else was signed in here last.
    await p.evaluate((was) => localStorage.setItem('askAhead', JSON.stringify({ ...JSON.parse(was), owner: '1:2' })), before)
    const asked = listen(p)
    await slowScript(p, asked, 800)
    await start(p)
    await p.getByText('The reducer skipped turns with').waitFor()
    expect(asked[0]).toBe('script')
  } finally { await p.context().close() }
}, 90_000)
