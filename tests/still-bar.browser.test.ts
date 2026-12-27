// A turn of the wheel under a resting pointer: no message has the bar or the light while the list moves,
// and the one then under the pointer has both 200 ms after its last move, as in Discord (read
// from films of its computer app). Built for each message that passed, they made scrolling dear.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const open = async (name: string) => {
  const chat = await f.demo.kimaki.threads.create({ name })
  for (let i = 0; i < 60; i++) await chat.send(`Line ${i}: checked, and the totals match.`)
  const p = await f.page({ width: 1280, height: 900 }, { theme: 'dark' })
  await f.go(p, `#/c/${chat.id}`)
  await p.getByText('Line 59:').waitFor()
  const box = (await p.locator('.chat-history').boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await p.mouse.move(at.x, at.y)
  await p.locator('.message-actions').waitFor()
  return { p, chat, at }
}
// Every frame from now: where the list is, how many bars were built, which message is lit.
const watch = (p: Page) => p.evaluate(() => {
  const list = document.querySelector('.chat-history')!, w = window as any
  const lit = () => [...list.querySelectorAll('.message')].filter((m) => m.matches(':hover') && getComputedStyle(m).backgroundColor !== 'rgba(0, 0, 0, 0)').length
  w.seen = []; w.built = 0
  new MutationObserver((all) => { for (const c of all) for (const n of c.addedNodes) if (n instanceof Element && n.matches('.message-actions')) w.built++ }).observe(list, { childList: true, subtree: true })
  const frame = () => { w.seen.push({ t: performance.now(), top: list.scrollTop, bars: list.querySelectorAll('.message-actions').length, lit: lit() }); w.watching = requestAnimationFrame(frame) }
  frame()
})
type Seen = Array<{ t: number; top: number; bars: number; lit: number }>
const seen = (p: Page) => p.evaluate(() => { cancelAnimationFrame((window as any).watching); return { frames: (window as any).seen as Seen, built: (window as any).built as number } })

test.skipIf(!behaviour)('the wheel: no bar and no light while the list moves, both on the message under the pointer after it', async () => {
  const { p, at } = await open('Under the wheel')
  try {
    await watch(p)
    for (let i = 0; i < 20; i++) { await p.mouse.wheel(0, -90); await p.waitForTimeout(16) }
    await p.locator('.message-actions').waitFor()
    await p.waitForTimeout(100)
    const { frames, built } = await seen(p)
    const moves = frames.flatMap((s, i) => i && s.top !== frames[i - 1]!.top ? [i] : [])
    const first = moves[0]!, last = moves.at(-1)!
    expect(frames[first]!.top - frames[last]!.top, 'the list moved').toBeGreaterThan(400)
    const between = frames.slice(first + 2, last + 1)
    expect(between.length).toBeGreaterThan(5)
    expect(between.filter((s) => s.bars || s.lit), 'nothing on any message as it moves').toEqual([])
    expect(built, 'one bar, after it').toBe(1)
    const back = frames.slice(last).find((s) => s.bars)!
    expect(back.t - frames[last]!.t).toBeGreaterThan(150)
    expect(back.lit, 'the light comes with the bar').toBe(1)
    expect(await p.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.message')?.querySelector('.message-actions')), at)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a page key: no bar blinks on what goes by, and the message then under the pointer has one', async () => {
  const { p } = await open('Under a key')
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.locator('.composer textarea').focus()
    await p.mouse.wheel(0, -600)
    await p.waitForTimeout(700)
    await p.locator('.message-actions').waitFor()
    await watch(p)
    await p.keyboard.press('PageDown')
    await p.waitForTimeout(1000)
    const { frames, built } = await seen(p), moves = frames.flatMap((s, i) => i && s.top !== frames[i - 1]!.top ? [i] : [])
    const first = moves[0]!, last = moves.at(-1)!
    expect(frames[last]!.top - frames[first - 1]!.top, 'the list moved').toBeGreaterThan(400)
    expect(moves.length, 'on a way').toBeGreaterThan(4)
    expect(frames.slice(first + 2, last + 1).filter((s) => s.bars || s.lit), 'nothing on any message as it moves').toEqual([])
    expect(built, 'one bar, after it').toBe(1)
    expect(frames.at(-1)).toMatchObject({ bars: 1, lit: 1 })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a list that moves by itself, as messages arrive, leaves the bar to the message under the pointer', async () => {
  const { p, chat } = await open('Written into')
  try {
    // His wheel was a while ago, and at the end it moves nothing.
    await p.mouse.wheel(0, 200)
    await p.waitForTimeout(400)
    await watch(p)
    const first = await p.locator('.chat-history').evaluate((el) => el.scrollTop)
    for (let i = 0; i < 6; i++) await chat.send(`More ${i}`)
    await p.getByText('More 5').waitFor()
    await p.waitForTimeout(400)
    expect(await p.locator('.chat-history').evaluate((el) => el.scrollTop)).toBeGreaterThan(first)
    expect((await seen(p)).frames.every((s) => s.bars === 1), 'a bar in every frame').toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a press right after the wheel works on the message under the pointer, which has its bar at once', async () => {
  const { p, at } = await open('Pressed at once')
  try {
    await p.mouse.wheel(0, -300)
    await p.waitForFunction(() => document.querySelector('.chat-history[data-wheeling]'))
    const pressed = await p.evaluate(({ x, y }) => new Promise<{ moving: boolean; bar: boolean }>((done) => {
      const list = document.querySelector('.chat-history')!
      addEventListener('pointerup', () => { const moving = list.hasAttribute('data-wheeling'); requestAnimationFrame(() => done({ moving, bar: Boolean(document.elementFromPoint(x, y)?.closest('.message')?.querySelector('.message-actions')) })) }, { once: true })
      const over = document.elementFromPoint(x, y)!
      for (const type of ['pointerdown', 'pointerup']) over.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y, buttons: type === 'pointerdown' ? 1 : 0 }))
    }), at)
    expect(pressed).toEqual({ moving: false, bar: true })
  } finally { await p.context().close() }
}, 60_000)

// The tint of a message that mentions him or that he is replying to is its own, not the pointer's.
test.skipIf(!behaviour)('a message that mentions him and one he is replying to keep their tint under the wheel', async () => {
  const { p, chat } = await open('Tinted')
  try {
    const named = await chat.send(`<@${f.owner}> this one names him`)
    const answered = await chat.send('This one he replies to')
    const tint = (id: string) => p.locator(`#m-${id}`).evaluate((el) => getComputedStyle(el).backgroundColor)
    await p.locator(`#m-${answered.id}`).hover()
    await p.locator(`#m-${answered.id} .message-actions`).getByRole('button', { name: 'Reply' }).click()
    await p.locator(`#m-${answered.id}.replying`).waitFor()
    await p.locator(`#m-${named.id}.mentioned`).waitFor()
    await p.locator('.chat-header').first().hover()
    const rest = [await tint(named.id), await tint(answered.id)]
    expect(rest).not.toContain('rgba(0, 0, 0, 0)')
    for (const id of [named.id, answered.id]) {
      await p.locator(`#m-${id}`).hover()
      expect([await tint(named.id), await tint(answered.id)]).toEqual(rest)
      await p.mouse.wheel(0, -40)
      await p.waitForFunction(() => document.querySelector('.chat-history[data-wheeling]'))
      expect([await tint(named.id), await tint(answered.id)]).toEqual(rest)
      await p.waitForFunction(() => !document.querySelector('[data-wheeling]'))
      expect([await tint(named.id), await tint(answered.id)]).toEqual(rest)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPad: its trackpad moves the list with no mark put on it', async () => {
  const chat = await f.demo.kimaki.threads.create({ name: 'Under the trackpad' })
  for (let i = 0; i < 60; i++) await chat.send(`Line ${i}: checked, and the totals match.`)
  const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${chat.id}`)
    await p.getByText('Line 59:').waitFor()
    const list = p.locator('.chat-history')
    await list.evaluate((el) => { (window as any).marks = 0; new MutationObserver((all) => { (window as any).marks += all.length }).observe(el, { attributeFilter: ['data-wheeling'] }) })
    const moved = await list.evaluate(async (el) => {
      const from = el.scrollTop
      for (let i = 0; i < 10; i++) { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true })); el.scrollTop -= 40; await new Promise(requestAnimationFrame) }
      return from - el.scrollTop
    })
    expect(moved).toBeGreaterThan(300)
    expect(await p.evaluate(() => (window as any).marks)).toBe(0)
  } finally { await p.context().close() }
})
