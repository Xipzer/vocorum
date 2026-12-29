// What is folded to its first lines in a chat (a message from another agent, short or long, a long code block) opens and closes on the
// way, as an agent's steps do (web/src/unfold.ts refold): it threw the whole chat up in one frame, by all it had gained.
// Opened at the end of a chat it is read from its start, also where it is taller than there is room for.
import type { MessageCreateOptions } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const relay = (lines: number) => ['-# » **Harbour office:** The soundings are in, sheet by sheet.', ...Array.from({ length: lines - 1 }, (_, i) => `-# Mark ${i + 1}: the lead touched sand at ${i + 3} fathoms.`)].join('\n')
const code = (lines: number) => `\`\`\`txt\n${Array.from({ length: lines }, (_, i) => `mark ${i} ${i + 3} fathoms`).join('\n')}\n\`\`\``
const KINDS = {
  relay: { press: '.relay-toggle', words: '.relay-text', body: relay },
  code: { press: '.codeblock-fold', words: '.codeblock > div', body: code },
  agent: { press: '.agent-words-fold', words: '.agent-words-text', body: (lines: number) => `-# » **CLI:** <@${f.hub.options.config.ownerUserId}> The tide tables are drawn.\n${Array.from({ length: lines }, (_, i) => `\nSheet ${i} lies in the drawer under the window.`).join('')}\n-# from demo · thread ${f.demo.thread.id}` },
}
// Pressed at its foot, below what he has read of it.
const atFoot = (name: string) => name !== 'relay'
const talk = async (name: string, body: string | MessageCreateOptions, after: number) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  for (let i = 0; i < 14; i++) await thread.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i} and the wind had gone round to the west.`)
  await thread.send(body)
  for (let i = 0; i < after; i++) await thread.send(`The chart is drawn, sheet ${i}.\n\nIt lies in the drawer under the window.`)
  return thread
}
/** `top`: of its first words; `box`: of what holds them. */
type Place = { top: number; box: number; foot: number; press: number; above: number; next: number | null; end: number; height: number; moving: number }
/** Presses, and holds the motion: where everything is seen, at each of `at` ms, and once it is over. */
const press = (p: Page, sel: { press: string; words: string }, at: number[]) => p.evaluate(async ({ sel, at }) => {
  const pane = document.querySelector<HTMLElement>('.chat-history')!, button = pane.querySelector<HTMLElement>(sel.press)!, row = button.closest('.message')!
  const y = (n: number) => n - pane.getBoundingClientRect().top, top = (e: Element) => y(e.getBoundingClientRect().top)
  // Not of the element they are in, which can have room for the marks over their letters.
  const said = (e: Element) => {
    const range = document.createRange(), texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      range.selectNodeContents(text)
      const [first] = range.getClientRects()
      if (first) return y(first.top)
    }
    return NaN
  }
  const ours = () => pane.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation))
  const place = () => {
    // Closing, what is seen of it is its picture. It is cut at its own foot, and what it says is in there.
    const words = pane.querySelector<HTMLElement>(`${sel.words}[data-gone]`) ?? pane.querySelector<HTMLElement>(sel.words)!
    const next = row.nextElementSibling?.matches('.message') ? row.nextElementSibling : null
    return { top: said(words), box: top(words), foot: y(words.getBoundingClientRect().bottom), press: top(button), above: top(row.previousElementSibling!), next: next && top(next), end: pane.scrollHeight - pane.clientHeight - pane.scrollTop, height: pane.scrollHeight, moving: ours().length }
  }
  const before = place()
  button.click()
  const runs = ours()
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
  return { before, way, after: place(), left: pane.querySelectorAll('[data-gone]').length }
}, { sel: { press: sel.press, words: sel.words }, at }) as Promise<{ before: Place; way: Place[]; after: Place; left: number }>
/** Scrolls to where what is pressed stands in the middle. */
const toMiddle = async (p: Page, press: string) => {
  await p.evaluate((s) => { const pane = document.querySelector('.chat-history')!, b = pane.querySelector(s)!; pane.scrollTop += b.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 2 }, press)
  await p.waitForTimeout(400)
}
const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} and ${b}`).toBeLessThanOrEqual(1.5)
const open = async (id: string, size: 'phone' | 'desktop', motion?: 'reduced') => {
  const p = await f.page(size, {}, { touch: size === 'phone', ...(motion && { motion }) })
  await f.go(p, `#/c/${id}`)
  await p.locator('.chat-history .message').last().waitFor({ state: 'attached' })
  await p.waitForTimeout(700)
  return p
}

for (const size of ['desktop', 'phone'] as const) for (const [name, kind] of Object.entries(KINDS)) for (const where of ['at the end', 'further up'] as const)
  test.skipIf(!behaviour)(`${name} opens and closes on the way, ${size}, ${where}`, async () => {
    const thread = await talk(`Refold ${name} ${size} ${where}`, kind.body(name === 'code' ? 32 : 9), where === 'at the end' ? 1 : 14)
    const p = await open(thread.id, size)
    try {
      if (where === 'further up') await toMiddle(p, kind.press)
      for (const way of ['opens', 'closes'] as const) {
        const seen = await press(p, kind, [0, 60, 199.9]), [first, mid, last] = seen.way as [Place, Place, Place]
        expect(first.moving, `${way}: on the way`).toBeGreaterThan(1)
        expect([seen.after.moving, seen.left], `${way}: over`).toEqual([0, 0])
        // It starts where all of it stood, ends where it stands, and nothing lies over anything on the way.
        for (const k of ['top', 'foot', 'press', 'above', 'next'] as const) {
          if (seen.before[k] === null) continue
          near(first[k]!, seen.before[k]!, `${way}, ${k} at the start`)
          near(last[k]!, seen.after[k]!, `${way}, ${k} at the end`)
        }
        for (const s of seen.way) {
          if (s.next !== null) near(s.next - s.foot, seen.before.next! - seen.before.foot, `${way}: what stands below goes with its foot`)
          near(s.top - s.above, seen.before.top - seen.before.above, `${way}: what stands above goes with its top`)
        }
        const full = Math.abs(seen.after.foot - seen.after.top - seen.before.foot + seen.before.top), so = Math.abs(mid.foot - mid.top - seen.before.foot + seen.before.top)
        expect(full).toBeGreaterThan(60)
        expect(so, `${way}: half way`).toBeGreaterThan(full * 0.2)
        expect(so, `${way}: half way`).toBeLessThan(full * 0.98)
        // The list has its new height at once and is no longer for what goes.
        for (const s of seen.way) near(s.height, seen.after.height, `${way}: the list's height`)
        const pressed = atFoot(name) && way === 'closes' ? 'press' : 'top'
        if (where === 'at the end') near(seen.after.end, 0, `${way}: still at the end`)
        else near(seen.after[pressed], seen.before[pressed], `${way}: what he pressed stays`)
      }
    } finally { await p.context().close() }
  }, 60_000)

for (const size of ['desktop', 'phone'] as const) for (const [name, kind] of Object.entries(KINDS)) for (const motion of [undefined, 'reduced'] as const)
  test.skipIf(!behaviour)(`${name} taller than the screen, opened at the end of a chat, is read from its start, ${size}${motion ? ', motion reduced' : ''}`, async () => {
    const thread = await talk(`Refold long ${name} ${size} ${motion}`, kind.body(name === 'code' ? 90 : 60), 1)
    const p = await open(thread.id, size, motion)
    try {
      const { before, way, after } = await press(p, kind, [0])
      expect(way[0]!.moving > 0, 'on the way').toBe(!motion)
      if (!motion) for (const k of ['top', 'press', 'above'] as const) near(way[0]![k], before[k], `${k} at the start`)
      // A message begins at the top of the view; code goes on from what he had read of it.
      if (name !== 'code') near(after.box, 8, 'its start')
      else near(after.box + before.foot - before.box - 36, Math.min(8, before.foot - 36), 'its next lines')
      expect(after.end, 'and the rest is further down').toBeGreaterThan(60)
      // It stays there: he is reading.
      await p.waitForTimeout(500)
      near((await press(p, { ...kind, press: '.chat-history .message' }, [])).after.top, after.top, 'and stays')
      // Closed again he is where he was, at the end: by the button at its foot, which he has come to.
      if (atFoot(name)) { await p.evaluate(() => { const pane = document.querySelector('.chat-history')!; pane.scrollTop = pane.scrollHeight }); await p.waitForTimeout(300) }
      const shut = await press(p, kind, [])
      near(shut.after.end, 0, 'the end again')
    } finally { await p.context().close() }
  }, 60_000)

// A text file lies in a card that has its new height at once, so nothing is seen on the way. It closed from its start on, and what he had
// pressed went out from under his finger by all the file had been taller.
const FILES = {
  'soundings.txt': Array.from({ length: 90 }, (_, i) => `mark ${i} ${i + 3} fathoms`).join('\n'),
  'sheets.md': Array.from({ length: 40 }, (_, i) => `The chart of sheet ${i} lies in the drawer under the window.`).join('\n\n'),
}
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a text file opens from its start and closes at its foot, where he presses it, ${size}`, async () => {
  for (const [name, words] of Object.entries(FILES)) {
    const thread = await talk(`Refold ${name} ${size}`, { content: 'The soundings.', files: [{ attachment: Buffer.from(words), name }] }, 14)
    const p = await open(thread.id, size), toggle = p.locator('.text-file-toggle'), top = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().top)
    try {
      for (const way of ['opens', 'closes'] as const) {
        await toMiddle(p, '.text-file-toggle')
        const pressed = way === 'opens' ? p.locator('.text-file-body') : toggle, stood = await top(pressed), tall = (await p.locator('.text-file').boundingBox())!.height
        await (size === 'phone' ? toggle.tap() : toggle.click())
        await p.waitForTimeout(500)
        expect(Math.abs((await p.locator('.text-file').boundingBox())!.height - tall), `${name} ${way}`).toBeGreaterThan(200)
        near(await top(pressed), stood, `${name} ${way}: what he pressed stays`)
      }
    } finally { await p.context().close() }
  }
}, 60_000)

// The toolbar comes last in its row and hangs from its top. Past what stood under the edge of the view it was not looked for, was
// taken for new as that came into view, and sprang down by all the words had lost.
test.skipIf(!behaviour)('what hangs from the top of a message stays there as its words fold, also with its foot out of view', async () => {
  const thread = await talk('Refold under the edge', relay(9), 14), p = await open(thread.id, 'desktop')
  try {
    const toggle = p.locator('.relay-toggle').first()
    await toggle.evaluate((b) => { const pane = b.closest('.chat-history')!; pane.scrollTop += b.getBoundingClientRect().top - pane.getBoundingClientRect().bottom + 60 })
    await p.waitForTimeout(400)
    await toggle.click()
    await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('true')
    await p.waitForTimeout(500)
    const { foot, stood, first } = await toggle.evaluate((b) => {
      const pane = b.closest<HTMLElement>('.chat-history')!, row = b.closest('.message')!, tops = () => ['.message-actions', '.relay-toggle'].map((of) => row.querySelector(of)?.getBoundingClientRect().top)
      const was = { foot: row.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom, stood: tops() }
      ;(b as HTMLElement).click()
      for (const run of pane.getAnimations({ subtree: true })) if (!(run instanceof CSSTransition)) { run.pause(); run.currentTime = 0 }
      return { ...was, first: tops() }
    })
    expect(foot, 'its foot is out of view').toBeGreaterThan(20)
    expect(stood[0], 'the toolbar is there').toBeGreaterThan(0)
    expect(first).toEqual(stood)
  } finally { await p.context().close() }
}, 60_000)

// "Show less" beside the title, from the middle of a long one: what he reads stays where it is, in every frame.
test.skipIf(!behaviour)('folded from the middle by the button beside the title, what stands below does not move', async () => {
  for (const [name, body] of [['relay', relay(60)], ['steps', null]] as const) {
    const thread = await talk(`Refold middle ${name}`, body ?? '-# ┣ shell _Sound the harbour_', body ? 14 : 0)
    if (!body) {
      for (let i = 0; i < 60; i++) await thread.send(`-# ┣ shell _Sound the harbour at mark ${i}_`)
      for (let i = 0; i < 14; i++) await thread.send(`The chart is drawn, sheet ${i}.\n\nIt lies in the drawer under the window.`)
    }
    const p = await open(thread.id, 'desktop')
    try {
      const sel = body ? '.relay-toggle' : 'button.steps'
      await p.evaluate((s) => { const pane = document.querySelector('.chat-history')!, b = pane.querySelector(s)!; pane.scrollTop += b.getBoundingClientRect().top - pane.getBoundingClientRect().top - 100 }, sel)
      await p.waitForTimeout(400)
      await p.locator(sel).first().click()
      await p.waitForTimeout(500)
      const tops = await p.evaluate(async (s) => {
        const pane = document.querySelector<HTMLElement>('.chat-history')!, next = pane.querySelector(s)!.closest('.message')!.nextElementSibling!
        pane.scrollTop += next.getBoundingClientRect().top - pane.getBoundingClientRect().top - 300
        await new Promise((d) => setTimeout(d, 400))
        const top = () => Math.round(next.getBoundingClientRect().top - pane.getBoundingClientRect().top), out = [top()]
        document.querySelector<HTMLElement>('.collapse-here')!.click()
        for (let t = performance.now(); performance.now() - t < 400;) { out.push(top()); await new Promise(requestAnimationFrame) }
        return out
      }, sel)
      expect(Math.max(...tops) - Math.min(...tops), `${name}: ${tops}`).toBeLessThanOrEqual(2)
    } finally { await p.context().close() }
  }
}, 90_000)
