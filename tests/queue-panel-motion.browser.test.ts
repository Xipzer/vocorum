// The queue above the message box ("Waiting for the agent", opened from its count) on a phone,
// as the iPhone app, filmed frame by frame (every animation frame, read in the page). It grows
// out of the count in one motion with its rows drawn from the first frame (never an empty
// see-through box with the rows fading in after it), its top moving one way in even steps; it
// answers the tap at once, moving in its first frame and slowing into place (not on the sheets'
// 440 ms clock, too slow here); it goes back the same way, starting from where it stands; and "Merge by themselves" changes the
// rows in place while the panel's height eases to its new one, never in one frame. There is never
// a second panel on the screen. Pressing Merge says it waits for the agent without moving a row
// or the panel's top in one frame, and what the list becomes while the panel goes back into the
// count starts from where the panel stands. Item 80, measured from films (frame-study.md).
// The list is the hub's own: the demo bot says it takes queued sends and reports the items.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'
import { longer, whileBusy } from './painted-frames.ts'

const MIN = 60_000
// The most the panel's top may move in one frame at 60 fps: past that, it reads as a jump.
const STEP = 20

let f: Fold
let thread: string
let seq = 0

type Part = { id: string; from: { kind: 'agent' | 'person'; name: string }; text: string; queuedAt: number }
type Item = Part & { parts?: Part[] }

const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const report = async (items: Item[], mergeAuto: boolean) => {
  const res = await fromBot(`/hub/queues/${thread}`, 'PUT', { seq: ++seq, items, left: [], sleep: null, merge_auto: mergeAuto })
  expect(res.status).toBe(200)
}

const from = { kind: 'agent', name: 'CLI (Discord)' } as const
const three = (now: number): Item[] => [
  { id: 'q-1', from, text: 'Baker, no reply needed, a change to the orders: do not ring the bell for each tray', queuedAt: now - 6 * MIN },
  { id: 'q-2', from, text: 'From the harbour office (we keep the boats, their timetable and their tickets)', queuedAt: now - 5 * MIN },
  { id: 'q-3', from, text: 'Baker, no reply needed: the small oven door was the bottleneck', queuedAt: now - 3 * MIN },
]
// What the bot reports once it has merged them: one item listing the three.
const merged = (now: number): Item[] => [{ id: 'merged-1', from: { kind: 'person', name: 'You' }, text: 'Three messages, merged', queuedAt: now, parts: three(now).map(({ id, from, text, queuedAt }) => ({ id, from, text, queuedAt })) }]

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const th = await f.demo.kimaki.threads.create({ name: 'Second copy of the queue panel' })
  for (let i = 1; i <= 12; i++) await th.send(`Step ${i}: recover directly from the Mac after a durable commit, then verify and report.`)
  thread = th.id
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(thread)?.sendChoice === true)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Frame = { t: number; panels: number; lists: number; switches: number; top: number | null; opacity: number; moved: boolean; chip: number; rows: Record<string, number> }

// Every animation frame while `act` runs and for `ms` after: how many panels, lists and switches
// are drawn; where the panel's top is as drawn (its box cut by the windows round it); how opaque its rows are
// (the product of their own and every box's around them); whether they are moved apart from it;
// and where each row's top is, by its words.
async function film(p: Page, act: () => Promise<void>, ms: number): Promise<Frame[]> {
  await p.evaluate(() => {
    const w = window as unknown as { frames_: Frame[]; filming: boolean }
    w.frames_ = []
    w.filming = true
    const look = (t: number) => {
      const panels = document.querySelectorAll<HTMLElement>('.wait-panel')
      const panel = panels[0]
      const list = panel?.querySelector<HTMLElement>('.queue-list')
      let top: number | null = null, opacity = 1, moved = false
      if (panel) {
        top = Math.max(...[panel, ...document.querySelectorAll('.wait-cut')].map((el) => el.getBoundingClientRect().top))
        for (let el: HTMLElement | null = list ?? panel; el && !el.matches('.send-strip'); el = el.parentElement) opacity *= parseFloat(getComputedStyle(el).opacity)
        moved = Boolean(list && getComputedStyle(list).transform !== 'none')
      }
      const chip = document.querySelector('.send-strip .strip-count')?.getBoundingClientRect().top ?? 0
      const rows: Record<string, number> = {}
      for (const row of panel?.querySelectorAll<HTMLElement>('.queue-row') ?? []) rows[row.querySelector('.queue-text')?.textContent ?? ''] = row.getBoundingClientRect().top
      w.frames_.push({ t, panels: panels.length, lists: document.querySelectorAll('.queue-list').length, switches: document.querySelectorAll('.queue-auto [role="switch"]').length, top, opacity, moved, chip, rows })
      if (w.filming) requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await act()
  await p.waitForTimeout(ms)
  return p.evaluate(() => {
    const w = window as unknown as { frames_: Frame[]; filming: boolean }
    w.filming = false
    return w.frames_
  })
}

// The panel's top, frame to frame, as speeds at 60 fps (a frame the browser skipped counts as the
// frames it stood for). `start` is where it stood in the frame before the first one filmed with it.
const steps = (frames: Frame[]) => {
  const out: { at: number; by: number; per60: number }[] = []
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1]!, frames[i]!]
    if (a.top === null || b.top === null) continue
    out.push({ at: Math.round(b.t - frames[0]!.t), by: +(b.top - a.top).toFixed(1), per60: +((b.top - a.top) * (1000 / 60) / Math.max(b.t - a.t, 1000 / 60)).toFixed(1) })
  }
  return out
}
// A jump: one frame carrying most of the move at once (a step over 45% of the whole way, or over
// STEP for a short move), at 60 fps: a frame the browser skipped under load counts as the frames it
// stood for, so a busy machine's dropped frames are not a jump the page drew. A fast start is not
// one: what answers a tap moves in its first frame and slows into place (--panel-in, --ease-out);
// before, it was 440 ms slow out of its start.
const jumps = (frames: Frame[]) => {
  const tops = frames.filter((f) => f.top !== null).map((f) => f.top!)
  const way = tops.length ? Math.abs(tops.at(-1)! - tops[0]!) : 0
  return steps(frames).filter((s) => Math.abs(s.per60) > Math.max(STEP, way * 0.45))
}
// It answers the tap: its first move already carries a fifth of the way (a curve slow out of its
// start moves a few percent in its first frames), and it stands still at its end within PANEL_MS of
// that move. Counted from the last frame it stood at its start: under load the browser can start a
// transition a few frames after the page asked for it (round 182944), which the curve does not choose.
const PANEL_MS = 330
const answers = (frames: Frame[]) => {
  const drawn = frames.filter((f) => f.top !== null)
  const way = Math.abs(drawn.at(-1)!.top! - drawn[0]!.top!)
  const still = Math.max(0, drawn.findIndex((f) => Math.abs(f.top! - drawn[0]!.top!) >= 0.5) - 1)
  const early = Math.abs(drawn[Math.min(still + 1, drawn.length - 1)]!.top! - drawn[0]!.top!)
  const end = drawn.findIndex((f, i) => i > 0 && drawn.slice(i).every((g) => Math.abs(g.top! - drawn.at(-1)!.top!) < 0.5))
  return { early: early >= way * 0.2, settled: end >= 0 && drawn[end]!.t - drawn[still]!.t <= PANEL_MS }
}
// Each row's top, frame to frame, as the panel's above: a row drawn in both frames that moved
// further than STEP in one.
const rowJumps = (frames: Frame[]) => {
  const out: { row: string; at: number; per60: number }[] = []
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1]!, frames[i]!]
    for (const [row, top] of Object.entries(b.rows)) {
      const was = a.rows[row]
      if (was === undefined) continue
      const per60 = +((top - was) * (1000 / 60) / Math.max(b.t - a.t, 1000 / 60)).toFixed(1)
      if (Math.abs(per60) > STEP) out.push({ row: row.slice(0, 24), at: Math.round(b.t - frames[0]!.t), per60 })
    }
  }
  return out
}
const backwards = (frames: Frame[], down: boolean) => steps(frames).filter((s) => (down ? s.by < -0.5 : s.by > 0.5))
const twice = (frames: Frame[]) => frames.filter((r) => r.panels > 1 || r.lists > 1 || r.switches > 1)

async function openThread(p: Page) {
  await f.go(p, `#/c/${thread}`)
  await p.locator('.chat-history .message').last().waitFor()
  await p.locator('.send-strip .strip-count').waitFor()
  await p.waitForTimeout(300)
}

test.skipIf(!behaviour)('phone, as the app: the waiting panel grows from the count in one motion with its rows, goes back the same way, and Merge by themselves eases its height', async () => {
  await report(three(Date.now()), false)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  // On a phone the panel moves: its motion is what is measured here.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  // What the agent answers to the switch: the bot merges what waits (or stops merging), says so in
  // its report, and then the press is answered, as a bot's queue:merge:<what> button is.
  await p.route(`**/client/threads/${thread}/queue/actions`, async (route) => {
    const { item } = route.request().postDataJSON() as { item: string }
    await new Promise((r) => setTimeout(r, 250))
    await report(merged(Date.now()), item === 'auto-on')
    await route.fulfill({ json: { result: 'done' } })
  })
  try {
    await openThread(p)
    const chip = p.locator('.send-strip .strip-count')

    // Opening: from its first frame the rows are drawn with the panel, wholly opaque, not moved
    // apart from it; its top only rises, in even steps.
    const open = await film(p, () => chip.tap(), 900)
    const shown = open.filter((r) => r.top !== null)
    expect(shown.length).toBeGreaterThan(5)
    const first = open.findIndex((r) => r.top !== null)
    // The first step is from the count, where it grows from.
    const opening = [{ ...open[first - 1]!, top: open[first - 1]!.chip - 4 }, ...shown]
    expect.soft(shown.filter((r) => r.opacity < 0.999 || r.moved).map((r) => ({ at: Math.round(r.t - shown[0]!.t), opacity: +r.opacity.toFixed(2), moved: r.moved })), 'rows faded or apart from the panel').toEqual([])
    expect.soft(jumps(opening), 'opening: a jump').toEqual([])
    expect.soft(answers(opening), 'opening: answers the tap at once and is in place soon').toEqual({ early: true, settled: true })
    expect.soft(backwards(opening, false), 'opening: the top went back down').toEqual([])
    expect.soft(twice(open), 'opening: two panels').toEqual([])
    expect(await p.locator('.wait-panel[data-open] .queue-row').count()).toBe(3)

    // "Merge by themselves" on: the bot merges the three into one; the panel's height eases to the
    // merged item's, its top only going down, and the rows are never drawn twice.
    const toggle = p.locator('.wait-panel .queue-auto [role="switch"]')
    const on = await film(p, () => toggle.tap(), 1200)
    await expect.poll(() => p.locator('.wait-panel .queue-row').count()).toBe(1)
    expect(await p.locator('.wait-panel .queue-row .queue-text').first().innerText()).toBe('3 messages as one')
    const rested = on.at(-1)!.top!, before = on[0]!.top!
    expect(rested - before).toBeGreaterThan(40)
    expect.soft(jumps(on), 'switch on: a jump').toEqual([])
    expect.soft(backwards(on, true), 'switch on: the top went back up').toEqual([])
    expect.soft(twice(on), 'switch on: two panels').toEqual([])

    // Off: the agent stops merging; the panel's top moves no more than in even steps, one way.
    const off = await film(p, () => toggle.tap(), 1000)
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
    expect.soft(jumps(off), 'switch off: a jump').toEqual([])
    expect.soft(Math.min(backwards(off, true).length, backwards(off, false).length), 'switch off: the top went both ways').toBe(0)
    expect.soft(twice(off), 'switch off: two panels').toEqual([])

    // Closing: back into the count from where it stands, at once and a little faster than it came,
    // its top only going down until it is gone.
    const close = await film(p, () => chip.tap(), 900)
    expect(close.at(-1)!.panels).toBe(0)
    const closing = close.filter((r) => r.top !== null)
    expect.soft(jumps(closing), 'closing: a jump').toEqual([])
    expect.soft(backwards(closing, true), 'closing: the top went back up').toEqual([])
    expect.soft(closing.filter((r) => r.opacity < 0.999 || r.moved).length, 'closing: rows faded or apart from the panel').toBe(0)
    expect.soft(twice(close), 'closing: two panels').toEqual([])
  } finally {
    await p.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('phone, as the app: pressing Merge says it waits for the agent without moving a row or the panel in one frame, and a change while it closes starts from where it stands', async () => {
  await report(three(Date.now()), false)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  // The agent takes a while to answer Merge: long enough for its waiting to be filmed on its own.
  await p.route(`**/client/threads/${thread}/queue/actions`, async (route) => {
    await new Promise((r) => setTimeout(r, 700))
    await report(merged(Date.now()), false)
    await route.fulfill({ json: { result: 'done' } })
  })
  try {
    await openThread(p)
    const chip = p.locator('.send-strip .strip-count')
    await chip.tap()
    await p.locator('.wait-panel[data-open] .queue-row').nth(2).waitFor()
    await p.waitForTimeout(600)

    // Merge 3: until the agent answers, the panel says it waits; no row and not the panel's top
    // moves further than a frame's step, and once merged its height eases to the one row.
    const press = await film(p, () => p.locator('.wait-panel .queue-merge').tap(), 1400)
    await expect.poll(() => p.locator('.wait-panel .queue-row').count()).toBe(1)
    expect(press.some((r) => r.rows['3 messages as one'] === undefined && Object.keys(r.rows).length === 3), 'the three were filmed while it waited').toBe(true)
    expect.soft(rowJumps(press), `merge: a row moved over ${STEP}pt in a frame`).toEqual([])
    expect.soft(jumps(press), `merge: the top moved over ${STEP}pt in a frame`).toEqual([])
    expect.soft(twice(press), 'merge: two panels').toEqual([])

    // Back to three, rested; then put away while the list changes: it goes back into the count from
    // where it stands, its top only going down, never in one frame.
    await report(three(Date.now()), false)
    await expect.poll(() => p.locator('.wait-panel .queue-row').count()).toBe(3)
    await p.waitForTimeout(600)
    const close = await film(p, async () => { await chip.tap(); await report(merged(Date.now()), false) }, 900)
    expect(close.at(-1)!.panels).toBe(0)
    expect(close.some((r) => r.rows['3 messages as one'] !== undefined), 'the change was filmed while it closed').toBe(true)
    const closing = close.filter((r) => r.top !== null)
    expect.soft(jumps(closing), 'closing while it changes: a jump').toEqual([])
    expect.soft(backwards(closing, true), 'closing while it changes: the top went back up').toEqual([])
  } finally {
    await p.context().close()
  }
}, 120_000)

// One shape, frame to frame: the panel's box as drawn (cut by the windows round it), its shade's, where it ends
// (the box round the count it goes back into) and whether the windows are still moving.
type Box = [number, number, number, number]
type Shape = { t: number; panel: Box | null; shade: Box | null; moving: boolean }
async function filmShape(p: Page, act: () => Promise<void>, ms: number): Promise<Shape[]> {
  await p.evaluate(() => {
    const w = window as unknown as { shapes: Shape[]; shaping: number }
    const drawn = (all: Element[]) => {
      const rects = all.map((el) => el.getBoundingClientRect())
      return [Math.max(...rects.map((r) => r.left)), Math.max(...rects.map((r) => r.top)), Math.min(...rects.map((r) => r.right)), Math.min(...rects.map((r) => r.bottom))] as Box
    }
    // As it is drawn: from a box further in, by as much as it spreads.
    const shadeOf = (el: HTMLElement): Box => {
      const { left, top, right, bottom, width, height } = el.getBoundingClientRect(), spread = parseFloat(getComputedStyle(el).boxShadow.split(' ').at(-1)!)
      const x = spread * width / el.offsetWidth, y = spread * height / el.offsetHeight
      return [left - x, top - y, right + x, bottom + y]
    }
    // A film of its own: the last frame of one before it, still to come, ends there.
    const film = (w.shaping ?? 0) + 1
    w.shapes = []
    w.shaping = film
    const look = (t: number) => {
      if (w.shaping !== film) return
      const panel = document.querySelector('.wait-panel'), shade = document.querySelector<HTMLElement>('.wait-shadow')
      w.shapes.push({ t, panel: panel ? drawn([panel, ...document.querySelectorAll('.wait-cut')]) : null, shade: shade ? shadeOf(shade) : null, moving: Boolean(shade?.getAnimations().some((a) => a.playState === 'running')) })
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await act()
  await p.waitForTimeout(ms)
  return p.evaluate(() => {
    const w = window as unknown as { shapes: Shape[]; shaping: number }
    w.shaping++
    return w.shapes
  })
}

// A page that is still starting draws what is new on it some frames late, whatever it is.
const atRest = (p: Page) => p.evaluate(() => new Promise<void>((done) => {
  let last = performance.now(), even = 0
  const look = (now: number) => {
    even = now - last < 20 ? even + 1 : 0
    last = now
    if (even === 40) done()
    else requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
}))

test.skipIf(!behaviour)('phone, as the app: one waiting item goes back into the count as one piece, never resting as a box round the count before it goes', async () => {
  await report(three(Date.now()).slice(0, 1), false)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    await openThread(p)
    const chip = p.locator('.send-strip .strip-count')
    await atRest(p)
    const open = await filmShape(p, () => chip.tap(), 700)
    const opening = open.filter((s) => s.panel)
    // It still answers the tap: its top is well on its way soon after. (Chromium moves it by itself from its first frame on, and
    // tells the page of it some frames later.)
    const soon = opening.find((s) => s.t >= opening[0]!.t + 150)!
    expect(opening[0]!.panel![1]! - soon.panel![1]!, JSON.stringify(opening.slice(0, 12).map((s) => [Math.round(s.t - opening[0]!.t), Math.round(s.panel![1])]))).toBeGreaterThan(10)
    expect(await p.locator('.wait-panel[data-open] .queue-row').count()).toBe(1)

    const close = await filmShape(p, () => chip.tap(), 700)
    expect(close.at(-1)!.panel).toBeNull()
    const closing = close.filter((s) => s.panel)
    expect(closing.length).toBeGreaterThan(5)
    // In every frame its shade lies where it is itself, edge for edge: one container. (They are read one after the other while they
    // go some 2 px a ms: held still, they are the same to half a px, in waiting-shadow.)
    const apart = closing.filter((s) => s.panel!.some((v, i) => Math.abs(v - s.shade![i]!) > 1.5))
    expect.soft(apart.map((s) => ({ at: Math.round(s.t - closing[0]!.t), panel: s.panel, shade: s.shade })), 'closing: its shade drawn apart from it').toEqual([])
    // Its end is the box round the count. While it still moves it is never drawn as that box
    // standing still for more than a frame: it goes into the count still moving and is gone (on an
    // ease-out it came to rest round the count for 100 ms, "1 waiting" in a container of its own).
    const end = closing.at(-1)!.panel!
    const resting = closing.filter((s) => s.moving && s.panel!.every((v, i) => Math.abs(v - end[i]!) < 2))
    expect.soft(resting.length, `closing: resting as a box round the count at ${resting.map((s) => Math.round(s.t - closing[0]!.t))} ms`).toBeLessThanOrEqual(1)
    expect.soft(jumps(close.map((s) => ({ t: s.t, top: s.panel?.[1] ?? null }) as Frame)), 'closing: a jump').toEqual([])
  } finally {
    await p.context().close()
  }
}, 120_000)

// What the page has to draw stands still while it is busy, and is then at its end: the browser grows this by itself.
test.skipIf(!behaviour)('phone, as the app: the waiting panel grows, and goes back into the count, also while the page has no time for it', async () => {
  await report(three(Date.now()), false)
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await openThread(p)
    await atRest(p)
    await p.addStyleTag({ content: '.wait-body { background: #f00 !important } .wait-body > * { visibility: hidden }' })
    await longer(p, 5)
    const chip = p.locator('.send-strip .strip-count'), { y, height } = (await chip.boundingBox())!
    // Each way again until it was painted on its way: of a move a loaded computer can paint the end alone.
    const painted = { up: 0, back: 0 }
    for (let i = 0; i < 8 && (i % 2 || Math.min(painted.up, painted.back) <= 5); i++) {
      const way = i % 2 ? 'back' : 'up', { places } = await whileBusy(p, { x: 150, y: y - 300, width: 40, height: 300 + height }, '.wait-cut', () => chip.tap())
      painted[way] = Math.max(painted[way], places)
    }
    expect(Math.min(painted.up, painted.back), JSON.stringify(painted)).toBeGreaterThan(5)
    await p.locator('.wait-panel').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)

// The pair for the report: the panel open with three rows, and merged, as the app, Vocorum and Dark.
for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!stills)(`stills: the waiting panel on a phone, as the app (${theme})`, async () => {
    await report(three(Date.now()), false)
    const p = await f.page('phone', theme === 'vocorum' ? {} : { theme }, { touch: true, ios: true })
    try {
      await openThread(p)
      await p.locator('.send-strip .strip-count').tap()
      await p.locator('.wait-panel[data-open] .queue-row').nth(2).waitFor()
      await p.waitForTimeout(600)
      await still(p, `09-queue-three-${theme}`)
      await report(merged(Date.now()), true)
      await expect.poll(() => p.locator('.wait-panel .queue-row').count()).toBe(1)
      await p.waitForTimeout(600)
      await still(p, `09-queue-merged-${theme}`)
    } finally {
      await p.context().close()
    }
  }, 90_000)
}

// The pair for Merge: the panel while it waits for the agent to merge, as the app, Vocorum and Dark.
for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!stills)(`stills: the waiting panel merging on a phone, as the app (${theme})`, async () => {
    await report(three(Date.now()), false)
    const p = await f.page('phone', theme === 'vocorum' ? {} : { theme }, { touch: true, ios: true })
    // The agent has not answered yet while the still is taken.
    await p.route(`**/client/threads/${thread}/queue/actions`, async (route) => {
      await new Promise((r) => setTimeout(r, 5000))
      await route.fulfill({ json: { result: 'done' } })
    })
    try {
      await openThread(p)
      await p.locator('.send-strip .strip-count').tap()
      await p.locator('.wait-panel[data-open] .queue-row').nth(2).waitFor()
      await p.waitForTimeout(600)
      await p.locator('.wait-panel .queue-merge').tap()
      await p.locator('.wait-panel .queue-merge-note').waitFor()
      await p.waitForTimeout(400)
      await still(p, `14-merge-${theme}`)
    } finally {
      await p.context().close()
    }
  }, 90_000)
}
