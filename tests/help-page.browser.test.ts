// The page of Help itself: what this hub does not have is not listed and a search says so, the address of a topic in a chat opens it
// here, and its films move only while somebody looks. The ways on the screen: help-walks.browser.test.ts.
import { execFileSync } from 'node:child_process'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 240_000)
afterAll(async () => { await f?.stop() })

const inUse = (p: Page, on: boolean) => p.evaluate((on) => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => on }); window.dispatchEvent(new Event(on ? 'focus' : 'blur')) }, on)

test.skipIf(!ready)('a topic this hub cannot do is not listed, and a search for it says so', async () => {
  const p = await f.page('desktop')
  await f.go(p, '#/x/help')
  const find = p.getByRole('searchbox', { name: 'Search in Help' })
  await p.locator('.help-groups').waitFor()
  expect(await p.locator('.help-groups').getByText('Let a friend’s agent ask yours once').count()).toBe(0)
  await find.fill('copy pass')
  await expect.poll(() => p.locator('.help-found').innerText()).toBe('“Let a friend’s agent ask yours once”: this Vocorum does not have it.')
  // A whole question finds what fits most of it.
  await find.fill('how do I stop the agent from working')
  await expect.poll(() => p.locator('.help-hit b').first().innerText()).toBe('Stop it')
  await find.press('Enter')
  await p.locator('.help-words h1').getByText('Stop it').waitFor()
  await p.context().close()
})

test.skipIf(!ready)('the address of a topic opens it here, whatever address of the hub its writer knew', async () => {
  const p = await f.page('desktop')
  await f.demo.thread.send('Like this: [Stop it](https://hub.example/#/x/help/stop)')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.app > .chat').getByRole('link', { name: 'Stop it' }).click()
  await p.locator('.help-words h1').getByText('Stop it').waitFor()
  expect(p.context().pages()).toHaveLength(1)
  await p.context().close()
})

/** Films come from a release (src/help-films.ts), and no test reaches one: every topic gets the same six seconds here. */
async function films(p: Page) {
  const film = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x200:rate=10', '-t', '6', '-c:v', 'libvpx-vp9', '-g', '10', '-cpu-used', '8', '-f', 'webm', 'pipe:1'], { maxBuffer: 2 ** 26 })
  const still = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#335577' } }).webp().toBuffer(), asked: string[] = []
  await p.route('**/client/help/**', (r) => {
    const name = r.request().url().split('/').at(-1)!, body = name.endsWith('.webp') ? still : film
    asked.push(name)
    const range = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? ''), from = Number(range?.[1] ?? 0), to = Math.min(Number(range?.[2] || Infinity), body.length - 1)
    return r.fulfill({ status: range ? 206 : 200, contentType: name.endsWith('.webp') ? 'image/webp' : 'video/webm', headers: { 'accept-ranges': 'bytes', ...(range && { 'content-range': `bytes ${from}-${to}/${body.length}` }) }, body: body.subarray(from, to + 1) })
  })
  return asked
}
const plays = (p: Page) => p.evaluate(() => { const v = document.querySelector('video'); return v ? !v.paused && v.currentTime > 0 : null })

test.skipIf(!behaviour)('a film comes with its topic, moves only while somebody looks, and lights the step it is at', async () => {
  const p = await f.page('desktop'), asked = await films(p)
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, '#/x/help')
  await inUse(p, true)
  await p.locator('.help-card img').first().waitFor()
  expect([await plays(p), asked.filter((name) => !name.endsWith('.webp'))]).toEqual([null, []])
  await f.go(p, '#/x/help/queue')
  await expect.poll(() => plays(p), { timeout: 15_000 }).toBe(true)
  await inUse(p, false)
  await expect.poll(() => plays(p)).toBe(false)
  await inUse(p, true)
  await expect.poll(() => plays(p)).toBe(true)
  await p.locator('.help-steps li').nth(1).locator('button').click()
  await expect.poll(() => p.locator('.help-steps li').nth(1).getAttribute('aria-current')).toBe('step')
  await p.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => plays(p)).toBe(false)
  await p.context().close()
})

test.skipIf(!behaviour)('a film that cannot come leaves the words of its topic, and no hole', async () => {
  const p = await f.page('desktop')
  await p.route('**/client/help/**', (r) => r.fulfill({ status: 502, body: '' }))
  await f.go(p, '#/x/help/queue')
  await p.locator('.help-words h1').getByText('Line up the next job').waitFor()
  await expect.poll(() => p.locator('.help-stage').count()).toBe(0)
  await p.context().close()
})

test.skipIf(!ready)('a browser has no title bar with the question mark in it: Help is in his own card there', async () => {
  const p = await f.page('desktop')
  await f.go(p, '#/channels')
  await p.locator('.user-panel-me').click()
  expect(await p.locator('.help-button').count()).toBe(0)
  await p.getByRole('button', { name: 'Help', exact: true }).click()
  await p.locator('.help-home').waitFor()
  await p.context().close()
})

test.skipIf(!behaviour)('on a phone the row that opened Help goes on as the same row, under the head of every whole page', async () => {
  const p = await f.page('phone')
  const measure = (row: string, head: string, on = p) => on.evaluate(`(() => {
    const box = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.width), Math.round(b.height)] }
    const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); const s = getComputedStyle(e); return [Math.round(r.getBoundingClientRect().x), s.fontSize, s.fontWeight] }
    const one = ${JSON.stringify(row)} && [...document.querySelectorAll(${JSON.stringify(row)})].at(-1), top = ${JSON.stringify(head)} && document.querySelector(${JSON.stringify(head)})
    return { row: one && [box(one)[2], box(one.querySelector('svg')), words(one.querySelector('span')), getComputedStyle(one, '::before').left], head: top && [box(top), box(top.querySelector('.panel-back svg')), words(top.querySelector('.panel-title'))] }
  })()`) as Promise<{ row: unknown; head: unknown }>
  await f.go(p, '#/x/help')
  await p.locator('.help-groups .settings-phone-row').first().waitFor()
  const help = await measure('.help .settings-phone-row', '.help .panel-head')
  await f.go(p, '#/inbox')
  await p.locator('.inbox-panel .panel-head').waitFor()
  await p.waitForTimeout(500)
  expect(help.head).toEqual((await measure('', '.inbox-panel .panel-head')).head)
  await p.context().close()
  const q = await f.page('phone')
  await f.go(q, '#/channels')
  await q.locator('.user-panel-me').tap()
  await q.locator('.profile-dock button').first().tap()
  await q.locator('.settings-layer .settings-phone-row').first().waitFor()
  await q.waitForTimeout(500)
  expect(help.row).toEqual((await measure('.settings-layer .settings-phone-group:not(:has(.red)) .settings-phone-row + .settings-phone-row', '', q)).row)
  await q.context().close()
})
