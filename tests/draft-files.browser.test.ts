// The message box keeps each thread's draft as Discord does: the text and the files, pasted,
// dropped or picked, with their previews, alt text and spoiler marks. Leaving a thread and
// coming back finds them as they were, an upload carries on in a thread not shown, a reload
// brings every draft back, and sending clears only that thread's draft.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { test, expect } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')).toString('base64')

// A screenshot pasted from the clipboard, as the browser hands it to the page.
const paste = (p: Page, name: string) =>
  p.locator('.composer textarea').evaluate((el, [b64, name]) => {
    const bytes = Uint8Array.from(atob(b64!), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], name!, { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [icon, name])

// What the box shows: its text, and each file's name, preview, alt text and state.
const draft = (p: Page) =>
  p.evaluate(async () => {
    const tiles = [...document.querySelectorAll<HTMLElement>('.composer-box .upload-tile')]
    const files = []
    for (const tile of tiles) {
      const img = tile.querySelector('img')
      if (img && !img.complete) await new Promise((done) => img.addEventListener('load', done, { once: true }))
      files.push({
        name: tile.getAttribute('aria-label'),
        preview: img ? (img.src.startsWith('blob:') && img.naturalWidth > 0 ? 'shown' : 'broken') : 'none',
        alt: img?.alt ?? null,
        busy: tile.classList.contains('busy'),
        failed: tile.classList.contains('failed'),
      })
    }
    return { text: document.querySelector<HTMLTextAreaElement>('.composer textarea')?.value, files }
  })

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('each thread keeps its text and files across switching threads and a reload, and sending clears only its own', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), browser = await chromium.launch({ executablePath: chrome })
  try {
    const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general')
    const thread = async (name: string) => {
      const starter = (await owner.json(`/client/channels/${general.id}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
      return (await owner.json(`/client/channels/${general.id}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
    }
    const a = await thread('Alpha'), b = await thread('Beta')

    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const k = owner.cookie!.indexOf('='); await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await c.newPage(); await visit(p, `${owner.origin}/#/c/${a}`)
    const go = async (id: string, name: string) => {
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, id)
      await p.getByPlaceholder(`Message "${name}"`).waitFor()
    }
    const box = p.locator('.composer textarea')
    const tiles = p.locator('.composer-box .upload-tile')
    await p.getByPlaceholder('Message "Alpha"').waitFor()

    // Thread A: some text, a pasted screenshot with alt text, and a picked file marked as a spoiler.
    const byteWrites = () => p.evaluate(() => (window as Window & { bytes?: number }).bytes)
    await p.evaluate(() => {
      const stats = Object.assign(window, { bytes: 0 })
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        if (value instanceof Blob) stats.bytes += value.size
        else if (Array.isArray(value?.files)) for (const file of value.files) stats.bytes += file.blob?.size ?? 0
        return put.call(this, value, key)
      }
    })
    await box.fill('the dialog from earlier')
    await paste(p, 'screenshot.png')
    await p.locator('.composer input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('steps to reproduce\n') })
    await expect.poll(() => p.locator('.composer-box .upload-tile:not(.busy)').count()).toBe(2)
    await expect.poll(byteWrites).toBeGreaterThan(0)
    const originalBytes = await byteWrites()
    await tiles.nth(0).getByRole('button', { name: 'Modify Attachment' }).click()
    await p.getByPlaceholder('Add a description').fill('the error dialog')
    await p.getByRole('button', { name: 'Save', exact: true }).click()
    await tiles.nth(1).getByRole('button', { name: 'Spoiler Attachment' }).click()
    await expect.poll(() => p.locator('.composer-box .upload-tile:not(.busy)').count()).toBe(2)
    const inA = { text: 'the dialog from earlier', files: [
      { name: 'screenshot.png', preview: 'shown', alt: 'the error dialog', busy: false, failed: false },
      { name: 'SPOILER_notes.txt', preview: 'none', alt: null, busy: false, failed: false },
    ] }
    expect(await draft(p)).toEqual(inA)
    expect(await byteWrites()).toBe(originalBytes)

    // Thread B: its own text and a file whose upload is still going when he leaves.
    await go(b, 'Beta')
    expect(await draft(p)).toEqual({ text: '', files: [] })
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    await p.route('**/client/uploads', async (route) => { await held; await route.continue() })
    await box.fill('another one')
    await paste(p, 'second.png')
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(1)

    await go(a, 'Alpha')
    expect(await draft(p)).toEqual(inA)
    await go(b, 'Beta')
    // Still uploading: the tile says so again; then it finishes here.
    expect(await draft(p)).toEqual({ text: 'another one', files: [{ name: 'second.png', preview: 'shown', alt: 'second.png', busy: true, failed: false }] })
    release()
    await expect.poll(() => p.locator('.composer-box .upload-tile.busy').count()).toBe(0)
    await p.unroute('**/client/uploads')
    const inB = { text: 'another one', files: [{ name: 'second.png', preview: 'shown', alt: 'second.png', busy: false, failed: false }] }
    expect(await draft(p)).toEqual(inB)

    // A reload brings both drafts back, files and all, without uploading them again.
    const uploads: string[] = []
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/client/uploads')) uploads.push(r.url()) })
    await p.reload()
    await p.getByPlaceholder('Message "Beta"').waitFor()
    await expect.poll(() => tiles.count()).toBe(1)
    expect(await draft(p)).toEqual(inB)
    await go(a, 'Alpha')
    await expect.poll(() => tiles.count()).toBe(2)
    expect(await draft(p)).toEqual(inA)
    expect(uploads).toEqual([])

    // Sending A clears A's draft, here and after a reload; B's stays as it was.
    await box.press('Enter')
    await expect.poll(() => tiles.count()).toBe(0)
    expect(await draft(p)).toEqual({ text: '', files: [] })
    // The box clears at once (the outbox has it); the hub has it a moment later.
    await expect.poll(async () => ((await owner.json(`/client/channels/${a}/messages?limit=5`)) as { messages: Array<{ content: string }> }).messages.some((m) => m.content === 'the dialog from earlier')).toBe(true)
    const { messages: sent } = (await owner.json(`/client/channels/${a}/messages?limit=5`)) as { messages: Array<{ content: string; attachments: Array<{ filename: string; description?: string }> }> }
    const mine = sent.find((m) => m.content === 'the dialog from earlier')!
    expect(mine.attachments.map((x) => [x.filename, x.description])).toEqual([['screenshot.png', 'the error dialog'], ['SPOILER_notes.txt', undefined]])
    await go(b, 'Beta')
    expect(await draft(p)).toEqual(inB)
    await p.reload()
    await p.getByPlaceholder('Message "Beta"').waitFor()
    await expect.poll(() => tiles.count()).toBe(1)
    expect(await draft(p)).toEqual(inB)
    await go(a, 'Alpha')
    await p.waitForTimeout(300)
    expect(await draft(p)).toEqual({ text: '', files: [] })
  } finally { await browser.close(); await t.cleanup() }
}, 90_000)

// A file dragged in from the desktop, as the browser hands it to whatever is under the pointer.
const drag = (p: Page, selector: string, type: string, name = 'drop.png', files = true) =>
  p.locator(selector).first().evaluate((el, [type, b64, name, files]) => {
    const data = new DataTransfer()
    if (files) data.items.add(new File([Uint8Array.from(atob(b64 as string), (c) => c.charCodeAt(0))], name as string, { type: 'image/png' }))
    else data.setData('text/plain', 'some words')
    const e = new DragEvent(type as string, { dataTransfer: data, bubbles: true, cancelable: true, relatedTarget: type === 'dragleave' ? null : el })
    el.dispatchEvent(e)
    return e.defaultPrevented
  }, [type, icon, name, files] as const)

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('a file dropped anywhere in the window goes to the open chat\'s message box, under Discord\'s "Upload to" notice', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), browser = await chromium.launch({ executablePath: chrome })
  try {
    const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general')
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const k = owner.cookie!.indexOf('='); await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await c.newPage(); await visit(p, `${owner.origin}/#/c/${general.id}`)
    await p.getByPlaceholder('Message #general').waitFor()
    const tiles = () => p.locator('.composer-box .upload-tile').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')))
    const notice = p.locator('.drop-notice')

    // Over the messages: the notice names the chat, and the browser is told the drop is taken.
    expect(await drag(p, '.app > .chat .messages', 'dragenter')).toBe(true)
    expect(await drag(p, '.app > .chat .messages', 'dragover')).toBe(true)
    await notice.waitFor()
    expect(await notice.innerText()).toContain('Upload to #general')
    // It fades in, and is not there at once over the whole window.
    expect(await notice.evaluate((el) => { const s = getComputedStyle(el); return [s.animationName, s.animationDuration] })).toEqual(['fade', '0.12s'])
    expect(await drag(p, '.app > .chat .messages', 'drop', 'on-the-chat.png')).toBe(true)
    await notice.waitFor({ state: 'detached' })
    await expect.poll(tiles).toEqual(['on-the-chat.png'])

    // Over the channel list too: without this the browser leaves the app for the file.
    expect(await drag(p, '.sidebar', 'dragover')).toBe(true)
    await notice.waitFor()
    expect(await drag(p, '.sidebar', 'drop', 'on-the-list.png')).toBe(true)
    await expect.poll(tiles).toEqual(['on-the-chat.png', 'on-the-list.png'])

    // On the box itself: once, not twice.
    await drag(p, '.composer', 'dragover')
    await drag(p, '.composer', 'drop', 'on-the-box.png')
    await expect.poll(tiles).toEqual(['on-the-chat.png', 'on-the-list.png', 'on-the-box.png'])
    await notice.waitFor({ state: 'detached' })

    // Over a dialog, and over Settings: neither the notice nor the file goes to the chat behind it.
    for (const [keys, layer] of [['Control+k', '[role="dialog"]'], ['Control+,', '.settings-layer']] as const) {
      await p.keyboard.press(keys)
      await p.locator(layer).first().waitFor()
      expect(await drag(p, layer, 'dragover'), 'the browser must not leave the app for it').toBe(true)
      await p.waitForTimeout(100)
      expect(await notice.count()).toBe(0)
      await drag(p, layer, 'drop', 'behind.png')
      await p.keyboard.press('Escape')
      await p.locator(layer).first().waitFor({ state: 'detached' })
    }
    // A field that asks for a file keeps what is let go on it.
    await p.evaluate(() => { const field = document.body.appendChild(document.createElement('input')); field.type = 'file'; field.id = 'asks' })
    expect(await p.locator('#asks').evaluate((el) => { const w = globalThis as any, d = new w.DataTransfer(); d.items.add(new w.File(['x'], 'x.txt')); const box = document.querySelector('.app')!.appendChild(document.createElement('div')); box.setAttribute('role', 'dialog'); box.append(el); const e = new w.DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d }); el.dispatchEvent(e); box.remove(); return e.defaultPrevented })).toBe(false)
    expect((await tiles()).length).toBe(3)

    // Dragged out of the window again: the notice goes. Dragged words are not files: left alone.
    await drag(p, '.app > .chat .messages', 'dragover')
    await notice.waitFor()
    await drag(p, 'body', 'dragleave')
    await notice.waitFor({ state: 'detached' })
    expect(await drag(p, '.app > .chat .messages', 'dragover', '', false)).toBe(false)
    expect(await notice.count()).toBe(0)
    expect((await tiles()).length).toBe(3)
  } finally { await browser.close(); await t.cleanup() }
}, 60_000)

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('the + menu offers "Upload your message as a file" once there are words in the box, as on Discord: the draft becomes message.txt in the box', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), browser = await chromium.launch({ executablePath: chrome })
  try {
    const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general')
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const k = owner.cookie!.indexOf('='); await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await c.newPage(); await visit(p, `${owner.origin}/#/c/${general.id}`)
    const box = p.getByPlaceholder('Message #general')
    await box.waitFor()
    const items = async () => { await p.locator('.composer .attach').click(); const all = await p.getByRole('menu').getByRole('menuitem').allInnerTexts(); return all }
    // An empty box: the menu as it was.
    expect(await items()).not.toContain('Upload Your Message as a File')
    await p.keyboard.press('Escape')
    // With words: second, under Upload a file, as Discord's.
    const words = 'A long answer that reads better as a file.\nSecond line.'
    await box.fill(words)
    expect((await items()).slice(0, 2)).toEqual(['Upload a File', 'Upload Your Message as a File'])
    await p.getByRole('menuitem', { name: 'Upload your message as a file' }).click()
    // The words leave the box and stand in it as message.txt, ready to send or remove.
    const tiles = p.locator('.composer-box .upload-tile')
    await expect.poll(() => tiles.evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')))).toEqual(['message.txt'])
    expect(await box.inputValue()).toBe('')
    // By mistake: they are words in the box again.
    await p.locator('.snackbar', { hasText: 'Your message is a file now' }).getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => box.inputValue()).toBe(words)
    expect(await tiles.count()).toBe(0)
    await items()
    await p.getByRole('menuitem', { name: 'Upload your message as a file' }).click()
    await expect.poll(() => p.locator('.composer-box .upload-tile:not(.busy)').count()).toBe(1)
    await box.press('Enter')
    await expect.poll(() => tiles.count()).toBe(0)
    // What was sent is a file holding exactly the words.
    const findPost = async () => ((await owner.json(`/client/channels/${general.id}/messages`)).messages as Array<{ content: string; attachments: Array<{ filename: string; url: string; content_type?: string }> }>).find((m) => m.attachments?.[0]?.filename === 'message.txt')
    await expect.poll(findPost).toBeDefined()
    const sent = (await findPost())!
    expect([sent.content, sent.attachments.map((a) => a.filename)]).toEqual(['', ['message.txt']])
    expect(await p.evaluate((url) => fetch(url).then((r) => r.text()), sent.attachments[0]!.url)).toBe(words)
  } finally { await browser.close(); await t.cleanup() }
}, 60_000)
