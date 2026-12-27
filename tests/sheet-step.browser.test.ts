// A phone's menu that leads to another (Model, then a maker's models): one sheet that changes what it holds. It closed
// all the way before the next came up, and the chat flashed bright in between (seen in pictures at 60 a second).
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel, seedThreads, type ModelCall } from './kimaki-model-bot.ts'

let f: Fold, calls: ModelCall[], ids: string[]
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  calls = await kimakiModel(f.demo)
  ids = (await seedThreads(f.demo, ['One sheet, phone', 'One sheet, iPad', 'One sheet, still'].map((name) => ({ name, model: 'anthropic/claude-opus-5-5', level: 'high' })))).map((t) => t.id)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const sheet = (p: Page) => p.locator('.sheet-layer .sheet')
/** Every frame from now: the sheets there are, the top of the one, and how dark what is behind it is. */
const film = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __film: Array<{ sheets: number; same: boolean; top: number; foot: number; dim: number }> }, first = document.querySelector('.sheet-layer .sheet')
  w.__film = []
  const look = () => {
    const all = document.querySelectorAll<HTMLElement>('.sheet-layer'), el = all[0]?.querySelector('.sheet'), r = el?.getBoundingClientRect()
    w.__film.push({ sheets: all.length, same: el === first, top: Math.round(r?.top ?? -1), foot: Math.round((r?.bottom ?? 0) - innerHeight), dim: all[0] ? Number(getComputedStyle(all[0], '::before').opacity) : 0 })
    requestAnimationFrame(look)
  }
  look()
})
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { __film: Array<{ sheets: number; same: boolean; top: number; foot: number; dim: number }> }).__film)

test.skipIf(!behaviour)('phone: Model, a maker and back to the chat: one sheet the whole way, and the model is set', async () => {
  const id = ids[0]!, p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${id}`)
    await p.getByRole('button', { name: /^Change model/ }).filter({ visible: true }).last().tap()
    const maker = sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true })
    await maker.waitFor()
    await p.waitForTimeout(700)
    const before = (await sheet(p).boundingBox())!.y
    await film(p)
    await maker.tap()
    await sheet(p).getByRole('menuitemradio', { name: 'Claude Fable 5.2' }).waitFor()
    await p.waitForTimeout(700)
    const frames = await filmed(p), after = (await sheet(p).boundingBox())!.y
    expect(frames.every((x) => x.sheets === 1 && x.same), 'the same one sheet in every frame').toBe(true)
    expect(Math.min(...frames.map((x) => x.dim)), 'the chat behind it stays as dark').toBe(1)
    // It goes from the one height to the other: never past either, and not in one leap.
    const [low, high] = [Math.min(before, after), Math.max(before, after)]
    expect(high - low, 'the two menus are not as tall').toBeGreaterThan(20)
    for (const x of frames) { expect(x.top).toBeGreaterThanOrEqual(low - 2); expect(x.top).toBeLessThanOrEqual(high + 2) }
    expect(new Set(frames.map((x) => x.top)).size).toBeGreaterThan(3)
    expect(await sheet(p).locator('.sheet-title').innerText()).toBe('Anthropic')
    await sheet(p).getByRole('menuitemradio', { name: 'Claude Fable 5.2' }).tap()
    await expect.poll(() => calls.filter((c) => c.channelId === id).at(-1)?.model).toBe('anthropic/claude-fable-5-2')
    await sheet(p).waitFor({ state: 'detached' })
    // The bot's own line says it there and stays: no notice says the same over the chat.
    await p.locator('.model-receipt', { hasText: 'Claude Fable 5.2' }).waitFor()
    await p.waitForTimeout(600)
    expect(await p.getByText(/from the next step/).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with less motion the next menu is there at once; the phone\u2019s Back closes it, and it opens at the first again', async () => {
  const p = await f.page('phone', { 'reduce-motion': 'on' }, { touch: true })
  try {
    await f.go(p, `#/c/${ids[2]!}`)
    const chip = p.getByRole('button', { name: /^Change model/ }).filter({ visible: true }).last()
    await chip.tap()
    const maker = sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true })
    await maker.waitFor()
    await film(p)
    await maker.tap()
    await sheet(p).getByRole('menuitemradio', { name: 'Claude Fable 5.2' }).waitFor()
    await p.waitForTimeout(200)
    const frames = await filmed(p)
    expect(frames.every((x) => x.sheets === 1 && x.same)).toBe(true)
    expect(new Set(frames.map((x) => x.top)).size, 'from one height to the other').toBeLessThanOrEqual(2)
    await p.goBack()
    await sheet(p).waitFor({ state: 'detached' })
    expect(p.url()).toContain(ids[2]!)
    await chip.tap()
    await maker.waitFor()
    expect(await sheet(p).locator('.sheet-title').innerText()).toBe('Model')
  } finally { await p.context().close() }
}, 60_000)

for (const pad of [false, true]) test.skipIf(!behaviour)(`${pad ? 'iPad' : 'phone'}: Mute and its times, from a menu a long press opened, are one sheet too`, async () => {
  const p = await f.page(pad ? { width: 1032, height: 1376 } : 'phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${ids[0]!}`)
    if (!pad) await p.locator('.chat-header .menu').tap()
    const row = p.locator(`.channel-list [data-nav="${ids[1]!}"]`)
    await row.waitFor()
    await row.click({ button: 'right' })
    const mute = sheet(p).getByRole('menuitem', { name: /^Mute/ })
    await mute.waitFor()
    await p.waitForTimeout(700)
    await film(p)
    await mute.tap()
    await sheet(p).getByRole('menuitem', { name: /15 Minutes/i }).waitFor()
    await p.waitForTimeout(600)
    const frames = await filmed(p)
    expect(frames.every((x) => x.sheets === 1 && x.same)).toBe(true)
    expect(Math.min(...frames.map((x) => x.dim))).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a row pressed while its menu still comes in: the next one goes on from where the menu is', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${ids[0]!}`)
    await p.locator('.chat-header .menu').tap()
    const row = p.locator(`.channel-list [data-nav="${ids[1]!}"]`)
    await row.waitFor()
    await row.dispatchEvent('contextmenu')
    const [was, now] = await p.evaluate(async () => {
      const run = () => document.getAnimations().find((a) => (a as CSSAnimation).animationName === 'sheet-in')
      while (!run()) await new Promise(requestAnimationFrame)
      const comes = run()!, el = (comes.effect as KeyframeEffect).target!, top = () => Math.round(el.getBoundingClientRect().top)
      comes.pause()
      comes.currentTime = 0.15 * Number(comes.effect!.getComputedTiming().endTime)
      const was = top(), next = new Promise((done) => { new MutationObserver(done).observe(el, { childList: true, subtree: true }) })
      ;[...el.querySelectorAll<HTMLElement>('[role=menuitem]')].find((b) => b.textContent!.startsWith('Mute'))!.click()
      await next
      return [was, top()] as const
    })
    await sheet(p).getByRole('menuitem', { name: /15 Minutes/i }).waitFor()
    expect(Math.abs(now - was), `it stood at ${was}, then at ${now}`).toBeLessThanOrEqual(2)
    await p.evaluate(() => { for (const a of document.getAnimations()) if (Number.isFinite(a.effect!.getComputedTiming().endTime)) a.finish() })
    expect(was - (await sheet(p).boundingBox())!.y, 'it was on its way').toBeGreaterThan(100)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a message\u2019s menu and Create Reminder are one sheet, and the reminder is set', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${ids[0]!}`)
    await p.locator('.composer textarea, .composer [contenteditable]').first().fill('Trim the wick')
    await p.getByRole('button', { name: 'Send', exact: false }).filter({ visible: true }).last().tap()
    const said = p.locator('.message', { hasText: 'Trim the wick' }).last()
    await said.waitFor()
    await said.click({ button: 'right' })
    const row = sheet(p).getByRole('menuitem', { name: 'Create Reminder' })
    await row.scrollIntoViewIfNeeded()
    await p.waitForTimeout(700)
    await film(p)
    await row.tap()
    await sheet(p).getByRole('menuitem', { name: /In 1 Hour/ }).waitFor()
    await p.waitForTimeout(600)
    expect((await filmed(p)).every((x) => x.sheets === 1 && x.same)).toBe(true)
    await sheet(p).getByRole('menuitem', { name: /In 1 Hour/ }).tap()
    await p.getByText(/Reminder set for/).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a message to go later: the line over the box says when, and with two when the next one goes', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const box = p.locator('.composer textarea, .composer [contenteditable]').first(), send = p.getByRole('button', { name: 'Send', exact: false }).filter({ visible: true }).last()
    const later = async (words: string, when: string) => {
      await box.fill(words)
      await send.click({ button: 'right' })
      await sheet(p).getByRole('menuitem', { name: new RegExp(`^${when}`) }).tap()
    }
    await later('Snuff the lamp', 'Tomorrow')
    await p.getByRole('button', { name: /^1 scheduled message · Tomorrow \d\d:\d\d$/ }).waitFor()
    await later('Trim the wick', 'In 1 Hour')
    await p.getByRole('button', { name: /^2 scheduled messages · next (Tomorrow )?\d\d:\d\d$/ }).waitFor()
  } finally { await p.context().close() }
}, 60_000)
