// Files in the message box on a phone, as Discord shows them on iPhone: a row of 60pt
// thumbnails on the chat above the box, each with a round remove mark over its corner, that
// scrolls sideways when there are many; a file with no picture is a tile with its name. The
// microphone gives way to Send as soon as there is a file or text. A tap on a thumbnail opens
// what the desktop tile's buttons do: description, name, spoiler, remove. An upload that fails
// says why where a finger can read it: the thumbnail is marked and retries on a tap, and the
// hub's reason is a line under the row. Desktop keeps its tiles inside the box, and the reason
// in a tooltip. Screenshots go to $HUB_SCREENSHOTS.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS']
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))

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

async function thread(name: string) {
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
  const id = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
  for (const line of ['First of three lines in the thread.', 'The second line.', 'The last line before the box.']) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: line } })
  return id
}
async function open(viewport: { width: number; height: number }, id: string, name: string) {
  const phone = viewport.width < 768
  const context = await browser.newContext({ viewport, deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByPlaceholder(new RegExp(`^Message "?${name}`)).waitFor()
  return page
}
const pick = (page: Page, files: Array<{ name: string; mimeType: string; buffer: Buffer }>) => page.locator('.composer > input[type=file]').setInputFiles(files)
const png = (name: string) => ({ name, mimeType: 'image/png', buffer: icon })
const rect = (page: Page, selector: string, nth = 0) => page.locator(selector).nth(nth).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom } })
const still = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(150); await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }) } }

for (const viewport of [{ width: 390, height: 844 }, { width: 402, height: 874 }]) {
  const at = `${viewport.width}x${viewport.height}`
  test.skipIf(!ready)(`a phone at ${at}: files are a row of thumbnails above the box, Send takes the microphone's place, and a tap opens a file's options`, async () => {
    const id = await thread(`Row ${viewport.width}`)
    const page = await open(viewport, id, `Row ${viewport.width}`)
    try {
      const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
      // Nothing typed and nothing attached: the microphone, no Send, no row.
      expect(await page.locator('.composer .mic').count()).toBe(1)
      expect(await page.locator('.composer .send').count()).toBe(0)
      expect(await page.locator('.upload-row').count()).toBe(0)
      await still(page, `attach-${at}-empty`)
      const empty = await rect(page, '.composer-box')

      await pick(page, [png('first.png'), png('second.png'), { name: 'steps to reproduce.txt', mimeType: 'text/plain', buffer: Buffer.from('one\ntwo\n') }])
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(3)
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.upload-row img')].every((i) => i.complete && i.naturalWidth > 0))
      await still(page, `attach-${at}-row`)

      // The desktop tiles are not drawn on a phone; the row is on the chat, not in the box.
      expect(await page.locator('.upload-tile').count()).toBe(0)
      expect(await page.locator('.composer-box .upload-thumb').count()).toBe(0)
      const [row, box, a, b, file] = [await rect(page, '.upload-row'), await rect(page, '.composer-box'), await rect(page, '.upload-thumb', 0), await rect(page, '.upload-thumb', 1), await rect(page, '.upload-thumb', 2)]
      // Discord's numbers: 60pt squares with 16pt corners, 8pt apart, the first 20pt from the
      // screen's edge, 11pt above the box; the box where it was, one line tall.
      // ...and the line above the box (empty here) sits between them: 11pt under the row, 24pt tall, on the box.
      expect([a.w, a.h, a.x, b.x - a.right, Math.round(box.y - a.bottom)]).toEqual([60, 60, 20, 8, 11 + 24])
      expect([box.x, box.w, box.h, box.bottom]).toEqual([16, viewport.width - 32, 58, empty.bottom])
      expect(await page.locator('.upload-thumb-open').first().evaluate((el) => [getComputedStyle(el).borderRadius, getComputedStyle(el.querySelector('img')!).objectFit])).toEqual(['16px', 'cover'])
      // It scrolls between the box's edges, where Discord's clips its thumbnails.
      expect([row.x, row.w]).toEqual([box.x, box.w])
      // A file with no picture: the same height, with its name.
      expect([file.h, file.x - b.right]).toEqual([60, 8])
      expect(file.w).toBeGreaterThan(100)
      expect(await page.locator('.upload-thumb.file .upload-thumb-name').innerText()).toBe('steps to reproduce.txt')
      // The remove mark: a 20pt disc, 6pt above the thumbnail's top and 2pt past its right edge.
      const mark = await rect(page, '.upload-thumb-remove')
      expect([mark.w, mark.h, a.y - mark.y, mark.right - a.right]).toEqual([20, 20, 6, 2])
      expect(await page.locator('.upload-thumb-remove').first().evaluate((el) => getComputedStyle(el).borderRadius)).toBe('50%')
      // The chat is still there above the row.
      const last = await rect(page, '.messages .message >> nth=-1')
      expect(last.bottom).toBeLessThanOrEqual(row.y + 24)
      expect(last.y).toBeGreaterThan(0)

      // Send is there with a file alone: Discord's 36pt square, 11pt inside the box's edge, in the accent.
      expect(await page.locator('.composer .mic').count()).toBe(0)
      const send = await rect(page, '.composer .send')
      expect([send.w, send.h, box.right - send.right, send.y - box.y, box.bottom - send.bottom]).toEqual([36, 36, 11, 11, 11])
      expect(await page.locator('.composer .send').evaluate((el) => {
        const probe = document.body.appendChild(document.createElement('i')); probe.style.background = 'var(--accent)'
        const accent = getComputedStyle(probe).backgroundColor; probe.remove()
        return [getComputedStyle(el).backgroundColor === accent, getComputedStyle(el).borderRadius]
      })).toEqual([true, '8px'])

      // A tap on a thumbnail: its options, as Discord's. The file's name, its picture large, then
      // Image Description (with a chevron) and Mark as spoiler (a checkbox), then Remove file as a
      // full-width red button.
      const options = page.locator('.sheet-layer.phone .sheet')
      await thumbs.nth(0).locator('.upload-thumb-open').tap()
      await options.waitFor()
      await options.locator('.sheet-preview img').evaluate((img: HTMLImageElement) => img.decode())
      expect(await options.locator('.sheet-title').innerText()).toBe('first.png')
      expect(await options.getByRole('menuitem').or(options.getByRole('menuitemcheckbox')).allInnerTexts().then((all) => all.map((s) => s.split('\n')[0]))).toEqual(['Image Description', 'Mark as spoiler', 'Edit Image', 'Remove file'])
      const look = await options.evaluate((sheet) => {
        const box = (s: string) => sheet.querySelector(s)!.getBoundingClientRect()
        const pic = box('.sheet-preview img'), rows = box('.sheet-group'), wide = box('.sheet-wide'), title = box('.sheet-title')
        const probe = document.body.appendChild(document.createElement('i')); probe.style.background = 'var(--danger)'
        const red = getComputedStyle(probe).backgroundColor; probe.remove()
        return {
          order: title.bottom <= pic.top && pic.bottom <= rows.top && rows.bottom <= wide.top,
          picture: pic.height >= 120,
          wide: [Math.round(wide.width) === Math.round(rows.width), wide.height >= 44, getComputedStyle(sheet.querySelector('.sheet-wide')!).backgroundColor === red],
          chevron: Boolean(sheet.querySelector('.sheet-item .sheet-more')),
          check: Boolean(sheet.querySelector('[role=menuitemcheckbox] .sheet-check')) && !sheet.querySelector('[role=menuitemcheckbox] .switch'),
        }
      })
      expect(look).toEqual({ order: true, picture: true, wide: [true, true, true], chevron: true, check: true })
      await still(page, `attach-${at}-options`)
      await options.getByRole('menuitem', { name: 'Image Description' }).tap()
      // The description takes focus; the name is there too.
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('placeholder'))).toBe('Add a description')
      await page.getByPlaceholder('Add a description').fill('the hub icon')
      // The field selects the name up to its extension as it takes focus: typed over once it has.
      await page.getByLabel('File name').focus()
      await page.getByLabel('File name').fill('renamed.png')
      await page.getByRole('button', { name: 'Save', exact: true }).tap()
      await expect.poll(() => thumbs.nth(0).locator('img').getAttribute('alt')).toBe('the hub icon')
      await expect.poll(() => thumbs.nth(0).getAttribute('aria-label')).toBe('renamed.png')
      // Spoiler, from the same sheet.
      await thumbs.nth(1).locator('.upload-thumb-open').tap()
      await options.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
      await expect.poll(() => thumbs.nth(1).getAttribute('aria-label')).toBe('SPOILER_second.png')
      expect(await thumbs.nth(1).evaluate((el) => el.classList.contains('spoilered'))).toBe(true)
      await thumbs.nth(1).locator('.upload-thumb-open').tap()
      expect(await options.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).getAttribute('aria-checked')).toBe('true')
      await options.getByRole('menuitem', { name: 'Remove file' }).tap()
      await expect.poll(() => thumbs.count()).toBe(2)
      // The round mark removes one outright.
      await page.getByRole('button', { name: 'Remove steps to reproduce.txt' }).tap()
      await expect.poll(() => thumbs.count()).toBe(1)

      // Many files: the row scrolls sideways, and the box stays where it was.
      await pick(page, Array.from({ length: 8 }, (_, i) => png(`shot-${i + 1}.png`)))
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(9)
      expect(await page.locator('.upload-row').evaluate((el) => [el.scrollWidth > el.clientWidth, getComputedStyle(el).overflowX, document.documentElement.scrollWidth <= innerWidth])).toEqual([true, 'auto', true])
      expect((await rect(page, '.composer-box')).y).toBe(box.y)
      await page.locator('.upload-row').evaluate((el) => el.scrollTo({ left: el.scrollWidth }))
      const end = await rect(page, '.upload-thumb', 8)
      expect(Math.round(viewport.width - end.right)).toBe(20)
      await still(page, `attach-${at}-many`)
      for (let i = 8; i >= 1; i--) await page.getByRole('button', { name: `Remove shot-${i}.png` }).tap()
      await expect.poll(() => thumbs.count()).toBe(1)

      // An upload that fails says why, without a hover: the thumbnail is marked and offers the
      // retry, and under the row is a line with the file's name and the hub's own reason.
      await page.route('**/client/uploads', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The hub has no room left for this file.' }) }))
      await pick(page, [png('big.png')])
      await expect.poll(() => page.locator('.upload-thumb.failed').count()).toBe(1)
      await page.unroute('**/client/uploads')
      // Refused, not unreached: a file that cannot reach the hub waits instead (outbox-files).
      await page.route('**/client/uploads', (route) => route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: 'This file is over the hub\'s size limit.' }) }))
      await pick(page, [png('lost.png')])
      await expect.poll(() => page.locator('.upload-thumb.failed').count()).toBe(2)
      await page.unroute('**/client/uploads')
      const reasons = page.locator('.footer > .upload-reasons')
      expect(await reasons.getAttribute('role')).toBe('alert')
      expect(await reasons.locator('li').allInnerTexts()).toEqual(['big.png: The hub has no room left for this file.', "lost.png: This file is over the hub's size limit."])
      const [rowNow, why, boxNow] = [await rect(page, '.upload-row'), await rect(page, '.upload-reasons'), await rect(page, '.composer-box')]
      expect(why.y).toBeGreaterThanOrEqual(rowNow.bottom - 11)
      expect(why.bottom).toBeLessThanOrEqual(boxNow.y)
      expect(boxNow.bottom).toBe(box.bottom)
      expect(await thumbs.nth(1).evaluate((el) => {
        const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--danger)'
        const danger = getComputedStyle(probe).color; probe.remove()
        return [getComputedStyle(el.querySelector('.upload-thumb-open')!).boxShadow.includes(danger), el.querySelector('.upload-thumb-mark svg') !== null, el.querySelector<HTMLElement>('.upload-thumb-mark')!.innerText]
      })).toEqual([true, true, 'Retry'])
      await still(page, `attach-${at}-failed`)
      // Remove, on the tile: the file goes and so does its line.
      await page.getByRole('button', { name: 'Remove big.png' }).tap()
      await expect.poll(() => reasons.locator('li').allInnerTexts()).toEqual(["lost.png: This file is over the hub's size limit."])
      // Retry, on the tile: it uploads, and nothing is left to say.
      await page.getByRole('button', { name: 'Retry uploading lost.png' }).tap()
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy):not(.failed)').count()).toBe(2)
      expect(await reasons.count()).toBe(0)

      // Sent with Send: both files go, the row goes, and the microphone is back.
      await page.locator('.composer .send').tap()
      await expect.poll(() => thumbs.count()).toBe(0)
      expect(await page.locator('.composer .mic').count()).toBe(1)
      // The box clears at once (the outbox has it); the hub has it a moment later.
      const sentFiles = async () => ((await owner.json(`/client/channels/${id}/messages?limit=5`)) as { messages: Array<{ attachments: Array<{ filename: string; description?: string }> }> }).messages.find((m) => m.attachments.length)?.attachments.map((x) => [x.filename, x.description])
      await expect.poll(sentFiles).toEqual([['renamed.png', 'the hub icon'], ['lost.png', undefined]])
      // Text alone brings Send too.
      await page.locator('.composer textarea').fill('and a line')
      expect(await page.locator('.composer .send').count()).toBe(1)
    } finally { await page.context().close() }
  }, 90_000)
}

test.skipIf(!ready)('a phone: the files are above the line that says what waits or works, and the line is on the box; the chat gives up only the row', async () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 402, height: 874 }]) {
    const id = await thread(`Order ${viewport.width}`)
    // Something on the line: a message scheduled in this thread.
    await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: id, content: 'later', at: Date.now() + 3_600_000 } })
    const page = await open(viewport, id, `Order ${viewport.width}`)
    try {
      const line = page.locator('.footer > .status-line')
      await line.getByText('1 scheduled message').waitFor()
      const lastLine = () => rect(page, '.messages .message >> nth=-1')
      const chatBefore = (await rect(page, '.messages')).h, endBefore = (await lastLine()).bottom
      const [lineBefore, boxBefore] = [await rect(page, '.footer > .status-line'), await rect(page, '.composer-box')]
      expect(Math.round(boxBefore.y - lineBefore.bottom)).toBe(0)
      await pick(page, [png('first.png'), png('second.png')])
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(2)
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.upload-row img')].every((i) => i.complete && i.naturalWidth > 0))
      await still(page, `order-${viewport.width}x${viewport.height}`)
      // Top to bottom: the thumbnails, the line, the box; the box has not moved.
      const [thumb, at, box] = [await rect(page, '.upload-thumb'), await rect(page, '.footer > .status-line'), await rect(page, '.composer-box')]
      expect(at.y).toBeGreaterThanOrEqual(thumb.bottom)
      expect(Math.round(box.y - at.bottom)).toBe(0)
      expect(Math.round(at.h)).toBe(Math.round(lineBefore.h))
      expect(box.bottom).toBe(boxBefore.bottom)
      expect(await line.getByText('1 scheduled message').isVisible()).toBe(true)
      // The chat's end moved up by the row's 77pt and no more: the room it kept for the line under
      // its last message is the line's place now, under the row.
      expect(Math.round(endBefore - (await lastLine()).bottom)).toBe(77)
      // The suggestions open above the row, the topmost of the three.
      await page.locator('.composer textarea').fill(':smi')
      const palette = page.locator('.composer-box > .palette')
      await palette.waitFor()
      expect((await rect(page, '.composer-box > .palette')).bottom).toBeLessThanOrEqual((await rect(page, '.upload-thumb')).y - 8)
      await page.locator('.composer textarea').fill('')
      // The files gone, the line is back on the box with its room in the chat.
      for (const name of ['first.png', 'second.png']) await page.getByRole('button', { name: `Remove ${name}` }).tap()
      await expect.poll(() => page.locator('.upload-row').count()).toBe(0)
      expect(Math.round((await rect(page, '.messages')).h)).toBe(Math.round(chatBefore))
      expect(Math.round((await rect(page, '.composer-box')).y - (await rect(page, '.footer > .status-line')).bottom)).toBe(0)
    } finally { await page.context().close() }
  }
}, 120_000)

test.skipIf(!ready)('desktop keeps its tiles inside the box, and a failed tile its reason on hover', async () => {
  const id = await thread('Desk')
  const page = await open({ width: 1440, height: 900 }, id, 'Desk')
  try {
    await pick(page, [png('first.png'), { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes\n') }])
    await expect.poll(() => page.locator('.composer-box .upload-tile:not(.busy)').count()).toBe(2)
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.upload-tile img')].every((i) => i.complete && i.naturalWidth > 0))
    expect(await page.locator('.upload-row, .upload-thumb, .upload-reasons').count()).toBe(0)
    const tile = await rect(page, '.upload-tile')
    expect([tile.w, tile.h]).toEqual([218, 218])
    expect(await page.locator('.upload-tile').first().getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Spoiler attachment', 'Modify attachment', 'Remove attachment'])
    await page.mouse.move(0, 0)
    if (shots) await page.locator('.footer').screenshot({ path: path.join(shots, 'attach-desktop-footer.png'), animations: 'disabled' })
    // A failed upload: "Upload failed" and Retry on the tile, the reason in its tooltip and for screen readers.
    await page.route('**/client/uploads', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The hub has no room left for this file.' }) }))
    await pick(page, [png('big.png')])
    const failed = page.locator('.upload-tile.failed .upload-error')
    await failed.waitFor()
    await page.unroute('**/client/uploads')
    expect(await failed.getAttribute('role')).toBe('alert')
    expect(await failed.locator('span').first().evaluate((el) => [el.textContent!.trim(), (el as HTMLElement).title, el.getAttribute('aria-label')])).toEqual(['Upload failed', 'The hub has no room left for this file.', 'Upload failed: The hub has no room left for this file.'])
    expect(await failed.locator('.upload-reason').isVisible()).toBe(false)
    await page.mouse.move(0, 0)
    if (shots) await page.locator('.footer').screenshot({ path: path.join(shots, 'attach-desktop-failed.png'), animations: 'disabled' })
    await failed.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => page.locator('.composer-box .upload-tile:not(.busy):not(.failed)').count()).toBe(3)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('a wide touch screen has no hover: the failed tile writes its reason out', async () => {
  const id = await thread('Slate')
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  try {
    await visit(page, `${owner.origin}/#/c/${id}`)
    await page.getByPlaceholder(/^Message "?Slate/).waitFor()
    await page.route('**/client/uploads', (route) => route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: 'This file is over the hub\'s size limit.' }) }))
    await pick(page, [png('lost.png')])
    const failed = page.locator('.composer-box .upload-tile.failed .upload-error')
    await failed.waitFor()
    await page.unroute('**/client/uploads')
    const reason = failed.locator('.upload-reason')
    expect(await reason.isVisible()).toBe(true)
    expect(await reason.innerText()).toBe("This file is over the hub's size limit.")
    // All of it inside the tile's preview, above Retry.
    const inside = await failed.evaluate((el) => {
      const [outer, text, retry] = [el.closest('.upload-preview')!.getBoundingClientRect(), el.querySelector('.upload-reason')!.getBoundingClientRect(), el.querySelector('button')!.getBoundingClientRect()]
      return text.left >= outer.left && text.right <= outer.right && text.top >= outer.top && text.bottom <= retry.top && retry.bottom <= outer.bottom
    })
    expect(inside).toBe(true)
    if (shots) await page.locator('.footer').screenshot({ path: path.join(shots, 'attach-touch-wide-failed.png'), animations: 'disabled' })
    await failed.getByRole('button', { name: 'Retry' }).tap()
    await expect.poll(() => page.locator('.composer-box .upload-tile:not(.busy):not(.failed)').count()).toBe(1)
  } finally { await context.close() }
}, 60_000)
