// A page that is busy (a message comes, a list is drawn) draws nothing meanwhile: a move that only the page can draw stands
// still for so long and then leaps. The browser moves some things by itself, whatever the page does, unless one is told in a
// way that keeps it from that: added to another (`composite`), or with something beside it that has to be painted (a shade).
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, engine, keyboardSaid, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'
import { pairedEvents } from './paired-events.ts'
import { longer, neverOver, seenGoing, wayOf, whileBusy } from './painted-frames.ts'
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
// (WebKit always tells in the picture that shows it first.)
for (const late of [false, true]) test.skipIf(!behaviour || (late && engine === 'webkit'))(`what comes while another is still on its way carries the chat on from where he sees it, and never back${late ? ', also where the page is not told yet that it has set out' : ''}`, async () => {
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

// The page's own clock stands still while the page is at one thing. By that the next move was said to have begun as long before, and
// most of its way was over in the first picture of it.
test.skipIf(!behaviour)('what comes in a picture the page takes long for sets out as it is reckoned, and has all of its way before it', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Report by report' }), p = await phone(), held = 900
  try {
    for (let i = 0; i < 16; i++) await thread.send(`Note ${i}\nA second line of it.`)
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.message').nth(15).waitFor()
    await p.waitForTimeout(1500)
    await atRest(p, '.message')
    // The first is still on its way as the second comes.
    await longer(p, 40)
    const began = await p.evaluate((held) => new Promise<number | null>((done) => {
      const last = [...document.querySelectorAll<HTMLElement>('.message')].at(-1)!, { animate } = Element.prototype
      last.style.paddingBottom = '62px'
      requestAnimationFrame(() => requestAnimationFrame(() => {
        void document.timeline.currentTime
        for (const t = performance.now(); performance.now() - t < held;);
        last.style.paddingBottom = '122px'
        Element.prototype.animate = function (...how) {
          const run = animate.apply(this, how)
          queueMicrotask(() => done(run.startTime && performance.now() - Number(run.startTime)))
          return run
        }
      }))
    }), held)
    expect(began).not.toBeNull()
    expect(began).toBeLessThan(held / 2)
  } finally { await p.context().close() }
}, 90_000)

/** Each of two edges rounds by itself, and is read from a compressed picture: so many px come of that. */
const READ = 3
/** A chat that fills the window, at its end or read further up: the foot of the row nearest over the message box in red, the box's own
 *  edge in green, and the column of the screen where both are seen. `pass`: one of its thread stands under its messages. */
async function overTheBox(size: 'phone' | 'desktop', up: boolean, pass = false) {
  const p = size === 'phone' ? await phone() : await f.page('desktop', { theme: 'dark' }), thread = await f.demo.kimaki.threads.create({ name: 'Water the beans' })
  for (let i = 0; i < 20; i++) await thread.send(`Note ${i}\nA second line of it.`)
  if (engine === 'webkit') await pairedEvents(f, p)
  if (pass) {
    const now = Date.now(), over = now + 36_000_000
    await rewriteState(p, (s) => ({ ...s, features: [...(s.features ?? []).filter((x) => !x.startsWith('passes-')), 'passes-v1'] }))
    await p.route('**/client/passes', (r) => r.fulfill({ json: { on: true, switched: true, able: true, why: null, friends: [], passes: [{ id: 'p1', thread: thread.id, name: 'Beans', calls: 'Robin', from: null, log: [], questions: [], made_at: now, unused_until: over, ends_at: over, used_at: now, ended_at: null, why: null }] } }))
  }
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.message').nth(19).waitFor()
  if (pass) await p.locator('.pass-row').waitFor()
  await p.waitForTimeout(1500)
  if (up) {
    await p.locator('.chat-history').evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true })); el.scrollTop -= 420 })
    await p.waitForTimeout(1000)
  }
  // On a computer the chat fades out over the box: one above that.
  const row = await p.locator('.chat-history').evaluate((el, over) => {
    const row = [...el.querySelectorAll('.message')].filter((m) => m.getBoundingClientRect().bottom < el.getBoundingClientRect().bottom - over).at(-1)!, { left, top, width, height } = row.getBoundingClientRect()
    return { id: row.id, red: (el.querySelector('.pass-row') ?? row).id, x: left + width / 2, y: top + height / 2, over: height }
  }, size === 'phone' ? 50 : 160)
  // On its way another part has its ground, and the edge with it. (What ends a pass is written in red.)
  const box = `${size === 'phone' ? '.composer-box' : '.footer'}:not([data-ground])`, { height } = p.viewportSize()!
  await p.addStyleTag({ content: `#${row.red} { background: linear-gradient(#f00, #f00) 0 100% / 100% 12px no-repeat !important } ${box} { background: linear-gradient(#0f0, #0f0) 0 0 / 100% 12px no-repeat !important } .pass-row > * { visibility: hidden }` })
  await longer(p, 8)
  /** He answers it, or on a phone the one over it: that has a second way, back from his swipe. `keys`: the keyboard comes in the same
   *  frame as the bar, and is on its way. */
  const answers = async (keys = false) => {
    if (keys) await p.evaluate(`new MutationObserver((changes, watch) => {
      if (!document.querySelector('.reply-bar')) return
      watch.disconnect();
      ${keyboardSaid(336).replace('60ms', '250ms')}
      document.documentElement.dataset.kbMoving = document.documentElement.dataset.kbAt
    }).observe(document.querySelector('.chat-foot'), { childList: true, subtree: true })`)
    if (size === 'phone') return stroke(p, { x: row.x + 120, y: row.y - row.over }, 'left', [[20, 30], [50, 60], [90, 90], [120, 120]])
    await p.locator(`#${row.id}`).hover()
    await p.locator(`#${row.id} button[aria-label="Reply"]`).first().click()
  }
  return { p, thread, row, answers, column: { x: row.x - 20, y: height / 4, width: 20, height: height * 3 / 4 } }
}

for (const [where, up, pass] of [['at the end', false], ['at the end, with a pass under its messages', false, true], ['further up', true]] as const) test.skipIf(!behaviour)(`the chat goes up with the bar of a reply as the keyboard comes, ${where}, in step with the box`, async () => {
  const { p, answers, column } = await overTheBox('phone', up, pass), edge = async () => (await p.locator('.composer-box').boundingBox())!.y
  try {
    const was = await edge(), { places, apart, told } = await whileBusy(p, column, '.chat-history *', () => answers(true))
    expect(places, told).toBeGreaterThan(5)
    expect(apart, told).toBeLessThanOrEqual(READ)
    await expect.poll(async () => was - (await edge()), { timeout: 5000 }).toBeGreaterThan(300)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('on a computer what he reads further up stands still as the bar of a reply comes, and the box goes', async () => {
  const { p, answers, column } = await overTheBox('desktop', true)
  try {
    // Again until it was painted on its way: of a move a loaded computer can paint the end alone.
    let most = 0
    for (let i = 0; i < 5 && most <= 5; i++) {
      if (i) {
        await p.getByRole('button', { name: 'Cancel reply' }).click()
        await p.waitForTimeout(2000)
      }
      const { places, beside, told } = await whileBusy(p, column, '.chat-foot *', () => answers())
      expect(places, told).toBe(1)
      most = Math.max(most, beside)
    }
    expect(most).toBeGreaterThan(5)
  } finally { await p.context().close() }
}, 90_000)

// A picture lets through what is under it, and there is room round each.
for (const along of [false, true]) test.skipIf(!behaviour)(`on a phone no word of the chat is seen at the files over the box as they come${along ? ' with the bar of a reply' : ''}, or go`, async () => {
  const p = await phone(), thread = await f.demo.kimaki.threads.create({ name: 'Water the beans' })
  try {
    for (let i = 0; i < 20; i++) await thread.send(`Note ${i}\nA second line of it.`)
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator('.message').nth(19)
    await row.waitFor()
    await p.waitForTimeout(1500)
    // The chat and who types in it are red, a file is green. All of it takes as many times longer.
    await slowly(p, ':root { --fast: 720ms !important } .chat-history .message, .status-line > .footer-line { background: #f00 !important } .upload-thumb-open { background: #0f0 !important }', 1200)
    await longer(p, 6)
    const { x, y, height } = (await row.boundingBox())!, box = (await p.locator('.composer-box').boundingBox())!
    // The file is picked in the task in which his finger leaves the row.
    await p.evaluate((along) => {
      const input = document.querySelector<HTMLInputElement>('.composer input[type=file]')!, data = new DataTransfer()
      data.items.add(new File(['beans'], 'beans.txt', { type: 'text/plain' }))
      Object.assign(window, { picks: () => { input.files = data.files; input.dispatchEvent(new Event('change', { bubbles: true })) } })
      if (along) addEventListener('touchend', (e) => { if ((e.target as Element).closest('.message')) (window as unknown as { picks: () => void }).picks() })
      // That the file is gone is said for 8 s, with Undo, and the chat makes room for that: here for one.
      const { setTimeout: later } = window
      window.setTimeout = ((run: () => void, ms: number) => later(run, ms === 8000 ? 1000 : ms)) as typeof setTimeout
    }, along)
    await neverOver(p, { x: 100, y: box.y - 240, width: 120, height: 238 }, async (there) => {
      if (!there) return p.locator('.chat-foot').evaluate((foot) => { for (const name of ['Cancel reply', 'Remove beans.txt']) foot.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.click() })
      if (!along) return p.evaluate('window.picks()')
      await stroke(p, { x: x + 200, y: y + height / 2 }, 'left', [[20, 30], [50, 60], [90, 90], [120, 120]])
      await p.locator('.reply-bar').waitFor()
    }, { before: async () => {
      await p.locator('.snackbar').waitFor({ state: 'detached' })
      await atRest(p, '.message')
      await thread.sendTyping()
      await p.locator('.status-line .line-part').waitFor()
    } })
  } finally { await p.context().close() }
}, 120_000)

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`as he types, the box is as tall as his words at once, and nothing slides, on a ${size}`, async () => {
  const { p, column } = await overTheBox(size, false)
  try {
    const box = p.locator('.composer textarea').first(), tall = () => box.evaluate((el: HTMLElement) => el.offsetHeight), was = await tall()
    await box.focus()
    const { places, beside, apart, told } = await seenGoing(p, column, () => box.fill('One\nTwo\nThree'))
    expect(await tall()).toBeGreaterThan(was + 30)
    expect([places, beside], told).toEqual([2, 2])
    expect(apart, told).toBeLessThanOrEqual(READ)
  } finally { await p.context().close() }
}, 90_000)

// The foot is seen to first, and told that all of the chat had been: what changed in a row had no way then. Where another message got as
// much as that one lost, the rows were as tall as before, and it was not seen. All of it sets out at once: with a move of its own for the
// row, WebKit had the chat a picture behind the box.
for (const [how, notes] of [['that fits its window', 2], ['longer than its window', 20]] as const) for (const other of [false, true]) test.skipIf(!behaviour)(`a line that goes from a message as a notice comes over the box takes the rows along on their way, in a chat ${how}${other ? ', also as another message gets one' : ''}`, async () => {
  const p = await f.page('desktop', { theme: 'dark' }), thread = await f.demo.kimaki.threads.create({ name: 'Water the beans' })
  try {
    for (let i = 0; i < notes; i++) await thread.send(`Note ${i}\nA second line of it.`)
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.message').nth(notes - 1).waitFor()
    await p.locator('.message').last().evaluate((row: HTMLElement) => { row.style.paddingBottom = '62px' })
    await p.waitForTimeout(1500)
    await longer(p, 40)
    for (const comes of [false, true]) {
      // A loaded computer is still showing what was put there for this.
      await atRest(p, '.message')
      const { before, first, after, starts } = await p.evaluate(async ({ comes, other }) => {
        const [row, last] = [...document.querySelectorAll<HTMLElement>('.message')].slice(-2) as [HTMLElement, HTMLElement], foot = document.querySelector<HTMLElement>('.chat-foot')!
        // By its words: one that gets taller is cut at its foot, and what is in it goes, not its box.
        const words = row.querySelector('.markdown')!, top = () => words.getBoundingClientRect().top, before = top()
        last.style.paddingBottom = comes ? '62px' : '2px'
        if (other) row.style.paddingBottom = comes ? '2px' : '62px'
        if (comes) foot.style.removeProperty('--notice-keep')
        else foot.style.setProperty('--notice-keep', '30px')
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
        const runs = document.querySelector('.chat')!.getAnimations({ subtree: true }), starts = new Set(runs.map((run) => run.startTime)).size
        // Held where they set out: those two pictures can take a loaded computer a second.
        for (const run of runs) run.pause()
        for (const run of runs) run.currentTime = 0
        const first = top()
        for (const run of runs) run.finish()
        await Promise.allSettled(runs.map((run) => run.finished))
        return { before, first, after: top(), starts }
      }, { comes, other })
      const said = JSON.stringify({ comes, before, first, after, starts })
      expect(Math.abs(after - before), said).toBeGreaterThan(20)
      expect(Math.abs(first - before), said).toBeLessThan(2)
      expect(starts, said).toBe(1)
      await p.waitForTimeout(500)
    }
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

test.skipIf(!behaviour)('the outline of a card goes along as it opens and closes', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Bring in the harvest' }), p = await phone()
  try {
    for (let i = 0; i < 12; i++) await thread.send(`Note ${i}\nA second line of it.`)
    const { id } = await thread.send('\u2717 **Press the apples** \u00b7 failed after 11m 39s: The press ran dry at the ninth crate, and the last three are still in the cellar.')
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${thread.id}`)
    const card = p.locator(`#m-${id} .fold-frame`), line = card.locator('summary')
    await line.waitFor()
    await p.waitForTimeout(1500)
    await slowly(p, '.fold-frame::after { background: #f00 !important }')
    const { x, y, height } = (await card.boundingBox())!
    for (const way of ['opens', 'closes']) {
      const { places } = await whileBusy(p, { x: x + 120, y: y - 200, width: 60, height: height + 200 }, '.chat-history *', () => line.tap())
      expect(places, way).toBeGreaterThan(5)
      await p.waitForTimeout(400)
    }
    // What went is gone: its own outline again, and nothing left in the card.
    expect(await card.evaluate((el) => [el.hasAttribute('data-ground'), el.querySelectorAll('.moving-ground').length])).toEqual([false, 0])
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
