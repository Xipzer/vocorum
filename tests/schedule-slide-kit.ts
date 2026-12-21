// No server or machine. Every socket and request ends in the disposable context.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
const origin = 'http://127.0.0.1:9876'
const guild = { id: '510001', name: 'Example' }
const me = { id: '510002', username: 'Reader' }, device = { id: 'fixture', name: 'Fixture' }
const errors: string[] = []
let browser: Browser
beforeAll(async () => {
  if (!behaviour) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse()
    .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: path.join(cache, 'webkit-2248/pw_run.sh') }) as unknown as Browser
    : await chromium.launch({ executablePath })
})
afterEach(async () => {
  for (const context of browser?.contexts() ?? []) await context.close()
  expect(errors.splice(0)).toEqual([])
})
afterAll(async () => { await browser?.close() })

const alpha = { id: '510011', guild_id: guild.id, name: 'alpha', type: 0, position: 0 }
const beta = { ...alpha, id: '510012', name: 'beta', position: 1 }
const home = { ...alpha, id: '510013', name: 'home', position: 2 }
const posted = 'This message has already been posted.'
type Change = 'pending' | 'return' | 'refreshed' | 'sibling' | 'same' | 'withdraw' | 'delete'
type Entry = 'agents' | 'footer' | 'inbox' | 'desktop' | 'reminder' | 'menu' | 'command'
async function scene(app: boolean, entry: Entry = 'agents') {
  const desktop = entry === 'desktop' || entry === 'command'
  const scoped = entry === 'footer' || entry === 'menu' || entry === 'command'
  const chat = scoped ? alpha : home
  const context = await browser.newContext({ ...(desktop ? { viewport: { width: 1340, height: 900 } }
    : { viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: IOS_USER_AGENT.phone }),
    reducedMotion: 'no-preference', serviceWorkers: 'block' })
  const now = Date.now()
  const target = { id: '701', channel_id: alpha.id, kind: 'message', status: 'pending', created_at: now, next_at: now + 3600000,
    last_run_at: null, last_result: null, message_id: null, cron: null, content: 'Target draft' }
  const sibling = { ...target, id: '702', channel_id: beta.id, next_at: now + 7200000, content: 'Sibling draft' }
  const reminder = { ...target, id: '703', kind: 'reminder', content: 'Reminder draft' }
  const done = { ...target, status: 'done', next_at: null, last_run_at: target.next_at, last_result: 'posted 511' }
  let ws: WebSocketRoute, seq = 0, channels = [alpha, beta], waiting = false, unavailable = false
  let reply = 'ok', completed = false, reads = 0, holdList = false
  const writes: string[] = []
  const send = (t: string, d: unknown) => ws.send(JSON.stringify({ t, d, s: ++seq }))
  await context.routeWebSocket('**/*', socket => {
    if (socket.url() !== origin.replace('http:', 'ws:') + '/client/events') {
      errors.push('Unexpected socket')
      return socket.close()
    }
    ws = socket
    send('HELLO', {})
  })
  await context.route('**/*', async r => {
    const request = r.request(), url = new URL(request.url()), key = url.pathname
    const reject = () => { errors.push(`${request.method()} ${key}`); return r.abort() }
    if (url.origin !== origin) return reject()
    if (request.method() !== 'GET') {
      if (entry === 'reminder' && request.method() === 'DELETE' && key === '/client/schedules/703' && !url.search) {
        writes.push(key)
        return r.fulfill({ status: 503, json: { error: 'Reminder refused' } })
      }
      if (request.method() !== 'DELETE' || key !== '/client/schedules/701' || url.search) return reject()
      writes.push(key)
      const status = reply === 'error' ? 503 : reply === 'conflict' ? 404 : 200
      return r.fulfill({ status, headers: reply === 'ok' ? {} : { 'x-held': 'cancel' },
        json: status === 200 ? { cancelled: reply === 'wrong' ? sibling.id : target.id } : { error: 'Fixture cancellation failure' } })
    }
    if (!key.startsWith('/client/')) {
      const file = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return file.startsWith(webDir + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
    }
    if (/^\/client\/x\/[a-z0-9-]+\/state$/.test(key) && !url.search) return r.fulfill({ status: 404, json: {} })
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ headers: waiting ? { 'x-held': 'state' } : {},
      json: { me, device, guild, guilds: [guild], bot: { id: '510004' }, users: [me], hub_owner: true,
        machines: [], channels: [...channels, home], threads: [], read: {}, features: [], favourites: [], commands: [], roles: [], members: [] } })
    if (key === `/client/channels/${chat.id}/messages`) return r.fulfill({ json: { messages: [] } })
    if (key === `/client/threads/${chat.id}/live`) return r.fulfill({ json: { runs: [] } })
    if (key === '/client/discord-copy') return r.fulfill({ json: { hub: false, channels: {} } })
    if (entry === 'inbox' && key === '/client/inbox') return r.fulfill({ json: { mentions: [] } })
    if (key === '/client/schedules' && !url.search) {
      reads++
      return unavailable ? r.fulfill({ status: 503, json: { error: 'List unavailable' } })
        : r.fulfill({ headers: holdList ? { 'x-held': 'list' } : {},
          json: { schedules: [completed ? done : target, sibling, ...(entry === 'reminder' ? [reminder] : [])] } })
    }
    if (key === '/client/services') return r.fulfill({ json: { available: false, services: [] } })
    if (!/^\/client\/(overview|bookmarks|routines|requests|hub\/update|avatars\/510002)$/.test(key)) return reject()
    return r.fulfill({ json: { machines: [], sessions: [], requests: [], bookmarks: [], messages: [], items: [], links: [] } })
  })
  if (app) await iosApp(context, origin, 'phone')
  const p = await context.newPage()
  await p.addInitScript(({ desktop, app }) => {
    if (desktop) sessionStorage.setItem('scheduledPanel', 'on')
    localStorage.setItem('theme', app ? 'dark' : 'vocorum')
  }, { desktop: entry === 'desktop', app })
  p.setDefaultTimeout(4000)
  p.on('pageerror', e => errors.push(e.message))
  await p.addInitScript(() => {
    const read = Response.prototype.text
    Response.prototype.text = async function () {
      const body = await read.call(this)
      const wait = this.headers.get('x-held')
      if (wait) await new Promise<void>(resolve => {
        document.body.dataset[wait] = 'held'
        window.addEventListener(`release-${wait}`, () => resolve(), { once: true })
      })
      return body
    }
  })
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const release = async (what: string) => {
    await p.evaluate(name => window.dispatchEvent(new Event(`release-${name}`)), what)
    await frames()
  }
  const panel = p.locator('.agents-panel')
  const rows = p.locator('.scheduled-list .reminder-row.scheduled')
  const row = rows.filter({ hasText: target.content }), other = rows.filter({ hasText: sibling.content })
  const cancel = row.locator(desktop ? '.reminder-cancel' : '.hold-row-quick [data-action=cancel]')
  const confirm = p.locator('.sheet.confirm .sheet-item', { hasText: 'Cancel Message' })
  const notice = p.getByText(posted, { exact: true })
  const error = row.locator('[role=alert], .reminder-error, .error-note')
  await p.goto(`${origin}/#/c/${chat.id}`)
  if (app) await overlayOn(p)
  await p.locator('.chat .chat-header').waitFor()
  const open = async () => {
    if (!await panel.count()) await p.locator('.agents-button').first().evaluate(el => (el as HTMLElement).click())
    if (!await other.count()) await panel.getByRole('tab', { name: 'Scheduled' }).click()
    await other.waitFor()
  }
  if (entry === 'inbox') {
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.inbox-button:visible').first().tap()
    await p.locator('.inbox-panel').getByRole('button', { name: 'More', exact: true }).tap()
    await p.locator('.sheet-layer').getByText('Scheduled Messages', { exact: true }).tap()
  } else if (scoped) {
    await p.locator('.scheduled-link').waitFor()
    if (entry === 'footer') await p.locator('.scheduled-link').tap()
    if (entry === 'menu') {
      await p.locator('.chat-title').first().tap()
      await p.locator('.channel-panel').getByRole('button', { name: 'More options', exact: true }).tap()
      await p.locator('.sheet-item', { hasText: 'Scheduled (1)' }).tap()
    }
    if (entry === 'command') {
      await p.locator('.composer textarea').first().fill('/scheduled')
      await p.keyboard.press('Enter')
    }
    await panel.locator('.schedule-scope').waitFor()
    expect(await other.count()).toBe(0)
  } else if (!desktop) await open()
  await cancel.waitFor()
  const ask = async () => { await cancel.tap(); await confirm.waitFor() }
  const act = async (result = 'ok', dismiss = true) => {
    reply = result
    if (desktop) await cancel.click()
    else {
      await ask()
      await confirm.tap()
    }
    if (result !== 'ok') {
      await p.locator('body[data-cancel]').waitFor({ state: 'attached' })
      // Measure the Back slide separately from the exiting question.
      await p.locator('.sheet-layer[data-leaving]').first().waitFor({ state: 'detached' })
      if (await confirm.count()) {
        expect(await confirm.isDisabled()).toBe(true)
        if (!dismiss) return
        await p.keyboard.press('Escape')
      }
    }
    await expect.poll(() => confirm.count(), { timeout: 3000 }).toBe(0)
    await frames()
  }
  const state = async (next: typeof channels, event = 'GUILD_CREATE') => {
    channels = next
    const list = p.waitForResponse('**/client/schedules')
    send(event, event === 'GUILD_CREATE' ? guild : { guild_id: guild.id })
    expect((await list).status()).toBe(unavailable ? 503 : 200)
    await (await list).finished()
    await frames()
  }
  const slide = async (change: Change | 'identical' | 'row-return' | 'other-row' | 'gone' | 'delayed') => {
    await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack') && !document.querySelector('.sidebar.open'))
    await p.evaluate(() => {
      document.querySelector<HTMLButtonElement>('.chat-header .menu')!.click()
      const slide = document.querySelector('.app > .chat')!.getAnimations()
      if (!slide.length || !document.documentElement.hasAttribute('data-stack')) throw new Error('Back did not start a slide')
      for (const animation of slide) animation.pause()
      window.addEventListener('finish-slide', () => slide.forEach(a => a.play()), { once: true })
    })
    // A failed list refresh leaves the existing exact row in the store.
    // Exercise that separately from a successful refresh with identical data.
    unavailable = change !== 'refreshed'
    if (change === 'identical' || change === 'row-return' || change === 'other-row') {
      if (change === 'row-return') {
        send('SCHEDULE_UPDATE', { ...target, status: 'cancelled' })
        await frames()
      }
      send('SCHEDULE_UPDATE', change === 'other-row' ? sibling : target)
    } else if (change === 'gone' || change === 'delayed') {
      if (change === 'delayed') { unavailable = false; holdList = true }
      await state([beta])
      if (holdList) await p.locator('body[data-list]').waitFor({ state: 'attached' })
    } else if (change === 'pending') {
      waiting = true
      send('ACCESS_CHANGED', { guild_id: guild.id })
      await p.locator('body[data-state]').waitFor({ state: 'attached' })
    } else if (change === 'delete') {
      send('CHANNEL_DELETE', alpha)
      await frames()
      send('CHANNEL_CREATE', alpha)
    } else {
      const event = change === 'withdraw' ? 'ACCESS_CHANGED' : 'GUILD_CREATE'
      await state(change === 'sibling' ? [alpha] : change === 'same' ? [alpha, beta] : [beta], event)
      await state([alpha, beta], event)
    }
    await frames()
    expect(await p.locator('html[data-stack]').count()).toBe(1)
    return async () => {
      if (waiting) {
        waiting = false
        const next = p.waitForResponse('**/client/schedules')
        await release('state')
        await (await next).finished()
      }
      await p.evaluate(() => window.dispatchEvent(new Event('finish-slide')))
      await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack'))
      await frames()
      await open()
      expect(await other.count()).toBe(1)
      expect(await other.locator('[role=alert]').count()).toBe(0)
    }
  }
  return { p, panel, row, other, cancel, confirm, writes, notice, error, ask, act, release, frames, slide, open, state, reads: () => reads,
    replace: async (which: 'target' | 'sibling' | 'remove' | 'repeat' = 'target') => {
      send('SCHEDULE_UPDATE', which === 'sibling' ? sibling : which === 'remove' ? { ...target, status: 'cancelled' }
        : which === 'repeat' ? { ...done, status: 'pending', cron: '0 * * * *', next_at: now + 10800000 } : target)
      await frames()
    },
    hold: () => { holdList = true },
    missing: () => { unavailable = true; return state([beta]) },
    readback: () => { unavailable = false; completed = true },
    posted: async () => { completed = true; send('SCHEDULE_UPDATE', done); await frames() } }
}

const path701 = '/client/schedules/701'

export { check, path701, scene }
