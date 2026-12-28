// Today, the first list of Agents (Today.tsx): what waits, what failed, what is worked on and what got done, a line each.
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
const FOOTER = '-# *shop ⋅ main ⋅ 2m 30s ⋅ 31% ⋅ model*'
const make = (name: string) => f.demo.website.threads.create({ name }) as Promise<ThreadChannel>
const say = async (to: ThreadChannel, ...lines: string[]) => { for (const line of lines) await to.send(line) }
let checkout: ThreadChannel
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  const done = [['Nightly copy', 'The copy of last night is whole and was read back once'], ['Photo library', 'Two pictures of the same moment show as one, and the older one is kept beside it with its own date and place'], ['Site speed', 'Pictures load only when they come into view']]
  for (const [name, text] of done) await say(await make(name!), '-# ┣ bash _Run the tests_', `${text}. More of it below.`, FOOTER)
  checkout = await make('Shop checkout')
  await say(checkout, 'The basket keeps its things over night', FOOTER, '-# ┣ edit _total.ts_', 'The total no longer jumps when a coupon is added', FOOTER)
  const search = await make('Shop search')
  await say(search, '-# ┣ bash _Run the tests_')
  await fetch(`${f.origin}/hub/jobs/${search.id}/tests`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Filter stays after Back', value: 41, max: 60, unit: 'tests' }) })
  await say(await make('Letter layout'), '-# ┣ edit _letter.css_')
  // One moment, after all that was said: counted back from each reading, a quick one put it below what was done before.
  const at = Date.now()
  f.hub.extensions.push({ id: 'yard', outcomes: async () => [{ thread: checkout.id, at, text: 'The total no longer jumps when a coupon is added', state: 'live' }] })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const press = (p: Page, touch: boolean, sel: ReturnType<Page['locator']>) => (touch ? sel.tap() : sel.click())
async function open(p: Page, touch: boolean) {
  // One that ended two days ago and was never opened.
  await p.route('**/client/overview*', async (r) => {
    const reply = await (await r.fetch()).json() as { sessions: object[] }
    await r.fulfill({ json: { ...reply, sessions: [...reply.sessions, { id: '123456789012345675', title: 'Tidy the changelog', state: 'done', project: 'shop', machine: null, since: new Date(Date.now() - 2 * 86_400_000).toISOString(), lastMessageId: '123456789012345699' }] } })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
  await press(p, touch, p.locator('.agents-button:visible').first())
  await press(p, touch, p.getByRole('tab', { name: 'Today' }))
  await p.locator('.today-row', { hasText: 'Shop checkout' }).waitFor()
}
const section = (p: Page, name: string) => p.locator(`.today section[aria-label="${name}"]`)
const lines = (p: Page, name: string) => section(p, name).locator('.today-row').evaluateAll((all) => all.map((e) => `${e.querySelector('.today-title')!.textContent} | ${e.querySelector('.today-text')!.textContent}`))

for (const [size, touch] of [['desktop', false], ['phone', true]] as const) test.skipIf(!behaviour)(`${size}: everything on one list; a line opens its thread, its arrow the rest of the day`, async () => {
  const p = await f.page(size, {}, { ios: touch })
  try {
    await open(p, touch)
    expect(await p.locator('.agents-panel [role=tab]').evaluateAll((all) => all.map((e) => e.firstChild!.textContent!.trim()))).toEqual(['Today', 'Running', 'Waiting', 'Failed', 'Scheduled'])
    expect(await lines(p, 'Needs you')).toEqual(['Fix footer on short turns | Which strategy should I use for the migration?'])
    // The sessions and the day are two answers.
    await expect.poll(() => lines(p, 'Working now'), { timeout: 10_000 }).toEqual(['Letter layout | edit letter.css', 'Shop search | Filter stays after Back: 41 of 60 tests'])
    expect(await lines(p, 'Done today')).toEqual(['Shop checkout | liveThe total no longer jumps when a coupon is added', 'Site speed | Pictures load only when they come into view', expect.stringMatching(/^Photo library \| Two pictures/), 'Nightly copy | The copy of last night is whole and was read back once'])
    const old = p.locator('.today :is(.ov-item, .run-row)')
    expect(await old.locator('.ov-title').evaluateAll((all) => all.map((e) => e.firstChild!.textContent))).toEqual(['Tidy the changelog'])
    if (!touch) await old.hover()
    await press(p, touch, old.getByRole('button', { name: 'Dismiss' }).first())
    await old.waitFor({ state: 'detached' })
    await press(p, touch, p.locator('.agents-panel .cm-toast').getByRole('button', { name: 'Undo' }))
    await old.waitFor()
    // Nothing on a phone's width is wider than the panel.
    expect(await p.locator('.agents-panel .panel-body').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    const row = p.locator('.today-row', { hasText: 'Shop checkout' }), more = row.getByRole('button', { name: 'Earlier today in Shop checkout' })
    // The arrow, the mark and, at the row's end, the time stand on the middle of its two lines.
    expect(await row.evaluate((e) => { const mid = (el: Element) => { const b = el.getBoundingClientRect(); return b.top + b.height / 2 }; return ['.today-more svg', '.st', ...(matchMedia('(pointer: coarse)').matches ? [] : ['.today-time'])].filter((q) => Math.abs(mid(e.querySelector(q)!) - mid(e)) > 1.1) })).toEqual([])
    // The arrow is a finger's size: 44 by 44, and nothing of the line's own press in it.
    if (touch) expect(await more.evaluate((e) => { const r = e.closest('.today-row')!.getBoundingClientRect(), x = r.right, y = r.top; return [[1, 22], [43, 22], [22, 1], [22, 43]].map(([l, t]) => document.elementFromPoint(x - l!, y + t!) === e) })).toEqual([true, true, true, true])
    await press(p, touch, more)
    await expect.poll(() => p.locator('.today-earlier .today-text').allTextContents()).toContain('The basket keeps its things over night')
    await press(p, touch, more)
    await p.locator('.today-earlier').waitFor({ state: 'detached' })
    await press(p, touch, p.locator('.today-row', { hasText: 'Site speed' }).locator('.today-main'))
    await expect.poll(() => p.locator('.messages:visible').last().innerText()).toContain('Pictures load only when they come into view')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a wait is as old as the question on its line, on Today as on Waiting', async () => {
  const p = await f.page('desktop'), ago = (h: number) => new Date(Date.now() - h * 3_600_000 - 60_000).toISOString()
  try {
    let asked = ''
    // Its page of questions stands there since this morning, what it asks in the thread for an hour.
    await p.route('**/client/overview*', async (r) => {
      const reply = await (await r.fetch()).json() as { sessions: Array<{ id: string; state: string; since: string }> }
      for (const s of reply.sessions) if (s.state === 'waiting') { asked = s.id; s.since = ago(1) }
      await r.fulfill({ json: reply })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await expect.poll(() => asked).not.toBe('')
    await rewriteState(p, (s) => ({ ...s, forms: [{ thread_id: asked, id: 'questions', title: 'Seven questions', machine: 'workstation', v: 1, asks: 7, owed: 0, at: ago(7) }] as never }))
    await p.reload()
    await p.locator('.agents-button:visible').first().click()
    await p.getByRole('tab', { name: 'Today' }).click()
    await expect.poll(() => section(p, 'Needs you').locator('.today-time').allTextContents()).toEqual(['1h'])
    await p.getByRole('tab', { name: 'Waiting' }).click()
    await expect.poll(() => p.locator('.agents-panel :is(.ov-item, .run-row) .ov-age').allTextContents()).toEqual(['1h'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run that ends while the board is open is on it, and no reading goes on once it is closed', async () => {
  const p = await f.page('desktop')
  let asked = 0
  await p.route('**/client/today*', (r) => { asked++; return r.fallback() })
  try {
    await open(p, false)
    // A pointer that rests on the list holds it as it is.
    await p.mouse.move(900, 200)
    const boat = await make('Boat shed')
    await say(boat, 'The boat fits through the door', FOOTER)
    await expect.poll(async () => (await lines(p, 'Done today'))[0]?.startsWith('Boat shed') || (await lines(p, 'Done today'))[1]?.startsWith('Boat shed'), { timeout: 10_000 }).toBe(true)
    const main = p.locator('.today-row', { hasText: 'Boat shed' }).locator('.today-main')
    await main.hover(); await say(boat, 'The boat has a new name', FOOTER); await p.waitForTimeout(2000)
    expect(await main.innerText()).toContain('fits through the door')
    await p.mouse.move(900, 200)
    await expect.poll(() => main.innerText()).toContain('has a new name')
    await p.keyboard.press('Escape'); await p.locator('.agents-panel').waitFor({ state: 'detached' })
    const before = asked
    await say(boat, 'And it floats', FOOTER)
    await p.waitForTimeout(2500)
    expect(asked).toBe(before)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the day cannot be read: what waits and works stands, with a Retry for the rest', async () => {
  const p = await f.page('desktop')
  let broken = true
  await p.route('**/client/today*', (r) => (broken ? r.fulfill({ status: 500, json: { error: 'no' } }) : r.fallback()))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.agents-button').first().click(); await p.getByRole('tab', { name: 'Today' }).click()
    await p.getByText('Couldn\u2019t load what was done.').or(p.getByText("Couldn't load what was done.")).waitFor()
    expect((await lines(p, 'Needs you')).length).toBe(1)
    // How many there are is not known: no number, and not 0.
    expect(await p.locator('section[aria-label="Done today"] h3').innerText()).toBe('Done today')
    broken = false
    await p.locator('.today').getByRole('button', { name: 'Retry' }).click()
    await p.locator('.today-row', { hasText: 'Site speed' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!stills)('stills', async () => {
  for (const [name, size, touch] of [['desktop', 'desktop', false], ['phone', 'phone', true], ['narrow', { width: 320, height: 640 }, true]] as Array<[string, Size, boolean]>) {
    const p = await f.page(size, {}, { ios: touch, touch })
    await open(p, touch); await p.waitForTimeout(600); await still(p, `today-${name}`)
    await press(p, touch, p.getByRole('button', { name: 'Earlier today in Shop checkout' })); await p.waitForTimeout(700); await still(p, `today-${name}-open`)
    await p.context().close()
  }
}, 120_000)
