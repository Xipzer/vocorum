// Synthetic Inbox. Use real SQLite and the
// acknowledgement handler behind intercepted reads, writes and sockets.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ClientApi } from '../src/client-api.ts'
import { HubStore } from '../src/store.ts'
import { behaviour, engine, webDir } from './fold-kit.ts'

const ready = behaviour && engine === 'chromium'
const origin = 'http://127.0.0.1:9876', permissions = '1099511627775'
const me = { id: '810001', username: 'Reader', bot: false }, guild = { id: '810003', name: 'Example', permissions }, device = { id: 'local', name: 'Fixture' }
const bot = { id: '810004' }, room = { id: '810010', guild_id: guild.id, name: 'notes', type: 0, permissions, position: 0 }
const names = ['Report', 'Run failed', 'Another report', 'Assistant thread']
const threads = names.map((name, i) => ({ ...room, id: String(810020 + i), parent_id: room.id, name, type: 11, thread_metadata: { archived: false } }))
const viewer = `${bot.id}:${me.id}`
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => {
  if (!ready) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })

async function fixture(theme: string, phone: boolean) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block' })
  const p = await ctx.newPage()
  p.setDefaultTimeout(3000)
  const db = new HubStore(':memory:')
  await db.migrate()
  const sessions = threads.map((t, i) => ({ id: t.id, title: t.name, project: 'notes', machine: null, state: i === 1 ? 'failed' : 'waiting',
    since: new Date(Date.now() - (i + 1) * 3600000).toISOString(), lastMessageId: `83${i}`,
    ...(i === 1 ? { error: 'Could not finish' } : { ask: { messageId: `83${i}`, text: 'Review this sample' } }) }))
  let current = me, seq = 0, ws: WebSocketRoute, sockets = 0, stateReads = 0
  let refuse = false, release!: () => void, gate: Promise<void> | undefined
  const unexpected: string[] = [], writes: { keys: string[]; revision: number; undo?: number }[] = []
  const event = (t: string, d: unknown) => ws.send(JSON.stringify({ t, d, s: ++seq }))
  const api = new ClientApi({ store: db, options: { config: { botUserId: bot.id } }, events: {
    send(t: string, d: unknown, scope: { userId: string }) {
      if (t !== 'INBOX_ALERTS_UPDATE' || scope.userId !== current.id) unexpected.push(t)
      else event(t, d)
    },
  } } as never, '')
  p.on('pageerror', e => unexpected.push(e.message))
  await p.addInitScript(name => localStorage.setItem('theme', name), theme)
  await p.routeWebSocket('**/*', socket => { ws = socket; sockets++; seq = 0; event('HELLO', {}) })
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) { unexpected.push(url.hostname); return r.abort() }
    if (req.method() === 'POST' && key === '/client/inbox/alerts') {
      const body = req.postDataJSON()
      writes.push(body)
      const userId = current.id
      await gate
      if (refuse) return r.fulfill({ status: 403, json: { message: 'Fixture refusal' } })
      try { return r.fulfill({ json: await api.acknowledgeAlerts({ userId, device: device as never }, body) }) }
      catch { return r.fulfill({ status: 409, json: { message: 'Changed' } }) }
    }
    if (!['GET', 'HEAD'].includes(req.method()) && !['/client/read', '/client/telemetry'].includes(key)) unexpected.push(`${req.method()} ${key}`)
    if (!key.startsWith('/client/') && !key.startsWith('/app/')) {
      const asset = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(webDir + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: current, device } })
    if (key === '/client/state') {
      stateReads++
      return r.fulfill({ json: { me: current, hub_owner: current === me, device, guild, guilds: [guild], bot, users: [current], channels: [room], threads, read: {},
        features: [], favourites: [], machines: [], commands: [], roles: [], members: [], inbox_alerts: await db.inboxAlerts(current.id) } })
    }
    if (key === '/client/overview') return r.fulfill({ json: { machines: [], sessions } })
    return r.fulfill({ json: { messages: [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  const panel = p.locator('.inbox-panel'), bell = p.locator('.inbox-button').first()
  const frames = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const open = async () => {
    await p.locator('.composer textarea').first().waitFor()
    await p.keyboard.press('Control+i')
    await panel.waitFor()
    await frames()
  }
  const shot = async (name: string) => {
    await frames()
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${phone ? 'phone' : 'desktop'}-${name}.png`) })
    expect(unexpected).toEqual([])
  }
  // A phone's Inbox is Discord's Notifications page (19 Dec): each session a row (no head count, no
  // buttons on it, a question's named after its message); a hold opens its sheet, Remove Notification first, and More has Mark All as Read.
  const row = (title: string) => panel.locator(`.notif-open[aria-label*=" in ${title},"]`)
  const count = async (n: number) => {
    await expect.poll(() => panel.locator(phone ? '.notif[data-mention]' : '.result.thread-row').count(), { timeout: 3200 }).toBe(n)
    // The bell counts each thing once, where it belongs (lesser point 2, 19 Dec): a session waiting on
    // him is on the Agents icon, so the bell counts the listed sessions that are not waiting (the failed one).
    const listed = phone
      ? await panel.locator('.notif[data-mention]').evaluateAll(all => all.map(el => el.getAttribute('data-mention')!))
      : null
    const waiting = phone
      ? listed!.filter(id => sessions.some(s => s.state === 'waiting' && 'ask' in s && s.ask?.messageId === id)).length
      : await panel.locator('.result.thread-row .st.waiting').count()
    const bellCount = n - waiting
    await expect.poll(() => bell.getAttribute('aria-label'), { timeout: 3200 }).toBe(bellCount ? `Inbox: ${bellCount} waiting for you` : 'Inbox')
  }
  const holdRow = async (title: string) => {
    const b = (await row(title).boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 20 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
    const remove = p.locator('.sheet-layer .sheet-item', { hasText: 'Remove Notification' })
    await remove.waitFor()
    await shot('disclosure')
    return remove
  }
  const markAll = async () => {
    if (!phone) return panel.getByRole('button', { name: 'Mark all read', exact: true }).click()
    await panel.getByRole('button', { name: 'More', exact: true }).tap()
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Mark All as Read' }).tap()
  }
  const dismiss = async (title: string) => {
    if (phone) await (await holdRow(title)).tap()
    else {
      const button = panel.getByRole('button', { name: `Dismiss ${title} from Inbox`, exact: true })
      // The socket can publish a preceding Undo before its HTTP request ends.
      await expect.poll(() => button.isEnabled()).toBe(true)
      await button.focus()
      expect(await button.evaluate(el => el === document.activeElement)).toBe(true)
      await p.keyboard.press('Enter')
    }
  }
  const reload = async (who = me) => { current = who; await p.reload(); await open() }
  const refresh = async () => {
    const before = stateReads
    event('ACCESS_CHANGED', { guild_id: guild.id })
    await expect.poll(() => stateReads).toBeGreaterThan(before)
    await frames()
  }
  const reconnect = async () => {
    const before = sockets, reads = stateReads
    await ws.close()
    await expect.poll(() => sockets, { timeout: 5500 }).toBeGreaterThan(before)
    await expect.poll(() => stateReads).toBeGreaterThan(reads)
    await frames()
  }
  const session = (i: number, patch: object) => { Object.assign(sessions[i]!, patch); event('SESSION_STATE', sessions[i]) }
  const close = async () => { release?.(); await ctx.close(); db.close() }
  await p.goto(`${origin}/#/c/${room.id}`)
  return { p, panel, db, writes, open, count, dismiss, shot, row, holdRow, markAll, session, reload, refresh, reconnect, event, close,
    refuse: (on: boolean) => { refuse = on }, hold: () => { gate = new Promise<void>(done => { release = done }) }, release: () => release() }
}

for (const theme of ['vocorum', 'dark']) for (const phone of [false, true]) {
  const label = `${theme} ${phone ? 'phone' : 'desktop'}`
  const total = 4
  test.skipIf(!ready)(`dismiss and undo only this session occurrence and viewer ${label}`, async () => {
    const f = await fixture(theme, phone)
    try {
      await f.open(); await f.shot('initial'); await f.count(total)
      if (!phone) expect(await f.panel.locator('.panel-section', { hasText: 'Needs you' }).innerText()).toMatch(/Needs you\s+4/i)
      await f.dismiss('Report'); await f.count(total - 1)
      expect(await (phone ? f.row('Report') : f.panel.getByText('Report', { exact: true })).count()).toBe(0)
      if (!phone) expect(await f.panel.locator('.panel-section', { hasText: 'Needs you' }).innerText()).toMatch(/Needs you\s+3/i)
      await f.panel.getByRole('button', { name: 'Undo' }).click()
      await f.count(total)
      await f.dismiss('Run failed'); await f.count(total - 1)
      await f.shot('dismissed')
      await f.p.keyboard.press('Escape'); await f.panel.waitFor({ state: 'detached' })
      await f.open(); await f.count(total - 1)
      await f.reload(); await f.count(total - 1)
      await f.refresh(); await f.count(total - 1)
      await f.reconnect(); await f.count(total - 1)
      await f.reload({ ...me, id: '810002' }); await f.count(4)
      expect(await (phone ? f.row('Run failed') : f.panel.getByText('Run failed')).count()).toBe(1)
      await f.reload(); await f.count(total - 1)
      f.session(1, { lastMessageId: '839' }); await f.count(total)
      await f.shot('new-failure')
      expect(f.writes).toHaveLength(3)
    } finally { await f.close() }
  }, 25_000)

  test.skipIf(!ready)(`an old control cannot dismiss a new question; refused undo stays read ${label}`, async () => {
    const f = await fixture(theme, phone)
    try {
      await f.open(); await f.count(total)
      const button = phone ? await f.holdRow('Report') : f.panel.getByRole('button', { name: 'Dismiss Report from Inbox' })
      const stale = await button.elementHandle()
      f.session(0, { ask: { messageId: '830', text: 'Edited question' } })
      await f.panel.getByText('Edited question').waitFor()
      expect(await stale.evaluate(el => el.isConnected)).toBe(false)
      if (phone) expect(await f.p.locator('.sheet-layer').count()).toBe(0)
      await stale.evaluate(el => (el as HTMLButtonElement).click())
      expect(f.writes).toEqual([])
      if (phone) await f.dismiss('Report')
      else await f.p.keyboard.press('Control+Shift+e')
      await f.count(total - 1)
      f.refuse(true)
      await f.panel.getByRole('button', { name: 'Undo' }).click()
      await f.panel.getByRole('alert').filter({ hasText: 'Could not undo' }).waitFor()
      await f.shot('undo-refused'); await f.reload(); await f.count(total - 1)
      expect(await f.panel.getByText('Edited question').count()).toBe(0)
      expect(f.writes).toHaveLength(2)
    } finally { await f.close() }
  }, 15_000)

  test.skipIf(!ready)(`For you mark all is exact across replacements and refusals ${label}`, async () => {
    const f = await fixture(theme, phone)
    try {
      await f.open(); await f.count(total)
      f.refuse(true)
      await f.markAll()
      await f.panel.getByRole('alert').filter({ hasText: 'Could not dismiss' }).waitFor()
      await f.count(total); await f.shot('refused')
      expect(await f.db.inboxAlerts(me.id)).toEqual({ revision: 0, keys: [] })
      f.refuse(false); f.hold()
      await f.markAll()
      await expect.poll(() => f.writes.length).toBe(2)
      f.session(0, { ask: { messageId: '890', text: 'Review this sample' } })
      f.release()
      await f.count(1)
      expect(await (phone ? f.row('Report') : f.panel.getByText('Report', { exact: true })).count()).toBe(1)
      expect(f.writes[1]!.keys).toHaveLength(total)
      expect(JSON.stringify(f.writes)).not.toMatch(/Review this sample|colour|Could not finish/)
      await f.reload(); await f.count(1)
      await f.markAll(); await f.count(0)
      f.event('INBOX_ALERTS_UPDATE', { viewer, revision: 1, keys: [] })
      f.event('INBOX_ALERTS_UPDATE', { viewer: `${bot.id}:810002`, revision: 999, keys: [] })
      await f.shot('empty'); await f.count(0)
      f.session(0, { title: 'New title only', runStartedAt: 2345, lastMessageId: '899' }); await f.shot('rename'); await f.count(0)
      f.session(0, { ask: { messageId: '890', text: 'A different request' } }); await f.count(1)
      await f.shot('new-question')
    } finally { await f.close() }
  }, 18_000)
}
