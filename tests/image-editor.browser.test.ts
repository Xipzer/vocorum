// Edit Image: a picture attached to the message is cropped (freely or to a fixed shape), turned
// and drawn on, with undo, before it is sent; Done puts the new picture in the old one's place
// under the same name and uploads it, Cancel leaves it. On a phone from the file's sheet, on a
// desktop from Modify Attachment. The picture is read back pixel by pixel to check each change.
// Screenshots go to $HUB_SCREENSHOTS.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS']
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

// An 800 x 400 PNG: its left half red, its right half blue.
function halves() {
  const width = 800, height = 400
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) row.set(x < width / 2 ? [220, 30, 30] : [30, 60, 220], 1 + x * 3)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let general: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

async function open(viewport: { width: number; height: number }, name: string, touch = viewport.width < 768) {
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
  const id = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
  const phone = viewport.width < 768
  const context = await browser.newContext({ viewport, deviceScaleFactor: phone ? 3 : 1, isMobile: touch, hasTouch: touch, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByRole('textbox', { name: new RegExp(`^Message "?${name}`) }).waitFor()
  await page.locator('.composer > input[type=file]').setInputFiles({ name: 'halves.png', mimeType: 'image/png', buffer: halves() })
  return { page, id }
}
const editor = (page: Page) => page.getByRole('dialog', { name: 'Edit image' })
// The attached picture as it is now: its size and the colour at some points (fractions across and down).
const picture = (page: Page, selector: string, at: Array<[number, number]>) => page.locator(selector).evaluate(async (img: HTMLImageElement, at) => {
  await img.decode()
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  const ctx = c.getContext('2d')!; ctx.drawImage(img, 0, 0)
  const name = ([r, g, b]: number[]) => (r! > 180 && g! < 90 && b! < 90 ? 'red' : b! > 180 && r! < 90 && g! < 120 ? 'blue' : r! > 200 && g! < 100 && b! > 90 ? 'pink' : r! < 60 && g! > 170 && b! > 200 ? 'cyan' : `${r},${g},${b}`)
  return { size: [c.width, c.height], at: at.map(([x, y]) => name([...ctx.getImageData(Math.floor(x * (c.width - 1)), Math.floor(y * (c.height - 1)), 1, 1).data])) }
}, at)
// An element's box once it has stopped changing (the same over two frames).
async function settled(page: Page, selector: string) {
  let last = ''
  await expect.poll(async () => {
    const now = await page.locator(selector).evaluate((el) => new Promise<string>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(JSON.stringify(el.getBoundingClientRect()))))))
    const same = now === last
    last = now
    return same
  }).toBe(true)
}
// A finger or mouse dragged on an element, from a fraction of it to a point on the page (or to a
// fraction of it).
async function stroke(page: Page, selector: string, from: [number, number], to: [number, number], absolute = false) {
  const r = (await page.locator(selector).boundingBox())!
  const [x0, y0] = [r.x + r.width * from[0], r.y + r.height * from[1]]
  const [x1, y1] = absolute ? to : [r.x + r.width * to[0], r.y + r.height * to[1]]
  await page.locator(selector).dispatchEvent('pointerdown', { pointerId: 3, pointerType: 'mouse', isPrimary: true, clientX: x0, clientY: y0, buttons: 1, bubbles: true })
  for (let i = 1; i <= 8; i++) await page.locator(selector).dispatchEvent('pointermove', { pointerId: 3, pointerType: 'mouse', isPrimary: true, clientX: x0 + ((x1 - x0) * i) / 8, clientY: y0 + ((y1 - y0) * i) / 8, buttons: 1, bubbles: true })
  await page.locator(selector).dispatchEvent('pointerup', { pointerId: 3, pointerType: 'mouse', isPrimary: true, clientX: x1, clientY: y1, bubbles: true })
}

test.skipIf(!ready)('a phone: Edit Image in the file\'s sheet turns, crops to a shape, draws and undoes, and the new picture takes the old one\'s place', async () => {
  const { page, id } = await open({ width: 402, height: 874 }, 'Edit')
  try {
    const thumb = page.locator('.upload-row > .upload-thumb').first()
    await expect.poll(() => page.locator('.upload-thumb:not(.busy)').count()).toBe(1)
    const reopen = async () => {
      await thumb.locator('.upload-thumb-open').tap()
      const options = page.locator('.sheet-layer.phone .sheet')
      await options.waitFor()
      // As Discord's: Image Description, Mark as spoiler, Edit Image, then Remove file.
      expect(await options.getByRole('menuitem').or(options.getByRole('menuitemcheckbox')).allInnerTexts().then((all) => all.map((s) => s.split('\n')[0]))).toEqual(['Image Description', 'Mark as spoiler', 'Edit Image', 'Remove file'])
      await options.getByRole('menuitem', { name: 'Edit Image' }).tap()
      await editor(page).waitFor()
      await page.locator('.image-editor canvas').waitFor()
    }
    const done = async () => {
      const before = await thumb.locator('img').getAttribute('src')
      await editor(page).getByRole('button', { name: 'Done' }).tap()
      await editor(page).waitFor({ state: 'detached' })
      await expect.poll(() => thumb.locator('img').getAttribute('src')).not.toBe(before)
      await expect.poll(() => page.locator('.upload-thumb:not(.busy)').count()).toBe(1)
    }
    await reopen()
    // Full screen on a phone; nothing to save until something changes.
    expect(await page.locator('.image-editor').evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height])).toEqual([402, 874])
    expect(await editor(page).getByRole('button', { name: 'Done' }).isDisabled()).toBe(true)
    // A quarter turn: 800 x 400 becomes 400 x 800, the red half on top.
    await editor(page).getByRole('button', { name: 'Rotate' }).tap()
    await done()
    expect(await picture(page, '.upload-thumb img', [[0.5, 0.2], [0.5, 0.8]])).toEqual({ size: [400, 800], at: ['red', 'blue'] })
    expect(await thumb.getAttribute('aria-label')).toBe('halves.png')
    // Square: the middle of it, half red and half blue.
    await reopen()
    await editor(page).getByRole('radio', { name: 'Square' }).tap()
    await done()
    expect(await picture(page, '.upload-thumb img', [[0.5, 0.2], [0.5, 0.8]])).toEqual({ size: [400, 400], at: ['red', 'blue'] })
    // A free crop, by the bottom right corner dragged to the middle: the top left quarter.
    await reopen()
    const crop = (await page.locator('.image-editor-crop').boundingBox())!
    await stroke(page, '.image-editor-corner.se', [0.5, 0.5], [crop.x + crop.width / 2, crop.y + crop.height / 2], true)
    await done()
    const quarter = await picture(page, '.upload-thumb img', [[0.5, 0.5]])
    expect(quarter.size.map((v) => Math.abs(v - 200) <= 8)).toEqual([true, true])
    expect(quarter.at).toEqual(['red'])
    // Drawn on in pink across the middle; a line drawn and undone leaves nothing to save.
    await reopen()
    await editor(page).getByRole('button', { name: 'Draw' }).tap()
    await editor(page).getByRole('radio', { name: 'Pink' }).tap()
    await settled(page, '.image-editor canvas')
    await stroke(page, '.image-editor canvas', [0.1, 0.5], [0.9, 0.5])
    await editor(page).getByRole('button', { name: 'Undo' }).tap()
    expect(await editor(page).getByRole('button', { name: 'Done' }).isDisabled()).toBe(true)
    await stroke(page, '.image-editor canvas', [0.1, 0.5], [0.9, 0.5])
    // Undo, then Redo, brings the line back; the thick pen is there to pick.
    await editor(page).getByRole('button', { name: 'Undo' }).tap()
    await editor(page).getByRole('button', { name: 'Redo' }).tap()
    expect(await editor(page).getByRole('button', { name: 'Redo' }).isDisabled()).toBe(true)
    expect(await editor(page).getByRole('radiogroup', { name: 'Pen size' }).getByRole('radio').count()).toBe(3)
    if (shots) await page.screenshot({ path: path.join(shots, 'image-editor-phone.png') })
    await done()
    expect((await picture(page, '.upload-thumb img', [[0.5, 0.5], [0.5, 0.1]])).at).toEqual(['pink', 'red'])
    // A free crop by the top edge alone: the bottom half, full width.
    await reopen()
    const edge = (await page.locator('.image-editor-crop').boundingBox())!
    await stroke(page, '.image-editor-corner.n', [0.5, 0.5], [edge.x + edge.width / 2, edge.y + edge.height / 2], true)
    await done()
    const lower = await picture(page, '.upload-thumb img', [[0.5, 0.5]])
    expect(Math.abs(lower.size[0]! - 200) <= 8 && Math.abs(lower.size[1]! - 100) <= 8).toBe(true)
    // Cancel leaves it as it was.
    await reopen()
    await editor(page).getByRole('button', { name: 'Rotate' }).tap()
    const src = await thumb.locator('img').getAttribute('src')
    await editor(page).getByRole('button', { name: 'Cancel' }).tap()
    await editor(page).waitFor({ state: 'detached' })
    expect(await thumb.locator('img').getAttribute('src')).toBe(src)
    // Sent: the edited picture under its own name.
    await page.locator('.composer .send').tap()
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
    // The box clears at once (the outbox has it); the hub has it a moment later.
    await expect.poll(async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ attachments: Array<{ filename: string }> }> }).messages[0]!.attachments.map((a) => a.filename)).toEqual(['halves.png'])
  } finally { await page.context().close() }
}, 120_000)

test.skipIf(!ready)('a touch tablet (an iPad), as Discord\'s: the thumbnail above the box, and a tap opens the file\'s sheet, centred, with the same rows', async () => {
  const { page } = await open({ width: 1180, height: 820 }, 'Tablet', true)
  try {
    const thumb = page.locator('.upload-row > .upload-thumb').first()
    await expect.poll(() => page.locator('.upload-thumb:not(.busy)').count()).toBe(1)
    expect(await page.locator('.upload-tiles').count()).toBe(0)
    await thumb.locator('.upload-thumb-open').tap()
    const sheet = page.locator('.sheet-layer.phone.tablet .sheet')
    await sheet.waitFor()
    expect(await sheet.locator('.sheet-title').isVisible()).toBe(false)
    expect(await sheet.getByRole('menuitem').or(sheet.getByRole('menuitemcheckbox')).allInnerTexts().then((all) => all.map((s) => s.split('\n')[0]))).toEqual(['Image Description', 'Mark as spoiler', 'Edit Image', 'Remove file'])
    const box = (await sheet.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - 590)).toBeLessThanOrEqual(1)
    // Discord's iPad sheet card is 500pt wide either way up (ipad-press-sheet).
    expect(Math.round(box.width)).toBe(500)
    expect(Math.round(box.y + box.height)).toBe(820)
    if (shots) await page.screenshot({ path: path.join(shots, 'file-sheet-tablet.png') })
    await sheet.getByRole('menuitem', { name: 'Edit Image' }).tap()
    await editor(page).waitFor()
  } finally { await page.context().close() }
}, 90_000)

for (const theme of ['vocorum','dark']) for (const width of [390,1280]) test.skipIf(!ready)(`cancel during encoding, retry a failed save ${theme} ${width}`, async () => {
  const { page } = await open({width,height:844}, `Encode ${theme} ${width}`)
  try {
    const phone = width < 768, tile = page.locator(phone ? '.upload-thumb' : '.upload-tile')
    await page.evaluate(value => { document.documentElement.dataset['theme'] = value; localStorage.setItem('theme',value) },theme)
    await page.locator('.composer textarea').fill('draft to keep')
    const bytes = () => page.evaluate(() => new Promise<number[]>((resolve,reject) => {
      const db = indexedDB.open('vocorum-voice-drafts')
      db.onsuccess = () => {
        const read = db.result.transaction('bytes').objectStore('bytes').getAll()
        read.onsuccess = async () => resolve(read.result[0] ? [...new Uint8Array(await read.result[0].arrayBuffer())] : [])
        read.onerror = () => reject(read.error)
      }
    }))
    await expect.poll(async () => Buffer.from(await bytes()).equals(halves())).toBe(true)
    const before = await bytes()
    const edit = async () => {
      if (phone) {
        await tile.locator('.upload-thumb-open').tap()
        await page.getByRole('menuitem',{name:'Edit Image'}).tap()
      } else {
        await tile.getByRole('button',{name:'Modify Attachment'}).click()
        await page.getByRole('button',{name:'Edit image'}).click()
      }
      await editor(page).locator('canvas').waitFor()
      await editor(page).getByRole('button',{name:'Rotate'}).click()
    }
    await edit()
    const crop = editor(page).locator('.image-editor-crop')
    await settled(page,'.image-editor canvas')
    const size = await crop.boundingBox()
    await crop.locator('[data-corner="se"]').evaluate(el => {
      const r = el.getBoundingClientRect()
      const fire = (name:string, pointerId:number, delta:number) => el.dispatchEvent(new PointerEvent(name,{bubbles:true,pointerId,clientX:r.x + delta,clientY:r.y + delta}))
      fire('pointerdown',1,0)
      fire('pointermove',1,-30)
      fire('pointerdown',2,-50)
      fire('pointerup',2,-50)
      fire('pointercancel',1,-30)
    })
    await settled(page,'.image-editor canvas')
    expect(await crop.boundingBox()).toEqual(size)
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
        HTMLCanvasElement.prototype.toBlob = encode
        encode.call(this, blob => Object.assign(window,{finishSave: () => callback(blob)}), type, quality)
      }
    })
    await editor(page).getByText('Done',{exact:true}).click()
    await page.waitForFunction(() => 'finishSave' in window)
    expect(await editor(page).getByRole('button',{name:'Rotate'}).evaluate(el => !!el.closest('[inert]') || el.matches(':disabled'))).toBe(true)
    await editor(page).getByText('Cancel',{exact:true}).click()
    await editor(page).waitFor({state:'detached'})
    await edit()
    await page.evaluate(() => (window as unknown as {finishSave():void}).finishSave())
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(Buffer.from(await bytes()).equals(Buffer.from(before))).toBe(true)
    expect(await editor(page).count()).toBe(1)
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function(callback) { HTMLCanvasElement.prototype.toBlob = encode; callback(null) }
    })
    await editor(page).getByText('Done',{exact:true}).click()
    const alert = editor(page).getByRole('alert')
    expect(await alert.innerText()).toBe('Couldn’t save the picture.')
    const pill = editor(page).locator('.error-pill')
    const [note, dialog] = [(await pill.boundingBox())!, (await editor(page).boundingBox())!]
    expect(note.x - dialog.x).toBeGreaterThanOrEqual(16)
    expect(dialog.x + dialog.width - note.x - note.width).toBeGreaterThanOrEqual(16)
    if (shots) await page.screenshot({path:path.join(shots, `retry-${theme}-${width}.png`)})
    expect(Buffer.from(await bytes()).equals(Buffer.from(before))).toBe(true)
    await pill.getByRole('button',{name:'Retry',exact:true}).click()
    await editor(page).waitFor({state:'detached'})
    await expect.poll(() => tile.evaluate(el => el.classList.contains('busy'))).toBe(false)
    await expect.poll(async () => Buffer.from(await bytes()).equals(Buffer.from(before))).toBe(false)
    const replacement = Buffer.from(await bytes())
    expect(replacement.length).toBeGreaterThan(0)
    expect(replacement.equals(Buffer.from(before))).toBe(false)
    await page.reload()
    expect(Buffer.from(await bytes()).equals(replacement)).toBe(true)
    expect(await page.locator('.composer textarea').inputValue()).toBe('draft to keep')
  } finally { await page.context().close() }
})

test.skipIf(!ready)('a desktop: Edit image from Modify Attachment, the same editor in a dialog', async () => {
  const { page } = await open({ width: 1440, height: 900 }, 'Desk')
  try {
    await expect.poll(() => page.locator('.upload-tile:not(.busy)').count()).toBe(1)
    await page.locator('.upload-tile').getByRole('button', { name: 'Modify Attachment' }).click()
    if (shots) await page.screenshot({ path: path.join(shots, 'image-editor-modify.png') })
    await page.getByRole('button', { name: 'Edit image' }).click()
    await editor(page).waitFor()
    await page.locator('.image-editor canvas').waitFor()
    const box = (await page.locator('.image-editor').boundingBox())!
    expect([box.width, box.height]).toEqual([960, 720])
    await editor(page).getByRole('button', { name: 'Rotate' }).click()
    await editor(page).getByRole('button', { name: 'Draw' }).click()
    // The pen's colours take a row under the picture, which then fits the smaller stage: the
    // stroke goes on the picture as it is drawn once that has settled.
    await editor(page).getByRole('radio', { name: 'Pink' }).waitFor()
    await settled(page, '.image-editor canvas')
    await stroke(page, '.image-editor canvas', [0.2, 0.5], [0.8, 0.5])
    if (shots) await page.screenshot({ path: path.join(shots, 'image-editor-desktop.png') })
    const before = await page.locator('.upload-tile img').getAttribute('src')
    await editor(page).getByRole('button', { name: 'Done' }).click()
    await editor(page).waitFor({ state: 'detached' })
    await expect.poll(() => page.locator('.upload-tile img').getAttribute('src')).not.toBe(before)
    // Turned, the red half on top; the cyan line across the middle (in the blue half).
    expect((await picture(page, '.upload-tile img', [[0.5, 0.15], [0.5, 0.5], [0.5, 0.85]]))).toEqual({ size: [400, 800], at: ['red', 'cyan', 'blue'] })
    // Escape is Cancel.
    await page.locator('.upload-tile').getByRole('button', { name: 'Modify Attachment' }).click()
    await page.getByRole('button', { name: 'Edit image' }).click()
    await editor(page).waitFor()
    await page.keyboard.press('Escape')
    await editor(page).waitFor({ state: 'detached' })
  } finally { await page.context().close() }
}, 90_000)
