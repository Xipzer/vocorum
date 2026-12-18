// A held edit whose message was deleted keeps its recovery row on screen while the chat reads
// again: across a reconnect and an access check that keeps access. The row goes only once the
// hub says access is gone. Every animation frame is sampled, so a blink of one frame fails.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Route, type WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const dist = process.env['FOLD_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(dist, 'index.html')))
const origin = 'http://127.0.0.1:9876'
const guild = { id: '320001', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
const me = { id: '320002', username: 'Writer', bot: false }
const channel = { id: '320010', guild_id: guild.id, name: 'notes', type: 0, position: 0 }
const id = '320020', notice = 'Original message was deleted'
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath }) })
afterAll(async () => { await browser?.close() })

for (const change of ['reconnect', 'access kept', 'access dropped'] as const) {
  test.skipIf(!ready)(`deleted-message edit row across ${change}`, async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
    p.setDefaultTimeout(5000)
    let socket: WebSocketRoute | undefined, seq = 1, patches = 0, readable = true, present = true, hellos = 0
    const message = { id, author: me, channel_id: channel.id, type: 0, content: 'Original message', timestamp: '2026-11-02T10:00:00.000+00:00', edited_timestamp: null, attachments: [], embeds: [], mentions: [] }
    const event = (t: string, d: object) => socket!.send(JSON.stringify({ t, d, s: ++seq }))
    // While `hold` is set, the reads it names wait for it: a slow hub, made exact.
    let hold: { paths: RegExp; gate: Promise<void>; seen: string[] } | null = null
    let patched!: () => void
    const patchHeld = new Promise<void>(resolve => { patched = resolve })
    try {
      await p.routeWebSocket('**/*', ws => { socket = ws; hellos++; event('HELLO', {}) })
      await p.route('**/*', async (r: Route) => {
        const req = r.request(), url = new URL(req.url()), key = url.pathname
        if (url.origin !== origin) return r.abort()
        if (!key.startsWith('/client/')) {
          const asset = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
          return asset.startsWith(dist + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
        }
        if (hold && req.method() === 'GET' && hold.paths.test(key)) { hold.seen.push(key); await hold.gate }
        if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
        if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
        if (key === '/client/state') return r.fulfill({ json: {
          me, device, guild, guilds: [guild], bot: { id: '320004' }, users: [me], channels: [{ ...channel, permissions: String(readable ? 1024 + 65536 + 2048 : 0) }],
          threads: [], read: {}, features: [], favourites: [], machines: [], commands: [], roles: [], members: [],
        } })
        if (key === `/client/channels/${channel.id}/messages/${id}` && req.method() === 'PATCH') {
          patches++
          await patchHeld
          return r.fulfill({ status: 404, json: { message: 'Unknown message' } })
        }
        return r.fulfill({ json: { messages: present && key.endsWith('/messages') ? [message] : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
      })
      await p.goto(`${origin}/#/c/${channel.id}`)
      const composer = p.locator('.composer textarea').first(), row = p.locator(`#m-${id}`)
      await row.waitFor()
      // The author's correction is held in flight while another window deletes the message.
      await composer.press('ArrowUp')
      await row.locator('.edit-box textarea').fill('Author correction')
      await row.locator('.edit-box textarea').press('Enter')
      await expect.poll(() => patches).toBe(1)
      present = false
      event('MESSAGE_DELETE', { channel_id: channel.id, id })
      await row.waitFor({ state: 'detached' })
      const answered = p.waitForResponse(r => r.request().method() === 'PATCH')
      patched()
      await answered
      const shown = p.getByText(notice, { exact: true })
      await shown.waitFor()

      // Sample the row on every frame from here on.
      await p.evaluate(text => {
        const w = window as unknown as { frames_: string[]; stopFrames: boolean }
        w.frames_ = []
        const look = () => {
          const el = [...document.querySelectorAll('.send-waiting span')].find(e => e.textContent === text) as HTMLElement | undefined
          const now = el?.checkVisibility() ? 'shown' : 'absent'
          if (w.frames_.at(-1) !== now) w.frames_.push(now)
          if (!w.stopFrames) requestAnimationFrame(look)
        }
        look()
      }, notice)
      const frames = () => p.evaluate(() => (window as unknown as { frames_: string[] }).frames_)

      let open!: () => void
      const gate = new Promise<void>(resolve => { open = resolve })
      if (change === 'reconnect') {
        hold = { paths: /^\/client\/(state|channels\/\d+\/messages)$/, gate, seen: [] }
        const before = hellos
        await socket!.close()
        await expect.poll(() => hellos, { timeout: 15_000 }).toBeGreaterThan(before)
      } else {
        readable = change === 'access kept'
        hold = { paths: /^\/client\/state$/, gate, seen: [] }
        event('ACCESS_CHANGED', { guild_id: guild.id })
      }
      // The reads are waiting at the hub: hold them across several frames.
      await expect.poll(() => hold!.seen.length).toBeGreaterThan(0)
      await p.waitForTimeout(250)
      const during = await frames()
      const landed = p.waitForResponse(r => r.url().endsWith('/client/state'))
      open()
      await landed
      await p.waitForTimeout(250)
      if (change === 'access dropped') {
        // Shown throughout the check; gone once the hub says the channel cannot be read.
        expect(during).toEqual(['shown'])
        await expect.poll(frames).toEqual(['shown', 'absent'])
      } else {
        expect(during).toEqual(['shown'])
        expect(await frames()).toEqual(['shown'])
        expect(await composer.isVisible()).toBe(true)
      }
    } finally { await p.close() }
  }, 40_000)
}
