// The picture editor, as it is painted: it opens with the picture he had in front of him, and as it goes its tile has the new one.
// It opened empty until the file was read once more and decoded, and after Done the old picture stood in the tile again.
import { AttachmentBuilder } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { inSight, more, paced, paintedFrames, type Painted } from './painted-frames.ts'

const COLOURS = { desk: [200, 70, 60], laptop: [60, 160, 90], bare: [60, 100, 200] } as const, BAR = [210, 180, 60]
let f: Fold, chat: string, message: string, room: Buffer
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  // Its left half the desk's colour, its right half the laptop's, with a photo's grain, so the browser has something to decode.
  const width = 3000, height = 2000, raw = Buffer.alloc(width * height * 3)
  for (let n = 0, seed = 7; n < raw.length; n++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; raw[n] = COLOURS[Math.floor(n / 3) % width < width / 2 ? 'desk' : 'laptop'][n % 3]! + (seed % 13) - 6 }
  room = await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer()
  const thread = await f.demo.kimaki.threads.create({ name: 'The picture of the room' })
  chat = thread.id
  message = (await thread.send({ content: 'The room', files: [new AttachmentBuilder(room, { name: 'room.jpg' })] })).id
}, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

const editor = (p: Page) => p.getByRole('dialog', { name: 'Edit image' })
const box = async (of: Locator) => (await of.boundingBox())!
/** What is painted from `act` on, each once, in its order: in the middle of the editor while that is open, or in the upper right of a tile, beside its ring, once it is not. */
async function painted(p: Page, act: () => Promise<unknown>, tile?: Locator) {
  const film = await paintedFrames(p), places = async () => ({ head: await box(p.locator('.image-editor-head')), stage: await box(p.locator('.image-editor-stage')) })
  await more(film, 2)
  const before = tile && await places()
  await act()
  const { head, stage } = before ?? await places(), part = (of: typeof stage, x: number, y: number, by: number) => ({ x: of.x + of.width * x, y: of.y + of.height * y, width: of.width * by, height: of.height * by })
  const open = async (frame: Painted) => { const [from, to] = (await inSight(p, frame, head, { ...COLOURS, bar: BAR })).get('bar') ?? [0, 0]; return to - from > head.width * 0.8 }
  // On a busy computer a frame comes to hand a good while after it was painted.
  await vi.waitFor(async () => { if (await open(film.all.at(-1)!) === Boolean(tile)) throw new Error('not painted yet') }, { timeout: 15_000 })
  await Promise.all([more(film, 12), p.waitForTimeout(1200)])
  await film.stop()
  const small = tile && await box(tile)
  const all = (await Promise.all(film.all.map(async (frame) => {
    if (await open(frame) === Boolean(small)) return []
    return [...(await inSight(p, frame, small ? part(small, 0.63, 0.12, 0.12) : part(stage, 0.4, 0.4, 0.2), COLOURS)).keys()].join(' and ') || 'nothing'
  }))).flat()
  return all.filter((what, i) => what !== all[i - 1])
}
async function start(name: 'phone' | 'computer') {
  const touch = name === 'phone', p = await f.page(touch ? { width: 393, height: 852 } : { width: 1280, height: 800 }, { theme: 'dark' }, { touch, ios: touch, scale: 2 })
  await f.go(p, `#/c/${chat}`)
  // The editor's own bar tells in a frame whether it is open, and a tile's ground whether that has its picture, which is dimmed while it
  // goes up. The message he answers is tinted like that ground.
  await p.addStyleTag({ content: `.image-editor-head { background: rgb(${BAR}) } .upload-thumb-open, .upload-preview { background: rgb(${COLOURS.bare}) } :is(.upload-thumb, .upload-tile) img { opacity: 1 !important } .message.replying { background: none !important }` })
  return { p, tile: p.locator(touch ? '.upload-thumb' : '.upload-tile').locator('img'), press: (el: Locator) => (touch ? el.tap() : el.click()) }
}

for (const name of inTurn(['phone', 'computer'] as const, 1)) test.skipIf(!behaviour)(`${name}: a picture in the message box is in the editor from the first frame on, and the new one in its tile from the first after it`, async () => {
  const { p, tile, press } = await start(name)
  try {
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'room.jpg', mimeType: 'image/jpeg', buffer: room })
    await expect.poll(() => tile.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(3000)
    await press(name === 'phone' ? p.locator('.upload-thumb-open') : p.getByRole('button', { name: 'Modify Attachment' }))
    const edit = name === 'phone' ? p.getByRole('menuitem', { name: 'Edit Image' }) : p.getByRole('button', { name: 'Edit image' })
    await edit.waitFor()
    await p.waitForTimeout(500)
    await paced(p)
    expect(await painted(p, () => press(edit))).toEqual(['desk and laptop'])
    // Turned a quarter, what was on the left is above.
    await press(editor(p).getByRole('button', { name: 'Rotate' }))
    expect(await painted(p, () => press(editor(p).getByRole('button', { name: 'Done' })), tile)).toEqual(['desk'])
    expect(await tile.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([2000, 3000])
  } finally { await p.context().close() }
}, 90_000)

for (const name of inTurn(['computer', 'phone'] as const, 1)) test.skipIf(!behaviour)(`${name}: a picture of the chat is in the editor before its file has come, to be drawn on at once, and the new one is made of the file`, async () => {
  const { p, tile, press } = await start(name), { promise, resolve: free } = Promise.withResolvers<void>()
  try {
    await p.route(({ pathname, search }) => pathname.endsWith('/room.jpg') && !/width=/.test(search), async (r) => { await promise; await r.continue().catch(() => {}) })
    const shown = p.locator(`#m-${message} .media-cell img`)
    await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    // The app has made its own small copy of it by then (kept-previews.ts).
    await expect.poll(() => p.evaluate(() => (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).some((e) => e.initiatorType === 'fetch' && e.name.includes('width='))), { timeout: 15_000 }).toBe(true)
    const draw = p.getByRole('menuitem', { name: 'Draw and Send Back' }), stands = editor(p).locator('canvas')
    await shown.click({ button: 'right' })
    await draw.waitFor()
    await p.waitForTimeout(500)
    await paced(p)
    expect(await painted(p, () => press(draw))).toEqual(['desk and laptop'])
    const lies = await box(stands)
    await press(editor(p).getByRole('button', { name: 'Rotate' }))
    await press(editor(p).getByRole('button', { name: 'Done' }))
    await editor(p).locator('.waits[data-mark=waiting]').waitFor()
    // The new tile comes with its picture. The row makes room for it first, so the chat stands there before.
    const after = await painted(p, async () => { free(); await editor(p).waitFor({ state: 'detached' }) }, tile)
    expect([after.join(), after.at(-1)]).toEqual([expect.not.stringContaining('bare'), 'desk'])
    expect(await tile.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([2000, 3000])
    // The file itself lies as its small copy did, to the pixel.
    await shown.click({ button: 'right' })
    await press(draw)
    await stands.waitFor()
    await expect.poll(() => editor(p).locator('.image-editor-picture > img').count()).toBe(0)
    expect(await box(stands)).toEqual(lies)
  } finally { free(); await p.context().close() }
}, 90_000)
