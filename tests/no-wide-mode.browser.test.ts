// No wide mode in the built PWA: no class on the app from 2400px, no layout that switches on at a
// window size. Views that grow with a large window grow in one line: each keeps its size up to a
// 1920px window, passes through what the old wide mode gave at 2574px, and goes on growing at
// 3200px and 3840px instead of stopping. Docked columns and the search panel are measured in
// layout-edges.browser.test.ts. Needs `pnpm build:web` and a Playwright Chromium.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { seedVoiceRoom } from './voice-room-seed.ts'

let f: Fold
let room: { id: string }

const SIZES = [[1440, 900], [1920, 1080], [2200, 1300], [2574, 1447], [3200, 1800], [3840, 2160]] as const

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  room = await seedVoiceRoom(f.hub, f.demo)
  const asked = await f.demo.website.threads.create({ name: 'Pick the release train' })
  await asked.send(`<@${f.owner}> **Question:** Beta first, or straight to stable?`)
  await f.hub.search.flush()
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// A box once it has come to rest: a dialog comes in from 90% of its size (09-dialogs.css, card-in), and
// a box read in that first frame is a tenth short (the release round read the shortcut sheet as 936 for 1040).
const box = async (p: Page, selector: string) => {
  const el = p.locator(selector).first()
  await el.evaluate((node) => Promise.all(node.getAnimations({ subtree: true }).map((a) => a.finished)))
  return (await el.boundingBox())!
}
const chat = async (p: Page) => { await f.go(p, `#/c/${f.demo.thread.id}`); await p.locator('.app > .chat .composer textarea').waitFor() }

/** `measure` at every size, each in a fresh window. */
async function atEverySize<T>(measure: (p: Page, width: number) => Promise<T>) {
  const out: T[] = []
  for (const [width, height] of SIZES) {
    const p = await f.page({ width, height })
    try {
      out.push(await measure(p, width))
      expect(await p.locator('.wide-screen').count(), `.wide-screen at ${width}`).toBe(0)
    } finally {
      await p.context().close()
    }
  }
  return out
}
/** What it was at 1440 and 1920, what the wide mode gave at 2574, and growth at every step from 1920 on. */
function growsInOneLine(widths: number[], { small, at2574 }: { small: number; at2574: number }) {
  expect([widths[0], widths[1]]).toEqual([small, small])
  expect(Math.abs(widths[3]! - at2574), `at 2574: ${widths[3]}`).toBeLessThan(0.5)
  for (let i = 2; i < widths.length; i++) expect(widths[i]!, `at ${SIZES[i]![0]}: ${widths.join(', ')}`).toBeGreaterThan(widths[i - 1]!)
}

test.skipIf(!ready)('the Mentions column: 760px up to 1920px, 1080px at 2574px, and it grows on at 3200px and 3840px', async () => {
  const widths = await atEverySize(async (p) => {
    await f.go(p, '#/inbox')
    await p.locator('.mentions-page :is(.cm-row, .mention-row)').first().waitFor()
    const [lane, column] = [await box(p, '.app > .chat .messages'), await box(p, '.mentions-page')]
    // Centred in its lane at every size.
    expect(Math.abs((column.x - lane.x) - (lane.x + lane.width - column.x - column.width))).toBeLessThanOrEqual(16)
    return column.width
  })
  growsInOneLine(widths, { small: 760, at2574: 1080 })
}, 120_000)

test.skipIf(!ready)('the quick switcher: 680px up to 1920px, 960px at 2574px, and it grows on at 3200px and 3840px', async () => {
  const cards = await atEverySize(async (p, width) => {
    await chat(p)
    await p.keyboard.press('Control+k')
    await p.locator('.switcher').waitFor()
    const card = await box(p, '.switcher')
    // In the window's middle, and inside it.
    expect(Math.abs(card.x - (width - card.x - card.width))).toBeLessThanOrEqual(1)
    return { width: card.width, limit: parseFloat(await p.locator('.switcher').evaluate((el) => getComputedStyle(el).maxHeight)) }
  })
  growsInOneLine(cards.map((c) => c.width), { small: 680, at2574: 960 })
  // How tall a long list may get grows the same way: 560px, then 800px at 2574px.
  growsInOneLine(cards.map((c) => c.limit), { small: 560, at2574: 800 })
}, 120_000)

test.skipIf(!ready)('the settings dialog: 1360px at 1440px, 1400px up to 2400px, 1617.5px at 2574px, and it grows on at 3840px', async () => {
  const dialogs = await atEverySize(async (p, width) => {
    await chat(p)
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-layer.dialog .settings-group').first().waitFor()
    await p.locator('.settings-layer').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}))
    const dialog = await box(p, '.settings-layer.dialog')
    // Always inside the window, 40px clear of its edges or more.
    expect(dialog.x).toBeGreaterThanOrEqual(40)
    expect(dialog.x + dialog.width).toBeLessThanOrEqual(width - 40)
    return [dialog.width, dialog.height] as const
  })
  // 1440x900 leaves it 1360x820; from 1920 to 2400 it is 1400x912.
  expect(dialogs.slice(0, 3)).toEqual([[1360, 820], [1400, 912], [1400, 912]])
  expect(dialogs[3]![0]).toBe(1617.5)
  expect(Math.round(dialogs[3]![1])).toBe(1001)
  expect(dialogs[4]).toEqual([2400, 1320])
  // It used to stop there.
  expect(dialogs[5]![0]).toBe(3200)
  expect(dialogs[5]![1]).toBeGreaterThan(1320)
  // 2200 < 2574 < 3200 < 3840.
  for (let i = 3; i < dialogs.length; i++) expect(dialogs[i]![0]).toBeGreaterThan(dialogs[i - 1]![0])
}, 120_000)

test.skipIf(!ready)('the shortcut sheet widens in one line, and sits in two columns once its own width has room for them', async () => {
  const sheets = await atEverySize(async (p) => {
    await chat(p)
    await p.keyboard.press('Control+/')
    await p.locator('.modal.shortcuts .shortcut-row').first().waitFor()
    const rows = await p.locator('.modal.shortcuts .shortcut-row').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))
    return { width: (await box(p, '.modal.shortcuts')).width, columns: new Set(rows).size }
  })
  growsInOneLine(sheets.map((s) => s.width), { small: 442, at2574: 1040 })
  // 698px at 2200px is one column still; from 884px of sheet there are two, as the wide mode had at 2574px.
  expect(sheets.map((s) => s.columns)).toEqual([1, 1, 1, 2, 2, 2])
}, 120_000)

test.skipIf(!ready)('a call: a 720px tile and an 80px face up to 1920px; it fills its stage with a 128px face at 2574px, and grows on', async () => {
  const calls = await atEverySize(async (p) => {
    await p.routeWebSocket(/\/client\/voice/, () => {})
    await f.go(p, `#/c/${room.id}`)
    await p.locator('.voice-tiles .voice-tile').first().waitFor()
    return { tile: (await box(p, '.voice-tile')).width, face: (await box(p, '.voice-tile .avatar')).width, stage: (await box(p, '.voice-stage')).width }
  })
  growsInOneLine(calls.map((c) => c.tile), { small: 720, at2574: 2039.11 })
  growsInOneLine(calls.map((c) => c.face), { small: 80, at2574: 128 })
  // Never wider than the stage, 16px clear of each side.
  for (const c of calls) expect(c.tile).toBeLessThanOrEqual(c.stage - 32)
}, 120_000)
