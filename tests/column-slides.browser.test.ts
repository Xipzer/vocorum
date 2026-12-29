// A column beside the chat (Search) comes in from the window's side and goes back out there in one short move; Members are
// there and gone at once. The chat has its new width at once and only once. At its end the last message stays where it is;
// scrolled up, the line at the top.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, chat: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Column slides' })
  chat = thread.id
  for (let i = 0; i < 40; i++) await thread.send(`Message ${i}. ${'These are words enough to stand on more than one line of the chat. '.repeat((i % 4) + 1)}`)
}, 120_000)
afterAll(async () => { await f?.stop() })

type Frame = { left: number | null; chat: number; row: number; over: number; head: string }
/** Every drawn frame from here on: the column's left edge, the chat's width, the line he looks at, and a window that scrolled aside. */
const film = (p: Page, line: { id: string; share: number }) => p.evaluate(({ id, share }) => {
  const w = window as unknown as { film: Frame[]; on: boolean }
  w.film = []
  w.on = true
  // As the frame is drawn: a ResizeObserver still puts things right in it, and the one made last is told last.
  const read = () => {
    const row = document.querySelector(`.app > .chat #${id}`)?.getBoundingClientRect()
    w.film.push({ left: document.querySelector('.app > [data-column]')?.getBoundingClientRect().left ?? null, chat: document.querySelector('.app > .chat')!.clientWidth, row: row ? row.top + share * row.height : NaN, over: Math.round(document.querySelector('.app')!.getBoundingClientRect().left), head: ['.chat-header', '.chat-header [aria-label="Threads"]'].map((q) => Math.round(document.querySelector(`.app > .chat > ${q}`)!.getBoundingClientRect().right)).join() })
  }
  const step = () => {
    if (!w.on) return
    const drawn = new ResizeObserver(() => { drawn.disconnect(); read() })
    drawn.observe(document.documentElement)
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}, line)
const cut = (p: Page) => p.evaluate(() => { const w = window as unknown as { film: Frame[]; on: boolean }; w.on = false; return w.film })
/** The foot of the last message, or the line at the top of the view: a message and how far into it. */
const seen = (p: Page, up: boolean) => p.evaluate((up) => {
  const all = [...document.querySelectorAll<HTMLElement>('.app > .chat .messages .message')]
  if (!up) return { id: all.at(-1)!.id, share: 1 }
  const line = document.querySelector('.app > .chat > .chat-header')!.getBoundingClientRect().bottom + 1
  const at = all.find((m) => m.getBoundingClientRect().bottom > line)!, r = at.getBoundingClientRect()
  return { id: at.id, share: Math.max(0, (line - r.top) / r.height) }
}, up)

const opens = {
  Members: (p: Page) => p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click(),
  Search: (p: Page) => p.keyboard.press('Control+f'),
}
for (const [what, open] of Object.entries(opens))
  for (const up of [false, true])
    test.skipIf(!behaviour)(`${what} comes and goes ${what === 'Members' ? 'at once' : 'in one move'}, and the chat's words keep their place, ${up ? 'scrolled up' : 'at the end'}`, async () => {
      const p = await f.page('desktop', {}, { motion: true })
      try {
        await f.go(p, `#/c/${chat}`)
        await p.getByText(/^Message 39\./).waitFor()
        if (up) { await p.locator('.app > .chat .messages').hover(); await p.mouse.wheel(0, -900); await p.waitForTimeout(600) }
        const line = await seen(p, up), wide = await p.locator('.app > .chat').evaluate((el) => el.clientWidth)
        const way = async (act: () => Promise<unknown>, comes: boolean) => {
          await film(p, line)
          await act()
          await p.waitForTimeout(700)
          const frames = await cut(p), all = frames.map((x) => x.left).filter((x): x is number => x !== null)
          const steps = all.slice(1).map((x, i) => x - all[i]!)
          // (A busy computer draws WebKit's page some ten times a second.)
          expect(all.length).toBeGreaterThan(what === 'Search' ? 3 : comes ? 0 : -1)
          if (what === 'Members') expect(new Set(all).size, 'it stands in one place').toBeLessThanOrEqual(1)
          else expect(all.filter((x) => x > 1100 && x < 1420).length, 'it is seen on its way').toBeGreaterThan(1)
          expect(steps.every((s) => (comes ? s <= 0.5 : s >= -0.5)), 'one way only').toBe(true)
          expect(new Set(frames.map((x) => x.chat)).size, 'the chat is wrapped anew once').toBeLessThanOrEqual(2)
          expect(frames.every((x) => x.over === 0)).toBe(true)
          expect(new Set(frames.map((x) => x.head)).size, 'the header has its new place at once').toBeLessThanOrEqual(2)
          expect(Math.max(...frames.map((x) => Number(x.head.split(',')[0]))), 'the header ends at the window').toBeLessThanOrEqual(1440)
          if (process.env['COLUMN_SHOTS'] && !up) { await act(); await p.waitForTimeout(110); await p.screenshot({ path: `${process.env['COLUMN_SHOTS']}/${what}-${comes ? 'goes' : 'comes'}.png` }); await p.waitForTimeout(500); await act(); await p.waitForTimeout(500) }
          const rows = frames.map((x) => x.row)
          expect(Math.max(...rows) - Math.min(...rows), 'what he reads').toBeLessThanOrEqual(1)
        }
        await way(() => open(p), true)
        const column = p.locator('.app > [data-column]')
        expect(await column.count()).toBe(1)
        expect(await p.locator('.app > .chat').evaluate((el) => el.clientWidth)).toBeLessThan(wide)
        await way(() => (what === 'Members' ? open(p) : p.keyboard.press('Escape')), false)
        expect(await column.count()).toBe(0)
        expect(await p.locator('.app > .chat').evaluate((el) => el.clientWidth)).toBe(wide)
      } finally { await p.context().close() }
    }, 60_000)

test.skipIf(!behaviour)('closed while it still comes, and opened again while it still goes, a column goes on from where it is', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  // Its move so slow that it is met in the middle, and some frames of that are on the film.
  const midway = async (line: { id: string; share: number }) => {
    await p.waitForFunction(() => {
      const el = document.querySelector('.app > .search-panel'), run = el?.getAnimations()[0]
      if (run?.playbackRate === 1) run.playbackRate = 0.05
      const off = innerWidth - (el?.getBoundingClientRect().left ?? 0), wide = el?.clientWidth ?? 0
      return off > wide * 0.3 && off < wide * 0.7
    }, undefined, { polling: 'raf' })
    await film(p, line)
    await p.waitForFunction(() => (window as unknown as { film: Frame[] }).film.length > 2)
  }
  const edges = async () => (await cut(p)).map((x) => x.left).filter((x): x is number => x !== null)
  try {
    await f.go(p, `#/c/${chat}`)
    await p.getByText(/^Message 39\./).waitFor()
    const line = await seen(p, false)
    await opens.Search(p)
    await midway(line)
    await p.keyboard.press('Escape')
    await p.locator('.search-panel').waitFor({ state: 'detached' })
    const out = await edges()
    expect(out.every((x, i) => !i || x >= out[i - 1]! - 20), `out: ${out}`).toBe(true)
    await opens.Search(p)
    await expect.poll(() => p.locator('.search-panel').evaluate((el) => el.getAnimations().length)).toBe(0)
    const home = await p.locator('.search-panel').evaluate((el) => el.getBoundingClientRect().left)
    await p.keyboard.press('Escape')
    await midway(line)
    await opens.Search(p)
    await expect.poll(() => p.locator('.search-panel').evaluate((el) => el.getAnimations().length)).toBe(0)
    const back = await edges()
    expect(back.at(-1)).toBe(home)
    expect(back.every((x, i) => !i || x <= back[i - 1]! + 20), `in: ${back}`).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('opened again on a busy page while it still goes, a column comes from where he sees it', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  try {
    await f.go(p, `#/c/${chat}`)
    await p.getByText(/^Message 39\./).waitFor()
    await opens.Search(p)
    await p.locator('.search-panel').waitFor()
    await expect.poll(() => p.locator('.search-panel').evaluate((el) => el.getAnimations().length)).toBe(0)
    // It goes at a fifth of the speed. The page is busy until half of that is over, and hears of the key right after, before
    // it has drawn another frame.
    const at = p.evaluate(async () => {
      const column = () => document.querySelector<HTMLElement>('.app > .search-panel'), run = () => column()?.getAnimations()[0], frame = () => new Promise(requestAnimationFrame)
      while (!run()?.startTime) await frame()
      const goes = run()!, left = () => column()!.getBoundingClientRect().left
      goes.playbackRate = 0.2
      const began = Number(goes.startTime), whole = Number(goes.effect!.getComputedTiming().endTime) / goes.playbackRate, held = (time: number) => { goes.currentTime = time * goes.playbackRate; return left() }
      goes.pause()
      const [before, then] = [held(whole / 2 - 20), held(whole / 2 + 60)]
      goes.startTime = began
      await new Promise((done) => setTimeout(done, began + whole / 2 - 200 - performance.now()))
      while (performance.now() < began + whole / 2) { /* busy */ }
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))
      for (let i = 0; !run() || run() === goes; i++) await (i < 500 ? null : frame())
      const comes = run()!
      comes.pause()
      comes.currentTime = 0
      return { before, then, from: left() }
    })
    await p.keyboard.press('Escape')
    const { before, then, from } = await at
    expect(then - before, 'it was on its way').toBeGreaterThan(5)
    expect(from, `it was at ${before}, then at ${then}`).toBeGreaterThanOrEqual(before - 2)
    expect(from, `it was at ${before}, then at ${then}`).toBeLessThanOrEqual(then + 2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a column that goes out no longer counts as open: Search opens again at once', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  try {
    await f.go(p, `#/c/${chat}`)
    await opens.Search(p)
    const field = p.locator('.search-panel:not([data-leaves]) .search-page-field input')
    await expect.poll(() => field.evaluate((el) => el === document.activeElement)).toBe(true)
    await p.waitForTimeout(500)
    await p.keyboard.press('Escape')
    await p.locator('.search-panel[data-leaves]').waitFor({ state: 'attached' })
    await opens.Search(p)
    await expect.poll(() => field.evaluate((el) => el === document.activeElement)).toBe(true)
    expect(await p.locator('.search-panel').count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one column in the place of another stands there at once, and with less motion each does', async () => {
  for (const motion of [true, false] as const) {
    const p = await f.page('desktop', {}, motion ? { motion } : {})
    try {
      await f.go(p, `#/c/${chat}`)
      await opens.Members(p)
      await p.locator('.members-panel').waitFor()
      if (motion) await p.waitForTimeout(500)
      const left = await p.locator('.members-panel').evaluate((el) => [el.getAnimations().length, el.getBoundingClientRect().right])
      expect(left).toEqual([0, 1440])
      await opens.Search(p)
      await p.locator('.search-panel').waitFor()
      expect(await p.locator('.search-panel').evaluate((el) => el.getAnimations().length)).toBe(0)
      expect(await p.locator('.app > [data-column]').count()).toBe(1)
    } finally { await p.context().close() }
  }
}, 60_000)
