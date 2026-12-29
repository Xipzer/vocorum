// Split view in the app overlay. All requests, including uploads and message
// receipts, end here. The preedit and commit are Chromium's own input events.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Locator, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'

const origin = 'http://127.0.0.1:9876'
const me = { id: '510001', username: 'Reader', bot: false }
const guild = { id: '510002', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
const channel = { id: '510010', guild_id: guild.id, name: 'general', type: 0, permissions: '1099511627775', position: 0 }
const thread = { ...channel, id: '510020', name: 'Open notes', type: 11, parent_id: channel.id, thread_metadata: { archived: false } }
const file = { name: 'keep.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 255, 10, 13, 127, 0, 51]) }
const attachment = { id: '510030', filename: file.name, size: file.buffer.length, content_type: file.mimeType, url: '/attachments/510030/keep.bin' }
const ready = behaviour && engine === 'chromium'
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

const focused = (field: Locator) => field.evaluate(el => el === document.activeElement)
const range = (field: Locator) => field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])
const room = (field: Locator) => field.evaluate(el => Math.round(innerHeight - el.getBoundingClientRect().bottom))
const frames = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
// Keyboard.swift decides open before rounding the two dimensions to points.
const cover = (p: Page, points: number) => p.evaluate(raw => {
  const r = document.documentElement, open = raw >= 120
  r.style.setProperty('--kb-height', `${open ? Math.round(raw) : 0}px`)
  r.style.setProperty('--kb-cover', `${Math.round(raw)}px`)
  r.dataset.kb = open ? 'open' : 'closed'
  window.dispatchEvent(new Event('vocorum:viewport'))
}, points)

async function open(p: Page, theme: string, way: 'queue' | 'fork' | 'touch') {
  const ctx = p.context(), sent: Array<{ path: string; body: Record<string, unknown> }> = [], uploads: Buffer[] = []
  const message = { id: thread.id, channel_id: channel.id, author: me, timestamp: new Date().toISOString(), type: 0, content: 'Start here', mentions: [], attachments: [], embeds: [] }
  await ctx.routeWebSocket('**/*', ws => ws.send(JSON.stringify({ t: 'HELLO', s: 1, d: {} })))
  await ctx.route('**/*', r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) return r.abort()
    if (!key.startsWith('/client/') && !key.startsWith('/app/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild, guilds: [guild], bot: { id: '510004' }, features: ['delivery', 'message-nonce'], users: [me],
      channels: [channel], threads: [thread], read: {}, favourites: [], machines: [], commands: [], roles: [], members: [],
    } })
    if (key === '/client/overview') return r.fulfill({ json: { sessions: [{ id: thread.id, title: thread.name, state: 'busy', since: Date.now(), sendChoice: true }], machines: [] } })
    if (key === '/client/uploads' && req.method() === 'POST') {
      uploads.push(req.postDataBuffer()!)
      return r.fulfill({ json: attachment })
    }
    if (/\/channels\/\d+\/messages$/.test(key)) {
      if (req.method() === 'POST') {
        const body = req.postDataJSON()
        sent.push({ path: key, body })
        return r.fulfill({ json: { ...message, ...body, id: `51004${sent.length}`, channel_id: thread.id, attachments: [attachment] } })
      }
      return r.fulfill({ json: { messages: key.includes(channel.id) ? [message] : [], hasMore: false } })
    }
    return r.fulfill({ json: { sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await iosApp(ctx, origin, 'tablet')
  await p.addInitScript(t => localStorage.setItem('theme', t), theme)
  await p.goto(`${origin}/#/c/${channel.id}`)
  await overlayOn(p)
  expect(await p.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(way === 'touch')
  const main = p.locator('.chat:not(.split) .composer textarea').first()
  await main.fill('Main stays here')
  await main.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 10, 'backward'))
  await p.locator('.thread-card').first().click()
  const pane = p.locator('.split-panel .chat'), box = pane.locator('.composer textarea')
  const picked = way === 'touch' ? null : pane.locator(`.inline-way[data-way=${way}]`)
  if (picked) {
    await picked.click()
    expect(await picked.getAttribute('aria-pressed')).toBe('true')
  }
  await box.fill('Left exact right')
  await pane.locator('.composer input[type=file]').first().setInputFiles(file)
  await pane.locator(picked ? '.upload-tile' : '.upload-thumb').waitFor()
  await box.focus()
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 10, 'backward'))
  const cdp = await ctx.newCDPSession(p)
  const compose = async (field: Locator, preedit: string, commit: string) => {
    expect(await focused(field)).toBe(true)
    await field.evaluate(el => {
      el.addEventListener('compositionstart', e => el.setAttribute('data-test-start', String(e.isTrusted)), { once: true })
      el.addEventListener('compositionend', e => el.setAttribute('data-test-end', (e as CompositionEvent).data), { once: true })
    })
    await cdp.send('Input.imeSetComposition', { text: preedit, selectionStart: preedit.length, selectionEnd: preedit.length })
    expect(await field.getAttribute('data-test-start')).toBe('true')
    expect(await field.inputValue()).toContain(preedit)
    await p.keyboard.press('Control+Shift+u')
    expect(await p.getByRole('menuitem').count()).toBe(0)
    await cdp.send('Input.insertText', { text: commit })
    expect(await field.getAttribute('data-test-end')).toBe(commit)
  }
  const shot = async (name: string) => {
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${way}-${name}.png`) })
  }
  const send = async (content: string, description?: string) => {
    expect(sent).toEqual([])
    expect(await focused(box)).toBe(true)
    expect(await box.inputValue()).toBe(content)
    if (picked) expect(await picked.getAttribute('aria-pressed')).toBe('true')
    await p.keyboard.press('Enter')
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toMatchObject({ path: `/client/channels/${thread.id}/messages`, body: {
      content, attachmentIds: [attachment.id], ...(description && { descriptions: { [attachment.id]: description } }),
    } })
    expect(sent[0]!.body.delivery).toBe(picked ? way : undefined)
    await expect.poll(() => box.inputValue()).toBe('')
    expect(uploads).toEqual([file.buffer])
    expect(await main.inputValue()).toBe('Main stays here')
    expect(await range(main)).toEqual([5, 10, 'backward'])
    expect(await p.evaluate(() => scrollY)).toBe(0)
    expect(sent).toHaveLength(1)
  }
  return { main, pane, box, sent, compose, shot, send }
}

for (const theme of ['vocorum', 'dark']) {
  const page = async (touch = false) => {
    const p = await browser.newPage({ viewport: { width: 1376, height: 1032 }, isMobile: touch, hasTouch: touch, userAgent: IOS_USER_AGENT.tablet, serviceWorkers: 'block', reducedMotion: 'reduce' })
    p.setDefaultTimeout(3500)
    return p
  }
  for (const way of ['queue', 'touch'] as const) test.skipIf(!ready)(`split app caption commits IME, then the first software Return edits the draft ${way} ${theme}`, async () => {
    const p = await page(way === 'touch')
    try {
      const { pane, box, sent, compose, shot, send } = await open(p, theme, way)
      if (way === 'touch') {
        await pane.locator('.upload-thumb-open').tap()
        await p.getByText('File Description', { exact: true }).tap()
      } else await pane.getByRole('button', { name: 'Modify Attachment' }).click()
      const caption = p.getByPlaceholder('Add a description')
      await caption.fill('View: ')
      await cover(p, 328)
      await compose(caption, 'やま', '山')
      expect(await caption.inputValue()).toBe('View: 山')
      await shot('caption')
      await p.keyboard.press('Enter')
      await caption.waitFor({ state: 'detached' })
      expect(await focused(box)).toBe(true)
      expect(await room(box)).toBeGreaterThanOrEqual(328)
      expect(await range(box)).toEqual([5, 10, 'backward'])
      expect(sent).toEqual([])
      await p.keyboard.press('Enter')
      await frames(p)
      await shot('first-return')
      expect.soft(sent).toEqual([])
      expect(await box.inputValue()).toBe('Left \n right')
      expect((await range(box)).slice(0, 2)).toEqual([6, 6])
      await cover(p, way === 'touch' ? 119.5 : 64)
      await p.keyboard.press('Shift+Enter')
      expect.soft(await room(box)).toBeGreaterThanOrEqual(way === 'touch' ? 120 : 64)
      await p.keyboard.insertText('New')
      await send('Left \n\nNew right', 'View: 山')
    } finally { await p.context().close() }
  }, 20_000)

  test.skipIf(!ready)(`split app Add owns Return during dismissal, then marked input and hardware Enter keep Fork ${theme}`, async () => {
    const p = await page()
    try {
      const { main, box, sent, compose, shot, send } = await open(p, theme, 'fork')
      await cover(p, 328)
      const choices: boolean[] = []
      p.on('filechooser', chooser => choices.push(chooser.isMultiple()))
      await p.locator('.split-panel').getByRole('button', { name: 'Add to message' }).focus()
      await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Tab')
      await p.keyboard.press('Enter')
      const upload = p.getByRole('menuitem', { name: 'Upload a File', exact: true })
      await upload.waitFor()
      await cover(p, 119.5)
      await frames(p)
      await shot('raw')
      expect.soft(await room(main)).toBeGreaterThanOrEqual(120)
      expect.soft(await room(box)).toBeGreaterThanOrEqual(120)
      expect(await focused(upload)).toBe(true)
      await p.keyboard.press('Enter')
      await upload.waitFor({ state: 'detached' })
      await expect.poll(() => choices.length).toBe(1)
      await box.focus()
      expect(sent).toEqual([])
      expect(await range(box)).toEqual([5, 10, 'backward'])
      await compose(box, 'てがみ', '手紙')
      expect(await box.inputValue()).toBe('Left 手紙 right')
      await p.keyboard.press('Shift+Enter')
      expect((await range(box)).slice(0, 2)).toEqual([8, 8])
      await shot('composed')
      expect(await p.evaluate(() => localStorage.getItem(`vocorum.keyboard-height.${innerWidth}`))).toBe('328')
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      // Let the overlay start its own dismissal. Hold the moving foot while
      // pressing Enter, after the shell has already announced zero coverage.
      await p.evaluate(() => document.documentElement.style.setProperty('--kb-duration', '1s'))
      await cover(p, 0)
      await p.waitForFunction(() => {
        const el = document.querySelector('.split-panel .composer textarea')!
        const gap = innerHeight - el.getBoundingClientRect().bottom
        if (gap < 30 || gap > 100) return false
        const moves = document.getAnimations().filter(a => a.id === 'kb-move')
        for (const a of moves) a.pause()
        return moves.length > 0
      })
      await shot('dismissing')
      await send('Left 手紙\n right')
      await p.evaluate(() => { for (const a of document.getAnimations()) if (a.id === 'kb-move') a.finish() })
      await expect.poll(() => room(main)).toBeLessThan(64)
      expect(await room(box)).toBeLessThan(64)
    } finally { await p.context().close() }
  }, 20_000)
}
