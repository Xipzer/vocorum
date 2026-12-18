// What the chat shows stays on screen, in the same mount, while the chat reads again: across a
// reconnect and an access check that keeps access. The held-edit row of a deleted message, a
// media gallery, a picture and a poll each go only once the hub says access is gone. Every
// animation frame is sampled, so a blink or a remount (a retired lightbox, a reset poll) of one
// frame fails.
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
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="blue"/></svg>'
const picture = (n: string) => ({ id: n, filename: `photo${n}.png`, url: `/attachments/${n}/photo${n}.png`, width: 320, height: 180, size: svg.length, content_type: 'image/png' })
const poll = { question: { text: 'Which build tonight?' }, answers: [{ answer_id: 1, poll_media: { text: 'Release' } }, { answer_id: 2, poll_media: { text: 'Preview' } }],
  expiry: '2099-01-01T00:00:00.000+00:00', allow_multiselect: false, layout_type: 1, results: { is_finalized: false, answer_counts: [{ id: 1, count: 2, me_voted: false }, { id: 2, count: 1, me_voted: false }] } }
const row = (n: string, extra: object) => ({ id: n, author: me, channel_id: channel.id, type: 0, content: '', timestamp: '2026-11-02T09:50:00.000+00:00', edited_timestamp: null, attachments: [], embeds: [], mentions: [], ...extra })
const others = [
  row('320011', { flags: 1 << 15, attachments: [picture('62')], components: [{ type: 12, items: [{ media: { url: 'attachment://photo62.png' }, description: 'Gallery caption' }] }] }),
  row('320012', { content: 'A picture', attachments: [picture('63')] }),
  row('320013', { poll }),
]
const targets = { edit: '.send-waiting', gallery: '#m-320011 .gallery', picture: '#m-320012 .attachments', poll: '#m-320013 .poll' }
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath }) })
afterAll(async () => { await browser?.close() })

for (const change of ['reconnect', 'access kept', 'access dropped'] as const) {
  test.skipIf(!ready)(`shown rows stay in place across ${change}`, async () => {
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
        if (key.startsWith('/attachments/')) return r.fulfill({ contentType: 'image/svg+xml', body: svg })
        if (key.endsWith('/poll')) return r.fulfill({ json: poll })
        if (!key.startsWith('/client/')) {
          const asset = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
          return asset.startsWith(dist + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
        }
        if (hold && req.method() === 'GET' && hold.paths.test(key)) { hold.seen.push(key); await hold.gate }
        if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
        if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
        if (key === '/client/state') return r.fulfill({ json: {
          me, device, guild, guilds: [guild], bot: { id: '320004' }, users: [me], channels: readable ? [{ ...channel, permissions: String(1024 + 65536 + 2048) }] : [],
          threads: [], read: {}, features: [], favourites: [], machines: [], commands: [], roles: [], members: [],
        } })
        if (key === `/client/channels/${channel.id}/messages/${id}` && req.method() === 'PATCH') {
          patches++
          await patchHeld
          return r.fulfill({ status: 404, json: { message: 'Unknown message' } })
        }
        return r.fulfill({ json: { messages: key.endsWith('/messages') ? [...(present ? [message] : []), ...others].sort((a, b) => b.id.localeCompare(a.id)) : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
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
      for (const sel of Object.values(targets).slice(1)) await p.locator(sel).first().waitFor()

      // Sample every target on every frame from here on: shown (the element seen at the start),
      // remounted (another element in its place) or absent.
      await p.evaluate(targets => {
        const w = window as unknown as { frames_: Record<string, string[]> }
        const first = new Map(Object.entries(targets).map(([name, sel]) => [name, document.querySelector(sel)]))
        w.frames_ = Object.fromEntries(Object.keys(targets).map(name => [name, []]))
        const look = () => {
          for (const [name, sel] of Object.entries(targets)) {
            const el = document.querySelector(sel) as HTMLElement | null
            const now = !el?.checkVisibility() ? 'absent' : el === first.get(name) ? 'shown' : 'remounted'
            if (w.frames_[name]!.at(-1) !== now) w.frames_[name]!.push(now)
          }
          requestAnimationFrame(look)
        }
        look()
      }, targets)
      const frames = () => p.evaluate(() => (window as unknown as { frames_: Record<string, string[]> }).frames_)
      const all = (states: string[]) => Object.fromEntries(Object.keys(targets).map(name => [name, states]))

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
      expect(during).toEqual(all(['shown']))
      if (change === 'access dropped') {
        // Shown throughout the check; gone once the hub no longer lists the channel for this person.
        await expect.poll(frames).toEqual(all(['shown', 'absent']))
      } else {
        expect(await frames()).toEqual(all(['shown']))
        expect(await composer.isVisible()).toBe(true)
      }
    } finally { await p.close() }
  }, 40_000)
}
