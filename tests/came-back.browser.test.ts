// A chat stands open at its end on a computer he has left, or on a phone he has put away. What came meanwhile was read there: as it
// came, with nobody at the computer, or all at once as he was back, with no line and no number to say what he had missed.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ownClock } from './clock-kit.ts'
import { behaviour, ready, shots, startFold, type Fold } from './fold-kit.ts'

let f: Fold, made = 0
beforeAll(async () => { if (ready && behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const MIN = 60_000
const readTo = async (id: string) => (await f.hub.store.readState(f.owner))[id]
const bar = (p: Page) => p.locator('.app > .chat .new-bar')
const line = (p: Page) => p.locator('.app > .chat .new-divider')
const fromEnd = (p: Page) => p.locator('.app > .chat .chat-history').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
async function open(size: 'phone' | 'desktop') {
  const th = await f.demo.website.threads.create({ name: `Left open ${++made}` }) as ThreadChannel
  let last = ''
  for (let i = 0; i < 20; i++) last = (await th.send(`Before ${i} it is.\nIts second line.`)).id
  const p = await f.page(size, {}, size === 'phone' ? { touch: true } : {})
  await p.clock.install()
  await f.go(p, `#/c/${th.id}`)
  await expect.poll(async () => { await p.clock.runFor(1000); return readTo(th.id) }).toBe(last)
  await expect.poll(() => fromEnd(p)).toBeLessThan(3)
  const says = async (count: number, word = 'Meanwhile') => { for (let i = 0; i < count; i++) last = (await th.send(`${word} ${i} it is.\nIts second line.`)).id; return last }
  return { p, th, says, last: () => last }
}
// The time goes by, and the page's line to the hub is there again if it took that for a silence.
const later = async (p: Page, ms: number) => { await p.clock.fastForward(ms); await p.waitForTimeout(300); await p.clock.runFor(1000) }
const comes = async (p: Page, id: string) => { await expect.poll(async () => { await p.clock.runFor(1000); return p.locator(`#m-${id}`).count() }, { timeout: 15_000 }).toBe(1) }
// What comes once more under the same number is no news: an agent writes on in its message.
const rewritten = async (th: ThreadChannel, id: string) => { for (let i = 0; i < 4; i++) await (await th.messages.fetch(id)).edit(`Meanwhile it is, ${i} times.\nIts second line.`) }
/** From now on: was the bar there, if only for a moment? */
const watchBar = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { bars: number }
  w.bars = 0
  new MutationObserver(() => { if (document.querySelector('.app > .chat .new-bar')) w.bars++ }).observe(document.body, { childList: true, subtree: true })
})
const barred = (p: Page) => p.evaluate(() => (window as unknown as { bars: number }).bars)
const hidden = (p: Page, on: boolean) => p.evaluate((h) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h })
  document.dispatchEvent(new Event('visibilitychange'))
}, on)

test.skipIf(!behaviour)('a computer nobody is at reads nothing; as he is back the bar says what came, and leads to it', async () => {
  const { p, th, says, last } = await open('desktop')
  try {
    const before = last()
    await later(p, 6 * MIN)
    const newest = await says(30)
    await comes(p, newest)
    await rewritten(th, newest)
    await p.clock.runFor(3000)
    expect(await readTo(th.id)).toBe(before)
    await expect.poll(() => bar(p).innerText()).toMatch(/^30 new messages since/)
    // His first key: all of it counts as read, and the bar stays.
    await p.keyboard.press('Shift')
    await expect.poll(async () => { await p.clock.runFor(1000); return readTo(th.id) }).toBe(newest)
    expect(await bar(p).innerText()).toMatch(/^30 new messages since/)
    expect(await fromEnd(p)).toBeLessThan(3)
    if (shots) await p.screenshot({ path: `${shots}/came-back-desktop.png` })
    await bar(p).locator('.new-bar-jump').click()
    await expect.poll(async () => { await p.clock.runFor(200); return line(p).evaluate((el) => { const y = el.getBoundingClientRect().top; return y > 0 && y < innerHeight }).catch(() => false) }).toBe(true)
    expect(await p.locator('.app > .chat .new-divider ~ .message').first().innerText()).toContain('Meanwhile 0 it is.')
    // It has led him there, and is gone.
    await expect.poll(async () => { await p.clock.runFor(200); return bar(p).count() }).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a phone put away for a while: what came is read as he is back, and keeps its bar', async () => {
  const { p, th, says } = await open('phone')
  try {
    await hidden(p, true)
    await p.context().setOffline(true)
    await later(p, 20 * MIN)
    const newest = await says(30)
    await p.context().setOffline(false)
    await hidden(p, false)
    await comes(p, newest)
    await expect.poll(async () => { await p.clock.runFor(1000); return bar(p).innerText().catch(() => '') }, { timeout: 15_000 }).toMatch(/^30 new messages since/)
    if (shots) await p.screenshot({ path: `${shots}/came-back-phone.png` })
    await expect.poll(async () => { await p.clock.runFor(1000); return readTo(th.id) }).toBe(newest)
    expect(await bar(p).innerText()).toMatch(/^30 new messages since/)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('they come in one after the other as he is back: all of them count', async () => {
  const { p, th, says } = await open('desktop')
  try {
    await hidden(p, true)
    await later(p, 10 * MIN)
    await hidden(p, false)
    let newest = ''
    for (let i = 0; i < 6; i++) { newest = await says(5); await comes(p, newest) }
    await expect.poll(async () => { await p.clock.runFor(500); return bar(p).innerText().catch(() => '') }, { timeout: 15_000 }).toMatch(/^30 new messages since/)
    await expect.poll(async () => { await p.clock.runFor(500); return readTo(th.id) }).toBe(newest)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('away for a minute only: it is read as he is back, with no bar', async () => {
  const { p, th, says } = await open('desktop')
  try {
    await hidden(p, true)
    await later(p, MIN)
    const newest = await says(3)
    await comes(p, newest)
    await hidden(p, false)
    await expect.poll(async () => { await p.clock.runFor(1000); return readTo(th.id) }).toBe(newest)
    await expect.poll(() => bar(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('he scrolls up to where he had been by hand: the bar goes as its line comes in sight', async () => {
  const { p, says } = await open('desktop')
  try {
    await hidden(p, true)
    await later(p, 10 * MIN)
    await comes(p, await says(30))
    await hidden(p, false)
    await p.clock.runFor(500)
    await expect.poll(() => bar(p).innerText()).toMatch(/^30 new messages since/)
    await p.locator('.app > .chat .chat-history').hover()
    await expect.poll(async () => { await p.mouse.wheel(0, -250); await p.clock.runFor(200); return bar(p).count() }, { timeout: 15_000 }).toBe(0)
    expect(await line(p).evaluate((el) => { const y = el.getBoundingClientRect().top; return y > 0 && y < innerHeight })).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

for (const [size, way] of [['desktop', 'hidden'], ['desktop', 'idle'], ['phone', 'hidden']] as const) test.skipIf(!behaviour)(`${size}, ${way}: all that came stands in his view: its line is there, no bar at any moment, and the line goes as he types`, async () => {
  const { p, th, says } = await open(size)
  try {
    if (way === 'hidden') await hidden(p, true)
    await later(p, 10 * MIN)
    if (way === 'idle') await watchBar(p)
    const newest = await says(2)
    await comes(p, newest)
    await p.clock.runFor(2000)
    if (way === 'idle') await p.keyboard.press('Shift')
    // The first picture he sees: what is there as the event is over, and anything that comes for a moment after it.
    else expect(await p.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('visibilitychange'))
      return document.querySelectorAll('.app > .chat .new-bar').length
    })).toBe(0)
    if (way === 'hidden') await watchBar(p)
    await expect.poll(async () => { await p.clock.runFor(1000); return readTo(th.id) }).toBe(newest)
    await p.clock.runFor(2000)
    expect(await barred(p)).toBe(0)
    expect(await line(p).count()).toBe(1)
    await p.locator('.app > .chat textarea').fill('Seen.')
    await expect.poll(async () => { await p.clock.runFor(200); return line(p).count() }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// Last: the hub's clock is ahead from here on.
test.skipIf(!behaviour)('nothing came while he was away: what comes as he is back he sees coming, with no line over it', async () => {
  const { p, th, says } = await open('desktop')
  try {
    await hidden(p, true)
    await later(p, 6 * MIN)
    // The hub's clock goes on as the page's did.
    ownClock()
    vi.setSystemTime(Date.now() + 7 * MIN)
    await hidden(p, false)
    await watchBar(p)
    await p.clock.runFor(1000)
    const newest = await says(1)
    await comes(p, newest)
    await expect.poll(async () => { await p.clock.runFor(1000); return readTo(th.id) }).toBe(newest)
    await p.clock.runFor(1000)
    expect(await line(p).count()).toBe(0)
    expect(await barred(p)).toBe(0)
  } finally { vi.useRealTimers(); await p.context().close() }
}, 60_000)
