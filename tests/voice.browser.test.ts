// Voice notes on a computer, with Chromium's made-up microphone: a click records, Enter sends, Esc cancels. Wherever a recording
// ends, the microphone, the recorder and the level meter are let go.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { LOGIN, inTurn, listedThread, visit } from './helpers.ts'
import { browser, demo, frames, hub, media, noteArrives, origin, pageWait, pair, playing, ready, released, shots, SLOW, timerAt, voiceHub, voiceNotes, watchMedia, watchTimer } from './voice-kit.ts'

voiceHub()

test.skipIf(!ready)('a rejected voice upload survives a reload and retries the original audio', async () => {
  const context = await browser.newContext({extraHTTPHeaders:{'tailscale-user-login':LOGIN},serviceWorkers:'block'})
  try {
    const p = await context.newPage(); await pair(p); await visit(p, `${origin}/#/c/${demo.website.id}`)
    await p.route('**/client/uploads/parts**', r => r.fulfill({status:400,body:'Bad multipart body'}))
    await p.getByRole('button',{name:'Record a voice message'}).click(); await p.locator('.recording-label').waitFor(); await timerAt(p, 1); await p.keyboard.press('Enter')
    // Refused: the note stays in the chat, failed, with the hub's reason, and is there again after a reload.
    const failed = p.locator('.message.unsent'); await failed.getByText('Message not sent').waitFor(); await p.reload()
    const local = failed.getByRole('button',{name:'Save audio'}); await local.waitFor()
    const download = p.waitForEvent('download'); await local.click()
    expect(fs.statSync((await (await download).path())!).size).toBeGreaterThan(1024)
    await p.unroute('**/client/uploads/parts**'); await failed.getByRole('button',{name:'Retry',exact:true}).click()
    await voiceNotes(p).last().waitFor(SLOW); await failed.waitFor({state:'detached'}); await p.reload(); await voiceNotes(p).last().waitFor(); expect(await failed.count()).toBe(0)
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('identical words stay typed or spoken on both paths; only local recordings play', async () => {
  const words = 'Meet beside the blue gate.'
  const rows: Array<{ id: string }> = []
  for (let i = 0; i < 6; i++) rows.push(await demo.website.send(words))
  const bytes = fs.readFileSync(path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/tests/fixtures/voice-hello.ogg'))
  const saved = await hub.attachments.save({ id: rows[1]!.id, filename: 'clip.ogg', contentType: 'audio/ogg', data: bytes, uploadedBy: 'fixture' })
  const u = new URL(saved.url), clip = { id: saved.id, filename: 'clip.ogg', size: bytes.length, url: u.pathname + u.search, content_type: 'audio/ogg' }
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', deviceScaleFactor: 2 })
  try {
    const p = await context.newPage(); await pair(p)
    await p.route(`**/client/channels/${demo.website.id}/messages?*`, async route => {
      const response = await route.fetch(), body = await response.json()
      for (const [i,r] of rows.entries()) {
        const m = body.messages.find((x: {id:string}) => x.id === r.id)
        Object.assign(m, { flags: i % 3 === 0 ? 0 : 8192, origin: i >= 3 ? 'discord' : undefined, voice_note: i === 4 ? { attachment_id: clip.id } : i === 5 ? {} : undefined, attachments: i % 3 === 1 ? [clip] : [] })
      }
      await route.fulfill({response,json:body})
    })
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    for (const width of [1280,390,320]) {
      await p.setViewportSize({width,height:800})
      for (const [i,r] of rows.entries()) {
        const row = p.locator(`#m-${r.id}`); await row.getByText(words,{exact:true}).waitFor()
        expect(await row.getByText('Voice note',{exact:true}).count()).toBe(i % 3 === 0 ? 0 : 1)
        // Without the note a mirrored one carries, the words were written beside it by who sent it.
        expect(await row.locator('.voice-transcript').count()).toBe(i % 3 === 0 || i === 1 ? 0 : 1)
        const play = row.getByRole('button',{name:'Play voice note'})
        expect(await row.locator('audio').count()).toBe(i % 3 === 1 ? 1 : 0)
        if (width === 1280 && i % 3 === 1) { await play.click(); await playing(row) }
      }
    }
  } finally { await context.close() }
})

test.skipIf(!ready)('a mirrored voice message plays its own local bytes after reload; identical typed text stays plain', async () => {
  const words = 'The pocket guide is ready.'
  const ids = Array.from({length: 4}, (_, i) => String(((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(8000 + i)))
  const [typed, spoken, silent, file] = ids as [string,string,string,string]
  const bytes = fs.readFileSync(path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/tests/fixtures/voice-hello.ogg'))
  const msg = { channel_id: demo.website.id, author: { id: '4005551234', username: 'reader' }, content: words }
  // All inputs and bytes are local; there is no CDN URL to fetch.
  await hub.mirror.message(null, { ...msg, id: typed })
  await hub.mirror.message(null, { ...msg, id: spoken, flags: 8192, attachments: [{ id: file, filename: 'field.ogg', content_type: 'audio/ogg', size: bytes.length }] }, { files: new Map([[file, bytes]]) })
  await hub.mirror.message(null, { ...msg, id: silent, flags: 8192 })
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  try {
    const p = await context.newPage(); await pair(p)
    // The app may still be choosing its landing page (Overview when a session waits) after pairing;
    // reload only once the channel is open, or the reload can bring that landing page back.
    const opened = () => p.locator('.chat-title', { hasText: 'website' }).waitFor()
    await visit(p, `${origin}/#/c/${msg.channel_id}`); await opened(); await p.reload(); await opened()
    for (const id of [typed, spoken, silent]) {
      const row = p.locator(`#m-${id}`); await row.getByText(words, { exact: true }).waitFor()
      expect(await row.locator('.voice-note-label').count()).toBe(id === typed ? 0 : 1)
      expect(await row.locator('audio').count()).toBe(id === spoken ? 1 : 0)
    }
    const row = p.locator(`#m-${spoken}`), url = new URL((await row.locator('audio').getAttribute('src'))!, origin)
    expect(url.origin).toBe(origin)
    expect(await (await context.request.get(url.href)).body()).toEqual(bytes)
    await row.getByRole('button', { name: 'Play voice note' }).click()
    await playing(row)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('desktop: click the mic, see the timer and level, Enter sends; Esc cancels', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia)
  const page = await context.newPage()
  await pair(page)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const before = await voiceNotes(page).count()
  // What a screen reader is told: one status element, there before any recording, whose text changes.
  const said = page.locator('.footer [role=status].rec-live')
  await said.waitFor({ state: 'attached' })
  expect(await said.textContent()).toBe('')
  const told = await said.elementHandle()
  const timer = await watchTimer(page, 'pointerdown')
  await page.getByRole('button', { name: 'Record a voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await expect.poll(() => said.textContent()).toBe('Recording a voice message. Enter sends it, Escape discards it.')
  await timerAt(page, 1)
  await pageWait(page, 500)
  // The timer counts real seconds on the page's clock.
  expect(await timer()).toBeGreaterThanOrEqual(1)
  await page.screenshot({ path: path.join(shots, 'voice-desktop-recording.png') })
  await page.keyboard.press('Enter')
  await noteArrives(page, before)
  expect(await voiceNotes(page).count()).toBe(before + 1)
  await expect.poll(() => said.textContent()).toBe('Voice message sent.')
  await released(page)
  await page.getByRole('button', { name: 'Play voice note' }).last().click()
  await playing(voiceNotes(page).last())
  await page.locator('.message', { hasText: 'Got it: your voice message' }).last().waitFor(SLOW)

  // Cancel: nothing is sent.
  await page.getByRole('button', { name: 'Record a voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await timerAt(page, 0)
  await page.keyboard.press('Escape')
  await page.locator('.recording-label').waitFor({ state: 'detached' })
  expect(await said.textContent()).toBe('Recording discarded.')
  expect(await told!.evaluate((el) => el.isConnected)).toBe(true)
  await released(page)
  expect((await media(page)).asked).toBe(2)
  // Long enough on the page's clock for a send to show, had there been one.
  await pageWait(page, 1500)
  await expect(voiceNotes(page).count()).resolves.toBe(before + 1)
  await context.close()
}, 120_000)

test.skipIf(!ready)('desktop: + opens a menu to upload, schedule or record; keys open, move and close it', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia)
  const page = await context.newPage()
  await pair(page)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const plus = page.getByRole('button', { name: 'Add to message' })
  const menu = page.getByRole('menu')
  await plus.focus()
  await page.keyboard.press('Enter')
  await expect(menu.getByRole('menuitem').allTextContents()).resolves.toEqual(['Upload a File', 'Schedule Message', 'Record Voice Message'])
  // Above the button, its left edge on the button's.
  const [b, m] = [(await plus.boundingBox())!, (await menu.boundingBox())!]
  expect(m.y + m.height).toBeLessThanOrEqual(b.y)
  expect(Math.round(m.x)).toBe(Math.round(b.x))
  await page.waitForFunction(() => document.activeElement?.textContent === 'Upload a File', null, { polling: 'raf' })
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(() => document.activeElement?.textContent === 'Schedule Message', null, { polling: 'raf' })
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Add to message', null, { polling: 'raf' })

  await page.keyboard.press(' ')
  const chooser = page.waitForEvent('filechooser')
  await menu.getByRole('menuitem', { name: 'Upload a file' }).click()
  await chooser

  await page.locator('.composer textarea').fill('Later, please')
  await plus.click()
  await menu.getByRole('menuitem', { name: 'Schedule message' }).click()
  await page.getByRole('menuitem', { name: /In 1 Hour/ }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('menu').waitFor({ state: 'detached' })

  // Recording from the menu keeps the typed text and sends only the voice note.
  const before = await voiceNotes(page).count()
  await plus.click()
  await menu.getByRole('menuitem', { name: 'Record voice message' }).click()
  await page.locator('.recording-label').waitFor()
  await timerAt(page, 1)
  await page.getByRole('button', { name: 'Send voice message' }).click()
  await noteArrives(page, before)
  expect(await voiceNotes(page).count()).toBe(before + 1)
  await released(page)
  await expect(page.locator('.composer textarea').inputValue()).resolves.toBe('Later, please')
  // The hub's row plays from the recording made here, and from the hub's copy once that will not play.
  const sent = voiceNotes(page).last().locator('audio')
  expect(await sent.getAttribute('src')).toMatch(/^blob:/)
  await sent.dispatchEvent('error')
  await expect.poll(() => sent.getAttribute('src')).toMatch(/^\/attachments\//)
  await context.close()
}, 120_000)

// A paired desktop page on the session thread, watching what it opens and what it uploads.
async function desktop(localTrack = false) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia, localTrack)
  const page = await context.newPage()
  await pair(page)
  page.setDefaultTimeout(8000)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message').last().waitFor()
  const uploads: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && ['/client/uploads', '/client/uploads/parts'].includes(new URL(r.url()).pathname)) uploads.push(r.url()) })
  // A native confirm() would be dismissed unseen: the app asks in its own sheet.
  page.on('dialog', (d) => { uploads.push(`dialog: ${d.message()}`); void d.dismiss() })
  const mic = page.getByRole('button', { name: 'Record a voice message' }), bar = page.locator('.recording-label')
  // No note is on its way, waiting or refused.
  const quiet = async () => {
    expect(uploads).toEqual([])
    expect(await page.getByText(/voice note|Nothing was recorded/).count()).toBe(0)
  }
  return { context, page, uploads, mic, bar, quiet }
}

test.skipIf(!ready)('discard after a failed recording save removes the interrupted take as well', async () => {
  const { context, page, mic, uploads } = await desktop()
  try {
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
        if (this.name === 'drafts') throw new DOMException('full', 'QuotaExceededError')
        return put.apply(this, args)
      }
    })
    await mic.click()
    await page.waitForFunction(() => window.mediaWatch.heard() > 4096, undefined, SLOW)
    await page.keyboard.press('Enter')
    const kept = page.getByRole('group', { name: 'Voice recording' })
    await kept.getByRole('link', { name: 'Save audio' }).waitFor()
    expect(uploads).toEqual([])
    await kept.getByRole('button', { name: 'Discard', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
    await kept.waitFor({ state: 'detached' })
    expect(await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const db = indexedDB.open('vocorum-voice-drafts')
      db.onerror = () => reject(db.error)
      db.onsuccess = () => {
        const count = db.result.transaction('audio').objectStore('audio').count()
        count.onsuccess = () => { db.result.close(); resolve(count.result) }
      }
    }))).toBe(0)
    await page.reload()
    await mic.waitFor()
    expect(await kept.count()).toBe(0)
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('closing a recording tab recovers playable audio in its own chat, never as a send', async () => {
  const { context, page, mic, uploads } = await desktop()
  try {
    const url = page.url()
    await mic.click()
    await page.waitForFunction(() => window.mediaWatch.heard() >= 8192, undefined, SLOW)
    const other = await context.newPage()
    await visit(other, url)
    await other.locator('.message').first().waitFor()
    const draft = other.getByRole('group', { name: 'Voice recording' })
    expect(await draft.count()).toBe(0)
    await page.close()
    await other.reload()
    const link = draft.getByRole('link', { name: 'Save audio' })
    await link.waitFor({ timeout: 5000 })
    const saved = other.waitForEvent('download')
    await link.click()
    const bytes = fs.readFileSync((await (await saved).path())!)
    expect(await other.evaluate(async (data) => {
      const ac = new AudioContext()
      try { return (await ac.decodeAudioData(Uint8Array.from(data).buffer)).duration }
      finally { await ac.close() }
    }, [...bytes])).toBeGreaterThan(0.2)
    await other.reload()
    await link.waitFor()
    expect(uploads).toEqual([])
    await draft.getByRole('button', { name: 'Discard', exact: true }).click()
    await other.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
    await draft.waitFor({ state: 'detached' })
    // The menu goes with a step back, which would break the reload off.
    await other.waitForFunction(() => !history.state?.layers?.length)
    await other.reload()
    await other.locator('.message').first().waitFor()
    expect(await draft.count()).toBe(0)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('leaving the channel keeps the recording there and lets go of the microphone even if still opening', async () => {
  const { context, page, mic, bar, quiet } = await desktop()
  try {
    const before = await voiceNotes(page).count()
    const leave = async () => { await page.locator('.sidebar .channel', { hasText: 'website' }).first().click(); await page.locator('.chat-title', { hasText: 'website' }).waitFor() }
    const back = async () => {
      const row = await listedThread(page, 'Fix footer on short turns', { channel: 'kimaki' })
      await row.click()
      await page.locator('.chat-title', { hasText: 'Fix footer' }).waitFor()
    }
    await mic.click()
    await bar.waitFor()
    await timerAt(page, 1)
    await page.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, SLOW)
    expect(await media(page)).toMatchObject({ asked: 1, tracks: ['live'], recorders: ['recording'] })
    await leave()
    await released(page)
    const draft = page.getByRole('group', { name: 'Voice recording' })
    expect(await draft.count()).toBe(0)
    await back()
    await draft.getByRole('link', { name: 'Save audio' }).waitFor()
    await draft.getByRole('button', { name: 'Discard', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
    await draft.waitFor({ state: 'detached' })

    // The microphone opens after the chat has gone: closed at once, and never recorded from.
    await page.evaluate(() => window.mediaWatch.hold())
    await mic.click()
    await expect.poll(async () => (await media(page)).tracks).toEqual(['ended', 'live'])
    await leave()
    await page.evaluate(() => window.mediaWatch.open())
    await released(page)
    expect(await media(page)).toMatchObject({ asked: 2, recorders: ['inactive'] })

    // Nothing was sent or kept, and the thread's mic is ready again.
    await back()
    expect(await bar.count()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before)
    await quiet()
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('Enter, Fork and Send before the mic opens end the take with nothing in it, without an error, and never post an empty take', async () => {
  const { context, page, mic, bar, uploads } = await desktop()
  try {
    for (const key of ['Enter', 'Control+Shift+Enter', 'Send']) {
      await page.evaluate(() => window.mediaWatch.hold())
      await mic.click()
      await page.locator('.recording-label[aria-busy="true"]').waitFor()
      if (key === 'Send') await page.getByRole('button', { name: 'Send voice message' }).click()
      else await page.keyboard.press(key)
      // As a hold let go before the first sound (item 109b): the bar goes, and nothing is blamed.
      await bar.waitFor({ state: 'detached' })
      expect(await page.locator('.snackbar').count()).toBe(0)
      expect(await page.locator('.rec-live').textContent()).toBe('Nothing recorded.')
      await page.evaluate(() => window.mediaWatch.open())
      await released(page)
      await mic.waitFor()
      expect(uploads).toEqual([])
      await page.reload()
      await mic.waitFor()
    }
  } finally { await context.close() }
}, 45_000)

for (const action of inTurn(['Enter', 'Control+Shift+Enter', 'Send', 'Escape', 'Discard', 'Grant during press'], 2)) {
  test.skipIf(!ready)(`pending voice action cannot send through a grant: ${action}`, async () => {
    const { context, page, mic, bar, uploads } = await desktop(true)
    try {
      const posts: string[] = []
      await page.route(/\/client\/(uploads|uploads\/parts\?.*|channels\/\d+\/messages(\/when-uploaded)?)$/, r => {
        if (r.request().method() !== 'POST') return r.fallback()
        posts.push(new URL(r.request().url()).pathname)
        return r.fulfill({ status: 409 })
      })
      await page.evaluate(() => window.mediaWatch.hold())
      await mic.click()
      await page.locator('.recording-label[aria-busy=true]').waitFor()
      await expect.poll(async () => (await media(page)).tracks).toEqual(['live'])
      const send = page.getByRole('button', { name: 'Send voice message' })
      if (action === 'Grant during press') {
        await send.hover(); await page.mouse.down()
        await page.evaluate(() => window.mediaWatch.open())
        // Even a recording with enough real encoder output to send cannot
        // inherit the press from the empty take.
        await page.waitForFunction(() => window.mediaWatch.heard() > 2048)
        await page.mouse.up(); await frames(page, 3)
        expect((await media(page)).recorders).toEqual(['recording'])
        await page.keyboard.press('Escape')
      } else {
        if (action === 'Send') await send.click()
        else if (action === 'Discard') await page.getByRole('button', { name: 'Discard voice message' }).click()
        else await page.keyboard.press(action)
        await frames(page, 2)
        expect.soft(await bar.count()).toBe(0)
        await page.evaluate(() => window.mediaWatch.open())
        await frames(page, 3)
        expect(await media(page)).toMatchObject({ asked: 1, tracks: ['ended'], recorders: [] })
      }
      await released(page)
      expect(await bar.count()).toBe(0)
      expect(uploads).toEqual([])
      expect(posts).toEqual([])
    } finally { await context.close() }
  })
}

test.skipIf(!ready)('a double click or a held Enter starts one recording; Esc lets go of everything', async () => {
  const { context, page, mic, bar, quiet } = await desktop(true)
  try {
    const box = (await mic.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
    const cancel = async () => { await page.keyboard.press('Escape'); await bar.waitFor({ state: 'detached' }); await released(page) }
    const live = page.locator('.recording-label[aria-busy="false"]')
    // Both clicks land while the microphone is opening.
    await page.evaluate(() => window.mediaWatch.hold())
    await page.mouse.dblclick(x, y)
    await page.evaluate(() => window.mediaWatch.open())
    await live.waitFor()
    expect(await media(page)).toMatchObject({ asked: 1, tracks: ['live'], recorders: ['recording'] })
    await cancel()

    // The microphone opens between the clicks: the second lands on Send and does not send.
    await page.mouse.click(x, y)
    await live.waitFor()
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
    await frames(page, 2)
    expect(await bar.count()).toBe(1)
    expect((await media(page)).asked).toBe(2)
    await cancel()

    // Enter held on the mic: its repeats neither open a second microphone nor send the note.
    await mic.focus()
    await page.evaluate(() => window.mediaWatch.hold())
    await page.keyboard.down('Enter')
    for (let i = 0; i < 3; i++) await page.keyboard.down('Enter')
    await page.evaluate(() => window.mediaWatch.open())
    await live.waitFor()
    for (let i = 0; i < 3; i++) await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await frames(page, 2)
    expect(await bar.count()).toBe(1)
    expect(await media(page)).toMatchObject({ asked: 3, recorders: ['inactive', 'inactive', 'recording'] })
    await cancel()
    await quiet()
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('the microphone going away mid-recording sends nothing: the note waits as an unsent draft', async () => {
  const { context, page, uploads, mic, bar } = await desktop()
  try {
    const before = await voiceNotes(page).count()
    const draft = page.getByRole('group', { name: 'Voice recording' })
    // How many recordings the device is keeping.
    const kept = () => page.evaluate(() => new Promise<number>((done, fail) => {
      const open = indexedDB.open('vocorum-voice-drafts')
      open.onerror = () => fail(open.error)
      open.onsuccess = () => { const count = open.result.transaction('drafts').objectStore('drafts').count(); count.onsuccess = () => done(count.result) }
    }))
    const lose = async () => {
      await mic.click()
      await bar.waitFor()
      await timerAt(page, 1)
      // A note needs something in it to be kept: on a starved machine the encoder can be a second behind the clock.
      await page.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, { timeout: 30_000 })
      await page.evaluate(() => window.mediaWatch.unplug())
      // The red row (ErrorRow): what failed, and why, as the microphone is his to see to.
      await draft.locator('.error-row-text', { hasText: 'Voice note not sent: The microphone stopped' }).waitFor()
      expect(await bar.count()).toBe(0)
      await released(page)
    }
    await lose()
    expect(uploads).toEqual([])
    expect(await voiceNotes(page).count()).toBe(before)
    // The recording bar is gone for good: the bin has nothing left to pretend to discard.
    expect(await page.getByRole('button', { name: 'Discard voice message' }).count()).toBe(0)
    // Kept on the device: still there after a reload, with the audio to save. Retry sends it.
    await page.reload()
    const saved = page.waitForEvent('download')
    await draft.getByRole('link', { name: 'Save audio' }).click()
    expect(fs.statSync((await (await saved).path())!).size).toBeGreaterThan(1024)
    expect(uploads).toEqual([])
    await draft.getByRole('button', { name: 'Retry', exact: true }).click()
    await noteArrives(page, before)
    await draft.waitFor({ state: 'detached' })
    expect(await kept()).toBe(0)

    // Lost again, and discarded: the app asks first, in its own sheet.
    await lose()
    await draft.getByRole('button', { name: 'Discard', exact: true }).click()
    expect(await draft.count()).toBe(1)
    await expect.poll(kept).toBe(1)
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
    await draft.waitFor({ state: 'detached' })
    expect(await kept()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before + 1)
    expect(uploads.length).toBe(1)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('a locked recording leaves Esc to an open menu and Enter to the search field', async () => {
  const { context, page, mic, bar, uploads } = await desktop()
  try {
    const before = await voiceNotes(page).count()
    await mic.click()
    await bar.waitFor()
    await timerAt(page, 1)
    // Esc closes the menu, and only the menu.
    await page.locator('.message').first().click({ button: 'right' })
    await page.getByRole('menu').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'detached' })
    expect(await bar.count()).toBe(1)
    // Enter in the search field searches, and only searches.
    await page.keyboard.press('Control+f')
    const search = page.getByRole('textbox', { name: 'Search messages' })
    await search.fill('migration')
    await search.press('Enter')
    await page.getByRole('status').filter({ hasText: /\d+ results?/ }).waitFor()
    await page.locator('.result', { hasText: 'Which strategy should I use for the migration?' }).first().waitFor()
    expect(await bar.count()).toBe(1)
    expect(uploads).toEqual([])
    // Esc there closes the search; the recording is still running.
    await search.press('Escape')
    await search.waitFor({ state: 'detached' })
    expect(await bar.count()).toBe(1)
    expect(await media(page)).toMatchObject({ tracks: ['live'], recorders: ['recording'] })
    // With nothing open and no field in use, Enter sends as before.
    await page.keyboard.press('Enter')
    await noteArrives(page, before)
    await released(page)
    // Enter on the bin is the bin's: it discards, it does not send.
    await mic.click()
    await bar.waitFor()
    await timerAt(page, 1)
    await page.getByRole('button', { name: 'Discard voice message' }).focus()
    await page.keyboard.press('Enter')
    await bar.waitFor({ state: 'detached' })
    await released(page)
    expect(uploads.length).toBe(1)
    expect(await page.getByText('Sending voice note…').count()).toBe(0)
  } finally { await context.close() }
}, 120_000)
