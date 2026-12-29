// The parts of the list over a thread's message box (web/src/WaitSection.tsx): one heading and one air for all of them, in
// every combination; which stand open, and that what a person folds is folded on all his devices.
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import sharp from 'sharp'
import type { Page } from 'playwright-core'
import { atRest, ready, shots, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold, thread = '', epoch = '', seq = 0, queued = 0
type Item = { id: string; kind: 'shell' | 'task'; title: string; startedAt: number; line?: string; lineAt?: number }
let items: Item[] = []
/** What the machine was asked and has not said yet, while it is to be silent. */
let held: string[] | null = null
const bot = async (path: string, method: string, body: unknown) => {
  const r = await fetch(`${f.origin}/hub/${path}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(r.ok, path).toBe(true)
  return r
}
const ago = (min: number) => Date.now() - min * 60_000
const PARTS = ['queue', 'jobs', 'subagents', 'shells'] as const
type Part = (typeof PARTS)[number]
const TITLE = { queue: 'Prompt queue', jobs: 'Jobs', subagents: 'Subagents', shells: 'Background shells' }
const SHELLS = ['cd ~/code/garden; sed -i \'s/red/green', 'cd ~/code/garage; export PA', 'Paint rocks, ferns and moss apart', 'Finish the harbour: walls, lights, sign', 'Start check, lamps, timing, icons', 'Compare both maps', 'Read the place of each photo', 'Make small copies for the map', 'Sort the photos of the beach', 'Watch for new photos', 'Build the tip', 'Count the trees', 'Draw the coast again', 'Check the bridges', 'Pack the sounds', 'Measure the roads', 'Render the night']
const TASKS = ['Find photos that show the same beach', 'Review the harbour']
const JOBS = [['Bake the terrain', 412, 960, 'tiles'], ['Upload the sounds', 38, 64, 'files']] as const
const ASKS = ['Then look at the harbour lights.', 'And make the bridges wider.', 'Tell me when the night is done.']
let jobsOn = false
/** The thread has these, and no others. */
async function has(parts: readonly Part[], n = { queue: 3, shells: 5 }, queue: Record<string, unknown> = {}) {
  items = [
    ...(parts.includes('subagents') ? TASKS.map((title, i) => ({ id: `ses_${i}`, kind: 'task' as const, title, startedAt: ago(9 + i), line: 'Reading the album', lineAt: ago(0) })) : []),
    ...(parts.includes('shells') ? SHELLS.slice(0, n.shells).map((title, i) => ({ id: `sh_${i}`, kind: 'shell' as const, title, startedAt: ago(20 + i * 2) })) : []),
  ]
  const jobs = parts.includes('jobs')
  if (jobs) for (const [i, [label, value, max, unit]] of JOBS.entries()) await bot(`jobs/${thread}/job-${i}`, 'PUT', { label, value, max, unit })
  else if (jobsOn) for (const i of JOBS.keys()) await bot(`jobs/${thread}/job-${i}`, 'PUT', { state: 'done' })
  jobsOn = jobs
  await bot(`queues/${thread}`, 'PUT', { seq: ++queued, merge_auto: false, sleep: null, left: [], items: parts.includes('queue') ? ASKS.slice(0, n.queue).map((text, i) => ({ id: `q-${i}`, from: { kind: 'person', name: 'Sam', userId: f.owner }, text, queuedAt: ago(3 - i), ...(i === 1 && { from: { kind: 'agent', name: 'Relay' }, text: '3 messages as one', parts: ['The lamps are up.', 'The pier is short.', 'The sign is missing.'].map((said, n) => ({ id: `part-${n}`, from: { kind: 'agent', name: 'Relay' }, text: said, queuedAt: ago(4 - n) })) }), ...(i === 0 && queue) })) : [] })
  await bot('activity', 'PUT', { epoch, seq: ++seq, threads: [{ id: thread, running: false, workers: false, waiting: false, ...(items.length && { background: items.length }) }] })
}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  f.demo.bot.on('raw' as never, ((p: { t: string; d: { request: string } }) => { if (p.t !== 'THREAD_BACKGROUND') return; if (held) held.push(p.d.request); else void bot(`background/${p.d.request}`, 'PUT', { items }) }) as never)
  epoch = ((await (await bot('hello', 'POST', { features: ['live', 'delivery', 'activity-v1', 'thread-background'] })).json()) as { activityEpoch: string }).activityEpoch
  const made = await f.demo.kimaki.threads.create({ name: 'Draw the island' })
  thread = made.id
  await made.send('The harbour stands. Next are the bridges.')
  await waitFor(() => f.hub.sessions.summaryOf(thread)?.sendChoice === true)
}, 90_000)
beforeEach(async () => { if (ready) for (const [list, open] of [['queue', true], ['jobs', true], ['subagents', false], ['shells', false]] as const) await f.hub.store.setOpenList(f.owner, list, open) })
afterAll(async () => { if (f) await f.stop() })

const SIZES = [['desktop', false], ['tablet', true], ['phone', true]] as const
const at = (size: string, touch: boolean, motion?: true) => f.page(size === 'tablet' ? { width: 1024, height: 1366 } : size as 'phone' | 'desktop', {}, { touch, ios: touch, ...(motion && { motion }) })
const press = (p: Page, touch: boolean, name: string | RegExp) => { const l = p.locator('.wait-panel').getByRole('button', { name }); return touch ? l.tap() : l.click() }
async function opened(p: Page, touch: boolean, parts: number) {
  await f.go(p, `#/c/${thread}`)
  const count = p.locator('.strip-count')
  await (touch ? count.tap() : count.click())
  await expect.poll(() => p.locator('.wait-section:not(.wait-pending)').count()).toBe(parts)
  await atRest(p)
}
const still = async (p: Page, name: string) => { if (process.env['WAIT_SHOTS']) { fs.mkdirSync(shots, { recursive: true }); await atRest(p); await p.screenshot({ path: `${shots}/${name}.png` }) } }
/** Each part from the top: its name, whether it is open, the air over and under its name, and what lies between the end of its heading and of itself. */
const air = (p: Page) => p.evaluate(() => {
  const list = document.querySelector('.wait-sections')!, panel = document.querySelector('.wait-panel')!.getBoundingClientRect(), top = panel.top + 1, right = panel.right - 1
  list.scrollTop = 0
  let end = top
  return [...list.querySelectorAll('.wait-section')].map((s) => {
    const r = s.getBoundingClientRect(), head = s.querySelector('.queue-head')!.getBoundingClientRect(), name = s.querySelector('.queue-title')!.getBoundingClientRect(), button = s.querySelector('.queue-merge')?.getBoundingClientRect()
    const gap = r.top - end
    end = r.bottom
    const round = (v: number) => Math.round(v * 10) / 10
    return { name: s.querySelector('.queue-title')!.textContent, open: s.querySelector('.fold-box')!.hasAttribute('data-open'), over: round(name.top - r.top - s.clientTop), under: round(head.bottom - name.bottom), button: button && [round(button.top - r.top - s.clientTop), round(head.bottom - button.bottom), round(right - button.right)], gap: round(gap), rest: round(r.bottom - head.bottom) }
  })
})

test.skipIf(!ready)('a phone: what is open makes room for words that take one line more in a narrower window', async () => {
  await has(['queue'])
  const p = await at('phone', true)
  try {
    await opened(p, true, 1)
    const words = p.locator('.queue-auto-sub'), high = () => words.evaluate((el) => el.clientHeight), was = await high()
    /** How far the last of it is from the end of its fold, and the fold from the end of its part. */
    const ends = () => words.evaluate((el) => { const b = (at: string) => el.closest(at)!.getBoundingClientRect().bottom; return [Math.round(b('.fold-box') - b('.queue-auto')), Math.round(b('.wait-section') - b('.fold-box'))] })
    const before = await ends()
    await p.setViewportSize({ width: 320, height: 844 })
    await expect.poll(high).toBeGreaterThan(was)
    await expect.poll(ends, { timeout: 3000 }).toEqual(before)
  } finally { await p.context().close() }
}, 60_000)

for (const [size, touch] of SIZES) test.skipIf(!ready)(`${size}: the same air over and under each heading, whatever stands beside it, folded and open`, async () => {
  await has(PARTS)
  const p = await at(size, touch)
  try {
    await opened(p, touch, 4)
    const seen = new Set<string>()
    let was: readonly Part[] = PARTS
    for (let set = 1; set < 16; set++) {
      const parts = PARTS.filter((_, i) => set & (1 << i))
      // Never without any, which puts the list away.
      await has([...new Set([...was, ...parts])])
      await has(was = parts)
      await expect.poll(() => p.locator('.wait-section .queue-title').allTextContents(), { timeout: 8000 }).toEqual(parts.map((x) => TITLE[x]))
      for (const open of parts.length === 1 ? [true] : [true, false]) {
        for (const x of parts) {
          const b = p.locator('.wait-panel').getByRole('button', { name: TITLE[x] })
          if (parts.length > 1 && (await b.getAttribute('aria-expanded')) !== String(open)) await (touch ? b.tap() : b.click())
          if (parts.length > 1) await expect.poll(() => b.getAttribute('aria-expanded')).toBe(String(open))
        }
        await atRest(p)
        const all = await air(p)
        if (set === 1) { expect(await p.locator('.queue-part').count()).toBe(3); await still(p, `${size}-queue`) }
        expect(all.map((s) => s.open)).toEqual(parts.map(() => open))
        for (const s of all) {
          seen.add(`${s.over} ${s.under}`)
          expect(s.gap, s.name!).toBe(0)
          // Merge has the list's own room over, under and beside it.
          expect(s.button, s.name!).toEqual(open && s.name === TITLE.queue ? [8, 8, 8] : undefined)
          if (open) expect(s.rest).toBeGreaterThan(30)
          else expect(s.rest).toBe(0)
        }
      }
    }
    // One measure in all of them, and it is the same on both sides.
    expect(seen.size, [...seen].join(', ')).toBe(1)
    const [over, under] = [...seen][0]!.split(' ').map(Number)
    expect(over).toBeCloseTo(under!, 0)
    expect(over).toBeGreaterThanOrEqual(10)
  } finally { await p.context().close() }
}, 90_000)

for (const [size, touch] of SIZES) test.skipIf(!ready)(`${size}: the line between two parts is as far from one edge as from the other`, async () => {
  await has(PARTS)
  const p = await at(size, touch)
  try {
    await opened(p, touch, 4)
    const line = await p.evaluate(() => {
      const r = document.querySelectorAll('.wait-section')[1]!.getBoundingClientRect(), panel = document.querySelector('.wait-panel')!.getBoundingClientRect()
      return { x: panel.left + 1, y: Math.round(r.top), width: panel.width - 2, height: 1 }
    })
    const row = async (y: number) => sharp(await p.screenshot({ clip: { ...line, y } })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const drawn = await row(line.y), ground = await row(line.y + 4), wide = drawn.info.width
    const lit = Array.from({ length: wide }, (_, x) => x).filter((x) => [0, 1, 2].some((c) => Math.abs(drawn.data[x * 3 + c]! - ground.data[x * 3 + c]!) > 4))
    expect(lit.length).toBeGreaterThan(wide - 24)
    expect(Math.abs(lit[0]! - (wide - 1 - lit.at(-1)!))).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

for (const [size, touch] of SIZES) test.skipIf(!ready)(`${size}: what needs him stands open, the rest is its name and number; what he opens is open on his other device, and stays so`, async () => {
  await has(PARTS, { queue: 3, shells: 17 })
  const p = await at(size, touch), other = await at('desktop', false)
  try {
    await opened(p, touch, 4)
    const heads = (q: Page) => q.locator('.wait-panel .wait-name').evaluateAll((all) => all.map((b) => [(b as HTMLElement).innerText.replace(/\s+/g, ' ').trim(), b.getAttribute('aria-expanded')]))
    expect(await heads(p)).toEqual([['Prompt queue 3', 'true'], ['Jobs 2', 'true'], ['Subagents 2', 'false'], ['Background shells 17', 'false']])
    expect(await p.locator('.work-row').count()).toBe(0)
    await still(p, `${size}-first`)
    await opened(other, false, 4)
    // The whole heading presses, and every one is as tall as a finger.
    const shells = p.locator('.waiting-shells .wait-name'), box = (await shells.boundingBox())!
    expect(box.height).toBe(48)
    expect(box.width).toBeGreaterThan((await p.locator('.wait-panel').boundingBox())!.width - 20)
    await (touch ? p.touchscreen.tap(box.x + box.width - 12, box.y + 4) : p.mouse.click(box.x + box.width - 12, box.y + 4))
    await expect.poll(() => p.locator('.waiting-shells .work-row').count()).toBe(17)
    await expect.poll(() => heads(other)).toEqual([['Prompt queue 3', 'true'], ['Jobs 2', 'true'], ['Subagents 2', 'false'], ['Background shells 17', 'true']])
    await atRest(p)
    // Its rows came into sight, under their heading, and no command is among them.
    const seen = await p.evaluate(() => { const l = document.querySelector('.wait-sections')!.getBoundingClientRect(), row = document.querySelectorAll('.waiting-shells .job-entry')[1]!.getBoundingClientRect(); return row.bottom <= l.bottom && document.querySelector('.waiting-shells .queue-head')!.getBoundingClientRect().top >= l.top - 1 })
    expect(seen).toBe(true)
    const names = await p.locator('.waiting-shells .job-label').allTextContents()
    expect(names.slice(0, 3)).toEqual(['Edit files in garden', 'Command in garage', 'Paint rocks, ferns and moss apart'])
    // One list scrolls, no list in it.
    expect(await p.locator('.wait-sections').evaluate((el) => [el.scrollHeight > el.clientHeight, [...el.querySelectorAll('*')].filter((c) => /auto|scroll/.test(getComputedStyle(c).overflowY)).length])).toEqual([true, 0])
    await still(p, `${size}-shells`)
    await press(p, touch, /^Prompt queue/)
    await press(p, touch, /^Background shells/)
    await expect.poll(() => heads(other)).toEqual([['Prompt queue 3', 'false'], ['Jobs 2', 'true'], ['Subagents 2', 'false'], ['Background shells 17', 'false']])
    // Folded, it has nothing the keyboard or a reader could still find, nor its Merge.
    await expect.poll(() => p.locator('.queue-row').count()).toBe(0)
    expect(await p.locator('.queue-merge').count()).toBe(0)
    await p.reload()
    await opened(p, touch, 4)
    expect((await heads(p)).map(([, open]) => open)).toEqual(['false', 'true', 'false', 'false'])
  } finally { await p.context().close(); await other.context().close() }
}, 60_000)

test.skipIf(!ready)('what failed in a folded part is said in its heading, and nothing where nothing did', async () => {
  await has(PARTS, undefined, { undelivered: 'the thread is archived' })
  const p = await at('phone', true)
  try {
    await opened(p, true, 4)
    expect(await p.locator('.wait-trouble').count()).toBe(0)
    for (const name of [/^Prompt queue/, /^Jobs/]) await press(p, true, name)
    await expect.poll(() => p.locator('.wait-trouble').allTextContents()).toEqual(['1 not delivered'])
    await p.locator('.wait-panel').getByRole('button', { name: 'Prompt queue 3 1 not delivered', exact: true }).waitFor()
    await still(p, 'phone-trouble')
  } finally { await p.context().close() }
})

test.skipIf(!ready)('the only part stands open with nothing to fold, and does not fold under him when another comes', async () => {
  await has(['shells'])
  const p = await at('phone', true)
  try {
    await opened(p, true, 1)
    expect(await p.locator('.wait-panel [aria-expanded]:not(.job-line)').count()).toBe(0)
    expect(await p.locator('.work-row').count()).toBe(5)
    await still(p, 'phone-one')
    await has(['jobs', 'shells'])
    const shells = p.locator('.wait-panel').getByRole('button', { name: /^Background shells/ })
    await shells.waitFor()
    expect(await shells.getAttribute('aria-expanded')).toBe('true')
    await shells.tap()
    await expect.poll(() => shells.getAttribute('aria-expanded')).toBe('false')
  } finally { await p.context().close() }
})

for (const [size, touch] of SIZES) test.skipIf(!ready)(`${size}: what is not told yet has the boxes of what comes, and opened again the list is there at once`, async () => {
  await has(['shells'], { queue: 0, shells: 4 })
  items = items.map((x) => ({ ...x, line: '812 of 1204', lineAt: ago(1) }))
  held = []
  const tells = async () => { const all = held ?? []; held = null; for (const id of all) await bot(`background/${id}`, 'PUT', { items }) }
  const p = await at(size, touch)
  try {
    await f.go(p, `#/c/${thread}`)
    const count = p.locator('.strip-count'), turn = () => (touch ? count.tap() : count.click())
    // Each line of it: where it stands in the panel and how high it is, and where the last column ends.
    const lines = () => p.locator('.wait-panel').evaluate((panel) => {
      const at = panel.getBoundingClientRect()
      return [`panel ${at.height}`, ...[...panel.querySelectorAll('.queue-head, .queue-title, .job-line, .job-label, .work-line, .work-age')].map((el) => { const r = el.getBoundingClientRect(); return `${el.classList[0]} ${(r.top - at.top).toFixed(1)} ${r.height.toFixed(1)} ${el.matches('.work-age') ? (at.right - r.right).toFixed(1) : (r.left - at.left).toFixed(1)}` })]
        // What is known of it now begins after its name, on a wide screen.
        .map((x) => (panel.hasAttribute('data-phone') ? x : x.replace(/^(work-line \S+ \S+) .*/, '$1')))
    })
    await turn()
    await p.locator('.wait-pending .job-line').first().waitFor()
    await atRest(p)
    const before = await lines()
    expect(before.length).toBe(3 + 4 * 4)
    await still(p, `${size}-not-told`)
    await tells()
    await expect.poll(() => p.locator('.wait-pending').count()).toBe(0)
    await atRest(p)
    expect(await lines()).toEqual(before)
    held = []
    await turn()
    await p.locator('.wait-panel').waitFor({ state: 'detached' })
    await turn()
    await p.locator('.wait-panel[data-open]').waitFor()
    expect([await p.locator('.wait-pending').count(), await p.locator('.work-row').count()]).toEqual([0, 4])
  } finally { await tells(); await p.context().close() }
}, 60_000)

for (const [size, touch] of SIZES) test.skipIf(!ready)(`${size}: where the machine does not say what runs, that is told where the parts' names begin`, async () => {
  await has(['queue', 'shells'], { queue: 2, shells: 4 })
  const p = await at(size, touch)
  try {
    await p.route('**/client/threads/*/background', (r) => r.fulfill({ status: 503, json: { message: 'No answer' } }))
    await opened(p, touch, 1)
    await p.locator('.wait-panel').getByText('The machine did not say what runs.').waitFor()
    await atRest(p)
    await still(p, `${size}-not-said`)
    const left = (selector: string) => p.locator(selector).first().evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getBoundingClientRect().left) })
    expect(await left('.wait-failed .not-loaded > span')).toBe(await left('.waiting-queue .queue-title, .wait-section .queue-title'))
  } finally { await p.context().close() }
})

for (const [size, touch] of SIZES) test.skipIf(!ready)(`${size}: a part opens and folds in one even motion, the panel standing on the count`, async () => {
  await has(PARTS, { queue: 2, shells: 4 })
  const p = await at(size, touch, true)
  try {
    await opened(p, touch, 4)
    for (const way of ['opens', 'folds'] as const) {
      await p.evaluate(() => {
        const w = window as unknown as { seen: number[][]; on: boolean }
        w.seen = []; w.on = true
        // After the picture: before it the list has not made the room yet that holds what was pressed, and nobody sees it so.
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = () => { const r = document.querySelector('.wait-panel')!.getBoundingClientRect(); w.seen.push([r.height, r.bottom, document.querySelector('.waiting-shells .fold-box')!.getBoundingClientRect().height, performance.now()]) }
        const look = () => { port2.postMessage(0); if (w.on) requestAnimationFrame(look) }
        requestAnimationFrame(look)
      })
      await press(p, touch, /^Background shells/)
      await p.waitForTimeout(700)
      const seen = await p.evaluate(() => { const w = window as unknown as { seen: number[][]; on: boolean }; w.on = false; return w.seen })
      expect(new Set(seen.map(([, bottom]) => Math.round(bottom! * 2))).size, way).toBe(1)
      const heights = seen.map(([h]) => h!), rows = seen.map(([, , h]) => h!), whole = Math.max(...rows)
      expect(whole).toBeGreaterThan(100)
      // One way only, and the panel moves with the rows from the first frame to the last.
      for (const list of [heights, rows]) for (let i = 1; i < list.length; i++) expect((list[i]! - list[i - 1]!) * (way === 'opens' ? 1 : -1), `${way} at frame ${i}`).toBeGreaterThanOrEqual(-0.6)
      // On its way for a time, not from one frame to the next (a busy computer draws few of them).
      const on = seen.filter(([, , h]) => h! > 2 && h! < whole - 2), from = seen.findIndex(([, , h]) => Math.abs(h! - rows[0]!) > 2)
      const steps = seen.slice(from, from + on.length + 1).map(([, , , t], i) => t! - seen[from + i - 1]![3]!)
      if (Math.max(...steps) < 34) expect(on.length, `${way}, the longest frame ${Math.round(Math.max(...steps))} ms`).toBeGreaterThan(2)
    }
  } finally { await p.context().close() }
})

// So it is for one whose phone or computer has much to do at that moment.
for (const [size, touch] of SIZES) test.skipIf(!ready)(`${size}: a part that is folded in one picture leaves the panel as it stood, with what was pressed in its place`, async () => {
  await has(PARTS, { queue: 2, shells: 4 })
  const p = await at(size, touch, true)
  try {
    await opened(p, touch, 4)
    await press(p, touch, /^Background shells/)
    const box = p.locator('.waiting-shells .fold-box').first()
    await expect.poll(() => box.getAttribute('data-rest')).not.toBeNull()
    await atRest(p)
    await p.addStyleTag({ content: '.fold-box { transition-duration: 1ms !important; }' })
    const stands = () => p.evaluate(() => [document.querySelector('.wait-panel')!.getBoundingClientRect().height, document.querySelector('.waiting-shells')!.getBoundingClientRect().top])
    await p.locator('.waiting-shells').getByRole('button', { name: /^Background shells/ }).scrollIntoViewIfNeeded()
    await atRest(p)
    const stood = await stands()
    await p.evaluate(() => {
      const w = window as unknown as { seen: number[][] }, { port1, port2 } = new MessageChannel()
      w.seen = []
      port1.onmessage = () => { w.seen.push([document.querySelector('.wait-panel')!.getBoundingClientRect().height, document.querySelector('.waiting-shells')!.getBoundingClientRect().top]) }
      const look = () => { port2.postMessage(0); requestAnimationFrame(look) }
      requestAnimationFrame(look)
    })
    await press(p, touch, /^Background shells/)
    await expect.poll(() => box.evaluate((el) => el.firstElementChild!.childElementCount)).toBe(0)
    await p.waitForTimeout(400)
    const seen = await p.evaluate(() => (window as unknown as { seen: number[][] }).seen)
    for (const i of [0, 1]) expect(Math.max(...seen.map((at) => Math.abs(at[i]! - stood[i]!))), i ? 'the heading' : 'the panel').toBeLessThan(1)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a part turned round on its way goes on from where it is', async () => {
  await has(PARTS, { queue: 2, shells: 4 })
  const p = await at('phone', true, true)
  try {
    await opened(p, true, 4)
    await press(p, true, /^Background shells/)
    const box = p.locator('.waiting-shells .fold-box').first(), whole = () => box.evaluate((el) => el.hasAttribute('data-rest') ? el.clientHeight : 0)
    await expect.poll(whole).toBeGreaterThan(100)
    const high = await whole()
    // Slower, so that it is on its way as it is pressed again, however busy the computer is.
    await p.addStyleTag({ content: ':root { --panel-in: 1500ms !important; --panel-out: 1500ms !important }' })
    await press(p, true, /^Background shells/)
    await expect.poll(() => box.evaluate((el) => el.clientHeight)).toBeLessThan(high - 10)
    await p.evaluate(() => { const w = window as any, el = document.querySelector('.waiting-shells .fold-box')!; w.seen = []; const look = () => { w.seen.push(el.getBoundingClientRect().height); requestAnimationFrame(look) }; look() })
    await press(p, true, /^Background shells/)
    await expect.poll(whole, { timeout: 5000 }).toBe(high)
    const seen = await p.evaluate(() => (window as any).seen as number[]), turn = seen.indexOf(Math.min(...seen))
    // Back up in steps, not whole from one frame to the next.
    expect(seen.slice(turn).filter((h) => h > seen[turn]! + 2 && h < high - 2).length).toBeGreaterThan(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('with reduced motion a part comes into sight as it opens, and no more as a row in it does', async () => {
  await has(PARTS)
  const p = await f.page({ width: 1100, height: 520 }, {}, {})
  try {
    await opened(p, false, 4)
    const list = p.locator('.wait-sections'), part = p.locator('.waiting-shells'), row = part.locator('.work-row').first()
    const past = (el: ReturnType<Page['locator']>) => el.evaluate((el) => el.getBoundingClientRect().bottom - el.closest('.wait-sections')!.getBoundingClientRect().bottom)
    await press(p, false, /^Background shells/)
    await expect.poll(() => part.locator('.work-row').count()).toBe(5)
    await expect.poll(() => past(part)).toBeLessThanOrEqual(1)
    expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    const stood = (await row.boundingBox())!.y
    await row.locator('.job-line').click()
    await row.locator('.job-report').waitFor()
    await p.waitForTimeout(300)
    expect((await row.boundingBox())!.y).toBeCloseTo(stood, 0)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('the keyboard walks the headings, and folds and opens them', async () => {
  await has(PARTS)
  const p = await at('desktop', false)
  try {
    await opened(p, false, 4)
    await press(p, false, /^Prompt queue/)
    await press(p, false, /^Jobs/)
    await p.locator('.wait-sections').focus()
    for (const name of PARTS) {
      await p.keyboard.press('Tab')
      expect(await p.evaluate(() => document.activeElement!.querySelector('.queue-title')?.textContent)).toBe(TITLE[name])
    }
    await p.keyboard.press('Enter')
    await expect.poll(() => p.locator('.waiting-shells .work-row').count()).toBe(5)
    await p.keyboard.press('Space')
    await expect.poll(() => p.locator('.waiting-shells .work-row').count()).toBe(0)
    expect(await p.locator('.wait-panel h3').count()).toBe(4)
  } finally { await p.context().close() }
})
