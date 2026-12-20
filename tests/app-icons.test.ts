// The app icon choices (scripts/app-icons.mjs): the files in the repository are what the script
// draws from the one mark, every tile is that mark in one colour on its ground, the same on both
// sides, and its ink stands out from its tile.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { expect, test } from 'vitest'
// @ts-expect-error a plain ES module without types
import { COLOURWAYS, INK_BOX, MARK, PAGE_PNGS, appIconFiles, tileBody } from '../scripts/app-icons.mjs'

const root = path.resolve(import.meta.dirname, '..')
const colourways = COLOURWAYS as Array<{ id: string; name: string; tile: string | string[]; ink: string; finish?: string }>
const body = tileBody as (c: (typeof colourways)[number], rx?: number, flat?: boolean) => string
const files = appIconFiles() as Record<string, string>

test('app icons: the tiles, the page’s own icon and the picker’s list are what the script draws (run node scripts/app-icons.mjs)', async () => {
  for (const [file, text] of Object.entries(files)) expect(fs.readFileSync(path.join(root, file), 'utf8'), file).toBe(text)
  // No tile is left over from a choice that was taken out.
  for (const dir of ['web/public/icons', 'web/public/icons/small']) expect(fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.svg')).sort(), dir).toEqual(colourways.map((c) => `${c.id}.svg`).sort())
  expect(JSON.parse(files['web/src/app-icons.json']!)).toEqual(colourways.map(({ id, name }) => ({ id, name })))
  for (const [size, file] of Object.entries(PAGE_PNGS as Record<string, string>)) {
    const meta = await sharp(path.join(root, file)).metadata()
    expect([file, meta.format, meta.width, meta.height]).toEqual([file, 'png', Number(size), Number(size)])
  }
})

test('app icons: every tile is the one mark in one colour on its ground', () => {
  const mark = (MARK as (ink: string) => string)('INK')
  for (const c of colourways) {
    const drawn = files[`web/public/icons/${c.id}.svg`]!.replace(/<defs>[\s\S]*?<\/defs>/, '')
    // The tile is square and has no corners of its own.
    expect(drawn, c.id).toContain('<rect width="48" height="48" fill=')
    // A flat choice, and a finished one's small cut: a ground and the mark, nothing else.
    const flat = c.finish ? body(c, 0, true) : drawn
    expect(flat.match(/<(rect|path|circle|g|image|text)\b/g), c.id).toEqual(['<rect', '<path'])
    expect(flat).toContain(mark.replace('INK', c.ink))
    // A finish shades the same mark, once, and adds no other shape to it.
    if (c.finish) {
      expect(drawn, c.id).toContain(mark.replace('INK', 'url(#i)'))
      expect(drawn.match(/<(circle|image|text)\b/g), c.id).toBeNull()
      expect(drawn.split(mark.replace(/ stroke="INK"[\s\S]*/, '')).length, c.id).toBe(2)
    }
  }
  // The page's own icon is the first choice with its corners cut.
  expect(files['web/public/icon.svg']).toContain(body(colourways[0]!, 10))
  // The tab's: the small cut, a flat choice's own tile, a finished one's flat colours.
  expect(files['web/public/favicon.svg']).toContain(body(colourways[0]!, 10, true))
  for (const c of colourways) expect(files[`web/public/icons/small/${c.id}.svg`], c.id).toBe(c.finish ? files[`web/public/icons/${c.id}.svg`]!.replace(body(c), body(c, 0, true)) : files[`web/public/icons/${c.id}.svg`])
  expect(colourways[0]!.id).toBe('blurple-satin')
})

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

test('app icons: the mark is the same on both sides, sits where INK_BOX says inside a maskable icon’s safe circle, and stands out from each tile', async () => {
  // The mark alone, white on black, large: its ink as a grid of on and off.
  const n = 960
  const alone = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="${n}" height="${n}"><rect width="48" height="48" fill="#000"/>${(MARK as (ink: string) => string)('#fff')}</svg>`
  const grey = await sharp(Buffer.from(alone)).greyscale().raw().toBuffer()
  const on = (x: number, y: number) => grey[y * n + x]! > 127
  let ink = 0
  let unlike = 0
  let far = 0
  const box = { x0: n, y0: n, x1: 0, y1: 0 }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!on(x, y)) continue
    ink++
    if (!on(n - 1 - x, y)) unlike++
    far = Math.max(far, Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2))
    box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x + 1); box.y1 = Math.max(box.y1, y + 1)
  }
  expect(ink).toBeGreaterThan(0)
  // Symmetrical: under one part in a hundred of the ink has no partner across the middle.
  expect(unlike / ink).toBeLessThan(0.01)
  // A maskable icon keeps a circle of 40% of its side from the centre.
  expect((far / n) * 48).toBeLessThanOrEqual(0.4 * 48)
  const u = n / 48
  const stated = INK_BOX as { x: number; y: number; width: number; height: number }
  for (const [got, want] of [[box.x0 / u, stated.x], [box.y0 / u, stated.y], [(box.x1 - box.x0) / u, stated.width], [(box.y1 - box.y0) / u, stated.height]] as const) expect(Math.abs(got - want), `ink box: ${got} for ${want}`).toBeLessThanOrEqual(0.2)
  // Ink against ground: 3 to 1 at least, the bar for a graphic.
  for (const c of colourways) {
    for (const ground of typeof c.tile === 'string' ? [c.tile] : c.tile) {
      const [dark, light] = [luminance(c.ink), luminance(ground)].sort((a, b) => a - b)
      expect((light! + 0.05) / (dark! + 0.05), `${c.id}: ${c.ink} on ${ground}`).toBeGreaterThanOrEqual(3)
    }
  }
})
