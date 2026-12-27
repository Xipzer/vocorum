// What others and agents write comes up into the chat instead of jumping there (web/src/follow.ts rise). The
// list is at its newest message at once and stays there; only the rows in view move, and only where he is there to see it.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { finger, scrollRest, shortRests } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The page's own moves of its rows are held at their start, so that a slow machine sees each place of the way.
const HELD = `(() => {
  const animate = Element.prototype.animate
  window.moves = []
  Element.prototype.animate = function (frames, clock) {
    const run = animate.call(this, frames, clock)
    if (Array.isArray(frames) && frames[0].translate && this.closest('.chat-history')) { run.pause(); window.moves.push(run) }
    return run
  }
})()`
type Held = { moves: Animation[] }
type At = { short: number; height: number; last: number; before: number; foot: number; moving: number; clip: string }
/** The list and its rows, with what moves them `at` that far into its time. */
const stands = (p: Page, before: string, at?: number) => p.evaluate(([before, at]) => {
  const running = (window as unknown as Held).moves.filter((m) => m.playState === 'paused')
  if (at !== null) for (const m of running) m.currentTime = Number(at)
  const list = document.querySelector<HTMLElement>('.app > .chat .chat-history')!, top = list.getBoundingClientRect().top
  const box = (el: Element) => el.getBoundingClientRect().top - top
  return {
    short: list.scrollHeight - list.clientHeight - list.scrollTop, height: list.scrollHeight, moving: running.length, clip: list.firstElementChild!.getAttribute('style') ?? '',
    last: box([...list.querySelectorAll('[id^="m-"]')].at(-1)!), before: box(document.getElementById(`m-${before}`)!), foot: list.clientHeight,
  }
}, [before, at ?? null] as const) as Promise<At>
const finish = (p: Page) => p.evaluate(() => { for (const m of (window as unknown as Held).moves) if (m.playState === 'paused') m.finish() })
const moves = (p: Page) => p.evaluate(() => (window as unknown as Held).moves.length)

const talk = async (name: string, rows = 40) => {
  const thread = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  let last = ''
  for (let i = 0; i < rows; i++) last = (await thread.send(`Row ${i}`)).id
  return { thread, last }
}
const look = async (id: string, last: string, { size = 'phone', reduced = false }: { size?: 'phone' | 'desktop'; reduced?: boolean } = {}) => {
  const p = await f.page(size, {}, { touch: size === 'phone' })
  await p.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
  await p.addInitScript(HELD)
  await shortRests(p)
  await f.go(p, `#/c/${id}`)
  await p.locator(`#m-${last}`).waitFor()
  // The chat has come to rest: nothing it opened with moved.
  await p.waitForTimeout(900)
  expect(await moves(p)).toBe(0)
  return p
}
const LINES = 'Two of them pointed at pages that moved last month.\nI changed both and ran the check once more.\nNothing else is broken.'

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`a message of an agent comes up from where the chat ended, on a ${size}`, async () => {
  const { thread, last } = await talk(`Comes up ${size}`)
  const p = await look(thread.id, last, { size })
  try {
    const was = await stands(p, last)
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    const start = await stands(p, last, 0)
    expect(start.moving).toBeGreaterThan(3)
    // What he saw has not moved yet, and what came is under it. The list is at its end already.
    expect(Math.abs(start.before - was.before)).toBeLessThanOrEqual(1)
    expect(start.last).toBeGreaterThan(start.before)
    const seen = [start]
    for (const at of [75, 150, 225, 299]) seen.push(await stands(p, last, at))
    for (const [i, now] of seen.entries()) {
      expect(now.short).toBeLessThanOrEqual(1)
      expect(now.height).toBe(start.height)
      if (i) expect(now.before).toBeLessThan(seen[i - 1]!.before)
    }
    await finish(p)
    await expect.poll(async () => (await stands(p, last)).clip.replace(/style=""/, '')).toBe('')
    const end = await stands(p, last)
    expect(end.height).toBe(start.height)
    expect(end.last).toBeLessThan(end.foot)
    expect(seen.at(-1)!.before - end.before).toBeLessThan(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('several in quick succession are one move, a tall one too, from where the chat ended', async () => {
  const { thread, last } = await talk('In quick succession')
  const p = await look(thread.id, last)
  try {
    const was = await stands(p, last)
    const one = await thread.send('One more')
    await p.locator(`#m-${one.id}`).waitFor()
    const half = await stands(p, last, 150)
    expect(half.before).toBeLessThan(was.before)
    const two = await thread.send('And another')
    await p.locator(`#m-${two.id}`).waitFor()
    // It goes on from where the rows are: no step back, none ahead.
    expect(Math.abs((await stands(p, last, 0)).before - half.before)).toBeLessThanOrEqual(1)
    await finish(p)
    const tall = await thread.send(Array.from({ length: 22 }, (_, i) => `Line ${i}`).join('\n'))
    await p.locator(`#m-${tall.id}`).waitFor()
    const from = await stands(p, last, 0)
    expect(from.short).toBeLessThanOrEqual(1)
    expect(from.last, 'nothing of it is there at once').toBeGreaterThanOrEqual(from.foot - 41)
    await finish(p)
    await expect.poll(async () => (await stands(p, last)).moving).toBe(0)
    const way = from.last - (await stands(p, last)).last
    expect(way).toBeGreaterThan(from.foot * 0.6)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what he sends, what he missed, an answer that grows and a chat he reads further up do not move so', async () => {
  const { thread, last } = await talk('At once')
  const p = await look(thread.id, last)
  try {
    const box = p.locator('.composer textarea').first()
    await box.fill('Mine')
    await p.locator('.composer .send').first().tap()
    await p.locator('.message', { hasText: 'Mine' }).last().waitFor()
    // Its copy from the hub takes its place, too.
    await p.waitForTimeout(700)
    expect(await moves(p)).toBe(0)
    const grows = await thread.send('An answer')
    await p.locator(`#m-${grows.id}`).waitFor()
    await finish(p)
    const come = await moves(p)
    expect(come).toBeGreaterThan(0)
    await grows.edit('An answer\nthat\ngoes\non')
    await p.locator(`#m-${grows.id}`, { hasText: 'goes' }).waitFor()
    await p.waitForTimeout(300)
    expect(await moves(p)).toBe(come)
    expect((await stands(p, last)).short).toBeLessThanOrEqual(1)
    // Written a while ago by this window's clock, as after a sleep.
    await p.evaluate(() => { const now = Date.now; Object.assign(window, { now }); Date.now = () => now() + 8000 })
    const missed = await thread.send('Missed')
    await p.locator(`#m-${missed.id}`).waitFor()
    await p.waitForTimeout(200)
    expect(await moves(p)).toBe(come)
    await p.evaluate(() => { Date.now = (window as unknown as { now: () => number }).now })
    const list = p.locator('.app > .chat .chat-history')
    await list.evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true })); el.scrollTop -= 300 })
    await p.waitForTimeout(400)
    const top = await list.evaluate((el) => el.scrollTop)
    const below = await thread.send('Below')
    await p.locator(`#m-${below.id}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(300)
    expect(await moves(p)).toBe(come)
    expect(await list.evaluate((el) => el.scrollTop)).toBe(top)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with motion reduced it stands there at once', async () => {
  const { thread, last } = await talk('Reduced')
  const p = await look(thread.id, last, { reduced: true })
  try {
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    await p.waitForTimeout(300)
    expect(await moves(p)).toBe(0)
    expect((await stands(p, last)).short).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what he presses on the way stays under his finger, and the chat goes the rest of the way as he lifts', async () => {
  const { thread, last } = await talk('Under his finger')
  const p = await look(thread.id, last, { size: 'desktop' })
  try {
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    const half = await stands(p, last, 100)
    const at = (await p.locator(`#m-${last}`).boundingBox())!
    await p.mouse.move(at.x + 200, at.y + 5)
    await p.mouse.down()
    const held = await stands(p, last)
    expect(held.moving).toBe(0)
    expect(Math.abs(held.before - half.before)).toBeLessThanOrEqual(1)
    expect(held.clip).toBe('')
    await p.mouse.up()
    await expect.poll(async () => (await stands(p, last)).short, { timeout: 5000 }).toBeLessThanOrEqual(1)
    // And the next one is followed as ever.
    const next = await thread.send('And one more')
    await p.locator(`#m-${next.id}`).waitFor()
    expect((await stands(p, last)).short).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('in a chat too short to scroll the pressed row waits under the finger, and goes the rest of the way at the lift', async () => {
  const { thread, last } = await talk('Short', 2)
  const p = await look(thread.id, last, { size: 'desktop' })
  try {
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    const half = await stands(p, last, 100)
    const at = (await p.locator(`#m-${last}`).boundingBox())!
    await p.mouse.move(at.x + 200, at.y + 5)
    await p.mouse.down()
    await p.waitForTimeout(400)
    expect(Math.abs((await stands(p, last)).before - half.before)).toBeLessThanOrEqual(1)
    await p.mouse.up()
    await expect.poll(async () => (await stands(p, last)).clip.replace(/style=""/, '')).toBe('')
    const end = await stands(p, last)
    expect(end.before).toBeLessThan(half.before - 10)
    expect(end.last).toBeLessThan(end.foot)
  } finally { await p.context().close() }
}, 60_000)

// The row that came last can be swapped for another on the way (his own, once the hub has it): it leaves the page, and
// its move is let go (web/src/let-go.ts).
test.skipIf(!behaviour)('a row that leaves the page on the way takes nothing with it: the next message goes on from where the others are', async () => {
  const { thread, last } = await talk('Leaves on the way')
  const p = await look(thread.id, last), errors: string[] = []
  p.on('pageerror', (e) => { errors.push(e.message) })
  try {
    const one = await thread.send(LINES)
    await p.locator(`#m-${one.id}`).waitFor()
    const half = await stands(p, last, 100), many = await moves(p)
    await p.evaluate(() => { (window as unknown as Held).moves[0]!.effect = null })
    const two = await thread.send('One more')
    await p.locator(`#m-${two.id}`).waitFor()
    await expect.poll(() => moves(p)).toBeGreaterThan(many)
    expect(Math.abs((await stands(p, last, 0)).before - half.before)).toBeLessThanOrEqual(1)
    expect(errors).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// Firefox holds what one reads by where it is drawn, not by where it stands: two changes in a row on the way took the list
// up by what was left of it, and what came after was under the message box.
test.skipIf(!behaviour)('a row that changes on the way leaves the chat at its newest message', async () => {
  const { thread, last } = await talk('Changes on the way')
  const p = await look(thread.id, last, { size: 'desktop' })
  try {
    const short: number[] = []
    for (let i = 0; i < 12; i++) {
      const one = await thread.send(`${LINES}\n${i}`)
      await p.locator(`#m-${one.id}`).waitFor()
      // The move runs by itself here. The message's buttons come on the way, then more beside them.
      await p.evaluate(async ([id, pause]) => {
        for (const run of (window as unknown as Held).moves.splice(0)) run.play()
        const row = document.getElementById(`m-${id}`)!, buttons = row.lastElementChild!.appendChild(document.createElement('div'))
        const read = () => [...row.parentElement!.children].map((el) => el.getBoundingClientRect().top)
        buttons.style.cssText = 'display:flex;gap:8px;height:0'
        for (const more of [Object.assign(document.createElement('button'), { textContent: 'One' }), 'x']) {
          read()
          buttons.append(more)
          read()
          await new Promise((done) => setTimeout(done, pause))
        }
      }, [one.id, 30 + (i % 4) * 20] as const)
      await p.waitForTimeout(400)
      short.push((await stands(p, last)).short)
    }
    expect(Math.max(...short), `short of the end: ${short}`).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 90_000)

// A place written under a trackpad ends an iPad's own glide (R138).
test.skipIf(!behaviour)('a wheel on the way takes the list as it is: no place is written under it', async () => {
  const { thread, last } = await talk('Under his wheel')
  const p = await look(thread.id, last, { size: 'desktop' })
  try {
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    await stands(p, last, 100)
    const list = p.locator('.app > .chat .chat-history')
    const box = (await list.boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await list.evaluate((el) => {
      const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
      const wrote: number[] = []
      Object.assign(window, { wrote })
      Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => own.get!.call(el), set: (v: number) => { wrote.push(v); own.set!.call(el, v) } })
    })
    await p.mouse.wheel(0, -300)
    await expect.poll(async () => (await stands(p, last)).short).toBeGreaterThan(250)
    await p.waitForTimeout(400)
    const at = await stands(p, last)
    expect(at.moving).toBe(0)
    expect(at.short).toBeLessThanOrEqual(301)
    expect(await p.evaluate(() => (window as unknown as { wrote: number[] }).wrote)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// A real finger, which only Chromium lets a test put down.
for (const pulls of [true, false]) test.skipIf(!behaviour || engine !== 'chromium')(pulls ? 'a finger that comes down on the way and pulls up at once stays where it goes' : 'a message that lands under a resting finger moves nothing, and is gone to as he lifts', async () => {
  const { thread, last } = await talk(pulls ? 'Pulled at once' : 'Under a resting finger')
  const p = await look(thread.id, last)
  try {
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    const half = await stands(p, last, 100)
    const box = (await p.locator('.app > .chat .chat-history').boundingBox())!
    const from = box.y + box.height / 2, hand = await finger(p, { x: box.x + box.width / 2 })
    await hand.down(from)
    await expect.poll(async () => (await stands(p, last)).moving).toBe(0)
    const down = await stands(p, last)
    expect(Math.abs(down.before - half.before)).toBeLessThanOrEqual(1)
    if (pulls) {
      for (let y = 20; y <= 200; y += 20) await hand.move(from + y)
      // It rests before it lifts, so that nothing is thrown. How far the list goes with it is the browser's to say: it keeps
      // the first px to itself, and guesses by the times of the moves where the finger is as it draws.
      hand.rest(200)
      await hand.move(from + 200)
      await scrollRest(p, '.app > .chat .chat-history')
      const held = await stands(p, last)
      expect(held.before - down.before).toBeGreaterThan(100)
      await hand.up()
      await p.waitForTimeout(600)
      expect(Math.abs((await stands(p, last)).before - held.before)).toBeLessThanOrEqual(1)
    } else {
      const moved = await moves(p)
      const next = await thread.send('And one more')
      await p.locator(`#m-${next.id}`).waitFor({ state: 'attached' })
      await p.waitForTimeout(200)
      expect(await moves(p)).toBe(moved)
      expect(Math.abs((await stands(p, last)).before - down.before)).toBeLessThanOrEqual(1)
      await hand.up()
      await expect.poll(async () => (await stands(p, last)).short, { timeout: 5000 }).toBeLessThanOrEqual(1)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat that opens its steps on the way stands still for them, and nothing glides while they come out', async () => {
  const { thread } = await talk('Beside opened steps')
  for (let n = 0; n < 5; n++) await thread.send(`-# ┣ shell _Step ${n}_`)
  const { id: last } = await thread.send('The end')
  const p = await look(thread.id, last, { size: 'desktop' })
  try {
    const steps = p.locator('.app > .chat button.steps').last()
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    await stands(p, last, 100)
    await steps.evaluate((el: HTMLElement) => el.click())
    expect((await stands(p, last)).moving).toBe(0)
    const come = await moves(p)
    // The steps' own move, held as if a slow machine drew it.
    await p.waitForTimeout(400)
    await p.evaluate(() => { const animate = Element.prototype.animate; Element.prototype.animate = function (...how: Parameters<typeof animate>) { const run = animate.apply(this, how); if (Array.isArray(how[0]) && how[0][0]!['transform']) run.pause(); return run } })
    await steps.evaluate((el: HTMLElement) => el.click())
    const next = await thread.send('And one more')
    await p.locator(`#m-${next.id}`).waitFor()
    expect(await moves(p)).toBe(come)
    await expect.poll(async () => (await stands(p, last)).short).toBeLessThanOrEqual(1)
    // Once they are out, the next one moves what he sees by its own height, not by theirs.
    await p.evaluate(() => { for (const run of document.getAnimations()) if (run.playState === 'paused') run.finish() })
    await p.waitForTimeout(200)
    const was = await stands(p, last)
    const then = await thread.send(LINES)
    await p.locator(`#m-${then.id}`).waitFor()
    const start = await stands(p, last, 0)
    expect(start.moving).toBeGreaterThan(0)
    expect(Math.abs(start.before - was.before)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

// Drawn lower than it stands, a row a little above the end counted as at the end, and he was never taken to it.
test.skipIf(!behaviour)('a jump on the way goes where it goes at any other time', async () => {
  const { thread, last } = await talk('Jumped from')
  const p = await look(thread.id, last)
  try {
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    // The row that stands just above the chat once all is still.
    await stands(p, last, 299.9)
    const to = await p.evaluate(() => {
      const list = document.querySelector<HTMLElement>('.app > .chat .chat-history')!, top = list.getBoundingClientRect().top
      return [...list.querySelectorAll('[id^="m-"]')].filter((row) => row.getBoundingClientRect().top - top < -5).at(-1)!.id.slice(2)
    })
    const jump = async () => {
      await p.evaluate(([c, m]) => { location.hash = `#/c/${c}/${m}` }, [thread.id, to])
      let at = -1e4
      await expect.poll(async () => { const was = at; at = (await stands(p, to)).before; return Math.abs(at - was) }, { interval: 300 }).toBeLessThan(0.5)
      return at
    }
    await stands(p, last, 100)
    const during = await jump()
    expect(during).toBeGreaterThanOrEqual(-1)
    // From the end again, with nothing on its way.
    await p.evaluate((c) => { location.hash = `#/c/${c}` }, thread.id)
    await p.locator('.app > .chat .chat-history').evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 900, bubbles: true })); el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(500)
    expect((await stands(p, last)).short).toBeLessThanOrEqual(1)
    expect(Math.abs((await jump()) - during)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the page asked for further up lands while a message comes up, and he is still at the newest', async () => {
  const { thread, last } = await talk('With an older page', 170)
  const p = await look(thread.id, last)
  try {
    let go = () => {}
    const asked = new Promise<void>((seen) => { void p.route(/messages\?.*before=/, async (route) => { seen(); await new Promise<void>((r) => { go = r }); await route.continue() }) })
    const list = p.locator('.app > .chat .chat-history')
    await list.evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -900, bubbles: true })); el.scrollTop = 200 })
    await asked
    // The list waits for it: one only read ahead is not put in once he has gone back.
    await expect.poll(() => list.getAttribute('data-prepending')).toBe('true')
    await list.evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 9000, bubbles: true })); el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(500)
    const more = await thread.send(LINES)
    await p.locator(`#m-${more.id}`).waitFor()
    await stands(p, last, 100)
    const rows = await list.locator('[id^="m-"]').count()
    go()
    await expect.poll(() => list.locator('[id^="m-"]').count()).toBeGreaterThan(rows)
    await p.waitForTimeout(200)
    await finish(p)
    const end = await stands(p, last)
    expect(end.short).toBeLessThanOrEqual(1)
    expect(end.last).toBeLessThan(end.foot)
  } finally { await p.context().close() }
}, 60_000)
