// The muted mic on a computer's user bar, as Discord's (Xipz, 21 Dec: its red is better, "including that
// subtle divide"): two halves with a 1px gap where the bar shows through, a red ink that reads on the
// tint in every theme, and a glyph of Discord's size and weight. Read from the pixels.
// SPLIT_SHOTS takes stills.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Rgb = [number, number, number]
const lum = (c: Rgb) => { const [r, g, b] = c.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a: Rgb, b: Rgb) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const apart = (a: Rgb, b: Rgb) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))

async function pixels(p: Page, el: Locator) {
  const b = (await el.boundingBox())!
  const clip = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
  const data = await sharp(await p.screenshot({ clip, animations: 'disabled' })).removeAlpha().raw().toBuffer()
  return { ...clip, at: (x: number, y: number) => { const i = (y * clip.width + x) * 3; return [data[i]!, data[i + 1]!, data[i + 2]!] as Rgb } }
}
/** The box of what is drawn on a button's ground, half ink or more. */
function glyph(px: Awaited<ReturnType<typeof pixels>>, ink: Rgb) {
  const ground = px.at(3, Math.floor(px.height / 2)), near = apart(ink, ground) / 2
  const xs: number[] = [], ys: number[] = []
  for (let y = 0; y < px.height; y++) for (let x = 2; x < px.width - 2; x++) if (apart(px.at(x, y), ground) >= near) { xs.push(x); ys.push(y) }
  return { ground, width: Math.max(...xs) - Math.min(...xs) + 1, height: Math.max(...ys) - Math.min(...ys) + 1, rises: xs[ys.indexOf(Math.min(...ys))]! > px.width / 2 }
}
const inkOf = (el: Locator) => el.evaluate((b) => getComputedStyle(b).color.match(/\d+/g)!.slice(0, 3).map(Number) as [number, number, number])

async function open(theme: string) {
  const p = await f.page({ width: 1280, height: 800 }, { theme })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.user-audio').waitFor()
  await p.mouse.move(640, 300)
  return p
}

for (const theme of ['vocorum', 'dark', 'ash', 'onyx', 'light']) test.skipIf(!behaviour)(`the muted mic is two red halves with the bar between them: ${theme}`, async () => {
  const p = await open(theme)
  try {
    const pair = p.locator('.user-audio-pair').first(), mic = pair.locator('button').first(), more = pair.locator('button').last()
    const boxes = [(await mic.boundingBox())!, (await more.boundingBox())!] as const
    expect(boxes.map((b) => b.height)).toEqual([32, 32])
    expect(boxes[0].width - boxes[1].width).toBeGreaterThanOrEqual(14)
    expect(boxes[1].x - boxes[0].x - boxes[0].width).toBeCloseTo(1, 1)

    // Under the glyphs' own rows, so only grounds are read.
    const whole = await pixels(p, pair), edge = Math.round(boxes[0].width), y = 3
    // The bar beside it, as drawn: a theme may state it in a colour space of its own.
    const bar = Object.values(await sharp(await p.screenshot({ clip: { x: Math.round(boxes[0].x) - 1, y: Math.round(boxes[0].y) + y, width: 1, height: 1 } })).removeAlpha().raw().toBuffer()) as Rgb
    const [left, gap, right] = [whole.at(edge - 1, y), whole.at(edge, y), whole.at(edge + 1, y)]
    expect(apart(gap, bar), `the gap ${gap} is the bar ${bar}`).toBeLessThanOrEqual(2)
    expect(apart(left, right)).toBeLessThanOrEqual(1)
    expect(apart(left, bar)).toBeGreaterThan(8)

    const ink = await inkOf(mic), seen = glyph(await pixels(p, mic), ink)
    expect(await inkOf(more)).toEqual(ink)
    if (theme === 'dark') expect(ink).toEqual([218, 62, 68])
    expect(contrast(ink, seen.ground), 'red on its tint').toBeGreaterThan(3)
    for (const side of [seen.width, seen.height]) { expect(side).toBeGreaterThanOrEqual(17); expect(side).toBeLessThanOrEqual(19) }
    expect(seen.rises, 'the slash rises to the right').toBe(true)

    // Each glyph stands in the middle of its half, also where a browser's bar leaves the menu's half narrower than its arrow.
    const off = await p.locator('.user-audio button').evaluateAll((all) => all.map((b) => { const [o, i] = [b.getBoundingClientRect(), b.querySelector('svg')!.getBoundingClientRect()]; return [i.x + i.width / 2 - o.x - o.width / 2, i.y + i.height / 2 - o.y - o.height / 2].map((n) => Math.round(n * 10) / 10 || 0) }))
    expect(off).toEqual(off.map(() => [0, 0]))

    // The pointer lights the half it is on, no more. (Its tooltip's shadow falls on both.)
    await p.addStyleTag({ content: '.tip-layer { visibility: hidden }' })
    await mic.hover()
    await expect.poll(async () => apart((await pixels(p, pair)).at(edge - 1, y), left)).toBeGreaterThan(4)
    expect(apart((await pixels(p, pair)).at(edge + 1, y), right)).toBeLessThanOrEqual(1)
    await p.mouse.move(640, 300)

    const ears = p.locator('.user-audio-pair').last().locator('button').first(), round = glyph(await pixels(p, ears), await inkOf(ears))
    for (const side of [round.width, round.height]) { expect(side).toBeGreaterThanOrEqual(16); expect(side).toBeLessThanOrEqual(19) }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || !process.env['SPLIT_SHOTS'])('stills', async () => {
  const out = process.env['SPLIT_SHOTS']!
  fs.mkdirSync(out, { recursive: true })
  for (const theme of ['vocorum', 'dark', 'ash', 'onyx', 'light']) {
    const p = await open(theme)
    const still = async (name: string) => {
      await p.waitForTimeout(200)
      const b = (await p.locator('.user-audio').boundingBox())!
      const png = await p.screenshot({ clip: { x: b.x - 8, y: b.y - 6, width: b.width + 14, height: b.height + 12 } })
      await sharp(png).resize({ width: Math.round(b.width + 14) * 6, kernel: 'nearest' }).toFile(path.join(out, `${engine}-${theme}-${name}.png`))
    }
    await still('muted')
    await p.locator('.user-audio-pair button').first().hover()
    await still('hover')
    await p.locator('.user-audio-pair').last().locator('button').first().click()
    await p.mouse.move(640, 300)
    await still('deafened')
    for (const at of [0, 1]) await p.locator('.user-audio-pair').nth(at).locator('button').first().click()
    await p.mouse.move(640, 300)
    await still('on')
    await p.context().close()
  }
}, 120_000)
