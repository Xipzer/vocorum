// A picture's box is its final size before the picture arrives, as on Discord: the attachment's width and
// height set the placeholder's shape, alone and in every mosaic, so nothing above it moves when it loads.
// Each scene is the newest message of its own thread under a line of text; the pictures' requests are held
// while the boxes are measured, then let through. Desktop, and a phone as a browser and as the app.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { AttachmentBuilder } from 'discord.js'
import sharp from 'sharp'
import { behaviour, MODES, startFold, type AppMode, type Fold } from './fold-kit.ts'

let f: Fold
const scenes: Record<string, string> = {}
const SHAPES: Record<string, Array<[number, number]>> = {
  'lone portrait': [[390, 844]],
  'lone landscape': [[1600, 900]],
  'three portraits': [[390, 844], [390, 844], [390, 844]],
  'three landscapes': [[1600, 900], [1600, 900], [1600, 900]],
  'a portrait pair': [[390, 844], [390, 844]],
  'five mixed': [[390, 844], [1600, 900], [390, 844], [1600, 900], [600, 600]],
}

const picture = (w: number, h: number, i: number) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 40 + i * 30, g: 110, b: 170 } } }).png().toBuffer()

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const [name, shapes] of Object.entries(SHAPES)) {
    const thread = await f.demo.kimaki.threads.create({ name: `Pictures: ${name}` })
    await thread.send('The line above the pictures')
    await thread.send({ content: name, files: await Promise.all(shapes.map(async ([w, h], i) => new AttachmentBuilder(await picture(w, h, i), { name: `shot-${i}.png` }))) })
    scenes[name] = thread.id
  }
}, 240_000)
afterAll(async () => { if (behaviour) await f.stop() })

const frames = (p: Page, n: number) => p.evaluate((n) => new Promise<void>((done) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)

// The newest message's picture boxes and where the line above it is drawn.
const measure = (p: Page) => p.evaluate(() => {
  const rows = [...document.querySelectorAll('.app > .chat .chat-history .message')]
  const last = rows[rows.length - 1]!
  const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 } }
  return { cells: [...last.querySelectorAll('.media-cell')].map(box), above: box(rows[rows.length - 2]!), message: box(last) }
})

// FILM_STILLS=<folder>: the phone's view while the pictures are held and once they have loaded, in each theme.
const stills = process.env['FILM_STILLS']

async function open(size: 'desktop' | 'phone', mode: AppMode, scene: string, theme = '') {
  const p = size === 'desktop' ? await f.page('desktop', theme ? { theme } : {}) : await f.page('phone', theme ? { theme } : {}, { touch: true, ...mode })
  const still = async (stage: string) => { if (stills) await p.screenshot({ path: `${stills}/x131-${scene.replace(/ /g, '-')}-${theme || 'vocorum'}-${stage}.png` }) }
  const held: Route[] = []
  let hold = true
  await p.route('**/attachments/**', (r) => (hold ? held.push(r) : r.continue()))
  await f.go(p, `#/c/${scenes[scene]}`)
  const cells = SHAPES[scene]!.length
  await p.waitForFunction((n) => {
    const rows = document.querySelectorAll('.app > .chat .chat-history .message')
    return rows[rows.length - 1]?.querySelectorAll('.media-cell').length === n
  }, cells)
  // Every picture has asked for its file, and none has it.
  for (let i = 0; i < 50 && held.length < cells; i++) await p.waitForTimeout(50)
  expect(held.length, 'the pictures asked for their files').toBeGreaterThanOrEqual(cells)
  await frames(p, 10)
  const before = await measure(p)
  await still('held')
  hold = false
  for (const r of held.splice(0)) await r.continue().catch(() => {})
  await p.waitForFunction(() => [...document.querySelectorAll('.app > .chat .chat-history .message:last-of-type img')].every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0 && !(i as HTMLElement).hasAttribute('data-loading')))
  await frames(p, 10)
  const after = await measure(p)
  await still('loaded')
  await p.context().close()
  return { before, after }
}

const near = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h))

const windows: Array<[string, 'desktop' | 'phone', AppMode]> = [['desktop', 'desktop', {}], ...MODES.map(([name, mode]) => [`phone as ${name}`, 'phone', mode] as [string, 'phone', AppMode])]

for (const [name, size, mode] of windows)
  test.skipIf(!behaviour).each(Object.keys(SHAPES))(`${name}: %s keeps its box and everything above when the pictures load`, async (scene) => {
    const { before, after } = await open(size, mode, scene)
    expect(before.cells.length).toBe(SHAPES[scene]!.length)
    for (const [i, cell] of before.cells.entries()) {
      expect(cell.w, `cell ${i} has a width before load`).toBeGreaterThan(20)
      expect(near(cell, after.cells[i]!), `cell ${i}: ${JSON.stringify(cell)} before, ${JSON.stringify(after.cells[i])} after`).toBeLessThanOrEqual(1)
    }
    expect(near(before.above, after.above), `the line above: ${JSON.stringify(before.above)} before, ${JSON.stringify(after.above)} after`).toBeLessThanOrEqual(1)
    expect(near(before.message, after.message)).toBeLessThanOrEqual(1)
  }, 60_000)

// Discord's mosaic of three: the first picture fills the left two thirds as tall as the two stacked squares,
// cropped to that shape, whatever its own shape.
test.skipIf(!behaviour)('three portraits: the first cell is as tall as the stack beside it, not as tall as its picture', async () => {
  const { after } = await open('phone', { ios: true }, 'three portraits', 'dark')
  if (stills) await open('phone', { ios: true }, 'three portraits')
  const [big, top, bottom] = after.cells
  expect(Math.abs(big!.h - (bottom!.y + bottom!.h - top!.y))).toBeLessThanOrEqual(1)
  expect(Math.abs(top!.w - top!.h)).toBeLessThanOrEqual(1)
}, 60_000)
