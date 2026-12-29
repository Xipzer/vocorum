// How the user's gestures felt, from his own use (web/src/perf.ts mark, web/src/telemetry.ts, src/telemetry.ts):
// on a phone opened as the iPhone app, with the recording on, a long press to a message's sheet, a
// drag of that sheet, the + drawer opened and closed and a scroll of the chat each reach the hub as
// an event of its kind, with the time from the touch to the first changed frame and the frames lost,
// and nothing that says what was touched. A "felt wrong" mark (the app's shake) sends the gestures
// of the ten seconds before it as one flagged batch. FEEL_STILLS=<dir> takes the stills of where the
// marks are shown (Settings, Privacy) in Vocorum and Dark, at 1600x1000.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { finger, settle } from './touch-kit.ts'
import type { TelemetryBatch } from '../src/telemetry.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  await f.hub.telemetry.set(true)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const dir = () => path.join(f.hub.options.paths.root, 'telemetry')
const batches = (): TelemetryBatch[] => (fs.existsSync(dir()) ? fs.readdirSync(dir(), { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('.jsonl')).flatMap((p) => fs.readFileSync(path.join(dir(), p), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as TelemetryBatch)) : [])
const raw = () => JSON.stringify(batches())
const GESTURE = /^(mic-|drawer-|kb-|press-|sheet-|list-)/
const gestures = (list: TelemetryBatch[]) => list.flatMap((b) => b.events).filter((e) => GESTURE.test(e.k))
// By when each was (`m`): a sheet let go of is kept at the lift, the drag it ends only once its frames
// are counted, so the two can come in either order.
const byTime = <T extends { m: number }>(list: T[]) => [...list].sort((a, b) => a.m - b.m)
// What a sheet let go of carries: what it did and what that was decided on, nothing else.
const RELEASE_KEYS = ['dy', 'gap', 'k', 'm', 'moves', 's', 'sp', 't', 'v']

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
    // Another input while the finger rests (a key here; on a phone another finger, or the lift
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
    await waitFor(() => gestures(batches().filter((b) => !b.felt)).length >= 7)

    const expected = ['list-scroll', 'press-sheet', 'sheet-open', 'sheet-drag', 'sheet-release', 'drawer-open', 'drawer-close', 'list-scroll']
    const flowing = byTime(gestures(batches().filter((b) => !b.felt)))
    expect(flowing.map((e) => e.k)).toEqual(expected)
    for (const e of flowing) {
      if (e.k === 'sheet-release') {
        // The sheet drawn down 300 px went: its word, how far, the last move's speed, the gap to the lift and the moves seen.
        expect(Object.keys(e).sort()).toEqual(RELEASE_KEYS)
        expect(e.s).toBe('closed')
        expect(e.dy).toBeGreaterThan(110)
        expect(e.moves).toBeGreaterThanOrEqual(1)
        expect(e.gap).toBeGreaterThanOrEqual(0)
        continue
      }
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
    expect(byTime(mark.events).map((e) => e.k)).toEqual(expected.slice(1))
    for (const e of mark.events) {
      expect(Object.keys(e).sort(), e.k).toEqual(e.k === 'sheet-release' ? RELEASE_KEYS : ['c', 'k', 'm', 'ms', 't', 'v'])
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
      // In the order they were kept: the sheet let go of may stand before the drag it ended.
      expect(lines.map((line) => line.split(':')[0]).sort()).toEqual(['press-sheet', 'sheet-open', 'sheet-drag', 'sheet-release', 'drawer-open', 'drawer-close', 'list-scroll'].sort())
      for (const line of lines) expect(line).toMatch(line.startsWith('sheet-release') ? /^sheet-release: closed after \d+ px, last move -?[\d.]+ px\/ms, \d+ ms before the touch ended, \d+ moves?$/ : /^[a-z-]+: \d+ ms to the first change, \d+ frames? lost$/)
      if (!stillsTo) continue
      await p.mouse.move(0, 0)
      await p.waitForTimeout(500)
      await p.screenshot({ path: path.join(stillsTo, `08-feel-log-${theme}.png`) })
    } finally {
      await p.context().close()
    }
  }
}, 120_000)

// A sheet that stays after a flick on a phone is read from this record (GEST-005, on an iPhone:
// the sheet took the flick and stayed, and nothing said what the page had seen of the touch).
// The finger here keeps its own clock (touch-kit), so each speed and gap is the one written. That
// clock is Chromium's (a CDP session), as is the touch of this file's first case: not run in WebKit.
test.skipIf(!behaviour || engine === 'webkit')('in the app: a sheet let go of leaves what it did and what that was decided on: held, ended on a slow move or cut it stays; thrown up or drawn down it takes its other height; thrown it goes', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Sheet let go' })
  for (let i = 0; i < 4; i++) await thread.send(`Row ${i}.`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.messages .message').last().waitFor()
    const cdp = await p.context().newCDPSession(p)
    const sheet = p.locator('.sheet-layer.phone .sheet')
    // A long press on a message, to its sheet, standing at its half height.
    const m = (await p.locator('.messages .message').last().boundingBox())!
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: m.x + 60, y: m.y + 12 }] })
    await sheet.waitFor()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await settle(p, '.sheet-layer.phone')
    type Release = { dy: number; v: number; gap: number; moves: number; out: string }
    const releases = () => p.evaluate(() => (window as unknown as { perfLog(): { feel: Array<Release & { kind: string }> } }).perfLog().feel.filter((r) => r.kind === 'sheet-release').map(({ dy, v, gap, moves, out }) => ({ dy, v, gap, moves, out })))
    // Down on the handle, then `steps` moves of 18 px (`by`: up is less), 16 ms apart on the finger's
    // clock: 1.125 px/ms.
    const pull = async (steps: number, by = 18) => {
      const grab = (await p.locator('.sheet-layer.phone .grab').boundingBox())!
      const hand = await finger(p, { x: grab.x + grab.width / 2, cdp })
      const y = grab.y + grab.height / 2
      await hand.down(y)
      for (let i = 1; i <= steps; i++) await hand.move(y + by * i, undefined, { quick: true })
      return { hand, y: y + by * steps }
    }
    // The `n`th record, as written: its word, distance and moves exactly; its speed and gap as the
    // finger's clock reached the page. A move is put on the page's clock as it is sent, so on a loaded
    // machine its 16 ms reads up to about a millisecond either way (1.091 to 1.176 for 1.125): the
    // speed is held to a tenth of itself, which still tells a throw from a move that is all but still.
    const last = async (n: number, want: Release) => {
      await expect.poll(async () => (await releases()).length).toBe(n)
      const { v, gap, ...rest } = (await releases()).at(-1)!
      expect(rest).toEqual({ dy: want.dy, moves: want.moves, out: want.out })
      expect(Math.abs(v - want.v), `speed ${v}`).toBeLessThan(Math.max(0.03, Math.abs(want.v) * 0.1))
      expect(Math.abs(gap - want.gap), `gap ${gap}`).toBeLessThanOrEqual(3)
    }

    // 90 px down and held 300 ms before the lift: the last move was fast, but long ago. It goes back.
    let { hand } = await pull(5)
    hand.rest(300)
    await hand.up({ quick: true })
    await last(1, { dy: 90, v: 1.125, gap: 308, moves: 5, out: 'back' })
    await settle(p, '.sheet-layer.phone')
    expect(await sheet.count()).toBe(1)

    // 90 px in 80 ms, then slowed to a px a move for the 80 ms before the lift: the speed of the last
    // 60 ms counts, and that is all but still. Back. (One such move alone is the finger rolling off the
    // glass, and the throw before it stands: flick-release.browser.test.ts.)
    let at: number
    ;({ hand, y: at } = await pull(5))
    for (let i = 1; i <= 5; i++) await hand.move(at + i, undefined, { quick: true })
    await hand.up({ quick: true })
    await last(2, { dy: 95, v: 0.0625, gap: 8, moves: 10, out: 'back' })
    await settle(p, '.sheet-layer.phone')
    expect(await sheet.count()).toBe(1)

    // The same throw, but the touch is taken and not lifted (a touchcancel): cut, and back whatever its speed.
    ;({ hand } = await pull(5))
    await hand.cancel({ quick: true })
    await last(3, { dy: 90, v: 1.125, gap: 8, moves: 5, out: 'cut' })
    await settle(p, '.sheet-layer.phone')
    expect(await sheet.count()).toBe(1)

    // Thrown up from its half height: its whole one. It follows the finger no further than it can rise.
    const top = async () => Math.round((await sheet.boundingBox())!.y)
    const half = await top()
    const room = await sheet.evaluate((el) => parseFloat((el as unknown as { style: { getPropertyValue(name: string): string } }).style.getPropertyValue('--half-down')))
    expect(room).toBeGreaterThan(0)
    ;({ hand } = await pull(5, -18))
    await hand.up({ quick: true })
    await last(4, { dy: -Math.min(90, room), v: -1.125, gap: 8, moves: 5, out: 'full' })
    await settle(p, '.sheet-layer.phone')
    await expect.poll(top).toBe(half - room)

    // From its whole height, 90 px down and held before the lift: its half height again.
    ;({ hand } = await pull(5))
    hand.rest(300)
    await hand.up({ quick: true })
    await last(5, { dy: 90, v: 1.125, gap: 308, moves: 5, out: 'half' })
    await settle(p, '.sheet-layer.phone')
    await expect.poll(top).toBe(half)

    // The throw itself, 90 px in 80 ms and lifted 8 ms after its last move: it goes.
    ;({ hand } = await pull(5))
    await hand.up({ quick: true })
    await last(6, { dy: 90, v: 1.125, gap: 8, moves: 5, out: 'closed' })
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  } finally {
    await p.context().close()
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
      move({ kind: 'touch', ms: 210, frames: 25, late: 0, longestMs: 9, hz: 120, held: 'a word' })
      move({ kind: 'touch', ms: 90, frames: 5, late: 0, longestMs: 17, hz: 60, held: 'saving' })
      move({ kind: 'touch', ms: 'long', frames: 3, late: 0, longestMs: 9, hz: 120 })
      move({ kind: 'wobble', ms: 10, frames: 1, late: 0, longestMs: 9, hz: 60 })
      window.dispatchEvent(new Event('vocorum:felt-wrong'))
    })
    await waitFor(() => batches().filter((b) => b.felt === 'wrong').length > before)
    // The newest mark: the files are read device by device, not in the order they were written.
    const mark = batches().filter((b) => b.felt === 'wrong').sort((a, b) => a.at - b.at).at(-1)!
    const moves = mark.events.filter((e) => e.k.startsWith('native-'))
    expect(moves.map(({ k, ms, frames, late, longestMs, hz, s }) => ({ k, ms, frames, late, longestMs, hz, s }))).toEqual([
      { k: 'native-keyboard', ms: 480, frames: 26, late: 1, longestMs: 58, hz: 60, s: undefined },
      { k: 'native-touch', ms: 210, frames: 25, late: 0, longestMs: 9, hz: 120, s: undefined },
      { k: 'native-touch', ms: 90, frames: 5, late: 0, longestMs: 17, hz: 60, s: 'saving' },
    ])
    for (const e of moves.slice(0, 2)) expect(Object.keys(e).sort(), e.k).toEqual(['frames', 'hz', 'k', 'late', 'longestMs', 'm', 'ms', 't', 'v'])
    // Sent as they are done too, as the gestures are.
    await sendNow(p)
    await waitFor(() => batches().filter((b) => !b.felt).flatMap((b) => b.events).filter((e) => e.k.startsWith('native-')).length === 3)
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
    await expect.poll(() => group.locator('.settings-item-note').first().locator('> div').allInnerTexts()).toEqual(['native keyboard: 480 ms, 26 frames, 1 late, longest 58 ms at 60 Hz', 'native touch: 210 ms, 25 frames, 0 late, longest 9 ms at 120 Hz', 'native touch: 90 ms, 5 frames, 0 late, longest 17 ms at 60 Hz'])
  } finally {
    await d.context().close()
  }
}, 120_000)

type Log = { feel: Array<{ kind: string; lost: number }>; motions: Array<{ what: string; ms: number; frames: number; dropped: number }> }
const perfLog = (p: Page) => p.evaluate(() => (window as unknown as { perfLog(): Log }).perfLog())
/** Something else moves for `ms`; the page stands still for `for` ms, `at` ms from now. */
const beside = (p: Page, ms: number, hangs: Array<{ at: number; for: number }>) => p.evaluate(([ms, hangs]) => {
  // His hand is on it: what comes by itself is counted one time in eight.
  window.dispatchEvent(new Event('pointerdown'))
  const el = Object.assign(document.createElement('aside'), { className: 'moves-beside' })
  document.body.append(el)
  el.animate([{ opacity: 0 }, { opacity: 1 }], ms)
  for (const h of hangs) setTimeout(() => { const end = performance.now() + h.for; while (performance.now() < end); }, h.at)
}, [ms, hangs] as const)

test.skipIf(!behaviour)('a scroll beside a longer move has the frames lost while its list moved, not those of the whole move', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Scrolled beside a move' })
  for (let i = 0; i < 40; i++) await thread.send(`Line ${i}.`)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.messages .message').last().waitFor()
    await p.waitForTimeout(1500)
    const box = (await p.locator('.chat-history').boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + 200)
    const scrolls = async () => (await perfLog(p)).feel.filter((r) => r.kind === 'list-scroll')
    const scroll = async (hangs: Array<{ at: number; for: number }>) => {
      const before = (await scrolls()).length
      await beside(p, 2800, hangs)
      for (let i = 0; i < 8; i++) { await p.mouse.wheel(0, -40); await p.waitForTimeout(30) }
      await expect.poll(async () => (await scrolls()).length).toBeGreaterThan(before)
      return { lost: Math.max(...(await scrolls()).slice(before).map((r) => r.lost)), all: (await perfLog(p)).motions.findLast((m) => m.what === 'aside.moves-beside')!.dropped }
    }
    // The page hangs a second after the scroll is over.
    const after = await scroll([{ at: 1500, for: 900 }])
    expect(after.all).toBeGreaterThan(40)
    expect(after.lost).toBeLessThan(after.all - 40)
    // It hangs in the middle of it, with the wheel turning on.
    const during = await scroll([{ at: 60, for: 500 }])
    expect(during.lost).toBeGreaterThanOrEqual(20)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a move is over when the page goes out of sight, and the next one is counted once for each frame', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.waitForTimeout(1500)
    const sight = (hidden: boolean) => p.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    const mine = async () => (await perfLog(p)).motions.filter((m) => m.what === 'aside.moves-beside')
    await beside(p, 2500, [{ at: 700, for: 1500 }])
    await p.waitForTimeout(500)
    await sight(true)
    await expect.poll(async () => (await mine()).length).toBe(1)
    expect((await mine())[0]!.ms).toBeLessThan(1500)
    await p.waitForTimeout(2300)
    await sight(false)
    await beside(p, 600, [])
    await expect.poll(async () => (await mine()).length).toBe(2)
    const [, next] = await mine()
    expect(next!.frames).toBeLessThanOrEqual(next!.ms / 6)
  } finally { await p.context().close() }
}, 60_000)
