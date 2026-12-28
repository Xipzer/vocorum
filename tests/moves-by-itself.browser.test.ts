// A page that is busy (a message comes, a list is drawn) draws nothing meanwhile: a move that only the page can draw stands
// still for so long and then leaps. The browser moves some things by itself, whatever the page does, unless one is told in a
// way that keeps it from that: added to another (`composite`), or with something beside it that has to be painted (a shade).
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'
import { pairedEvents } from './paired-events.ts'
import { longer, seenGoing, wayOf, whileBusy } from './painted-frames.ts'
import { liftOff, stroke } from './touch-kit.ts'

let f: Fold, onModel: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  await kimakiModel(f.demo)
  onModel = (await seedThreads(f.demo, [{ name: 'Height by height', model: 'anthropic/claude-opus-5-5', level: 'high' }]))[0]!.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const phone = () => f.page('phone', { theme: 'dark', 'vocorum.steps.reasoning': '1' }, { touch: true, ios: true })
/** The moves take longer than they do, so that a loaded computer paints enough of them. */
const slowly = (p: Page, more: string, ms = 1200) => p.addStyleTag({ content: `:root { ${['--move', '--sheet-move', '--popsheet-out'].map((name) => `${name}: ${ms}ms !important`).join('; ')} } ${more}` })

// A busy Chromium tells the page long after a move has set out that it did, and by chance alone in a test: here it tells so late each time.
for (const late of [false, true]) test.skipIf(!behaviour)(`what comes while another is still on its way carries the chat on from where he sees it, and never back${late ? ', also where the page is not told yet that it has set out' : ''}`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Report by report' }), p = await phone()
  try {
    for (let i = 0; i < 16; i++) await thread.send(`Note ${i}\nA second line of it.`)
    const row = `#m-${(await thread.send('The one that is watched')).id}`
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${thread.id}`)
    await p.locator(row).waitFor()
    await p.waitForTimeout(1500)
    await p.addStyleTag({ content: `${row} { background: linear-gradient(#f00, #f00) 0 0 / 100% 4px no-repeat !important }` })
    // The page has more to do before what it has just reckoned is seen, as on a phone: the move before goes on until then.
    await p.evaluate(`(() => {
      const { animate } = Element.prototype, untold = new WeakMap()
      let on = false
      Element.prototype.animate = function (...how) {
        const run = animate.apply(this, how)
        if (!this.closest('.chat-history')) return run
        if (${late}) untold.set(run, performance.now() + 250)
        if (!on) {
          on = true
          queueMicrotask(() => { for (const t = performance.now(); performance.now() - t < 90;); on = false })
        }
        return run
      }
      for (const [name, before] of [['startTime', null], ['currentTime', 0]]) {
        const own = Object.getOwnPropertyDescriptor(Animation.prototype, name)
        Object.defineProperty(Animation.prototype, name, { ...own, get() { return performance.now() < (untold.get(this) ?? 0) ? before : own.get.call(this) }, set(to) { if (to !== null) untold.delete(this); own.set.call(this, to) } })
      }
    })()`)
    const { x, y } = (await p.locator(row).boundingBox())!
    const way = await wayOf(p, { x: x + 200, y: y - 520, width: 60, height: 540 }, async () => {
      for (let i = 0; i < 4; i++) {
        await thread.send(`Report ${i}${'\nA line of it.'.repeat(4)}`)
        await p.waitForTimeout(110)
      }
    }, 900)
    expect(way.at(0)! - way.at(-1)!).toBeGreaterThan(300)
    expect(Math.max(...way.map((at, i) => at - (way[i - 1] ?? at))), way.join(' ')).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 90_000)

/** An agent thinks in a chat that fills the phone: the box of its thought, and more of it. */
async function thinking(p: Page) {
  const thread = await f.demo.kimaki.threads.create({ name: 'Speed up the docs build' }), words = 'The docs build spends most of its time in the image step. '
  let seq = 0, said = 0
  const thinks = async (times: number) => {
    const reasoning = { block: 'b1', offset: said, text: words.repeat(times) }
    const r = await fetch(`${f.hub.localUrl}/hub/live/${thread.id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ run: 'r1', seq: ++seq, reasoning, tools: [] }) })
    expect(r.status).toBe(200)
    said += reasoning.text.length
  }
  for (let i = 0; i < 12; i++) await thread.send(`Note ${i}\nA second line of it.`)
  await thread.send('-# thinking \u00b7 12s \u00b7 Resize the images before the build')
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.message').first().waitFor()
  await thread.sendTyping()
  await thinks(1)
  return { box: p.locator('.steps-live .step-reasoning.live'), thinks }
}

test.skipIf(!behaviour)('the chat goes up by each line of a thought in it, as anything that comes there', async () => {
  const p = await phone()
  try {
    const { box, thinks } = await thinking(p)
    await box.waitFor()
    await p.waitForTimeout(1500)
    await slowly(p, '.step-text.live { background: linear-gradient(#f00, #f00) 0 0 / 100% 4px no-repeat }')
    await longer(p)
    const { x, y } = (await box.boundingBox())!
    // Beside the bulb over it, which is red too.
    const { places } = await whileBusy(p, { x: x + 100, y: y - 100, width: 100, height: 120 }, '.chat-history *', () => thinks(2))
    expect(places).toBeGreaterThan(5)
    // As tall as its text at once: nothing in it is laid out anew on the way.
    expect(await box.evaluate((el) => el.getAnimations().length)).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the lines of a thought go up as it grows, and on from where they are as the next one comes', async () => {
  const p = await phone()
  try {
    const { box, thinks } = await thinking(p)
    await thinks(11)
    await expect.poll(() => box.evaluate((el) => [el.clientHeight, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)])).toEqual([162, 0])
    await p.waitForTimeout(1000)
    await slowly(p, '.step-lines > div { background: linear-gradient(#f00, #f00) 0 calc(100% - 80px) / 100% 4px no-repeat }')
    const { x, y, height } = (await box.boundingBox())!
    const { places } = await whileBusy(p, { x: x + 20, y, width: 100, height }, '.step-lines > div', () => thinks(3))
    expect(places).toBeGreaterThan(5)
    // Where its lines are `at` so much of the newest move, held there. (That is another one than the last.)
    const held = (at: number) => box.locator('.step-lines > div').evaluate(async (el, at) => {
      const w = window as unknown as { last?: Animation }
      let run: Animation | undefined
      while (!(run = el.getAnimations().at(-1)) || run === w.last) await new Promise(requestAnimationFrame)
      w.last = run
      run.pause()
      run.currentTime = at
      return el.getBoundingClientRect().top
    }, at)
    await thinks(3)
    const was = await held(100)
    await thinks(3)
    expect(Math.abs((await held(0)) - was)).toBeLessThan(1)
  } finally { await p.context().close() }
}, 90_000)

/** The menu of the models, and in it the maker whose own is lower. */
async function models(p: Page) {
  await f.go(p, `#/c/${onModel}`)
  await p.getByRole('button', { name: /^Change model/ }).filter({ visible: true }).last().tap()
  const maker = p.locator('.sheet').getByRole('menuitem', { name: 'Anthropic', exact: true })
  await maker.waitFor()
  await p.waitForTimeout(700)
  const { width, height } = p.viewportSize()!
  return { maker, column: { x: width / 2 - 60, y: 0, width: 20, height } }
}
const COLOURS = '.sheet { background: #f00 !important } .sheet-layer::before { background: #0f0 !important }'

test.skipIf(!behaviour)('a menu goes to the height of the next one, with nothing open under its foot', async () => {
  const p = await phone()
  try {
    const { maker, column } = await models(p)
    await slowly(p, COLOURS)
    const { places, open } = await whileBusy(p, column, '.sheet', () => maker.tap())
    expect(places).toBeGreaterThan(5)
    expect(open).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

for (const how of ['taken by a finger', 'closed']) test.skipIf(!behaviour)(`${how} on that way it goes on from where it is, and nothing opens under its foot`, async () => {
  const p = await phone()
  try {
    const { maker, column } = await models(p), top = () => p.locator('.sheet').evaluate((el) => el.getBoundingClientRect().top)
    await slowly(p, COLOURS, 3000)
    const { open } = await seenGoing(p, column, async () => {
      await maker.tap()
      const at = await p.locator('.sheet').evaluate(async (el) => {
        while (!el.getAnimations().length) await new Promise(requestAnimationFrame)
        for (const a of el.getAnimations()) { a.pause(); a.currentTime = 400 }
        return el.getBoundingClientRect().top
      })
      if (how === 'closed') return p.touchscreen.tap(195, 60)
      await stroke(p, { x: 195, y: at + 14 }, 'down', [[15, 10], [30, 20], [40, 30], [40, 40]], true)
      expect(Math.abs((await top()) - at - 40)).toBeLessThan(2)
    })
    expect(open).toBe(0)
    if (how !== 'closed') await liftOff(p)
  } finally { await p.context().close() }
}, 90_000)
