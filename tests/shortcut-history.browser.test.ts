// Exercise genuine browser traversal, including the transient switcher and
// Add entries. Only the first hash notification is deferred in the race case.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const dist = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(dist, 'index.html')))
const origin = 'http://127.0.0.1:9876'
const me = { id: '810001', username: 'Reader', bot: false }, guild = { id: '810003', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
const parent = { id: '810010', guild_id: guild.id, name: 'work', type: 0, permissions: '1099511627775', position: 0 }
const thread = { ...parent, id: '810020', name: 'Review changes', type: 11, parent_id: parent.id, thread_metadata: { archived: false } }
const other = { ...parent, id: '810030', name: 'website', position: 1 }
const first = `#/c/${thread.id}`, second = `#/c/${other.id}`
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath }) })
afterAll(async () => { await browser?.close() })

for (const theme of ['vocorum', 'dark']) for (const delayed of [false, true]) {
  test.skipIf(!ready)(`switcher and Add leave one route each way with ${delayed ? 'deferred' : 'normal'} hash delivery ${theme}`, async () => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0' })
    p.setDefaultTimeout(3500)
    const posts: string[] = [], uploads: string[] = []
    let release!: () => void
    const upload = new Promise<void>(resolve => { release = resolve })
    try {
      await p.addInitScript(({ theme, delayed, second }) => {
        localStorage.setItem('theme', theme)
        Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => false, transformCallback: () => 1, unregisterCallback: () => {} } })
        if (!delayed) return
        // Install before the app's listeners. The actual URL, popstate and
        // history methods are live; only the queued notification is held.
        window.addEventListener('hashchange', function hold(e) {
          if (new URL(e.newURL).hash !== second) return
          window.removeEventListener('hashchange', hold, true)
          e.stopImmediatePropagation()
          document.documentElement.dataset.hashPending = ''
          window.addEventListener('deliver-hash', () => {
            window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: e.oldURL, newURL: e.newURL }))
          }, { once: true })
        }, true)
      }, { theme, delayed, second })
      await p.routeWebSocket('**/*', ws => ws.send(JSON.stringify({ t: 'HELLO', s: 1, d: {} })))
      await p.route('**/*', async r => {
        const req = r.request(), url = new URL(req.url()), key = url.pathname
        if (url.origin !== origin) return r.abort()
        if (key === '/app/info') return r.fulfill({ json: { platform: 'windows', version: '0.2.70', paired: true, signedOut: false, origin, features: [] } })
        if (!key.startsWith('/client/')) {
          const asset = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
          return asset.startsWith(dist + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
        }
        if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
        if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
        if (key === '/client/state') return r.fulfill({ json: {
          me, device, guild, guilds: [guild], bot: { id: '810004' }, users: [me], channels: [parent, other], threads: [thread], read: {},
          features: ['message-nonce'], favourites: [], machines: [], commands: [], roles: [], members: [],
        } })
        if (key === '/client/uploads') {
          uploads.push(req.postDataBuffer()!.toString())
          await upload
          return r.fulfill({ json: { id: '810101', filename: 'only-here.txt', size: 19, url: '/attachments/810101/only-here.txt' } })
        }
        if (req.method() === 'POST' && key.endsWith('/messages')) posts.push(key)
        return r.fulfill({ json: { messages: [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
      })
      await p.goto(`${origin}/${first}`)
      const box = p.locator('.composer textarea').first()
      const file = p.locator('.upload-tile[aria-label="only-here.txt"]')
      const back = p.getByRole('button', { name: 'Go back', exact: true })
      const forward = p.getByRole('button', { name: 'Go forward', exact: true })
      await box.fill('Private draft')
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'only-here.txt', mimeType: 'text/plain', buffer: Buffer.from('Original attachment') })
      await file.waitFor()
      expect(await back.isDisabled()).toBe(true)
      const events = await p.evaluateHandle(() => {
        const moves: number[] = []
        const go = history.go.bind(history)
        history.go = d => { moves.push(d ?? 0); go(d) }
        const current = () => [location.hash, history.state?.layers?.length ?? 0]
        const pops: ReturnType<typeof current>[] = []
        window.addEventListener('popstate', () => pops.push(current()))
        return () => ({ moves, current: current(), pops })
      })
      const state = () => events.evaluate(read => read())
      await box.focus()
      await p.keyboard.press('Control+k')
      await p.locator('.switcher input').fill('website')
      await p.locator('.switcher-item.picked', { hasText: 'website' }).waitFor()
      await p.keyboard.press('Enter')
      await expect.poll(() => box.inputValue(), { timeout: 2500 }).toBe('')
      expect(await file.count()).toBe(0)
      await box.fill('Second draft')
      await p.getByRole('button', { name: 'Add to message' }).first().press('Enter')
      await p.getByRole('menuitem', { name: 'Upload a File', exact: true }).waitFor()
      expect((await state()).current).toEqual([second, 1])
      await p.keyboard.press('Control+[')
      await p.locator('.sheet').waitFor({ state: 'detached' })
      await expect.poll(async () => (await state()).current).toEqual([second, 0])
      const closed = await state()
      expect(closed.moves).toEqual([])
      expect(closed.pops.at(-1)).toEqual([second, 0])
      if (delayed) await p.locator('html[data-hash-pending]').waitFor({ state: 'attached' })
      expect(await box.inputValue()).toBe('Second draft')
      release()
      await p.keyboard.press('Alt+ArrowLeft')
      if (delayed) await p.evaluate(() => window.dispatchEvent(new Event('deliver-hash')))
      expect.soft((await state()).moves).toEqual([-1])
      await expect.poll(() => box.inputValue(), { timeout: 2500 }).toBe('Private draft')
      await expect.poll(async () => (await state()).current).toEqual([first, 0])
      expect(await file.count()).toBe(1)
      await p.keyboard.press('Alt+ArrowRight')
      await expect.poll(() => box.inputValue(), { timeout: 2500 }).toBe('Second draft')
      expect(await file.count()).toBe(0)
      expect((await state()).current).toEqual([second, 0])
      expect((await state()).moves).toEqual([-1, 1])
      expect(await back.isEnabled()).toBe(true)
      expect(await forward.isDisabled()).toBe(true)
      expect(uploads).toEqual(['Original attachment'])
      expect(posts).toEqual([])
    } finally { release(); await p.context().close() }
  }, 20_000)
}
