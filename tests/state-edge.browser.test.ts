// A card's state is its left edge (item 113, web/src/card-edges.css): any element with
// data-edge="<state>" gets Discord's accent bar, its colour from one map of theme tokens. Here: a job
// card in each state, as the chat draws it, and Board typed blocks, as the Board draws them. The bar
// is a 4px bar inside the card's outline (its top to its bottom, the outline showing round it) in its state's
// colour, and a stalled job card has no amber outline any more. FOLD_SHOTS takes stills: job cards,
// a Board and a notice, desktop and the phone app, Vocorum and Dark.

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { parseBlock, type Block } from '../src/board-blocks.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

const TOKEN: Record<string, string> = { info: '--accent', running: '--accent', waiting: '--warn', stale: '--warn', done: '--ok', failed: '--danger', idle: '--line-raised' }
const JOBS = { running: 'stale-run', stalled: 'stale-stalled', done: 'stale-done', failed: 'stale-failed' } as const
type JobState = keyof typeof JOBS

let f: Fold
let standard: string
const bars = {} as Record<JobState, string>
const put = (id: string, body: Record<string, unknown>) =>
  fetch(`${f.origin}/hub/jobs/${f.demo.thread.id}/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  standard = (await f.demo.thread.send('<callout accent="#f59e0b">\nRelease notes\n</callout>')).id
  const label = { running: 'Outage-safe sync comparison', stalled: 'Final sync comparison', done: 'Kimaki upstream comparison', failed: 'Video fix release comparison' }
  for (const state of Object.keys(JOBS) as JobState[]) {
    bars[state] = (await f.demo.thread.send(`**${label[state]}** · 135 of 270 files · 50%`)).id
    expect(await put(JOBS[state], { label: label[state], value: state === 'done' ? 270 : 135, max: 270, unit: 'files', detail: 'pinned', message_id: bars[state], state: 'running' })).toBe(200)
  }
  await put(JOBS.stalled, { state: 'stalled' })
  await put(JOBS.done, { state: 'done' })
  await put(JOBS.failed, { state: 'failed', error: 'exit 143' })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PHONE = { width: 440, height: 956 }
const open = async (size: 'desktop' | 'phone', theme: 'vocorum' | 'dark' = 'vocorum') => {
  const p = size === 'desktop' ? await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {}) : await f.page(PHONE, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
const card = (p: Page, state: JobState) => p.locator(`#m-${bars[state]} .job-card`)

/** A theme token as the browser paints it (rgb()). */
const token = (p: Page, name: string) =>
  p.evaluate((name) => {
    const probe = document.createElement('i')
    probe.style.color = `var(${name})`
    document.body.append(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
  }, name)
/** The bar's colour and its box against the card's, from the computed style of its ::before. */
// The bar is a layer the size of the card's outline, with its radius, coloured for its first 4px
// (card-edges.css): its colour is read from the gradient, its width from the gradient's stop.
const edge = (el: Locator) =>
  el.evaluate((card) => {
    const s = getComputedStyle(card), b = getComputedStyle(card, '::before'), r = card.getBoundingClientRect()
    const left = r.left + parseFloat(s.borderLeftWidth) + parseFloat(b.left)
    const top = r.top + parseFloat(s.borderTopWidth) + parseFloat(b.top)
    const bottom = r.bottom - parseFloat(s.borderBottomWidth) - parseFloat(b.bottom)
    const stops = /linear-gradient\(to right, (rgba?\([^)]*\)) (\d+(?:\.\d+)?)px/.exec(b.backgroundImage)
    return { content: b.content, colour: stops?.[1] ?? b.backgroundColor, at: [left - r.left, top - r.top, bottom - r.bottom].map((d) => Math.round(d * 100) / 100 || 0), width: stops ? Number(stops[2]) : parseFloat(b.width), outline: s.borderTopColor, radius: b.borderTopLeftRadius === s.borderTopLeftRadius }
  })
/** What is painted just outside the card's rounded top-left and bottom-left corners: never the edge (item 124). */
async function corners(el: Locator) {
  const pad = 6
  const box = (await el.boundingBox())!
  const shot = await el.page().screenshot({ clip: { x: box.x - pad, y: box.y - pad, width: box.width + 2 * pad, height: box.height + 2 * pad }, animations: 'disabled' })
  const { data, info } = await sharp(shot).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const dpr = info.width / (box.width + 2 * pad)
  const at = (x: number, y: number) => { const i = (Math.floor(y * dpr) * info.width + Math.floor(x * dpr)) * 3; return `rgb(${data[i]}, ${data[i + 1]}, ${data[i + 2]})` }
  // One CSS px in from the card's very corner, along the diagonal: outside any radius of 4px or more.
  return [at(pad + 0.6, pad + 0.6), at(pad + 0.6, pad + box.height - 1.6), at(pad - 2, pad + box.height / 2)]
}
/** The colour painted at x across the middle of the element, from a screenshot. */
async function painted(el: Locator, x: number) {
  const { data, info } = await sharp(await el.screenshot({ animations: 'disabled' })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const y = Math.floor(info.height / 2), dpr = info.width / (await el.evaluate((e) => e.getBoundingClientRect().width))
  const i = (y * info.width + Math.floor(x * dpr)) * 3
  return `rgb(${data[i]}, ${data[i + 1]}, ${data[i + 2]})`
}
const near = (a: string, b: string) => {
  const n = (s: string) => s.match(/\d+/g)!.map(Number)
  return n(a).every((v, i) => Math.abs(v - n(b)[i]!) <= 2)
}

const EXPECT: Record<JobState, string> = { running: 'running', stalled: 'stale', done: 'done', failed: 'failed' }

for (const [where, size] of [['a desktop window', 'desktop'], ['the phone app', 'phone']] as const)
  test.skipIf(!behaviour)(`a job card's state is its left edge, in its state's colour, the card's height from its outer edge (${where})`, async () => {
    const p = await open(size)
    try {
      for (const state of Object.keys(JOBS) as JobState[]) {
        const c = card(p, state)
        await c.waitFor()
        await c.scrollIntoViewIfNeeded()
        expect(await c.getAttribute('data-edge')).toBe(EXPECT[state])
        const e = await edge(c)
        expect(e.content).toBe('""')
        expect(e.colour, state).toBe(await token(p, TOKEN[EXPECT[state]]!))
        expect(e.at, state).toEqual([0, 0, 0])
        expect(e.width).toBe(4)
        expect(near(await painted(c, 2), e.colour), state).toBe(true)
        // The bar follows the card's corners: its layer takes the card's radius, and nothing of its colour
        // lies outside the card's rounded outline, nor to the left of the card.
        expect(e.radius, state).toBe(true)
        for (const outside of await corners(c)) expect(near(outside, e.colour), `${state}: ${outside}`).toBe(false)
        // The card's outline runs round the outside of the bar (Discord's): its first pixel is not the bar.
        expect(near(await painted(c, 0.3), e.colour), `${state}: outline`).toBe(false)
      }
      // The stalled card keeps the neutral outline the others have: no amber around it, only its edge
      // and its amber words.
      const outline = (await edge(card(p, 'stalled'))).outline
      expect(outline).toBe((await edge(card(p, 'running'))).outline)
      // Compare the actual message frames. A job used to start several pixels
      // closer to its edge and sit on a darker surface than its neighbour.
      const frame = (box: Locator) => box.evaluate(el => {
        const s = getComputedStyle(el), outer = el.getBoundingClientRect(), inner = el.firstElementChild!.getBoundingClientRect()
        return { surface: s.backgroundColor, outline: s.borderTopColor, left: inner.left - outer.left, top: inner.top - outer.top }
      })
      const expected = await frame(p.locator(`#m-${standard} .container.accented`))
      expect(await frame(card(p, 'running'))).toEqual(expected)
      const outcome = card(p, 'done')
      expect((await frame(outcome)).left).toBe(expected.left)
      await outcome.locator('summary').click()
      expect(await frame(outcome)).toEqual(expected)
      expect(await card(p, 'stalled').locator('.job-fresh').evaluate((n) => getComputedStyle(n).color)).toBe(await token(p, '--warn-text'))
    } finally {
      await p.context().close()
    }
  }, 90_000)

// The Board's typed blocks as the Board draws them (AgentBoard.tsx's card around BoardBlock), laid in
// the app's own page so its sheets and theme apply.
const block = (kind: string, value: unknown): Block => {
  const r = parseBlock(kind, JSON.stringify(value))
  if (!('block' in r)) throw new Error(`${kind}: ${r.invalid}`)
  return r.block
}
const BLOCKS: Array<[Block, string | undefined]> = [
  [block('step', { label: 'Running the cache tests', state: 'running', tool: 'vitest' }), 'running'],
  [block('steps', { items: [{ label: 'Measure', outcome: 'done' }, { label: 'Build', outcome: 'failed' }, { label: 'Ship', outcome: 'pending' }] }), 'failed'],
  [block('tests', { passed: 41, failed: 2, skipped: 0, failures: [{ name: 'cold start race', message: 'two fills' }] }), 'failed'],
  [block('tests', { passed: 43, failed: 0, skipped: 1 }), 'done'],
  [block('progress', { items: [{ label: 'Outage-safe sync comparison', value: 135, max: 270 }] }), 'running'],
  [block('status', { items: [{ label: 'Gate', value: 'Waiting', tone: 'warn' }, { label: 'Build', value: 'Green', tone: 'ok' }] }), 'waiting'],
  [block('step', { label: 'Queued', state: 'pending' }), 'idle'],
  [block('table', { columns: ['Surface', 'Width'], rows: [['Board', 400]] }), undefined],
]
async function board(p: Page) {
  const { BoardBlock, edgeOf } = await import('../web/src/BoardBlocks.tsx')
  const ctx = { md: { userName: () => null, channelName: () => null }, file: () => undefined, showDiff: () => {}, choices: {}, choose: async () => {} } as never
  const html = BLOCKS.map(([b], i) => {
    const e = edgeOf(b)
    return `<div class="board-block" id="bb-${i}" data-kind="${b.kind}"${e ? ` data-edge="${e}"` : ''}>${renderToStaticMarkup(createElement(BoardBlock, { block: b, ctx }))}</div>`
  }).join('')
  await p.evaluate((html) => {
    const plane = document.createElement('section')
    plane.className = 'board-section edge-test-plane'
    plane.style.cssText = 'position:fixed;inset:0;z-index:999;overflow:auto;padding:16px;background:var(--bg-1);align-content:start'
    plane.innerHTML = `<h3 class="ws-label">Now</h3>${html}`
    document.body.append(plane)
  }, html)
}

test.skipIf(!behaviour)('Board blocks: each block with a state is a card with its edge, and the edge follows the block', async () => {
  const { edgeOf } = await import('../web/src/BoardBlocks.tsx')
  expect(BLOCKS.map(([b]) => edgeOf(b))).toEqual(BLOCKS.map(([, e]) => e))
  for (const theme of ['vocorum', 'dark'] as const) {
    const p = await open('desktop', theme)
    try {
      await board(p)
      for (const [i, [b, state]] of BLOCKS.entries()) {
        const el = p.locator(`#bb-${i}`)
        const e = await edge(el)
        if (!state) {
          expect(e.content, b.kind).toBe('none')
          continue
        }
        expect(e.colour, `${b.kind} ${theme}`).toBe(await token(p, TOKEN[state]!))
        expect(e.at).toEqual([0, 0, 0])
        expect(e.width).toBe(4)
        expect(near(await painted(el, 2), e.colour), `${b.kind} ${theme}`).toBe(true)
      }
    } finally {
      await p.context().close()
    }
  }
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: job cards, a Board and a notice, ${size}, ${theme}`, async () => {
      const p = await open(size, theme)
      try {
        await card(p, 'failed').waitFor()
        await card(p, 'running').scrollIntoViewIfNeeded()
        await still(p, `edge-jobs-${size}-${theme}`)
        await card(p, 'failed').scrollIntoViewIfNeeded()
        await still(p, `edge-jobs-end-${size}-${theme}`)
        await f.demo.website.send(`<@${f.owner}> the preview deploy is up`)
        const notice = p.locator('.notice', { hasText: 'the preview deploy is up' })
        await notice.waitFor()
        if (size === 'desktop') await notice.hover()
        await still(p, `edge-notice-${size}-${theme}`, undefined, size === 'desktop' ? { pointer: { x: 0, y: 0 } } : {})
        await notice.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {})
        await board(p)
        await still(p, `edge-board-${size}-${theme}`)
      } finally {
        await p.context().close()
      }
    }, 90_000)

// The kit's copy of the formula (a Workspace page's frame has none of the app's sheets).
test('the Workspace kit carries the same edge formula and map, in its own tokens', () => {
  const kit = fs.readFileSync(path.resolve(import.meta.dirname, '../web/workspace-kit/v3/kit.css'), 'utf8')
  const app = fs.readFileSync(path.resolve(import.meta.dirname, '../web/src/card-edges.css'), 'utf8')
  for (const [state, name] of Object.entries(TOKEN)) {
    const rule = (css: string, prefix: string) => new RegExp(`\\[data-edge='${state}'\\][^{]*\\{ --${prefix}edge: var\\(--${prefix}${name.slice(2)}\\); \\}`).test(css)
    expect(rule(app, ''), `app ${state}`).toBe(true)
    expect(rule(kit, 'vk-'), `kit ${state}`).toBe(true)
  }
  // The same shape in both: a layer the card's size with its radius, coloured for its first 4px.
  for (const css of [app, kit]) {
    expect(css).toMatch(/inset: (var\(--edge-at, -1px\)|-1px);\s*border: 1px solid transparent;\s*border-radius: inherit;/)
    expect(css).toMatch(/linear-gradient\(to right, var\(--(vk-)?edge, var\(--(vk-)?line-raised\)\) 4px, transparent 4px\) padding-box/)
  }
})
