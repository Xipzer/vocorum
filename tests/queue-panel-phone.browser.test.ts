// The queue above the message box ("Waiting for the agent") holding one merged item of 19 long
// messages, on a 440pt phone: every row ends in an ellipsis inside the panel and nothing scrolls
// sideways; the item shows three of its parts and "16 more"; Remove stands in the head row's own
// column, never over text; the panel is at most half of what is above the message box, scrolls in
// itself and keeps its switch row as its foot, so the chat stays in view; and Merge says how many
// it takes, leaving out what never reached the agent. A desktop and an iPad keep theirs.
// The list is the hub's own: the demo bot says it takes queued sends and reports the items.

import { openDashboardTab } from './dashboard-tab.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, engine, MODES, ready, shots, stage, startFold, still, stills, type AppMode, type Fold } from './fold-kit.ts'
import { pairedDevice, waitFor } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

const MIN = 60_000
const PHONE = { width: 440, height: 956 }

let f: Fold
let thread: string
let longThread: string
let seq = 0

type Part = { id: string; from: { kind: 'agent' | 'person' | 'routine'; name: string }; text: string; queuedAt: number }
type Item = Part & { undelivered?: string; parts?: Part[] }

const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const report = async (items: Array<Item | { id: string; messageId: string; queuedAt: number }>) => {
  const res = await fromBot(`/hub/queues/${thread}`, 'PUT', { seq: ++seq, items, left: [], sleep: null, merge_auto: true })
  expect(res.status).toBe(200)
}

const from = { kind: 'agent', name: 'Relay (Bridge)' } as const
// Nineteen messages, each far longer than a phone's line.
const parts = (now: number): Part[] => Array.from({ length: 19 }, (_, i) => ({
  id: `part-${i + 1}`, from, queuedAt: now - (125 - i * 6) * MIN,
  text: `Reviewer, note ${i + 1}: the import for batch ${i + 1} skipped the rows whose date column is empty; keep them in a side table and say how many when the run ends`,
}))
const merged = (now: number): Item => ({ id: 'merged-1', from, text: '19 queued messages, merged into one', queuedAt: now - 20_000, parts: parts(now) })
const plain = (now: number): Item[] => [
  { id: 'plain-1', from, text: 'Run the import benchmark again once the settings migration has landed on main', queuedAt: now - 4 * MIN },
  { id: 'plain-2', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the full test suite and post what fails', queuedAt: now - 3 * MIN },
]
const failed = (now: number): Item => ({ id: 'failed-1', from, text: 'Post the before and after timings in this thread', queuedAt: now - 2 * MIN, undelivered: 'the machine was offline' })

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // A thread that fills a phone and ends in a long answer, as an agent's thread does.
  const th = await f.demo.kimaki.threads.create({ name: 'Import the archive in batches' })
  for (let i = 1; i <= 8; i++) await th.send(`Batch ${i} is in: 4,096 rows read, ${i * 3} skipped.`)
  await th.send(Array.from({ length: 9 }, (_, i) => `${i + 1}. Batch ${i + 9} waits on the one before it; the rows it skips go to the side table with the reason, and the count is posted here when it ends.`).join('\n'))
  thread = th.id
  // For the Linked sessions drawer: a project and a thread whose names have no space to break at.
  const project = await f.demo.kimaki.guild.channels.create({ name: LONG.slice(0, 90), parent: f.demo.kimaki.parentId })
  longThread = (await (project as typeof f.demo.kimaki).threads.create({ name: LONG.slice(0, 96) })).id
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(thread)?.sendChoice === true)
  await report([merged(Date.now())])
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function openPanel(p: Page, touch: boolean) {
  await f.go(p, `#/c/${thread}`)
  await p.locator('.chat-history .message').last().waitFor()
  const count = p.locator('.send-strip .strip-count')
  await count.waitFor()
  await (touch ? count.tap() : count.click())
  await p.locator('.wait-panel[data-open] .queue-row').first().waitFor()
  await p.waitForTimeout(150)
}

// What reaches past the panel's edges, and which of its scrolling boxes scroll sideways.
const sideways = (p: Page) => p.evaluate(() => {
  const panel = document.querySelector<HTMLElement>('.wait-panel')!
  const edge = panel.getBoundingClientRect()
  const name = (el: Element) => el.className || el.tagName
  const all = [...panel.querySelectorAll<HTMLElement>('*')].filter((el) => el.getClientRects().length > 0)
  const past = all.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > edge.right + 0.5 || r.left < edge.left - 0.5) })
  const scrolls = [panel, ...all].filter((el) => (el === panel || /auto|scroll/.test(getComputedStyle(el).overflowX + getComputedStyle(el).overflowY)) && el.scrollWidth > el.clientWidth)
  return { past: [...new Set(past.map(name))].slice(0, 6), scrolls: scrolls.map(name), page: document.documentElement.scrollWidth > innerWidth }
})
const fitsAcross = { past: [], scrolls: [], page: false }

type Box = { x: number; y: number; right: number; bottom: number; width: number; height: number }
const boxes = (p: Page, selector: string) => p.evaluate((sel) => [...document.querySelectorAll(sel)].filter((el) => el.getClientRects().length > 0).map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }), selector) as Promise<Box[]>
const box = async (p: Page, selector: string) => (await boxes(p, selector))[0]!
const meet = (a: Box, b: Box) => a.x < b.right - 0.5 && b.x < a.right - 0.5 && a.y < b.bottom - 0.5 && b.y < a.bottom - 0.5
// The panel against what is above the message box: the chat's pane from its top, and its header.
const room = (p: Page) => p.evaluate(() => {
  const r = (sel: string) => document.querySelector(sel)!.getBoundingClientRect()
  const panel = r('.wait-panel'), pane = document.querySelector('.wait-panel')!.closest('.chat')!.getBoundingClientRect()
  const last = [...document.querySelectorAll('.chat-history .message')].at(-1)!.getBoundingClientRect()
  const rows = document.querySelector<HTMLElement>('.wait-panel .queue-rows')!
  const foot = r('.wait-panel .queue-auto')
  const toggle = r('.wait-panel .queue-auto [role="switch"]')
  const hit = document.elementFromPoint(toggle.x + toggle.width / 2, toggle.y + toggle.height / 2)
  return {
    panel: { top: panel.top, bottom: panel.bottom, height: panel.height },
    above: r('.composer-box').top - pane.top,
    header: r('.chat-header').bottom,
    // How much of the chat's last message shows between the header and the panel.
    lastShows: Math.min(last.bottom, panel.top) - Math.max(last.top, r('.chat-header').bottom),
    rows: { shown: rows.clientHeight, all: rows.scrollHeight, bottom: rows.getBoundingClientRect().bottom },
    foot: { top: foot.top, bottom: foot.bottom },
    switchHit: Boolean(hit?.closest('.queue-auto')),
  }
})

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

inBoth('phone 440: a merged item of 19 long messages ellipsises inside the panel, folds to three, and the panel leaves the chat in view', async (app) => {
  const p = await f.page(PHONE, {}, { touch: true, ...app })
  try {
    await openPanel(p, true)
    const item = p.locator('.wait-panel .queue-row')
    expect(await item.locator('.queue-line .queue-text').innerText()).toBe('19 messages as one')

    const more = p.locator('.wait-panel .queue-parts-more')
    for (const state of ['folded', 'open'] as const) {
      if (state === 'folded') {
        // Three of its parts, and the rest behind "16 more".
        expect.soft(await item.locator('.queue-part').count()).toBe(3)
      } else {
        expect((await more.innerText()).trim()).toBe('16 more')
        expect(await more.getAttribute('aria-expanded')).toBe('false')
        await more.tap()
        await expect.poll(() => item.locator('.queue-part').count()).toBe(19)
        expect((await more.innerText()).trim()).toBe('Show fewer')
        expect(await more.getAttribute('aria-expanded')).toBe('true')
      }
      // Nothing is wider than the panel and nothing in it scrolls sideways.
      expect.soft(await sideways(p), state).toEqual(fitsAcross)
      // Each part's text ends in an ellipsis inside its row, and the row inside the panel.
      const texts = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.wait-panel .queue-part')].map((row) => {
        const text = row.querySelector<HTMLElement>('.queue-text')!, panel = row.closest('.wait-panel')!.getBoundingClientRect()
        return { ellipsis: getComputedStyle(text).textOverflow === 'ellipsis', cut: text.scrollWidth > text.clientWidth, inRow: text.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5, inPanel: row.getBoundingClientRect().right <= panel.right - 1 }
      }))
      expect.soft(texts.filter((t) => !(t.ellipsis && t.cut && t.inRow && t.inPanel)), state).toEqual([])

      // The compact alternative: a finger's size, in its own column, over no text.
      const remove = await box(p, '.wait-panel .swipe-row-toggle')
      expect.soft(Math.min(remove.width, remove.height)).toBeGreaterThanOrEqual(44)
      const words = await boxes(p, '.wait-panel :is(.queue-line > *, .queue-part, .queue-parts-more, .queue-why, .queue-note)')
      expect.soft(words.filter((w) => meet(remove, w)), state).toEqual([])
      const line = await box(p, '.wait-panel .queue-line')
      expect.soft(remove.x).toBeGreaterThanOrEqual(line.right - 0.5)
      expect.soft(remove.y < line.bottom && remove.bottom > line.y).toBe(true)

      // At most half of what is above the message box, under the header, the chat's last message
      // still showing above it; the rows scroll in the panel and the switch row is its foot.
      const at = await room(p)
      expect.soft(at.panel.height, state).toBeLessThanOrEqual(Math.ceil(at.above / 2))
      expect.soft(at.panel.top).toBeGreaterThanOrEqual(at.header)
      expect.soft(at.lastShows, state).toBeGreaterThanOrEqual(24)
      expect.soft(at.foot.top).toBeGreaterThanOrEqual(at.rows.bottom - 0.5)
      expect.soft(at.foot.bottom).toBeLessThanOrEqual(at.panel.bottom)
      expect.soft(at.switchHit).toBe(true)
      if (state === 'open') expect.soft(at.rows.all).toBeGreaterThan(at.rows.shown)
    }

    // And back to three.
    await more.tap()
    await expect.poll(() => item.locator('.queue-part').count()).toBe(3)
    expect((await more.innerText()).trim()).toBe('16 more')
  } finally {
    await p.context().close()
  }
}, 90_000)

inBoth('phone 440: Merge says how many it takes, leaves out what was not delivered, and is off with the reason when nothing can go', async (app) => {
  const p = await f.page(PHONE, {}, { touch: true, ...app })
  try {
    // Four wait; one never reached the agent, so three go as one.
    const now = Date.now()
    await report([merged(now), ...plain(now), failed(now)])
    await openPanel(p, true)
    const list = p.locator('.wait-panel .queue-list')
    await expect.poll(() => list.locator('.queue-row').count()).toBe(4)
    const merge = list.locator('.queue-merge')
    expect((await merge.innerText()).trim()).toBe('Merge 3')
    expect(await merge.getAttribute('aria-disabled')).toBeNull()
    expect(await list.locator('.queue-merge-says').innerText()).toBe('3 will go as one. Left out: 1 not delivered.')
    expect(await sideways(p)).toEqual(fitsAcross)

    // Everything can go: the count alone.
    await report([merged(now), ...plain(now)])
    await expect.poll(async () => (await merge.innerText()).trim()).toBe('Merge 3')
    await expect.poll(() => list.locator('.queue-row').count()).toBe(3)
    expect(await list.locator('.queue-merge-says').count()).toBe(0)

    // Two wait and only one can go: off, and it says why; a press asks nothing of the agent.
    await report([merged(now), failed(now)])
    await expect.poll(() => merge.getAttribute('aria-disabled')).toBe('true')
    expect((await merge.innerText()).trim()).toBe('Merge')
    expect(await list.locator('.queue-merge-says').innerText()).toBe('Nothing to merge: only 1 can go. Left out: 1 not delivered.')
    let asked = 0
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/queue/actions')) asked++ })
    await merge.dispatchEvent('click')
    await p.waitForTimeout(300)
    expect(asked).toBe(0)
    expect(await sideways(p)).toEqual(fitsAcross)
  } finally {
    await report([merged(Date.now())])
    await p.context().close()
  }
}, 90_000)

// The desktop runs as a browser only; the iPad in both.
for (const [name, size, touch] of [['a desktop 1440', { width: 1440, height: 900 }, false], ['an iPad 1376', { width: 1376, height: 1032 }, true]] as const) {
  const each = touch ? inBoth : (title: string, body: (app: AppMode) => Promise<void>, timeout: number) => test.skipIf(!behaviour)(title, () => body({}), timeout)
  each(`${name}: the same list does not scroll sideways, and stays under the chat's header`, async (app) => {
    const p = await f.page(size, {}, { touch, ...app })
    try {
      await openPanel(p, touch)
      expect(await sideways(p)).toEqual(fitsAcross)
      const more = p.locator('.wait-panel .queue-parts-more')
      if (await more.count()) {
        await (touch ? more.tap() : more.click())
        await expect.poll(() => p.locator('.wait-panel .queue-part').count()).toBe(19)
        expect(await sideways(p)).toEqual(fitsAcross)
      }
      const at = await room(p)
      expect(at.panel.top).toBeGreaterThanOrEqual(at.header)
      expect(at.foot.bottom).toBeLessThanOrEqual(at.panel.bottom)
      // The inline action under a pointer, or the compact disclosure under a finger.
      if (!touch) await p.locator('.wait-panel .queue-row').hover()
      const remove = await box(p, touch ? '.wait-panel .swipe-row-toggle' : '.wait-panel .queue-actions button[aria-label="Remove"]')
      const words = await boxes(p, '.wait-panel :is(.queue-line > *, .queue-part, .queue-parts-more)')
      expect(words.filter((w) => meet(remove, w))).toEqual([])
    } finally {
      await p.context().close()
    }
  }, 90_000)
}

for (const theme of ['vocorum', 'dark']) for (const width of [390, 834, 1440]) {
  test.skipIf(!ready)(`Queue swipe and explicit controls ${theme} ${width}`, async () => {
    const touch = width < 1440
    const now = Date.now()
    await report([...plain(now), failed(now), merged(now)])
    const p = await f.page({ width, height: width === 834 ? 1194 : 844 }, { theme }, { touch, ios: touch })
    const calls: unknown[] = []
    const shot = async (scene: string) => {
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${shots}/queue-${theme}-${width}-${scene}.png` })
    }
    try {
      await p.route('**/queue/actions', r => {
        calls.push(r.request().postDataJSON())
        return r.fulfill({ json: { result: 'started' } })
      })
      await openPanel(p, touch)
      const panel = p.locator('.wait-panel[data-open]')
      const rows = panel.locator('.queue-row')
      const second = rows.nth(1), bad = rows.nth(2)
      const toggle = (r: Locator) => r.locator('.swipe-row-toggle')
      const shown = (r: Locator) => toggle(r).getAttribute('aria-expanded')
      const write = p.locator('.composer textarea').first()
      await write.fill('Kept while checking the queue')
      await write.blur()
      if (!(await panel.count())) await p.locator('.strip-count').click()
      await second.waitFor()
      await shot('closed')
      if (!touch) {
        await second.hover()
        await shot('actions')
        expect(await toggle(second).count()).toBe(0)
        await second.getByRole('button', { name: 'Move first' }).click()
        await expect.poll(() => calls).toEqual([{ item: 'plain-2', action: 'first' }])
        return
      }
      if (stage === 'before') { await shot('actions'); return }
      expect(await sideways(p)).toEqual(fitsAcross)
      expect(await second.getByRole('button', { name: 'Delete' }).count()).toBe(0)
      if (engine === 'chromium') {
        const c = await p.context().newCDPSession(p)
        const swipe = async (r: Locator, dx: number, dy = 0, cancel = false) => {
          // An expanded neighbour can leave only the top of this row visible.
          // Its unclipped midpoint can be on the Merge switch row instead.
          const { x, y, hit } = await r.evaluate((el, right) => {
            const b = el.getBoundingClientRect(), list = el.closest('.queue-rows')!.getBoundingClientRect()
            const x = b.x + b.width * (right ? 0.3 : 0.68)
            const y = (Math.max(b.top, list.top) + Math.min(b.bottom, list.bottom)) / 2
            return { x, y, hit: el.contains(document.elementFromPoint(x, y)) }
          }, dx > 0)
          expect(hit).toBe(true)
          await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{x,y}] })
          for (const d of [0.4, 0.75, 1]) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + d * dx, y: y + d * dy }] })
          await c.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
        }
        await swipe(second, -90, 0, true)
        expect(await shown(second)).toBe('false')
        await swipe(second, -125)
        expect(await shown(second)).toBe('true')
        await shot('actions')
        await swipe(second, 94)
        expect(await shown(second)).toBe('false')
        await swipe(second, -110)
        await swipe(bad, -130)
        expect(await shown(second)).toBe('false')
        expect(await shown(bad)).toBe('true')
        await shot('failed')
        await panel.locator('.queue-title').tap()
        expect(await shown(bad)).toBe('false')
        expect(calls).toEqual([])
      }
      await toggle(second).focus()
      await p.keyboard.press('Enter')
      await p.keyboard.press('Tab')
      expect(await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Move first')
      await p.keyboard.press('Escape')
      expect(await shown(second)).toBe('false')
      expect(await toggle(second).evaluate(el => el === document.activeElement)).toBe(true)
      await toggle(bad).tap()
      const retry = bad.getByRole('button', { name: 'Retry' })
      expect(await retry.locator('span').first().boundingBox()).toMatchObject({ width: 50, height: 50 })
      expect(calls).toEqual([])
      await retry.tap()
      await bad.getByText(/Already started/).waitFor()
      expect(await toggle(bad).count()).toBe(0)
      expect(calls).toEqual([{ item: 'failed-1', action: 'retry' }])
      expect(await write.inputValue()).toBe('Kept while checking the queue')
    } finally {
      await p.context().close()
      await report([merged(Date.now())])
    }
  }, 35_000)
}

// The sibling drawers, for the same fault: a long name, path or command with no space in it must not
// make a drawer wider than the phone or scroll it sideways. What the hub would send is given to the
// page as the hub's answers.
for (const theme of ['dark', 'vocorum']) {
  test.skipIf(!behaviour)(`waiting actions: reveal, confirm, replace and edit the exact source (${theme})`, async () => {
    const owner = await pairedDevice(f.hub, 'waiting author')
    const send = (content: string) => owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content } })
    const one = await send('Check the garden plan'), two = await send('Check the planting dates')
    const now = Date.now()
    const first = { id: 'choice', messageId: one.id, queuedAt: now - MIN }
    const next = { id: 'choice', messageId: two.id, queuedAt: now }
    await report([first, ...plain(now)])
    const p = await f.page(PHONE, { theme }, { ios: true, touch: true })
    const calls: unknown[] = []
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      await p.route('**/queue/actions', r => {
        calls.push(r.request().postDataJSON())
        return r.fulfill({ json: { result: 'started' } })
      })
      await openPanel(p, true)
      const panel = p.locator('.wait-panel[data-open]')
      const row = panel.locator('.queue-row').first()
      const toggle = row.getByRole('button', { name: /^Actions for queued message 1/ })
      const edit = row.getByRole('button', { name: 'Edit', exact: true })
      const remove = row.getByRole('button', { name: 'Delete', exact: true })
      const confirm = row.getByRole('group', { name: 'Delete from queue?' })
      const shot = async (step: string) => {
        if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${shots}/waiting-${theme}-${step}.png` })
      }
      await row.getByText('Check the garden plan').waitFor()
      expect(await edit.count()).toBe(0)
      expect(await remove.count()).toBe(0)
      expect(await panel.locator('.queue-row').nth(1).locator('.queue-actions').getByText('Edit').count()).toBe(0)
      if (engine === 'chromium') {
        const client = await p.context().newCDPSession(p)
        const face = row.locator('.swipe-row-face')
        const start = (await face.boundingBox())!
        const at = (dx: number) => [{ x: start.x + 240 - dx, y: start.y + start.height / 2 }]
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
        for (const dx of [32, 74, 180]) {
          await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(dx) })
          await expect.poll(async () => Math.round(start.x - (await face.boundingBox())!.x)).toBe(Math.min(dx, 120))
          expect(await remove.count()).toBe(0)
        }
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await client.detach()
        await edit.waitFor()
        expect(calls).toEqual([])
        await row.locator('.queue-main').tap()
        await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('false')
      }
      await toggle.tap()
      await edit.waitFor()
      expect(await remove.count()).toBe(1)
      expect((await remove.boundingBox())!.x - (await edit.boundingBox())!.x).toBe(60)
      expect(await edit.locator('span').first().boundingBox()).toMatchObject({ width: 50, height: 50 })
      expect(await remove.locator('span').first().boundingBox()).toMatchObject({ width: 50, height: 50 })
      for (const button of [edit, remove]) {
        expect(await button.evaluate(el => {
          const r = el.getBoundingClientRect(), row = el.closest('.queue-top')!.getBoundingClientRect()
          return r.top >= row.top && r.bottom <= row.bottom && [r.top + 3, r.bottom - 3].every(y => el.contains(document.elementFromPoint(r.x + r.width / 2, y)))
        })).toBe(true)
      }
      await shot('shown')
      await remove.tap()
      await confirm.waitFor()
      await shot('confirm')
      const cancel = confirm.getByRole('button', { name: 'Cancel' })
      expect(await cancel.evaluate(el => el === document.activeElement)).toBe(true)
      await cancel.press('Enter')
      expect(await remove.evaluate(el => el === document.activeElement)).toBe(true)
      await remove.tap()
      await confirm.waitFor()
      await report([next, ...plain(now)])
      await row.getByText('Check the planting dates').waitFor()
      expect(await confirm.count()).toBe(0)
      expect(await toggle.getAttribute('aria-expanded')).toBe('false')
      await p.keyboard.press('Enter')
      expect(calls).toEqual([])
      await toggle.tap()
      await edit.tap()
      const editor = p.locator(`#m-${two.id} .edit-box textarea`)
      await editor.waitFor()
      expect(await editor.inputValue()).toBe('Check the planting dates')
      expect(await p.locator(`#m-${one.id} .edit-box`).count()).toBe(0)
      await editor.press('Escape')
      await p.locator('.strip-count').tap()
      await toggle.tap()
      await remove.tap()
      expect(calls).toEqual([])
      await confirm.getByRole('button', { name: 'Delete' }).tap()
      await expect.poll(() => calls).toEqual([{ item: 'choice', action: 'remove' }])
    } finally { await p.context().close(); await report([merged(Date.now())]) }
  }, 35_000)
}

test.skipIf(!behaviour || engine !== 'chromium')('a diagonal vertical pan scrolls the waiting list without revealing or invoking actions', async () => {
  const now = Date.now()
  await report(Array.from({ length: 12 }, (_, i) => ({ id: `pan-${i}`, from, text: `Waiting row ${i}`, queuedAt: now - i * MIN })))
  const p = await f.page(PHONE, { theme: 'dark' }, { ios: true, touch: true })
  const calls: unknown[] = []
  try {
    await p.route('**/queue/actions', r => { calls.push(r.request().postDataJSON()); return r.fulfill({ json: { result: 'gone' } }) })
    await openPanel(p, true)
    const list = p.locator('.wait-panel[data-open] .queue-rows')
    const bounds = (await list.boundingBox())!
    const c = await p.context().newCDPSession(p)
    const points = (d: number) => [{ x: bounds.x + bounds.width * .64 - d * .38, y: bounds.y + bounds.height * .72 - d }]
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0) })
    for (const distance of [18, 48, 82, 120]) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(distance) })
    await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await c.detach()
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(20)
    expect(await list.locator('.queue-top[data-open]').count()).toBe(0)
    expect(calls).toEqual([])
  } finally { await p.context().close(); await report([merged(Date.now())]) }
}, 30_000)

const LONG = 'release_candidate_build_and_publish_pipeline_for_the_archive_importer_with_every_optional_stage_enabled'
const LONG_PATH = `/srv/projects/${LONG}/artifacts/${LONG}.tar.zst`
// What reaches past the drawer's edges, and which of its scrolling boxes scroll sideways.
const drawerSideways = (p: Page) => p.evaluate(() => {
  const panel = document.querySelector<HTMLElement>('.side-panel')!
  const edge = panel.getBoundingClientRect()
  const name = (el: Element) => (typeof el.className === 'string' && el.className) || el.tagName
  const all = [...panel.querySelectorAll<HTMLElement>('*')].filter((el) => el.getClientRects().length > 0)
  const past = all.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > edge.right + 0.5 || r.left < edge.left - 0.5) })
  const scrolls = all.filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowX + getComputedStyle(el).overflowY) && el.scrollWidth > el.clientWidth)
  return { past: [...new Set(past.map(name))].slice(0, 8), scrolls: scrolls.map(name), page: document.documentElement.scrollWidth > innerWidth }
})
const drawer = (p: Page, title: string) => p.locator('.side-panel', { has: p.locator('.panel-title', { hasText: title }) })
const service = (name: string, more: object = {}) => ({ unit: `${name}.service`, kind: 'service', description: `Runs ${LONG_PATH}`, status: 'running', sub: 'running', pid: 41, since: new Date().toISOString(), restarts: 0, enabled: true, transient: false, version: LONG, next: null, threads: [thread], timer: null, runs: null, ...more })

inBoth('phone 440, Services: a long unbroken unit name, description, version or history line does not widen the drawer or scroll it sideways', async (app) => {
  const p = await f.page(PHONE, {}, { touch: true, ...app })
  try {
    await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: [service(LONG), service('indexer', { status: 'failed', sub: 'exit-code' })] } }))
    await p.route('**/client/services/*/events', (r) => r.fulfill({ json: { events: [{ unit: `${LONG}.service`, at: Date.now() - MIN, kind: 'failed', detail: LONG_PATH }, { unit: `${LONG}.service`, at: Date.now() - 2 * MIN, kind: 'started', detail: LONG_PATH }] } }))
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .icon-button.menu').tap()
    await openDashboardTab(p, 'Services', true)
    const panel = drawer(p, 'Machines')
    await panel.locator('.service-row').first().waitFor()
    await p.waitForTimeout(400)
    expect.soft(await drawerSideways(p), 'the list').toEqual(fitsAcross)
    await panel.locator('.service-row').first().tap()
    await p.locator('.side-panel .service-detail .history li').first().waitFor()
    await p.waitForTimeout(400)
    expect.soft(await drawerSideways(p), 'one service').toEqual(fitsAcross)
  } finally {
    await p.context().close()
  }
}, 90_000)

inBoth('phone 440, Scheduled: a long unbroken path in a message, a reason or the prompt of a routine does not widen the drawer or scroll it sideways', async (app) => {
  const p = await f.page(PHONE, {}, { touch: true, ...app })
  try {
    const at = Date.now() + 3 * 3600_000
    const schedule = (id: string, more: object) => ({ id, kind: 'message', channel_id: thread, message_id: null, content: `Post ${LONG_PATH}`, cron: null, next_at: at, status: 'pending', last_run_at: null, last_result: null, created_at: Date.now() - MIN, ...more })
    await p.route('**/client/schedules', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { schedules: [schedule('s1', {}), schedule('s2', { status: 'failed', next_at: null, last_run_at: Date.now() - MIN, last_result: `Could_not_open_${LONG_PATH}` }), schedule('s3', { kind: 'reminder', content: LONG_PATH })] } }) : r.fallback()))
    await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: [{ id: 'r1', prompt: `Read ${LONG_PATH} and follow it`, schedule: '0 2 * * * (UTC)', channel_id: f.demo.kimaki.id, thread_id: thread, agent: 'build', model: 'model-large', next_run: null, status: 'paused' }] }] } }))
    await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [] } }))
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .icon-button.menu').tap()
    await openDashboardTab(p, 'Scheduled', true)
    await drawer(p, 'Agents').locator('.reminder-row').nth(3).waitFor()
    await p.waitForTimeout(400)
    expect.soft(await drawerSideways(p)).toEqual(fitsAcross)
  } finally {
    await p.context().close()
  }
}, 90_000)

inBoth('phone 440, Linked sessions: a long unbroken thread or project name, status or last message does not widen the drawer or scroll it sideways', async (app) => {
  const p = await f.page(PHONE, {}, { touch: true, ...app })
  try {
    const at = new Date(Date.now() - MIN).toISOString()
    const link = (id: string, more: object = {}) => ({ id, kind: 'liaison', count: 3, last: at, messageId: '1', messageChannelId: thread, exchange: { messageId: '1', channelId: id, authorId: '1', at, text: `See ${LONG_PATH}` }, ...more })
    await p.route(`**/client/channels/${thread}/links`, (r) => r.fulfill({ json: { links: [link(longThread, { waits: [{ side: 'here', text: LONG_PATH, since: at }] }), link(f.demo.thread.id, { kind: 'spawned' })] } }))
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-item', { hasText: 'Linked sessions' }).tap()
    await drawer(p, 'Linked sessions').locator('.link-item').nth(1).waitFor()
    await p.waitForTimeout(400)
    expect.soft(await drawerSideways(p)).toEqual(fitsAcross)
  } finally {
    await p.context().close()
  }
}, 90_000)

// The pair for the report: the merged item as it opens, and with all its parts.
for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!stills)(`stills: the merged item on a 440pt phone (${theme})`, async () => {
    const p = await f.page(PHONE, theme === 'vocorum' ? {} : { theme }, { touch: true })
    try {
      await openPanel(p, true)
      await still(p, `queue-merged-${theme}`)
      // A build from before the fold lists every part at once: the same view again.
      const more = p.locator('.wait-panel .queue-parts-more')
      if (await more.count()) {
        await more.tap()
        await expect.poll(() => p.locator('.wait-panel .queue-part').count()).toBe(19)
      }
      await still(p, `queue-merged-open-${theme}`)
      // Four wait and one was not delivered: what Merge says it takes.
      if (await more.count()) await more.tap()
      const now = Date.now()
      await report([merged(now), ...plain(now), failed(now)])
      await expect.poll(() => p.locator('.wait-panel .queue-row').count()).toBe(4)
      await still(p, `queue-merge-count-${theme}`)
    } finally {
      await report([merged(Date.now())])
      await p.context().close()
    }
  }, 90_000)
}

// The same list where it is a popover grown from the count: a desktop, and an iPad under a finger.
for (const [mode, app] of MODES) test.skipIf(!ready)(`phone ${mode}: finish a job during one merge, keep all 19 prompts and the draft`, async () => {
  const input = parts(Date.now())
  await report(input)
  const job = `/hub/jobs/${thread}/import`
  expect((await fromBot(job, 'PUT', { label: 'Import records', value: 2, max: 3 })).status).toBe(200)
  const p = await f.page(PHONE, {}, { touch: true, ...app })
  const requests: unknown[] = []
  let release: () => void = () => {}
  const answer = new Promise<void>(resolve => { release = resolve })
  await p.route(`**/client/threads/${thread}/queue/actions`, async route => {
    requests.push(route.request().postDataJSON())
    await answer
    await report([{ ...merged(Date.now()), parts: input }])
    await route.fulfill({ json: { result: 'done' } })
  })
  try {
    await f.go(p, `#/c/${thread}`)
    const draft = 'A pending note.\n'.repeat(16)
    const field = p.locator('.composer textarea').first()
    await field.fill(draft)
    await field.blur()
    const count = p.locator('.strip-count')
    await count.filter({ hasText: '1 job · 19 waiting' }).tap()
    const panel = p.locator('.wait-panel[data-open]')
    const snapshot = async (step: string) => {
      if (!stage) return
      for (const theme of ['vocorum', 'dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await panel.screenshot({ path: `${shots}/queue-${stage}-${mode}-${step}-${theme}.png`, animations: 'disabled' })
      }
    }
    await panel.locator('.waiting-jobs').waitFor()
    await snapshot('mixed')
    const merge = panel.getByRole('button', { name: 'Merge 19', exact: true })
    await merge.tap()
    await panel.getByText('Merging, waiting for the agent…').waitFor()
    expect(await merge.getAttribute('aria-disabled')).toBe('true')
    expect((await fromBot(job, 'PUT', { state: 'done', value: 3 })).status).toBe(200)
    await expect.poll(() => count.innerText()).toBe('19 waiting')
    expect(await panel.locator('.waiting-jobs').count()).toBe(0)
    expect(await panel.locator('.queue-merge-note').innerText()).toContain('Merging')
    await snapshot('pending')
    release()
    await panel.getByText('19 messages as one').waitFor()
    await expect.poll(() => count.innerText()).toBe('1 waiting')
    await panel.getByRole('button', { name: '16 more' }).tap()
    expect(await panel.locator('.queue-part .queue-text').allTextContents()).toEqual(input.map(part => part.text))
    expect(await sideways(p)).toEqual(fitsAcross)
    const composer = await box(p, '.composer-box'), list = await box(p, '.wait-panel')
    expect([list.x, list.right]).toEqual([composer.x, composer.right])
    expect((await room(p)).switchHit).toBe(true)
    expect(await field.inputValue()).toBe(draft)
    expect(requests).toEqual([{ action: 'merge', item: 'all' }])
    await snapshot('expanded')
  } finally {
    release()
    await p.context().close()
    await fromBot(job, 'PUT', { state: 'done' })
  }
}, 60_000)

for (const [name, size, touch] of [['desktop', { width: 1440, height: 900 }, false], ['ipad', { width: 1376, height: 1032 }, true]] as const) {
  test.skipIf(!stills)(`stills: the merged item on ${name}`, async () => {
    const p = await f.page(size, {}, { touch })
    try {
      await openPanel(p, touch)
      await still(p, `queue-merged-${name}`)
      const more = p.locator('.wait-panel .queue-parts-more')
      if (await more.count()) {
        await (touch ? more.tap() : more.click())
        await expect.poll(() => p.locator('.wait-panel .queue-part').count()).toBe(19)
      }
      if (!touch) await p.locator('.wait-panel .queue-row').hover()
      await still(p, `queue-merged-open-${name}`, undefined, touch ? {} : { pointer: { x: 0, y: 0 } })
    } finally {
      await p.context().close()
    }
  }, 90_000)
}
