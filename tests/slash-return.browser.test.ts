// The app overlay, including its fine-pointer layout. No hub or bot: all
// assets, shell events, uploads and command receipts are local to the test.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Locator, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { plainText } from '../web/src/command-text.ts'
import { behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'

const ready = behaviour && engine === 'chromium'
const origin = 'http://127.0.0.1:9876'
const device = { id: 'local', name: 'Fixture' }, guild = { id: '610001', name: 'Example' }
const me = { id: '610002', username: 'Reader', bot: false }
const channel = { id: '610010', guild_id: guild.id, name: 'general', type: 0, permissions: '1099511627775', position: 0 }
const thread = { ...channel, id: '610020', name: 'Test pane', type: 11, parent_id: channel.id, thread_metadata: { archived: false } }
const file = { name: 'data.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 13, 10, 255, 12, 0]) }
const sample = { id: '610030', name: 'fixture-form', description: 'Synthetic form', options: [
  { name: 'kind', type: 3, required: true, description: 'Kind', choices: [{ name: 'Small', value: 's' }, { name: 'Large', value: 'l' }] },
  { name: 'note', type: 3, required: true, description: 'Caption' },
  { name: 'file', type: 11, required: true, description: 'Source' },
] }
const empty = { id: '610031', name: 'fixture-empty', description: 'Without arguments', options: [] }
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

const range = (box: Locator) => box.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])
const frames = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
// The shell decides whether a keyboard is open before rounding its cover.
const cover = (p: Page, points: number) => p.evaluate(raw => {
  const r = document.documentElement, open = raw >= 120
  r.style.setProperty('--kb-height', `${open ? Math.round(raw) : 0}px`)
  r.style.setProperty('--kb-cover', `${Math.round(raw)}px`)
  r.dataset.kb = open ? 'open' : 'closed'
  window.dispatchEvent(new Event('vocorum:viewport'))
}, points)

async function split(p: Page, theme: string, name: string) {
  const ctx = p.context(), actions: unknown[] = [], uploads: Buffer[] = []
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
      me, device, guild, guilds: [guild], bot: { id: '610003' }, users: [me], channels: [channel], threads: [thread],
      commands: [sample, empty], read: {}, features: [], favourites: [], machines: [], roles: [], members: [],
    } })
    if (key === '/client/uploads' && req.method() === 'POST') {
      uploads.push(req.postDataBuffer()!)
      return r.fulfill({ json: { id: '610040', filename: file.name, size: file.buffer.length, content_type: file.mimeType } })
    }
    if (req.method() === 'POST' && /\/(commands|interactions|messages)$/.test(key)) {
      actions.push({ key, body: req.postDataJSON() })
      return r.fulfill({ json: { acknowledged: true, interactionId: '610050', type: 5, data: {} } })
    }
    return r.fulfill({ json: { messages: key === `/client/channels/${channel.id}/messages` ? [message] : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await iosApp(ctx, origin, 'tablet')
  await p.addInitScript(t => {
    localStorage.setItem('theme', t)
    // Observe the browser's confirming key before the app shields its layers.
    window.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.isComposing && e.target instanceof HTMLTextAreaElement) {
        e.target.setAttribute('data-test-confirm', String(e.isTrusted))
      }
    }, true)
  }, theme)
  await p.goto(`${origin}/#/c/${channel.id}`)
  await overlayOn(p)
  const main = p.locator('.chat:not(.split) .composer textarea').first()
  await main.fill('Main stays here')
  await main.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 10, 'backward'))
  await p.locator('.thread-card').first().click()
  const pane = p.locator('.split-panel .chat'), box = pane.locator('.composer textarea')
  const run = pane.getByRole('button', { name: 'Run command' })
  const shot = async (stage: string) => {
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${name}-${stage}.png`) })
  }
  const pick = async (command: string) => {
    await box.fill(`/${command}`)
    await pane.getByRole('listbox', { name: 'Commands' }).getByRole('option', { selected: true }).first().waitFor()
    await p.keyboard.press('Enter')
  }
  const check = async (command: string, options: unknown[]) => {
    await expect.poll(() => actions.length).toBe(1)
    await expect.poll(() => box.inputValue()).toBe('')
    await frames(p)
    // Each run carries its saved attempt's identity (api.command), new for every fresh form.
    expect(actions).toEqual([{ key: '/client/commands', body: { channelId: thread.id, name: command, options, attempt: expect.any(String) } }])
    expect(uploads).toEqual(options.length ? [file.buffer] : [])
    expect(await main.inputValue()).toBe('Main stays here')
    expect(await range(main)).toEqual([5, 10, 'backward'])
    expect(await p.evaluate(() => scrollY)).toBe(0)
  }
  // What is in the box, with ordinary spaces for the room round its chips.
  const words = async () => plainText(await box.inputValue())
  return { pane, box, words, run, actions, uploads, shot, pick, check }
}

for (const theme of ['vocorum', 'dark']) {
  const page = async (touch = false) => {
    const p = await browser.newPage({ viewport: { width: 1376, height: 1032 }, isMobile: touch, hasTouch: touch, userAgent: IOS_USER_AGENT.tablet, serviceWorkers: 'block', reducedMotion: 'reduce' })
    p.setDefaultTimeout(3500)
    return p
  }
  test.skipIf(!ready)(`Run takes the word that is still under way along (${theme})`, async () => {
    const p = await page(true)
    try {
      const { pane, box, words, run, uploads, pick, check } = await split(p, theme, 'under-way')
      await pick(sample.name)
      const list = pane.getByRole('listbox', { name: 'kind' })
      await list.waitFor()
      await p.keyboard.press('ArrowUp')
      await p.keyboard.press('Enter')
      await list.waitFor({ state: 'detached' })
      await p.keyboard.insertText('old')
      await pane.locator('.slash-command input[data-option="file"]').setInputFiles(file)
      await expect.poll(() => uploads.length).toBe(1)
      await expect.poll(() => pane.locator('.slash-head-line').innerText()).not.toMatch(/^Uploading/)
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.indexOf('old'), el.value.indexOf('old') + 3))
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.imeSetComposition', { text: 'やま', selectionStart: 2, selectionEnd: 2 })
      expect(await words()).toContain('note: やま')
      await run.click()
      await check(sample.name, [{ name: 'kind', type: 3, value: 'l' }, { name: 'note', type: 3, value: 'やま' }, { name: 'file', type: 11, value: '610040' }])
    } finally { await p.context().close() }
  }, 20_000)
  for (const mode of ['fine', 'touch', 'dismiss'] as const) test.skipIf(!ready)(`slash choice, IME and file await one authorised action in the split ${mode} ${theme}`, async () => {
    const p = await page(mode === 'touch')
    try {
      const { pane, box, words, run, actions, uploads, shot, pick, check } = await split(p, theme, mode)
      expect(await p.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(mode === 'touch')
      await cover(p, 64)
      await pick(sample.name)
      const list = pane.getByRole('listbox', { name: 'kind' })
      await list.waitFor()
      await cover(p, 328)
      await p.keyboard.press('ArrowUp')
      expect(await list.getByRole('option', { selected: true }).innerText()).toContain('Large')
      await p.keyboard.press('Enter')
      await list.waitFor({ state: 'detached' })
      expect(await words()).toBe('/fixture-form kind: Large note: ')
      await p.keyboard.insertText('old')
      await pane.locator('.slash-command input[data-option="file"]').setInputFiles(file)
      await expect.poll(() => uploads.length).toBe(1)
      await expect.poll(() => pane.locator('.slash-head-line').innerText()).not.toMatch(/^Uploading/)
      if (mode === 'dismiss') await cover(p, 64)
      await box.evaluate((el: HTMLTextAreaElement) => {
        const pos = el.value.indexOf('old')
        el.setSelectionRange(pos, pos + 3, 'backward')
        el.addEventListener('compositionstart', e => el.setAttribute('data-test-start', String(e.isTrusted)), { once: true })
        el.addEventListener('compositionend', e => el.setAttribute('data-test-end', e.data), { once: true })
      })
      expect(await box.evaluate(el => el === document.activeElement)).toBe(true)
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.imeSetComposition', { text: 'やま', selectionStart: 2, selectionEnd: 2 })
      expect(await box.getAttribute('data-test-start')).toBe('true')
      expect(await words()).toContain('note: やま file: data.bin')
      await p.keyboard.press('Control+Shift+u')
      expect(await p.getByRole('menuitem').count()).toBe(0)
      // The IME consumes Return's character and commits its candidate instead.
      const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...enter })
      expect(await box.getAttribute('data-test-confirm')).toBe('true')
      await cdp.send('Input.insertText', { text: '山' })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter })
      expect(await box.getAttribute('data-test-end')).toBe('山')
      const filled = '/fixture-form kind: Large note: 山 file: data.bin '
      expect(await words()).toBe(filled)
      const cursor = await range(box)
      await p.keyboard.press('Shift+Enter')
      expect(await words()).toBe(filled)
      expect(actions).toEqual([])
      if (mode === 'dismiss') await cover(p, 328)
      await shot('filled')
      if (mode === 'dismiss') {
        await p.emulateMedia({ reducedMotion: 'no-preference' })
        await p.evaluate(() => document.documentElement.style.setProperty('--kb-duration', '1s'))
        await cover(p, 119.5)
        await p.waitForFunction(() => {
          const box = document.querySelector('.split-panel .composer textarea')!
          const gap = innerHeight - box.getBoundingClientRect().bottom
          if (gap < 160 || gap > 300) return false
          const moves = document.getAnimations().filter(a => a.id === 'kb-move')
          for (const a of moves) a.pause()
          return moves.length > 0
        })
        expect(await run.count()).toBe(0)
        await shot('moving')
        await p.keyboard.down('Enter')
        await p.keyboard.down('Enter')
        await p.keyboard.up('Enter')
        await p.evaluate(() => { for (const a of document.getAnimations()) if (a.id === 'kb-move') a.finish() })
        expect(await box.evaluate(el => innerHeight - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(120)
        expect(await p.evaluate(() => localStorage.getItem(`vocorum.keyboard-height.${innerWidth}`))).toBe('328')
      } else {
        await p.keyboard.press('Enter')
        await frames(p)
        await shot('return')
        expect.soft(actions).toEqual([])
        expect(await words()).toBe(filled)
        expect(await range(box)).toEqual(cursor)
        expect(await run.isVisible()).toBe(true)
        await run.click()
      }
      await check(sample.name, [{ name: 'kind', type: 3, value: 'l' }, { name: 'note', type: 3, value: '山' }, { name: 'file', type: 11, value: '610040' }])
    } finally { await p.context().close() }
  }, 20_000)

  for (const soft of [true, false]) test.skipIf(!ready)(`slash picker without arguments respects ${soft ? 'software Return' : 'hardware Enter'} in a fine-pointer overlay ${theme}`, async () => {
    const p = await page()
    try {
      const { box, run, actions, pick, shot, check } = await split(p, theme, soft ? 'soft' : 'bar')
      await cover(p, soft ? 328 : 64)
      await pick(empty.name)
      await frames(p)
      await shot('pick')
      expect.soft(actions).toEqual([])
      expect(await box.inputValue()).toBe('/fixture-empty ')
      expect(await run.count()).toBe(soft ? 1 : 0)
      await p.keyboard.press('Enter')
      if (soft) {
        await frames(p)
        expect.soft(actions).toEqual([])
        await cover(p, 64)
        await expect.poll(() => run.count()).toBe(0)
        await cover(p, 328)
        await run.click()
      }
      await check(empty.name, [])
    } finally { await p.context().close() }
  }, 15_000)
}
