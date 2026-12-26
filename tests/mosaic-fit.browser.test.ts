import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const pairs = process.env['MOSAIC_PAIRS']
const shapes = [
  [[1680, 420], [420, 1680]],
  [[800, 600], [3840, 2160]],
  [[96, 64], [640, 640]],
] as const
// A distinct mark at the middle of each edge. Check painted pixels, not
// just the containing element: a cropped picture still has the right box.
const marks = [[245, 36, 48], [35, 230, 48], [28, 64, 240], [255, 212, 24]] as const
async function picture(width: number, height: number) {
  const rects = ['x="0" y="30" width="12" height="40"', 'x="88" y="30" width="12" height="40"',
    'x="30" y="0" width="40" height="12"', 'x="30" y="88" width="40" height="12"']
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 100 100" preserveAspectRatio="none">
    <rect width="100" height="100" fill="#dae0e6"/><path d="M25 25h50M25 50h50M25 75h50" stroke="#536572" stroke-width="3"/>
    ${rects.map((rect, i) => `<rect ${rect} fill="rgb(${marks[i]!.join(',')})"/>`).join('')}</svg>`)).png().toBuffer()
}
async function edges(png: Buffer) {
  const rgb = await sharp(png).removeAlpha().raw().toBuffer()
  return marks.map(mark => {
    let pixels = 0
    for (let i = 0; i < rgb.length; i += 3) {
      if (Math.abs(rgb[i]! - mark[0]) < 42 && Math.abs(rgb[i+1]! - mark[1]) < 42 && Math.abs(rgb[i+2]! - mark[2]) < 42) pixels++
    }
    return pixels > 4
  })
}

let f: Fold
const scenes: { id: string; originals: Buffer[] }[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const pair of shapes) {
    const thread = await f.demo.kimaki.threads.create({ name: `Preview ${scenes.length}` })
    const originals = await Promise.all(pair.map(([w, h]) => picture(w, h)))
    await thread.send({ content: 'Keep every edge', files: originals.map((attachment, i) => ({ attachment, name: `page-${i}.png` })) })
    scenes.push({ id: thread.id, originals })
  }
}, 75_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const size of ['desktop', 'phone'] as const) {
  for (const [index, pair] of shapes.entries()) test.skipIf(!behaviour)(`posted pair keeps all edges and opens the original ${index} ${size} ${theme}`, async () => {
    const phone = size === 'phone', scene = scenes[index]!
    const p = await f.page(size, { theme }, { touch: phone, ios: phone })
    const loaded = Promise.withResolvers<void>()
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await p.route('**/attachments/**', async r => { await loaded.promise; await r.continue().catch(() => {}) })
      await f.go(p, `#/c/${scene.id}`)
      if (index === 1 && engine === 'chromium') {
        const session = await p.context().newCDPSession(p)
        await session.send('Emulation.setDeviceMetricsOverride', { ...p.viewportSize()!, deviceScaleFactor: phone ? 3 : 2, mobile: phone })
      }
      const ratio = await p.evaluate(() => devicePixelRatio)
      if (index === 1 && engine === 'chromium') expect(ratio).toBe(phone ? 3 : 2)
      const strip = p.locator('.chat-history .mosaic-row.pair'), cells = strip.locator('.media-cell')
      await cells.last().waitFor()
      const boxes = () => cells.evaluateAll(els => els.map(el => [el.clientWidth, el.clientHeight]))
      const reserved = await boxes()
      loaded.resolve()
      const imgs = strip.locator('img')
      await expect.poll(() => imgs.evaluateAll(els => els.filter(el => (el as HTMLImageElement).naturalWidth > 0).length), { timeout: 4000 }).toBe(2)
      const bounds = await imgs.evaluateAll(els => els.map(el => [el.clientWidth, el.clientHeight]))
      await p.mouse.move(1, 1)
      const dest = pairs && path.join(pairs, `${index}-${size}-${theme}`)
      const snapshot = await strip.screenshot({ animations: 'disabled' })
      const painted = await Promise.all([0, 1].map(async i => edges(await cells.nth(i).screenshot({ animations: 'disabled' }))))
      const decoded = await boxes()
      if (dest) {
        fs.writeFileSync(`${dest}.png`, snapshot)
        fs.writeFileSync(`${dest}.json`, JSON.stringify({ pair, reserved, decoded, bounds, painted, ratio }))
      }
      expect(decoded).toEqual(reserved)
      expect.soft(painted).toEqual([[true, true, true, true], [true, true, true, true]])
      for (const [i, [width, height]] of pair.entries()) {
        const cell = cells.nth(i), open = cell.locator('.media-open'), src = await cell.getAttribute('data-picture')
        if (width === 96) expect((await cell.locator('img').boundingBox())!.width).toBeLessThanOrEqual(width)
        if (phone) await open.tap()
        else await open.click()
        const viewer = p.locator('.lightbox'), img = viewer.locator('.lightbox-stage img:not(.viewer-neighbour)').first()
        await expect.poll(() => img.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight])).toEqual([width, height])
        expect(await img.evaluate((el: HTMLImageElement, url) => el.currentSrc === new URL(url!, document.baseURI).href, src)).toBe(true)
        const original = await p.request.get(await img.evaluate((el: HTMLImageElement) => el.currentSrc))
        expect((await original.body()).equals(scene.originals[i]!)).toBe(true)
        if (phone) {
          const start = await img.evaluate(el => {
            const scale = /scale\(([^)]+)\)/.exec((el as HTMLElement).style.getPropertyValue('--tile-transform'))
            return scale ? [el.clientWidth * Number(scale[1]), el.clientHeight * Number(scale[1])] : []
          })
          expect.soft(start.length).toBe(2)
          expect.soft(start.every((n, axis) => n <= reserved[i]![axis]! + 1)).toBe(true)
        }
        await p.keyboard.press('Escape'); await viewer.waitFor({ state: 'detached' })
      }
      expect(await boxes()).toEqual(reserved)
    } finally { loaded.resolve(); await p.context().close() }
  }, 25_000)
}

const tall = (() => {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=180x320:rate=15', '-t', '1', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 30_000 })
  } catch { return null }
})()
// Not in WebKit: its Linux build here reads no WebM, so the film never has a shape.
test.skipIf(!behaviour || !tall || engine === 'webkit')('a tall film beside another keeps to its tile, its middle in the middle', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Tall films' })
  await thread.send({ files: [1, 2].map((i) => ({ attachment: tall!, name: `tall-${i}.webm` })) })
  const p = await f.page('phone', {}, { touch: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const films = p.locator('.chat-history .mosaic-row.pair video')
    // The still gives the film its shape before a second of it is read.
    await expect.poll(() => films.evaluateAll((els) => Promise.all(els.map(async (el) => {
      const still = new Image()
      still.src = (el as HTMLVideoElement).poster
      return still.decode().then(() => still.naturalHeight > still.naturalWidth, () => false)
    }))), { timeout: 15_000 }).toEqual([true, true])
    await p.waitForTimeout(300)
    expect(await films.evaluateAll((els) => els.map((el) => {
      const film = el.getBoundingClientRect(), tile = el.closest('.media-cell')!.getBoundingClientRect()
      return [film.width - tile.width, film.height - tile.height, film.top - tile.top].map(Math.round)
    }))).toEqual([[0, 0, 0], [0, 0, 0]])
  } finally { await p.context().close() }
}, 90_000)
