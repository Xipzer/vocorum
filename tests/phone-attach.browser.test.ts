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
import { LOGIN, pairedDevice, rewriteState, startTestHub, visit } from './helpers.ts'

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
async function open(viewport: { width: number; height: number }, id: string, name: string, theme?: string) {
  const phone = viewport.width < 768
  const context = await browser.newContext({ viewport, deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  // With no agent on the hub the chat ends in a note that says so, a line and then two: not what is measured here.
  await rewriteState(page, state => ({ ...state, agent: 'connected' }))
  if (theme) await page.addInitScript(value => {
    localStorage.setItem('theme', value)
    // Hold the view's settling check until the next sheet has begun opening.
    const timers = new Map<number, () => void>()
    const start = window.setTimeout.bind(window), cancel = window.clearTimeout.bind(window)
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms !== 450 || typeof fn !== 'function') return start(fn, ms, ...args)
      const id = start(() => {}, 60000)
      timers.set(id, () => fn(...args))
      return id
    }) as typeof window.setTimeout
    window.clearTimeout = id => { if (typeof id === 'number') timers.delete(id); cancel(id) }
    Object.assign(window, { settle: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(run => run()); return pending.length } })
  }, theme)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.getByRole('textbox', { name: new RegExp(`^Message "?${name}`) }).waitFor()
  return page
}
const pick = (page: Page, files: Array<{ name: string; mimeType: string; buffer: Buffer }>) => page.locator('.composer > input[type=file]').setInputFiles(files)
const png = (name: string) => ({ name, mimeType: 'image/png', buffer: icon })
const rect = (page: Page, selector: string, nth = 0) => page.locator(selector).nth(nth).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom } })
const still = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(150); await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }) } }

for (const theme of ['vocorum', 'dark']) for (const width of [390, 1280]) {
  for (const stage of ['upload', 'storage']) test.skipIf(!ready)(`a message taken back while its file goes up: the file can be changed and goes once ${theme} ${width} ${stage}`, async () => {
    const name = `Pending ${width} ${theme}`, id = await thread(name)
    const p = await open({ width, height: 844 }, id, name, theme)
    const phone = width < 768
    let resume!: () => void, finish!: () => void
    const upload = new Promise<void>(resolve => { resume = resolve })
    const answer = new Promise<void>(resolve => { finish = resolve })
    try {
      const posts: Array<{content: string; descriptions: Record<string,string>}> = [], bytes: Buffer[] = []
      await p.route('**/client/uploads', async route => {
        bytes.push(route.request().postDataBuffer()!)
        const response = await route.fetch()
        await upload
        await route.fulfill({ response })
      })
      await p.route('**/client/channels/*/messages', async route => {
        if (route.request().method() !== 'POST') return route.fallback()
        posts.push(route.request().postDataJSON())
        await answer
        await route.fallback()
      })
      const box = p.locator('.composer textarea')
      if (stage === 'storage') {
        await p.evaluate(() => {
          const put = IDBObjectStore.prototype.put
          IDBObjectStore.prototype.put = function (value, key) {
            if (this.name === 'files' && value?.key?.startsWith('send:')) {
              IDBObjectStore.prototype.put = put
              const tx = this.transaction, complete = tx.oncomplete!
              tx.oncomplete = e => { Object.assign(window, { finishWrite: () => complete.call(tx, e) }) }
            }
            return put.call(this, value, key)
          }
        })
      }
      await box.fill('first')
      await pick(p, [png('sample.png')])
      await expect.poll(() => bytes.length).toBe(1)
      const send = () => phone ? p.locator('.composer .send').tap() : box.press('Enter')
      await send()
      if (stage === 'storage') await p.waitForFunction(() => 'finishWrite' in window)
      await box.fill('still typing')
      await p.locator('.message.uploading').getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect.poll(() => box.inputValue()).toBe('first\nstill typing')
      await box.fill('still typing')
      if (phone) {
        await p.locator('.upload-thumb-open').tap()
        await p.getByRole('menuitem', { name: 'Image Description' }).tap()
      } else await p.getByRole('button', { name: 'Modify Attachment' }).click()
      await p.getByPlaceholder('Add a description').fill('new caption')
      await p.locator('.upload-editor').getByRole('button', { name: 'Save', exact: true }).click()
      if (stage === 'storage') await p.evaluate(() => (window as unknown as { finishWrite(): void }).finishWrite())
      resume()
      const tile = p.locator(phone ? '.upload-thumb' : '.upload-tile')
      await expect.poll(async () => posts.length || await tile.locator('img[alt="new caption"]').count()).toBe(1)
      await expect.poll(() => p.locator('.message:is(.uploading, .sending)').count()).toBe(0)
      expect(posts).toEqual([])
      expect(await box.inputValue()).toBe('still typing')
      expect(await tile.count()).toBe(1)
      await send()
      await expect.poll(() => posts.length).toBe(1)
      await box.fill('next draft')
      finish()
      await p.locator('.message:not(.sending) .markdown', { hasText: 'still typing' }).waitFor()
      expect(await box.inputValue()).toBe('next draft')
      expect(posts.map(x => [x.content, Object.values(x.descriptions)])).toEqual([['still typing', ['new caption']]])
      expect(bytes.length).toBe(1)
      expect(bytes[0]!.equals(icon)).toBe(true)
    } finally { resume(); finish(); await p.context().close() }
  })

  test.skipIf(!ready)(`attachment review survives a late view settle and upload ${theme} ${width}`, async () => {
    const name = `Review ${width} ${theme}`, id = await thread(name)
    const p = await open({ width, height: 844 }, id, name, theme)
    const phone = width < 768
    let resume!: () => void
    const held = new Promise<void>(resolve => { resume = resolve })
    try {
      const uploads: Buffer[] = [], posts: string[] = []
      await p.route('**/client/uploads', async route => {
        uploads.push(route.request().postDataBuffer()!)
        const response = await route.fetch()
        await held
        await route.fulfill({ response })
      })
      await p.route('**/client/channels/*/messages', route => {
        if (route.request().method() === 'POST') posts.push(route.request().postDataJSON().content)
        return route.fallback()
      })
      const box = p.locator('.composer textarea')
      await box.fill('kept message')
      await pick(p, [png('sample.png')])
      await expect.poll(() => uploads.length).toBe(1)
      const editor = p.locator('.upload-editor'), desc = p.getByPlaceholder('Add a description'), file = p.getByLabel('File name', { exact: true })
      const review = async () => {
        if (phone) {
          await p.locator('.upload-thumb-open').tap()
          await p.getByRole('menuitem', { name: 'Image Description' }).tap()
        } else await p.getByRole('button', { name: 'Modify Attachment' }).click()
        await editor.waitFor()
      }
      await review()
      const active = phone ? desc : file
      expect(await active.evaluate(el => document.activeElement === el)).toBe(true)
      // Freeze the incoming sheet on its first frame as the older route settles.
      const focus = await active.evaluate(el => {
        const card = el.closest<HTMLElement>('.upload-editor')!
        card.style.transform = 'translateY(100%)'
        const calls = (window as unknown as { settle: () => number }).settle()
        card.style.transform = ''
        return { calls, focused: document.activeElement === el }
      })
      expect(focus.calls).toBeGreaterThan(0)
      expect.soft(focus.focused).toBe(true)
      await desc.fill('committed description')
      await file.focus()
      await file.evaluate((el: HTMLInputElement) => el.setSelectionRange(1, 3))
      resume()
      await p.locator(phone ? '.upload-thumb:not(.busy)' : '.upload-tile:not(.busy)').waitFor({ state: 'attached' })
      expect(await file.evaluate((el: HTMLInputElement) => [document.activeElement === el, el.selectionStart, el.selectionEnd])).toEqual([true, 1, 3])
      await editor.getByRole('button', { name: 'Save', exact: true }).click()
      await editor.waitFor({ state: 'detached' })
      await review()
      expect(await desc.inputValue()).toBe('committed description')
      await desc.fill('cancelled')
      await file.fill('cancelled.png')
      await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
      await editor.waitFor({ state: 'detached' })
      await review()
      expect([await desc.inputValue(), await file.inputValue(), await box.inputValue()]).toEqual(['committed description', 'sample.png', 'kept message'])
      expect(uploads.length).toBe(1)
      expect(uploads[0]!.equals(icon)).toBe(true)
      expect(posts).toEqual([])
    } finally { resume(); await p.context().close() }
  })
}

for (const viewport of [{ width: 390, height: 844 }, { width: 402, height: 874 }]) {
  const at = `${viewport.width}x${viewport.height}`
  test.skipIf(!ready)(`a phone at ${at}: files are a row of thumbnails above the box, Send stands beside the microphone, and a tap opens a file's options`, async () => {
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
      // screen's edge, 12pt above the box (ours beside Discord's on an iPhone); the box where
      // it was, one line tall.
      expect([a.w, a.h, a.x, b.x - a.right, Math.round(box.y - a.bottom)]).toEqual([60, 60, 20, 8, 12])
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

      // Send is there with a file alone: Discord's 36pt square, 11pt inside the box's edge, in the go green.
      // The microphone is beside it (R249): he can say what the files are about.
      expect(await page.locator('.composer .mic').count()).toBe(1)
      const send = await rect(page, '.composer .send')
      expect([send.w, send.h, box.right - send.right, send.y - box.y, box.bottom - send.bottom]).toEqual([36, 36, 11, 11, 11])
      expect(await page.locator('.composer .send').evaluate((el) => {
        const probe = document.body.appendChild(document.createElement('i')); probe.style.background = 'var(--accent)'
        const green = getComputedStyle(probe).backgroundColor; probe.remove()
        return [getComputedStyle(el).backgroundColor === green, getComputedStyle(el).borderRadius]
      })).toEqual([true, '8px'])

      // A tap on a thumbnail: its picture without a filename heading, then
      // Image Description (with a chevron) and Mark as spoiler (a checkbox), then Remove file as a
      // full-width red button.
      const options = page.locator('.sheet-layer.phone .sheet')
      await thumbs.nth(0).locator('.upload-thumb-open').tap()
      await options.waitFor()
      await options.locator('.sheet-preview img').evaluate((img: HTMLImageElement) => img.decode())
      expect(await options.locator('.sheet-title').isVisible()).toBe(false)
      expect(await options.getByRole('menuitem').or(options.getByRole('menuitemcheckbox')).allInnerTexts().then((all) => all.map((s) => s.split('\n')[0]))).toEqual(['Image Description', 'Mark as Spoiler', 'Edit Image', 'Remove File'])
      const look = await options.evaluate((sheet) => {
        const box = (s: string) => sheet.querySelector(s)!.getBoundingClientRect()
        const pic = box('.sheet-preview img'), rows = box('.sheet-group'), wide = box('.sheet-wide'), title = box('.sheet-title')
        const probe = document.body.appendChild(document.createElement('i')); probe.style.background = 'var(--danger)'
        const red = getComputedStyle(probe).backgroundColor; probe.remove()
        return {
          order: title.bottom <= pic.top && pic.bottom <= rows.top && rows.bottom <= wide.top,
          picture: pic.height >= 120,
          wide: [Math.round(wide.width) === Math.round(rows.width), wide.height === 40, getComputedStyle(sheet.querySelector('.sheet-wide')!).backgroundColor === red],
          chevron: Boolean(sheet.querySelector('.sheet-item .sheet-more')),
          check: Boolean(sheet.querySelector('[role=menuitemcheckbox] .sheet-check')) && !sheet.querySelector('[role=menuitemcheckbox] .switch'),
        }
      })
      expect(look).toEqual({ order: true, picture: true, wide: [true, true, true], chevron: true, check: true })
      await still(page, `attach-${at}-options`)
      await options.getByRole('menuitem', { name: 'Image Description' }).tap()
      // The description takes focus; the name is there too.
      await page.getByRole('dialog', { name: 'Modify Attachment' }).waitFor()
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
        // Said by its mark and words, with no red line around the picture.
        return [!getComputedStyle(el.querySelector('.upload-thumb-open')!).boxShadow.includes(danger), el.querySelector('.upload-thumb-mark svg') !== null, el.querySelector<HTMLElement>('.upload-thumb-mark')!.innerText]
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

// Ours beside Discord's on an iPhone (a picture attached, nothing on the line): Discord's
// thumbnail is 12pt above the box, and the chat fades out over about 20pt above the strip, whole
// above that and gone at its edge; ours sat 35pt above (the empty line's 24pt under it) and the chat
// was cut. In each theme the chat's own text is read off the screen, a band at a time.
for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`a phone at 390, ${theme}: a picture's row is 12pt above the box, and the chat fades out above the strip instead of being cut`, async () => {
    const id = await thread(`Strip ${theme}`)
    for (let i = 0; i < 12; i++) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: `Line ${i}: ${'a bright run of words that fills the row from edge to edge '.repeat(3)}` } })
    const page = await open({ width: 390, height: 844 }, id, `Strip ${theme}`, theme)
    try {
      await pick(page, [png('first.png')])
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(1)
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.upload-row img')].every((i) => i.complete && i.naturalWidth > 0))
      await page.waitForTimeout(300)
      const [tile, box, mark] = [await rect(page, '.upload-thumb'), await rect(page, '.composer-box'), await rect(page, '.upload-thumb-remove')]
      expect([tile.w, tile.h, tile.x]).toEqual([60, 60, 20])
      expect.soft(Math.round(box.y - tile.bottom)).toBe(12)
      await still(page, `strip-390-${theme}`)
      // Scrolled back a little, the chat's text runs on under the strip. Read off the screen in 2pt
      // bands over the 56pt above the remove marks: the brightest pixel's distance from the ground.
      await page.locator('.messages').evaluate((el) => { el.scrollTop -= 140 })
      await page.waitForTimeout(300)
      const shot = await page.screenshot({ clip: { x: 0, y: mark.y - 56, width: 390, height: 56 }, scale: 'css', animations: 'disabled' })
      const { default: sharp } = await import('sharp')
      const { data, info } = await sharp(shot).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const ground = await page.evaluate(() => { const probe = document.body.appendChild(document.createElement('i')); probe.style.background = 'var(--backdrop, var(--bg-2))'; const c = getComputedStyle(probe).backgroundColor; probe.remove(); return c.match(/\d+/g)!.slice(0, 3).map(Number) })
      const bands = Array.from({ length: 28 }, (_, b) => {
        let most = 0
        for (let y = b * 2; y < b * 2 + 2; y++) for (let x = 40; x < info.width - 20; x++) {
          const k = (y * info.width + x) * 3
          most = Math.max(most, Math.abs(data[k]! - ground[0]!) + Math.abs(data[k + 1]! - ground[1]!) + Math.abs(data[k + 2]! - ground[2]!))
        }
        return most
      })
      // Whole text above, then a ramp of at least 8pt of text between a tenth and nine tenths of its
      // brightness, then the ground to the marks:
      // a cut goes from whole to nothing in a band or two.
      const top = Math.max(...bands)
      const whole = bands.findIndex((v) => v > 150)
      const gone = bands.findLastIndex((v) => v > 12) + 1
      expect(whole, `bands ${bands}`).toBeGreaterThanOrEqual(0)
      expect(gone, `bands ${bands}`).toBeLessThan(28)
      const dimmed = bands.slice(whole, gone).filter((v) => v > top * 0.1 && v < top * 0.9).length
      expect(dimmed, `bands ${bands}`).toBeGreaterThanOrEqual(4)
    } finally { await page.context().close() }
  }, 90_000)
}

// Discord's order, in place of our earlier one (162c26485, the line between the
// row and the box): the line that says what waits or works stays above the files' row, in the chat's
// fade, and the row is 12pt above the box.
test.skipIf(!ready)('a phone: the line that says what waits or works is above the files, in the fade; the row is 12pt above the box; the chat gives up only the row', async () => {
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
      // Top to bottom: the line, the thumbnails (their remove marks under the line), the box; the box has not moved.
      const [thumb, mark, at, box] = [await rect(page, '.upload-thumb'), await rect(page, '.upload-thumb-remove'), await rect(page, '.footer > .status-line'), await rect(page, '.composer-box')]
      expect(at.bottom).toBeLessThanOrEqual(mark.y + 0.5)
      expect(Math.round(box.y - thumb.bottom)).toBe(12)
      expect(Math.round(at.h)).toBe(Math.round(lineBefore.h))
      expect(box.bottom).toBe(boxBefore.bottom)
      expect(await line.getByText('1 scheduled message').isVisible()).toBe(true)
      // The line is in the fade: its ground is drawn, not cut off.
      expect(await line.evaluate((el) => getComputedStyle(el, '::before').content)).not.toBe('none')
      // The chat gives up the row's 78pt (6 for the marks, 60, 12) and no more: it keeps its room for the line.
      expect(Math.round(chatBefore - (await rect(page, '.messages')).h)).toBe(78)
      expect(Math.round(endBefore - (await lastLine()).bottom)).toBe(78)
      // The line ends on the marks: no chat between them.
      expect(Math.round(mark.y - at.bottom)).toBe(0)
      // The suggestions open above the row.
      await page.locator('.composer textarea').fill(':smi')
      const palette = page.locator('.composer-box > .palette')
      await palette.waitFor()
      expect((await rect(page, '.composer-box > .palette')).bottom).toBeLessThanOrEqual((await rect(page, '.upload-thumb')).y - 8)
      await page.locator('.composer textarea').fill('')
      // The files gone, the line is back on the box with its room in the chat.
      for (const name of ['first.png', 'second.png']) await page.getByRole('button', { name: `Remove ${name}` }).tap()
      await expect.poll(() => page.locator('.upload-row').count()).toBe(0)
      // What offers them back has gone too.
      await page.locator('.snackbar', { hasText: 'File removed' }).waitFor({ state: 'detached', timeout: 12_000 })
      expect(Math.round((await rect(page, '.messages')).h)).toBe(Math.round(chatBefore))
      expect(Math.round((await rect(page, '.composer-box')).y - (await rect(page, '.footer > .status-line')).bottom)).toBe(0)
    } finally { await page.context().close() }
  }
}, 120_000)

test.skipIf(!ready)('a phone: a file marked as a spoiler shows the mark in its icon\'s place, and its name stays clear', async () => {
  const id = await thread('Spoiler')
  const page = await open({ width: 390, height: 844 }, id, 'Spoiler')
  try {
    await pick(page, [{ name: 'the-notes-of-today.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') }])
    const thumb = page.locator('.upload-thumb.file:not(.busy)')
    await thumb.locator('.upload-thumb-open').tap()
    await page.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
    await page.keyboard.press('Escape')
    await page.locator('.sheet-layer').waitFor({ state: 'detached' })
    const mark = (await thumb.locator('.upload-thumb-mark svg').boundingBox())!, name = (await thumb.locator('.upload-thumb-name').boundingBox())!, icon = (await thumb.locator('.upload-thumb-open > svg').boundingBox())!
    expect(mark.x + mark.width).toBeLessThanOrEqual(name.x)
    expect(Math.abs(mark.x + mark.width / 2 - icon.x - icon.width / 2)).toBeLessThanOrEqual(1)
    if (shots) await page.locator('.footer').screenshot({ path: path.join(shots, 'attach-390-spoiler-file.png'), animations: 'disabled' })
  } finally { await page.context().close() }
})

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
    expect(await page.locator('.upload-tile').first().getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Preview first.png', 'Spoiler Attachment', 'Modify Attachment', 'Remove Attachment'])
    await page.mouse.move(0, 0)
    if (shots) await page.locator('.footer').screenshot({ path: path.join(shots, 'attach-desktop-footer.png'), animations: 'disabled' })
    // A failed upload: "Upload failed", why, and Retry, all on the tile and clear of its buttons.
    await page.route('**/client/uploads', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The hub has no room left for this file.' }) }))
    await pick(page, [png('big.png')])
    const failed = page.locator('.upload-tile.failed .upload-error')
    await failed.waitFor()
    await page.unroute('**/client/uploads')
    expect(await failed.getAttribute('role')).toBe('alert')
    expect(await failed.locator('span').first().evaluate((el) => [el.textContent!.trim(), (el as HTMLElement).title, el.getAttribute('aria-label')])).toEqual(['Upload failed', 'The hub has no room left for this file.', 'Upload failed: The hub has no room left for this file.'])
    expect(await failed.locator('.upload-reason').isVisible()).toBe(true)
    expect(await failed.locator('.upload-reason').innerText()).toBe('The hub has no room left for this file.')
    const [mark, retry, bar, whole] = [await failed.locator('svg').first().boundingBox(), await failed.getByRole('button').boundingBox(), await page.locator('.upload-tile.failed .upload-actions').boundingBox(), await page.locator('.upload-tile.failed').boundingBox()]
    expect(mark!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height)
    expect(retry!.y + retry!.height).toBeLessThan(whole!.y + whole!.height - 30)
    await page.mouse.move(0, 0)
    if (shots) await page.locator('.footer').screenshot({ path: path.join(shots, 'attach-desktop-failed.png'), animations: 'disabled' })
    await failed.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => page.locator('.composer-box .upload-tile:not(.busy):not(.failed)').count()).toBe(3)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('a wide touch screen (an iPad) is as Discord\'s there: a failed file is marked in the row above the box, its reason written under the row', async () => {
  const id = await thread('Slate')
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  try {
    await visit(page, `${owner.origin}/#/c/${id}`)
    await page.getByRole('textbox', { name: /^Message "?Slate/ }).waitFor()
    await page.route('**/client/uploads', (route) => route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: 'This file is over the hub\'s size limit.' }) }))
    await pick(page, [png('lost.png')])
    const failed = page.locator('.upload-row > .upload-thumb.failed')
    await failed.waitFor()
    await page.unroute('**/client/uploads')
    const reasons = page.locator('.footer > .upload-reasons')
    await reasons.waitFor()
    expect(await reasons.innerText()).toContain("This file is over the hub's size limit.")
    expect(await page.locator('.upload-tiles').count()).toBe(0)
    if (shots) await page.locator('.footer').screenshot({ path: path.join(shots, 'attach-touch-wide-failed.png'), animations: 'disabled' })
    await failed.locator('.upload-thumb-open').tap()
    await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy):not(.failed)').count()).toBe(1)
  } finally { await context.close() }
}, 60_000)
