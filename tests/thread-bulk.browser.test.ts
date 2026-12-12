// The channel list's threads: the hover card wraps a long name and shows the model with its
// maker and level; a right-click's Model and Reasoning submenus switch through the bot's /model;
// Ctrl and Shift clicks pick threads and one dialog moves them all to another model. A finger has
// no hover and no keys: a long press opens the row's sheet (the app's one sheet, a centred card on
// an iPad), which names the model and has Select, and then taps pick.
import type { CDPSession, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { kimakiModel, seedThreads, type ModelCall } from './kimaki-model-bot.ts'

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
// The seeded threads are read and idle, so they wait behind #kimaki's "N older": unfold it.
const unfold = async (p: Page) => {
  await p.locator('.channel-list .channel.older[aria-label*="#kimaki"]').click()
  // The pointer leaves the rows that took the older row's place, as the tests below start from it resting nowhere.
  await p.mouse.move(900, 400)
}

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
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const older = p.locator('.channel-list .channel.older[aria-label*="#kimaki"]')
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

check('a right-click switches one thread through /model, keeping its level', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await unfold(p)
  await row(p, ids[1]!).click({ button: 'right' })
  await p.getByRole('menuitem', { name: /^Model/ }).hover()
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
  // The cards follow the bot's receipts.
  await row(p, ids[2]!).hover()
  await expect.poll(() => p.locator('.thread-peek-model-name').textContent()).toBe('Claude Fable 5.2')
  await p.keyboard.press('Escape')
  await expect.poll(() => p.locator('.channel-list .channel.picked').count()).toBe(0)
  await p.context().close()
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
    // Model is a sheet of its own there, the one in use ticked.
    await sheet.getByRole('menuitem', { name: /^Model/ }).tap()
    await sheet.getByRole('menuitemradio', { name: 'local-fast' }).waitFor()
    expect(await sheet.getByRole('menuitemradio', { name: 'local-fast' }).getAttribute('aria-checked')).toBe('true')
    expect(await p.locator('.sheet-layer').getAttribute('class')).toBe(size === 'phone' ? 'sheet-layer phone' : 'sheet-layer phone tablet')
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    // Select starts picking: a tap then adds a row instead of opening it.
    await hold(p, cdp, ids[3]!)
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
