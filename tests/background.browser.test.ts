// A thread whose agent rests while shells and subagents it left go on (docs/thread-background.md), end to end: its
// machine's report and answers, the line over the message box, the list behind it, the marks elsewhere, and Stop.

import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { engine, ready, shots, startFold, type Fold } from './fold-kit.ts'
import { heardText, seenText } from './helpers.ts'
import { hubGap } from './hub-gap.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { neverOver } from './painted-frames.ts'
import { reached } from './stop-kit.ts'

let f: Fold
let epoch = '', seq = 0
type Item = { id: string; kind: 'shell' | 'task'; title: string; startedAt: number; line?: string; lineAt?: number; endsAt?: number; job?: string }
let items: Item[] = []
let at = '' // the thread it is told of
const asked: Array<{ thread_id: string; open?: string; stop?: string }> = []
const bot = (path: string, method: string, body: unknown) => fetch(`${f.origin}${path}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const report = async (entry: Record<string, unknown> = {}) => {
  const r = await bot('/hub/activity', 'PUT', { epoch, seq: ++seq, threads: [{ id: at, running: false, workers: false, waiting: false, ...(items.length && { background: items.length }), ...entry }] })
  expect(r.status).toBe(200)
}
const MIN = 60_000
const ago = (min: number) => Date.now() - min * MIN
const fresh = (): Item[] => [
  { id: 'sh_places', kind: 'shell', title: 'Read the place of each photo', startedAt: ago(48), line: '812 of 1204', lineAt: ago(0), job: 'places' },
  { id: 'sh_small', kind: 'shell', title: 'Make small copies for the map', startedAt: ago(21.51), line: 'beach/IMG_2231.jpg  240 kB', lineAt: ago(0) },
  { id: 'ses_find', kind: 'task', title: 'Find photos that show the same beach', startedAt: ago(12), line: 'Reading album.json', lineAt: ago(1) },
  { id: 'sh_quiet', kind: 'shell', title: 'Watch for new photos', startedAt: ago(190), line: 'waiting', lineAt: ago(41) },
]
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ classicScrollbars: true, args: engine === 'chromium' ? ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] : [] })
  at = f.demo.thread.id
  f.demo.bot.on('raw' as never, ((p: { t: string; d: { request: string; thread_id: string; open?: string; stop?: string } }) => {
    if (p.t !== 'THREAD_BACKGROUND') return
    asked.push(p.d)
    const { open, stop } = p.d
    if (stop) items = items.filter((i) => i.id !== stop)
    void bot(`/hub/background/${p.d.request}`, 'PUT', { items, ...(open && { opened: { id: open, command: 'node small.mjs ~/Photos/2026 --width 1600 --keep-names --out ~/Photos/map', text: Array.from({ length: 60 }, (_, i) => `beach/IMG_${2171 + i}.jpg  240 kB`).join('\n') } }), ...(stop && { stopped: true }) }).then(() => { if (stop) void report() })
  }) as never)
  const hello = (await (await bot('/hub/hello', 'POST', { features: ['live', 'activity-v1', 'thread-background'] })).json()) as { activityEpoch: string }
  epoch = hello.activityEpoch
  const message_id = (await f.demo.thread.send('Reading the places')).id
  expect((await bot(`/hub/jobs/${f.demo.thread.id}/places`, 'PUT', { label: 'Read the place of each photo', message_id, value: 812, max: 1204, unit: 'photos' })).ok).toBe(true)
  await f.demo.thread.send('-# *reports ⋅ main ⋅ 6m 12s ⋅ 11% ⋅ 4 bg shells ⋅ claude-opus-5-5*')
}, 90_000)
afterAll(async () => { if (f) await f.stop() })
// A time wherever it stands (web/src/Tally.tsx): whether its clock is there, what is seen, what is heard. One that goes is no more.
const timeIn = (place: Locator) => place.locator('.tally:not([data-gone] *, [data-tip^="Asleep"])').evaluateAll((all) => all.map((el) => [!!el.querySelector('svg'), el.querySelector('span')!.textContent, el.querySelector('.visually-hidden')!.textContent]))
/** A job card, as after a while of its reports: it began so long ago and is through at its pace after so long. */
const paced = async (id: string, began: number, whole: number, label = 'Read the place of each photo') => {
  const put = async () => expect((await bot(`/hub/jobs/${at}/${id}`, 'PUT', { label, value: 812, max: 1204, unit: 'photos' })).ok).toBe(true)
  await put()
  Object.assign(f.hub.jobs['open'].get(`${at}\n${id}`)!.job, { started_at: ago(began), ends_at: ago(began - whole) })
  await put()
}
let holds = false
/** From here on this bot can hold messages back: the tests that need it come last in the file, as that stays so. */
const holdsBack = async () => {
  if (holds) return
  epoch = ((await (await bot('/hub/hello', 'POST', { features: ['live', 'activity-v1', 'thread-background', 'delivery'] })).json()) as { activityEpoch: string }).activityEpoch
  seq = 0
  holds = true
}
let told = 0
/** The agent sleeps for 40 minutes, or does not, and something waits in its queue, or nothing. */
const sleeps = async (on: boolean, queued: boolean, reason = 'the copy') => expect((await bot(`/hub/queues/${at}`, 'PUT', { seq: ++told, merge_auto: false, sleep: on ? { until: ago(-40), reason } : null, left: [], items: queued ? [{ id: 'q-1', from: { kind: 'agent', name: 'Relay' }, text: 'Then check it', queuedAt: ago(1) }] : [] })).status).toBe(200)
/** When the agent wakes, beside it. */
const wakes = (place: Locator) => place.locator('.tally[data-tip^="Asleep until"]')
/** By how much each move in the line began elsewhere than the thing stood: a watch for leaps trusts what slides. On its way
 *  already it has gone on since the page's last frame, and stands somewhere between there and its place. */
const watchStarts = (p: Page) => p.addInitScript(() => {
  const stood = new Map<Element, [seen: number, place: number]>(), off: number[] = [], animate = Element.prototype.animate
  Object.assign(window, { off })
  const moved = (el: Element | null): number => el && !el.matches('.strip-open, .strip-count') ? (parseFloat(getComputedStyle(el).translate) || 0) + moved(el.parentElement) : 0
  // Read as a frame is drawn: after what the page puts right as it hears of new sizes (as leaps-kit.ts).
  const each = () => requestAnimationFrame(() => {
    if (!document.documentElement) return each()
    const last = new ResizeObserver(() => {
      last.disconnect()
      stood.clear()
      // The words by themselves: what holds them goes, to cut them.
      for (const el of document.querySelectorAll('.strip-open > :not(strong), .strip-open > strong > *, .strip-count > *')) {
        const { left } = el.getBoundingClientRect()
        stood.set(el, [left, left - moved(el)])
      }
      each()
    })
    last.observe(document.documentElement)
  })
  each()
  Element.prototype.animate = function (...of: Parameters<typeof animate>) {
    const run = animate.apply(this, of), was = stood.get(this)
    if (was) {
      const { left } = this.getBoundingClientRect()
      off.push(Math.round(Math.max(Math.min(...was) - left, left - Math.max(...was), 0)))
    }
    return run
  }
})
/** Of the moves since it was asked last, of which there must be some. */
const starts = async (p: Page, after = '') => {
  const off = await p.evaluate(() => (window as unknown as { off: number[] }).off.splice(0))
  expect(off.length, `${after}: moves`).toBeGreaterThan(0)
  expect(off.filter((by) => Math.abs(by) > 1), after).toEqual([])
}
/** Whether its words are seen beside its signs, and in how many rows it stands. */
const wordsSeen = (line: Locator) => line.evaluate((el: HTMLElement) => ({ seen: getComputedStyle(el.querySelector('strong')!).opacity === '1', rows: Math.round((el.offsetHeight - 6) / 16) }))
const still = async (p: Page, name: string) => { if (process.env['BACKGROUND_SHOTS']) { fs.mkdirSync(shots, { recursive: true }); await p.waitForTimeout(500); await p.screenshot({ path: `${shots}/${name}.png` }) } }

for (const mode of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: the line, the list, one opened, one stopped`, async () => {
  items = fresh()
  at = f.demo.thread.id
  await report()
  const touch = mode !== 'desktop', before = asked.length
  const p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch, ios: touch })
  const press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const line = p.locator('.status-line')
    await expect.poll(() => line.innerText()).toMatch(/In the background[\s\S]*4 running/)
    // The working dots, open and at rest, where they stand while it works.
    const rings = await line.locator('.working-dots i').evaluateAll((all) => all.map((i) => { const s = getComputedStyle(i); return [s.backgroundColor, s.boxShadow.includes('1.5px'), i.getAnimations().length, s.opacity] }))
    expect(rings).toEqual(Array(3).fill(['rgba(0, 0, 0, 0)', true, 0, '1']))
    await still(p, `${mode}-line`)
    // Nothing is asked of the machine until the list is open.
    expect(asked.length).toBe(before)
    await press(p.locator('.strip-count'))
    const list = p.locator('.wait-sections'), rows = list.locator('.job-entry')
    // What it runs beside its jobs is the name and the number of it, until he opens it: then on all his devices.
    for (const name of [/^Subagents 1/, /^Background shells 2/]) {
      const head = list.getByRole('button', { name })
      expect(await head.getAttribute('aria-expanded')).toBe(String(mode !== 'desktop'))
      if (mode === 'desktop') await press(head)
    }
    await expect.poll(() => rows.count()).toBe(4)
    // Each answer works the times out anew; what a row said stands, and never goes back.
    items = items.map((i) => ({ ...i, startedAt: i.startedAt + 9_000 }))
    const since = async () => (await list.locator('.work-row .work-age').allInnerTexts()).join()
    const said = await since(), polled = asked.length
    await expect.poll(() => asked.length, { timeout: 12_000 }).toBeGreaterThan(polled + 1)
    expect(await since()).toBe(said)
    // A shell that reports to a job is that job's row, not one more among the shells.
    expect(await list.getByText('Read the place of each photo').count()).toBe(1)
    expect(await list.locator('.queue-title').allTextContents()).toEqual(['Jobs', 'Subagents', 'Background shells'])
    expect(await list.innerText()).toContain('812 done')
    expect(await list.innerText()).toMatch(/Nothing new for 41 mins/)
    expect(await rows.filter({ hasText: 'same beach' }).innerText()).toMatch(/12 mins/)
    await still(p, `${mode}-list`)
    const small = rows.filter({ hasText: 'small copies' })
    await press(small.locator('.job-line'))
    await expect.poll(() => small.locator('.work-output').innerText()).toMatch(/\$ node small\.mjs[\s\S]*IMG_2230/)
    // The command is there whole, on a phone too: it wraps.
    expect(await small.locator('.work-command').evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0])
    expect(asked.at(-1)).toMatchObject({ thread_id: f.demo.thread.id, open: 'sh_small' })
    // Its latest line is the last of that: not said a second time.
    expect(await small.locator('.work-line').count()).toBe(0)
    // It stands at its end, as a terminal.
    expect(await small.getByLabel('Output').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    await still(p, `${mode}-open`)
    const stop = small.getByRole('button', { name: 'Stop Make small copies for the map' })
    // In reach without a scroll.
    await expect.poll(() => stop.evaluate((el) => { const r = el.getBoundingClientRect(), b = el.closest('.wait-body')!.getBoundingClientRect(); return r.bottom <= b.bottom + 1 && r.top >= b.top })).toBe(true)
    if (touch) expect(await reached(stop), 'over 44 for a finger').toBe(true)
    await press(stop)
    await p.getByText('Stop “Make small copies for the map”?').waitFor()
    await still(p, `${mode}-asks`)
    if (touch) await p.getByText('Stop', { exact: true }).last().tap()
    else await p.getByRole('alertdialog').getByRole('button', { name: 'Stop', exact: true }).click()
    await expect.poll(() => asked.slice(before).some((q) => q.stop === 'sh_small')).toBe(true)
    await expect.poll(() => rows.count()).toBe(3)
    await expect.poll(() => heardText(p.locator('.strip-count'))).toBe('3 running')
    // A job that runs elsewhere is one more than the shells, once the list knows.
    items = items.filter((i) => i.job === undefined)
    await report()
    await expect.poll(() => rows.count()).toBe(3)
    await expect.poll(() => heardText(p.locator('.strip-count'))).toBe('3 running')
    // Closed, it asks no more.
    if (mode === 'desktop') await p.keyboard.press('Escape')
    else await p.locator('.chat-history').tap({ position: { x: 40, y: 60 } })
    await expect.poll(() => list.count()).toBe(0)
    const then = asked.length
    await p.waitForTimeout(3600)
    expect(asked.length).toBe(then)
    // Nothing left: the line goes.
    items = []
    await report()
    await expect.poll(() => line.innerText()).not.toContain('In the background')
  } finally { await p.context().close() }
})

// Fifteen rows, some named, some silent for long, some that never printed.
const many = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({
  id: `sh_${i}`, kind: 'shell', title: i % 3 ? `Sort the photos of beach ${i}` : `sort.sh ${i}, a long name that takes more room than one row has on any screen, cut at its end`,
  startedAt: ago(40 - i), ...(i % 4 === 0 && { line: `photo ${i} of 90`, lineAt: ago(0) }), ...(i % 4 === 1 && { line: 'waits for a free place', lineAt: ago(39 - i > 12 ? 12 : 39 - i) }), ...(i % 4 === 2 && { line: 'done', lineAt: ago(40 - i) }),
}))
for (const mode of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: the rows stand alike, with the same room on every side; what works comes first, and nothing is said twice`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Sort the beaches ${mode}` })
  await thread.send('I leave them running.')
  items = many(15)
  at = thread.id
  await report()
  const touch = mode !== 'desktop'
  const p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch, ios: touch })
  const press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  try {
    await f.go(p, `#/c/${at}`)
    await press(p.locator('.strip-count'))
    const rows = p.locator('.work-row')
    await expect.poll(() => rows.count()).toBe(15)
    const look = () => p.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect()
      const panel = box(document.querySelector('.wait-panel')!), list = document.querySelector('.wait-sections')!, head = document.querySelector('.queue-head')!, all = [...document.querySelectorAll('.work-row')]
      const ends = [...document.querySelectorAll('.work-age')].map((el) => Math.round(box(el).right * 2) / 2)
      list.scrollTop = list.scrollHeight
      const under = box(list).bottom - box(all.at(-1)!).bottom
      list.scrollTop = 0
      const first = box(all[0]!)
      return { gaps: [first.top - box(head).bottom + 9, first.left - panel.left, panel.right - first.right, under + 1].map((v) => Math.round(v * 2) / 2), heights: [...new Set(all.map((el) => box(el).height))],
        steps: [...new Set(all.slice(1).map((el, i) => box(el).top - box(all[i]!).top))], ends: [...new Set(ends)], seen: box(list).height / first.height }
    })
    const { gaps, heights, steps, ends, seen } = await look()
    // The rows begin where their heading ends; else one pixel of rule, eight of room.
    expect(gaps).toEqual([9, 9, 9, 9])
    expect([heights, steps]).toEqual(mode === 'desktop' ? [[32], [32]] : mode === 'phone' ? [[48], [48]] : [[44], [44]])
    expect(ends).toHaveLength(1)
    expect(seen).toBeLessThan(17.6)
    const said = await rows.evaluateAll((all) => all.map((el) => ({ quiet: el.hasAttribute('data-quiet'), text: (el as HTMLElement).innerText, age: el.querySelector('.work-age [aria-hidden]')!.textContent! })))
    // What works first; in each half the newest first.
    expect(said.map((r) => r.quiet)).toEqual([...said.map((r) => r.quiet)].sort())
    for (const half of [said.filter((r) => !r.quiet), said.filter((r) => r.quiet)]) expect(half.map((r) => parseInt(r.age, 10))).toEqual(half.map((r) => parseInt(r.age, 10)).sort((a, b) => a - b))
    for (const { text, age } of said) expect(text.split(new RegExp(`\\b${age}\\b`)).length, text).toBe(2)
    expect(said.filter((r) => /Nothing new for/.test(r.text)).length).toBeGreaterThan(2)
    // A row that falls silent, or speaks again, stays where it stands; one that begins comes on top.
    const names = () => rows.locator('.job-label').allTextContents(), before = await names()
    items = [...items.map((i, n) => ({ ...i, line: 'again', lineAt: ago(n % 2 ? 0 : 20) })), { id: 'sh_new', kind: 'shell' as const, title: 'Begun just now', startedAt: ago(0) }]
    await report()
    await expect.poll(names, { timeout: 12_000 }).toEqual(['Begun just now', ...before])
    // Opened near its foot, it comes up whole, Stop with it.
    await press(rows.nth(3).locator('.job-line'))
    await rows.nth(3).locator('pre').first().waitFor()
    await expect.poll(() => rows.nth(3).evaluate((el) => { const r = el.querySelector('.work-foot button')!.getBoundingClientRect(), b = el.closest('.wait-sections')!.getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1 })).toBe(true)
  } finally { await p.context().close() }
})

// It opened first and leapt up whole afterwards, and once more as its output came.
for (const mode of ['desktop', 'phone'] as const) for (const late of [false, true]) test.skipIf(!ready)(`${mode}: a row opened near the foot of the list is in sight as it opens${late ? ', and as its output comes later' : ''}, the one open before folding over it`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Sort the harbour ${mode}${late ? ', later' : ''}` })
  await thread.send('I leave them running.')
  items = many(15)
  at = thread.id
  await report()
  const touch = mode !== 'desktop', p = await f.page(mode, {}, { touch, ios: touch, motion: true }), press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  try {
    if (late) await p.route('**/client/threads/*/background?open=*', async (r) => { await new Promise((done) => setTimeout(done, 900)); await r.fallback() })
    await f.go(p, `#/c/${thread.id}`)
    await press(p.locator('.strip-count'))
    const rows = p.locator('.work-row'), output = (i: number) => rows.nth(i).locator('pre').last()
    await expect.poll(() => rows.count()).toBe(15)
    await p.waitForTimeout(500)
    await press(rows.nth(0).locator('.job-line'))
    await output(0).waitFor()
    await p.waitForTimeout(500)
    // One that stands right at the foot.
    const last = 9
    await rows.nth(last).evaluate((el) => { const list = el.closest('.wait-sections')!; list.scrollTop += el.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom })
    await p.waitForTimeout(400)
    // Slow, so that a busy computer draws more than one picture of it.
    await p.addStyleTag({ content: ':root { --panel-in: 1000ms !important; --panel-out: 700ms !important }' })
    await p.evaluate((i) => {
      const row = document.querySelectorAll('.work-row')[i]!, list = document.querySelector('.wait-sections')!, seen: number[][] = []
      Object.assign(window, { seen })
      const look = () => requestAnimationFrame(() => {
        // After its layout: what is drawn then.
        const drawn = new ResizeObserver(() => { drawn.disconnect(); const r = row.getBoundingClientRect(), l = list.getBoundingClientRect(); seen.push([r.top - l.top, r.bottom - l.bottom]); look() })
        drawn.observe(document.documentElement)
      })
      look()
    }, last)
    await press(rows.nth(last).locator('.job-line'))
    await output(last).waitFor()
    await p.waitForTimeout(1500)
    const seen = await p.evaluate(() => (window as unknown as { seen: number[][] }).seen), tops = seen.map(([top]) => Math.round(top!))
    expect(Math.max(...seen.map(([, foot]) => foot!)), 'its foot under that of the list').toBeLessThanOrEqual(1.5)
    expect(tops.filter((y, i) => i && y > tops[i - 1]! + 1), `never down again: ${tops.join(' ')}`).toEqual([])
    expect(tops.at(-1)).toBeLessThan(tops[0]! - 60)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('an output that comes after he has gone on from its row leaves him where he is', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Sort the pier' })
  await thread.send('I leave them running.')
  items = many(30)
  at = thread.id
  await report()
  const p = await f.page('desktop', {}, { motion: true }), told = { go: () => {} }
  try {
    const wait = new Promise<void>((done) => { told.go = done })
    await p.route('**/client/threads/*/background?open=*', async (r) => { await wait; await r.fallback() })
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.strip-count').click()
    const rows = p.locator('.work-row'), row = rows.nth(24)
    await expect.poll(() => rows.count()).toBe(30)
    await p.waitForTimeout(500)
    await row.evaluate((el) => { const list = el.closest('.wait-sections')!; list.scrollTop += el.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom })
    await p.waitForTimeout(400)
    await row.locator('.job-line').click()
    await p.waitForTimeout(700)
    await p.mouse.wheel(0, -200)
    await p.waitForTimeout(700)
    const top = async () => Math.round((await rows.nth(17).boundingBox())!.y), stood = await top()
    told.go()
    await row.locator('pre').last().waitFor()
    await p.waitForTimeout(600)
    expect(await top()).toBe(stood)
  } finally { await p.context().close() }
}, 60_000)

for (const motion of ['full', 'reduce'] as const) test.skipIf(!ready)(`${motion === 'full' ? 'the dots empty where they stand and fill again' : 'with reduced motion they change at once'}: no tick between`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Sort the photos ${motion}` })
  await thread.send('I read them now.')
  at = thread.id
  items = fresh()
  await report({ running: true, startedAt: ago(3) })
  const p = await f.page('desktop', {}, motion === 'full' ? { motion: true } : {})
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.line-part[data-says=work] .working-dots').waitFor()
    await p.waitForTimeout(400)
    // Every frame of the line, from now on.
    await p.evaluate(() => {
      const w = window as unknown as { seen: unknown[]; first: Element | null }
      w.seen = []
      w.first = document.querySelector('.working-dots i')
      const look = (now: number) => {
        const dot = document.querySelector('.status-line .working-dots i'), part = dot?.closest<HTMLElement>('.line-part')
        const s = dot && getComputedStyle(dot), r = dot?.getBoundingClientRect()
        w.seen.push([part?.dataset['says'], dot === w.first, Number(/([\d.]+)px inset/.exec(s?.boxShadow ?? '')?.[1] ?? -1), r?.left, document.querySelectorAll('.run-end').length, [...document.querySelectorAll('.status-line .working-dots:not(.activity-out *) i')].map((i) => { const c = getComputedStyle(i); return [Number(c.opacity), new DOMMatrix(c.transform).f] }), now])
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    const says = (what: string) => p.locator(`.line-part[data-says=${what}]`).waitFor()
    await p.waitForTimeout(300)
    await report()
    await says('background')
    await p.waitForTimeout(500)
    await report({ running: true, startedAt: Date.now() })
    await says('work')
    await p.waitForTimeout(500)
    const seen = await p.evaluate(() => (window as unknown as { seen: Array<[string, boolean, number, number, number, Array<[number, number]>, number]> }).seen)
    expect([...new Set(seen.map((x) => x[0]))]).toEqual(['work', 'background'])
    expect(seen.every((x) => x[1])).toBe(true)
    expect(seen.every((x) => x[4] === 0)).toBe(true)
    expect(Math.max(...seen.map((x) => x[3])) - Math.min(...seen.map((x) => x[3]))).toBeLessThan(0.6)
    const between = seen.filter((x) => x[2] > 1.5 && x[2] < 3).length
    // Each dot goes on from where it was in its rise.
    if (motion === 'full') seen.forEach(([, , , , , dots, at], i) => { const next = seen[i + 1]; if (next && next[6] - at < 18) dots.forEach(([light, y], d) => { expect(Math.abs(next[5][d]![0] - light)).toBeLessThan(0.5); expect(Math.abs(next[5][d]![1] - y)).toBeLessThan(1.2) }) })
    if (motion === 'full') expect(between).toBeGreaterThan(0)
    else expect(between).toBe(0)
  } finally { await p.context().close() }
})

// Seen on an iPhone: "working · 3m" fell to "working · 0s" as the run ended and its subagents went on.
test.skipIf(!ready)('the time of a run never begins anew as its subagents go on without it', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Compare the maps' })
  await thread.send('Two of them read along.')
  at = thread.id
  items = []
  const startedAt = ago(3)
  await report({ running: true, workers: true, startedAt })
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const line = p.locator('.status-line .line-part:not(.activity-out *)')
    await expect.poll(() => line.innerText()).toMatch(/working · 3m/)
    await p.evaluate(() => {
      const w = window as unknown as { said: string[] }
      w.said = []
      const look = () => { w.said.push(...[...document.querySelectorAll('.status-line .line-part')].map((e) => e.textContent!)); requestAnimationFrame(look) }
      look()
    })
    // A Kimaki that only says that they go on.
    await report({ workers: true })
    await p.waitForTimeout(1500)
    expect(await line.innerText()).toMatch(/working · 3m/)
    // One that tells them as background work.
    await report({ workers: true, background: 2 })
    await expect.poll(() => line.innerText()).toContain('In the background')
    await p.waitForTimeout(500)
    const said = await p.evaluate(() => (window as unknown as { said: string[] }).said)
    expect(said.filter((s) => /working/.test(s) && !/· 3m/.test(s))).toEqual([])
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a card of the threads list has the working edge, open, and its name does not move', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Print the postcards' })
  await thread.send('Two sheets are done.')
  at = thread.id
  items = fresh()
  for (const size of ['desktop', 'phone'] as const) {
    await report()
    const phone = size === 'phone', p = await f.page(size, {}, { touch: phone, ios: phone })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) {
        await p.locator('.chat-header .chat-title').first().tap()
        await p.locator('.channel-panel').getByRole('tab', { name: 'Threads' }).tap()
      } else await p.locator('.chat-header button[aria-label="Threads"]').click()
      const card = p.locator(`.panel-thread[data-thread="${thread.id}"]`)
      const edge = () => card.evaluate((el) => { const s = getComputedStyle(el, '::before'); return { at: [s.left, s.top, s.width, s.height, s.borderRadius], name: el.querySelector('b')!.getBoundingClientRect().left - el.getBoundingClientRect().left, looks: `${s.backgroundImage} ${s.boxShadow}` } })
      await expect.poll(() => card.getAttribute('data-edge')).toBe('background')
      expect(await card.locator('.thread-open').getAttribute('aria-description')).toContain('In the background')
      const open = await edge()
      await report({ running: true, startedAt: Date.now() })
      await expect.poll(() => card.getAttribute('data-edge')).toBe('busy')
      const full = await edge()
      expect({ ...full, looks: '' }).toEqual({ ...open, looks: '' })
      expect(full.looks).not.toBe(open.looks)
    } finally { await p.context().close() }
  }
})

/** In a report: what ends last began so long ago, and takes so long. */
const takes = (began: number, whole: number) => ({ endsFrom: ago(began), endsAt: ago(began - whole) })
for (const mode of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: how far it is and of how long, in one form over the box and in the list, and the count beside it stands still`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Copy the pictures ${mode}` })
  await thread.send('The copy goes on by itself.')
  at = thread.id
  items = [
    { id: 'sh_copy', kind: 'shell', title: 'Copy the pictures', startedAt: ago(5.05), endsAt: ago(5.05 - 8.2), line: '512 of 1204', lineAt: ago(0) },
    { id: 'sh_watch', kind: 'shell', title: 'Watch for new pictures', startedAt: ago(4.05), line: 'none yet', lineAt: ago(0) },
  ]
  await report()
  const touch = mode !== 'desktop', p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch, ios: touch })
  try {
    await f.go(p, `#/c/${at}`)
    const words = p.locator('.strip-open'), count = p.locator('.strip-count')
    await words.waitFor()
    // Nobody knows when it ends: no time and no clock.
    expect(await timeIn(words)).toEqual([])
    const stands = () => p.evaluate(() => ['.strip-open strong', '.strip-count', '.status-line'].map((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] }))
    const before = await stands()
    for (const [began, whole, seen, heard] of [[5.05, 8.2, '5 / ~8 mins', 'Running for 5 minutes, about 8 expected'], [9.05, 8, '9 / ~8 mins', 'Running for 9 minutes, about 8 were expected'], [17.05, 8, '17 mins', 'Running for 17 minutes'], [0, 8, '~8 mins', 'About 8 minutes expected']] as const) {
      await report(takes(began, whole))
      await expect.poll(() => timeIn(words)).toEqual([[true, seen, heard]])
      expect(await stands()).toEqual(before)
    }
    await report()
    await expect.poll(() => timeIn(words)).toEqual([])
    expect(await stands()).toEqual(before)
    expect([await count.getAttribute('aria-label'), await heardText(count)]).toEqual(['2 running', '2 running'])
    if (!touch) {
      await count.locator('.tally').hover()
      await expect.poll(() => p.getByRole('tooltip').innerText().catch(() => '')).toBe('2 running')
    } else {
      // As short as it is, a finger has its 44 there.
      const [wide, tall] = await count.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.width, Array.from({ length: 80 }, (_, i) => r.top - 28.5 + i).filter((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y))).length] })
      expect(Math.min(wide!, tall!)).toBeGreaterThanOrEqual(44)
    }
    // In the list one with no end told has how long it has run, and no clock.
    await (touch ? count.tap() : count.click())
    const row = (title: string) => p.locator('.work-row', { hasText: title })
    await expect.poll(() => timeIn(row('Copy the pictures'))).toEqual([[true, '5 / ~8 mins', 'Running for 5 minutes, about 8 expected']])
    expect(await timeIn(row('Watch for new pictures'))).toEqual([[false, '4 mins', 'Running for 4 minutes']])
    await still(p, `${mode}-times`)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a job whose pace is known says how long it takes, over the box too; there what ends last is said', async () => {
  items = fresh()
  at = f.demo.thread.id
  await paced('places', 5.05, 8.2)
  await report()
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${at}`)
    const words = p.locator('.strip-open'), eight = [true, '5 / ~8 mins', 'Running for 5 minutes, about 8 expected']
    await expect.poll(() => timeIn(words)).toEqual([eight])
    await report(takes(12.05, 16))
    await expect.poll(() => timeIn(words)).toEqual([[true, '12 / ~15 mins', 'Running for 12 minutes, about 15 expected']])
    await report(takes(12.05, 14))
    await expect.poll(() => timeIn(words)).toEqual([eight])
    await p.locator('.strip-count').tap()
    const row = p.locator('.job-line', { hasText: 'Read the place' })
    await expect.poll(() => timeIn(row)).toEqual([eight])
    expect(await row.locator('.job-meter').innerText()).toBe('812 of 1,204 photos')
    // Its time at the end of its name's line, how far it is under its name, and its bar has room.
    const [name, time, far, bar] = await row.evaluate((el) => ['.job-label', '.work-age', '.job-meter > :last-child', '.job-track'].map((s) => el.querySelector(s)!.getBoundingClientRect().toJSON() as DOMRect))
    expect(Math.abs(time!.bottom - name!.bottom)).toBeLessThan(4)
    expect(time!.left).toBeGreaterThan(name!.right)
    expect([Math.round(far!.left - name!.left), far!.top >= name!.bottom - 1]).toEqual([0, true])
    expect(bar!.width).toBeGreaterThan(60)
    await still(p, 'phone-time')
  } finally { await p.context().close() }
})

for (const mode of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: wherever it says how many go on it says how long they take, at a job card's pace too, and nothing beside it moves as that comes and goes`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `The archive ${mode}` })
  await thread.send('It goes on by itself.')
  at = thread.id
  items = fresh().slice(0, 2)
  await report()
  const touch = mode !== 'desktop', p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch, ios: touch })
  /** `parts`: what stands as it did, whatever is told of the time. */
  const says = async (where: string, place: Locator, parts: string[]) => {
    const stands = () => place.evaluate((el, parts) => [el, ...parts.map((s) => el.querySelector(s)!)].map((one) => { const r = one.getBoundingClientRect(); return [one === el ? 0 : r.x, r.y, r.height].map(Math.round) }), parts)
    const time = async () => (await timeIn(place)).filter(([, , heard]) => heard !== '2 running')
    await expect.poll(() => heardText(place), { message: where }).toContain('2 running')
    expect(await time(), where).toEqual([])
    await p.waitForTimeout(400)
    const before = await stands()
    for (const [began, whole, seen, heard] of [[5.05, 8.2, '5 / ~8 mins', 'Running for 5 minutes, about 8 expected'], [35.05, 118, '35 mins / ~2 hrs', 'Running for 35 minutes, about 2 hours expected']] as const) {
      await paced('copy', began, whole, 'Copy the archive')
      await expect.poll(time, { message: where }).toEqual([[true, seen, heard]])
      expect(await stands(), `${where}, ${seen}`).toEqual(before)
      // Seen whole, wherever it stands.
      expect(await place.locator('.tally').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(), box = el.closest('.ov-line, .ov-age, .today-time, .today-text, .agent-under, .thread-peek-step')!.getBoundingClientRect(); return r.width > 0 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5 })), where).toEqual([true, true])
      await still(p, `${mode}-${where}-${began}`)
    }
    expect((await bot(`/hub/jobs/${at}/copy`, 'DELETE', undefined)).ok).toBe(true)
    await expect.poll(time, { message: where }).toEqual([])
    expect(await stands(), `${where}, without`).toEqual(before)
  }
  try {
    await f.go(p, `#/c/${at}`)
    if (touch) {
      await p.locator('.chat-header .chat-title').tap()
      await p.locator('.agent-now').waitFor()
      await says('card', p.locator('.agent-now'), ['b', '.tally'])
      await f.go(p, '#/channels')
      await p.reload()
      await p.locator('.agents-button').waitFor()
    }
    await openDashboardTab(p, 'Running', touch)
    const row = p.locator('.agents-panel :is(.ov-item, .run-row)', { hasText: thread.name })
    await says('agents', row, ['.ov-title', '.ov-line .tally'])
    if (mode === 'desktop') {
      // Under the pointer it still says all of it, and the tip has the words.
      await row.locator('.tally').hover()
      expect(await row.locator('.ov-line').evaluate((el) => getComputedStyle(el).visibility)).toBe('visible')
      await expect.poll(() => p.getByRole('tooltip').innerText().catch(() => '')).toBe('2 running')
    }
    await openDashboardTab(p, 'Today', touch)
    await says('today', p.locator('.today-row', { hasText: thread.name }), ['.today-title', '.today-text .tally'])
    if (mode === 'desktop') {
      await p.keyboard.press('Escape')
      const listed = p.locator(`.channel-list [data-nav="${at}"]`).last(), b = (await listed.boundingBox())!
      await p.mouse.move(b.x + 30, b.y + 6)
      await p.mouse.move(b.x + 40, b.y + 10)
      await p.locator('.thread-peek').waitFor()
      await says('hover', p.locator('.thread-peek'), ['.thread-peek-title', '.tally'])
    }
  } finally { await p.context().close() }
}, 60_000)

for (const mode of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: in Agents and Today a name of any length keeps its place and the count its own as the time comes, grows and goes`, async () => {
  items = fresh().slice(0, 2)
  const long = await f.demo.kimaki.guild.channels.create({ name: `letters-of-the-old-house-by-year-${mode}`, type: ChannelType.GuildText, parent: f.demo.kimaki.parentId })
  const threads: string[] = []
  for (const name of ['The archive', 'Places of all those photos', 'Places of all those photos and of the old archive', 'Find out why the pictures of the last trip load so slowly on the way there', 'Sort them']) {
    const thread = await (name === 'Sort them' ? long : f.demo.kimaki).threads.create({ name })
    await thread.send('It goes on by itself.')
    threads.push(thread.id)
  }
  const tell = async (began?: number) => expect((await bot('/hub/activity', 'PUT', { epoch, seq: ++seq, threads: threads.map((id) => ({ id, running: false, workers: false, waiting: false, background: 2, ...(began && { endsFrom: ago(began), endsAt: ago(began - 118) }) })) })).ok).toBe(true)
  await tell()
  const touch = mode !== 'desktop', p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch, ios: touch, motion: true })
  try {
    await f.go(p, '#/channels')
    for (const [tab, row, parts] of [['Running', ':is(.ov-item, .run-row)', ['.ov-title', '.ov-line .tally', '.ov-where']], ['Today', '.today-row', ['.today-title', '.today-text .tally']]] as const) {
      await openDashboardTab(p, tab, touch)
      const rows = p.locator(`.agents-panel ${row}`, { has: p.locator('.tally') })
      await expect.poll(() => rows.count()).toBe(5)
      // Each part's place in its row, and the row's height.
      const stands = () => rows.evaluateAll((all, parts) => all.map((el) => [...parts.map((s) => { const r = el.querySelector(s)!.getBoundingClientRect(), at = el.getBoundingClientRect(); return [r.left - at.left, r.top - at.top].map(Math.round) }), Math.round(el.getBoundingClientRect().height)]), parts)
      const times = async () => (await rows.locator('.tally').count()) - 5
      await p.waitForTimeout(400)
      const before = await stands()
      await watchLeaps(p, '.agents-panel', true)
      for (const [began, n] of [[0.5, 5], [9.95, 5], [35.05, 5], [undefined, 0]] as const) {
        await tell(began)
        await expect.poll(times, { message: `${tab} ${began}` }).toBe(n)
        await p.waitForTimeout(500)
        if (began === 35.05) await still(p, `${mode}-names-${tab}`)
        const now = await stands()
        expect(now, `${tab} ${began}`).toEqual(before)
      }
      // On a computer a time ends at the row's edge, as every age there: its own clock alone goes along with figures that grow.
      expect((await leaps(p)).found.filter(({ what }) => what.split(' | ').some((one) => one !== 'svg "" in span.tally')), tab).toEqual([])
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('the count over the message box answers a finger over 40pt on an iPad as on a phone', async () => {
  items = fresh()
  at = f.demo.thread.id
  await report()
  for (const size of [{ width: 402, height: 874 }, { width: 1180, height: 820 }]) {
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${at}`)
      const count = p.locator('.strip-count')
      await count.waitFor()
      await p.waitForTimeout(500)
      expect(await count.evaluate((el) => {
        const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
        return [-20, -12, 0, 12].map((dy) => el.contains(document.elementFromPoint(x, y + dy)))
      }), `${size.width}`).toEqual([true, true, true, true])
    } finally { await p.context().close() }
  }
})

test.skipIf(!ready)('the thread list, Agents and the footer say it; an agent at work says that', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Trip to the coast' })
  await thread.send('The first photos are on the map.\n-# *reports ⋅ main ⋅ 6m 12s ⋅ 11% ⋅ 4 bg shells ⋅ claude-opus-5-5*')
  at = thread.id
  items = fresh()
  await report()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator(`.channel-list [data-nav="${thread.id}"]`).first()
    await expect.poll(() => row.getAttribute('data-thread-activity')).toBe('background')
    expect(await row.getAttribute('aria-description')).toContain('in the background')
    // The working half, open: the same place and size, cut by the same edge, and still.
    const half = () => row.evaluate(async (el) => {
      await Promise.all(el.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition).map((a) => a.finished))
      const s = getComputedStyle(el, '::after')
      return { at: [s.left, s.top, s.width, s.height, s.marginTop, s.borderRadius, s.borderWidth], full: s.backgroundColor !== 'rgba(0, 0, 0, 0)', open: s.backgroundImage.includes('radial-gradient'), halo: !!el.querySelector('.mark-halo') }
    })
    const open = await half()
    expect(open).toMatchObject({ full: false, open: true, halo: false })
    // The card under the pointer has the open ring too.
    const at = (await row.boundingBox())!
    await p.mouse.move(at.x + 30, at.y + 6)
    await p.mouse.move(at.x + 40, at.y + 10)
    expect(await p.locator('.thread-peek-chip').evaluate((el) => { const s = getComputedStyle(el.querySelector('i')!); return [el.textContent, s.width, s.backgroundColor, s.boxShadow.includes('inset')] })).toEqual(['In the background', '8px', 'rgba(0, 0, 0, 0)', true])
    await p.mouse.move(900, 300)
    // The footer keeps the bot's own words, and is nothing to press.
    const foot = p.locator('.meta-line')
    expect(await foot.textContent()).toMatch(/11% ⋅ 4 bg shells ⋅/)
    expect(await foot.locator('.link-button').count()).toBe(0)
    await p.locator('.strip-count').click()
    await expect.poll(() => p.locator('.wait-sections .job-entry').count()).toBe(4)
    await still(p, 'desktop-footer')
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: /^Agents/ }).first().click()
    await p.getByRole('tab', { name: /^Running/ }).click()
    const agents = p.locator('.agents-panel .ov-section')
    await expect.poll(() => agents.innerText()).toMatch(/In the background\s1[\s\S]*Trip to the coast[\s\S]*4 running/)
    // It is not one of those at work, and counts as none.
    expect(await agents.locator('.run-list .run-row').count()).toBe(0)
    await still(p, 'desktop-agents')
    await p.keyboard.press('Escape')
    await report({ running: true })
    await expect.poll(() => row.getAttribute('data-thread-activity')).toBe('busy')
    expect(await half()).toEqual({ at: open.at, full: true, open: false, halo: true })
    await expect.poll(() => p.locator('.status-line').innerText()).not.toContain('In the background')
    expect(await heardText(p.locator('.strip-count'))).toBe('4 running')
  } finally { await p.context().close() }
})

for (const mode of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${mode}: the open list stands as it is while the hub restarts, its machine back some seconds after`, async () => {
  items = fresh()
  at = f.demo.thread.id
  await report()
  const touch = mode === 'phone', p = await f.page(mode, {}, { touch, ios: touch })
  try {
    const hub = await hubGap(f, p, touch)
    await f.go(p, `#/c/${at}`)
    const count = p.locator('.strip-count')
    await (touch ? count.tap() : count.click())
    await p.locator('.wait-sections').getByRole('button', { name: /^Background shells 2/ }).waitFor()
    // Until the machine is there too, the hub has nobody to ask.
    let asks = 0
    await p.route('**/client/threads/*/background*', (r) => (++asks < 3 ? r.fulfill({ status: 503, json: { error: 'Its machine is not connected.' } }) : r.fallback()))
    const parts = '.wait-sections .queue-title, .wait-sections .wait-pending'
    expect(await hub.restart(parts)).toEqual(['Jobs, Subagents, Background shells'])
    await expect.poll(() => asks, { timeout: 12_000 }).toBeGreaterThan(3)
    expect(await p.locator(parts).allInnerTexts()).toEqual(['Jobs', 'Subagents', 'Background shells'])
  } finally { await p.context().close() }
}, 60_000)

for (const mode of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${mode}: opened for the first time as the hub leaves, the list does not say that the machine told nothing`, async () => {
  items = fresh()
  at = f.demo.thread.id
  await report()
  const touch = mode === 'phone', p = await f.page(mode, {}, { touch, ios: touch })
  try {
    const hub = await hubGap(f, p, touch)
    await f.go(p, `#/c/${at}`)
    const count = p.locator('.strip-count')
    await count.waitFor()
    expect((await hub.restart('.wait-failed', () => (touch ? count.tap() : count.click())))).toEqual([null])
    await p.locator('.wait-sections').getByRole('button', { name: /^Background shells 2/ }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

for (const mode of ['phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: in Agents its name, how many go on and where it is stand as in the other rows`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Trip to the bay ${mode}` })
  await thread.send('The first photos are on the map.')
  at = thread.id
  items = fresh()
  await report()
  const p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${at}`)
    if (mode === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    await openDashboardTab(p, 'Running', true)
    const row = p.locator('.agents-panel :is(.ov-item, .run-row)', { hasText: thread.name })
    await expect.poll(() => heardText(row.locator('.ov-line'))).toBe('4 running')
    const [name, count, where] = await row.evaluate((el) => ['.ov-title', '.ov-line', '.ov-where'].map((s) => el.querySelector(s)!.getBoundingClientRect().toJSON() as DOMRect))
    expect([Math.round(count!.left - name!.left), count!.top >= name!.bottom - 1, where!.left > count!.right, Math.abs(where!.top - count!.top) <= 1, where!.height < 24]).toEqual([0, true, true, true, true])
    await still(p, `${mode}-agents`)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('desktop: a row of either list ends at the same place, whether the list has a scrollbar or not', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Sort the beaches and wait' })
  await thread.send('I leave them running.')
  at = thread.id
  await holdsBack()
  await expect.poll(() => f.hub.sessions.summaryOf(thread.id)?.sendChoice).toBe(true)
  const p = await f.page('desktop')
  try {
    for (const [seq, n] of [2, 40].entries()) {
      items = many(n)
      await report()
      expect((await bot(`/hub/queues/${thread.id}`, 'PUT', { seq: seq + 1, merge_auto: false, sleep: null, left: [], items: Array.from({ length: n }, (_, i) => ({ id: `q-${i}`, from: { kind: 'agent', name: 'Relay' }, text: `Check the photos ${i}`, queuedAt: ago(n - i) })) })).status).toBe(200)
      await f.go(p, `#/c/${thread.id}`)
      await p.getByRole('button', { name: `${n} running · ${n} queued` }).click()
      const lists = p.locator('.wait-panel[data-open] .queue-rows')
      await expect.poll(() => lists.locator('.queue-row').count()).toBe(n)
      const shells = p.locator('.wait-panel').getByRole('button', { name: /^Background shells/ })
      if ((await shells.getAttribute('aria-expanded')) === 'false') await shells.click()
      await expect.poll(() => lists.count()).toBe(2)
      await expect.poll(() => lists.locator('.work-row').count()).toBe(n)
      expect(await lists.evaluateAll((all) => all.map((el) => {
        const panel = el.closest('.wait-panel')!.getBoundingClientRect(), row = el.querySelector('.work-row, .queue-row')!.getBoundingClientRect()
        return [Math.round(row.left - panel.left), Math.round(panel.right - row.right)]
      }))).toEqual([[9, 9], [9, 9]])
      expect(await p.locator('.wait-sections').evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(n > 2)
      await still(p, `both-lists-${n}`)
      await p.keyboard.press('Escape')
      await expect.poll(() => lists.count()).toBe(0)
    }
  } finally { await p.context().close() }
}, 60_000)

for (const width of [1440, 393, 320]) test.skipIf(!ready)(`${width}: as the time and the wake come, change and go nothing beside them leaps, and with all it can say the line has room`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Wait for the copy ${width}` })
  await thread.send('I look again when it is through.')
  at = thread.id
  await holdsBack()
  items = fresh()
  const touch = width < 768
  await report()
  const p = await f.page(touch ? { width, height: 844 } : 'desktop', {}, { touch, ios: touch, motion: true })
  try {
    await sleeps(true, true)
    await watchStarts(p)
    await f.go(p, `#/c/${at}`)
    const words = p.locator('.strip-open'), line = p.locator('.status-line')
    await wakes(words).waitFor()
    await p.getByRole('button', { name: '4 running · 1 queued' }).waitFor()
    await p.waitForTimeout(700)
    // Each in one piece, none on another or on the count, all over the box.
    const roomy = () => line.evaluate((el) => {
      const box = document.querySelector('.app .footer')!.getBoundingClientRect(), parts = [...el.querySelectorAll('.strip-open > :not([data-out]), .strip-count')].map((part) => part.getBoundingClientRect())
      return parts.every((a, i) => a.height < 23 && a.bottom <= box.top + 1 && parts.every((b, n) => n === i || a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5))
    })
    await watchLeaps(p, '.status-line', true)
    for (const [entry, seen] of [[takes(5.05, 8.2), '5 / ~8 mins'], [takes(35.05, 118), '35 mins / ~2 hrs'], [takes(17.05, 8), '17 mins'], [{}, null]] as const) {
      await report(entry)
      await expect.poll(async () => (await timeIn(words)).map(([, text]) => text)).toEqual(seen ? [seen] : [])
      await p.waitForTimeout(500)
      expect(await roomy(), String(seen)).toBe(true)
      // The words give way first. A row above is left for what has no room even then.
      expect(await wordsSeen(words), String(seen)).toEqual({ seen: width === 1440 || (width === 393 && !seen), rows: width === 320 && seen === '35 mins / ~2 hrs' ? 2 : 1 })
      await still(p, `line-${width}-${seen?.replace(/\W+/g, '-')}`)
    }
    // A sign and the time; the words, with what it waits for, for who hears it or rests on it.
    expect([await wakes(words).locator('svg').count(), await seenText(wakes(words))]).toEqual([1, expect.stringMatching(/^\d\d:\d\d$/)])
    expect(await heardText(wakes(words))).toMatch(/^Asleep until \d\d:\d\d · the copy$/)
    await sleeps(false, true)
    await expect.poll(() => wakes(words).count()).toBe(0)
    await sleeps(true, true)
    await wakes(words).waitFor()
    await p.waitForTimeout(500)
    expect(await roomy()).toBe(true)
    expect((await leaps(p)).found).toEqual([])
    await sleeps(true, false)
    await report(takes(5.05, 8.2))
    await expect.poll(async () => (await timeIn(words)).length).toBe(1)
    await expect.poll(() => wordsSeen(words)).toEqual({ seen: width > 320, rows: 1 })
    if (!touch) {
      await wakes(words).hover()
      await expect.poll(() => p.locator('.tip').innerText().catch(() => '')).toMatch(/^Asleep until \d\d:\d\d · the copy$/)
    }
    // Nor the first time after the line got another width.
    await report()
    await expect.poll(() => words.locator('.tally:not([data-tip^="Asleep"])').count()).toBe(0)
    await p.setViewportSize({ width: width + 24, height: p.viewportSize()!.height })
    await p.waitForTimeout(700)
    await watchLeaps(p, '.status-line', true)
    await report(takes(5.05, 8.2))
    await expect.poll(async () => (await timeIn(words)).length).toBe(1)
    await p.waitForTimeout(500)
    expect((await leaps(p)).found).toEqual([])
    await starts(p)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a line too narrow for all it says stays one line: its words give way to its signs, who hears it has them still, and they come back as there is room', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Wait for the narrow copy' })
  await thread.send('I look again when it is through.')
  at = thread.id
  await holdsBack()
  items = fresh().slice(0, 2)
  await report(takes(5.05, 8.2))
  await sleeps(true, false)
  const p = await f.page({ width: 393, height: 852 }, {}, { touch: true, ios: true, motion: true })
  try {
    await watchStarts(p)
    await f.go(p, `#/c/${at}`)
    const words = p.locator('.strip-open'), all = { seen: true, rows: 1 }, signs = { seen: false, rows: 1 }
    await wakes(words).waitFor()
    await p.waitForTimeout(700)
    expect(await wordsSeen(words)).toEqual(all)
    await watchLeaps(p, '.status-line', true)
    for (const [what, change, now] of [
      ['one waits in the queue', () => sleeps(true, true), signs], ['none waits', () => sleeps(true, false), all],
      ['a narrower phone', () => p.setViewportSize({ width: 375, height: 852 }), signs], ['a wider one', () => p.setViewportSize({ width: 440, height: 852 }), all],
    ] as const) {
      await change()
      await expect.poll(() => wordsSeen(words), { message: what }).toEqual(now)
      await p.waitForTimeout(400)
      expect(await p.getByRole('button', { name: /^In the background\s*Running for 5 minutes, about 8 expected\s*Asleep until \d\d:\d\d · the copy$/ }).count(), what).toBe(1)
      // With the window's own edge the count goes along.
      if (what === 'none waits') expect((await leaps(p)).found).toEqual([])
      await starts(p, what)
    }
    // Its words red and what stands beside them green, and how many run and how many wait: none is ever painted over another. A
    // script finds them together also as they are not (gives-way.browser.test.ts).
    await p.setViewportSize({ width: 393, height: 852 })
    await p.addStyleTag({ content: `.strip-open > strong, .strip-open > strong *, .strip-count > .tally, .strip-count > .tally * { color: #f00 !important }
      .strip-open > :not(strong), .strip-open > :not(strong) *, .strip-count > .tally ~ .tally, .strip-count > .tally ~ .tally * { color: #0f0 !important }` })
    await neverOver(p, (await p.locator('.status-line').boundingBox())!, (on) => sleeps(true, on), { columns: true })
  } finally { await p.context().close() }
  // To a pointer the dots say what their words said, and nothing where the agent works or those stand beside them.
  const narrow = await f.page({ width: 360, height: 800 })
  try {
    await f.go(narrow, `#/c/${at}`)
    const words = narrow.locator('.strip-open'), dots = narrow.locator('.status-line .run-mark'), tip = () => narrow.locator('.tip:not(.out)').allInnerTexts()
    await expect.poll(() => wordsSeen(words)).toEqual({ seen: false, rows: 1 })
    await dots.hover()
    await expect.poll(tip).toEqual(['In the background'])
    await report({ running: true, startedAt: Date.now() })
    await expect.poll(tip).toEqual([])
    await report()
    await expect.poll(() => wordsSeen(words)).toEqual({ seen: true, rows: 1 })
    await narrow.mouse.move(200, 300)
    await dots.hover()
    await narrow.waitForTimeout(600)
    expect(await tip()).toEqual([])
  } finally { await narrow.context().close() }
}, 90_000)

for (const mode of ['phone', 'tablet'] as const) test.skipIf(!ready)(`${mode}: on the agent's card the wake stands under what goes on, all of it is seen whole, and nothing leaps as it or the time comes, grows and goes`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Sleep on the copy ${mode}` })
  await thread.send('I look again when it is through.')
  at = thread.id
  await holdsBack()
  items = fresh().slice(0, 2)
  await report()
  await sleeps(false, false)
  const p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch: true, ios: true, motion: true })
  try {
    await f.go(p, `#/c/${at}`)
    await p.locator('.chat-header .chat-title').tap()
    const card = p.locator('.agent-now'), time = async () => (await timeIn(card)).slice(1).map(([, text]) => text)
    await card.locator('.tally').waitFor()
    await p.waitForTimeout(700)
    /** Where each stands in the card, the lines of the title, and whether something is past its edge. */
    const stands = () => card.evaluate((el) => {
      const at = el.getBoundingClientRect(), room = el.querySelector('.agent-under')!.getBoundingClientRect(), title = el.querySelector<HTMLElement>('b')!, all = [...el.querySelectorAll('.tally')]
      return { lines: title.offsetHeight / 20, cut: all.some((one) => one.getBoundingClientRect().right > room.right + 0.5), at: [title, ...all].map((one) => { const r = one.getBoundingClientRect(); return [r.left - at.left, r.top - at.top].map(Math.round) }) }
    })
    await watchLeaps(p, '.app', true)
    await sleeps(true, false, 'the copy of all the pictures')
    await wakes(card).waitFor()
    await p.waitForTimeout(500)
    const [title, count, wake] = (await stands()).at as [number[], number[], number[]]
    expect(await stands()).toEqual({ lines: 1, cut: false, at: [title, count, [count[0], count[1]! + 18]] })
    for (const [entry, seen] of [[takes(5.05, 8.2), '5 / ~8 mins'], [takes(35.05, 118), '35 mins / ~2 hrs'], [{}, null]] as const) {
      await report(entry)
      await expect.poll(time).toEqual(seen ? [seen] : [])
      await p.waitForTimeout(500)
      expect(await stands(), String(seen)).toEqual({ lines: 1, cut: false, at: [title, count, ...(seen ? [[count[0]! + 34, count[1]]] : []), wake] })
      await still(p, `${mode}-card-${seen?.replace(/\W+/g, '-')}`)
    }
    await sleeps(false, false)
    await expect.poll(() => wakes(card).count()).toBe(0)
    await p.waitForTimeout(500)
    expect((await leaps(p)).found).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
