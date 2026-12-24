// Offline long messages. The relay is already-rendered history, not a live
// queue. Only the chat's local disclosure controls may change the view.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Locator } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, webDir } from './fold-kit.ts'

const ready = behaviour && engine === 'chromium'
const origin = 'http://127.0.0.1:9876', permissions = '1099511627775'
const me = { id: '860001', username: 'Reader', bot: false }, guild = { id: '860003', name: 'Example', permissions }, device = { id: 'local', name: 'Fixture' }
const bot = { id: '860004', username: 'Assistant', bot: true }
const room = { id: '860010', guild_id: guild.id, name: 'notes', type: 0, permissions, position: 0 }
const draft = 'Unsent draft\n  keep my spaces'
const many = (make: (i: number) => string, length = 84) => Array.from({ length }, (_, i) => make(i + 1)).join('\n')
const code = many(i => i === 5 ? '-# » This is literal code' : `const sample${i} = ${i}`)
const relay = (id: string) => `-# » Merged 2 queued messages\n${many(i => `-# ${id} · line ${i} of 84`)}\n-# End ${id}`
const steps = many(i => `-# ┣ shell _Check panel ${i}_`)
const filler = many(i => `Other line ${i}`, 44)
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

async function scene(theme: string, phone: boolean, reduced: boolean, texts: string[]) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block', reducedMotion: reduced ? 'reduce' : 'no-preference' })
  const p = await ctx.newPage()
  p.setDefaultTimeout(2800)
  const messages = texts.map((content, i) => ({ id: String(860020 + i), author: bot, channel_id: room.id, type: 0, content, timestamp: new Date(1710000000000 + i * 1000).toISOString(), edited_timestamp: null, attachments: [], embeds: [], mentions: [] }))
  const errors: string[] = []
  p.on('pageerror', e => errors.push(e.message))
  await p.addInitScript(t => {
    localStorage.setItem('theme', t)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (code: string) => { document.documentElement.dataset.copied = code } } })
  }, theme)
  await p.routeWebSocket('**/*', ws => ws.send(JSON.stringify({ t: 'HELLO', s: 1, d: {} })))
  await p.route('**/*', r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) { errors.push(url.hostname); return r.abort() }
    if ((!['GET', 'HEAD'].includes(req.method()) && !['/client/read', '/client/telemetry'].includes(key)) || key.includes('/queue')) errors.push(key)
    if (!key.startsWith('/client/') && !key.startsWith('/app/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: { me, device, guild, guilds: [guild], bot, users: [me, bot], channels: [room], threads: [], read: {},
      features: [], favourites: [], machines: [], commands: [], roles: [], members: [] } })
    return r.fulfill({ json: { messages: key.endsWith('/messages') ? messages : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await p.goto(`${origin}/#/c/${room.id}`)
  const pane = p.locator('.chat-history'), field = p.locator('.composer textarea').first()
  const action = p.locator('.chat-header').getByRole('button', { name: /^Show less/ })
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await field.fill(draft); await field.blur()
  await pane.locator('.message').first().waitFor()
  await p.evaluate(() => document.fonts.ready)
  await frames()
  const place = async (el: Locator, y: number) => {
    await el.evaluate(async (el, y) => {
      const list = el.closest('.chat-history')!
      // What opened before is on its way for a moment: measured where it stands.
      await Promise.allSettled(list.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation)).map((a) => a.finished))
      list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - y
    }, y)
    await frames()
  }
  const at = (el: Locator) => el.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
  const shot = async (stage: string) => {
    await frames()
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${phone ? 'phone' : 'desktop'}-${stage}.png`) })
    expect(await field.inputValue()).toBe(draft)
    expect(errors).toEqual([])
  }
  const activate = (el: Locator) => phone ? el.tap() : el.click()
  const close = async () => { await ctx.close(); expect(errors).toEqual([]) }
  return { p, pane, action, activate, place, at, frames, shot, close }
}

for (const theme of ['vocorum', 'dark']) for (const phone of [false, true]) {
  const label = `${theme} ${phone ? 'phone' : 'desktop'}`
  for (const kind of ['relay', 'steps', 'code'] as const) test.skipIf(!ready)(`collapse from the middle of a long block: ${kind} ${label}`, async () => {
    const f = await scene(theme, phone, kind === 'steps', [filler, kind === 'steps' ? steps : kind === 'relay' ? relay('North') : `\`\`\`js\n${code}\n\`\`\``, 'After the fold', filler])
    try {
      const toggle = f.pane.locator(kind === 'steps' ? 'button.steps' : kind === 'relay' ? '.relay-toggle' : '.codeblock-fold').first()
      await f.place(toggle, 110)
      expect(await f.action.count()).toBe(0)
      await f.activate(toggle)
      const body = f.pane.locator(kind === 'steps' ? '.steps-list' : kind === 'relay' ? '.relay-text' : '.codeblock pre')
      await body.waitFor()
      await f.place(body, 84)
      expect(await f.action.count()).toBe(0)
      const original = await body.innerText()
      if (kind === 'code') {
        expect(await f.pane.locator('.relay-toggle').count()).toBe(0)
        await f.activate(f.pane.getByRole('button', { name: 'Copy code' }))
        expect(await f.p.evaluate(() => document.documentElement.dataset.copied)).toBe(code)
      }
      await f.place(body, -420)
      await f.shot(`${kind}-middle`)
      expect(await f.action.count()).toBe(1)
      expect(await f.action.getAttribute('aria-expanded')).toBe('true')
      expect(await f.action.getAttribute('aria-label')).toContain(kind === 'relay' ? 'message' : kind)
      const rect = (await f.action.boundingBox())!
      expect(rect.y + rect.height).toBeLessThanOrEqual((await f.pane.boundingBox())!.y)
      if (phone) expect(rect.height).toBeGreaterThanOrEqual(44)
      expect(await f.action.evaluate(el => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      })).toBe(true)
      expect(await body.innerText()).toBe(original)
      if (phone) await f.action.tap()
      else await f.action.press(kind === 'steps' ? 'Space' : 'Enter')
      await f.shot(`${kind}-closed`)
      expect(await f.action.count()).toBe(0)
      expect(await toggle.getAttribute('aria-expanded')).toBe('false')
      expect(await toggle.evaluate(el => el === document.activeElement)).toBe(true)
      // A phone's rows stand half points apart; the list scrolls by whole ones here.
      expect(Math.abs(await f.at(toggle) - 8)).toBeLessThan(1)
      await f.activate(toggle)
      expect(await body.innerText()).toBe(original)
      if (kind === 'relay') expect(original).toContain('End North')
      if (kind === 'steps') expect(original).toContain('Check panel 84')
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`two matching queue summaries preserve the visible neighbour ${label}`, async () => {
    const f = await scene(theme, phone, true, [filler, relay('First'), 'First neighbour', relay('Second'), 'Second neighbour', filler])
    try {
      const toggles = f.pane.locator('.relay-toggle')
      for (const button of [toggles.first(), toggles.last()]) {
        await f.place(button, 150); await f.activate(button)
      }
      const anchor = f.pane.getByText('Second neighbour', { exact: true })
      await f.place(anchor, 225)
      const top = await f.at(anchor)
      await f.shot('two-open')
      expect(await f.action.count()).toBe(1)
      await f.activate(f.action)
      await f.shot('two-closed')
      expect(Math.abs(await f.at(anchor) - top)).toBeLessThanOrEqual(1)
      expect(await toggles.first().getAttribute('aria-expanded')).toBe('true')
      expect(await toggles.last().getAttribute('aria-expanded')).toBe('false')
      expect(await f.pane.innerText()).toContain('End First')
      expect(await f.pane.innerText()).not.toContain('End Second')
      await f.place(toggles.first(), 30)
      expect(await f.action.count()).toBe(0)
      await f.place(anchor, -30)
      expect(await f.action.count()).toBe(0)
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`collapse a final action log at the tail without covering controls ${label}`, async () => {
    const f = await scene(theme, phone, true, [filler, `-# » Action history\n${many(i => `-# Action ${i}: sample`)}`])
    try {
      await f.p.setViewportSize(phone ? { width: 320, height: 740 } : { width: 800, height: 800 })
      const toggle = f.pane.locator('.relay-toggle')
      await f.place(toggle, 100)
      const controls = f.p.locator('.chat-header .chat-actions')
      const before = await controls.boundingBox()
      await f.activate(toggle)
      await f.pane.evaluate(el => { el.scrollTop = el.scrollHeight })
      await f.shot('actions-tail')
      expect(await f.action.count()).toBe(1)
      expect(await controls.boundingBox()).toEqual(before)
      const hit = (await f.action.boundingBox())!
      expect(hit.x + hit.width).toBeLessThanOrEqual(before!.x)
      expect((await f.p.locator('.chat-title').first().boundingBox())!.width).toBeGreaterThan(0)
      await f.activate(f.action)
      await f.frames()
      expect(await toggle.getAttribute('aria-expanded')).toBe('false')
      expect(await f.pane.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1)
      expect(await f.action.count()).toBe(0)
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`an old shortcut cannot fold a different queued message ${label}`, async () => {
    const f = await scene(theme, phone, false, [filler, relay('East'), 'Between', relay('West'), filler])
    try {
      const toggles = f.pane.locator('.relay-toggle')
      for (const button of [toggles.first(), toggles.last()]) {
        await f.place(button, 140); await f.activate(button)
      }
      await f.place(toggles.first(), -360)
      expect(await f.action.count()).toBe(1)
      const old = await f.action.elementHandle()
      await f.place(toggles.last(), -360)
      expect(await old.evaluate(el => el.isConnected)).toBe(false)
      await old.evaluate(el => (el as HTMLButtonElement).click())
      await f.frames()
      expect(await f.pane.locator('.relay.open').count()).toBe(2)
      await f.place(toggles.last(), -3)
      expect(await f.action.count()).toBe(0)
    } finally { await f.close() }
  })

  test.skipIf(!ready)(`short expanded blocks and a visible code footer need no shortcut ${label}`, async () => {
    const f = await scene(theme, phone, false, [filler, '-# » Brief message\n-# Only one more line', `\`\`\`txt\n${code}\n\`\`\``, filler])
    try {
      const toggle = f.pane.locator('.relay-toggle')
      await f.place(toggle, 96); await f.activate(toggle); await f.place(toggle, -20)
      expect(await f.action.count()).toBe(0)
      const fold = f.pane.locator('.codeblock-fold')
      await f.place(fold, 160); await f.activate(fold); await f.place(fold, 320)
      expect(await f.action.count()).toBe(0)
      await f.activate(fold)
      expect(await fold.getAttribute('aria-expanded')).toBe('false')
    } finally { await f.close() }
  })
}
