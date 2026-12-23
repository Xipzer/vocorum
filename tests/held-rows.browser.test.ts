// He scrolls up a little and leaves the chat open while an agent writes on (his computer, 21 Dec: 2,601 rows and
// 40,000 elements after 13 hours). What he has never seen is not all drawn, his view does not move for it, and on
// the way down no row is missing, out of order or an empty stretch.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const look = (p: Page) => p.locator('.chat-history').evaluate((el) => {
  const view = el.getBoundingClientRect(), rows = [...el.querySelectorAll('[id^="m-"]')]
  const inView = rows.filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > view.top && b.top < view.bottom })
  return {
    rows: rows.length, top: Math.round(el.scrollTop), tall: el.scrollHeight, end: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
    said: inView.map((r) => Number(/No (\d+)\./.exec(r.textContent ?? '')?.[1])),
    first: inView[0] ? Math.round(inView[0].getBoundingClientRect().top - view.top) : null,
    empty: inView.length ? Math.round(view.bottom - inView.at(-1)!.getBoundingClientRect().bottom) : 9999,
  }
})

for (const device of ['desktop', 'phone'] as const) test.skipIf(!behaviour || (device === 'phone' && process.env['FOLD_ENGINE'] === 'webkit'))(`${device}: rows he has not seen are not all drawn, and are there as he comes down`, async () => {
  const th: ThreadChannel = await f.demo.kimaki.threads.create({ name: `Long stay ${device}` })
  let n = 0
  const write = async (many: number) => { for (let i = 0; i < many; i++, n++) await th.send(`No ${n}. What the agent did.${n % 3 ? '\nA second line of it.' : ''}`) }
  await write(80)
  const p = await f.page(device)
  await f.go(p, `#/c/${th.id}`)
  await p.locator('.chat-history [id^="m-"]').first().waitFor()
  await p.waitForTimeout(1200)
  const box = (await p.locator('.chat-history').boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.wheel(0, -700)
  await p.waitForTimeout(700)
  const was = await look(p)
  await write(1000)
  await p.waitForTimeout(1000)
  const now = await look(p)
  expect(now.said).toEqual(was.said)
  expect(now.first).toBe(was.first)
  expect(now.rows).toBeLessThan(500)
  // The bar still tells how much there is.
  expect(now.tall - was.tall).toBeGreaterThan(1000 * 20)

  // Down through them by the wheel: in each step the rows in view are full, and follow each other.
  let last = now.said[0]!
  for (let i = 0; i < 400; i++) {
    await p.mouse.wheel(0, 900)
    await p.waitForTimeout(30)
    const at = await look(p)
    expect(at.said.every((s, k) => !k || s === at.said[k - 1]! + 1), `step ${i}: ${at.said}`).toBe(true)
    expect(at.said.length, `step ${i}`).toBeGreaterThan(3)
    if (at.end > 40) expect(at.empty, `step ${i}`).toBeLessThan(60)
    expect(at.said[0]!).toBeGreaterThanOrEqual(last)
    last = at.said[0]!
    if (at.end <= 3) break
  }
  expect((await look(p)).said.at(-1)).toBe(n - 1)
  // The old rows go once the list is still, and he stays at the newest.
  await expect.poll(async () => (await look(p)).rows).toBeLessThan(300)
  for (let i = 0; i < 10; i++) { await p.waitForTimeout(50); expect((await look(p)).end).toBeLessThanOrEqual(3) }

  // Again, and straight into the middle by the bar, then to the newest.
  await p.waitForTimeout(500)
  await p.mouse.wheel(0, -700)
  await p.waitForTimeout(700)
  await write(700)
  await p.waitForTimeout(800)
  expect((await look(p)).rows).toBeLessThan(700)
  await p.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 9000 })
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const mid = await look(p)
  expect(mid.said.length).toBeGreaterThan(3)
  expect(mid.said.every((s, k) => !k || s === mid.said[k - 1]! + 1)).toBe(true)
  await p.close()
}, 240_000)
