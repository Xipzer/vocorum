// The sidebar's marks on thread rows: a thread whose agent the chat calls working has the busy mark
// (the same live state, working.ts), and every mark stays through a theme switch, in every theme.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

const check = test.skipIf(!behaviour)
let f: Awaited<ReturnType<typeof startFold>>
beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 60_000)
afterAll(async () => f?.stop())

const mark = (p: import('playwright-core').Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`).getAttribute('data-thread-activity')

check('sidebar search reports an empty list even when a thread you left matches the filter', async () => {
  const p = await f.page('desktop')
  try {
    const left = await f.demo.kimaki.threads.create({ name: 'Departure chart' })
    await left.send('Leaving at noon')
    await rewriteState(p, s => ({ ...s, left_threads: [left.id] }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const field = p.getByLabel('Search sessions')
    const list = p.locator('.sidebar .channel-list')
    const status = list.getByRole('status')
    await field.fill('Unknown project')
    expect(await status.innerText()).toContain('No matching channels or threads')
    await field.fill('website')
    await list.locator(`[data-nav="${f.demo.website.id}"]`).waitFor()
    expect(await status.count()).toBe(0)
    await field.fill('Departure chart')
    await p.getByRole('button', { name: 'Filter threads by status' }).click()
    await p.getByRole('menuitemcheckbox', { name: 'Failed', exact: true }).click()
    await p.keyboard.press('Escape')
    expect(await list.locator('[data-nav]').count()).toBe(0)
    await status.getByRole('button', { name: 'Show all statuses' }).click()
    expect(await field.inputValue()).toBe('Departure chart')
    expect(await status.innerText()).toContain('No matching channels or threads')
    await field.press('Escape')
    await list.locator(`[data-nav="${f.demo.website.id}"]`).waitFor()
    expect(await status.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const [name, size, touch] of [['a phone', 'phone', true], ['a computer', 'desktop', false]] as const) check(`${name}: words that no channel and no thread has go on into Search from the list`, async () => {
  const said = await f.demo.website.send(`The harbour lamp is out, says ${name}`)
  const p = await f.page(size, {}, { touch, ios: touch })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (touch) await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar .channel-list').locator(`[data-nav="${f.demo.website.id}"]`).first().waitFor()
    await p.getByLabel('Search sessions').fill('harbour lamp')
    const on = p.locator('.sidebar .channel-list').getByRole('status').getByRole('button', { name: 'Search messages' })
    await (touch ? on.tap() : on.click())
    await expect.poll(() => p.getByRole('searchbox', { name: 'Search messages' }).or(p.locator('input[aria-label="Search messages"]')).first().inputValue()).toBe('harbour lamp')
    await p.locator('.search-results, .side-panel, .search-page').getByText(said.content).first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

check('a thread whose agent is in a live run, with nothing posted yet, has the busy mark as the chat has its line', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Thinking only' })
  await t.send('Started.\n-# *kimaki ⋅ main ⋅ 3s ⋅ 2% ⋅ claude-opus-5-5*')
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  // Read and idle, it is not listed (it waits behind "N older"), and nothing calls it busy.
  await expect.poll(() => p.locator(`.channel-list [data-nav="${t.id}"][data-thread-activity="busy"]`).count()).toBe(0)
  // The machine's bot reports its run as it reasons (docs/live-runs.md): no message, no typing.
  const r = await fetch(`${f.hub.localUrl}/hub/live/${t.id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq: 1, run: 'run-1', reasoning: { block: 'b1', offset: 0, text: 'Reading the sidebar code' }, tools: [] }) })
  expect(r.status).toBe(200)
  await f.go(p, `#/c/${t.id}`)
  await p.locator('.typing', { hasText: 'is working' }).or(p.getByText(/is working/)).first().waitFor()
  await expect.poll(() => mark(p, t.id)).toBe('busy')
  await p.context().close()
})

check('every mark stays through a theme switch, and is drawn in every theme', async () => {
  const busy = await f.demo.kimaki.threads.create({ name: 'Busy through themes' })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await busy.sendTyping()
  await busy.send('-# ┣ shell _pnpm test_')
  const marks = () => p.locator('.channel-list [data-thread-activity]').evaluateAll((els) => els.map((el) => [el.getAttribute('data-nav'), el.getAttribute('data-thread-activity'), getComputedStyle(el, '::after').backgroundColor]))
  await expect.poll(async () => (await marks()).some(([id, a]) => id === busy.id && a === 'busy')).toBe(true)
  // Who waits for him is only known with the overview, which may still be on its way: the list of marks is whole then.
  await expect.poll(async () => (await marks()).some(([, a]) => a === 'waiting')).toBe(true)
  const before = (await marks()).map(([id, a]) => `${id}:${a}`)
  for (const theme of ['Dark', 'Ash', 'Onyx', 'Light', 'Vocorum']) {
    const box = p.locator('.footer [contenteditable], .footer textarea').first()
    await box.click()
    await box.fill('/theme')
    await p.locator('.commands [role=option], [role=listbox] [role=option]').first().waitFor()
    await box.press('Enter')
    const radio = p.locator('.vcard').getByRole('radio', { name: theme, exact: true })
    if (!(await radio.count())) { await p.keyboard.press('Escape'); continue }
    await radio.click()
    await p.keyboard.press('Escape')
    const now = await marks()
    expect(now.map(([id, a]) => `${id}:${a}`)).toEqual(before)
    // Drawn: a colour, not transparent.
    for (const [, , colour] of now) expect(colour).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
  }
  await p.context().close()
})
