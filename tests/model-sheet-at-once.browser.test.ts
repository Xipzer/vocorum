// A thread's Model and Reasoning sheets come at once, even while the bot that answers /model is far
// away: on a phone the sheet came a median 3.5 s after a tap on Model, and 6 openings in
// 9 were given up. The sheet opens on what the app already knows (the thread's model, ticked, and its level), and
// the bot's list fills it in place. The model chip under a finished reply opens the same sheets for
// its thread instead of running /model in the chat. Here the bot's every answer is held 1.5 s.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { kimakiModel, seedThreads, type ModelCall } from './kimaki-model-bot.ts'

const check = test.skipIf(!behaviour)
const FAR = 1500
let f: Awaited<ReturnType<typeof startFold>>
let calls: ModelCall[]
let ids: string[]

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  calls = await kimakiModel(f.demo)
  const threads = await seedThreads(f.demo, [
    { name: 'Model at once, vocorum', model: 'anthropic/claude-opus-5-5', level: 'high' },
    { name: 'Model at once, dark', model: 'anthropic/claude-opus-5-5', level: 'high' },
    { name: 'Chip at once, phone', model: 'anthropic/claude-opus-5-5', level: 'high' },
    { name: 'Chip at once, desktop', model: 'anthropic/claude-opus-5-5', level: 'high' },
  ])
  ids = threads.map((t) => t.id)
}, 60_000)
afterAll(async () => f?.stop())

const row = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
const sheet = (p: Page) => p.locator('.sheet-layer .sheet').last()

async function far(p: Page) {
  await p.route('**/client/autocomplete', async (r) => { await new Promise((done) => setTimeout(done, FAR)); await r.continue().catch(() => {}) })
}

// From the tap (its click) to a sheet titled `title` drawn with rows, timed in the page so a loaded
// machine cannot stretch it; and whether a ticked row says `ticked` then.
function drawn(p: Page, title: string, ticked: RegExp) {
  return p.evaluate(({ title, ticked }) => new Promise<{ ms: number; ticked: boolean }>((done) => {
    let t0 = 0
    document.addEventListener('click', () => { t0 ||= performance.now() }, { capture: true, once: true })
    const pattern = new RegExp(ticked, 'i')
    const look = () => {
      const s = [...document.querySelectorAll<HTMLElement>('.sheet-layer:not([data-leaving]) .sheet')].find((el) => el.querySelector('.sheet-title')?.textContent === title)
      const on = Boolean(s && [...s.querySelectorAll<HTMLElement>('[role=menuitemradio][aria-checked=true]')].some((r) => pattern.test(r.textContent ?? '')))
      if (t0 && s?.querySelector('[role=menuitemradio], [role=menuitem]')) return done({ ms: performance.now() - t0, ticked: on })
      if (t0 && performance.now() - t0 > 5000) return done({ ms: Infinity, ticked: false })
      requestAnimationFrame(look)
    }
    look()
  }), { title, ticked: ticked.source })
}

async function timed(p: Page, target: Locator, title: string, ticked: RegExp, finger = true) {
  const took = drawn(p, title, ticked)
  await (finger ? target.tap() : target.click())
  return took
}

async function openList(p: Page, id: string) {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .menu').tap()
  await row(p, id).waitFor()
}

for (const theme of ['vocorum', 'dark']) check(`a phone at 440x956, ${theme}: Model and Reasoning from a thread's menu open at once while the bot is ${FAR} ms away, and fill in place`, async () => {
  const id = ids[theme === 'vocorum' ? 0 : 1]!
  const p = await f.page({ width: 440, height: 956 }, { theme }, { touch: true })
  const shots = process.env['HUB_SCREENSHOTS']
  try {
    await far(p)
    await openList(p, id)
    await row(p, id).click({ button: 'right' })
    await sheet(p).getByRole('menuitem', { name: /^Model/ }).waitFor()
    const before = calls.length
    const model = await timed(p, sheet(p).getByRole('menuitem', { name: /^Model/ }), 'Model', /opus/)
    if (shots) await p.screenshot({ path: `${shots}/model-at-once-${theme}-first.png`, animations: 'disabled' })
    expect(model.ms, 'Model tap to its sheet, ms').toBeLessThan(600)
    expect(model.ticked, 'the thread\'s model ticked at once').toBe(true)
    // The bot's list comes into the same sheet: its makers.
    const card = await sheet(p).elementHandle()
    await sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true }).waitFor({ timeout: FAR * 4 })
    expect(await card!.evaluate((el) => el.isConnected)).toBe(true)
    if (shots) await p.screenshot({ path: `${shots}/model-at-once-${theme}-filled.png`, animations: 'disabled' })
    await sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true }).tap()
    await sheet(p).getByRole('menuitemradio', { name: 'Claude Fable 5.2' }).tap()
    await expect.poll(() => calls.slice(before).filter((c) => c.channelId === id).at(-1)?.model, { timeout: FAR * 4 }).toBe('anthropic/claude-fable-5-2')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)

    await row(p, id).click({ button: 'right' })
    await sheet(p).getByRole('menuitem', { name: /^Reasoning/ }).waitFor()
    const level = await timed(p, sheet(p).getByRole('menuitem', { name: /^Reasoning/ }), 'Reasoning', /high/)
    expect(level.ms, 'Reasoning tap to its sheet, ms').toBeLessThan(600)
    expect(level.ticked, 'its level ticked at once').toBe(true)
    await sheet(p).getByRole('menuitemradio', { name: 'Max' }).tap({ timeout: FAR * 4 })
    await expect.poll(() => calls.slice(before).filter((c) => c.channelId === id).at(-1)?.variant, { timeout: FAR * 4 }).toBe('max')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)

    // Again: the sheet opens on the list the bot gave last time, its makers there at once.
    await row(p, id).click({ button: 'right' })
    await sheet(p).getByRole('menuitem', { name: /^Model/ }).waitFor()
    const again = drawn(p, 'Model', /./)
    await sheet(p).getByRole('menuitem', { name: /^Model/ }).tap()
    expect((await again).ms).toBeLessThan(600)
    expect(await sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true }).count(), 'the makers from the last list').toBe(1)
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)

    // After a reload (the app updated, or closed and opened), the device still has that list.
    await p.reload()
    await openList(p, id)
    await row(p, id).click({ button: 'right' })
    await sheet(p).getByRole('menuitem', { name: /^Model/ }).waitFor()
    const reloaded = drawn(p, 'Model', /./)
    await sheet(p).getByRole('menuitem', { name: /^Model/ }).tap()
    expect((await reloaded).ms).toBeLessThan(600)
    expect(await sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true }).count(), 'the makers from the last list, after a reload').toBe(1)
  } finally { await p.context().close() }
}, 90_000)

for (const size of ['phone', 'desktop'] as const) check(`${size}: the model chip under a finished reply opens our Model and Reasoning sheets for its thread at once, and runs no /model in the chat`, async () => {
  const id = ids[size === 'phone' ? 2 : 3]!
  const p = await f.page(size === 'phone' ? { width: 440, height: 956 } : 'desktop', { theme: 'dark' }, { touch: size === 'phone' })
  const shots = process.env['HUB_SCREENSHOTS']
  try {
    await far(p)
    await f.go(p, `#/c/${id}`)
    const chip = p.locator('.model-badge').last()
    await chip.locator('.model-name').waitFor()
    const before = calls.length
    const model = await timed(p, chip.locator('.model-name'), 'Model', /opus/, size === 'phone')
    expect(model.ms, 'chip tap to the Model sheet, ms').toBeLessThan(600)
    expect(model.ticked).toBe(true)
    if (shots) await p.screenshot({ path: `${shots}/model-chip-${size}.png`, animations: 'disabled' })
    await p.locator('.sheet-layer').getByRole('menuitem', { name: 'Anthropic', exact: true }).waitFor({ timeout: FAR * 4 })
    await p.keyboard.press('Escape')
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    const level = await timed(p, chip.locator('.model-effort'), 'Reasoning', /high/, size === 'phone')
    expect(level.ms, 'chip tap to the Reasoning sheet, ms').toBeLessThan(600)
    expect(level.ticked).toBe(true)
    await p.locator('.sheet-layer').getByRole('menuitemradio', { name: 'Max' }).waitFor({ timeout: FAR * 4 })
    await p.keyboard.press('Escape')
    // Neither part ran /model or /model-variant in the chat.
    await p.waitForTimeout(500)
    expect(calls.slice(before)).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

// It opened small while its models loaded, under the chip, and grew over the message box and off the window.
for (const height of [900, 560]) check(`desktop at 1280x${height}: the model chip's menu, and the menu beside it, stay inside the window and off the message box as the models come`, async () => {
  const p = await f.page({ width: 1280, height }, { theme: 'dark' }, { touch: false })
  const shots = process.env['HUB_SCREENSHOTS']
  const box = async (at: Locator) => (await at.boundingBox())!
  try {
    await far(p)
    await f.go(p, `#/c/${ids[3]!}`)
    const chip = p.locator('.model-badge .model-name').last()
    await chip.click()
    const menu = p.locator('.sheet-layer .sheet').first()
    await menu.getByRole('status', { name: 'Loading models' }).waitFor()
    const rows = await box(menu.getByRole('status', { name: 'Loading models' })), around = await box(menu)
    expect(rows.width, 'the outline as wide as the rows').toBeGreaterThan(around.width - 40)
    const name = await box(chip)
    const opened = await box(menu)
    expect(opened.y + opened.height, 'over the chip from the start').toBeCloseTo(name.y - 8, 0)
    await menu.getByRole('menuitem', { name: 'Anthropic', exact: true }).waitFor({ timeout: FAR * 4 })
    await p.waitForTimeout(300)
    const filled = await box(menu)
    expect(filled.height).toBeGreaterThan(opened.height)
    expect(filled.y).toBeGreaterThanOrEqual(8)
    expect(filled.y + filled.height, 'still over the chip').toBeCloseTo(name.y - 8, 0)
    expect(filled.y + filled.height).toBeLessThanOrEqual((await box(p.locator('.composer').first())).y)
    await menu.getByRole('menuitem', { name: 'Anthropic', exact: true }).hover()
    await p.locator('.sheet-layer').getByRole('menuitemradio', { name: /Fable/ }).waitFor()
    if (shots) await p.screenshot({ path: `${shots}/model-chip-${height}.png`, animations: 'disabled' })
    for (const panel of await p.locator('.sheet-layer .sheet').all()) {
      const b = await box(panel)
      expect(b.y).toBeGreaterThanOrEqual(0)
      expect(b.y + b.height).toBeLessThanOrEqual(height)
    }
  } finally { await p.context().close() }
}, 60_000)

check('desktop: a menu opened at the bottom of the thread list stays inside the window when its models come', async () => {
  const p = await f.page({ width: 1280, height: 420 }, { theme: 'dark' }, { touch: false })
  try {
    await far(p)
    await f.go(p, `#/c/${ids[3]!}`)
    await row(p, ids[3]!).click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Model/ }).hover()
    const models = p.locator('.sheet-layer .sheet').last()
    await models.getByRole('menuitem', { name: 'Anthropic', exact: true }).waitFor({ timeout: FAR * 4 })
    await p.waitForTimeout(200)
    const b = (await models.boundingBox())!
    expect(b.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height).toBeLessThanOrEqual(420)
  } finally { await p.context().close() }
}, 60_000)

// With the thread's machine away the hub answers with no model at all: the menu shrank to "Browse models", and the
// model the thread is on was gone from it.
check('no model came back: the menu keeps the one in use and says it could not load, with Retry', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  let away = true
  try {
    await p.route(/\/autocomplete/, (r) => (away ? r.fulfill({ json: { choices: [] } }) : r.fallback()))
    await f.go(p, `#/c/${ids[3]!}`)
    await p.locator('.model-badge .model-name').last().click()
    const menu = p.locator('.sheet-layer .sheet').first()
    await menu.getByRole('alert').getByText('Could not load.').waitFor()
    expect(await menu.getByRole('menuitemradio', { checked: true }).count()).toBe(1)
    away = false
    await menu.getByRole('button', { name: 'Retry' }).click()
    await menu.getByRole('menuitem', { name: 'Anthropic', exact: true }).waitFor()
  } finally { await p.context().close() }
}, 60_000)
