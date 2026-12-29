// Jump to present, and the newest message, under a finger: he is at the end, or on his way there, until his finger
// moves the list up or down. A tap, a swipe back or a page that lands meanwhile does not leave the list short of it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

type Hand = { down(): void; move(dx: number, dy: number, scroll?: number): void; up(): void }
type Held = Window & { hand: Hand }

let f: Fold
let elsewhere: ThreadChannel
let away = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  away = (await elsewhere.send('Elsewhere.')).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const pane = (p: Page) => p.locator('.app > .chat .chat-history')
const left = (p: Page) => pane(p).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
const records = async (name: string, n: number) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  for (let i = 0; i < n; i++) await thread.send(`Record ${i}\nThe second line of record ${i}.`)
  return thread
}
const open = async (thread: ThreadChannel) => {
  const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${thread.id}`)
  await pane(p).locator('[id^="m-"]').last().waitFor()
  await p.waitForTimeout(1200)
  // One finger on the message at the middle of the list. `scroll` is what the system moves the list by under it.
  await pane(p).evaluate((el) => {
    const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
    const old = (() => { try { new Touch({ identifier: 7, target: el, clientX: 0, clientY: 0 }); return false } catch { return true } })()
    const view = el.getBoundingClientRect(), x = 60, y = view.top + view.height * 0.55
    let row: Element = el, last: Touch
    const list = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
    const fire = (type: string, dx: number, dy: number) => {
      last = old ? doc.createTouch!(window, row, 7, x + dx, y + dy, x + dx, y + dy) : new Touch({ identifier: 7, target: row, clientX: x + dx, clientY: y + dy })
      const on = type === 'touchend' ? [] : [last]
      row.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(on), targetTouches: list(on), changedTouches: list([last]) }))
    }
    let at = [0, 0]
    ;(window as unknown as Held).hand = {
      down() { row = document.elementFromPoint(x, y)!.closest('.message') ?? el; at = [0, 0]; fire('touchstart', 0, 0) },
      move(dx, dy, scroll = 0) { at = [dx, dy]; fire('touchmove', dx, dy); if (scroll) el.scrollTop -= scroll },
      up() { fire('touchend', at[0]!, at[1]!) },
    }
  })
  return p
}

for (const [what, moves, stays] of [
  ['rests', [], false],
  ['swipes back', [[20, 4], [50, 10], [90, 20]], false],
  ['swipes back at a slant that scrolls the list a little', [[20, 9, 4], [50, 20, 4], [90, 34, 4]], false],
  ['drags the list', [[1, 20, 20], [1, 45, 25], [2, 80, 35]], true],
] as const) test.skipIf(!behaviour)(`a finger that ${what} during the glide to the newest message ${stays ? 'keeps the list where it is' : 'only holds it up'}`, async () => {
  const p = await open(await records(`Glide ${what}`.slice(0, 40), 48))
  try {
    await pane(p).evaluate((el) => { el.scrollTop -= 1500 })
    await p.locator('.present-button').waitFor()
    await p.waitForTimeout(400)
    const [stopped, held] = await p.evaluate(async (moves) => {
      const { hand } = window as unknown as Held, el = document.querySelector('.app > .chat .chat-history')!
      const left = () => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      document.querySelector<HTMLElement>('.present-button')!.click()
      while (left() > 1000) await new Promise(requestAnimationFrame)
      hand.down()
      const stopped = left()
      for (const [dx, dy, scroll] of moves) { await wait(16); hand.move(dx, dy, scroll) }
      await wait(60)
      const held = left()
      hand.up()
      return [stopped, held] as const
    }, moves)
    expect(stopped, 'the glide was under way').toBeGreaterThan(40)
    expect(held - stopped, 'and stands still under the finger').toBe(moves.reduce((sum, m) => sum + ((m as readonly number[])[2] ?? 0), 0))
    await p.waitForTimeout(900)
    if (stays) expect(Math.abs(await left(p) - held)).toBeLessThanOrEqual(1)
    else expect(await left(p)).toBeLessThanOrEqual(1)
    // What the phone itself tells of the press, a second after it.
    const told = await p.evaluate(() => (window as unknown as { perfLog(): { feel: Array<{ kind: string; left?: number; out?: string }> } }).perfLog().feel.filter((r) => r.kind === 'jump-landing'))
    expect(told).toMatchObject([{ out: stays ? 'his' : 'end' }])
    expect(Math.abs(told[0]!.left! - (stays ? held : 0))).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

for (const what of ['rests', 'swipes back'] as const) test.skipIf(!behaviour)(`an answer that lands as a finger ${what} at the newest message is shown once it lifts`, async () => {
  const thread = await records(`Answer ${what}`, 40)
  const p = await open(thread)
  try {
    expect(await left(p)).toBeLessThanOrEqual(1)
    await p.evaluate((back) => { const { hand } = window as unknown as Held; hand.down(); if (back) { hand.move(20, 4); hand.move(50, 10) } }, what === 'swipes back')
    const answer = await thread.send('An answer.\nOf three lines.\nThat lands under the finger.')
    await pane(p).locator(`#m-${answer.id}`).waitFor()
    await p.waitForTimeout(150)
    expect(await left(p), 'nothing moves under the finger').toBeGreaterThan(20)
    await p.evaluate(() => (window as unknown as Held).hand.up())
    await expect.poll(() => left(p), { timeout: 3000 }).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a message taken back under a finger does not leave the list held', async () => {
  const thread = await records('Taken back', 40)
  const p = await open(thread)
  try {
    const id = await p.evaluate(() => {
      const { hand } = window as unknown as Held
      const at = new Promise<string>((done) => addEventListener('touchstart', (e) => done((e.target as Element).closest('.message')!.id), { once: true, capture: true }))
      hand.down()
      return at
    })
    await (await thread.messages.fetch(id.slice(2))).delete()
    await pane(p).locator(`#${id}`).waitFor({ state: 'detached' })
    await p.evaluate(() => (window as unknown as Held).hand.up())
    const answer = await thread.send('An answer.\nOf three lines.\nAfter it was taken back.')
    await pane(p).locator(`#m-${answer.id}`).waitFor()
    await expect.poll(() => left(p), { timeout: 3000 }).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

// He opens a chat with more new in it than comes with its first answer (the newest page, and the stretch where he read last):
// the arrow is offered while the messages between are loading, and once they are in, the newest is less than a screen away.
for (const by of ['finger', 'mouse'] as const) test.skipIf(!behaviour)(`the arrow stays under a ${by} that is on it when a page lands`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Pressed by ${by}` })
  const post = async (n: number, every = 7) => { for (let i = 0; i < n; i++) await thread.send(i % every !== every - 1 && i !== n - 1 ? `-# ┣ shell _check ${i}_` : `Record ${i}\nThe second line of record ${i}.`) }
  await post(55)
  const p = await f.page({ width: 440, height: 956 }, {}, { touch: by === 'finger', ios: by === 'finger' })
  let land = () => {}
  const landing = new Promise<void>((done) => { land = done })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await pane(p).locator('[id^="m-"]').last().waitFor()
    await p.waitForTimeout(1200)
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere.id)
    await pane(p).locator(`#m-${away}`).waitFor()
    await p.waitForTimeout(1500)
    await p.goto('about:blank')
    // Most are steps in one line: the hundred he lands among and the fifty newest are less than a screen, the outlines
    // that stand for the ones between a little more. The newest fold to a screen of rows, or the hub sends the ones above as well.
    await post(100, 25)
    await post(50, 5)
    await p.route((url) => url.pathname === `/client/channels/${thread.id}/messages`, async (route) => {
      const asked = new URL(route.request().url()).searchParams
      if (asked.has('before') || asked.has('after')) await landing
      await route.fallback().catch(() => {})
    })
    await f.go(p, `#/c/${elsewhere.id}`)
    await pane(p).locator(`#m-${away}`).waitFor()
    await p.waitForTimeout(800)
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, thread.id)
    const arrow = p.locator(by === 'finger' ? '.present-button' : '.present-bar button')
    // It is there before the chat has slid in: pressed once it stands.
    await arrow.click({ trial: true })
    const box = (await arrow.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
    if (by === 'mouse') { await p.mouse.move(x, y); await p.mouse.down() }
    else await arrow.evaluate((button, { x, y }) => {
      const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
      const old = (() => { try { new Touch({ identifier: 7, target: button, clientX: 0, clientY: 0 }); return false } catch { return true } })()
      const at = old ? doc.createTouch!(window, button, 7, x, y, x, y) : new Touch({ identifier: 7, target: button, clientX: x, clientY: y })
      const list = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
      const fire = (type: string, touch: string, on: Touch[]) => {
        button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', clientX: x, clientY: y }))
        button.dispatchEvent(new TouchEvent(touch, { bubbles: true, cancelable: true, composed: true, touches: list(on), targetTouches: list(on), changedTouches: list([at]) }))
      }
      fire('pointerdown', 'touchstart', [at])
      Object.assign(window, { lift: () => fire('pointerup', 'touchend', []) })
    }, { x, y })
    land()
    await p.waitForFunction(() => !document.querySelector('.chat-history .history-skeleton'))
    await p.waitForTimeout(120)
    const near = await pane(p).evaluate((el) => [el.scrollHeight - el.clientHeight - el.scrollTop, el.clientHeight])
    expect(near[0]!, 'less than a screen from the newest, and not at it').toBeLessThan(near[1]!)
    expect(near[0]!).toBeGreaterThan(40)
    if (by === 'mouse') await p.mouse.up()
    else await p.evaluate(() => (window as unknown as { lift(): void }).lift())
    await expect.poll(() => left(p), { timeout: 3000 }).toBeLessThanOrEqual(1)
    expect(await p.locator('.present-button').count()).toBe(0)
  } finally { land(); await p.context().close() }
}, 60_000)
