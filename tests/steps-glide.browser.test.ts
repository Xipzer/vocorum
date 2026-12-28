// What a working agent adds at the end of a chat carries it up as a new message does, once:
// its next step, several, a tool as it runs, each line of a thought, the run as it folds (web/src/Chat.tsx goes,
// web/src/follow.ts rise).
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The list's own glides are counted, and held at their start until they are let go: each starts with its newest row.
const HELD = `(() => {
  const animate = Element.prototype.animate
  Object.assign(window, { glides: 0, moves: [], hold: true })
  Element.prototype.animate = function (frames, clock) {
    const run = animate.call(this, frames, clock)
    if (this.closest('.chat-history') && Array.isArray(frames) && frames[0].translate) {
      if (!this.nextElementSibling) window.glides++
      if (window.hold) { run.pause(); window.moves.push(run) }
    }
    return run
  }
})()`
type Held = { glides: number; moves: Animation[]; hold: boolean }
const glides = (p: Page) => p.evaluate(() => (window as unknown as Held).glides)
const hold = (p: Page, on: boolean) => p.evaluate((on) => { (window as unknown as Held).hold = on }, on)
/** Where a row above stands, with the glide under way that far into its time, and how far the list is from its end. */
const stands = (p: Page, id: string, part?: number) => p.evaluate(async ([id, part]) => {
  if (part !== null) for (const m of (window as unknown as Held).moves) if (m.playState === 'paused') m.currentTime = Number(m.effect!.getComputedTiming().duration) * Number(part)
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const list = document.querySelector<HTMLElement>('.app > .chat .chat-history')!
  return { row: document.getElementById(`m-${id}`)!.getBoundingClientRect().top, short: list.scrollHeight - list.clientHeight - list.scrollTop }
}, [id, part ?? null] as const)
const finish = async (p: Page) => {
  await p.evaluate(() => { for (const m of (window as unknown as Held).moves) if (m.playState === 'paused') m.finish() })
  await p.waitForTimeout(100)
}
const post = async (thread: ThreadChannel, lines: string[]) => { await Promise.all(lines.map((line) => thread.send(`-# ┣ ${line}`))) }
const LONG = `shell _${'Compare the notes of the last release with those of the one before it, word by word. '.repeat(3).trim()}_`

/** A chat whose agent works and has told one step, open at its end. */
const work = async (name: string, size: 'phone' | 'desktop', storage: Record<string, string> = {}) => {
  const thread = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  for (let i = 0; i < 30; i++) await thread.send(`Row ${i}`)
  const above = await thread.send('I start with the notes.')
  await thread.sendTyping()
  await post(thread, ['read _docs/notes.md_'])
  const p = await f.page(size, storage, { touch: size === 'phone' })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.addInitScript(HELD)
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.steps-live').getByText('docs/notes.md').waitFor()
  await p.waitForTimeout(1300)
  expect(await glides(p)).toBe(0)
  return { p, thread, id: above.id }
}

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`each step that makes the chat taller or shorter carries it there in one glide, and several at once in one, on a ${size}`, async () => {
    const { p, thread, id } = await work(`One by one ${size}`, size)
    const live = (text: string) => p.locator('.steps-live').getByText(text).first().waitFor({ state: 'attached' })
    try {
      // The second puts the first under a line of its own, the third takes several lines, the fourth one again.
      for (const [step, seen, way] of [['shell _Find the moved file_', 'Find the moved file', -1], [LONG, 'Compare the notes', -1], ['read _README.md_', 'README.md', 1]] as const) {
        const was = await stands(p, id), count = await glides(p)
        await thread.sendTyping()
        await post(thread, [step])
        await live(seen)
        await expect.poll(() => glides(p), { message: seen }).toBe(count + 1)
        expect(Math.abs((await stands(p, id, 0)).row - was.row), seen).toBeLessThanOrEqual(1)
        const half = await stands(p, id, 0.5)
        expect(half.short).toBeLessThanOrEqual(1)
        await finish(p)
        const now = await stands(p, id)
        expect((now.row - was.row) * way, seen).toBeGreaterThan(10)
        expect((half.row - was.row) * way, seen).toBeGreaterThan(4)
        expect((now.row - half.row) * way, seen).toBeGreaterThan(4)
        expect(await glides(p)).toBe(count + 1)
      }
      // Held at its start by each that comes, the chat stands where it stood; then it goes all the way.
      const was = await stands(p, id)
      await thread.sendTyping()
      await post(thread, ['edit _docs/notes.md_', 'read _docs/old.md_', LONG])
      await expect.poll(() => p.locator('.steps').last().innerText()).toMatch(/6 steps/)
      const start = await stands(p, id, 0)
      expect(Math.abs(start.row - was.row)).toBeLessThanOrEqual(2)
      await finish(p)
      expect((await stands(p, id)).short).toBeLessThanOrEqual(1)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`a tool as it runs, each line of a thought and the end of the run glide once each, on a ${size}`, async () => {
    const { p, thread, id } = await work(`As it runs ${size}`, size, { 'vocorum.steps.reasoning': '1' })
    let seq = 0, held = ''
    const put = async (body: object) => expect((await fetch(`${f.hub.localUrl}/hub/live/${thread.id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq: ++seq, run: 'run-1', ...body }) })).status).toBe(200)
    const reason = async (text: string) => {
      await put({ reasoning: { block: 'b1', offset: held.length, text: text.slice(held.length) }, tools: [] })
      held = text
    }
    /** What `change` does to the chat: one glide from where it stood, `way` up (-1) or down (1). */
    const once = async (what: string, change: () => Promise<unknown>, way: -1 | 1) => {
      const was = await stands(p, id), count = await glides(p)
      await change()
      await expect.poll(() => glides(p), { message: what }).toBe(count + 1)
      expect(Math.abs((await stands(p, id, 0)).row - was.row), what).toBeLessThanOrEqual(1)
      await finish(p)
      expect(((await stands(p, id)).row - was.row) * way, what).toBeGreaterThan(10)
      expect(await glides(p), what).toBe(count + 1)
    }
    try {
      const tool = { id: 't1', name: 'shell', title: 'Count the entries', status: 'running' }
      await thread.sendTyping()
      await once('a tool starts', () => put({ reasoning: null, tools: [tool] }), -1)
      await once('a tool ends', () => put({ reasoning: null, tools: [] }), 1)
      await thread.sendTyping()
      await thread.send('-# thinking · 2s · Which of them moved')
      await p.locator('.steps-live .step-thought.live').waitFor()
      await expect.poll(async () => { await finish(p); return p.evaluate(() => (window as unknown as Held).moves.every((m) => m.playState !== 'paused')) }).toBe(true)
      await once('its words come', () => reason('The entries are in order.'), -1)
      // Line by line, from where it is by then: the chat only ever goes up.
      const count = await glides(p), box = p.locator('.steps-live .step-reasoning.live')
      await hold(p, false)
      const low = (await stands(p, id)).row, small = await box.evaluate((el) => (el as HTMLElement).offsetHeight)
      await p.evaluate((id) => {
        const rows: number[] = []
        Object.assign(window, { rows })
        // As the frame was drawn: in it the list is put at its end first, and only then sent on its way there.
        const go = () => setTimeout(() => { rows.push(document.getElementById(`m-${id}`)!.getBoundingClientRect().top); requestAnimationFrame(go) })
        requestAnimationFrame(go)
      }, id)
      for (let i = 1; i <= 5; i++) {
        await reason(`The entries are in order.${'\n\nThe next one is where it was.'.repeat(i)}`)
        await p.waitForTimeout(i % 2 ? 90 : 320)
      }
      await expect.poll(() => box.evaluate((el) => (el as HTMLElement).offsetHeight)).toBeGreaterThan(small + 40)
      await p.waitForTimeout(400)
      const lines = await glides(p)
      expect(lines).toBeGreaterThan(count)
      expect(lines).toBeLessThanOrEqual(count + 5)
      const rows = await p.evaluate(() => (window as unknown as { rows: number[] }).rows)
      expect(rows.at(-1)!).toBeLessThan(low - 40)
      for (const [i, row] of rows.entries()) if (i) expect(row).toBeLessThanOrEqual(rows[i - 1]! + 1)
      await hold(p, true)
      // The run is over: its steps fold into their line, its words stand under it.
      const was = await stands(p, id)
      await thread.send('Every entry is where it was.\n-# *kimaki ⋅ main ⋅ 12s ⋅ 9% ⋅ claude-opus-5-5*')
      await p.locator('.steps-live').waitFor({ state: 'detached' })
      await expect.poll(() => glides(p)).toBeGreaterThan(lines)
      expect(Math.abs((await stands(p, id, 0)).row - was.row)).toBeLessThanOrEqual(1)
      await finish(p)
      expect((await stands(p, id)).short).toBeLessThanOrEqual(1)
      expect(await glides(p)).toBe(lines + 1)
    } finally { await p.context().close() }
  }, 60_000)
}
