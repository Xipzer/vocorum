// What is folded in a chat under a finger: a line of steps takes its whole row, and a message from another agent opens by
// its words as well as by its arrow, which was 16 px of a line that looks like the steps' own. What opens something of its
// own among the words keeps its press, a hold still opens the message's menu, and with a mouse the words are words.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'

let f: Fold, chat = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour notes' })
  chat = thread.id
  await thread.send('The soundings are in.')
  const relay = (first: string) => `-# » **Harbour office:** ${first}\n-# The lead touched sand at nine fathoms.\n-# The wind has gone round to the west.`
  // Two of them, one under the other, and steps under both: neighbours as low as rows get.
  await thread.send(relay('The tide tables are drawn, sheet by sheet, and lie in the drawer under the window for whoever comes to look at them.'))
  await thread.send(relay(`Ask <@${f.owner}> about the drawer.`))
  await thread.send('-# ┣ shell _Sound the harbour_\n-# ┣ read _Read the tide gauge_')
  await thread.send('The chart is drawn.\n\nIt lies in the drawer.')
}, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = [['phone', 'phone'], ['iPad', { width: 1376, height: 1032 }]] as const
const open = async (size: (typeof SIZES)[number][1] | 'desktop', touch: boolean) => {
  const p = await f.page(size as 'phone', {}, { touch })
  await f.go(p, `#/c/${chat}`)
  await p.locator('.chat-history button.steps').waitFor()
  await p.waitForTimeout(400)
  return p
}
const folded = (p: Page) => p.locator('.relay-toggle').evaluateAll((all) => all.map((e) => e.getAttribute('aria-expanded')))
/** The middle of the words of the `n`th message, away from what they hold. */
const words = async (p: Page, n: number, share = 0.8) => { const b = (await p.locator('.relay-text').nth(n).boundingBox())!; return { x: b.x + b.width * share, y: b.y + b.height / 2 } }

for (const [name, size] of SIZES) {
  test.skipIf(!behaviour)(`a finger on the words opens a message from another agent, ${name}`, async () => {
    const p = await open(size, true)
    try {
      const at = await words(p, 0)
      await p.touchscreen.tap(at.x, at.y)
      await expect.poll(() => folded(p)).toEqual(['true', 'false'])
      // Open, the words are for reading: a tap on them leaves it open, the arrow closes it.
      const inside = await words(p, 0)
      await p.touchscreen.tap(inside.x, inside.y)
      await p.waitForTimeout(300)
      expect(await folded(p)).toEqual(['true', 'false'])
      const arrow = (await p.locator('.relay-toggle').first().boundingBox())!
      await p.touchscreen.tap(arrow.x - 14, arrow.y + arrow.height + 10)
      await expect.poll(() => folded(p)).toEqual(['false', 'false'])
      // The name in the other one keeps its own press.
      await p.locator('.relay-preview .mention').tap()
      await expect.poll(() => p.locator('[role=dialog]').count()).toBeGreaterThan(0)
      expect(await folded(p)).toEqual(['false', 'false'])
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`each line has its row to its edge and none of the next one's, ${name}`, async () => {
    const p = await open(size, true)
    try {
      const reach = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.relay-toggle, button.steps')].map((e) => {
        const line = e.closest('.relay') ?? e, b = line.getBoundingClientRect(), x = b.right - 30, out = { steps: line === e, over: 0, under: 0, own: true }
        const on = (y: number) => line.contains(document.elementFromPoint(x, y))
        // The words of a line have 4px over them for the marks of other scripts (--marks), over the foot of the line before.
        for (let y = b.top + 1; y < b.bottom - 4; y++) if (!on(y)) out.own = false
        while (out.over < 40 && on(b.top - out.over - 1)) out.over++
        while (out.under < 40 && on(b.bottom + out.under + 1)) out.under++
        return out
      }))
      expect(reach.length).toBe(3)
      for (const r of reach) {
        expect(r.own, JSON.stringify(reach)).toBe(true)
        if (r.steps) expect(r.over + r.under, JSON.stringify(reach)).toBeGreaterThan(1)
      }
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('long code opens from a finger beside "Show all", and folds from its foot', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour table' })
  await thread.send(`\`\`\`txt\n${Array.from({ length: 40 }, (_, i) => `mark ${i} ${i + 3} fathoms`).join('\n')}\n\`\`\``)
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const fold = p.locator('.codeblock-fold')
    await fold.waitFor()
    await p.waitForTimeout(500)
    for (const now of ['true', 'false']) {
      const b = (await fold.boundingBox())!
      await p.touchscreen.tap(b.x + b.width + 5, b.y - 14)
      await expect.poll(() => fold.getAttribute('aria-expanded')).toBe(now)
      await fold.scrollIntoViewIfNeeded()
      await p.waitForTimeout(500)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a hold on the words opens the message's menu and folds nothing", async () => {
  const p = await open('phone', true)
  try {
    await holdRow(p.locator('.message', { has: p.locator('.relay') }).first())
    await p.locator('.sheet-item').first().waitFor()
    await p.waitForTimeout(300)
    expect(await folded(p)).toEqual(['false', 'false'])
  } finally { await p.context().close() }
}, 60_000)

// A real touch only in Chromium; WebKit's is made of events, which press nothing by themselves.
test.skipIf(!behaviour || engine === 'webkit')('a scroll that starts on the words opens nothing', async () => {
  const p = await open('phone', true)
  try {
    await p.evaluate(() => { const list = document.querySelector('.chat-history')!; (list.firstElementChild as HTMLElement).style.paddingBottom = '900px'; list.scrollTop = 0 })
    await p.waitForTimeout(400)
    const at = await words(p, 0), top = () => p.locator('.chat-history').evaluate((el) => el.scrollTop), was = await top()
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.synthesizeScrollGesture', { x: at.x, y: at.y, yDistance: -90, gestureSourceType: 'touch' })
    await p.waitForTimeout(400)
    expect(await top()).toBeGreaterThan(was + 40)
    expect(await folded(p)).toEqual(['false', 'false'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with a mouse the words are words: they are selected, and only the arrow opens', async () => {
  const p = await open('desktop', false)
  try {
    const line = (await p.locator('.relay-text').first().boundingBox())!
    await p.mouse.move(line.x + 160, line.y + 8)
    await p.mouse.down()
    await p.mouse.move(line.x + 420, line.y + 8, { steps: 6 })
    await p.mouse.up()
    expect((await p.evaluate(() => String(window.getSelection()))).length).toBeGreaterThan(10)
    expect(await folded(p)).toEqual(['false', 'false'])
    await p.evaluate(() => window.getSelection()!.removeAllRanges())
    const at = await words(p, 0)
    await p.mouse.click(at.x, at.y)
    await p.waitForTimeout(300)
    expect(await folded(p)).toEqual(['false', 'false'])
    await p.locator('.relay-toggle').first().click()
    await expect.poll(() => folded(p)).toEqual(['true', 'false'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a long message of another agent that calls him opens by its words too, folds from its foot, and a hold is the message\'s', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour letter' })
  await thread.send(`-# » **CLI:** <@${f.hub.options.config.ownerUserId}> The tide tables are drawn.\n${Array.from({ length: 12 }, (_, i) => `\nSheet ${i} lies in the drawer under the window.`).join('')}\n-# from demo · thread ${chat}`)
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const fold = p.locator('.agent-words-fold'), now = () => fold.getAttribute('aria-expanded')
    await fold.waitFor()
    await p.waitForTimeout(500)
    const at = async () => { const b = (await p.locator('.agent-words-text').boundingBox())!; return { x: b.x + b.width * 0.8, y: b.y + 50 } }
    await holdRow(p.locator('.message', { has: p.locator('.agent-words') }))
    await p.locator('.sheet-item').first().waitFor()
    await p.waitForTimeout(300)
    expect(await now()).toBe('false')
    await p.goBack()
    await expect.poll(() => p.locator('.sheet-item').count()).toBe(0)
    await p.waitForTimeout(500)
    const words = await at()
    await p.touchscreen.tap(words.x, words.y)
    await expect.poll(now).toBe('true')
    await p.locator('.agent-words-text').scrollIntoViewIfNeeded()
    await p.waitForTimeout(500)
    const open = await at()
    await p.touchscreen.tap(open.x, open.y)
    await p.waitForTimeout(300)
    expect(await now()).toBe('true')
    await fold.scrollIntoViewIfNeeded()
    const b = (await fold.boundingBox())!
    await p.touchscreen.tap(b.x + b.width + 5, b.y - 14)
    await expect.poll(now).toBe('false')
  } finally { await p.context().close() }
}, 60_000)
