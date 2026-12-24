// A slow net, and he flicks up: the next pages are asked for while the list still moves, one after the other, and land
// together once it rests. Before, one page came for each rest, a whole wait of the net each, and his next flick ran
// into the loading rows. What changed in a held page meanwhile is right as it lands.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { coasted, fling } from './fling-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) { f = await startFold({ motion: true }); await f.hub.telemetry.set(true) } }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const list = (p: Page) => p.locator('.app > .chat .chat-history')
const place = (p: Page) => list(p).evaluate((el) => {
  const top = el.getBoundingClientRect().top, rows = [...el.querySelectorAll('[id^="m-"]')], row = rows.find((r) => r.getBoundingClientRect().top > top + 100)!
  return { id: row.id, y: Math.round(row.getBoundingClientRect().top - top), rows: rows.length, high: el.clientHeight, top: Math.round(el.scrollTop) }
})
const open = async (name: string, wait: number) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  const sent = []
  for (let i = 0; i < 400; i++) sent.push(await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill\nWind from the west, the outer gate is open.\nThe tide turns at six.`))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
  const asked: string[] = []
  const net = { away: false }
  await p.route(/\/messages\?.*before=/, async (r) => {
    asked.push(new URL(r.request().url()).searchParams.get('before')!)
    await new Promise((d) => setTimeout(d, wait))
    await (net.away ? r.abort() : r.continue()).catch(() => {})
  })
  await f.go(p, `#/c/${thread.id}`)
  await list(p).locator(`#m-${sent.at(-1)!.id}`).waitFor()
  await p.waitForTimeout(2500)
  return { p, sent, asked, net }
}

test.skipIf(!behaviour)('phone, slow net: the pages above come while he flicks, land together as he rests, and hold his place', { timeout: 180_000 }, async () => {
  const { p, sent, asked } = await open('Slow harbour', 700)
  try {
    const before = asked.length, rows = (await place(p)).rows
    await fling(list(p), -2200, 3200)
    await p.waitForTimeout(2700)
    const moving = asked.length - before
    // Changed while they are held: the next is asked for as one is here, so what is just after its cursor is here.
    const at = sent.findIndex((m) => m.id === asked.at(-1)), [edited, gone, liked] = [sent[at + 1]!, sent[at + 2]!, sent[at + 3]!]
    await edited.edit('Reading corrected'); await gone.delete(); await liked.react('👍')
    await coasted(list(p))
    const rest = await place(p)
    await expect.poll(async () => (await place(p)).rows, { timeout: 3000 }).toBeGreaterThan(rows + 90)
    const landed = await place(p)
    console.log('ABOVE', JSON.stringify({ engine, moving, rows, rest, landed, asked: asked.length }))
    expect(moving, 'pages asked for while the list moved').toBeGreaterThanOrEqual(2)
    expect(new Set(asked).size, 'no page asked for twice').toBe(asked.length)
    const now = await list(p).evaluate((el, id) => Math.round(el.querySelector(`#${id}`)!.getBoundingClientRect().top - el.getBoundingClientRect().top), rest.id)
    expect(Math.abs(now - rest.y), 'px his place moved').toBeLessThanOrEqual(1)
    await p.waitForTimeout(3000)
    const there = await list(p).locator('[id^="m-"]').evaluateAll((all) => all.map((el) => el.id.slice(2)))
    expect(there).toEqual(sent.slice(-there.length - 1).map((m) => m.id).filter((id) => id !== gone.id).slice(-there.length))
    const text = (id: string) => list(p).locator(`#m-${id}`).evaluate((el) => el.textContent)
    expect(there).toContain(edited.id)
    expect(await text(edited.id)).toContain('Reading corrected')
    expect(await list(p).locator(`#m-${liked.id} .reaction`).count(), 'the reaction that came while the page was held').toBeGreaterThan(0)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('phone: a page asked for ahead that fails is no fault he sees, and is read as he comes to it', { timeout: 180_000 }, async () => {
  const { p, asked, net } = await open('Broken harbour', 200)
  try {
    const { rows, high, top } = await place(p)
    net.away = true
    // Not near the top yet.
    await fling(list(p), -Math.max(200, top - high * 4), 900); await coasted(list(p))
    await p.waitForTimeout(900)
    expect(await list(p).getByText('Try again').count()).toBe(0)
    const failed = asked.length
    net.away = false
    await p.waitForTimeout(500)
    await fling(list(p), -high * 2, 900); await coasted(list(p))
    await expect.poll(async () => (await place(p)).rows, { timeout: 8000 }).toBeGreaterThan(rows)
    console.log('FAILED', JSON.stringify({ engine, rows, top, high, failed, asked: asked.length }))
  } finally { await p.context().close() }
})

// Who wants to go up flicks before the list has come to rest. The page above was here after two flicks and waited for a
// rest that never came: 18 s at the top with the V turning, in the Simulator.
test.skipIf(!behaviour)('phone, slow net: flicking on at the top without a rest, the pages above go in between two flicks', { timeout: 180_000 }, async () => {
  const { p, sent, asked } = await open('Restless harbour', 700)
  const kept: Array<{ k: string; s?: string; c?: number; ms?: number }> = []
  p.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('telemetry')) kept.push(...(r.postDataJSON()?.events ?? [])) })
  try {
    const rows = (await place(p)).rows
    let first = 0
    const t0 = Date.now()
    for (let i = 0; i < 20; i++) {
      await fling(list(p), -2600, 400, true, true)
      await p.waitForTimeout(200)
      if (!first && (await place(p)).rows > rows) first = Date.now() - t0
    }
    const now = await place(p)
    console.log('EDGE', JSON.stringify({ engine, rows, now, first, took: Date.now() - t0, asked: asked.length }))
    expect(now.rows, 'rows while he flicks on').toBeGreaterThan(rows + 90)
    await p.waitForTimeout(2500)
    const there = await list(p).locator('[id^="m-"]').evaluateAll((all) => all.map((el) => el.id.slice(2)))
    expect(there).toEqual(sent.slice(-there.length).map((m) => m.id))
    // The record of the device says it too.
    await expect.poll(() => kept.filter((e) => e.k === 'history-landing' && e.s === 'edge').length, { timeout: 40_000 }).toBeGreaterThan(0)
    console.log('RECORD', JSON.stringify({ engine, kept: kept.filter((e) => e.k.startsWith('history-')).map(({ k, s, c, ms }) => [k, s, c, ms]) }))
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('phone: after an answer that was long in coming the next page is asked for twice as large, on a quick line it is not', { timeout: 180_000 }, async () => {
  for (const [wait, most] of [[900, '100'], [50, '50']] as const) {
    const { p, sent, asked } = await open(`Harbour at ${wait}`, wait)
    const sizes: string[] = []
    p.on('request', (r) => { const u = new URL(r.url()); if (u.searchParams.has('before')) sizes.push(u.searchParams.get('limit')!) })
    try {
      for (let i = 0; i < 3; i++) { await fling(list(p), -2400, 900); await coasted(list(p)); await p.waitForTimeout(1200) }
      await p.waitForTimeout(2500)
      const there = await list(p).locator('[id^="m-"]').evaluateAll((all) => all.map((el) => el.id.slice(2)))
      console.log('SIZES', JSON.stringify({ engine, wait, sizes, rows: there.length, asked: asked.length }))
      expect(new Set(sizes.slice(1))).toEqual(new Set([most]))
      expect(there).toEqual(sent.slice(-there.length).map((m) => m.id))
    } finally { await p.context().close() }
  }
})
