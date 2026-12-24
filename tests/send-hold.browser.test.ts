// Real Chromium touch sequences. The thread, audio source, uploads, events and
// receipts all end here. No microphone or running hub is involved.
import { ACCENT_PRESETS } from '../web/src/accent.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'
import { finger } from './touch-kit.ts'

const ready = behaviour && engine === 'chromium'
const origin = 'http://127.0.0.1:9876', permissions = '1099511627775'
const me = { id: '750001', username: 'Writer', bot: false }, guild = { id: '750003', name: 'Example', permissions }, device = { id: 'local', name: 'Fixture' }
const room = { id: '750010', guild_id: guild.id, name: 'notes', type: 0, permissions, position: 0 }
const thread = { ...room, id: '750020', name: 'Test', type: 11, parent_id: room.id, thread_metadata: { archived: false } }
const session = { id: thread.id, title: thread.name, state: 'busy', since: Date.now(), sendChoice: true }
const words = 'First press 山', samples = Buffer.alloc(2048, 13)
const row = (i: number) => ({ id: String(750100 + i), channel_id: thread.id, author: me, timestamp: new Date(1700000000000 + i * 1000).toISOString(), type: 0, content: `Line ${i}`, mentions: [], attachments: [], embeds: [] })
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

async function phone(theme: string, voice: boolean | 'mic' = false, reduce = false, pending = false, accent?: string) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: IOS_USER_AGENT.phone, reducedMotion: reduce ? 'reduce' : 'no-preference', serviceWorkers: 'block' })
  const p = await ctx.newPage()
  p.setDefaultTimeout(3000)
  const posts: { content: string; delivery?: string; nonce: string; voice?: boolean; attachmentIds?: string[] }[] = [], uploads: Buffer[] = [], errors: string[] = []
  let socket: WebSocketRoute, seq = 0, allow!: () => void
  const held = new Promise<void>(resolve => { allow = resolve })
  const event = (t: string, d: unknown) => socket.send(JSON.stringify({ t, d, s: ++seq }))
  p.on('pageerror', e => errors.push(e.message))
  await ctx.addInitScript(({ t, pending, accent }) => {
    localStorage.setItem('theme', t)
    if (accent) localStorage.setItem('accentColour', accent)
    navigator.mediaDevices.getUserMedia = async () => {
      if (pending) await new Promise<void>(resolve => window.addEventListener('fixture-ready', () => resolve(), { once: true }))
      // A granted microphone needs a live track. The recorder must reject
      // an empty stream, even when the fixture supplies encoded chunks.
      return new AudioContext().createMediaStreamDestination().stream
    }
    Object.defineProperty(window, 'MediaRecorder', { value: class {
      static isTypeSupported() { return true }
      state = 'inactive'
      mimeType = 'audio/webm'
      ondataavailable?: (e: { data: Blob }) => void
      onstop?: () => void
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob([new Uint8Array(2048).fill(13)], { type: this.mimeType }) })
        queueMicrotask(() => this.onstop?.())
      }
    } })
  }, { t: theme, pending, accent })
  await ctx.routeWebSocket('**/*', ws => { socket = ws; event('HELLO', {}) })
  await ctx.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) { errors.push(url.hostname); return r.abort() }
    if (!key.startsWith('/client/') && !key.startsWith('/app/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild, guilds: [guild], bot: { id: '750004' }, users: [me], channels: [room], threads: [thread], read: {},
      features: ['delivery', 'message-nonce'], favourites: [], machines: [], commands: [], roles: [], members: [], tips: { 'send-ways': 3 },
    } })
    if (key === '/client/overview') return r.fulfill({ json: { sessions: [session], machines: [] } })
    if (req.method() === 'POST' && key === '/client/uploads') {
      const form = await new Response(new Uint8Array(req.postDataBuffer()!), { headers: { 'content-type': req.headers()['content-type']! } }).formData()
      for (const part of form.values()) if (typeof part !== 'string') uploads.push(Buffer.from(await part.arrayBuffer()))
      await held
      return r.fulfill({ json: { id: '750030', filename: 'note.webm', size: samples.length, url: '/attachments/750030/note.webm' } })
    }
    if (req.method() === 'POST' && key.endsWith('/messages')) {
      const body = req.postDataJSON()
      posts.push(body)
      return r.fulfill({ json: { ...row(101 + posts.length), ...body, timestamp: new Date().toISOString() } })
    }
    if (!['GET', 'HEAD'].includes(req.method()) && !['/client/read', '/client/telemetry'].includes(key) && !key.startsWith('/client/tips/')) errors.push(key)
    return r.fulfill({ json: { messages: key.endsWith('/messages') ? Array.from({ length: 40 }, (_, i) => row(i)) : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await iosApp(ctx, origin, 'phone')
  await p.goto(`${origin}/#/c/${thread.id}`)
  await overlayOn(p)
  const frames = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const field = p.locator('.composer textarea').first(), send = p.getByRole('button', { name: voice ? 'Send voice message' : 'Send', exact: true })
  await field.waitFor()
  event('SESSION_STATE', { ...session, name: thread.name, server_time_ms: Date.now() })
  const mic = p.getByRole('button', { name: 'Record a voice message' })
  if (voice === 'mic') await mic.waitFor()
  else if (voice) await mic.press('Enter')
  else await field.fill(words)
  if (voice !== 'mic') await (pending ? send : p.getByRole('button', { name: 'Send, queued until this run ends' })).waitFor({ state: 'attached' })
  await frames()
  const cdp = await ctx.newCDPSession(p)
  const at = await (voice === 'mic' ? mic : send).evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...touchPoints: { x: number; y: number; id?: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  const down = () => touch('touchStart', at), up = () => touch('touchEnd')
  const menu = p.getByRole('menu', { name: 'Send as' })
  const move = async (way: string) => {
    const target = menu.locator(`[data-way=${way}]`)
    const pos = await target.evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.right - 32, y: r.top + r.height / 2 } })
    await touch('touchMove', pos)
    await frames()
  }
  const shot = async (name: string) => {
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${voice ? 'voice' : 'text'}-${name}.png`) })
  }
  const close = async () => { allow(); await ctx.close(); expect(errors).toEqual([]) }
  const incoming = () => event('MESSAGE_CREATE', { ...row(90), timestamp: new Date().toISOString(), content: 'A new line' })
  return { p, down, up, at, touch, frames, menu, move, send, field, posts, uploads, allow, shot, close, incoming }
}

const pairs = process.env['MOTION_PAIRS']
type Phone = Awaited<ReturnType<typeof phone>>
const centre = async (f: Phone, selector: string) => f.p.locator(selector).evaluate(el => {
  const r = el.getBoundingClientRect()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
})
async function once(f: Phone, way: string) {
  await expect.poll(() => f.uploads.length).toBe(1)
  expect(f.posts).toEqual([])
  f.allow()
  await expect.poll(() => f.posts.length).toBe(1)
  await f.frames()
  expect(f.uploads).toEqual([samples])
  expect(f.posts).toHaveLength(1)
  expect(f.posts[0]).toMatchObject({ voice: true, attachmentIds: ['750030'], nonce: expect.stringMatching(/^\d+$/) })
  expect(f.posts[0]!.delivery).toBe(way === 'interrupt' ? undefined : way)
}

// The words in the box went once, this way.
async function typed(f: Phone, way: string) {
  await expect.poll(() => f.posts.length).toBe(1)
  await f.frames()
  expect(f.posts).toHaveLength(1)
  expect(f.posts[0]).toMatchObject({ content: words, delivery: way })
  expect(await f.field.inputValue()).toBe('')
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`slow lock reversals keep one lock and the lower arrow ${theme}`, async () => {
    const f = await phone(theme, 'mic')
    try {
      const original = await f.p.locator('.mic').elementHandle()
      await f.down(); await f.p.locator('.recording-label[aria-busy=false]').waitFor()
      const trace = []
      for (const dy of [0, 24, 47, 49, 56, 60, 68, 71, 72, 73, 72, 71, 64, 60, 54, 48, 41, 65, 72, 78, 71, 50, 0]) {
        await f.touch('touchMove', { x: f.at.x, y: f.at.y - dy }); await f.frames()
        const state = await f.send.evaluate((el, initial) => {
          const opacity = (s: string) => +getComputedStyle(document.querySelector(s)!).opacity
          const r = el.getBoundingClientRect(), color = getComputedStyle(el).color
          return { y: r.y + r.height / 2, open: opacity('.rec-pill'), shut: opacity('.rec-shut'), color,
            visible: el.querySelectorAll('svg').length === 1 && !color.startsWith('rgba('), same: initial === el,
            over: !!document.querySelector('.rec-lock.on'), tip: document.querySelector('.rec-tip')!.textContent }
        }, original)
        trace.push({ dy, ...state })
        if (pairs && [60, 72].includes(dy)) await f.p.screenshot({ path: path.join(pairs, `turn-${theme}-${trace.length}.png`) })
      }
      const bin = await centre(f, '.rec-trash')
      await f.touch('touchMove', { x: bin.x, y: bin.y - 25 }); await f.frames()
      const cancel = await f.send.evaluate(el => ({ y: el.getBoundingClientRect().y + el.clientHeight / 2, background: getComputedStyle(el).backgroundColor,
        over: !!document.querySelector('.rec-trash.over'), tip: document.querySelector('.rec-tip')!.textContent }))
      if (pairs) {
        fs.writeFileSync(path.join(pairs, `motion-${theme}.json`), JSON.stringify({ origin: f.at, trace, cancel }))
        await f.p.screenshot({ path: path.join(pairs, `cancel-${theme}.png`) })
      }
      await f.up(); await f.frames()
      expect(f.uploads).toEqual([]); expect(f.posts).toEqual([])
      expect.soft(trace.every(x => x.same && x.over === (x.dy >= 72))).toBe(true)
      expect.soft(trace.every(x => x.visible && Math.abs(x.y - f.at.y) <= 1)).toBe(true)
      expect.soft(trace.every(x => x.open === Number(!x.over) && x.shut === Number(x.over))).toBe(true)
      expect.soft(cancel.over).toBe(true)
      expect.soft(Math.abs(cancel.y - f.at.y)).toBeLessThanOrEqual(1)
      expect.soft(cancel.background).toBe('rgba(0, 0, 0, 0)')
    } finally { await f.close() }
  })

  for (const settle of [true, false]) test.skipIf(!ready)(`bin release follows keyboard settling ${settle} ${theme}`, async () => {
    const f = await phone(theme, 'mic')
    try {
      if (settle) { await f.field.tap(); await appKeyboard(f.p, 268); await f.p.waitForTimeout(350) }
      const start = await centre(f, '.mic')
      await f.touch('touchStart', start)
      await f.p.locator('.recording-label[aria-busy=false]').waitFor()
      await f.touch('touchMove', { x: start.x - 36, y: start.y }); await f.frames()
      const first = await centre(f, '.rec-trash')
      if (settle) await appKeyboard(f.p, 0)
      await f.p.waitForTimeout(380)
      const last = await centre(f, '.rec-trash')
      await f.touch('touchMove', last); await f.frames()
      const tip = await f.p.locator('.rec-tip').textContent()
      if (pairs) await f.p.screenshot({ path: path.join(pairs, `bin-${settle}-${theme}.png`) })
      await f.up(); await f.p.waitForTimeout(160)
      if (pairs) fs.writeFileSync(path.join(pairs, `bin-${settle}-${theme}.json`), JSON.stringify({ first, last, tip, uploads: f.uploads.length }))
      if (settle) expect(last.y - first.y).toBeGreaterThan(200)
      expect.soft(tip).toBe('Release to Cancel')
      expect(f.uploads).toEqual([]); expect(f.posts).toEqual([])
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`stationary red bin release survives keyboard settling ${theme}`, async () => {
    const f = await phone(theme, 'mic')
    try {
      await f.field.tap(); await appKeyboard(f.p, 268); await f.p.waitForTimeout(350)
      await f.touch('touchStart', await centre(f, '.mic'))
      await f.p.locator('.recording-label[aria-busy=false]').waitFor()
      await f.touch('touchMove', await centre(f, '.rec-trash')); await f.frames()
      await appKeyboard(f.p, 0); await f.p.waitForTimeout(380)
      expect(await f.p.locator('.rec-tip').textContent()).toBe('Release to Cancel')
      await f.up(); await f.p.waitForTimeout(160)
      expect(f.uploads).toEqual([]); expect(f.posts).toEqual([])
    } finally { await f.close() }
  })

  // Cancel is a line left of where the finger began, at any height (recorder.ts zone): slid onto the bin
  // and then up, past the 44 px band the bin had (which sent at 45), it still cancels, and up as far as
  // the lock's height too.
  for (const offset of [43, 45, 80]) test.skipIf(!ready)(`past the cancel line, ${offset} px over the bin, cancels ${theme}`, async () => {
    const f = await phone(theme, 'mic')
    try {
      await f.down(); await f.p.locator('.recording-label[aria-busy=false]').waitFor()
      const bin = await centre(f, '.rec-trash')
      await f.touch('touchMove', bin); await f.frames()
      await f.touch('touchMove', { x: bin.x, y: bin.y - offset }); await f.p.waitForTimeout(360)
      expect(await f.p.locator('.rec-tip').textContent()).toBe('Release to Cancel')
      await f.up(); await f.frames(); await f.p.waitForTimeout(160)
      expect(f.uploads).toEqual([]); expect(f.posts).toEqual([])
    } finally { await f.close() }
  })

  for (const early of [true, false]) for (const way of ['interrupt', 'queue', 'fork']) test.skipIf(!ready)(`locked first lift with pinned arrival ${early} ${way} ${theme}`, async () => {
    const f = await phone(theme, 'mic')
    try {
      await f.down(); await f.p.locator('.recording-label[aria-busy=false]').waitFor()
      await f.touch('touchMove', { x: f.at.x, y: f.at.y - 72 }); await f.p.locator('.rec-lock.on').waitFor()
      await f.up(); await f.frames()
      expect(f.uploads).toEqual([])
      await f.down()
      if (early) await f.touch('touchMove', { x: f.at.x - 10, y: f.at.y - 58 * (['interrupt', 'queue', 'fork'].indexOf(way) + 1) })
      f.incoming(); await f.p.getByText('A new line', { exact: true }).first().waitFor()
      await f.menu.waitFor(); await f.frames()
      if (!early) await f.move(way)
      await f.menu.locator(`[data-way=${way}][data-over]`).waitFor()
      await f.up()
      await once(f, way)
    } finally { await f.close() }
  })

  for (const dy of [71, 72]) test.skipIf(!ready)(`lock final position after reversal ${dy} ${theme}`, async () => {
    const f = await phone(theme, 'mic')
    try {
      await f.down(); await f.p.locator('.recording-label[aria-busy=false]').waitFor()
      for (const rise of [80, 40, dy]) { await f.touch('touchMove', { x: f.at.x, y: f.at.y - rise }); await f.frames() }
      await f.p.waitForTimeout(310)
      await f.up(); await f.frames()
      if (dy === 72) {
        expect(f.uploads).toEqual([])
        await f.send.tap()
      }
      await once(f, 'interrupt')
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`a press begun before a note is ready cannot submit it ${theme}`, async () => {
    const f = await phone(theme, true, false, true)
    try {
      const queued = f.p.getByRole('button', { name: 'Send, queued until this run ends' })
      expect(await queued.count()).toBe(0)
      await f.down()
      await f.p.evaluate(() => window.dispatchEvent(new Event('fixture-ready')))
      await queued.waitFor({ state: 'attached' })
      await f.frames()
      await f.up()
      await f.frames()
      expect(await f.menu.count()).toBe(0)
      expect(await f.send.count()).toBe(1)
      expect(f.uploads).toEqual([])
      expect(f.posts).toEqual([])
    } finally { await f.close() }
  })

  for (const voice of [false, true]) for (const way of ['interrupt', 'queue', 'fork']) test.skipIf(!ready)(`first continuous slide to ${way} with ${voice ? 'locked note' : 'text'} ${theme}`, async () => {
    const f = await phone(theme, voice)
    try {
      await f.down()
      // A single early move, followed by a still thumb in the eventual row.
      const distance = 58 * (['interrupt', 'queue', 'fork'].indexOf(way) + 1)
      await f.touch('touchMove', { x: f.at.x - 10, y: f.at.y - distance })
      await f.menu.waitFor()
      await f.frames()
      await f.shot(way)
      expect.soft(await f.menu.evaluate(el => el.querySelector('[data-over]')?.getAttribute('data-way'))).toBe(way)
      await f.up()
      await f.frames()
      if (voice) {
        await expect.poll(() => f.uploads.length, { timeout: 1000 }).toBe(1)
        expect(f.uploads).toEqual([samples])
        expect(f.posts).toEqual([])
        expect(await f.send.count()).toBe(0)
        f.allow()
      }
      await expect.poll(() => f.posts.length, { timeout: 1000 }).toBe(1)
      await f.frames()
      expect(f.posts).toHaveLength(1)
      expect(f.posts[0]!.delivery).toBe(way === 'interrupt' ? undefined : way)
      expect(f.posts[0]!.content).toBe(voice ? '' : words)
      expect(f.posts[0]!.nonce).toBeTruthy()
      if (voice) expect(f.posts[0]).toMatchObject({ voice: true, attachmentIds: ['750030'] })
    } finally { await f.close() }
  })

  for (const reduce of [false, true]) test.skipIf(!ready)(`send motion with stable rows: ${reduce ? 'reduced' : 'normal'} ${theme}`, async () => {
    const f = await phone(theme, false, reduce)
    try {
      await f.down()
      await f.menu.waitFor()
      const rows = f.menu.getByRole('menuitem')
      const motion = await rows.evaluateAll(all => all.map(el => {
        const r = el.getBoundingClientRect()
        return { way: el.getAttribute('data-way'), top: r.top, bottom: r.bottom, pop: el.getAnimations({ subtree: true }).some(a => (a.effect as KeyframeEffect).getKeyframes().some(k => k.transform || k.scale || k.translate)) }
      }))
      expect(motion.map(m => m.way)).toEqual(['fork', 'queue', 'interrupt'])
      expect.soft(motion.map(m => m.pop)).toEqual(Array(3).fill(!reduce))
      await f.shot(reduce ? 'reduced' : 'opening')
      await f.menu.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)))
      expect(await rows.evaluateAll(all => all.map(el => el.getBoundingClientRect().top))).toEqual(motion.map(m => m.top))
      await f.touch('touchMove', { x: f.at.x, y: (motion[0]!.bottom + motion[1]!.top) / 2 })
      await f.up()
      await f.frames()
      expect(f.posts).toEqual([])
      await f.send.tap()
      await expect.poll(() => f.posts.length).toBe(1)
      expect(f.posts[0]!.delivery).toBeUndefined()
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`replacement under a highlighted choice cancels the first press ${theme}`, async () => {
    const f = await phone(theme)
    try {
      await f.down()
      await f.menu.waitFor()
      await f.move('fork')
      await f.field.fill('Replacement')
      await f.frames()
      expect.soft(await f.menu.count()).toBe(0)
      await f.up()
      await f.frames()
      expect(f.posts).toEqual([])
      expect(await f.field.inputValue()).toBe('Replacement')
    } finally { await f.close() }
  })

  for (const voice of [false, true]) test.skipIf(!ready)(`first stationary hold through incoming chat and a cancelled slide ${voice ? 'locked note' : 'text'} ${theme}`, async () => {
    const f = await phone(theme, voice)
    try {
      await f.down()
      f.incoming()
      await f.p.getByText('A new line', { exact: true }).first().waitFor()
      await f.menu.waitFor()
      // The tip lies over the chat: on a ground of its own, one the text under it does not show through.
      const hint = f.menu.locator('.tip-line')
      expect(await hint.innerText()).toBe('Slide to choose, let go to send')
      expect(await hint.evaluate(el => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/)
      await f.move('queue')
      expect(await f.menu.locator('[data-way=queue][data-over]').count()).toBe(1)
      await f.touch('touchCancel')
      await f.frames()
      expect(await f.menu.count()).toBe(0)
      expect(f.uploads).toEqual([])
      expect(f.posts).toEqual([])
      if (voice) expect(await f.send.count()).toBe(1)
      else expect(await f.field.inputValue()).toBe(words)
      const accessible = f.p.getByRole('button', { name: voice ? 'Send to a fork' : 'Send, queued until this run ends' })
      await accessible.press('Enter')
      f.allow()
      await expect.poll(() => f.posts.length, { timeout: 2000 }).toBe(1)
      expect(f.posts[0]!.delivery).toBe(voice ? 'fork' : 'queue')
    } finally { await f.close() }
  })

  // The thumb's place on Queue's top edge, and where it rolls to as it leaves: the gap above it, and Fork.
  // Before, it sent nothing, or a fork.
  for (const [onto, by] of [['the gap', 5], ['Fork', 9]] as const) test.skipIf(!ready)(`a thumb settled on Queue that rolls onto ${onto} as it lifts queues ${theme}`, async () => {
    const f = await phone(theme)
    try {
      const hand = await finger(f.p)
      await hand.down(f.at.y, f.at.x)
      await f.menu.waitFor()
      const y = await f.menu.locator('[data-way=queue]').evaluate(el => el.getBoundingClientRect().top + 2)
      await hand.move(y, f.at.x - 20)
      await f.menu.locator('[data-way=queue][data-over]').waitFor()
      hand.rest(200)
      await hand.move(y - by / 2, f.at.x - 20, { quick: true })
      await hand.move(y - by, f.at.x - 20, { quick: true })
      await hand.up({ quick: true })
      await typed(f, 'queue')
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`a thumb that goes on to Fork and lifts there at once forks ${theme}`, async () => {
    const f = await phone(theme)
    try {
      const hand = await finger(f.p)
      await hand.down(f.at.y, f.at.x)
      await f.menu.waitFor()
      const [queue, fork] = await Promise.all(['queue', 'fork'].map(way => f.menu.locator(`[data-way=${way}]`).evaluate(el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 })))
      await hand.move(queue!, f.at.x - 20)
      hand.rest(200)
      await hand.move((queue! + fork!) / 2, f.at.x - 20, { quick: true })
      await hand.move(fork!, f.at.x - 20, { quick: true })
      await hand.up({ quick: true })
      await typed(f, 'fork')
    } finally { await f.close() }
  })

  // Never at rest: it lights Fork on its way and lifts there, no further than a roll from Queue's edge.
  test.skipIf(!ready)(`a thumb that slides slowly on to Fork and lifts on its way forks ${theme}`, async () => {
    const f = await phone(theme)
    try {
      const hand = await finger(f.p)
      await hand.down(f.at.y, f.at.x)
      await f.menu.waitFor()
      const top = await f.menu.locator('[data-way=queue]').evaluate(el => el.getBoundingClientRect().top)
      await hand.move(top + 24, f.at.x - 20)
      await f.menu.locator('[data-way=queue][data-over]').waitFor()
      for (let y = top + 22; y > top - 12; y -= 2) await hand.move(y, f.at.x - 20, { quick: true })
      await f.menu.locator('[data-way=fork][data-over]').waitFor()
      await hand.up({ quick: true })
      await typed(f, 'fork')
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`scroll away, a second touch and a lift outside cancel ${theme}`, async () => {
    const f = await phone(theme)
    try {
      await f.down()
      await f.menu.waitFor()
      await f.move('queue')
      await f.p.locator('.chat .messages').first().evaluate(el => { el.scrollTop -= 200 })
      await f.menu.waitFor({ state: 'detached' })
      await f.up()
      await f.touch('touchStart', { ...f.at, id: 1 })
      await f.menu.waitFor()
      await f.touch('touchStart', { ...f.at, id: 1 }, { x: f.at.x - 8, y: f.at.y, id: 2 })
      await f.menu.waitFor({ state: 'detached' })
      await f.up()
      await f.down()
      await f.menu.waitFor()
      await f.move('fork')
      await f.touch('touchMove', { x: 10, y: 240 })
      await f.up()
      await f.frames()
      expect(f.posts).toEqual([])
      expect(await f.field.inputValue()).toBe(words)
    } finally { await f.close() }
  })
}

// Its name kept the colour it has on the sheet: dark on the accent, in a light theme. Then all of it was white,
// as the send arrow is on every accent: 1.8 to 1 on cyan.
const LIT: Array<[theme: string, accent?: string]> = [['light'], ['dark'], ['vocorum'], ...Object.keys(ACCENT_PRESETS).map((a): [string, string] => ['dark', a])]
for (const [theme, accent] of LIT) test.skipIf(!ready)(`${theme}${accent ? `, ${accent}` : ''}: the way under the thumb can be read on the accent`, async () => {
  const f = await phone(theme, false, false, false, accent)
  try {
    await f.down()
    await f.menu.waitFor()
    await f.move('queue')
    const lit = f.menu.locator('[data-way=queue][data-over]')
    await lit.waitFor()
    await f.p.waitForTimeout(150)
    const seen = await lit.evaluate((el) => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      const lum = (colour: string) => {
        c.fillStyle = colour
        c.fillRect(0, 0, 1, 1)
        const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
      }
      const ground = lum(getComputedStyle(el.querySelector('.hold-way-face')!).backgroundColor)
      return ['label', 'sub', 'icon'].map((part) => { const ink = lum(getComputedStyle(el.querySelector(`.hold-way-${part}`)!).color); return (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05) })
    })
    for (const contrast of seen) expect(contrast).toBeGreaterThanOrEqual(4.5)
    await f.touch('touchCancel')
  } finally { await f.close() }
})
