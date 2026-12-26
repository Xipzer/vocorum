// Asked, a list of Agents (Asked.tsx): what he asked and what became of it, his word on one, and one found by its words.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Ask } from '../src/asks-types.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })
const H = 3_600_000
async function open(size: Size, touch: boolean, inThread = false) {
  const p = await f.page(size, {}, { ios: touch, touch })
  const at = (h: number) => Date.now() - h * H, thread = f.demo.thread.id, other = f.demo.kimaki.id
  const ask = (n: number, words: string, state: Ask['state'], h: number, more: Partial<Ask> = {}): Ask => ({ id: `s1:${n}`, machine: 'workstation', thread, title: 'Review the cover', message_id: '103', words, state, at: at(h), changed: at(h / 2), ...more })
  let asks: Ask[] = [
    ask(1, 'The letter should have a bigger first line, and the date belongs on the right', 'waiting-you', 3, { note: 'Two sizes are drawn. Pick one of them and it goes out tomorrow' }),
    ask(2, 'Can we have the shop open an hour earlier on Saturdays?', 'open', 1, { title: 'Shop hours' }),
    ask(3, 'Send the prices to Sam', 'queued', 2, { thread: other, title: 'kimaki' }),
    ask(4, 'Every picture on the page should load before the text jumps, on a phone too, and please look at the ones with a frame, those were the worst of all of them last week', 'doing', 5, { note: 'Site speed works on it: frames keep their place now, the gallery is next' }),
    ask(5, 'The fence needs paint', 'waiting-agent', 26, { title: 'Garden', changed: at(25), note: 'Waits for the yard thread, which has the brush' }),
    ask(6, 'Make the total stay still when a coupon is added', 'done', 28, { title: 'Shop checkout', note: 'Live since noon, looked at on a phone' }),
    ask(7, 'yes, go on', 'done', 29, { note: 'answered' }),
    ask(8, 'A second gate at the back', 'not-doing', 50, { title: 'Garden', note: 'There is a wall behind it' }),
    ...Array.from({ length: 8 }, (_, i) => ask(20 + i, `Small thing number ${i + 1}`, 'done', 60 + i, { note: 'Done and read back' })),
  ]
  const said: unknown[] = []
  await p.route('**/client/asks**', async (r) => {
    const one = new URL(r.request().url()).searchParams.get('thread')
    if (r.request().method() === 'GET') return r.fulfill({ json: { asks: asks.filter((a) => !one || a.thread === one), missing: [] } })
    const { state } = r.request().postDataJSON() as { state: Ask['state'] }, id = decodeURIComponent(r.request().url().split('/').at(-1)!)
    said.push([id, state])
    asks = asks.map((a) => (a.id === id ? { ...a, state, note: 'Your own word', changed: Date.now() } : a))
    return r.fulfill({ json: { ask: asks.find((a) => a.id === id) } })
  })
  await rewriteState(p, (s) => ({ ...s, features: [...(s.features ?? []), 'asks'] }))
  await f.go(p, `#/c/${inThread ? thread : other}`)
  if (inThread) return { p, said }
  if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
  await openDashboardTab(p, 'Asked', touch)
  await p.locator('.asked-row').first().waitFor()
  return { p, said }
}
const heads = (p: Page) => p.locator('.asked h3').evaluateAll((all) => all.map((e) => e.textContent))

for (const [size, touch] of [['desktop', false], ['phone', true]] as const) test.skipIf(!behaviour)(`${size}: what is open first, then what was done; his own word on one, and one found again`, async () => {
  const { p, said } = await open(size, touch), press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  try {
    expect(await heads(p)).toEqual(['Waits for you 1', 'Not started 2', 'Being worked on 2', 'Done 10'])
    expect(await p.locator('.asked').innerText()).not.toContain('yes, go on')
    // What stood still for a day says so, and what was turned down is not green.
    expect(await p.locator('.asked-row', { hasText: 'The fence needs paint' }).locator('.asked-from').innerText()).toBe('No news for a day. Garden')
    expect(await p.locator('.asked-row', { hasText: 'A second gate' }).locator('.st').getAttribute('class')).toBe('st idle')
    // The rows' words are not cut at the panel's edge.
    expect(await p.locator('.agents-panel .panel-body').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    const row = p.locator('.asked-row', { hasText: 'an hour earlier' }), at = () => row.evaluate((e) => e.getBoundingClientRect().top)
    // The menu is still on its way to the height of the list that came.
    await row.scrollIntoViewIfNeeded()
    await expect.poll(async () => { const was = await at(); await p.waitForTimeout(120); return (await at()) - was }).toBe(0)
    const top = await at()
    await press(row.getByRole('button', { name: /^Done: / }))
    await expect.poll(() => row.innerText()).toContain('Your own word')
    expect(await at()).toBe(top)
    await press(row.getByRole('button', { name: /^Still open: / }))
    await row.getByRole('button', { name: /^Done: / }).waitFor()
    expect(said).toEqual([['s1:2', 'done'], ['s1:2', 'open']])
    if (touch) expect(await row.locator('.asked-settle').evaluate((e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2 + 5; return [[-21, 0], [21, 0], [0, -20], [0, 21]].map(([l, t]) => document.elementFromPoint(x + l!, y + t!) === e) })).toEqual([true, true, true, true])
    await p.getByRole('searchbox', { name: 'Find what you asked' }).fill('coupon')
    await expect.poll(() => heads(p)).toEqual(['Done 1'])
    await p.getByRole('searchbox', { name: 'Find what you asked' }).fill('elephant')
    await p.getByText('Nothing like that').waitFor()
    await p.getByRole('searchbox', { name: 'Find what you asked' }).fill('gallery')
    await press(p.locator('.asked-row .today-main').first())
    await expect.poll(() => p.url()).toContain(f.demo.thread.id)
  } finally { await p.context().close() }
}, 60_000)

async function ofThread(p: Page, touch: boolean) {
  const title = p.locator('.chat .chat-header .chat-title').first()
  if (touch) {
    await title.tap()
    await p.getByRole('button', { name: 'More options' }).tap()
  } else await title.click({ button: 'right' })
  const item = p.locator('.sheet-item', { hasText: /^What you asked$/ })
  await (touch ? item.tap() : item.click())
  await p.locator('.asked-row').first().waitFor()
}
for (const [size, touch] of [['desktop', false], ['phone', true]] as const) test.skipIf(!behaviour)(`${size}: a thread's menu has what was asked in it, and nothing of another`, async () => {
  const { p } = await open(size, touch, true)
  try {
    await ofThread(p, touch)
    expect(await heads(p)).toEqual(['Waits for you 1', 'Not started 1', 'Being worked on 2', 'Done 10'])
    expect(await p.locator('.asked').innerText()).not.toContain('Send the prices')
    // Its own name on each row says nothing here.
    expect(await p.locator('.asked-row', { hasText: 'an hour earlier' }).locator('.asked-from').count()).toBe(0)
    const row = p.locator('.asked-row .today-main', { hasText: 'an hour earlier' })
    await (touch ? row.tap() : row.click())
    expect(p.url()).toContain(f.demo.thread.id)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!stills)('stills', async () => {
  for (const [name, size, touch] of [['desktop', 'desktop', false], ['phone', 'phone', true], ['narrow', { width: 320, height: 640 }, true]] as Array<[string, Size, boolean]>) {
    const { p } = await open(size, touch, true)
    await ofThread(p, touch); await p.waitForTimeout(900); await still(p, `asked-here-${name}`)
    await p.context().close()
  }
  for (const [name, size, touch] of [['desktop', 'desktop', false], ['phone', 'phone', true], ['narrow', { width: 320, height: 640 }, true]] as Array<[string, Size, boolean]>) {
    const { p } = await open(size, touch)
    await p.waitForTimeout(700); await still(p, `asked-${name}`)
    await p.locator('.agents-panel .panel-body').evaluate((e) => { e.scrollTop = 480 }); await p.waitForTimeout(400); await still(p, `asked-${name}-more`)
    await p.context().close()
  }
}, 120_000)
