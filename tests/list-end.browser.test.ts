// The end of the channel list (item 95, his iPhone in the app, 12 Dec): scrolled as far as it goes,
// the list stops when its last row reaches the room the You bar needs, as Discord's does. It kept
// room at its foot as tall as it had ever been (scroll-anchor.ts), so after rows left while he was
// scrolled down (threads going quiet into "N older") it scrolled on past its end by up to a screen.
// The room is now only what holds the view where it is when rows leave, until he next scrolls.
// And the NEW pill at the top stands in a band of its own: the list starts under it, so it covers
// no row, and the list scrolls by the band as it comes and goes, so no row moves.
// Phone and iPad as a browser and as the app; the desktop list as well.
// FOLD_SHOTS takes the list's end and the pill at 440x956 as the app, in Vocorum and Dark.

import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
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

// What a list's foot keeps under its last row: its own 12px padding; under that, on every size, 8px
// to the You bar's top (the side's room for the bar is the bar, 16px and the home bar's inset; the
// bar stands max(8px, inset) up). So 20 from the last row to the bar.
const PAD = 12
const TO_BAR = 20

type Where = { name: string; size: Size; app?: AppMode; phone: boolean; desk?: boolean; windows?: boolean }
const WHERE: Where[] = [
  ...[{ width: 390, height: 844 }, { width: 440, height: 956 }].flatMap((size) => MODES.map(([mode, app]) => ({ name: `a ${size.width}x${size.height} phone as ${mode}`, size, app, phone: true }))),
  ...[{ width: 1376, height: 1032 }, { width: 1032, height: 1376 }].flatMap((size) => MODES.map(([mode, app]) => ({ name: `an iPad at ${size.width}x${size.height} as ${mode}`, size, app, phone: false }))),
  { name: 'a computer at 1440x900', size: 'desktop', phone: false, desk: true },
]
// Every computer: 1440x900 and 2560x1440, in a browser and as the Windows app.
const DESKS: Where[] = [['1440x900', 'desktop'], ['2560x1440', { width: 2560, height: 1440 }]].flatMap(([label, size]) => [false, true].map((windows) => ({ name: `a computer at ${label as string} ${windows ? 'as the Windows app' : 'in a browser'}`, size: size as Size, phone: false, desk: true, windows })))

async function open(w: Where, storage: Record<string, string> = {}) {
  const p = await f.page(w.size, storage, w.desk ? { windows: Boolean(w.windows) } : { touch: true, ...w.app })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (w.phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.sidebar .user-panel').locator('visible=true').waitFor()
  await p.locator('.channel-list .channel', { hasText: 'room-39' }).waitFor({ state: 'attached' })
  await p.waitForTimeout(400)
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
const scrollBy = async (p: Page, by: number | 'end') => {
  await p.locator('.channel-list').locator('visible=true').first().evaluate((el, d) => { el.scrollTop = d === 'end' ? el.scrollHeight : el.scrollTop + d }, by)
  await p.waitForTimeout(250)
}
const settle = (p: Page) => p.waitForTimeout(600)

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
const head = async () => (await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `head-${made++}`, position: -100 + made })).id

for (const w of WHERE)
  test.skipIf(!behaviour)(`${w.name}: scrolled to its end, the list stops at its last row and the bar's room; rows leaving keep the view, and leave no room behind`, async () => {
    const ids = await tail(8)
    const p = await open(w)
    await p.locator('.channel-list .channel', { hasText: `tail-${made - 1}-7` }).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    let m = await measure(p)
    expect(m.atEnd && m.scrollTop > 0).toBe(true)
    expect([m.beyond, m.toFoot, m.toBar]).toEqual([PAD, PAD, TO_BAR])
    // Five rows at the foot leave while he looks at it: what he sees stays where it is.
    const before = m.tops
    for (const id of ids.slice(3)) await f.hub.twin.simulateChannelDelete({ channelId: id })
    await p.locator('.channel-list .channel', { hasText: `tail-${made - 1}-7` }).waitFor({ state: 'detached' })
    await settle(p)
    m = await measure(p)
    const kept = Object.keys(m.tops).filter((k) => k in before)
    expect(kept.length).toBeGreaterThan(3)
    expect(kept.map((k) => m.tops[k])).toEqual(kept.map((k) => before[k]))
    // The room that held them is never more than what showed under the last row, and goes as soon as he
    // scrolls: up a little (less than that room) and back to the end, the list ends at its last row and the bar's room.
    expect(m.beyond).toBeLessThanOrEqual(m.client)
    expect(m.beyond).toBeGreaterThan(PAD + 60)
    await scrollBy(p, -60)
    await scrollBy(p, 'end')
    m = await measure(p)
    expect(m.atEnd).toBe(true)
    expect([m.beyond, m.toFoot, m.toBar]).toEqual([PAD, PAD, TO_BAR])
    await p.context().close()
  }, 120_000)

for (const w of WHERE)
  test.skipIf(!behaviour)(`${w.name}: the NEW pill at the top covers no row, and no row moves when it comes or goes`, async () => {
    const top = await head()
    const p = await open(w)
    await p.locator(`.channel-list [data-nav="${top}"]`).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    await scrollBy(p, -200)
    await settle(p)
    const before = await measure(p)
    expect(before.pill).toBeNull()
    // Something new above what he sees.
    await f.hub.twin.simulateUserMessage({ channelId: top, userId: f.hub.options.config.botUserId, content: 'news above the fold' })
    await p.locator('.list-pill-dock.top .list-pill').waitFor()
    await settle(p)
    const shown = await measure(p)
    // The list starts under the pill's band: no row in view lies under the pill.
    expect(shown.covered).toEqual([])
    expect(shown.listTop).toBeGreaterThanOrEqual(shown.pill!.bottom)
    // And every row still in view is where it was.
    const kept = Object.keys(shown.tops).filter((k) => k in before.tops)
    expect(kept.length).toBeGreaterThan(3)
    expect(kept.map((k) => shown.tops[k])).toEqual(kept.map((k) => before.tops[k]))
    // It goes (the row it points to leaves): the rows stay where they are again.
    await f.hub.twin.simulateChannelDelete({ channelId: top })
    await p.locator('.list-pill-dock.top .list-pill').waitFor({ state: 'detached' })
    await settle(p)
    const gone = await measure(p)
    expect(gone.listTop).toBe(before.listTop)
    const still = Object.keys(gone.tops).filter((k) => k in shown.tops)
    expect(still.length).toBeGreaterThan(3)
    expect(still.map((k) => gone.tops[k])).toEqual(still.map((k) => shown.tops[k]))
    await p.context().close()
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

for (const w of [...WHERE, ...DESKS.filter((d) => d.size !== 'desktop' || d.windows)])
  test.skipIf(!behaviour)(`${w.name}: the NEW pill at the top lies inside the list's panel, within the rows' inset`, async () => {
    const top = await head()
    const p = await open(w)
    await p.locator(`.channel-list [data-nav="${top}"]`).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    await f.hub.twin.simulateUserMessage({ channelId: top, userId: f.hub.options.config.botUserId, content: 'news above the fold' })
    await p.locator('.list-pill-dock.top .list-pill').waitFor()
    await settle(p)
    const m = await inside(p)
    expect(m.out, JSON.stringify(m)).toBe(0)
    expect(m.pill.left, JSON.stringify(m)).toBeGreaterThanOrEqual(m.rows.left - 0.5)
    expect(m.pill.right, JSON.stringify(m)).toBeLessThanOrEqual(m.rows.right + 0.5)
    await f.hub.twin.simulateChannelDelete({ channelId: top })
    await p.context().close()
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
    await settle(p)
    await scrollBy(p, -120)
    await scrollBy(p, 'end')
    await still(p, `list-end-${theme}`)
    // What the still shows, measured in its own scene: the gap under the last row, and how far it could still scroll.
    const m = await measure(p)
    const left = await p.locator('.channel-list').locator('visible=true').first().evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
    fs.writeFileSync(path.join(shots, `${process.env['FOLD_SHOTS']}-list-end-${theme}.measure.json`), JSON.stringify({ toBar: m.toBar, beyond: m.beyond, left }))
    await scrollBy(p, -200)
    await f.hub.twin.simulateUserMessage({ channelId: top, userId: f.hub.options.config.botUserId, content: 'news above the fold' })
    await p.locator('.list-pill-dock.top .list-pill').waitFor()
    await still(p, `list-pill-${theme}`)
    await p.context().close()
  }, 120_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the NEW pill on a computer at 1440x900 as the Windows app, ${theme}`, async () => {
    const top = await head()
    const p = await open({ name: '', size: 'desktop', phone: false, desk: true, windows: true }, theme === 'dark' ? { theme: 'dark' } : {})
    await p.locator(`.channel-list [data-nav="${top}"]`).waitFor({ state: 'attached' })
    await scrollBy(p, 'end')
    await f.hub.twin.simulateUserMessage({ channelId: top, userId: f.hub.options.config.botUserId, content: 'news above the fold' })
    await p.locator('.list-pill-dock.top .list-pill').waitFor()
    await still(p, `desk-pill-${theme}`)
    await p.context().close()
  }, 120_000)
