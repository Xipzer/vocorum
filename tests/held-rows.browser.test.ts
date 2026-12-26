// He scrolls up a little and leaves the chat open while an agent writes on (on a computer: 2,601 rows and
// 40,000 elements after 13 hours). What he has never seen is not all drawn, his view does not move for it, and on
// the way down no row is missing, out of order or an empty stretch.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'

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

// His wheel. WebKit's phone takes none from the test's mouse: there it is the event and the move it makes.
const wheel = async (p: Page, by: number) => {
  const list = p.locator('.chat-history'), box = (await list.boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.wheel(0, by).catch((e: Error) => {
    if (!/not supported in mobile WebKit/.test(e.message)) throw e
    return list.evaluate((el, by) => {
      const { WheelEvent } = globalThis as unknown as { WheelEvent: new (type: string, init: object) => Event }
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: by, bubbles: true, cancelable: true }))
      el.scrollTop += by
    }, by)
  })
}

// Hundreds of messages come faster than a loaded machine draws them: on to the next step once the page has the last one
// (the newest rows are always drawn).
const drawn = (p: Page, id: string) => p.locator(`#m-${id}`).waitFor({ state: 'attached', timeout: 90_000 })

for (const device of inTurn(['desktop', 'phone'] as const, 1)) test.skipIf(!behaviour)(`${device}: rows he has not seen are not all drawn, and are there as he comes down`, async () => {
  const th: ThreadChannel = await f.demo.kimaki.threads.create({ name: `Long stay ${device}` })
  let n = 0
  let newest = ''
  const write = async (many: number) => { for (let i = 0; i < many; i++, n++) newest = (await th.send(`No ${n}. What the agent did.${n % 3 ? '\nA second line of it.' : ''}`)).id }
  await write(80)
  const p = await f.page(device)
  await f.go(p, `#/c/${th.id}`)
  await p.locator('.chat-history [id^="m-"]').first().waitFor()
  await p.waitForTimeout(1200)
  await wheel(p, -700)
  await p.waitForTimeout(700)
  const was = await look(p)
  await write(1000)
  await drawn(p, newest)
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
    await wheel(p, 900)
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
  await wheel(p, -700)
  await p.waitForTimeout(700)
  await write(700)
  await drawn(p, newest)
  await p.waitForTimeout(800)
  expect((await look(p)).rows).toBeLessThan(700)
  await p.locator('.chat-history').evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 9000 })
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const mid = await look(p)
  expect(mid.said.length).toBeGreaterThan(3)
  expect(mid.said.every((s, k) => !k || s === mid.said[k - 1]! + 1)).toBe(true)
  await p.close()
}, 420_000)

// For all who change the V, the bar of new messages, a jump or the glide in this list: each must work over rows that
// are not drawn. The row it goes to is not in the page before it.
test.skipIf(!behaviour)('phone: the count, a jump to a message and the V work over rows that are not drawn', async () => {
  const th: ThreadChannel = await f.demo.kimaki.threads.create({ name: 'Long stay, then a jump' })
  const ids: string[] = []
  const write = async (many: number) => { for (let i = 0; i < many; i++) ids.push((await th.send(`No ${ids.length}. What the agent did.\nA second line of it.`)).id) }
  await write(60)
  const p = await f.page('phone', {}, { motion: true })
  await f.go(p, `#/c/${th.id}`)
  await p.locator(`#m-${ids.at(-1)}`).waitFor()
  await p.waitForTimeout(1200)
  const up = async () => {
    await wheel(p, -900)
    await p.waitForTimeout(700)
  }
  await up()
  await write(700)
  const middle = ids[60 + 350]!
  await drawn(p, ids.at(-1)!)
  await expect.poll(() => p.locator(`#m-${middle}`).count()).toBe(0)
  // Every new message counts, drawn or not.
  await expect.poll(() => p.locator('.new-bar-jump').textContent()).toContain('700 new messages')

  // A link, a search hit, a pin or an answered message.
  await p.evaluate(([c, m]) => { location.hash = `#/c/${c}/${m}` }, [th.id, middle])
  await expect.poll(async () => (await look(p)).said).toContain(410)

  // The V: the newest, with no frame that is empty on the way, and he stays there.
  await up()
  await write(700)
  await drawn(p, ids.at(-1)!)
  await expect.poll(() => p.locator(`#m-${ids[ids.length - 350]}`).count()).toBe(0)
  await p.evaluate(() => {
    const w = globalThis as unknown as { blank: number; over: boolean; document: { querySelector(s: string): any }; requestAnimationFrame(f: () => void): void }
    w.blank = 0; w.over = false
    const step = () => {
      const el = w.document.querySelector('.chat-history'), view = el.getBoundingClientRect()
      if (![...el.querySelectorAll('[id^="m-"]')].some((r: any) => { const b = r.getBoundingClientRect(); return b.bottom > view.top && b.top < view.bottom })) w.blank++
      if (!w.over) w.requestAnimationFrame(step)
    }
    step()
  })
  await p.locator('.present-button').evaluate((e: any) => e.click())
  await expect.poll(async () => (await look(p)).said.at(-1)).toBe(ids.length - 1)
  await p.waitForTimeout(1000)
  const at = await look(p)
  expect(at.said.at(-1)).toBe(ids.length - 1)
  expect(at.end).toBeLessThanOrEqual(3)
  // And what comes next glides in under them (follow.ts rise), with every row in view on the way.
  await write(1)
  await p.locator(`#m-${ids.at(-1)}`).waitFor()
  await p.waitForTimeout(500)
  const next = await look(p)
  expect(next.said.at(-1)).toBe(ids.length - 1)
  expect(next.end).toBeLessThanOrEqual(3)
  expect(await p.evaluate(() => { const w = globalThis as unknown as { blank: number; over: boolean }; w.over = true; return w.blank })).toBe(0)
  await p.close()
}, 420_000)
