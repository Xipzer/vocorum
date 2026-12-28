// Everything that comes or goes whole at the end of a chat moves the chat in one glide, as a new message does:
// what changes in the last message (web/src/Chat.tsx goes), and what stands over the box (web/src/foot-grows.ts).
import type { Page } from 'playwright-core'
import type { Message, ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The page's moves of its rows and of its foot are held at their start: each place of the way can be looked at. (`began` is in the clock
// of what goes with the foot, web/src/motion.ts.)
const HELD = `(() => {
  const animate = Element.prototype.animate
  window.moves = []
  Element.prototype.animate = function (frames, clock) {
    const run = animate.call(this, frames, clock)
    const row = this.closest('.chat-history') && !this.matches('.reaction') && Array.isArray(frames) && frames[0].translate
    if (row || (this.closest('.chat-foot') && clock && 'began' in clock)) { run.pause(); window.moves.push(run) }
    return run
  }
})()`
type Held = { moves: Animation[] }
/** Where the words of a row and the box stand, with what moves them that far into its time (1: at its end, not over yet). `foot`: the
 *  box's edge as he sees it, which goes as a piece of its own (web/src/parts-go.ts); `end`: where the list ends. */
const stands = (p: Page, id: string, part?: number) => p.evaluate(async ([id, part]) => {
  const running = (window as unknown as Held).moves.filter((m) => m.playState === 'paused')
  if (part !== null) for (const m of running) m.currentTime = Number(m.effect!.getComputedTiming().duration) * Number(part)
  // The list is kept at its end as the page draws.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const list = document.querySelector<HTMLElement>('.app > .chat .chat-history')!, foot = document.querySelector<HTMLElement>('.app > .chat > .chat-foot')!
  const box = (el: Element | null | undefined) => el?.getBoundingClientRect(), card = ['.composer-box', '.footer'].map((its) => foot.querySelector(its)!).find((el) => el.getClientRects().length)!
  return {
    moving: running.length, for: running.map((m) => Number(m.effect!.getComputedTiming().duration)), short: list.scrollHeight - list.clientHeight - list.scrollTop,
    row: box(document.querySelector(`#m-${id} .markdown`))?.top ?? NaN, end: box(list)!.bottom, foot: box(card.querySelector(':scope > .moving-ground > i') ?? card)!.top, words: box(foot.querySelector('.composer textarea'))?.bottom ?? NaN,
  }
}, [id, part ?? null] as const)
const finish = async (p: Page) => {
  // (On his lift the app has them go on, also those that were held here.)
  await p.evaluate(() => { for (const m of (window as unknown as Held).moves) if (/paused|running/.test(m.playState)) m.finish() })
  await p.waitForTimeout(100)
}
const talk = async (name: string) => {
  const thread = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  let last!: Message
  for (let i = 0; i < 30; i++) last = await thread.send(`Row ${i}`)
  return { thread, last }
}
const look = async (id: string, last: string, size: 'phone' | 'desktop', reduced = false, before?: (p: Page) => Promise<unknown>) => {
  const p = await f.page(size, {}, { touch: size === 'phone' })
  await before?.(p)
  await p.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
  await p.addInitScript(HELD)
  await f.go(p, `#/c/${id}`)
  await p.locator(`#m-${last}`).waitFor()
  await p.waitForTimeout(1300)
  expect(await p.evaluate(() => (window as unknown as Held).moves.length)).toBe(0)
  return p
}
/** The moves are there, and nothing of those before the `made`-th any more. */
const some = (p: Page, made = 0) => expect.poll(() => p.evaluate((made) => { const held = (window as unknown as Held).moves.map((m) => m.playState === 'paused'); return held.slice(made).includes(true) && !held.slice(0, made).includes(true) }, made), { timeout: 5000 }).toBe(true)
const made = (p: Page) => p.evaluate(() => (window as unknown as Held).moves.length)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`a reaction and a message taken away move the chat by their height, not at once, on a ${size}`, async () => {
  const { thread, last } = await talk(`At the end ${size}`)
  const p = await look(thread.id, last.id, size)
  try {
    const was = await stands(p, last.id)
    await last.react('👍')
    await some(p)
    const start = await stands(p, last.id, 0), half = await stands(p, last.id, 0.5)
    expect(Math.abs(start.row - was.row)).toBeLessThanOrEqual(1)
    expect(half.row).toBeLessThan(start.row - 4)
    expect(half.short).toBeLessThanOrEqual(1)
    await finish(p)
    const up = await stands(p, last.id)
    expect(up.row).toBeLessThan(half.row - 4)
    const more = await thread.send('One\nTwo\nThree')
    await p.locator(`#m-${more.id}`).waitFor()
    await finish(p)
    const full = await stands(p, last.id)
    await more.delete()
    await some(p)
    const down = await stands(p, last.id, 0)
    expect(Math.abs(down.row - full.row)).toBeLessThanOrEqual(1)
    expect((await stands(p, last.id, 0.5)).row).toBeGreaterThan(full.row + 10)
    await finish(p)
    expect(Math.abs((await stands(p, last.id)).row - up.row)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`the offer to save a secret pushes the chat up in one glide, and his words stay where they are, on a ${size}`, async () => {
  const { thread, last } = await talk(`A secret ${size}`)
  const p = await look(thread.id, last.id, size)
  try {
    let held = 0
    await p.route('**/channels/*/messages', async (r) => {
      if (r.request().method() !== 'POST') return r.continue()
      held++
      await r.fulfill({ status: 409, json: { reason: 'looks_secret', message: 'Held', spans: [{ kind: 'sample', start: 0, end: 7 }] } })
    })
    const box = p.locator('.composer textarea').first()
    await box.fill('sample1 is the word')
    const was = await stands(p, last.id)
    await (size === 'phone' ? p.locator('.composer .send').first().tap() : box.press('Enter'))
    await p.locator('.secret-bar').waitFor({ state: 'attached' })
    await some(p)
    const seen = [] as Awaited<ReturnType<typeof stands>>[]
    for (const part of [0, 0.25, 0.5, 0.75, 1]) seen.push(await stands(p, last.id, part))
    // His message, which stood there until the hub held it back, goes in the same glide.
    expect(new Set(seen[0]!.for)).toEqual(new Set([300]))
    expect(Math.abs(seen[0]!.foot - was.foot)).toBeLessThanOrEqual(1)
    for (const [i, now] of seen.entries()) {
      if (i) expect(now.foot).toBeLessThan(seen[i - 1]!.foot)
      // The chat goes with the box, and neither his words nor the box's foot move.
      expect(now.short).toBeLessThanOrEqual(1)
      expect(Math.abs(now.words - was.words)).toBeLessThanOrEqual(1)
    }
    expect(Math.abs(seen[4]!.row - was.row - (seen[4]!.foot - was.foot))).toBeLessThanOrEqual(1)
    // A press on the way: the button under it waits, and does what it says.
    await stands(p, last.id, 0.9)
    await p.evaluate(() => { for (const m of (window as unknown as Held).moves) if (m.playState === 'paused') m.play() })
    const cancel = p.locator('.secret-bar button', { hasText: 'Cancel' })
    await cancel.evaluate((el) => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    const at = await cancel.evaluate((el) => el.getBoundingClientRect().top)
    await p.waitForTimeout(400)
    // WebKit stops a move in the next frame it draws.
    expect(Math.abs(await cancel.evaluate((el) => el.getBoundingClientRect().top) - at)).toBeLessThan(1)
    await cancel.evaluate((el: HTMLElement) => { el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); el.click() })
    await p.locator('.secret-bar').waitFor({ state: 'detached' })
    await some(p)
    const back = await stands(p, last.id, 0)
    expect(Math.abs(back.words - was.words)).toBeLessThanOrEqual(1)
    expect(back.foot).toBeLessThan(was.foot - 10)
    await finish(p)
    const end = await stands(p, last.id)
    expect(Math.abs(end.foot - was.foot)).toBeLessThanOrEqual(1)
    expect(Math.abs(end.row - was.row)).toBeLessThanOrEqual(1)
    expect(held).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`the offer turns into its form, and back, from height to height, on a ${size}`, async () => {
  const { thread, last } = await talk(`Its form ${size}`)
  const p = await look(thread.id, last.id, size)
  try {
    await p.route('**/channels/*/messages', (r) => r.request().method() !== 'POST' ? r.continue()
      : r.fulfill({ status: 409, json: { reason: 'looks_secret', message: 'Held', spans: [{ kind: 'sample', start: 0, end: 7 }] } }))
    await p.route('**/client/secrets**', (r) => r.request().method() === 'GET' ? r.continue() : r.fulfill({ status: 500, json: { error: 'The vault is locked.' } }))
    const box = p.locator('.composer textarea').first(), bar = p.locator('.secret-bar')
    const button = (name: string | RegExp) => bar.getByRole('button', { name }).evaluate((el: HTMLElement) => el.click())
    await box.fill('sample1 is the word')
    await (size === 'phone' ? p.locator('.composer .send').first().tap() : box.press('Enter'))
    await bar.waitFor({ state: 'attached' })
    await some(p)
    await finish(p)
    const offer = await stands(p, last.id)
    await button('Move to vault')
    await some(p)
    // He called it up: it is quick, and he writes in it from its first frame.
    const start = await stands(p, last.id, 0), half = await stands(p, last.id, 0.5)
    expect(new Set(start.for)).toEqual(new Set([150]))
    expect(Math.abs(start.foot - offer.foot)).toBeLessThanOrEqual(1)
    expect(half.foot).toBeLessThan(offer.foot - 30)
    expect(half.short).toBeLessThanOrEqual(1)
    expect(Math.abs(half.words - offer.words)).toBeLessThanOrEqual(1)
    await p.keyboard.type('X')
    expect(await bar.getByRole('textbox').first().inputValue()).toMatch(/X/)
    // Back before it is there: from where it stands.
    const before = await made(p)
    await button('Back')
    await some(p, before)
    const turned = await stands(p, last.id, 0)
    expect(Math.abs(turned.foot - half.foot)).toBeLessThanOrEqual(1)
    await finish(p)
    expect(Math.abs((await stands(p, last.id)).foot - offer.foot)).toBeLessThanOrEqual(1)
    await button('Move to vault')
    await some(p)
    await finish(p)
    const form = await stands(p, last.id)
    expect(form.foot).toBeLessThan(offer.foot - 60)
    // Why it failed is read whole at once; only its place glides.
    await button('Save to vault and send')
    const why = p.locator('.secret-bar .error-row')
    await why.waitFor({ state: 'attached' })
    await some(p)
    const said = await stands(p, last.id, 0)
    expect(new Set(said.for)).toEqual(new Set([300]))
    expect(Math.abs(said.foot - form.foot)).toBeLessThanOrEqual(1)
    expect(await why.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.top + 2, r.bottom - 2].every((y) => document.elementFromPoint(r.left + 4, y) === el) })).toBe(true)
    await finish(p)
    const end = await stands(p, last.id)
    expect(end.foot).toBeLessThan(form.foot - 5)
    expect(Math.abs(end.words - offer.words)).toBeLessThanOrEqual(1)
    expect(end.short).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`a card whose list arrives while it still comes goes on to its new height, and not there at the end, on a ${size}`, async () => {
  const { thread, last } = await talk(`Its list ${size}`)
  const p = await look(thread.id, last.id, size)
  try {
    const box = p.locator('.composer textarea').first(), was = await stands(p, last.id)
    await box.fill('/agent')
    if (size === 'phone') await p.locator('.palette [role=option]').first().tap()
    else { await p.locator('.palette [role=option]').first().waitFor(); await box.press('Enter') }
    await p.locator('.vcard-body .vcard-line').first().waitFor({ state: 'attached' })
    await some(p)
    const start = await stands(p, last.id, 0), there = await stands(p, last.id, 0.999)
    // One move, by one clock.
    expect(new Set(start.for).size).toBe(1)
    expect(Math.abs(start.foot - was.foot)).toBeLessThanOrEqual(2)
    expect(there.foot).toBeLessThan(was.foot - 30)
    await finish(p)
    expect(Math.abs((await stands(p, last.id)).foot - there.foot)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the reply bar he asks for is there in half the time, and he writes from its first frame', async () => {
  const { thread, last } = await talk('A reply')
  const p = await look(thread.id, last.id, 'desktop')
  try {
    const was = await stands(p, last.id)
    await p.locator(`#m-${last.id}`).hover()
    await p.locator(`#m-${last.id} button[aria-label="Reply"]`).first().click()
    await some(p)
    const start = await stands(p, last.id, 0)
    expect(new Set(start.for)).toEqual(new Set([150]))
    expect(Math.abs(start.foot - was.foot)).toBeLessThanOrEqual(1)
    await p.keyboard.type('Yes')
    expect(await p.locator('.composer textarea').first().inputValue()).toBe('Yes')
    await finish(p)
    expect((await stands(p, last.id)).foot).toBeLessThan(was.foot - 20)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`files he picks make room for their strip in half the time, not at once, on a ${size}`, async () => {
  const { thread, last } = await talk(`Two files ${size}`)
  const p = await look(thread.id, last.id, size)
  try {
    const was = await stands(p, last.id)
    await p.locator('.composer input[type=file]').first().setInputFiles(['a', 'b'].map((n) => ({ name: `${n}.txt`, mimeType: 'text/plain', buffer: Buffer.from(n) })))
    await some(p)
    const start = await stands(p, last.id, 0)
    expect(new Set(start.for)).toEqual(new Set([150]))
    expect(Math.abs(start.foot - was.foot)).toBeLessThanOrEqual(1)
    expect(Math.abs(start.row - was.row)).toBeLessThanOrEqual(1)
    await finish(p)
    const now = await stands(p, last.id)
    expect(now.end).toBeLessThan(was.end - 40)
    expect(Math.abs((was.row - now.row) - (was.end - now.end))).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with motion reduced, and to one who reads further up, it is all there at once', async () => {
  const { thread, last } = await talk('At once')
  for (const reduced of [true, false]) {
    const p = await look(thread.id, last.id, 'desktop', reduced)
    try {
      if (!reduced) {
        await p.locator('.app > .chat .chat-history').evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true })); el.scrollTop -= 300 })
        await p.waitForTimeout(500)
      }
      const list = p.locator('.app > .chat .chat-history'), top = await list.evaluate((el) => el.scrollTop)
      await last.react(reduced ? '🎉' : '👀')
      await p.locator(`#m-${last.id} .reaction`).nth(reduced ? 0 : 1).waitFor({ state: 'attached' })
      await p.waitForTimeout(300)
      expect(await p.evaluate(() => (window as unknown as Held).moves.length)).toBe(0)
      if (!reduced) expect(await list.evaluate((el) => el.scrollTop)).toBe(top)
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!behaviour)('a notice over the box is given its room in one glide, and it is read from the first frame', async () => {
  const { thread, last } = await talk('A notice')
  const p = await look(thread.id, last.id, 'desktop')
  try {
    await p.route('**/client/favourites/*', (r) => r.fulfill({ status: 403, json: { error: 'Not just now.' } }))
    const was = await stands(p, last.id)
    await p.locator('[data-thread-row][data-nav]').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Add to Favorites' }).click()
    await p.locator('.footer .snackbar').waitFor()
    await some(p)
    const start = await stands(p, last.id, 0), half = await stands(p, last.id, 0.5)
    expect(Math.abs(start.row - was.row)).toBeLessThanOrEqual(1)
    expect(half.row).toBeLessThan(start.row - 10)
    expect(half.short).toBeLessThanOrEqual(1)
    expect(Math.abs(half.words - was.words)).toBeLessThan(0.5)
    await finish(p)
    const up = await stands(p, last.id)
    expect(up.row).toBeLessThan(half.row - 10)
    await p.locator('.footer .snackbar').getByRole('button', { name: 'Dismiss' }).click()
    await some(p)
    expect(Math.abs((await stands(p, last.id, 0)).row - up.row)).toBeLessThanOrEqual(1)
    await finish(p)
    await expect.poll(async () => Math.abs((await stands(p, last.id)).row - was.row)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('why a message was not sent is there in full from the first frame, and only its place glides', async () => {
  const { thread, last } = await talk('Why it failed')
  const p = await look(thread.id, last.id, 'phone')
  try {
    let refuse = () => {}
    const held = new Promise<void>((done) => { refuse = done })
    await p.route('**/client/channels/*/messages', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await held; await r.fulfill({ status: 500, json: { error: 'Not now' } }) })
    await p.locator('.composer textarea').first().fill('Shall I go on?')
    await p.locator('.composer .send').first().tap()
    await p.locator('.message.sending').waitFor()
    await finish(p)
    const was = await stands(p, last.id)
    refuse()
    const why = p.locator('.message.unsent .error-row')
    await why.waitFor({ state: 'attached' })
    await some(p)
    const start = await stands(p, last.id, 0)
    expect(Math.abs(start.row - was.row)).toBeLessThanOrEqual(1)
    expect(await why.locator('.error-row-text').innerText()).toBe('Message not sent.')
    expect(await why.evaluate((el) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o })).toBe(1)
    await finish(p)
    const end = await stands(p, last.id)
    expect(end.row).toBeLessThan(was.row - 10)
    expect((await why.boundingBox())!.y + (await why.boundingBox())!.height).toBeLessThanOrEqual(end.end + 1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with the hub away, that a press waits for it, and that it failed, glides in as well', async () => {
  const { thread, last } = await talk('Away')
  const asked = await thread.send({ content: 'Shall I go on?', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Go on', custom_id: 'go-on' }] }] } as never)
  let hub!: Awaited<ReturnType<typeof hubGap>>
  const p = await look(thread.id, asked.id, 'phone', false, async (page) => { hub = await hubGap(f, page) })
  try {
    await hub.away()
    await p.locator('.offline-notice').first().waitFor({ state: 'attached', timeout: 10_000 })
    await finish(p)
    const was = await stands(p, last.id)
    await p.locator(`#m-${asked.id} .action-row .button`).evaluate((el: HTMLElement) => el.click())
    await p.locator(`#m-${asked.id}`).getByText('Waiting for the hub').first().waitFor({ state: 'attached' })
    await some(p)
    expect(Math.abs((await stands(p, last.id, 0)).row - was.row)).toBeLessThanOrEqual(1)
    await finish(p)
    expect((await stands(p, last.id)).row).toBeLessThan(was.row - 10)
  } finally { await hub.back().catch(() => {}); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what goes to its new height by itself is not moved a second time: buttons that fold to his answer, the line under what he sent', async () => {
  const { thread } = await talk('Its own way')
  const above = await thread.send('Which colour?')
  const b = (custom_id: string, label: string) => ({ type: 2, style: 2, label, custom_id })
  const asked = await thread.send({ content: '', components: [{ type: 1, components: [b('q:a', 'Pink'), b('q:b', 'Blue')] }] } as never)
  const p = await look(thread.id, asked.id, 'phone')
  const moved = () => p.evaluate(() => (window as unknown as Held).moves.length)
  try {
    // The answer comes later than the moment in which the list is still his hand's.
    await p.route('**/client/interactions', async (r) => {
      await new Promise((done) => setTimeout(done, 600))
      await asked.edit({ content: '-# clicked "Pink"', components: [] })
      await r.fulfill({ json: { acknowledged: true } })
    })
    const top = () => p.locator(`#m-${above.id}`).evaluate((el) => el.getBoundingClientRect().top)
    const was = await top()
    await p.locator(`#m-${asked.id} .button`).first().tap()
    await p.locator(`#m-${asked.id} .clicked-marker`).waitFor()
    await p.waitForTimeout(700)
    // The rows go down over what the buttons leave, by the chat's own way: what comes under them joins it.
    const once = await moved()
    expect(once).toBeGreaterThan(0)
    expect(Math.abs(await top() - was), 'the rows set out from where they stood').toBeLessThan(2)
    await p.evaluate(() => { for (const run of (window as unknown as Held).moves) run.finish() })
    expect(await top()).toBeGreaterThan(was + 10)
    await p.locator('.composer textarea').fill('Pink it is.')
    await p.locator('.composer .send').click()
    await p.locator('.message.you', { hasText: 'Pink it is.' }).waitFor()
    await p.waitForTimeout(2500)
    expect(await moved()).toBe(once)
  } finally { await p.context().close() }
}, 60_000)
