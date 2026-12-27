// Reading up through an agent's thread. Most of its messages fold into "N steps" lines, so a page
// of fifty is a few rows, far less than the two screens history is asked for ahead of the reader.
// Once the chat has opened, and while he rests between two flicks, the next pages come one at a time
// until about that much is ready, so a flick does not run into the loading rows at the top. His place
// does not move as they land.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { glideUp } from './fling-kit.ts'

let f: Fold
let room = ''
const ids: string[] = []
let plain = ''
const lines: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const th = await f.demo.kimaki.threads.create({ name: 'Six hundred steps' })
  room = th.id
  for (let i = 0; i < 700; i++) ids.push((await th.send(i % 10 === 9
    ? Array.from({ length: 2 + (i % 4) }, (_, j) => `Answer ${i}.${j}: a line that tells what the last steps found.`).join('\n')
    : `-# ┣ shell _step ${i}_`)).id)
  const quiet = await f.demo.kimaki.threads.create({ name: 'A long talk' })
  plain = quiet.id
  for (let i = 0; i < 160; i++) lines.push((await quiet.send(`Line ${i} of a long talk.`)).id)
}, 240_000)
afterAll(async () => { await f?.stop() })

const pane = (p: Page) => p.locator('.app > .chat .chat-history')
// One flick's travel, as the browser scrolls it: the input first, then its scroll.
const flick = (p: Page, screens: number, ms: number) => pane(p).evaluate(async (el, { screens, ms }) => {
  const by = el.clientHeight * screens
  const send = (type: string, y: number) => {
    const point = { identifier: 1, target: el, clientX: 200, clientY: y }
    el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === 'touchend' ? [] : [point], changedTouches: [point] }))
  }
  if (matchMedia('(pointer: coarse)').matches) { send('touchstart', 200); send('touchmove', 260); send('touchmove', 340); send('touchend', 340) }
  else el.dispatchEvent(new WheelEvent('wheel', { deltaY: -by, bubbles: true }))
  const t0 = performance.now()
  await new Promise<void>((done) => {
    let gone = 0
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / ms), to = by * (1 - (1 - t) ** 3)
      el.scrollTop -= to - gone
      gone = to
      if (t < 1 && el.scrollTop > 0) requestAnimationFrame(step)
      else done()
    }
    requestAnimationFrame(step)
  })
}, { screens, ms })
const modes = [
  ['desktop', () => f.page('desktop')],
  ['phone app', () => f.page('phone', {}, { touch: true, ios: true })],
] as const
for (const [mode, open] of modes) test.skipIf(!behaviour)(`${mode}: between two flicks up through folded steps, what the next one needs is loaded`, async () => {
  const p = await open()
  try {
    let asked = 0
    await p.route((u) => u.pathname === `/client/channels/${room}/messages` && u.searchParams.has('before'), async (r) => {
      asked++
      // The hub a phone's round trip away.
      await new Promise((resolve) => setTimeout(resolve, 200))
      await r.fallback()
    })
    await f.go(p, `#/c/${room}`)
    await pane(p).locator(`#m-${ids.at(-1)}`).waitFor()
    await expect.poll(() => pane(p).locator('.history-skeleton').count(), { timeout: 15_000 }).toBe(0)
    await p.waitForTimeout(2000)
    const at = () => pane(p).evaluate((el) => {
      const view = el.getBoundingClientRect().top
      const row = [...el.querySelectorAll<HTMLElement>('[id^="m-"], .run')].find((n) => n.getBoundingClientRect().bottom > view)
      return { top: Math.round(el.scrollTop), pane: el.clientHeight, rows: el.querySelectorAll('[id^="m-"]').length, first: row?.id ?? '', y: row ? Math.round(row.getBoundingClientRect().top - view) : 0, more: Boolean(el.querySelector('.history-edge, .history-skeleton')) }
    })
    const flicks = []
    for (let i = 0; i < 7; i++) {
      const before = await at(), requests = asked
      await flick(p, 1.5, 500)
      const stopped = await at()
      // He reads a second and a half, and flicks on.
      await p.waitForTimeout(150)
      const rest = await at()
      await p.waitForTimeout(1350)
      const ready = await at()
      flicks.push({ hit: stopped.top === 0 && before.more, moved: before.top - stopped.top, ready: ready.top, pane: ready.pane, more: ready.more, rows: ready.rows, asked: asked - requests, slid: ready.first === rest.first ? Math.abs(ready.y - rest.y) : -1 })
    }
    console.log('AHEAD', JSON.stringify({ engine, mode, hits: flicks.filter((x) => x.hit).length, flicks }))
    for (const [i, x] of flicks.entries()) if (x.more) expect(x.ready, `after flick ${i + 1}: what is ready above him`).toBeGreaterThan(x.pane * 1.5)
    expect(flicks.filter((x) => x.hit).length, 'flicks that ran into the top').toBe(0)
    // Loaded ahead, not without end: a few pages past what he has seen.
    expect(ids.length - flicks.at(-1)!.rows).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 120_000)

// Tall messages: the page he opens on is many screens long, and one long fling crosses it. It comes
// near the top well after his finger has left, and history is asked for all the same.
for (const [mode, open] of modes) test.skipIf(!behaviour)(`${mode}: a long fling to the top of what is loaded has the next page on its way before it gets there`, async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Tall notes ${mode}` })
  let last = ''
  for (let i = 0; i < 130; i++) last = (await th.send(Array.from({ length: 9 }, (_, j) => `Note ${i}, line ${j}`).join('\n'))).id
  const p = await open()
  try {
    const asked: number[] = []
    await p.route((u) => u.pathname === `/client/channels/${th.id}/messages` && u.searchParams.has('before'), async (r) => { asked.push(Date.now()); await r.fallback() })
    await f.go(p, `#/c/${th.id}`)
    await pane(p).locator(`#m-${last}`).waitFor()
    await p.waitForTimeout(800)
    const open = await pane(p).evaluate((el) => ({ top: el.scrollTop, pane: el.clientHeight }))
    expect(asked).toEqual([])
    expect(open.top).toBeGreaterThan(open.pane * 4)
    const t0 = Date.now()
    await flick(p, open.top / open.pane, 2600)
    const arrived = Date.now()
    await p.waitForTimeout(700)
    const end = await pane(p).evaluate((el) => ({ top: el.scrollTop, rows: el.querySelectorAll('[id^="m-"]').length }))
    console.log('FLING', JSON.stringify({ engine, mode, open, asked: asked.map((x) => x - t0), arrived: arrived - t0, end }))
    expect(asked.length).toBeGreaterThan(0)
    expect(asked[0]!).toBeLessThan(arrived)
  } finally { await p.context().close() }
}, 120_000)

// On an iPhone or iPad nothing joins the list under a glide the system runs (follow.ts), so all a stroke
// passes has to be there as it starts: three screens, and no more, as every page makes the chat heavier.
test.skipIf(!behaviour)('an older page that lands above what he reads is in its place at once: none of it glides over the chat', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    let letGo = () => {}
    const held = new Promise<void>((done) => { letGo = done })
    let asked = false
    await p.route((u) => u.pathname === `/client/channels/${plain}/messages` && u.searchParams.has('before'), async (r) => { asked = true; await held; await r.fallback() })
    await f.go(p, `#/c/${plain}`)
    await pane(p).locator(`#m-${lines.at(-1)}`).waitFor()
    await p.waitForTimeout(1500)
    await pane(p).evaluate((el) => { el.scrollTop = 300 })
    await expect.poll(() => asked).toBe(true)
    await pane(p).locator('.history-skeleton').waitFor({ state: 'attached' })
    // He rests: his place is above the end, and nothing is under way.
    await p.waitForTimeout(1000)
    const seen = pane(p).evaluate((el) => new Promise<{ came: number; off: number }>((done) => {
      const rows = () => el.querySelectorAll<HTMLElement>('.message'), had = rows().length, out = { came: 0, off: 0 }
      const until = performance.now() + 2500
      const look = () => {
        out.came = Math.max(out.came, rows().length - had)
        for (const row of rows()) { const t = getComputedStyle(row).transform; if (t !== 'none') out.off = Math.max(out.off, Math.abs(new DOMMatrix(t).f)) }
        if (performance.now() < until) requestAnimationFrame(look)
        else done(out)
      }
      look()
    }))
    letGo()
    const { came, off } = await seen
    expect(came).toBeGreaterThan(20)
    expect(off, 'the farthest a row was drawn from its place, in px').toBeLessThan(40)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('iPad: a trackpad\'s strokes up through folded steps do not run into the top', async () => {
  const p = await f.page({ width: 1376, height: 1032 }, {}, { ios: true })
  try {
    await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
    await p.route((u) => u.pathname === `/client/channels/${room}/messages` && u.searchParams.has('before'), async (r) => { await new Promise((resolve) => setTimeout(resolve, 60)); await r.fallback() })
    await f.go(p, `#/c/${room}`)
    await pane(p).locator(`#m-${ids.at(-1)}`).waitFor()
    const strokes = []
    for (const screens of [1.8, 2.8, 2.8]) {
      await p.waitForTimeout(2500)
      const [top, high] = await pane(p).evaluate((el) => [el.scrollTop, el.clientHeight])
      const { rows } = await glideUp(pane(p), high! * screens, 1100)
      strokes.push({ screens, ready: Math.round(top! / high! * 10) / 10, rows, stopped: await pane(p).evaluate((el) => Math.round(el.scrollTop)) })
    }
    console.log('STROKES', JSON.stringify({ engine, strokes }))
    for (const s of strokes) if (s.rows < ids.length) expect(s.ready, 'screens ready above him').toBeGreaterThan(s.screens)
  } finally { await p.context().close() }
}, 60_000)

// The newest message in a tall window: what is let go there was asked for again at once, and let go again, several
// times a second, for as long as the chat was open.
test.skipIf(!behaviour)('a tall window at the newest message: older pages come once, and none is let go and asked for again', async () => {
  const p = await f.page({ width: 1918, height: 2110 })
  try {
    const asked: string[] = []
    await p.route((u) => u.pathname === `/client/channels/${room}/messages` && u.searchParams.has('before'), async (r) => { asked.push(new URL(r.request().url()).searchParams.get('before')!); await r.fallback() })
    await f.go(p, `#/c/${room}`)
    await pane(p).locator(`#m-${ids.at(-1)}`).waitFor()
    await p.waitForTimeout(8000)
    const opened = asked.length, stands = () => pane(p).evaluate((el) => ({ rows: el.querySelectorAll('[id^="m-"]').length, screens: Math.round((el.scrollHeight - el.clientHeight) / el.clientHeight * 10) / 10, end: el.scrollHeight - el.clientHeight - el.scrollTop < 2 }))
    const before = await stands()
    // One more step of the agent's, for which the list goes on to its end.
    await (await f.demo.bot.channels.fetch(room) as { send(text: string): Promise<unknown> }).send('One more line at the end')
    await p.waitForTimeout(4000)
    const after = await stands()
    console.log('STANDS', JSON.stringify({ engine, asked: asked.length, opened, before, after }))
    expect(new Set(asked).size, 'no page asked for twice').toBe(asked.length)
    expect(before.end && after.end, 'at the newest message').toBe(true)
    expect(after.screens, 'screens ready above him').toBeGreaterThanOrEqual(before.screens)
  } finally { await p.context().close() }
}, 60_000)
