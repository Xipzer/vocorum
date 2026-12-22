// Every swipe across the phone's screen is told, felt and settled by one rule (gesture.ts
// followSwipe): Back, the list's own swipe and a settings section taken off. The tap in the hand
// comes where letting go would go through: it came at half the width while a let-go went through
// from 30%, so a swipe that took him to the list had never tapped. And a swipe thrown back goes
// back: past 30% it went through whichever way the finger was going. As the app, in both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const phone = async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.addInitScript(() => {
    const w = window as unknown as { buzzed: number }
    w.buzzed = 0
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: () => { w.buzzed++; return true } })
  })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-history .message').last().waitFor()
  await settle(p)
  return p
}
const buzzed = (p: Page) => p.evaluate(() => { const w = window as unknown as { buzzed: number }; const n = w.buzzed; w.buzzed = 0; return n })
const listed = async (p: Page) => (await p.locator('.sidebar.open').count()) > 0
const toList = async (p: Page) => { if (!(await listed(p))) await p.locator('.chat-header .menu').tap(); await p.locator('.sidebar.open').waitFor(); await settle(p); await p.waitForTimeout(300) }
// A slow finger, no throw: 8 px each 40 ms.
const slow = (to: number) => Array.from({ length: Math.round(to / 8) }, (_, i) => [8 * (i + 1), 40 * (i + 1)] as const)
const back = (moves: ReadonlyArray<readonly [number, number]>, by: number) => {
  const [d, t] = moves.at(-1)!
  return [...moves, ...[1, 2, 3, 4, 5].map((i) => [d - (by * i) / 5, t + 10 * i] as const)]
}
const W = 390
const SECTION = async (p: Page) => {
  await toList(p)
  await p.locator('.sidebar .user-panel-me').tap()
  await p.locator('.sheet.self-sheet').getByRole('button', { name: /^Settings/ }).first().tap()
  await p.locator('.settings-phone-list button').nth(1).tap()
  await p.locator('.settings-push.page').waitFor()
}
const SURFACES = [
  { name: 'Back from a chat', open: async () => {}, from: { x: 60, y: 420 }, way: 'right' as const, gone: listed },
  { name: 'the list, back to its chat', open: toList, from: { x: 370, y: 420 }, way: 'left' as const, gone: async (p: Page) => !(await listed(p)) },
  { name: 'a settings section', open: SECTION, from: { x: 8, y: 420 }, way: 'right' as const, gone: async (p: Page) => !(await p.locator('.settings-push.page').count()) },
]
for (const s of SURFACES)
  test.skipIf(!behaviour)(`as the app on a phone, ${s.name}: tapped where a let-go goes through, and thrown back it goes back`, async () => {
    const p = await phone()
    try {
      await s.open(p)
      await settle(p)
      await buzzed(p)
      const rest = async () => { await p.waitForTimeout(600); await settle(p) }
      // Short of it: nothing felt, and it goes back.
      await stroke(p, s.from, s.way, slow(W * 0.2))
      await rest()
      expect([await buzzed(p), await s.gone(p)], 'a fifth of the way').toEqual([0, false])
      // Past it, then thrown back with half the way still behind it: felt out and in again at most, and it goes back.
      await stroke(p, s.from, s.way, back(slow(W * 0.6), 60))
      await rest()
      expect(await s.gone(p), 'thrown back from 60%').toBe(false)
      await buzzed(p)
      // Past it: felt once, and it goes.
      await stroke(p, s.from, s.way, slow(W * 0.42))
      await rest()
      expect([await buzzed(p), await s.gone(p)], 'just past it').toEqual([1, true])
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('as the app on a phone, a settings section caught on its way back stays under the finger', async () => {
  const p = await phone()
  try {
    await SECTION(p)
    await settle(p)
    await stroke(p, { x: 8, y: 420 }, 'right', slow(100))
    // Its way back, held up so the next finger comes in the middle of it.
    const x = () => p.evaluate(() => Math.round(document.querySelector('.settings-push.page')!.getBoundingClientRect().x))
    await p.evaluate(() => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = 30 } })
    const was = await x()
    expect(was).toBeGreaterThan(20)
    await p.evaluate(() => {
      const w = window as unknown as { xs: number[] }
      w.xs = []
      document.addEventListener('touchmove', () => queueMicrotask(() => w.xs.push(Math.round(document.querySelector('.settings-push.page')!.getBoundingClientRect().x))), { passive: true })
    })
    await stroke(p, { x: 8, y: 420 }, 'right', slow(32))
    const xs = await p.evaluate(() => (window as unknown as { xs: number[] }).xs)
    expect(Math.abs(xs.at(-1)! - (was + 32)), `${was}, then ${xs}`).toBeLessThanOrEqual(2)
    await p.waitForTimeout(500)
    await settle(p)
    expect(await x()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('as the app on a phone, the first tap after a swipe to reply is taken', async () => {
  const p = await phone()
  try {
    const m = await f.demo.kimaki.send('Swipe this one')
    const row = p.locator(`#m-${m.id}[data-reply]`)
    await row.waitFor()
    await settle(p)
    const r = (await row.boundingBox())!, at = { x: 300, y: Math.round(r.y + r.height / 2) }
    await stroke(p, at, 'left', slow(88))
    await p.locator('.footer-line', { hasText: 'Replying to' }).getByRole('button').first().waitFor()
    // At once, as a quick thumb does: within the 400 ms the swipe kept clicks from the row.
    const taken = await p.evaluate(() => new Promise<boolean>((done) => {
      const b = [...document.querySelectorAll<HTMLElement>('.footer-line button')].at(-1)!
      b.addEventListener('click', () => done(true), { once: true })
      b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, pointerType: 'touch' }))
      b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, isPrimary: true, pointerType: 'touch' }))
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
      setTimeout(() => done(false), 200)
    }))
    expect(taken).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// Six swipes back that began on a code block did nothing (his iPhone, 22 Dec): code and tables kept every
// swipe by their name. They keep the ones they scroll with.
test.skipIf(!behaviour)('as the app on a phone, code and tables keep a swipe only while they scroll with it', async () => {
  const room = await f.demo.kimaki.threads.create({ name: 'Code and a table' })
  await room.send('```ts\nconst short = 1\n```')
  await room.send('```\nconst wrapped = ' + 'word '.repeat(60) + '\n```')
  await room.send(`| Key | Value |\n| --- | --- |\n| wide | ${'x'.repeat(120)} |`)
  await room.send('The last one.')
  await f.hub.events.flush()
  const p = await phone()
  // On the block itself, near its left or its right edge.
  const at = async (el: ReturnType<Page['locator']>, side: 'left' | 'right') => { const b = (await el.boundingBox())!; return { x: side === 'left' ? b.x + 12 : Math.min(W - 40, b.x + b.width - 12), y: b.y + b.height / 2 } }
  const open = async () => {
    await f.go(p, `#/c/${room.id}`)
    await p.getByText('The last one.').waitFor()
    await settle(p)
  }
  const rest = async () => { await p.waitForTimeout(600); await settle(p) }
  // Back to the chat this one was opened from.
  const left = async () => !new URL(p.url()).hash.includes(room.id)
  const quoted = p.locator('.footer-line', { hasText: 'Replying to' })
  const code = p.locator('.chat .codeblock pre'), table = p.locator('.chat .md-table-wrap')
  try {
    for (const nth of [0, 1]) {
      await open()
      expect(await code.nth(nth).evaluate((el) => el.scrollWidth - el.clientWidth), 'code wraps on a phone').toBeLessThanOrEqual(1)
      await stroke(p, await at(code.nth(nth), 'right'), 'left', slow(100))
      await rest()
      expect.soft(await quoted.count(), `code ${nth}: a swipe to the left replies`).toBe(1)
      await stroke(p, await at(code.nth(nth), 'left'), 'right', slow(W * 0.42))
      await rest()
      expect.soft(await left(), `code ${nth}: a swipe to the right goes back`).toBe(true)
    }
    await open()
    expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth), 'a table that scrolls').toBeGreaterThan(100)
    // Drawn away from its start it has both; at its start it has nothing to go back to.
    await table.evaluate((el) => { el.scrollLeft = 60 })
    await stroke(p, await at(table, 'left'), 'right', slow(W * 0.42))
    await stroke(p, await at(table, 'right'), 'left', slow(100))
    await rest()
    expect([await left(), await p.locator('.message[data-reply-armed]').count()], 'the table scrolls').toEqual([false, 0])
    await table.evaluate((el) => { el.scrollLeft = 0 })
    await stroke(p, await at(table, 'left'), 'right', slow(W * 0.42))
    await rest()
    expect(await left(), 'at its start the swipe goes back').toBe(true)
  } finally { await p.context().close() }
}, 60_000)
