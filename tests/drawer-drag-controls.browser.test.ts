// A phone's drawer is dismissed by a finger held and flicked anywhere on it, a control included,
// as Discord's are (his film of 12 Dec, 17:22:05 to 17:22:10, item 108: on the Notifications
// drawer he held "Only @mentions" and "Use channel default" and drew down; ours stood still, the
// row lit up as pressed under his finger). A press that moves past the slop is the drawer's drag
// and never a tap: the control's action does not run and no pressed look is left on it, and the
// drawer follows the finger and goes on a flick. A tap on the control is still the control's.
// Where the drawer's own list is scrolled, a finger drawn down scrolls it back first.
// Phone, as the app (keyboard overlay), motion on.

import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold, engine } from './fold-kit.ts'

let f: Fold
// A folder for stills of the pulls (the report's strips), when given.
const film = process.env['DRAG_FILM']
if (film) fs.mkdirSync(film, { recursive: true })

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const app = async (size: 'phone' | { width: number; height: number } = 'phone') => {
  const p = await f.page(size, {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-history .message').last().waitFor()
  return p
}
const frame = (p: Page) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))))
// The bell's sheet: on a phone the channel's page is itself a drawer (members-drawer.browser.test.ts),
// and the bell's sheet opens over it; the page stays under it when it goes.
const LAYER = '.sheet-layer.phone:not(:has(> .panel-sheet))'
const sheet = (p: Page) => p.locator(`${LAYER}:not([data-leaving]) .sheet`)
// A row by its own words (not a row whose second line says them).
const item = (p: Page, label: string) => sheet(p).locator('.sheet-item').filter({ has: p.locator('.sheet-item-text', { hasText: new RegExp(`^${label}$`) }) })

// The channel's own page and its bell. Public main's bell opens Notifications, whose Mute channel
// opens the drawer of how long; Max's opens that drawer at once, as Discord's (Mute this channel),
// with its levels behind Notification Settings. Either way, to the same two drawers.
async function bell(p: Page) {
  await p.locator('.chat-header .chat-title').tap()
  await p.getByRole('button', { name: 'Notifications' }).tap()
  await sheet(p).waitFor()
  await p.waitForTimeout(450)
}
const tapRow = async (p: Page, words: string) => {
  await sheet(p).locator('.sheet-item', { hasText: words }).first().tap()
  await p.waitForTimeout(450)
}
async function muteTimes(p: Page) {
  await bell(p)
  if (!(await item(p, 'For 15 minutes').count())) await tapRow(p, 'Mute channel')
  await item(p, 'For 15 minutes').waitFor()
}
async function levels(p: Page) {
  await bell(p)
  if (!(await item(p, 'Only @mentions').count())) await tapRow(p, 'Notification Settings')
  await item(p, 'Only @mentions').waitFor()
  await p.waitForTimeout(450)
}

// Holds `row` pressed (:active) for the engine, as WebKit holds a press under a finger (Chromium's
// touch stand-in shows none). Returns what lets it go.
async function pressed(p: Page, row: Locator) {
  await p.evaluate(() => document.querySelectorAll('[data-test-pressed]').forEach((el) => el.removeAttribute('data-test-pressed')))
  await row.evaluate((el) => el.setAttribute('data-test-pressed', ''))
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-test-pressed]' })
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] })
  return { off: () => cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }).catch(() => {}) }
}

// Every change of this person's notifications the page asks the hub for.
const muting = (p: Page) => {
  const asked: string[] = []
  p.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes('/client/notifications/')) asked.push(r.postData() ?? '') })
  return asked
}

// One finger down at (x, y), held `hold` ms, then drawn `dy` in `steps` moves 16 ms apart, and
// lifted 8 ms after the last, as a finger does (each event carries its own time, so the speed
// the page reads is the finger's, not how fast the test sends). Before the last move: how far the
// drawer stands below where it rests, and the row's look.
async function holdAndFlick(p: Page, x: number, y: number, dy: number, { hold = 300, steps = 6, row, slow = false, shot }: { hold?: number; steps?: number; row?: string; /** Drawn 40 ms a move, and held still 200 ms before it lifts: a pull, not a flick. */ slow?: boolean; /** Called after each move (stills of the drag). */ shot?: (i: number) => Promise<unknown> } = {}) {
  const cdp = await p.context().newCDPSession(p)
  const rest = await sheet(p).evaluate((el) => el.getBoundingClientRect().top)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await p.waitForTimeout(hold)
  const pressed = row ? await item(p, row).evaluate((el) => getComputedStyle(el).backgroundColor) : null
  const t0 = Date.now() / 1000
  const move = (i: number) => cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Math.round(y + (dy * i) / steps) }], timestamp: t0 + i * (slow ? 0.04 : 0.016) })
  await shot?.(0)
  for (let i = 1; i < steps; i++) {
    await move(i)
    await frame(p)
    await shot?.(i)
  }
  const during = await p.evaluate(([rest, label, layer]) => {
    const el = document.querySelector(`${layer} .sheet`)
    const r = label ? [...document.querySelectorAll(`${layer} .sheet-item`)].find((b) => b.querySelector('.sheet-item-text')?.textContent === label) : null
    return { moved: el ? Math.round(el.getBoundingClientRect().top - rest) : null, look: r ? getComputedStyle(r).backgroundColor : null, active: Boolean(document.querySelector('.sheet-item:active')) }
  }, [rest, row, LAYER] as const)
  await move(steps)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: t0 + steps * (slow ? 0.04 : 0.016) + (slow ? 0.2 : 0.008) })
  return { ...during, pressed }
}

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: held on a mute time and flicked down, the drawer follows the finger and goes, and the mute time never runs', async () => {
  const p = await app()
  try {
    const asked = muting(p)
    await muteTimes(p)
    const resting = await item(p, 'For 15 minutes').evaluate((el) => getComputedStyle(el).backgroundColor)
    const r = (await item(p, 'For 15 minutes').boundingBox())!
    // Held, then flicked 90 px: short of the distance that takes it away, fast enough to throw it.
    const drag = await holdAndFlick(p, r.x + r.width / 2, r.y + r.height / 2, 90, { row: 'For 15 minutes' })
    console.log('flick from a mute time', JSON.stringify({ ...drag, resting }))
    // It followed the finger down while the finger was on it.
    expect(drag.moved, 'the drawer under the finger, below its place').toBeGreaterThan(45)
    // And nothing showed the row as pressed once it was the drawer's drag.
    expect(drag.active, 'a row pressed while the drawer is drawn').toBe(false)
    expect(drag.look, 'the row\'s look while the drawer is drawn').toBe(resting)
    // Flicked, it goes.
    await expect.poll(() => p.locator(LAYER).count(), { timeout: 3000 }).toBe(0)
    await p.waitForTimeout(500)
    expect(asked, 'mutes asked for').toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone, as the app: a tap on a mute time still mutes, and the drawer goes', async () => {
  const p = await app()
  try {
    const asked = muting(p)
    await muteTimes(p)
    await item(p, 'For 15 minutes').tap()
    await expect.poll(() => asked.length).toBe(1)
    expect(JSON.parse(asked[0]!).muted_until).toBeGreaterThan(Date.now())
    await expect.poll(() => p.locator(LAYER).count(), { timeout: 3000 }).toBe(0)
    // Unmuted again: a muted channel's bell opens another sheet, and the tests after this one start from the same place.
    expect(await p.evaluate((id) => fetch(`/client/notifications/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ muted_until: null }) }).then((r) => r.ok), f.demo.kimaki.id)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: in a drawer whose list is scrolled, a finger drawn down from a row scrolls it back first; at its top the same move draws the drawer away', async () => {
  // A short screen (a phone on its side): the Notifications drawer is taller than it, and scrolls.
  // (400 high: its rows of one kind now share cards, so it is shorter than it was.)
  const p = await app({ width: 390, height: 400 })
  try {
    const asked = muting(p)
    await levels(p)
    const room = await sheet(p).evaluate((el) => el.scrollHeight - el.clientHeight)
    expect(room, 'the drawer scrolls').toBeGreaterThan(80)
    await sheet(p).evaluate((el) => { el.scrollTop = 80 })
    const row = (await item(p, 'Only @mentions').boundingBox())!
    const down = await holdAndFlick(p, row.x + row.width / 2, row.y + row.height / 2, 60, { hold: 120 })
    await p.waitForTimeout(600)
    // The list came back down under the finger; the drawer stayed where it was, open.
    expect(await sheet(p).evaluate((el) => el.scrollTop), 'scrolled back').toBeLessThan(80)
    expect(down.moved, 'the drawer drawn while its list scrolls').toBe(0)
    expect(await sheet(p).count()).toBe(1)
    // At the top, the same move from a row draws the drawer away.
    await sheet(p).evaluate((el) => { el.scrollTop = 0 })
    await p.waitForTimeout(100)
    const top = (await item(p, 'Only @mentions').boundingBox())!
    const away = await holdAndFlick(p, top.x + top.width / 2, top.y + top.height / 2, 90)
    expect(away.moved, 'the drawer under the finger').toBeGreaterThan(45)
    await expect.poll(() => p.locator(LAYER).count(), { timeout: 3000 }).toBe(0)
    expect(asked, 'levels asked for').toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// Devices' frame reader (N1, N2): on the Notifications sheet (no half height, rows of radios) a
// pull begun on "Only @mentions" or "Use channel default" never moved it, and the row stayed lit
// all the while. Discord's follows every pull, springs back from one short of its line, goes past
// it, and lights no row during a pull.
// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: on a sheet of radio rows, a pull from a row follows the finger, springs back short of the line, goes past it, and never lights the row', async () => {
  const p = await app()
  try {
    const asked = muting(p)
    await levels(p)
    expect(await sheet(p).evaluate((el) => el.classList.contains('half')), 'a sheet with no half height').toBe(false)
    const resting = await item(p, 'Only @mentions').evaluate((el) => getComputedStyle(el).backgroundColor)
    const rest = await sheet(p).evaluate((el) => el.getBoundingClientRect().top)
    const r = (await item(p, 'Only @mentions').boundingBox())!
    // A short pull, let go slowly: it follows, then springs back and stays.
    // Held pressed as WebKit holds a press (Chromium shows none): lit while the finger rests on it,
    // never once it pulls the sheet (row X069).
    const forced = await pressed(p, item(p, 'Only @mentions'))
    const short = await holdAndFlick(p, r.x + r.width / 2, r.y + r.height / 2, 70, { row: 'Only @mentions', slow: true, hold: 150 })
    await forced.off()
    expect(short.pressed, 'the row under the resting finger').not.toBe(resting)
    if (film) for (let i = 0; i < 4; i++) { await p.waitForTimeout(90); await p.screenshot({ path: path.join(film, `back-${i}.png`) }) }
    expect(short.moved, 'followed the finger').toBeGreaterThan(35)
    expect(short.look, 'the row while the sheet is pulled').toBe(resting)
    await p.waitForTimeout(700)
    expect(Math.round(await sheet(p).evaluate((el) => el.getBoundingClientRect().top)), 'back at its place').toBe(Math.round(rest))
    expect(await p.locator(LAYER).count()).toBe(1)
    // Past the line, let go slowly: it goes.
    const r2 = (await item(p, 'All messages').boundingBox())!
    const long = await holdAndFlick(p, r2.x + r2.width / 2, r2.y + r2.height / 2, 180, { row: 'All messages', slow: true, hold: 150, steps: 9, shot: film ? (i) => p.screenshot({ path: path.join(film, `pull-${i}.png`) }) : undefined })
    expect(long.moved, 'followed the finger').toBeGreaterThan(110)
    expect(long.look, 'the row while the sheet is pulled').toBe(resting)
    await expect.poll(() => p.locator(LAYER).count(), { timeout: 3000 }).toBe(0)
    await p.waitForTimeout(400)
    expect(asked, 'levels asked for').toEqual([])
    expect(await p.evaluate(() => getSelection()?.type), 'nothing selected').not.toBe('Range')
  } finally { await p.context().close() }
}, 60_000)

// Devices' reader, row X109 (film 495.31 and 496.2 s): in the channel list a row under the finger
// lit up as pressed while the list scrolled under it. Discord lights no row during a flick. A
// touch that has become a scroll is a move, and a move presses nothing (gesture.ts, 27-states.css).
// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone, as the app: a row the finger lands on is not lit while the list scrolls under it', async () => {
  for (let i = 0; i < 24; i++) {
    const t = await f.demo.kimaki.threads.create({ name: `Scroll row ${i}` })
    await t.send(`Row ${i}.`)
  }
  const p = await app()
  try {
    await p.locator('.chat-header .menu').tap()
    const list = p.locator('.sidebar .channel-list')
    await list.waitFor()
    await p.waitForTimeout(600)
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight), 'the list scrolls').toBeGreaterThan(200)
    const target = p.locator('.sidebar .channel', { hasText: 'Scroll row 12' })
    const r = (await target.boundingBox())!
    const resting = await target.evaluate((el) => getComputedStyle(el).backgroundColor)
    const cdp = await p.context().newCDPSession(p)
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await p.waitForTimeout(150)
    const top = await list.evaluate((el) => el.scrollTop)
    const looks: string[] = []
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 12 }] })
      await frame(p)
      looks.push(await target.evaluate((el) => getComputedStyle(el).backgroundColor))
    }
    const moved = (await list.evaluate((el) => el.scrollTop)) - top
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    expect(moved, 'the list scrolled under the finger').toBeGreaterThan(40)
    // Past the slop (the second move on), the row is as it rests.
    expect(looks.slice(1), 'the row while the list scrolls').toEqual(looks.slice(1).map(() => resting))

    // Chromium's touch stand-in never shows a row as pressed (:active) under a finger, which WebKit,
    // on his phone, does from the touch and kept while the list moved. So the row is held pressed
    // for the engine here (CSS.forcePseudoState), as WebKit holds it: lit while the finger rests,
    // and not once the touch has moved past the slop, whatever the engine says of the press.
    const forced = await pressed(p, target)
    const lit = await target.evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(lit, 'held on it: lit').not.toBe(resting)
    const r2 = (await target.boundingBox())!
    const y2 = r2.y + r2.height / 2
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y2 }] })
    await p.waitForTimeout(100)
    expect(await target.evaluate((el) => getComputedStyle(el).backgroundColor), 'the finger resting: lit').toBe(lit)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y2 - 24 }] })
    await frame(p)
    expect(await target.evaluate((el) => getComputedStyle(el).backgroundColor), 'moved past the slop: not lit').toBe(resting)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await forced.off()
  } finally { await p.context().close() }
}, 90_000)
