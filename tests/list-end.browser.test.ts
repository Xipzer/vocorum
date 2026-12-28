// The end of the channel list (item 95, on an iPhone in the app): scrolled as far as it goes,
// the list stops when its last row reaches the room the You bar needs, as Discord's does. It kept
// room at its foot as tall as it had ever been (scroll-anchor.ts), so after rows left while he was
// scrolled down (threads going quiet into "N older") it scrolled on past its end by up to a screen.
// The room is now only what holds the view where it is when rows leave, and gets less by as much as he scrolls up.
// The NEW pill at the top floats over the rows as Discord's does (items 104 and 106): it takes no room,
// so no row moves as it comes and goes; it lies inside the list's panel (item 102); it springs in when
// unread rows lie above the view, goes by itself after its hold, and comes back for a row that turns
// unread out of view; on a computer it also goes as the row comes near the edge and comes back when
// it scrolls away again. Where motion is reduced it fades. It shows and goes only PILL_SETTLE_MS after
// the list stops scrolling, never during a scroll (Discord desktop's, measured in its films).
// Phone and iPad as a browser and as the app; the desktop list as well.
// FOLD_SHOTS takes the list's end and the pill at 440x956 as the app, in Vocorum and Dark.

import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { PILL_FADE_MS, PILL_HOLD_MS, PILL_IN_MS, PILL_NEAR_PX, PILL_OUT_MS, PILL_SETTLE_MS, PILL_SPRING, RETREAT_MS, RISE, RISE_MS } from '../web/src/list-pill.ts'
import { behaviour, MODES, ready, shots, startFold, still, stills, type AppMode, type Fold, type Size } from './fold-kit.ts'

let f: Fold
let guildId = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  guildId = f.hub.options.config.guildId
  // Longer than any screen here: the list scrolls on every one.
  for (let i = 0; i < 40; i++) await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `room-${String(i).padStart(2, '0')}` })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// At rest the last row clears the account card by 20px with no home inset.
// On phones and computers the final 8px scrolls with the rows so there is no band above the card.
// An iPad's list runs on beneath the card to the screen's foot (ipad-frame): the card's 58 and the 8 under it.
const TO_BAR = 20
const BENEATH = 58 + 8

type Where = { name: string; size: Size; app?: AppMode; phone: boolean; desk?: boolean; windows?: boolean }
const WHERE: Where[] = [
  ...[{ width: 390, height: 844 }, { width: 440, height: 956 }].flatMap((size) => MODES.map(([mode, app]) => ({ name: `a ${size.width}x${size.height} phone as ${mode}`, size, app, phone: true }))),
  ...[{ width: 1376, height: 1032 }, { width: 1032, height: 1376 }].flatMap((size) => MODES.map(([mode, app]) => ({ name: `an iPad at ${size.width}x${size.height} as ${mode}`, size, app, phone: false }))),
  { name: 'a computer at 1440x900', size: 'desktop', phone: false, desk: true },
]
// Every computer: 1440x900 and 2560x1440, in a browser and as the Windows app.
const DESKS: Where[] = [['1440x900', 'desktop'], ['2560x1440', { width: 2560, height: 1440 }]].flatMap(([label, size]) => [false, true].map((windows) => ({ name: `a computer at ${label as string} ${windows ? 'as the Windows app' : 'in a browser'}`, size: size as Size, phone: false, desk: true, windows })))
const groups = [
  { name: 'phones', views: WHERE.filter((w) => w.phone) },
  { name: 'iPads', views: WHERE.filter((w) => !w.phone && !w.desk) },
  { name: 'computers', views: DESKS.filter((w) => w.size === 'desktop') },
]
const holdGroups = [
  ...groups.map((group) => ({ ...group, reduce: true })),
  { name: 'phone and Windows apps', views: [WHERE.find((w) => w.phone && w.app?.ios)!, DESKS.find((w) => w.size === 'desktop' && w.windows)!], reduce: false },
]

async function open(w: Where, storage: Record<string, string> = {}) {
  const p = await f.page(w.size, storage, w.desk ? { windows: Boolean(w.windows) } : { touch: true, ...w.app })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (w.phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.sidebar .user-panel').locator('visible=true').waitFor()
  await p.locator('.channel-list .channel', { hasText: 'room-39' }).waitFor({ state: 'attached' })
  await p.evaluate(async () => { await document.fonts.ready })
  await painted(p)
  return p
}

/** The list as it is drawn: where its content ends against its scroll height, its rows in view, the pill. */
const measure = (p: Page) =>
  p.evaluate(() => {
    const list = [...document.querySelectorAll<HTMLElement>('.sidebar .channel-list')].find((el) => el.getClientRects().length)!
    const lb = list.getBoundingClientRect()
    const rows = [...list.querySelectorAll<HTMLElement>('.channel, .category-name')].filter((r) => r.getClientRects().length).map((r) => ({ key: r.getAttribute('data-nav') ?? r.textContent ?? '', box: r.getBoundingClientRect(), under: parseFloat(getComputedStyle(r).marginBottom) || 0 }))
    // A row's box with the margin it keeps under it (a computer's rows stand 2px apart).
    const lastRow = rows.reduce((a, b) => (b.box.bottom > a.box.bottom ? b : a))
    const last = lastRow.box.bottom + lastRow.under
    const bar = document.querySelector('.sidebar .user-panel')!.getBoundingClientRect()
    const pill = document.querySelector('.list-pill-dock.top .list-pill')?.getBoundingClientRect() ?? null
    const seen = rows.filter((r) => r.box.bottom > lb.top + 0.5 && r.box.top < lb.bottom - 0.5)
    // What of a row is drawn: the list clips it at its edges.
    const meets = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && Math.max(a.top, lb.top) < b.bottom && b.top < Math.min(a.bottom, lb.bottom)
    return {
      scrollTop: list.scrollTop,
      client: list.clientHeight,
      atEnd: Math.abs(list.scrollTop + list.clientHeight - list.scrollHeight) <= 1,
      // Past the last row's box, to the end of what the list scrolls.
      beyond: Math.round(list.scrollHeight - (last - lb.top - list.clientTop + list.scrollTop)),
      toBar: Math.round(bar.top - last),
      toFoot: Math.round(lb.bottom - last),
      first: seen[0] ? { key: seen[0].key, top: Math.round(seen[0].box.top * 10) / 10 } : null,
      tops: Object.fromEntries(seen.map((r) => [r.key, Math.round(r.box.top * 10) / 10])),
      pill: pill && { top: Math.round(pill.top), bottom: Math.round(pill.bottom) },
      listTop: Math.round(lb.top),
      covered: pill ? seen.filter((r) => meets(r.box, pill)).map((r) => r.key) : [],
    }
  })
// Scroll events and the anchors' mutation and resize callbacks run before paint. Cross a paint
// between steps, even when scrolling to an end already reached (which fires no scroll event).
const painted = (p: Page) => p.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const scrollBy = async (p: Page, by: number | 'end') => {
  await p.locator('.channel-list').locator('visible=true').first().evaluate((el, d) => { el.scrollTop = d === 'end' ? el.scrollHeight : el.scrollTop + d }, by)
  await painted(p)
}
/** A list rests this long after it last moved (scroll-anchor.ts), on a busy computer too. */
const RESTS = 600
/** Up by so much, and all he sees goes by that much: what is empty under the last row is no reason to go further. */
const scrolledBy = async (p: Page, up: number) => {
  const before = (await measure(p)).tops
  await scrollBy(p, -up)
  sameTops(Object.fromEntries(Object.entries(before).map(([key, top]) => [key, Math.round((top + up) * 10) / 10])), (await measure(p)).tops)
}
// Only an absence check needs to wait out the entire decision window.
const FRAMES = 67 // commit and two frames, plus a frame's slack on a loaded machine
async function staysHidden(p: Page) {
  await p.waitForTimeout(PILL_SETTLE_MS + FRAMES)
  expect(await p.locator(PILL).count()).toBe(0)
}

let made = 0
/** A category at the list's foot with `n` channels in it (each test its own). */
async function tail(n: number) {
  const k = made++
  const category = await f.hub.twin.simulateChannelCreate({ guildId, type: 4, name: `Tail ${k}` })
  const ids: string[] = []
  for (let i = 0; i < n; i++) ids.push((await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `tail-${k}-${i}`, parentId: category.id })).id)
  return ids
}
/** A channel at the list's head, above everything a scrolled list shows. */
const heads: string[] = []
const head = async () => {
  const id = (await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `head-${made++}`, position: -100 + made })).id
  heads.push(id)
  return id
}
// A row made at the head of the list goes with its test, passed or not: one left unread would call the
// next test's pill.
afterEach(async () => {
  if (ready) await Promise.all(f.browser.contexts().map((c) => c.close()))
  for (const id of heads.splice(0)) await f.hub.twin.simulateChannelDelete({ channelId: id }).catch(() => {})
})

for (const w of WHERE)
  test.skipIf(!behaviour)(`${w.name}: scrolled to its end, the list stops at its last row and the bar's room; rows leaving keep the view, and leave no room behind`, async () => {
    const ids = await tail(8)
    const p = await open(w)
    const foot = w.phone || w.desk ? TO_BAR : TO_BAR + BENEATH
    await p.locator('.channel-list .channel', { hasText: `tail-${made - 1}-7` }).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    let m = await measure(p)
    expect(m.atEnd && m.scrollTop > 0).toBe(true)
    expect([m.beyond, m.toFoot, m.toBar]).toEqual([foot, foot, TO_BAR])
    // Five rows at the foot leave while he looks at it: what he sees stays where it is.
    const before = m.tops
    for (const id of ids.slice(3)) await f.hub.twin.simulateChannelDelete({ channelId: id })
    await p.locator('.channel-list .channel', { hasText: `tail-${made - 1}-7` }).waitFor({ state: 'detached' })
    await painted(p)
    m = await measure(p)
    sameTops(before, m.tops)
    // The room that held them is never more than what showed under the last row, and goes as he scrolls: up a little, and all
    // goes by as much and no further; up by all of it, and back at the end the list ends at its last row and the bar's room.
    expect(m.beyond).toBeLessThanOrEqual(m.client)
    expect(m.beyond).toBeGreaterThan(foot + 60)
    const room = m.beyond - foot
    await scrolledBy(p, 60)
    await p.waitForTimeout(RESTS)
    m = await measure(p)
    expect([m.beyond, m.atEnd]).toEqual([foot + room - 60, true])
    await scrolledBy(p, room)
    await p.waitForTimeout(RESTS)
    await scrollBy(p, 'end')
    m = await measure(p)
    expect(m.atEnd).toBe(true)
    expect([m.beyond, m.toFoot, m.toBar]).toEqual([foot, foot, TO_BAR])
  }, 120_000)

for (const w of [WHERE.find((one) => one.phone && one.app?.ios)!, WHERE.at(-1)!])
  test.skipIf(!behaviour)(`${w.name}: rows that leave while the list is still on its way to its end leave the view where it is too`, async () => {
    const ids = await tail(8)
    const p = await open(w)
    await p.locator('.channel-list .channel', { hasText: `tail-${made - 1}-7` }).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    // Told of its scroll again and again it is on its way until they have left: on a slow computer they came after it.
    const list = p.locator('.channel-list').locator('visible=true').first()
    await list.evaluate((el) => { const tell = () => el.dispatchEvent(new Event('scroll')); tell(); (window as unknown as { goes: number }).goes = window.setInterval(tell, 30) })
    const before = (await measure(p)).tops
    for (const id of ids.slice(3)) await f.hub.twin.simulateChannelDelete({ channelId: id })
    await p.locator('.channel-list .channel', { hasText: `tail-${made - 1}-7` }).waitFor({ state: 'detached' })
    await painted(p)
    sameTops(before, (await measure(p)).tops)
    await p.evaluate(() => clearInterval((window as unknown as { goes: number }).goes))
    await p.waitForTimeout(500)
    sameTops(before, (await measure(p)).tops)
    await scrolledBy(p, 60)
    await scrollBy(p, -600)
    await p.waitForTimeout(RESTS)
    await scrollBy(p, 'end')
    expect((await measure(p)).toBar).toBe(TO_BAR)
  }, 120_000)

const PILL = '.list-pill-dock.top .list-pill'
const news = (channelId: string) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.botUserId, content: 'news above the fold' })
/** Until the pill has sprung away by itself: its hold, its way out, and a little. */
const outlast = (p: Page, timeout = PILL_HOLD_MS + Math.max(PILL_OUT_MS, PILL_FADE_MS) + 1500) =>
  p.waitForFunction((sel) => !document.querySelector(sel), PILL, { timeout })
const sameTops = (a: Record<string, number>, b: Record<string, number>) => {
  const kept = Object.keys(b).filter((k) => k in a)
  expect(kept.length).toBeGreaterThan(3)
  expect(kept.map((k) => b[k])).toEqual(kept.map((k) => a[k]))
}

// One hub message, up to four independent windows. Each step finishes in every window before
// the next message is sent. They share the real three-second hold, never a clock or a DOM.
async function windows(views: Where[], row: string, reduce = true) {
  const pages = await Promise.all(views.map(async (w) => {
    const p = await open(w)
    if (!reduce) await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.locator(`.channel-list [data-nav="${row}"]`).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    return { p, w }
  }))
  return <T>(step: (p: Page, w: Where, i: number) => Promise<T>) => Promise.all(pages.map(async ({ p, w }, i) => {
    try { return await step(p, w, i) }
    catch (error) { throw new Error(`${w.name}: ${error}`, { cause: error }) }
  }))
}

// Start sampling before the message so even a short fade can't finish during a round trip. Each run is
// read as it begins: off the page it gives up its effect a second or two later (let-go.ts).
const watchPill = (p: Page) => p.evaluateHandle((sel) => {
  const runs = new Map<string, { phase: string; keys: string[]; easing: string; duration: EffectTiming['duration'] }>()
  const sample = () => {
    const pill = document.querySelector(sel)
    const phase = pill?.getAttribute('data-phase'), run = pill?.getAnimations()[0]
    if (!phase || !run || runs.has(phase)) return
    const effect = run.effect as KeyframeEffect, { easing = '', duration } = effect.getTiming()
    const keys = effect.getKeyframes().flatMap((k) => Object.keys(k).filter((n) => !['offset', 'computedOffset', 'easing', 'composite'].includes(n)))
    runs.set(phase, { phase, keys, easing, duration })
  }
  const frames = () => { sample(); if (!runs.has('out')) requestAnimationFrame(frames) }
  frames()
  // On a busy computer a whole fade can lie between two frames.
  new MutationObserver(sample).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-phase'] })
  return () => [...runs.values()]
}, PILL)

const fullyShown = (p: Page) => p.locator(PILL).evaluate(async (el) => {
  await Promise.all(el.getAnimations().map((a) => a.finished))
})

for (const { name, views, reduce } of holdGroups)
  test.skipIf(!behaviour)(`${name}: the NEW pill floats, ${reduce ? 'fades' : 'springs'}, holds and returns only for new unreads`, async () => {
    const first = await head(), second = await head()
    const each = await windows(views, second, reduce)
    const before = await each(async (p) => {
      await scrollBy(p, -200)
      await staysHidden(p)
      return { layout: await measure(p), animations: await watchPill(p) }
    })
    const asked = Date.now()
    await news(first)
    await each(async (p, w, i) => {
      const { layout, animations } = before[i]!
      await fullyShown(p)
      const shown = await measure(p)
      expect(shown.listTop).toBe(layout.listTop)
      sameTops(layout.tops, shown.tops)
      expect(shown.covered.length).toBeGreaterThan(0)
      expect((await inside(p)).out).toBe(0)
      await outlast(p)
      expect(Date.now() - asked).toBeGreaterThanOrEqual(PILL_HOLD_MS)
      sameTops(layout.tops, (await measure(p)).tops)
      const runs = await animations.evaluate((read) => read())
      expect(runs.map((run) => run.phase)).toEqual(['in', 'out'])
      const into = runs[0]!, away = runs[1]!
      if (reduce) {
        expect([into.keys, away.keys]).toEqual([['opacity', 'opacity'], ['opacity', 'opacity']])
        expect([into.duration, away.duration]).toEqual([PILL_FADE_MS, PILL_FADE_MS])
      } else {
        expect(into.keys).toContain('transform')
        // WebKit writes the numbers of a curve back to two places.
        const curve = (easing: string) => easing.replace(/\d+\.\d+/g, (n) => String(Number(Number(n).toFixed(2))))
        // On a computer the top strip takes the bottom strip's spring, mirrored: it slides down from the edge.
        const desk = !w.phone && !!w.desk
        expect([curve(into.easing), into.duration, away.duration]).toEqual(desk ? [curve(RISE), RISE_MS, RETREAT_MS] : [curve(PILL_SPRING), PILL_IN_MS, PILL_OUT_MS])
        // It sets off at once: a fifth of its way in a tenth of its time.
        expect(await p.evaluate((easing) => { const a = new Animation(new KeyframeEffect(null, null, { duration: 100, easing })); a.currentTime = 10; return a.effect!.getComputedTiming().progress! }, into.easing)).toBeGreaterThan(0.2)
      }
      // A scroll alone does not call it back for what he has been told of.
      await scrollBy(p, -40)
      await scrollBy(p, 40)
      await staysHidden(p)
    })
    await news(second)
    await each((p) => p.locator(PILL).waitFor())
  }, 120_000)

// Give the test the handle only after a real scroll. Keep moving for a full settle interval
// after the unread appears in this window. On the way back, bring the row into view on the
// last step. Record the FIRST phase change, including any premature one, on the frame it occurs.
const scrolling = (p: Page, row: string, back: boolean) =>
  p.locator(`.channel-list [data-nav="${row}"]`).evaluateHandle(async (el, [sel, interval, back]) => {
    const list = el.closest('.channel-list')!
    const phase = () => document.querySelector(sel)?.getAttribute('data-phase') ?? null
    const initial = phase(), start = performance.now()
    // `held`: how long this computer kept frames back since the last scroll, over the 20 ms of one.
    let last = start, unread = 0, sign = 1, stopped = false, drawn = start, held = 0
    const moved = () => { last = performance.now(); held = 0 }
    list.addEventListener('scroll', moved)
    const started = new Promise<void>((done) => list.addEventListener('scroll', () => done(), { once: true }))
    const result = new Promise<{ to: string | null; delay: number; held: number }>((done, fail) => {
      const sample = () => {
        const now = performance.now(), to = phase()
        held += Math.max(0, now - drawn - 20)
        drawn = now
        if (to !== initial || now - start > 5000) {
          list.removeEventListener('scroll', moved)
          if (!stopped) return fail(new Error(`Still scrolling: unread=${unread}, phase=${to}`))
          return done({ to, delay: now - last, held })
        }
        if (!unread && el.classList.contains('unread')) unread = now
        if (!stopped) {
          if (unread && now - unread >= interval) {
            stopped = true
            if (back) list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - 40
          } else list.scrollTop += 30 * (sign = -sign)
        }
        requestAnimationFrame(sample)
      }
      sample()
    })
    await Promise.race([started, result])
    return { result }
  }, [PILL, PILL_SETTLE_MS + FRAMES, back] as const)

async function rested(run: Awaited<ReturnType<typeof scrolling>>, phase: 'in' | 'out') {
  const change = await run.evaluate((r) => r.result)
  expect(change.to).toBe(phase)
  expect(change.delay).toBeGreaterThanOrEqual(PILL_SETTLE_MS - 1)
  expect(change.delay - change.held).toBeLessThanOrEqual(PILL_SETTLE_MS + FRAMES)
}

for (const { name, views } of groups)
  test.skipIf(!behaviour)(`${name}: the NEW pill shows only once the list has rested ${PILL_SETTLE_MS}ms after a scroll, and on a computer goes only then`, async () => {
    const row = await head()
    const each = await windows(views, row)
    const runs = await each(async (p) => {
      await scrollBy(p, -300)
      await outlast(p)
      return scrolling(p, row, false)
    })
    await news(row)
    await each(async (p, _, i) => {
      await rested(runs[i]!, 'in')
      const back = await scrolling(p, row, true)
      if (views[i]!.desk) return rested(back, 'out')
      // Under a finger it goes as the row comes into view.
      const change = await back.evaluate((r) => r.result)
      expect(change.to).toBe('out')
      expect(change.delay - change.held).toBeLessThanOrEqual(FRAMES)
    })
  }, 120_000)

// Item 102: the top pill lies inside the list's panel, never over its line or its round corner, within
// the rows' own inset. Measured against the panel's inner box (after its line) with its corner's curve.
const inside = (p: Page) =>
  p.evaluate(() => {
    const panel = [...document.querySelectorAll<HTMLElement>('.sidebar .side-main')].find((el) => el.getClientRects().length)!
    const list = panel.querySelector<HTMLElement>('.channel-list')!
    const pill = panel.querySelector('.list-pill-dock.top .list-pill')!.getBoundingClientRect()
    const r = panel.getBoundingClientRect(), s = getComputedStyle(panel), l = list.getBoundingClientRect(), ls = getComputedStyle(list)
    const box = { left: r.left + parseFloat(s.borderLeftWidth), right: r.right - parseFloat(s.borderRightWidth), top: r.top + parseFloat(s.borderTopWidth) }
    // The inner curve of the top-left corner: its radius less the line.
    const round = Math.max(0, parseFloat(s.borderTopLeftRadius) - parseFloat(s.borderLeftWidth))
    const cx = box.left + round, cy = box.top + round
    const corner = pill.left < cx && pill.top < cy ? Math.hypot(cx - pill.left, cy - pill.top) - round : 0
    const rows = { left: l.left + parseFloat(ls.paddingLeft), right: l.right - parseFloat(ls.paddingRight) }
    const n = (x: number) => Math.round(x * 10) / 10
    return {
      pill: { left: n(pill.left), right: n(pill.right), top: n(pill.top), bottom: n(pill.bottom) },
      panel: { left: n(box.left), right: n(box.right), top: n(box.top), round },
      rows: { left: n(rows.left), right: n(rows.right) },
      // How far any point of the pill lies outside the panel's inner rounded box (0: none).
      out: n(Math.max(0, box.left - pill.left, pill.right - box.right, box.top - pill.top, corner)),
    }
  })

// At the list's end, check the panel inset on the same pill we then scroll towards.
for (const { name, views } of [...groups, { name: 'wide computers', views: DESKS.filter((d) => d.size !== 'desktop') }])
  test.skipIf(!behaviour)(`${name}: the NEW pill fits the inset, goes near the edge and returns only on computers`, async () => {
    const row = await head()
    const each = await windows(views, row)
    await news(row)
    await each(async (p, w) => {
      await p.locator(PILL).waitFor()
      await fullyShown(p)
      const m = await inside(p)
      expect(m.out, JSON.stringify(m)).toBe(0)
      expect(m.pill.left, JSON.stringify(m)).toBeGreaterThanOrEqual(m.rows.left - 0.5)
      expect(m.pill.right, JSON.stringify(m)).toBeLessThanOrEqual(m.rows.right + 0.5)
      // Its foot comes within the threshold above the edge; the pill goes before its hold ends.
      await p.locator(`.channel-list [data-nav="${row}"]`).evaluate((el, near) => {
        el.scrollIntoView({ block: 'start' })
        el.closest('.channel-list')!.scrollTop += el.getBoundingClientRect().height + near - 2
      }, PILL_NEAR_PX)
      await outlast(p, PILL_HOLD_MS / 2)
      await scrollBy(p, 200)
      if (w.desk) await p.locator(PILL).waitFor({ timeout: 2000 })
      else await staysHidden(p)
    })
  }, 120_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the list's end and the NEW pill on a 440 phone as the app, ${theme}`, async () => {
    const w: Where = { name: '', size: { width: 440, height: 956 }, app: { ios: true }, phone: true }
    const ids = await tail(8)
    const top = await head()
    const p = await open(w, theme === 'dark' ? { theme: 'dark' } : {})
    await p.locator('.channel-list .channel', { hasText: `tail-${made - 2}-7` }).waitFor({ state: 'attached' })
    // As he had it: scrolled down, rows leave, he scrolls on to the end.
    await scrollBy(p, 'end')
    for (const id of ids.slice(2)) await f.hub.twin.simulateChannelDelete({ channelId: id })
    await p.locator(`.channel-list [data-nav="${ids.at(-1)}"]`).waitFor({ state: 'detached' })
    await painted(p)
    await scrollBy(p, -120)
    await scrollBy(p, 'end')
    await still(p, `list-end-${theme}`)
    // What the still shows, measured in its own scene: the gap under the last row, and how far it could still scroll.
    const m = await measure(p)
    const left = await p.locator('.channel-list').locator('visible=true').first().evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
    fs.writeFileSync(path.join(shots, `${process.env['FOLD_SHOTS']}-list-end-${theme}.measure.json`), JSON.stringify({ toBar: m.toBar, beyond: m.beyond, left }))
    await scrollBy(p, -200)
    await news(top)
    await p.locator(PILL).waitFor()
    await still(p, `list-pill-${theme}`)
  }, 120_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the NEW pill on a computer at 1440x900 as the Windows app, ${theme}`, async () => {
    const top = await head()
    const p = await open({ name: '', size: 'desktop', phone: false, desk: true, windows: true }, theme === 'dark' ? { theme: 'dark' } : {})
    await p.locator(`.channel-list [data-nav="${top}"]`).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    await news(top)
    await p.locator(PILL).waitFor()
    await still(p, `desk-pill-${theme}`)
  }, 120_000)

test.skipIf(!behaviour)('a pill pressed on a busy page: the list glides to the row to the end, and is not cut to it part way', async () => {
  const row = await head()
  const p = await open(DESKS.find((w) => w.size === 'desktop' && !w.windows)!)
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.locator(`.channel-list [data-nav="${row}"]`).waitFor({ state: 'attached' })
  await scrollBy(p, 'end')
  await outlast(p)
  await news(row)
  await p.locator(PILL).waitFor()
  await fullyShown(p)
  const cuts = await p.evaluate(async ([pill, row]) => {
    const list = document.querySelector<HTMLElement>(`.channel-list:has([data-nav="${row}"])`)!
    const at: number[] = []
    const into = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (options) {
      if (typeof options === 'object' && options.behavior === 'instant') at.push(Math.round(list.scrollTop))
      return into.call(this, options)
    }
    document.querySelector<HTMLElement>(pill)!.click()
    // Moving, then the page is held for longer than the pause that would mean the glide is over.
    const from = list.scrollTop
    while (list.scrollTop === from) await new Promise(requestAnimationFrame)
    for (const until = performance.now() + 220; performance.now() < until;);
    await new Promise((r) => setTimeout(r, 1200))
    Element.prototype.scrollIntoView = into
    return at
  }, [PILL, row] as const)
  expect(cuts, 'where the list stood when it was cut to the row').toEqual([])
  const list = p.locator('.channel-list').locator('visible=true').first()
  const inView = await list.evaluate((el, id) => { const v = el.getBoundingClientRect(), r = el.querySelector(`[data-nav="${id}"]`)!.getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom }, row)
  expect(inView).toBe(true)
}, 60_000)

// Frame strips of the spring, in and away: the pill's animation held and stepped through ten frames
// (a 60fps frame is 16.7ms), each frame a still of the list's top.
for (const [label, w] of [['desk', DESKS.find((d) => d.size === 'desktop' && d.windows)!], ['phone', WHERE.find((x) => x.phone && x.app?.ios && (x.size as { width: number }).width === 440)!]] as const)
  for (const theme of ['vocorum', 'dark'] as const)
    test.skipIf(!stills)(`stills: the NEW pill springing in and away, ${label}, ${theme}`, async () => {
      const row = await head()
      const p = await open(w, theme === 'dark' ? { theme: 'dark' } : {})
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await p.locator(`.channel-list [data-nav="${row}"]`).waitFor({ state: 'attached' })
      await scrollBy(p, 'end')
      await outlast(p)
      for (const way of ['in', 'out'] as const) {
        // Held at its first frame as it starts: in when the news comes, away when its hold is over.
        const held = p.evaluate(([sel, phase]) => new Promise<void>((done) => {
          const look = () => {
            const pill = document.querySelector(sel)
            const run = pill?.getAttribute('data-phase') === phase ? pill.getAnimations()[0] : undefined
            if (run) { run.pause(); run.currentTime = 0; (window as unknown as { held: Animation }).held = run; done() } else requestAnimationFrame(look)
          }
          look()
        }), [PILL, way] as const)
        if (way === 'in') await news(row)
        await held
        const length = label === 'desk' ? (way === 'in' ? RISE_MS : RETREAT_MS) : way === 'in' ? PILL_IN_MS : PILL_OUT_MS
        const panel = (await p.locator('.sidebar .side-main').locator('visible=true').first().boundingBox())!
        const pill = (await p.locator(PILL).boundingBox())!
        for (let i = 0; i < 10; i++) {
          const t = Math.round((i * length) / 9)
          await p.evaluate((at) => { (window as unknown as { held: Animation }).held.currentTime = at }, t)
          fs.mkdirSync(path.join(shots, 'frames'), { recursive: true })
          await p.screenshot({ path: path.join(shots, 'frames', `${label}-${theme}-${way}-${String(i)}-${t}ms.png`), clip: { x: panel.x, y: Math.max(0, pill.y - 40), width: Math.min(panel.width, 340), height: 110 } })
        }
        await p.evaluate(() => (window as unknown as { held: Animation }).held.play())
      }
    }, 120_000)
