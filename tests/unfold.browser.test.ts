// What a line opens in a chat (steps, a thought, a transcript) comes out from under it and goes back under it
// (web/src/unfold.ts): at the start of the way everything stands where it stood, at its end where it stands without
// motion, and on the way nothing lies over anything else. The list has its new height at once.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const step = (i: number) => `-# ┣ shell _Sound the harbour at mark ${i}_`
const talk = async (name: string, after: number) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  for (let i = 0; i < 14; i++) await thread.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i} and the wind had gone round to the west.`)
  for (let i = 0; i < 9; i++) await thread.send(step(i))
  for (let i = 0; i <= after; i++) await thread.send(`The chart is drawn, sheet ${i}.\n\nIt lies in the drawer under the window.`)
  return thread
}
type Place = { line: number; next: number; above: number; foot: number; scroll: number; height: number; moving: number; words: number | null; cut: number | null; lit: number | null }
/** Presses the steps' line and holds the motion: where everything is, at each of `at` ms, and once it is over. */
const press = (p: Page, at: number[]) => p.evaluate(async (at) => {
  const pane = document.querySelector<HTMLElement>('.chat-history')!, line = pane.querySelector<HTMLElement>('button.steps')!, row = line.closest('.message')!
  const top = (e: Element) => e.getBoundingClientRect().top - pane.getBoundingClientRect().top
  const place = () => {
    const fold = pane.querySelector<HTMLElement>('.unfolds'), next = row.nextElementSibling!
    return {
      line: top(line), next: top(next), above: top(row.previousElementSibling!), foot: pane.scrollHeight - pane.clientHeight - pane.scrollTop, scroll: pane.scrollTop, height: pane.scrollHeight,
      moving: pane.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation)).length,
      lit: (row as HTMLElement).offsetHeight - parseFloat(getComputedStyle(row).backgroundSize.split(' ')[1] ?? 'NaN'),
      words: fold && top(fold.firstElementChild!) - line.getBoundingClientRect().bottom + pane.getBoundingClientRect().top, cut: fold && fold.getBoundingClientRect().bottom - next.getBoundingClientRect().top,
    }
  }
  const before = place()
  line.click()
  const runs = pane.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation))
  for (const r of runs) r.pause()
  const way = []
  for (const t of at) {
    for (const r of runs) r.currentTime = t
    await new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))
    way.push(place())
  }
  for (const r of runs) r.play()
  await Promise.allSettled(runs.map((r) => r.finished))
  await new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))
  return { before, way, after: place() }
}, at) as Promise<{ before: Place; way: Place[]; after: Place }>
const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} and ${b}`).toBeLessThanOrEqual(1.5)

for (const [kind, touch] of [['desktop', false], ['phone', true]] as const) for (const where of ['at the end', 'further up'] as const) test.skipIf(!behaviour)(`steps open and close on the way, ${kind}, ${where}`, async () => {
  const thread = await talk(`Harbour ${kind} ${where}`, where === 'at the end' ? 0 : 14)
  const p = await f.page(kind, {}, { touch })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('button.steps').waitFor({ state: 'attached' })
    await p.waitForTimeout(600)
    if (where === 'further up') {
      await p.evaluate(() => { const pane = document.querySelector('.chat-history')!, line = pane.querySelector('button.steps')!; pane.scrollTop += line.getBoundingClientRect().top - pane.getBoundingClientRect().top - 200 })
      await p.waitForTimeout(400)
    }
    if (!touch) await p.locator('button.steps').hover()
    for (const way of ['open', 'close'] as const) {
      const seen = await press(p, [0, 60, 199.9])
      const [first, mid, last] = seen.way as [Place, Place, Place]
      expect(mid.moving, way).toBeGreaterThan(2)
      expect(seen.after.moving).toBe(0)
      // It starts where all of it stood and ends where it stands, with no jump at either end.
      for (const k of ['line', 'next', 'above'] as const) {
        near(first[k], seen.before[k], `${way} ${k} at the start`)
        near(last[k], seen.after[k], `${way} ${k} at the end`)
      }
      // One side of it moves; the words go with their line and are cut where the next message is.
      const moved = Math.abs(seen.after.next - seen.after.line - (seen.before.next - seen.before.line))
      expect(moved).toBeGreaterThan(100)
      near(Math.abs(mid.line - first.line) + Math.abs(mid.next - first.next), Math.abs(mid.next - mid.line - (first.next - first.line)), `${way} one side`)
      for (const at of [first, mid]) { near(at.words!, 0, `${way} words under their line`); expect(at.cut!).toBeLessThanOrEqual(1) }
      // The row under the pointer is lit as far as it has come.
      if (way === 'open' && !touch) near(first.lit!, moved, 'the light at the start')
      // The list is as tall as it will be from the first frame on.
      if (way === 'open') expect(first.height).toBe(seen.after.height)
      if (where === 'at the end') for (const at of [first, mid, seen.after]) near(at.foot, 0, `${way} the end`)
      else { near(seen.after.line, seen.before.line, `${way}: the line he pressed stays`); near(mid.line, seen.before.line, `${way}: also on the way`) }
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('pressed again half way it turns round where it is; a message that lands meanwhile keeps him at the end', async () => {
  const thread = await talk('Harbour twice', 0)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('button.steps').waitFor({ state: 'attached' })
    await p.waitForTimeout(600)
    const turned = await p.evaluate(async () => {
      const pane = document.querySelector<HTMLElement>('.chat-history')!, line = pane.querySelector<HTMLElement>('button.steps')!
      const runs = () => pane.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation))
      const hold = (t: number) => { for (const r of runs()) { r.pause(); r.currentTime = t } }
      line.click(); hold(60)
      const half = line.getBoundingClientRect().top
      line.click(); hold(0)
      const back = line.getBoundingClientRect().top, folds = pane.querySelectorAll('.unfolds').length
      for (const r of runs()) r.play()
      return { half, back, folds }
    })
    near(turned.half, turned.back, 'the line')
    expect(turned.folds).toBe(1)
    await expect.poll(() => p.locator('.unfolds').count()).toBe(0)
    await p.locator('button.steps').click()
    const last = await thread.send('A sail in the west.')
    await p.locator(`#m-${last.id}`).waitFor()
    await expect.poll(() => p.evaluate(() => { const e = document.querySelector('.chat-history')!; return Math.round(e.scrollHeight - e.clientHeight - e.scrollTop) })).toBe(0)
    expect(await p.locator('.unfolds').count()).toBe(1)
    await expect.poll(() => p.evaluate(() => document.querySelector('.chat-history')!.getAnimations({ subtree: true }).length)).toBe(0)
    await p.emulateMedia({ reducedMotion: 'reduce' })
    // WebKit tells the page of it with its next frame.
    await p.locator('html[data-motion=reduce]').waitFor()
    const still = await press(p, [0])
    expect(still.way[0]!.moving).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// While the agent works its newest step stands under the line of the others. It was drawn a second time in the opened
// list, and the one under the line went: it changed its place in one frame (40 px).
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a working agent's newest step is one row, open or folded: the others come out above it, ${size}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Harbour at work ${size}` })
  for (let i = 0; i < 14; i++) await thread.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i} and the wind had gone round to the west.`)
  await thread.sendTyping()
  for (let i = 0; i < 4; i++) await thread.send(step(i))
  const p = await f.page(size, {}, { touch: size === 'phone' })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const newest = p.locator('.step-line:visible').last(), head = p.locator('button.steps')
    await newest.getByText('mark 3').waitFor()
    await head.waitFor()
    await p.waitForTimeout(600)
    const seen = () => p.evaluate(() => {
      const pane = document.querySelector('.chat-history')!.getBoundingClientRect().top
      const rows = [...document.querySelectorAll<HTMLElement>('.steps-list:not([data-gone] *) .step-line, .steps-live .step-line')].map((e) => ({ text: e.innerText.trim(), top: e.getBoundingClientRect().top - pane }))
      return { rows, line: document.querySelector('button.steps b')!.textContent }
    })
    const hold = (t: number) => p.evaluate(async (t) => {
      const w = window as unknown as { runs?: Animation[] }
      w.runs ??= document.querySelector('.chat-history')!.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation))
      for (const r of w.runs) { r.pause(); r.currentTime = t }
      await new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))
      return w.runs.length
    }, t)
    const go = () => p.evaluate(async () => {
      const w = window as unknown as { runs?: Animation[] }
      for (const r of w.runs ?? []) r.play()
      delete w.runs
      await new Promise((d) => setTimeout(d, 400))
    })
    const was = await seen()
    expect(was.rows.length).toBe(1)
    for (const way of ['open', 'folded'] as const) {
      // Held in the same breath as the press: on a busy machine the move was over before it was asked for.
      await head.evaluate((el: HTMLElement) => {
        el.click()
        const runs = el.closest('.chat-history')!.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation))
        for (const r of runs) r.pause()
        ;(window as unknown as { runs?: Animation[] }).runs = runs
      })
      expect(await hold(0), way).toBeGreaterThan(1)
      for (const t of [0, 60, 199.9]) {
        await hold(t)
        const now = await seen()
        // A list has 2 px more under it than one row.
        expect(Math.abs(now.rows.at(-1)!.top - was.rows[0]!.top), `${way}, ${t} ms: the newest step`).toBeLessThanOrEqual(2.1)
        expect(now.rows.filter((r) => r.text.includes('mark 3')).length, 'one row').toBe(1)
        expect(now.line).toBe(was.line)
      }
      await go()
      const { rows } = await seen()
      expect(rows.length).toBe(way === 'open' ? 4 : 1)
      expect(Math.abs(rows.at(-1)!.top - was.rows[0]!.top), `${way}: the newest step`).toBeLessThanOrEqual(2.1)
      const gaps = rows.slice(1).map((r, i) => r.top - rows[i]!.top)
      for (const gap of gaps) near(gap, gaps[0]!, 'the rows stand evenly')
    }
    // Open, the next one goes in under it in the same step of the list.
    await head.evaluate((el: HTMLElement) => el.click())
    await go()
    await thread.sendTyping()
    await thread.send(step(4))
    await p.locator('.steps-live').getByText('mark 4').waitFor()
    await p.waitForTimeout(700)
    const { rows } = await seen(), gaps = rows.slice(1).map((r, i) => r.top - rows[i]!.top)
    expect(rows.map((r) => /mark \d/.exec(r.text)?.[0])).toEqual([0, 1, 2, 3, 4].map((i) => `mark ${i}`))
    for (const gap of gaps) near(gap, gaps[0]!, 'the rows stand evenly')
  } finally { await p.context().close() }
}, 60_000)
