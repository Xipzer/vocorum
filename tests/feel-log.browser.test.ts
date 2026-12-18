// How his gestures felt, from his own use (web/src/perf.ts mark, web/src/telemetry.ts, src/telemetry.ts):
// on a phone opened as the iPhone app, with his recording on, a long press to a message's sheet, a
// drag of that sheet, the + drawer opened and closed and a scroll of the chat each reach the hub as
// an event of its kind, with the time from the touch to the first changed frame and the frames lost,
// and nothing that says what was touched. A "felt wrong" mark (the app's shake) sends the gestures
// of the ten seconds before it as one flagged batch. FEEL_STILLS=<dir> takes the stills of where the
// marks are shown (Settings, Privacy) in Vocorum and Dark, at 1600x1000.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import type { TelemetryBatch } from '../src/telemetry.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.hub.telemetry.set(true)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const dir = () => path.join(f.hub.options.paths.root, 'telemetry')
const batches = (): TelemetryBatch[] => (fs.existsSync(dir()) ? fs.readdirSync(dir(), { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('.jsonl')).flatMap((p) => fs.readFileSync(path.join(dir(), p), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as TelemetryBatch)) : [])
const raw = () => JSON.stringify(batches())
const GESTURE = /^(mic-|drawer-|kb-|press-|sheet-|list-)/
const gestures = (list: TelemetryBatch[]) => list.flatMap((b) => b.events).filter((e) => GESTURE.test(e.k))

async function drag(p: Page, cdp: CDPSession, x: number, from: number, to: number) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + ((to - from) * i) / 12 }] })
    await p.waitForTimeout(16)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.waitForTimeout(400)
}
// A finger down the chat: the list scrolls back towards older messages.
const scrollList = async (p: Page, cdp: CDPSession) => {
  const r = (await p.locator('.chat-history').boundingBox())!
  await drag(p, cdp, r.x + r.width / 2, r.y + 120, r.y + 420)
}
const sendNow = (p: Page) => p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))

test.skipIf(!behaviour)('in the app: each gesture reaches the hub as its kind with its timing and frames lost, never what was touched; a felt-wrong mark sends the last ten seconds as one batch', async () => {
  // A long chat, so that it scrolls.
  const thread = await f.demo.kimaki.threads.create({ name: 'Feel of a long chat' })
  for (let i = 0; i < 40; i++) await thread.send(`Line ${i} of a long chat, private words.`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.messages .message').last().waitFor()
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    const cdp = await p.context().newCDPSession(p)

    // A scroll more than ten seconds before the mark: sent as it is, and not part of the mark.
    await scrollList(p, cdp)
    await expect.poll(() => p.evaluate(() => (window as unknown as { perfLog(): { feel: Array<{ kind: string }> } }).perfLog().feel.map((r) => r.kind))).toEqual(['list-scroll'])
    await p.waitForTimeout(10_500)
    const since = await p.evaluate(() => Date.now())

    // A long press on a message, to its sheet.
    // One in view, the chat having scrolled back.
    const m = await p.evaluate(() => {
      const r = [...document.querySelectorAll('.messages .message')].map((el) => el.getBoundingClientRect()).find((r) => r.top > 200 && r.bottom < 600)!
      return { x: r.x, y: r.y }
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: m.x + 60, y: m.y + 12 }] })
    // Another input while the finger rests (a key here; on his phone another finger, or the lift
    // of the tap that closed the last sheet): the press is still timed from its own touch (row X084:
    // timed from the last input, a 545 ms press read 72 ms).
    await p.waitForTimeout(380)
    await p.keyboard.press('Shift')
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await p.waitForTimeout(100)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.waitForTimeout(500)
    // The sheet drawn down by its handle, until it goes.
    const grab = (await p.locator('.sheet-layer.phone .grab').boundingBox())!
    await drag(p, cdp, grab.x + grab.width / 2, grab.y + grab.height / 2, grab.y + 300)
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    // The + drawer, opened and closed.
    const plus = p.getByRole('button', { name: 'Add to message' })
    await plus.tap()
    await p.locator('.attach-sheet').waitFor()
    await p.waitForTimeout(400)
    await p.getByRole('button', { name: /Close|Add to message/ }).first().tap()
    await p.locator('.attach-sheet').waitFor({ state: 'detached' })
    await p.waitForTimeout(300)
    // And the chat scrolled again.
    await scrollList(p, cdp)
    await p.waitForTimeout(600)

    // His shake, as the app tells the page.
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:felt-wrong')))
    await waitFor(() => batches().some((b) => b.felt === 'wrong'))
    await sendNow(p)
    await waitFor(() => gestures(batches().filter((b) => !b.felt)).length >= 6)

    const expected = ['list-scroll', 'press-sheet', 'sheet-open', 'sheet-drag', 'drawer-open', 'drawer-close', 'list-scroll']
    const flowing = gestures(batches().filter((b) => !b.felt))
    expect(flowing.map((e) => e.k)).toEqual(expected)
    for (const e of flowing) {
      // Its kind, when, the kind of view, its time to the first change and its frames lost: nothing else.
      expect(Object.keys(e).sort(), e.k).toEqual(['c', 'k', 'm', 'ms', 't', 'v'])
      expect(e.ms, e.k).toBeGreaterThanOrEqual(0)
      expect(e.ms, e.k).toBeLessThan(2000)
      expect(e.c, e.k).toBeGreaterThanOrEqual(0)
    }
    // A long press is timed from the touch: the hold's own time is in it.
    expect(flowing.find((e) => e.k === 'press-sheet')!.ms).toBeGreaterThanOrEqual(450)

    const marks = batches().filter((b) => b.felt === 'wrong')
    expect(marks).toHaveLength(1)
    const mark = marks[0]!
    expect(mark.app).toBe('0.2.70; ios')
    // The ten seconds before it only: the first scroll is not in it.
    expect(mark.events.map((e) => e.k)).toEqual(expected.slice(1))
    for (const e of mark.events) {
      expect(Object.keys(e).sort(), e.k).toEqual(['c', 'k', 'm', 'ms', 't', 'v'])
      expect(e.t).toBeGreaterThanOrEqual(since - 50)
    }
    // Nothing he wrote, no name of the thread, no id of it or of a message.
    expect(raw()).not.toMatch(/private words|Feel of a long chat|Line \d/)
    expect(raw()).not.toContain(thread.id)
    expect(raw()).not.toMatch(/\d{17,20}/)
  } finally {
    await p.context().close()
  }
}, 120_000)

// Where the marks are shown: Settings, Privacy, under the recording switch.
const stillsTo = process.env['FEEL_STILLS']
test.skipIf(!behaviour)('the owner sees the mark in Settings, each gesture with its time to the first change and frames lost', async () => {
  for (const theme of ['vocorum', 'dark']) {
    const p = await f.page({ width: 1600, height: 1000 }, theme === 'vocorum' ? {} : { theme })
    try {
      await f.go(p, '')
      await p.getByRole('button', { name: 'Settings', exact: true }).click()
      await p.getByRole('button', { name: 'User settings' }).click()
      await p.getByRole('dialog', { name: 'Settings' }).getByText('Privacy', { exact: true }).first().click()
      const group = p.locator('.settings-group', { has: p.getByRole('heading', { name: 'Felt wrong' }) })
      await group.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      const lines = (await group.locator('.settings-item-note > div').allInnerTexts())
      expect(lines.map((line) => line.split(':')[0])).toEqual(['press-sheet', 'sheet-open', 'sheet-drag', 'drawer-open', 'drawer-close', 'list-scroll'])
      for (const line of lines) expect(line).toMatch(/^[a-z-]+: \d+ ms to the first change, \d+ frames? lost$/)
      if (!stillsTo) continue
      await p.mouse.move(0, 0)
      await p.waitForTimeout(500)
      await p.screenshot({ path: path.join(stillsTo, `08-feel-log-${theme}.png`) })
    } finally {
      await p.context().close()
    }
  }
}, 120_000)

// The app's own moves (feature native-moves): the iPhone app times the keyboard and each touch on its
// main thread and tells the page once each is done. They join the gestures of the seconds before a
// mark with exactly the numbers the app sent, a detail that is not those numbers is not kept, and
// Settings shows them beside the page's own.
test.skipIf(!behaviour)("in the app: its own moves go with a felt-wrong mark with their numbers only, and show in Settings", async () => {
  const before = batches().filter((b) => b.felt === 'wrong').length
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, '')
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
    await p.evaluate(() => {
      const move = (detail: unknown) => window.dispatchEvent(new CustomEvent('vocorum:native-move', { detail }))
      move({ kind: 'keyboard', ms: 480, frames: 26, late: 1, longestMs: 58, hz: 60, text: 'hello' })
      move({ kind: 'touch', ms: 210, frames: 25, late: 0, longestMs: 9, hz: 120 })
      move({ kind: 'touch', ms: 'long', frames: 3, late: 0, longestMs: 9, hz: 120 })
      move({ kind: 'wobble', ms: 10, frames: 1, late: 0, longestMs: 9, hz: 60 })
      window.dispatchEvent(new Event('vocorum:felt-wrong'))
    })
    await waitFor(() => batches().filter((b) => b.felt === 'wrong').length > before)
    // The newest mark: the files are read device by device, not in the order they were written.
    const mark = batches().filter((b) => b.felt === 'wrong').sort((a, b) => a.at - b.at).at(-1)!
    const moves = mark.events.filter((e) => e.k.startsWith('native-'))
    expect(moves.map(({ k, ms, frames, late, longestMs, hz }) => ({ k, ms, frames, late, longestMs, hz }))).toEqual([
      { k: 'native-keyboard', ms: 480, frames: 26, late: 1, longestMs: 58, hz: 60 },
      { k: 'native-touch', ms: 210, frames: 25, late: 0, longestMs: 9, hz: 120 },
    ])
    for (const e of moves) expect(Object.keys(e).sort(), e.k).toEqual(['frames', 'hz', 'k', 'late', 'longestMs', 'm', 'ms', 't', 'v'])
    // Sent as they are done too, as the gestures are.
    await sendNow(p)
    await waitFor(() => batches().filter((b) => !b.felt).flatMap((b) => b.events).filter((e) => e.k.startsWith('native-')).length === 2)
    expect(raw()).not.toContain('hello')
  } finally {
    await p.context().close()
  }
  const d = await f.page({ width: 1600, height: 1000 })
  try {
    await f.go(d, '')
    await d.getByRole('button', { name: 'Settings', exact: true }).click()
    await d.getByRole('button', { name: 'User settings' }).click()
    await d.getByRole('dialog', { name: 'Settings' }).getByText('Privacy', { exact: true }).first().click()
    const group = d.locator('.settings-group', { has: d.getByRole('heading', { name: 'Felt wrong' }) })
    await expect.poll(() => group.locator('.settings-item-note').first().locator('> div').allInnerTexts()).toEqual(['native keyboard: 480 ms, 26 frames, 1 late, longest 58 ms at 60 Hz', 'native touch: 210 ms, 25 frames, 0 late, longest 9 ms at 120 Hz'])
  } finally {
    await d.context().close()
  }
}, 120_000)
