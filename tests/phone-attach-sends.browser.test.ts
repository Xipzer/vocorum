// Photos on their way out of a phone's + sheet: drafts, sends, what is taken back, and what fails and goes again. The sheet
// itself is in phone-attach-sheet.browser.test.ts; two files, so a round runs them side by side.

import fs from 'node:fs'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import path from 'node:path'
import { expect, test } from 'vitest'
import { rewriteState, visit, waitFor } from './helpers.ts'
import { appKeyboard, overlayOn } from './fold-kit.ts'
import { oneHub, shots, ready, png, hue, t, owner, general, thread, phone, open, rect, still, pull, plus, sheet, bar, goingUp, rings, focused, shellState, overlayPhone, resume } from './phone-attach-kit.ts'

oneHub()

for (const theme of ['vocorum', 'dark']) {
  for (const access of ['denied', 'limited']) test.skipIf(!ready)(`revoked photo during full reversal cannot reappear with its delayed thumbnail ${access} ${theme}`, async () => {
    const context = await overlayPhone(theme)
    const gate = Promise.withResolvers<void>()
    const name = 'Photo access', id = await thread(name)
    let requested = 0, delivered = 0
    try {
      await context.route('**/app/photos/thumb/P001-*', async route => {
        requested++
        await gate.promise
        await route.fulfill({ contentType: 'image/png', body: png(96, 128, hue(1)) }).catch(() => {})
        delivered++
      })
      const p = await open(context, id, name)
      await overlayOn(p)
      const posts: string[] = []
      p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.method()) })
      const box = p.locator('.composer textarea').first()
      await box.fill('Keep this caption')
      await appKeyboard(p, 310)
      await plus(p).tap()
      await appKeyboard(p, 0)
      const tiles = p.locator('.attach-tile[aria-pressed]')
      await tiles.first().tap()
      await tiles.nth(1).tap()
      await expect.poll(() => requested).toBeGreaterThan(0)
      expect(await p.locator('.upload-thumb').count()).toBe(2)
      const h = await rect(p, '.attach-grab')
      await pull(p, [h.x + h.w / 2, h.y + h.h / 2], -305)
      await expect.poll(() => sheet(p).getAttribute('data-height')).toBe('full')
      const c = await context.newCDPSession(p)
      const grab = await rect(p, '.attach-grab')
      const point = (dy: number) => [{ x: grab.x + grab.w / 2, y: grab.y + grab.h / 2 + dy }]
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) })
      for (const dy of [20, 100, 200, 150, 95]) await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(dy) })
      expect(await sheet(p).evaluate(el => el.hasAttribute('data-dragging'))).toBe(true)
      await p.evaluate(a => { window.__shell.access = a; window.__shell.shared = 1 }, access)
      await resume(p)
      await expect.poll(() => tiles.count()).toBe(access === 'limited' ? 1 : 0)
      gate.resolve()
      await expect.poll(() => delivered).toBeGreaterThan(0)
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await still(p, `revoked-${access}-${theme}`)
      expect.soft(await p.locator('.upload-thumb').count()).toBe(access === 'limited' ? 1 : 0)
      expect.soft(await p.locator('img[src*="P001-"]').count()).toBe(0)
      expect(await p.locator('.attach-tile.camera').count()).toBe(1)
      expect(await p.locator('.sheet-layer, .attach-sheet[data-dragging]').count()).toBe(0)
      expect(await shellState(p, s => s.uploads.length)).toBe(0)
      expect(await box.inputValue()).toBe('Keep this caption')
      if (access === 'limited') expect(await tiles.first().getAttribute('aria-pressed')).toBe('true')
      if (await sheet(p).getAttribute('data-height') === 'full') {
        const top = await rect(p, '.attach-grab')
        await pull(p, [top.x + top.w / 2, top.y + top.h / 2], 365, true)
        await expect.poll(() => sheet(p).getAttribute('data-height'), { timeout: 1500 }).toBe('half')
      }
      await plus(p).tap()
      await appKeyboard(p, 310)
      await expect.poll(() => focused(p)).toBe(true)
      await p.keyboard.insertText('!')
      expect(await box.inputValue()).toBe('Keep this caption!')
      expect(posts).toEqual([])
      expect(await shellState(p, s => s.uploads.length)).toBe(0)
    } finally { gate.resolve(); await context.close() }
  })

  for (const order of ['grant-first', 'lift-first']) for (const way of ['interrupt', 'queue', 'fork']) test.skipIf(!ready)(`a locked recording and edited waiting file survive stale events ${order} ${theme} ${way}`, async () => {
    const context = await overlayPhone(theme)
    const receipt = Promise.withResolvers<void>()
    const name = 'Hold and edit', id = await thread(name)
    const stored = async () => (await owner.json(`/client/channels/${id}/messages?limit=10`)).messages as Array<{ id: string; content: string; attachments: Array<{ size: number; content_type: string }> }>
    const seeded = new Set((await stored()).map(m => m.id))
    const added = async () => (await stored()).filter(m => !seeded.has(m.id))
    const file = Buffer.from('Keep these exact bytes')
    const writes: Buffer[] = [], audio: Buffer[] = [], posts: string[] = []
    let oldDone = false
    try {
      await rewriteState(context, state => ({ ...state, features: ['delivery', 'message-nonce'] }))
      const p = await open(context, id, name)
      await overlayOn(p)
      const deliveries: Array<string | undefined> = []
      await p.route(`**/client/channels/${id}/messages`, async r => {
        if (r.request().method() !== 'POST') return r.fallback()
        const { delivery, ...body } = r.request().postDataJSON()
        deliveries.push(delivery)
        // The local fixture can store the voice note but has no agent.
        const response = await r.fetch({ postData: JSON.stringify(body) })
        await r.fulfill({ response })
      })
      await p.route('**/client/uploads', async r => {
        const bytes = r.request().postDataBuffer()!
        if (!bytes.equals(file)) {
          // A voice upload carries metadata too. Compare the actual file part
          // with the encoder chunks, excluding the multipart envelope.
          const headers = { 'content-type': r.request().headers()['content-type']! }
          const form = await new Response(new Uint8Array(bytes), { headers }).formData()
          for (const part of form.values()) if (typeof part !== 'string') audio.push(Buffer.from(await part.arrayBuffer()))
          return r.fallback()
        }
        writes.push(bytes)
        if (writes.length === 1) return r.fulfill({ status: 503, json: { error: 'Offline' } })
        if (writes.length !== 2) return r.fallback()
        const response = await r.fetch()
        await receipt.promise
        await r.fulfill({ response }).catch(() => {})
        oldDone = true
      })
      p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON().nonce) })
      await p.evaluate(() => {
        const ctx = new AudioContext(), osc = ctx.createOscillator(), out = ctx.createMediaStreamDestination()
        osc.connect(out); osc.start(); void ctx.resume()
        const streams: MediaStream[] = [], chunks: Blob[] = []
        Object.assign(window, { overlapAudio: { streams, chunks } })
        navigator.mediaDevices.getUserMedia = async () => {
          const stream = out.stream.clone()
          streams.push(stream)
          if (streams.length === 1) await new Promise<void>(done => window.addEventListener('old-grant', () => done(), { once: true }))
          return stream
        }
        window.MediaRecorder = class extends MediaRecorder {
          override start(ms?: number) {
            this.addEventListener('dataavailable', e => { if (e.data.size) chunks.push(e.data) })
            super.start(ms)
          }
        }
      })
      const box = p.locator('.composer textarea').first()
      const send = p.locator('.composer .send')
      await box.fill('Caption stays')
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'keep.txt', mimeType: 'text/plain', buffer: file })
      await p.locator('.upload-thumb.waiting').waitFor({ timeout: 3000 })
      await p.locator('.upload-thumb-open').tap()
      await expect.poll(() => writes.length).toBe(2)
      await p.locator('.upload-thumb-open').tap()
      await p.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
      await p.locator('.upload-thumb.spoilered').waitFor()
      await expect.poll(() => writes.length).toBe(3)
      const record = async () => {
        await plus(p).tap()
        await bar(p).getByText('Voice', { exact: true }).tap()
      }
      await record()
      await p.locator('.recording-label[aria-busy=true]').waitFor()
      // The microphone is asked for once the press has been drawn (recorder.ts): the old grant is the one
      // this press asked for. Resumed before it had asked, the next press's was taken for it and held.
      await p.waitForFunction(() => window.overlapAudio.streams.length === 1)
      await resume(p)
      await box.waitFor()
      await box.focus()
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 7))
      await record()
      await p.locator('.recording-label[aria-busy=false]').waitFor()
      await p.waitForFunction(() => window.overlapAudio.chunks.length >= 2)
      const b = (await send.boundingBox())!
      const c = await context.newCDPSession(p)
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
      await resume(p)
      const lift = () => c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      const grant = () => p.evaluate(() => window.dispatchEvent(new Event('old-grant')))
      if (order === 'grant-first') await grant(); else await lift()
      receipt.resolve()
      await expect.poll(() => oldDone).toBe(true)
      if (order === 'grant-first') await lift(); else await grant()
      if (way === 'interrupt') await still(p, `locked-${order}-${theme}`)
      else await p.waitForFunction(() => window.overlapAudio.streams[0]!.getTracks()[0]!.readyState === 'ended')
      expect.soft(audio).toHaveLength(0)
      expect.soft(posts).toHaveLength(0)
      expect(await p.locator('.recording-label').count()).toBe(1)
      expect(await p.evaluate(() => window.overlapAudio.streams.map(s => s.getTracks()[0]!.readyState))).toEqual(['ended', 'live'])
      if (way === 'interrupt') await send.tap()
      else {
        // The offer arrives after the interruption. Only the explicit choice
        // below can select a delivery, never the old tap or file receipt.
        await p.evaluate(id => {
          const socket = (window as unknown as { __ws: WebSocket }).__ws
          socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'SESSION_STATE', d: { id, name: 'Hold and edit', state: 'busy', sendChoice: true, server_time_ms: Date.now() } }) }))
        }, id)
        const choice = p.locator(`.spoken-way[data-way="${way}"]`)
        await choice.waitFor({ state: 'attached', timeout: 2500 })
        await choice.evaluate((el: HTMLElement) => el.click())
      }
      await expect.poll(() => posts.length, { timeout: 4000 }).toBe(1)
      expect(deliveries).toEqual([way === 'interrupt' ? undefined : way])
      const saved = await p.evaluate(async () => {
        const data = window.overlapAudio
        const bytes = await new Blob(data.chunks).arrayBuffer()
        const decoded = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes.slice(0))
        return { bytes: [...new Uint8Array(bytes)], frames: decoded.length, signal: decoded.getChannelData(0).some(n => Math.abs(n) > 0.1) }
      })
      expect(saved.signal).toBe(true)
      expect(audio).toEqual([Buffer.from(saved.bytes)])
      expect(await box.inputValue()).toBe('Caption stays')
      await box.focus()
      expect(await box.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 7])
      expect(await p.locator('.upload-thumb').getAttribute('aria-label')).toBe('SPOILER_keep.txt')
      expect(writes).toEqual([file, file, file])
      expect(posts).toEqual([expect.stringMatching(/^\d+$/)])
      // Beyond the starter and seeded rows, exactly one voice. The replacement
      // file stays local to the next draft, even when the old receipt wins.
      await expect.poll(async () => (await added()).length, { timeout: 3000 }).toBe(1)
      const message = (await added())[0]!
      expect(message.content).toBe('')
      expect(message.attachments).toHaveLength(1)
      // Storage may remux the uploaded WebM to Ogg. Byte equality belongs
      // at the upload boundary; the stored receipt must be one audio file.
      expect(message.attachments[0]!.content_type).toMatch(/^audio\//)
      expect(message.attachments[0]!.size).toBeGreaterThan(0)
      if (way === 'interrupt') {
        await p.reload()
        await overlayOn(p)
        await expect.poll(() => box.inputValue()).toBe('Caption stays')
        await expect.poll(() => p.locator('.upload-thumb').getAttribute('aria-label')).toBe('SPOILER_keep.txt')
        expect((await added()).map(m => m.id)).toEqual([message.id])
        expect(posts).toHaveLength(1)
      }
      if (shots) {
        fs.mkdirSync(shots, { recursive: true })
        fs.appendFileSync(path.join(shots, 'encoded.jsonl'), JSON.stringify({ theme, order, way, frames: saved.frames, signal: saved.signal, bytes: saved.bytes.length }) + '\n')
      }
    } finally { receipt.resolve(); await context.close() }
  }, 30_000)
}

for (const stop of ['failed', 'removed'] as const) test.skipIf(!ready)(`interrupted pair: ${stop} second photo leaves the box free before the first finishes`, async () => {
  const id = await thread('Interrupted pair'), context = await overlayPhone('dark')
  try {
    const p = await open(context, id, 'Interrupted pair')
    const box = p.locator('.composer textarea').first()
    const posts: Array<{ content: string; attachmentIds?: string[]; message_reference?: { message_id: string } }> = []
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON()) })
    const reply = async (line: string) => {
      const row = p.locator('.message[id]', { hasText: line }).first()
      await row.focus(); await p.keyboard.press('r')
      await p.getByRole('button', { name: 'Cancel reply' }).waitFor({ timeout: 1500 })
      return (await row.getAttribute('id'))!.slice(2)
    }
    const first = await reply('First of three lines')
    await box.fill('First attempt')
    await plus(p).tap()
    const photos = p.locator('.attach-tile[aria-pressed]')
    await photos.first().tap(); await photos.nth(1).tap()
    await p.evaluate(stop => {
      window.__shell.held = true
      if (stop === 'failed') {
        Object.assign(window.__shell, { failEarly: 'P001-L0-001' })
        window.__shell.fail['P001-L0-001'] = 'Unavailable'
      }
    }, stop)
    const send = p.locator('.composer .send')
    await send.tap()
    await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(2)
    // Sent: words, photos and reply are the message's, and the box is free.
    await expect.poll(() => box.inputValue()).toBe('')
    expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(0)
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    if (stop === 'failed') {
      const note = goingUp(p).getByRole('alert')
      await note.waitFor()
      expect(await note.locator('.error-note-text').innerText()).toBe('IMG_4149.jpg was not uploaded.')
      await p.evaluate(() => { delete window.__shell.fail['P001-L0-001'] })
      await goingUp(p).getByRole('button', { name: 'Retry', exact: true }).tap()
      await note.waitFor({ state: 'detached' })
    } else {
      // Taken back: all of it is in the box again, the reply too.
      await goingUp(p).getByRole('button', { name: 'Cancel', exact: true }).tap()
      await expect.poll(() => box.inputValue()).toBe('First attempt')
      expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(1)
      await expect.poll(() => p.locator('.upload-thumb').count()).toBe(2)
      await p.getByRole('button', { name: 'Remove IMG_4149.jpg' }).tap()
      await p.getByRole('button', { name: 'Cancel reply' }).tap()
    }
    const target = await reply('The second line')
    await box.fill('New attempt')
    await box.press('Enter')
    await expect.poll(() => box.inputValue()).toBe('')
    expect(posts).toEqual([])
    await p.evaluate(() => window.__shell.release())
    const sent = () => posts.map(m => [m.content, m.attachmentIds?.length ?? 0, m.message_reference?.message_id])
    await expect.poll(sent, { timeout: 4000 }).toEqual(stop === 'failed' ? [['First attempt', 2, first], ['New attempt', 0, target]] : [['New attempt', 1, target]])
    expect(await p.getByRole('button', { name: 'Cancel reply' }).count()).toBe(0)
  } finally { await context.close() }
})

test.skipIf(!ready)('reset boundary: a stalled ordinary file taken back and removed is out of the message before its late response', async () => {
  const id = await thread('Interrupted file'), context = await overlayPhone('vocorum')
  let release!: () => void
  const held = new Promise<void>(done => { release = done })
  try {
    const p = await open(context, id, 'Interrupted file')
    const box = p.locator('.composer textarea').first()
    const posts: string[] = []
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON().content) })
    let started = false
    await p.route('**/client/uploads', async r => {
      const response = await r.fetch()
      started = true
      await held
      await r.fulfill({ response })
    })
    await box.fill('First file')
    await p.locator('.composer > input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes') })
    await expect.poll(() => started).toBe(true)
    await box.press('Enter')
    await goingUp(p).getByRole('button', { name: 'Cancel', exact: true }).tap()
    const ended = p.waitForEvent('requestfailed', r => r.url().endsWith('/client/uploads'))
    await p.getByRole('button', { name: 'Remove notes.txt' }).tap()
    await ended
    await box.fill('Replacement')
    await box.press('Enter')
    await expect.poll(() => posts, { timeout: 2000 }).toEqual(['Replacement'])
    await expect.poll(() => box.inputValue()).toBe('')
    await box.fill('First file')
    release()
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await box.inputValue()).toBe('First file')
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    expect(posts).toEqual(['Replacement'])
  } finally { release(); await context.close() }
})

for (const edge of ['picker', 'upload', 'viewer'] as const) test.skipIf(!ready)(`reset boundary: ${edge} cannot act on the next viewer`, async () => {
  const id = await thread('Reset boundary')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick'])
  try {
    let changed = false, gap!: () => void
    await rewriteState(context, s => {
      if (changed) {
        if (edge === 'viewer') s.device.id = 'new-device'
        else s.bot.id = 'synthetic-replacement-bot'
        s.channels.find(c => c.id === general)!.name = 'replacement'
      }
      return s
    })
    await context.routeWebSocket('**/client/events', ws => {
      ws.send(JSON.stringify({ t: 'HELLO', s: 0, d: {} }))
      gap = () => ws.send(JSON.stringify({ t: 'PRESENCE_UPDATE', s: 2, d: { user_id: 'synthetic-absent-user', status: 'online' } }))
    })
    const p = await open(context, id, 'Reset boundary')
    const box = p.locator('.composer textarea').first()
    const posts: string[] = []
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${id}/messages`)) posts.push(r.postDataJSON().content) })
    await box.fill('Identical caption')
    await plus(p).tap()
    await p.evaluate(() => {
      window.__shell.held = true
      window.__shell.pickSome = [{ id: 'P000-L0-001', name: 'IMG_4150.jpg', kind: 'image', width: 640, height: 480, created: 1 }]
    })
    if (edge === 'picker') {
      await bar(p).getByRole('button', { name: 'Photos' }).tap()
      await expect.poll(() => shellState(p, s => s.picked)).toBe(1)
    } else {
      await p.locator('.attach-tile[aria-pressed]').first().tap()
      await p.locator('.composer .send').tap()
      await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(1)
    }
    changed = true; gap()
    await p.locator('.sidebar .channel', { hasText: 'replacement' }).first().waitFor({ state: 'attached', timeout: 2500 })
    await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
    await box.waitFor({ timeout: 2000 })
    await box.fill('Identical caption')
    await p.evaluate(() => window.__shell.release())
    await expect.poll(() => shellState(p, s => s.running)).toBe(0)
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await p.getByText('Photos not added.', { exact: false }).count()).toBe(0)
    expect(await box.inputValue()).toBe('Identical caption')
    // Another account's message stays where it is; the same person's, signed in as another device, goes once.
    const sent = edge === 'viewer' ? ['Identical caption'] : []
    await expect.poll(() => posts).toEqual(sent)
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    await box.press('Enter')
    await expect.poll(() => posts, { timeout: 2500 }).toEqual([...sent, 'Identical caption'])
  } finally { await context.close() }
})

for (const boundary of ['send', 'switch', 'cancel'] as const) test.skipIf(!ready)(`pending native picker cannot populate a replacement draft after ${boundary}`, async () => {
  const id = await thread('Native import'), other = await thread('Other import')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick'])
  try {
    const p = await open(context, id, 'Native import')
    const box = p.locator('.composer textarea').first()
    await box.fill('First caption')
    await plus(p).tap()
    await p.evaluate(() => {
      window.__shell.held = true
      window.__shell.pickSome = [{ id: 'P000-L0-001', name: 'IMG_4150.jpg', kind: 'image', width: 640, height: 480, created: 1 }]
    })
    await bar(p).getByRole('button', { name: 'Photos' }).tap()
    await expect.poll(() => shellState(p, s => s.picked)).toBe(1)
    if (boundary === 'send') {
      await p.locator('.composer .send').tap()
      await expect.poll(() => box.inputValue()).toBe('')
    } else if (boundary === 'switch') {
      await p.evaluate(id => { location.hash = `#/c/${id}` }, other)
      await p.getByRole('textbox', { name: /^Message "?Other import/ }).waitFor()
    } else {
      await p.locator('.chat-header').tap({ position: { x: 260, y: 20 } })
      await sheet(p).waitFor({ state: 'detached' })
    }
    await box.fill('Next caption')
    await p.evaluate(() => { window.__shell.release(); return new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
    expect(await p.locator('.upload-thumb').count()).toBe(0)
    expect(await box.inputValue()).toBe('Next caption')
    expect(await shellState(p, s => s.uploads.length)).toBe(0)
  } finally { await context.close() }
})

for (const back of ['away', 'returned', 'edited'] as const) test.skipIf(!ready)(`pending library send settles against its original draft: ${back}`, async () => {
  const id = await thread('Original batch'), other = await thread('Other batch')
  const context = await overlayPhone('dark')
  try {
    await rewriteState(context, s => ({ ...s, features: ['delivery', 'message-nonce'] }))
    const p = await open(context, id, 'Original batch')
    const requests: Array<{ channel: string; delivery?: string; content: string }> = []
    await p.route('**/client/channels/*/messages', async r => {
      if (r.request().method() !== 'POST') return r.fallback()
      const { delivery, ...body } = r.request().postDataJSON()
      requests.push({ channel: new URL(r.request().url()).pathname.split('/')[3]!, delivery, content: body.content })
      await r.fulfill({ response: await r.fetch({ postData: JSON.stringify(body) }) })
    })
    const box = p.locator('.composer textarea').first()
    await box.fill('One caption')
    await plus(p).tap()
    await p.locator('.attach-tile[aria-pressed]').first().tap()
    await p.evaluate(id => {
      const socket = (window as unknown as { __ws: WebSocket }).__ws
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'SESSION_STATE', d: { id, name: 'Original batch', state: 'busy', sendChoice: true, runStartedAt: Date.now(), server_time_ms: Date.now() } }) }))
    }, id)
    await p.locator('.spoken-way[data-way="queue"]').waitFor({ state: 'attached', timeout: 2000 })
    await p.evaluate(() => { window.__shell.held = true })
    await box.press('Alt+Enter')
    await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(1)
    await p.evaluate(id => { location.hash = `#/c/${id}` }, other)
    await p.getByRole('textbox', { name: /^Message "?Other batch/ }).waitFor()
    await box.fill('Other caption')
    const goBack = async () => {
      await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
      await p.getByRole('textbox', { name: /^Message "?Original batch/ }).waitFor()
    }
    if (back !== 'away') {
      await goBack()
      expect(await goingUp(p).filter({ hasText: 'One caption' }).count()).toBe(1)
      expect(await box.inputValue()).toBe('')
      if (back === 'edited') {
        await box.fill('Changed')
        await box.fill('One caption')
      } else await box.press('Control+Shift+Enter')
    }
    await p.evaluate(() => window.__shell.release())
    const matches = async (id: string) => (await owner.json(`/client/channels/${id}/messages`)).messages.filter((m: { content: string }) => m.content === 'One caption')
    await expect.poll(async () => (await matches(id)).length).toBe(1)
    expect((await matches(id))[0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg'])
    expect(await matches(other)).toHaveLength(0)
    expect(requests).toEqual([{ channel: id, delivery: 'queue', content: 'One caption' }])
    if (back === 'away') {
      expect(await box.inputValue()).toBe('Other caption')
      expect(await p.locator('.upload-thumb').count()).toBe(0)
      await goBack()
    }
    expect(await box.inputValue()).toBe(back === 'edited' ? 'One caption' : '')
    expect(await p.locator('.upload-thumb').count()).toBe(0)
  } finally { await context.close() }
})

test.skipIf(!ready)('the app hears which photos he may send next: at the start, as he picks and takes out, and that none is left when the hub has them', async () => {
  const id = await thread('Prepared'), context = await phone({ width: 390, height: 844 }, true, ['photos', 'photos-ready'])
  try {
    const p = await open(context, id, 'Prepared'), told = () => shellState(p, (s) => s.prepared?.map((ids) => ids.map((x) => x.slice(0, 4)).join()))
    await expect.poll(told).toEqual([''])
    await plus(p).tap()
    const photos = p.locator('.attach-tile[aria-pressed]')
    await p.evaluate(() => { window.__shell.held = true })
    await photos.first().tap(); await photos.nth(1).tap(); await photos.first().tap()
    await expect.poll(told).toEqual(['', 'P000', 'P000,P001', 'P001'])
    // On its way from the box already; Send does not begin it again.
    const going = () => shellState(p, (s) => s.uploads.filter((u) => u.id.startsWith('P001')).length)
    await expect.poll(going).toBe(1)
    await p.locator('.composer .send').tap()
    await p.locator('.message.uploading, .message.sending').first().waitFor()
    expect(await going()).toBe(1)
    expect(await told()).toEqual(['', 'P000', 'P000,P001', 'P001'])
    await p.evaluate(() => window.__shell.release())
    await expect.poll(told).toEqual(['', 'P000', 'P000,P001', 'P001', ''])
  } finally { await context.close() }
})

test.skipIf(!ready)('two library files: only retry the failed item, then post both original identities once', async () => {
  const id = await thread('Retry pair'), context = await overlayPhone('vocorum')
  try {
    const p = await open(context, id, 'Retry pair')
    const box = p.locator('.composer textarea').first()
    await box.fill('Pair caption')
    await plus(p).tap()
    const photos = p.locator('.attach-tile[aria-pressed]')
    await photos.first().tap(); await photos.nth(1).tap()
    await p.evaluate(() => { window.__shell.fail['P001-L0-001'] = 'Try again' })
    const send = p.locator('.composer .send')
    await send.tap()
    const retry = goingUp(p).getByRole('button', { name: 'Retry', exact: true })
    await retry.waitFor()
    await expect.poll(() => shellState(p, s => s.uploads.map(u => u.state))).toEqual(['done', 'failed'])
    expect(await box.inputValue()).toBe('')
    const matches = async () => (await owner.json(`/client/channels/${id}/messages`)).messages.filter((m: { content: string }) => m.content === 'Pair caption')
    expect(await matches()).toHaveLength(0)
    await p.evaluate(() => { delete window.__shell.fail['P001-L0-001']; window.__shell.held = true })
    await retry.tap()
    await expect.poll(() => shellState(p, s => s.uploads.length)).toBe(3)
    const attempts = await shellState(p, s => s.uploads)
    expect(attempts.map(a => a.id)).toEqual(['P000-L0-001', 'P001-L0-001', 'P001-L0-001'])
    expect(new Set(attempts.map(a => a.token)).size).toBe(3)
    await p.evaluate(() => window.__shell.release())
    await expect.poll(async () => (await matches()).length).toBe(1)
    expect((await matches())[0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg', 'IMG_4149.jpg'])
    expect(await shellState(p, s => s.uploads.length)).toBe(3)
    expect(await box.inputValue()).toBe('')
  } finally { await context.close() }
})

test.skipIf(!ready)('the iPhone app: a flick up while the drawer is still rising takes it to full, a small slow drag up leaves it open, a flick down closes it', async () => {
  const id = await thread('Flicked as it opens')
  const context = await phone({ width: 440, height: 956 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  try {
    const page = await open(context, id, 'Flicked as it opens')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    // The rise is held at its third part while the finger comes down and lets go, then runs on.
    const rise = (how: 'hold' | 'run') => page.evaluate(async (how) => {
      const moves = () => document.getAnimations().filter((a) => a.id === 'kb-move')
      while (how === 'hold' && !moves().length) await new Promise(requestAnimationFrame)
      for (const a of moves()) if (how === 'run') a.play(); else { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().endTime) * 0.15 }
    }, how)
    const early = async (dy: number, slow = false) => {
      const held = rise('hold')
      await plus(page).tap()
      await held
      const { x, y, w } = await rect(page, '.attach-sheet')
      expect(y).toBeLessThan(956 - 40)
      expect(y).toBeGreaterThan(956 - 336 + 40)
      await pull(page, [x + w / 2, y + 12], dy, slow)
      await rise('run')
    }
    const settled = () => sheet(page).evaluate(async (el) => { await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))) })
    await early(-90)
    await expect.poll(() => sheet(page).getAttribute('data-height')).toBe('full')
    await settled()
    await pull(page, [200, (await rect(page, '.attach-sheet')).y + 12], 100)
    await expect.poll(() => sheet(page).getAttribute('data-height')).toBe('half')
    await settled()
    await pull(page, [200, (await rect(page, '.attach-sheet')).y + 12], 100)
    await expect.poll(() => sheet(page).count()).toBe(0)
    await early(-20, true)
    await page.waitForTimeout(600)
    expect(await sheet(page).getAttribute('data-height')).toBe('half')
    await settled()
    await pull(page, [200, (await rect(page, '.attach-sheet')).y + 12], 100)
    await expect.poll(() => sheet(page).count()).toBe(0)
    await early(90)
    await expect.poll(() => sheet(page).count()).toBe(0)
  } finally { await context.close() }
}, 60_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`full photo drawer: send the selected batch once, keep the next pick ${theme}`, async () => {
  const id = await thread('Full photos')
  const context = await phone({ width: theme === 'dark' ? 320 : 440, height: theme === 'dark' ? 640 : 956 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  await context.addInitScript(theme => localStorage.setItem('theme', theme), theme)
  try {
    const page = await open(context, id, 'Full photos')
    if (theme === 'vocorum') await page.emulateMedia({ reducedMotion: 'no-preference' })
    const box = page.locator('.composer textarea').first()
    await box.fill('Two photos')
    await plus(page).tap()
    const drawer = sheet(page), photos = drawer.locator('.attach-tile[aria-pressed]')
    const quick = drawer.getByRole('button', { name: 'Send', exact: true })
    const flick = async (dy: number) => {
      await drawer.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))) })
      const r = await rect(page, '.attach-sheet')
      await pull(page, [r.x + r.w / 2, r.y + 12], dy)
      await expect.poll(() => drawer.getAttribute('data-height')).toBe(dy < 0 ? 'full' : 'half')
      await drawer.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))) })
    }
    await photos.first().waitFor()
    await flick(-100)
    expect(await quick.count()).toBe(0)
    await photos.first().tap()
    await photos.nth(1).tap()
    const slot = drawer.locator('.attach-quick')
    await expect.poll(() => slot.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
    await still(page, `full-picks-${theme}`)
    expect(await quick.count()).toBe(1)
    const hit = (await quick.boundingBox())!, toolbar = (await bar(page).boundingBox())!
    expect(hit.y + hit.height).toBeLessThan(toolbar.y)
    expect(Math.min(hit.width, hit.height)).toBeGreaterThanOrEqual(44)
    expect(await page.getByRole('button', { name: 'Send', exact: true }).count()).toBe(1)
    const grid = drawer.locator('.attach-photos')
    await grid.evaluate(el => { el.scrollTop = 120 })
    expect(await quick.boundingBox()).toEqual(hit)
    await grid.evaluate(el => { el.scrollTop = 0 })
    await flick(100)
    expect(await quick.count()).toBe(0)
    expect(await page.locator('.composer .send').count()).toBe(1)
    await flick(-100)
    expect(await shellState(page, s => s.uploads.length)).toBe(0)
    await page.evaluate(() => { window.__shell.held = true })
    await quick.tap()
    // A second tap where Send was ticks no photo under it.
    await page.touchscreen.tap(hit.x + hit.width / 2, hit.y + hit.height / 2)
    await expect.poll(() => rings(page)).toEqual(['50', '50'])
    expect(await drawer.locator('.attach-tile.on').count()).toBe(0)
    await photos.nth(2).tap()
    expect(await shellState(page, s => s.uploads.length)).toBe(2)
    await page.evaluate(() => window.__shell.release())
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(1)
    expect(await photos.nth(2).getAttribute('aria-pressed')).toBe('true')
    expect(await box.inputValue()).toBe('')
    const matches = async () => (await owner.json(`/client/channels/${id}/messages`)).messages.filter((m: { content: string }) => m.content === 'Two photos')
    await expect.poll(async () => (await matches()).length).toBe(1)
    expect((await matches())[0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg', 'IMG_4149.jpg'])
    await photos.nth(2).tap()
    expect(await quick.count()).toBe(0)
    expect(await slot.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none')
    await expect.poll(() => slot.evaluate(el => getComputedStyle(el).opacity)).toBe('0')
  } finally { await context.close() }
}, 35_000)

test.skipIf(!ready)('full photo drawer: a cancelled hold keeps the draft and a slide queues exactly once', async () => {
  const id = await thread('Choose a way'), context = await overlayPhone('vocorum')
  try {
    await rewriteState(context, s => ({ ...s, features: ['delivery', 'message-nonce'] }))
    const page = await open(context, id, 'Choose a way')
    await overlayOn(page)
    const sent: string[] = []
    let answered = 0
    await page.route(`**/client/channels/${id}/messages`, async r => {
      if (r.request().method() !== 'POST') return r.fallback()
      const { delivery, ...body } = r.request().postDataJSON()
      sent.push(delivery)
      await r.fulfill({ response: await r.fetch({ postData: JSON.stringify(body) }) })
      answered++
    })
    await plus(page).tap()
    await page.locator('.attach-tile[aria-pressed]').first().tap()
    const r = await rect(page, '.attach-sheet')
    await pull(page, [r.x + r.w / 2, r.y + 12], -100)
    const control = sheet(page).getByRole('button', { name: 'Send', exact: true })
    await control.waitFor()
    // The initial session list has no agent. Announce live delivery after
    // entering the drawer and verify that the choice reached this button.
    await page.evaluate(id => {
      const socket = (window as unknown as { __ws: WebSocket }).__ws
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'SESSION_STATE', d: { id, name: 'Choose a way', state: 'busy', sendChoice: true, server_time_ms: Date.now() } }) }))
    }, id)
    await page.locator('.spoken-way[data-way="queue"]').waitFor({ state: 'attached' })
    expect(await control.getAttribute('title')).toContain('hold')
    const way = page.locator('.hold-way[data-way="queue"]')
    const touch = await context.newCDPSession(page)
    const holdSend = async () => {
      await control.tap({ trial: true })
      const b = (await control.boundingBox())!
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
      await way.waitFor()
    }
    await holdSend()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await way.waitFor({ state: 'detached' })
    expect(await shellState(page, s => s.uploads.length)).toBe(0)
    expect(sent).toEqual([])
    await holdSend()
    const b = (await way.boundingBox())!
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
    await page.locator('.hold-way[data-way="queue"][data-over]').waitFor()
    expect(await sheet(page).getAttribute('data-height')).toBe('full')
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => sent).toEqual(['queue'])
    expect(await shellState(page, s => s.uploads.length)).toBe(1)
    // The send is answered before the page goes. Closed with the hub's answer still on its way through
    // the stub above, the run ended with an unhandled "route.fulfill: Fetch response has been disposed"
    // (seen at a machine load of 25).
    await expect.poll(() => answered).toBe(1)
  } finally { await context.close() }
}, 35_000)

// Exercise the wire form, including the unmodified choice. The browser loses
// its HTTP reply, then the receiver disconnects before accepting the photo.
for (const way of ['queue', 'interrupt', 'fork'] as const) test.skipIf(!ready)(`photo hold through receiver reconnect: ${way}`, async () => {
  const machine = `photo-${way}`
  const minted = await t.hub.store.addBot(machine)
  await t.hub.reload()
  const credential = `${minted.clientId}:${minted.secret}`
  const post = (route: string, body: object) => fetch(t.hub.localUrl + route, {
    method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  type Frame = { id: string; channel_id: string; content: string; nonce: string; delivery?: string; attachments: { id: string }[]; obligation: { id: string; revision: number } }
  const arrivals: Frame[] = []
  let client: Client | undefined
  const connect = async () => {
    const bot = client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } })
    const up = once(bot, 'clientReady')
    bot.on('raw', frame => { if (frame.t === 'MESSAGE_CREATE' && frame.d.obligation) arrivals.push(frame.d as Frame) })
    await bot.login(credential)
    await up
    expect((await post('/hub/hello', { features: ['delivery', 'delivery-v1'] })).status).toBe(200)
    return bot
  }
  const context = await overlayPhone(way === 'interrupt' ? 'dark' : 'vocorum')
  try {
    const first = await connect()
    const guild = first.guilds.cache.get(t.config.guildId)!
    const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
    const project = await guild.channels.create({ name: 'pictures', type: ChannelType.GuildText, parent: category.id })
    const room = await project.threads.create({ name: `Photo ${way}` })
    await room.send('-# ┣ read photos.ts')
    const id = room.id
    await waitFor(() => t.hub.sessions.summaryOf(id)?.sendChoice && t.hub.sessions.summaryOf(id)?.state === 'busy')
    const page = await open(context, id, room.name)
    await overlayOn(page)
    const path = `/client/channels/${id}/messages`
    const sent: Array<{ content: string; delivery?: string; nonce: string; attachmentIds: string[] }> = []
    const lost = Promise.withResolvers<number>()
    await page.route(`**${path}`, async route => {
      if (route.request().method() !== 'POST') return route.fallback()
      sent.push(route.request().postDataJSON())
      const reply = await route.fetch()
      await route.abort('failed')
      lost.resolve(reply.status())
    })
    const box = page.locator('.composer textarea').first()
    const caption = `Sketch for ${way}`
    await box.fill(caption)
    await plus(page).tap()
    await page.locator('.attach-tile[aria-pressed]').first().tap()
    const drawer = await rect(page, '.attach-sheet')
    await pull(page, [drawer.x + drawer.w / 2, drawer.y + 12], -100)
    const send = sheet(page).getByRole('button', { name: 'Send', exact: true })
    await send.tap({ trial: true })
    const start = (await send.boundingBox())!
    const touch = await context.newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x + start.width / 2, y: start.y + start.height / 2 }] })
    const choice = page.locator(`.hold-way[data-way="${way}"]`)
    await choice.waitFor()
    const pick = (await choice.boundingBox())!
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pick.x + pick.width / 2, y: pick.y + pick.height / 2 }] })
    await page.locator(`.hold-way[data-way="${way}"][data-over]`).waitFor()
    expect(await sheet(page).getAttribute('data-height')).toBe('full')
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await touch.detach()
    await expect.poll(() => sent.length).toBe(1)
    expect(await lost.promise).toBe(200)
    const delivery = way === 'interrupt' ? undefined : way
    const request = sent[0]!
    expect(request.delivery).toBe(delivery)
    expect(request.content).toBe(caption)
    expect(request.nonce).toBeTruthy()
    expect(request.attachmentIds).toHaveLength(1)
    const copies = () => arrivals.filter(frame => frame.channel_id === id)
    const original = await waitFor(() => copies()[0])
    expect(original).toMatchObject({ nonce: request.nonce, content: caption, attachments: [{ id: request.attachmentIds[0] }] })
    expect(original.delivery).toBe(delivery)
    const receipt = page.locator(`#m-${original.id} .send-waiting`)
    await expect.poll(() => receipt.textContent()).toBe(`Waiting for Photo-${way}`)
    await expect.poll(() => box.inputValue()).toBe('')
    await box.fill('Next draft')
    await first.destroy()
    await waitFor(() => !t.hub.twin.connectedGatewayTokens().has(credential))
    await connect()
    const replay = await waitFor(() => copies()[1])
    expect(replay).toMatchObject({ id: original.id, nonce: request.nonce, content: caption, obligation: original.obligation, attachments: [{ id: request.attachmentIds[0] }] })
    expect(replay.delivery).toBe(delivery)
    expect(await receipt.textContent()).toBe(`Waiting for Photo-${way}`)
    const ack = { messageId: original.id, threadId: id, revision: original.obligation.revision, outcome: 'accepted' }
    for (let attempt = 0; attempt < 2; attempt++) expect((await post(`/hub/delivery/${original.obligation.id}/ack`, ack)).status).toBe(200)
    await expect.poll(() => receipt.textContent()).toBe(`Received by Photo-${way}`)
    const { messages } = await owner.json<{ messages: Array<{ id: string; content: string; attachments: { id: string; url: string }[] }> }>(path)
    const rows = messages.filter(row => row.content === caption)
    expect(rows).toMatchObject([{ id: original.id, attachments: [{ id: request.attachmentIds[0] }], inbox: { state: 'accepted' } }])
    const response = await owner.fetch(new URL(rows[0]!.attachments[0]!.url, owner.origin).pathname)
    expect(response.status).toBe(200)
    expect(Buffer.from(await response.arrayBuffer()).equals(png(96, 128, hue(0)))).toBe(true)
    expect(await box.inputValue()).toBe('Next draft')
    expect(await shellState(page, s => s.uploads.length)).toBe(1)
    expect(sent).toHaveLength(1)
    expect(copies()).toHaveLength(2)
  } finally { await context.close(); await client?.destroy() }
}, 35_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`a message going up keeps to its own photos, not later draft photos ${theme}`, async () => {
  const id = await thread('Two batches')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  await context.addInitScript(theme => localStorage.setItem('theme', theme), theme)
  try {
    const page = await open(context, id, 'Two batches')
    const box = page.locator('.composer textarea').first()
    await box.fill('First caption')
    await plus(page).tap()
    const photos = page.locator('.attach-tile[aria-pressed]')
    await photos.first().tap()
    await page.evaluate(() => { window.__shell.held = true })
    await page.locator('.composer .send').tap()
    await expect.poll(() => rings(page)).toEqual(['50'])
    await photos.nth(1).tap()
    await still(page, `batch-${theme}`)
    expect.soft(await rings(page)).toEqual(['50'])
    expect(await shellState(page, s => s.uploads.length)).toBe(1)
    await box.fill('Next caption')
    await page.evaluate(() => window.__shell.release())
    await expect.poll(() => goingUp(page).count()).toBe(0)
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(1)
    expect(await page.locator('.upload-thumb').getAttribute('aria-label')).toBe('IMG_4149.jpg')
    expect(await box.inputValue()).toBe('Next caption')
    const sent = async () => (await owner.json(`/client/channels/${id}/messages?limit=1`)).messages[0]
    await expect.poll(async () => (await sent()).content).toBe('First caption')
    expect((await sent()).attachments.map((a: { filename: string }) => a.filename)).toEqual(['IMG_4150.jpg'])
  } finally { await context.close() }
})

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`a cancelled library upload never earns a completion tick ${theme}`, async () => {
  const id = await thread('Cancel upload')
  const context = await phone({ width: 390, height: 844 }, true, ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos'])
  await context.addInitScript(theme => localStorage.setItem('theme', theme), theme)
  try {
    const page = await open(context, id, 'Cancel upload')
    await plus(page).tap()
    await page.locator('.attach-tile[aria-pressed]').first().tap()
    await page.evaluate(() => { window.__shell.held = true })
    await page.locator('.composer .send').tap()
    await expect.poll(() => rings(page)).toEqual(['50'])
    await goingUp(page).getByRole('button', { name: 'Cancel', exact: true }).tap()
    await page.locator('.upload-thumb-open').tap()
    await page.emulateMedia({reducedMotion: 'no-preference'})
    await page.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
    await page.locator('.upload-thumb.spoilered').waitFor()
    expect(await shellState(page, s => s.uploads[0]!.state)).toBe('cancelled')
    expect.soft(await page.locator('.upload-progress.up').count()).toBe(0)
    await still(page, `cancelled-upload-${theme}`)
    await page.evaluate(() => window.__shell.release())
    expect(await page.locator('.upload-thumb').getAttribute('aria-label')).toBe('SPOILER_IMG_4150.jpg')
    expect(await goingUp(page).count()).toBe(0)
  } finally { await context.close() }
})

// The hub restarted for an update with the file on its way.
// The app's shell gives that as words ("Can't reach the hub…"), and the page took any words from the shell
// for a refusal: a red Retry, nothing more by itself, and the message never went. A file the app could
// not get to the hub waits, as a page's own upload does: it goes again by itself, and its message with it. A reason of the hub's own is still a refusal.
test.skipIf(!ready)('the iPhone app: a photo that could not reach the hub waits and goes again by itself, and its message with it', async () => {
  const id = await thread('Restart')
  const context = await phone({ width: 390, height: 844 }, true)
  const page = await open(context, id, 'Restart')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.nth(0).tap()
    await expect.poll(() => thumbs.count()).toBe(1)
    // The fourth and fifth are the shell's other ways of saying a status in words (lib.rs, hub.rs): no
    // full stop, and the status with its name. The last two are a shell that says it in fields.
    let sent = 0
    const withPhotos = () => owner.json(`/client/channels/${id}/messages`).then((r: { messages: Array<{ attachments: unknown[] }> }) => r.messages.filter((m) => m.attachments.length === 1).length)
    const line = goingUp(page).locator('.upload-state')
    for (const refusal of ["Can't reach the hub. Check the connection and try again.", 'The hub closed the connection.', 'The hub answered 503.', 'The hub answered 503', 'The hub answered 503 Service Unavailable',
      { status: 503, message: 'The hub is busy.' }, { status: 0, message: 'No way to the hub.' }]) {
      const said = typeof refusal === 'string' ? refusal : JSON.stringify(refusal)
      const before = await shellState(page, (s) => s.uploads.length)
      await page.evaluate((refusal) => { window.__shell.fail['P000-L0-001'] = refusal }, refusal)
      await page.locator('.composer .send').tap()
      // Waiting, not failed: no error on the message, and Retry for who will not wait.
      await expect.poll(() => line.locator('.upload-line-text').allInnerTexts(), { message: said, timeout: 4000 }).toEqual(['Waiting for connection'])
      expect.soft(await goingUp(page).getByRole('alert').count(), said).toBe(0)
      expect.soft(await line.getByRole('button').allInnerTexts(), said).toEqual(['Retry', 'Cancel'])
      expect(await thumbs.count()).toBe(0)
      // The hub is back: it goes again by itself, and the message is sent with it. 3 s at the latest; 10 s where the
      // machine was so slow that the second try came before this line and missed too.
      await page.evaluate(() => { delete window.__shell.fail['P000-L0-001'] })
      await expect.poll(withPhotos, { message: `${said}: sent by itself`, timeout: 14_000 }).toBe(++sent)
      await expect.poll(() => goingUp(page).count()).toBe(0)
      // It went up twice: the one that could not reach the hub, and the one the page sent after it by itself.
      const tries = await shellState(page, (s) => s.uploads.filter((u) => u.id === 'P000-L0-001').map((u) => u.state))
      expect(tries.at(-1)).toBe('done')
      expect(tries.length - before).toBeGreaterThanOrEqual(2)
      // The next photo, for the next way of saying it.
      await plus(page).tap().catch(() => {})
      if (!(await photos.count())) await plus(page).tap()
      await photos.nth(0).tap()
      await expect.poll(() => thumbs.count()).toBe(1)
    }
    // A reason of the hub's own is a refusal, as before.
    await page.evaluate(() => { window.__shell.fail['P000-L0-001'] = 'The hub answered 500.' })
    await page.locator('.composer .send').tap()
    await expect.poll(() => goingUp(page).locator('.upload-failed-note .error-note-text').allInnerTexts()).toEqual(['IMG_4150.jpg was not uploaded.'])
    expect(await goingUp(page).locator('.upload-failed-note').getAttribute('title')).toContain('The hub answered 500.')
    expect(await goingUp(page).locator('.media-cell.upload-failed').count()).toBe(1)
  } finally { await context.close() }
}, 120_000)

// A hub that never left the page's socket and turned only the upload away (its checks answering 503
// while it restarts a part of itself): the page heard no connection come back, so the file sat out its
// timer, 10 s after the second miss and 30 s from the third on. Any answer the hub gives this page
// says it is there: the file goes 3 s after its last try, not at the end of the long wait.
test.skipIf(!ready)('the iPhone app: a waiting photo goes when the hub next answers the page, not at the end of its timer', async () => {
  const id = await thread('Half back')
  const elsewhere = await thread('Elsewhere')
  const context = await phone({ width: 390, height: 844 }, true)
  const page = await open(context, id, 'Half back')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.nth(0).tap()
    await expect.poll(() => thumbs.count()).toBe(1)
    // The hub turns the upload away twice, then takes it. Told and timed inside the page, on its own
    // clock: `second` is when the second try had failed, `third` when the third was started. (A try
    // that has ended reads 'cancelled' once the next starts: the page drops it by its token.)
    type Tries = { second: number; third: number }
    await page.evaluate(() => {
      const shell = window.__shell, times = ((window as unknown as { tries: Tries }).tries = { second: 0, third: 0 })
      shell.fail['P000-L0-001'] = 'The hub answered 503.'
      const timer = setInterval(() => {
        const mine = shell.uploads.filter((u) => u.id === 'P000-L0-001')
        if (!times.second && mine.length === 2 && mine[1]!.state === 'failed') { times.second = performance.now(); delete shell.fail['P000-L0-001'] }
        if (mine.length === 3) { times.third = performance.now(); clearInterval(timer) }
      }, 20)
    })
    await page.locator('.composer .send').tap()
    const times = () => page.evaluate(() => (window as unknown as { tries: Tries }).tries)
    const tries = () => shellState(page, (s) => s.uploads.filter((u) => u.id === 'P000-L0-001').map((u) => u.state))
    // Two misses: the first try, and the one its 3 s timer made. The next is 10 s away.
    await expect.poll(async () => (await times()).second > 0, { timeout: 8000 }).toBe(true)
    await goingUp(page).getByText('Waiting for connection').waitFor()
    // The hub answers the page something else: another chat is opened.
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere)
    await page.getByRole('textbox', { name: /^Message "?Elsewhere/ }).waitFor()
    // It goes 3 s after its last try: not at once, and well inside the 10 s. The message is sent with it.
    await expect.poll(async () => { const all = await tries(); return [all.length, all.at(-1)] }, { message: 'went again on the hub\'s answer', timeout: 6000 }).toEqual([3, 'done'])
    const { second, third } = await times()
    expect(third - second, 'from the second miss to the third try, ms').toBeGreaterThan(2500)
    expect(third - second, 'from the second miss to the third try, ms').toBeLessThan(6500)
    await expect.poll(() => owner.json(`/client/channels/${id}/messages?limit=1`).then((r: { messages: Array<{ attachments: unknown[] }> }) => r.messages[0]!.attachments.length), { timeout: 8000 }).toBe(1)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('the iPhone app: a photo the hub turns away says why, one removed on its way is cancelled, and a draft comes back by id after a relaunch', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Later')
  const context = await phone(viewport, true)
  let page = await open(context, id, 'Later')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    for (const n of [0, 1, 2]) await photos.nth(n).tap()
    await expect.poll(() => thumbs.count()).toBe(3)

    // Send with the second refused by the hub and the uploads held half way.
    await page.evaluate(() => { window.__shell.held = true; window.__shell.fail['P001-L0-001'] = 'The hub has no room left for this file.' })
    await page.locator('.composer .send').tap()
    await expect.poll(() => goingUp(page).locator('.tile-upload').count()).toBe(3)
    // Taken back: their uploads are cancelled by their tokens, and all three are picked again, as before Send.
    await goingUp(page).getByRole('button', { name: 'Cancel', exact: true }).tap()
    await expect.poll(() => thumbs.evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), el.classList.contains('busy')]))).toEqual([['IMG_4150.jpg', false], ['IMG_4149.jpg', false], ['IMG_4148.jpg', false]])
    await expect.poll(() => shellState(page, (s) => [s.uploads.map((u) => u.state), [...s.cancelled].sort().join() === s.uploads.map((u) => u.token).sort().join()])).toEqual([['cancelled', 'cancelled', 'cancelled'], true])
    await page.getByRole('button', { name: 'Remove IMG_4148.jpg' }).tap()
    await expect.poll(() => thumbs.count()).toBe(2)
    await page.locator('.composer .send').tap()
    await expect.poll(() => goingUp(page).locator('.tile-upload').count()).toBe(2)
    await page.evaluate(() => window.__shell.release())
    // The refused one says why, in the hub's words, on the message; nothing was sent.
    const note = goingUp(page).locator('.upload-failed-note')
    const why = () => note.evaluateAll((all) => all.map((el) => [el.querySelector('.error-note-text')!.textContent, el.getAttribute('title')]))
    await expect.poll(why).toEqual([['IMG_4149.jpg was not uploaded.', 'IMG_4149.jpg: The hub has no room left for this file.']])
    expect(await goingUp(page).locator('.media-cell').evaluateAll((all) => all.map((el) => el.classList.contains('upload-failed')))).toEqual([false, true])
    expect(await owner.json(`/client/channels/${id}/messages?limit=1`).then((r: { messages: Array<{ attachments: unknown[] }> }) => r.messages[0]!.attachments.length)).toBe(0)
    await still(page, 'sheet-390x844-refused')
    // A reason the shell does not give is the plain one.
    const retry = note.getByRole('button', { name: 'Retry', exact: true })
    await page.evaluate(() => { window.__shell.fail['P001-L0-001'] = '' })
    await retry.tap()
    await expect.poll(why).toEqual([['IMG_4149.jpg was not uploaded.', 'IMG_4149.jpg: Upload failed']])
    // A shell that says it in fields: a status that will not pass by itself, and no status at all, are
    // refusals too, with its words.
    for (const [refusal, reason] of [[{ status: 413, message: 'Too large for this hub.' }, ' The file is too large.'], [{ message: 'This photo is not on this device.' }, '']] as const) {
      await page.evaluate((refusal) => { window.__shell.fail['P001-L0-001'] = refusal }, refusal)
      await retry.tap()
      await expect.poll(why, { message: refusal.message }).toEqual([[`IMG_4149.jpg was not uploaded.${reason}`, `IMG_4149.jpg: ${refusal.message}`]])
    }
    // Taken back into the box it says so there.
    await note.getByRole('button', { name: 'Cancel', exact: true }).tap()
    await expect.poll(() => page.locator('.upload-reasons li').allInnerTexts()).toEqual(['IMG_4149.jpg: This photo is not on this device.'])
    await page.getByRole('button', { name: 'Remove IMG_4149.jpg' }).tap()
    await expect.poll(() => thumbs.count()).toBe(1)

    // Left as a draft with two photos, then the app is closed. One is deleted from the library meanwhile.
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.nth(7).tap()
    await expect.poll(() => thumbs.count()).toBe(2)
    await page.waitForTimeout(300)
    await page.close()
    page = await context.newPage(); page.setDefaultTimeout(10_000)
    await context.addInitScript(() => { window.__shell.gone.push('P007-L0-001') })
    await visit(page, `${owner.origin}/#/c/${id}`)
    await page.getByRole('textbox', { name: /^Message "?Later/ }).waitFor()
    await expect.poll(() => page.locator('.footer > .upload-row > .upload-thumb').count()).toBe(1)
    expect(await page.locator('.upload-thumb').evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), new URL(el.querySelector('img')!.src).pathname]))).toEqual([['IMG_4150.jpg', '/app/photos/thumb/P000-L0-001']])
    await page.getByText('IMG_4143.jpg could not be restored to your draft.').waitFor()
    // It was already at the hub from the send he took back, so it does not go up twice.
    await page.locator('.composer .send').tap()
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
    // The box clears at once (the outbox has it); the hub has it a moment later.
    const sent = async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ attachments: Array<{ filename: string }> }> }).messages[0]!.attachments.map((x) => x.filename)
    await expect.poll(sent).toEqual(['IMG_4150.jpg'])
  } finally { await context.close() }
}, 120_000)
