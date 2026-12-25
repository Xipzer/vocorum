// The channel list's threads: the hover card wraps a long name and shows the model with its
// maker and level; a right-click's Model and Reasoning submenus switch through the bot's /model;
// Ctrl and Shift clicks pick threads and one dialog moves them all to another model. A finger has
// no hover and no keys: a long press opens the row's sheet (the app's one sheet, a centred card on
// an iPad), which names the model and has Select, and then taps pick.
import type { CDPSession, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { snowflakeAt } from './journeys-kit.ts'
import { kimakiModel, seedThreads, type ModelCall } from './kimaki-model-bot.ts'
import { allOfIt } from './thread-menu.ts'

const check = test.skipIf(!behaviour)
let f: Awaited<ReturnType<typeof startFold>>
let calls: ModelCall[]
let ids: string[]

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  calls = await kimakiModel(f.demo)
  const threads = await seedThreads(f.demo, [
    { name: 'Lift every thread that fell back from Fable to Opus back by hand, with a name long enough to wrap', model: 'anthropic/claude-opus-5-5', level: 'high' },
    { name: 'Parity sweep', model: 'anthropic/claude-opus-5-5', level: 'high' },
    { name: 'Hover card', model: 'anthropic/claude-opus-5-5' },
    { name: 'Local eval', model: 'gpu-box/local-fast' },
  ])
  ids = threads.map((t) => t.id)
}, 60_000)
afterAll(async () => f?.stop())

const row = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
// A test's seeded threads can be behind #kimaki's "N older": unfold it.
const unfold = async (p: Page) => {
  const older = p.locator('.channel-list .channel.older[aria-label*="#kimaki"]')
  await row(p, ids[1]!).or(older).first().waitFor()
  if (await older.count()) await older.click()
  // The pointer leaves the rows that took the older row's place, as the tests below start from it resting nowhere.
  await p.mouse.move(900, 400)
}

for (const theme of ['vocorum','dark']) check(`hover reads a restored model without executing a command, ${theme}`, async () => {
  const [thread] = await seedThreads(f.demo, [{ name: 'Restored model', model: 'openai/gpt-6.3-astra', level: 'high' }])
  const p = await f.page('desktop', { theme })
  try {
    const writes: string[] = []
    p.on('request', r => { if (r.url().endsWith('/client/commands')) writes.push(r.method()) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (!await row(p, thread!.id).isVisible()) await unfold(p)
    await row(p, thread!.id).hover()
    const card = p.locator('.thread-peek')
    await card.waitFor()
    await expect.poll(() => card.locator('.thread-peek-model-name').textContent()).toBe('subq-savant-1.4')
    expect(await card.locator('.thread-peek-level').textContent()).toBe('max')
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/hover-${theme}.png`, animations: 'disabled' })
    await row(p, ids[1]!).hover()
    await expect.poll(() => p.locator('.thread-peek:not(.out) .thread-peek-model-name').textContent()).toBe('Claude Opus 5.5')
    expect(writes).toEqual([])
  } finally { await p.context().close() }
})

check('the hover card wraps a long name inside itself and names the model, its maker and level', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await unfold(p)
  await row(p, ids[0]!).hover()
  const card = p.locator('.thread-peek')
  await card.waitFor()
  await expect.poll(() => card.locator('.thread-peek-model-name').textContent()).toBe('Claude Opus 5.5')
  expect(await card.locator('.thread-peek-level').textContent()).toBe('high')
  expect(await card.locator('.provider-mark').getAttribute('aria-label')).toBe('Anthropic')
  const fits = await card.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const t = el.querySelector('.thread-peek-title')!.getBoundingClientRect()
    return { inside: r.right <= window.innerWidth && t.right <= r.right && el.scrollWidth <= el.clientWidth, lines: Math.round(t.height / 18) }
  })
  expect(fits.inside).toBe(true)
  expect(fits.lines).toBeGreaterThan(1)
  // No tooltip on top of it.
  expect(await p.locator('.tip').count()).toBe(0)
  await p.context().close()
})

check('unfolding "N older" with a still pointer opens no hover card on the row that took its place; a move into it does', async () => {
  const quiet = snowflakeAt(Date.now() - 30 * 86_400_000)
  await f.hub.twin.prisma.channel.create({ data: { id: quiet, guildId: f.demo.kimaki.guild.id, type: 11, name: 'Quiet for a month', parentId: f.demo.kimaki.id, ownerId: f.demo.bot.user!.id, createdAt: new Date(Date.now() - 30 * 86_400_000), lastMessageId: quiet } })
  await f.hub.store.setRead(f.owner, [[quiet, quiet]])
  f.hub.access.invalidate()
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const older = p.locator('.channel-list .channel.older[aria-label*="#kimaki"]')
  await older.waitFor()
  const box = (await older.boundingBox())!
  await p.mouse.move(box.x + 40, box.y + box.height / 2)
  await p.mouse.down()
  await p.mouse.up()
  await p.locator('.channel-list .channel.older', { hasText: 'Hide older' }).waitFor()
  // The pointer never moved: a row slid under it, and no card may come for that.
  await p.waitForTimeout(900)
  expect(await p.locator('.thread-peek').count()).toBe(0)
  // His own move inside that row is a hover, and the card comes.
  await p.mouse.move(box.x + 60, box.y + box.height / 2)
  await p.locator('.thread-peek').waitFor()
  await p.context().close()
})

for (const theme of ['vocorum', 'dark']) check(`Reasoning queries the current thread when its model is missing from autocomplete, ${theme}`, async () => {
  const p = await f.page('desktop', { theme })
  try {
    const [thread] = await seedThreads(f.demo, [{ name: 'Current model', model: 'openai/gpt-6.3-astra' }])
    const id = thread!.id
    const levels = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
    const writes: unknown[] = []
    await p.route('**/client/autocomplete', r => {
      const body = r.request().postDataJSON()
      if (body.focused !== 'variant') return r.continue()
      const current = body.channelId === id && body.options.every((o: { name: string }) => o.name === 'variant')
      return r.fulfill({ json: { choices: current ? levels.map(value => ({ name: value, value })) : [] } })
    })
    await p.route('**/client/commands', r => {
      writes.push(r.request().postDataJSON())
      return r.fulfill({ json: { acknowledged: true } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (!await row(p, id).isVisible()) await unfold(p)
    await row(p, id).click({ button: 'right' })
    await p.getByRole('menuitem', { name: /Model.*GPT-6.3 Astra/ }).waitFor()
    await p.getByRole('menuitem', { name: /^Reasoning/ }).hover()
    const menu = p.locator('.sheet-fly')
    // It opens at once on the level the app knows; the bot's levels fill it in place.
    await menu.getByRole('menuitemradio', { name: 'Max' }).waitFor()
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/effort-${theme}.png`, animations: 'disabled' })
    expect(await menu.getByRole('menuitemradio').allTextContents()).toEqual(['Default', 'Low', 'Medium', 'High', 'Xhigh', 'Max'])
    expect(writes).toEqual([])
    await menu.getByRole('menuitemradio', { name: 'High', exact: true }).click()
    await expect.poll(() => writes).toEqual([{ channelId: id, name: 'model', options: [
      { name: 'variant', type: 3, value: 'high' }, { name: 'scope', type: 3, value: 'session' },
    ] }])
  } finally { await p.context().close() }
})

for (const theme of ['vocorum', 'dark']) check(`model shortcuts keep API-only choices in searchable results, ${theme}`, async () => {
  const p = await f.page('desktop', { theme })
  try {
    const options = [
      { name: 'OpenAI · Old', value: 'openai/old', access: 'plan', released: 1 },
      { name: 'OpenAI · Metered', value: 'openai/metered', access: 'api', released: 12 },
      { name: 'OpenAI · Recent', value: 'openai/recent', access: 'plan', released: 11 },
      ...Array.from({ length: 9 }, (_, i) => ({ name: `Studio · Local ${i}`, value: `studio/local-${i}` })),
    ]
    let writes = 0
    await p.route('**/client/commands', r => { writes++; return r.fulfill({ json: { acknowledged: true } }) })
    await p.route('**/client/autocomplete', r => {
      const query = r.request().postDataJSON().options[0].value
      return r.fulfill({ json: { choices: query === 'legacy' ? [{ name: 'OpenAI · Legacy', value: 'openai/legacy', access: 'api' }] : options } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await unfold(p)
    await row(p, ids[1]!).click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Model/ }).hover()
    const fly = p.getByRole('menu', { name: 'Model', exact: true })
    const provider = fly.getByRole('menuitem', { name: 'OpenAI', exact: true })
    await provider.waitFor()
    expect(await fly.getByRole('menuitemradio').count()).toBe(0)
    await provider.hover()
    const rows = p.getByRole('menu', { name: 'OpenAI', exact: true }).getByRole('menuitemradio')
    await rows.first().waitFor()
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/picker-${theme}.png`, animations: 'disabled' })
    expect(await rows.count()).toBe(3)
    expect(await rows.first().textContent()).toContain('Recent')
    expect(await rows.last().textContent()).toContain('API key')
    expect(await fly.textContent()).not.toContain('Metered')
    await fly.getByText('Browse models').click()
    const search = p.getByRole('searchbox', { name: 'Search models' })
    await search.fill('legacy')
    const older = p.getByRole('radio', { name: /Legacy.*API key/ })
    await older.waitFor()
    await search.press('Enter')
    expect(writes).toBe(0)
    expect(await older.isVisible()).toBe(true)
  } finally { await p.context().close() }
})

for (const theme of ['vocorum', 'dark']) check(`provider navigation and personal shortcuts without changing the thread, ${theme}`, async () => {
  const p = await f.page('desktop', { theme })
  try {
    const before = calls.length
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await unfold(p)
    await p.evaluate(() => {
      const owner = localStorage.getItem('input:active')!
      localStorage.setItem(`model-picks:${owner}`, JSON.stringify(['missing/provider', 'google/gemini-4-pro', 'anthropic/claude-fable-5-2', 'anthropic/claude-fable-5-2']))
    })
    await row(p, ids[1]!).click({ button: 'right' })
    const model = p.getByRole('menuitem', { name: /^Model/ })
    await model.focus()
    await p.keyboard.press('ArrowRight')
    const menu = (name: string) => p.getByRole('menu', { name, exact: true })
    const focused = () => p.evaluate(() => document.activeElement?.textContent)
    await expect.poll(focused).toBe('Recently used')
    await p.keyboard.press('ArrowRight')
    await expect.poll(focused).toContain('Gemini')
    expect(await menu('Recently used').getByRole('menuitemradio').count()).toBe(2)
    await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('ArrowRight')
    await expect.poll(focused).toContain('Fable')
    expect(await menu('Frequently used').getByRole('menuitemradio').count()).toBe(1)
    await p.keyboard.press('Escape')
    await expect.poll(focused).toBe('Frequently used')
    await menu('Model').getByText('Anthropic', { exact: true }).hover()
    const provider = menu('Anthropic')
    await provider.getByRole('menuitemradio', { checked: true }).waitFor()
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/categories-${theme}.png`, animations: 'disabled' })
    const boxes = await p.locator('.sheet-fly').evaluateAll(els => els.map(e => e.getBoundingClientRect().toJSON()))
    expect(boxes.length).toBe(2)
    expect(boxes[1].left >= boxes[0].right || boxes[1].right <= boxes[0].left).toBe(true)
    expect(calls.length).toBe(before)
  } finally { await p.context().close() }
})

check('bot catalogue fields survive autocomplete, hub and search without a switch', async () => {
  const p = await f.page('desktop')
  const before = calls.length
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await unfold(p)
    await row(p, ids[1]!).click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Model/ }).hover()
    await p.locator('.sheet-fly').getByText('Browse models').click()
    await p.getByRole('searchbox', { name: 'Search models' }).fill('route-demo')
    await p.getByText('By key', { exact: true }).waitFor()
    expect(await p.locator('.bulk-model-row').allTextContents()).toEqual(['NewerPlan', 'OlderPlan', 'By keyAPI key'])
    expect(calls.length).toBe(before)
  } finally { await p.context().close() }
})

check('a right-click switches one thread through /model, keeping its level', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await unfold(p)
  await row(p, ids[1]!).click({ button: 'right' })
  await p.getByRole('menuitem', { name: /^Model/ }).hover()
  await p.getByRole('menuitem', { name: 'Anthropic', exact: true }).hover()
  const fable = p.locator('.sheet-fly').getByRole('menuitemradio', { name: 'Claude Fable 5.2' })
  await fable.click()
  await expect.poll(() => calls.at(-1)).toEqual({ channelId: ids[1], model: 'anthropic/claude-fable-5-2', variant: 'high', scope: 'session' })
  await row(p, ids[1]!).click({ button: 'right' })
  await p.getByRole('menuitem', { name: /^Reasoning/ }).hover()
  await p.locator('.sheet-fly').getByRole('menuitemradio', { name: 'Max' }).click()
  await expect.poll(() => calls.at(-1)).toEqual({ channelId: ids[1], model: 'anthropic/claude-fable-5-2', variant: 'max', scope: 'session' })
  await p.context().close()
})

check('Ctrl and Shift pick threads; one dialog moves them all, and Escape ends the selection', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await unfold(p)
  const before = calls.length
  await row(p, ids[0]!).click({ modifiers: ['Control'] })
  await row(p, ids[2]!).click({ modifiers: ['Shift'] })
  const picked = await p.locator('.channel-list .channel.picked').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['nav']))
  expect(picked.sort()).toEqual(ids.slice(0, 3).sort())
  // The bar stands whole inside the list's column: its end is not cut off at the column's edge.
  expect(await p.locator('.bulk-bar').evaluate((el) => el.getBoundingClientRect().right <= el.closest('.side-main')!.getBoundingClientRect().right)).toBe(true)
  // Its More is the list's own sheet, over the whole window: a click in the chat closes it, and the threads stay picked.
  await p.locator('.bulk-bar').getByRole('button', { name: 'More' }).click()
  await p.getByRole('menuitem', { name: 'Archive' }).waitFor()
  expect(await p.locator('.sheet-layer').evaluate((el) => el.getBoundingClientRect().width === window.innerWidth)).toBe(true)
  await p.mouse.click(900, 400)
  await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
  expect(await p.locator('.channel-list .channel.picked').count()).toBe(3)
  await p.locator('.bulk-bar').getByRole('button', { name: 'Change model and reasoning' }).click()
  await p.getByRole('radio', { name: /Claude Fable 5.2/ }).click()
  await p.getByRole('radio', { name: 'High' }).waitFor()
  await p.getByRole('button', { name: 'Change 3' }).click()
  await expect.poll(() => calls.length - before).toBe(3)
  expect(calls.slice(before).map((c) => [c.model, c.variant, c.scope])).toEqual(Array(3).fill(['anthropic/claude-fable-5-2', 'high', 'session']))
  expect(calls.slice(before).map((c) => c.channelId).sort()).toEqual(ids.slice(0, 3).sort())
  // The cards follow the bot's receipts. The dialog has gone first: Playwright scrolls to get at a row something covers,
  // and a card the list scrolls under stays away until the pointer moves again.
  await p.locator('.overlay').waitFor({ state: 'detached' })
  await row(p, ids[2]!).hover()
  await expect.poll(() => p.locator('.thread-peek-model-name').textContent()).toBe('Claude Fable 5.2')
  await p.keyboard.press('Escape')
  await expect.poll(() => p.locator('.channel-list .channel.picked').count()).toBe(0)
  await p.context().close()
})

check('a late model reply cannot replace the chosen reasoning, including on a partial retry', async () => {
  const p = await f.page('desktop')
  const before = calls.length
  let release = () => {}
  const delayed = new Promise<void>(resolve => { release = resolve })
  const first = 'claude-fable'
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await unfold(p)
    for (const id of ids.slice(0, 2)) await row(p, id).click({ modifiers: ['Control'] })
    await p.locator('.bulk-bar').getByRole('button', { name: 'Change model and reasoning' }).click()
    await p.route('**/client/autocomplete', async route => {
      if (route.request().postData()?.includes(first)) await delayed
      await route.continue()
    })
    const sent = p.waitForRequest(r => r.url().endsWith('/client/autocomplete') && !!r.postData()?.includes(first))
    await p.getByRole('radio', { name: /Claude Fable/ }).click()
    await sent
    await p.getByRole('radio', { name: /Gemini/ }).click()
    const low = p.getByRole('radio', { name: 'Low' })
    await low.click()
    const arrived = p.waitForResponse(r => r.url().endsWith('/client/autocomplete') && !!r.request().postData()?.includes(first))
    release()
    await (await arrived).finished()
    // Fail only the first attempt on one thread. The other must not run twice.
    let refuse = true
    await p.route('**/client/commands', route => {
      if (!refuse || route.request().postDataJSON().channelId !== ids[0]) return route.continue()
      refuse = false
      return route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } })
    })
    await p.getByRole('button', { name: 'Change 2' }).click()
    const again = p.getByRole('button', { name: 'Try again' })
    await again.waitFor()
    expect(await low.getAttribute('aria-checked')).toBe('true')
    expect(await p.getByRole('radio', { name: /Claude Fable/ }).isEnabled()).toBe(false)
    await again.click()
    await expect.poll(() => calls.length - before).toBe(2)
    expect(calls.slice(before)).toEqual([ids[1], ids[0]].map(channelId => ({ channelId, model: 'google/gemini-4-pro', variant: 'low', scope: 'session' })))
  } finally { release(); await p.context().close() }
}, 60_000)

check('an edited retry updates the current model and leaves the earlier footer intact', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Retry on another model' })
  const footer = await t.send('-# *main ⋅ 5s ⋅ claude-opus-5-5#high*')
  const text = '-# retrying <t:123:R>, at <t:123:f> (attempt 2): busy'
  const retry = await t.send(text)
  const model = () => f.hub.sessions.summaryOf(t.id)?.model
  await expect.poll(model).toEqual({ id: 'claude-opus-5-5', effort: 'high' })
  await retry.edit(`${text}\n-# Switched to GPT-6.3 Astra by Alex`)
  await expect.poll(model).toEqual({ id: 'GPT-6.3 Astra', name: 'GPT-6.3 Astra' })
  expect((await footer.fetch(true)).content).toBe(footer.content)
})

check('a public model switch survives new steps and a cold lookup without its private receipt', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Model after a switch' })
  await t.send('-# *using anthropic/claude-opus-5-5 high ⋅ build*')
  await t.send('-# Switched model to GPT-6.3 Astra (max)')
  await t.send('-# ┣ read _notes_')
  const model = () => f.hub.sessions.summaryOf(t.id)?.model
  const expected = { id: 'GPT-6.3 Astra', name: 'GPT-6.3 Astra', effort: 'max' }
  await expect.poll(model).toEqual(expected)
  for (let i = 0; i < 31; i++) await t.send(`step ${i}`)
  await f.hub.sessions.recompute(t.id)
  expect(model()).toEqual(expected)
  ;(f.hub.sessions as unknown as { models: Map<string, unknown> }).models.delete(t.id)
  await f.hub.sessions.recompute(t.id)
  await f.hub.sessions.focused(f.hub.options.config.ownerUserId, t.id)
  expect(model()).toEqual(expected)
})

check('an older line names the provider only once the thread is opened, not for every thread at a start', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Long local run' })
  await t.send('-# *using gpu-box/local-fast ⋅ build*')
  for (let i = 0; i < 31; i++) await t.send(`step ${i}`)
  await t.send('-# *main ⋅ 9m 2s ⋅ 40% ⋅ local-fast*')
  await expect.poll(() => f.hub.sessions.summaryOf(t.id)?.model?.id).toBe('local-fast')
  // As after a hub start: nothing kept in memory, and the recent chat names no provider.
  ;(f.hub.sessions as unknown as { models: Map<string, unknown> }).models.delete(t.id)
  await f.hub.sessions.recompute(t.id)
  expect(f.hub.sessions.summaryOf(t.id)?.model).toEqual({ id: 'local-fast' })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${t.id}`)
  await expect.poll(() => f.hub.sessions.summaryOf(t.id)?.model).toEqual({ id: 'local-fast', provider: 'gpu-box', agent: 'build' })
  await p.context().close()
})

// A finger held on a row until its sheet is open, then lifted.
async function hold(p: Page, cdp: CDPSession, id: string) {
  const b = (await row(p, id).boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
  await p.locator('.sheet-layer .sheet').waitFor()
  await p.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.waitForTimeout(500)
}

for (const [device, size] of [['a phone', 'phone'], ['an iPad', { width: 1376, height: 1032 }]] as const) {
  check(`${device}: a long press names the model and offers Select, taps then pick, and no hover card comes`, async () => {
    const p = await f.page(size, {}, { touch: true })
    const cdp = await p.context().newCDPSession(p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    // A phone shows the chat: back to its list.
    if (size === 'phone') await p.locator('.chat-header .menu').tap()
    await unfold(p)
    await row(p, ids[3]!).waitFor()
    const sheet = p.locator('.sheet-layer .sheet')
    // The row's sheet: the phone's from the bottom, the same sheet as a centred card on an iPad.
    await hold(p, cdp, ids[3]!)
    expect(await p.locator('.sheet-layer').getAttribute('class')).toBe(size === 'phone' ? 'sheet-layer phone' : 'sheet-layer phone tablet')
    expect(await sheet.getByRole('menuitem', { name: /^Model/ }).innerText()).toContain('local-fast')
    expect(await sheet.getByRole('menuitem', { name: /^Reasoning/ }).innerText()).toContain('Default')
    expect(await p.locator('.thread-peek').count()).toBe(0)
    // Open the provider before selecting a model. The active one is ticked.
    await sheet.getByRole('menuitem', { name: /^Model/ }).tap()
    await sheet.getByRole('menuitem', { name: 'gpu-box', exact: true }).tap()
    await sheet.getByRole('menuitemradio', { name: 'local-fast' }).waitFor()
    expect(await sheet.getByRole('menuitemradio', { name: 'local-fast' }).getAttribute('aria-checked')).toBe('true')
    expect(await p.locator('.sheet-layer').getAttribute('class')).toBe(size === 'phone' ? 'sheet-layer phone' : 'sheet-layer phone tablet')
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    // Select starts picking: a tap then adds a row instead of opening it.
    await hold(p, cdp, ids[3]!)
    await allOfIt(p)
    await sheet.getByRole('menuitem', { name: 'Select' }).tap()
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    const bar = p.locator('.bulk-bar')
    await expect.poll(() => bar.getByRole('status').textContent()).toBe('1 selected')
    const here = await p.evaluate(() => location.hash)
    await row(p, ids[2]!).tap()
    await expect.poll(() => bar.getByRole('status').textContent()).toBe('2 selected')
    expect(await p.evaluate(() => location.hash)).toBe(here)
    expect(await bar.evaluate((el) => { const r = el.getBoundingClientRect(), on = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return Boolean(on && el.contains(on)) && r.right <= window.innerWidth && r.bottom <= window.innerHeight })).toBe(true)
    // A long press on a picked row among others: the selection's own actions, in the same sheet.
    await hold(p, cdp, ids[2]!)
    expect(await sheet.locator('.sheet-title').innerText()).toBe('2 threads')
    expect(await sheet.getByRole('menuitem', { name: 'Change model and reasoning' }).count()).toBe(1)
    await sheet.getByRole('menuitem', { name: 'Clear selection' }).tap()
    await expect.poll(() => p.locator('.channel-list .channel.picked').count()).toBe(0)
    await expect.poll(() => bar.count()).toBe(0)
    await p.context().close()
  }, 60_000)
}

check('one Escape ends a selection though a hover card is up; alone, the card takes it and the chat stays unread', async () => {
  const p = await f.page('desktop')
  const card = p.locator('.thread-peek:not(.out)')
  // The card comes for the pointer's own move, once it rests.
  const peek = async () => {
    await p.mouse.move(900, 400)
    await p.waitForTimeout(400)
    await row(p, ids[2]!).hover()
    await card.waitFor()
  }
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await unfold(p)
    await row(p, ids[1]!).click({ modifiers: ['Control'] })
    await p.locator('.bulk-bar').waitFor()
    await peek()
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.channel-list .channel.picked').count()).toBe(0)
    await expect.poll(() => card.count()).toBe(0)
    // Messages of the chat, picked, and the focus nowhere in it.
    const main = p.locator('.app > .chat')
    await main.locator('.message .markdown').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Select Messages', exact: true }).click()
    await main.locator('.selection-dock').waitFor()
    await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await peek()
    await p.keyboard.press('Escape')
    await expect.poll(() => main.locator('.selection-dock').count()).toBe(0)
    await expect.poll(() => card.count()).toBe(0)
    // With nothing under it the card alone goes: the chat is not marked read by the same key.
    let marked = 0
    p.on('request', (r) => { if (r.method() !== 'GET' && /ack|read|seen/.test(r.url())) marked++ })
    await peek()
    await p.keyboard.press('Escape')
    await expect.poll(() => card.count()).toBe(0)
    await p.waitForTimeout(300)
    expect(marked).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

check("the list's bar keeps its own size and corners, apart from the bar that stands where a chat's message box stood", async () => {
  for (const [size, touch] of [[{ width: 1440, height: 900 }, false], [{ width: 1376, height: 1032 }, true]] as const) {
    const p = await f.page(size, {}, { touch })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await unfold(p)
      await row(p, ids[3]!).click({ modifiers: ['Control'] })
      const bar = p.locator('.bulk-bar')
      await bar.waitFor()
      expect(await bar.evaluate((el) => [el.getBoundingClientRect().height, getComputedStyle(el).borderRadius]), `${size.width}`).toEqual([46, '8px'])
    } finally { await p.context().close() }
  }
}, 60_000)

for (const [device, size, gap] of [['a computer', 'desktop', 6], ['a phone', 'phone', 12]] as const) {
  check(`${device}: the list's unread pill stands clear above the selection's bar, and the bar inside the list's own edges`, async () => {
    // Enough channels under the threads that the last lies below the fold, and something unread in it.
    const { guildId } = f.hub.options.config
    const category = (await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: f.demo.kimaki.id } })).parentId
    let last = ''
    for (let i = 0; i < 30; i++) last = (await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `${size}-room-${String(i).padStart(2, '0')}`, parentId: category })).id
    const p = await f.page(size)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.locator('.chat-header .menu').tap()
    await unfold(p)
    await p.locator('.channel-list .channel', { hasText: `${size}-room-00` }).waitFor()
    await p.locator('.channel-list').evaluate((el) => { el.scrollTop = 0 })
    await f.hub.twin.simulateUserMessage({ channelId: last, userId: f.hub.options.config.botUserId, content: 'a note below the fold' })
    const pill = p.locator('.list-pill-dock.bottom .list-pill')
    await pill.waitFor()
    if (size === 'phone') {
      await hold(p, await p.context().newCDPSession(p), ids[3]!)
      await allOfIt(p)
      await p.locator('.sheet-layer .sheet').getByRole('menuitem', { name: 'Select' }).tap()
    } else await row(p, ids[3]!).click({ modifiers: ['Control'] })
    const bar = p.locator('.bulk-bar')
    await bar.waitFor()
    const edges = (el: Element) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) } }
    // Above the bar by the gap it keeps from the user panel, not on it.
    await expect.poll(async () => (await bar.evaluate(edges)).top - (await pill.evaluate(edges)).bottom).toBe(gap)
    // A phone's bar starts and ends where the list's search row does; a computer's inside its column.
    const [b, search, column] = [await bar.evaluate(edges), await p.locator('.sidebar .thread-search-tools').evaluate(edges), await p.locator('.sidebar .side-main').evaluate(edges)]
    if (size === 'phone') expect([b.left, b.right]).toEqual([search.left, search.right])
    else expect(b.left >= column.left && b.right <= column.right).toBe(true)
    // The selection over, the pill is back over the user panel.
    await p.keyboard.press('Escape')
    await expect.poll(() => bar.count()).toBe(0)
    await expect.poll(async () => (await p.locator('.sidebar > .user-panel').evaluate(edges)).top - (await pill.evaluate(edges)).bottom).toBe(gap)
    await p.context().close()
  }, 90_000)
}
