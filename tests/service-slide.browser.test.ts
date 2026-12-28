// No server or machine. Every socket and request ends in the disposable context.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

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

function list(job: string, label: string) {
  const common = { since: '2026-01-01T10:00:00Z', threads: [], enabled: true, restarts: 0 }
  return [
    { ...common, unit: 'alpha.service', kind: 'service', status: 'running', description: `Alpha ${label}` },
    { ...common, unit: 'sample.timer', kind: 'timer', status: 'waiting', runs: `${job}.service`, description: `Sample ${label}` },
    { ...common, unit: `${job}.service`, kind: 'service', status: 'stopped', timer: 'sample.timer' },
  ]
}
type Change = 'owner' | 'pending' | 'replace' | 'return' | 'sibling' | 'same' | 'remove'
async function scene(timer: boolean, app: boolean, delayed = '') {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true,
    userAgent: IOS_USER_AGENT.phone, reducedMotion: 'no-preference', serviceWorkers: 'block' })
  let ws: WebSocketRoute, seq = 0, owner = true, job = 'original', label = 'Before', held = delayed
  const writes: string[] = [], reads: string[] = [], failures: string[] = []
  let lists = 0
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
    if (url.origin !== origin || (key.startsWith('/client/services') && url.search)) return reject()
    const reply = (what: string, json: object) => {
      const wait = held === what || held === `${what}-error`
      // Both halves of timer History are held. Only the job fails.
      const fail = held === `${what}-error` && !key.endsWith('/sample.timer/events')
      if (fail) failures.push(`${request.method()} ${key}`)
      return r.fulfill({ headers: wait ? { 'x-held': what } : {}, ...(fail
        ? { status: 503, json: { error: `Fixture ${what} failure` } } : { json }) })
    }
    if (request.method() !== 'GET') {
      if (request.method() !== 'POST' || !/^\/client\/services\/(alpha\.service\/stop|(original|current)\.service\/start|sample\.timer\/stop)$/.test(key)) return reject()
      writes.push(key)
      if (!held) label = 'Recorded'
      return reply('action', { services: list(job, held.startsWith('action') ? 'Obsolete action' : label) })
    }
    if (!key.startsWith('/client/')) {
      const file = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return file.startsWith(webDir + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
    }
    if (key.startsWith('/client/x/')) return r.fulfill({ status: 404, json: {} })
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return reply('state', { me, device, guild, guilds: [guild], bot: { id: '510004' },
      users: [me], hub_owner: owner, machines: [], channels: [], threads: [], read: {}, features: [], favourites: [], commands: [], roles: [], members: [] })
    if (key === '/client/services') {
      lists++
      if (held === 'panel-error' && panelOpen) held = 'list-error'
      return reply('list', { available: true, services: list(job, label) })
    }
    if (/^\/client\/services\/(alpha\.service|sample\.timer|(original|current)\.service)\/events$/.test(key)) {
      const unit = key.split('/')[3]!
      reads.push(unit)
      return reply('events', { events: [{ unit, at: Date.now(), kind: 'started', detail: `${label} ${unit}` }] })
    }
    if (!/^\/client\/(overview|schedules|bookmarks|routines|requests|hub\/update|avatars\/510002)$/.test(key)) return reject()
    return r.fulfill({ json: { machines: [], sessions: [], requests: [], schedules: [], bookmarks: [], messages: [], items: [], links: [] } })
  })
  if (app) await iosApp(context, origin, 'phone')
  const p = await context.newPage()
  p.setDefaultTimeout(4000)
  p.on('pageerror', e => errors.push(e.message))
  await p.addInitScript(() => {
    const read = Response.prototype.text
    Response.prototype.text = async function () {
      const body = await read.call(this)
      const wait = this.headers.get('x-held')
      if (wait) await new Promise<void>(resolve => {
        document.body.dataset[wait] = String(1 + Number(document.body.dataset[wait] ?? 0))
        window.addEventListener(`release-${wait}`, () => resolve(), { once: true })
      })
      return body
    }
  })
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const waiting = (what: string) => p.locator(`body[data-${what}="${what === 'events' && timer ? 2 : 1}"]`).waitFor({ state: 'attached' })
  const release = async (what: string) => {
    await p.evaluate(name => window.dispatchEvent(new Event(`release-${name}`)), what)
    await frames()
  }
  let panelOpen = false
  const panel = p.locator('.machines-panel'), detail = panel.locator('.service-detail')
  const row = panel.locator('.service-row').filter({ hasText: timer ? 'Sample' : 'Alpha' })
  const button = detail.locator('.service-actions button', { hasText: timer ? 'Run now' : 'Stop' })
  const confirm = p.locator('.sheet-layer .sheet-answer', { hasText: timer ? 'Run now' : 'Stop' })
  const history = detail.locator('.history')
  // The original inline error and the shared ErrorRow (including ListFailure).
  // Count even a hidden note when an old reply should have been discarded.
  const failure = panel.locator('.error, .error-row, [role="alert"]')
  const open = async () => {
    if (!await panel.count()) await p.locator('.machines-button').first().evaluate(el => (el as HTMLElement).click())
    if (!await detail.count()) {
      panelOpen = true
      await panel.getByRole('tab', { name: 'Services', exact: true }).click()
      if (delayed === 'panel-error') return row.waitFor()
      await row.click()
    }
    await button.waitFor()
  }
  await p.goto(`${origin}/${NO_CHAT}`)
  if (app) await overlayOn(p)
  await p.locator('.chat.terminal-page').waitFor()
  await open()
  if (delayed === 'panel-error') await waiting('list')
  else if (delayed.startsWith('events')) await waiting('events')
  else await history.getByText(/Before/).first().waitFor()
  const ask = async () => { await button.click(); await confirm.waitFor() }
  const act = async () => {
    await ask()
    await confirm.click()
    await confirm.waitFor({ state: 'detached' })
  }
  const state = async (next: boolean) => {
    owner = next
    const overview = p.waitForResponse('**/client/overview')
    const services = next ? p.waitForResponse('**/client/services') : null
    send('GUILD_CREATE', guild)
    await (await overview).finished()
    if (services) await (await services).finished()
    await frames()
  }
  const slide = async (change: Change) => {
    await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack') && !document.querySelector('.sidebar.open'))
    await p.evaluate(() => {
      document.querySelector<HTMLButtonElement>('.chat-header .menu')!.click()
      const slide = document.querySelector('.app > .chat')!.getAnimations()
      if (!slide.length || !document.documentElement.hasAttribute('data-stack')) throw new Error('Back did not start a slide')
      for (const animation of slide) animation.pause()
      window.addEventListener('finish-slide', () => slide.forEach(a => a.play()), { once: true })
    })
    held = ''
    label = 'After'
    if (change === 'owner') {
      await state(false)
      send('SERVICES', { services: list('original', 'Withdrawn') })
      send('SERVICES_CHANGED', { changed: list('original', 'Withdrawn'), removed: [] })
      await frames()
      expect.soft(await detail.count()).toBe(0)
      await state(true)
    } else if (change === 'pending') {
      held = 'state'
      send('ACCESS_CHANGED', { guild_id: guild.id })
      await waiting('state')
      send('SERVICES', { services: list('original', 'Withdrawn') })
      send('SERVICES_CHANGED', { changed: list('original', 'Withdrawn'), removed: [] })
    } else if (change === 'same') {
      await state(true)
      await state(true)
    } else if (change === 'remove') {
      send('SERVICES_CHANGED', { changed: [], removed: ['alpha.service'] })
      send('SERVICES_CHANGED', { changed: list(job, label).slice(0, 1), removed: [] })
    } else {
      job = 'current'
      send('SERVICES', { services: list(job, label) })
      await frames()
      if (change === 'return') {
        job = 'original'
        send('SERVICES_CHANGED', { changed: list(job, label).slice(1), removed: ['current.service'] })
      }
    }
    await frames()
    expect(await p.locator('html[data-stack]').count()).toBe(1)
    return async () => {
      if (change === 'pending') {
        held = ''
        const next = p.waitForResponse('**/client/services')
        await release('state')
        await (await next).finished()
      }
      await p.evaluate(() => window.dispatchEvent(new Event('finish-slide')))
      await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack'))
      await frames()
    }
  }
  return { p, panel, detail, button, confirm, history, failure, failures, reads, writes, lists: () => lists, open, ask, act, waiting, release, slide, frames, state, send,
    hold: (what: string) => { held = what } }
}

for (const app of [false, true]) {
  const mode = app ? 'app' : 'browser'
  check(`service slide: ${mode} live list failure`, async () => {
    const s = await scene(true, app, 'panel-error')
    const before = s.lists()
    expect(await s.failure.count()).toBe(0)
    await s.release('list')
    await s.failure.waitFor()
    expect(s.failures).toEqual(['GET /client/services'])
    expect(s.lists()).toBe(before)
    expect(await s.panel.locator('.service-row', { hasText: 'Alpha Before' }).count()).toBe(1)
    expect(await s.panel.locator('.service-row', { hasText: 'Sample Before' }).count()).toBe(1)
    expect(s.reads).toEqual([])
    expect(s.writes).toEqual([])
  })
  check(`service slide: ${mode} live control failure on replacement`, async () => {
    const s = await scene(true, app)
    const finish = await s.slide('replace')
    await finish()
    await s.history.getByText(/After current\.service/).first().waitFor()
    s.hold('action-error')
    await s.act()
    await s.waiting('action')
    await s.release('action')
    await s.failure.waitFor()
    expect(s.writes).toEqual(['/client/services/current.service/start'])
    expect(s.failures).toEqual(['POST /client/services/current.service/start'])
    expect(await s.history.textContent()).toContain('After current.service')
    expect(await s.button.isEnabled()).toBe(true)
  })
  check(`service slide: ${mode} stale service failure after removal and return`, async () => {
    const s = await scene(false, app)
    s.hold('action-error')
    await s.act()
    await s.waiting('action')
    const finish = await s.slide('remove')
    await s.release('action')
    expect.soft(await s.failure.count()).toBe(0)
    await finish()
    expect(s.failures).toEqual(['POST /client/services/alpha.service/stop'])
    expect(s.writes).toEqual(['/client/services/alpha.service/stop'])
    expect(await s.failure.count()).toBe(0)
    expect(await s.button.isEnabled()).toBe(true)
  })
  for (const timer of [true, false]) {
    const target = timer ? 'original.service' : 'alpha.service'
    const events = timer ? ['original.service', 'sample.timer'] : [target]
    const action = `/client/services/${target}/${timer ? 'start' : 'stop'}`
    check(`service slide: ${mode} live history failure ${target}`, async () => {
      const s = await scene(timer, app, 'events-error')
      const finish = timer ? null : await s.slide('sibling')
      expect(await s.failure.count()).toBe(0)
      await s.release('events')
      await s.failure.waitFor()
      await finish?.()
      expect(await s.failure.isVisible()).toBe(true)
      expect(s.failures).toEqual([`GET /client/services/${target}/events`])
      expect(s.reads.slice().sort()).toEqual(events)
      expect(s.writes).toEqual([])
      expect(await s.button.isEnabled()).toBe(true)
    })
    check(`service slide: ${mode} live control failure ${target}`, async () => {
      const s = await scene(timer, app)
      s.hold('action-error')
      await s.act()
      await s.waiting('action')
      const finish = timer ? null : await s.slide('sibling')
      expect(await s.failure.count()).toBe(0)
      await s.release('action')
      await s.failure.waitFor()
      await finish?.()
      expect(await s.failure.isVisible()).toBe(true)
      expect(s.failures).toEqual([`POST ${action}`])
      expect(s.writes).toEqual([action])
      expect(s.reads.slice().sort()).toEqual(events)
      expect(await s.history.textContent()).toContain(`Before ${target}`)
      expect(await s.button.isEnabled()).toBe(true)
    })
  }
  for (const change of ['owner', 'pending', 'remove'] as const) {
    check(`service slide: ${mode} interrupt service stop ${change}`, async () => {
      const s = await scene(false, app)
      await s.ask()
      const old = await s.confirm.elementHandle()
      const finish = await s.slide(change)
      expect.soft(await old.evaluate(el => el.isConnected)).toBe(false)
      await old.evaluate(el => (el as HTMLElement).click())
      await finish()
      expect(s.writes).toEqual([])
      await s.open()
      await s.act()
      expect(s.writes).toEqual(['/client/services/alpha.service/stop'])
    }, 15000)
  }
  for (const change of ['owner', 'pending', 'replace', 'return', 'sibling', 'same'] as const) {
    const timer = change !== 'sibling'
    const keep = change === 'sibling' || change === 'same'
    check(`service slide: ${mode} confirmation ${change}`, async () => {
      const s = await scene(timer, app)
      await s.ask()
      const old = await s.confirm.elementHandle()
      const finish = await s.slide(change)
      expect.soft(await old.evaluate(el => el.isConnected)).toBe(keep)
      await old.evaluate(el => (el as HTMLElement).click())
      await s.frames()
      await finish()
      const path = `/client/services/${timer ? change === 'replace' ? 'current.service/start' : 'original.service/start' : 'alpha.service/stop'}`
      expect(s.writes).toEqual(keep ? [path] : [])
      if (!keep) {
        await s.open()
        await s.act()
        expect(s.writes).toEqual([path])
      }
    }, 15000)
    check(`service slide: ${mode} decoded history ${change}`, async () => {
      const s = await scene(timer, app, 'events')
      const finish = await s.slide(change)
      await s.release('events')
      expect.soft(await s.history.filter({ hasText: 'Before' }).count()).toBe(Number(keep))
      await finish()
      await s.open()
      const target = timer ? change === 'replace' ? 'current.service' : 'original.service' : 'alpha.service'
      await s.frames()
      expect(await s.history.textContent()).toContain(`${keep ? 'Before' : 'After'} ${target}`)
      if (keep) expect(s.reads).toHaveLength(timer ? 2 : 1)
      expect(s.writes).toEqual([])
    }, 15000)
  }
  for (const change of ['owner', 'pending', 'replace', 'return'] as const) {
    check(`service slide: ${mode} old control error ${change}`, async () => {
      const s = await scene(true, app)
      s.hold('action-error')
      await s.act()
      await s.waiting('action')
      const finish = await s.slide(change)
      await finish()
      await s.open()
      expect.soft(await s.button.isEnabled()).toBe(true)
      if (await s.button.isEnabled()) await s.ask()
      await s.release('action')
      expect(s.failures).toEqual(['POST /client/services/original.service/start'])
      expect(await s.failure.count()).toBe(0)
      expect(await s.confirm.count()).toBe(1)
      await s.confirm.click()
      await s.confirm.waitFor({ state: 'detached' })
      expect(s.writes).toEqual(['/client/services/original.service/start',
        `/client/services/${change === 'replace' ? 'current' : 'original'}.service/start`])
    }, 15000)
    check(`service slide: ${mode} decoded list ${change}`, async () => {
      const s = await scene(true, app)
      s.hold('list')
      await s.state(true)
      await s.waiting('list')
      const finish = await s.slide(change)
      await s.release('list')
      await finish()
      await s.open()
      expect(await s.detail.locator('.service-desc').textContent()).toBe('Sample After')
      expect(s.writes).toEqual([])
    }, 15000)
    check(`service slide: ${mode} decoded action ${change}`, async () => {
      const s = await scene(true, app)
      s.hold('action')
      await s.act()
      await s.waiting('action')
      const finish = await s.slide(change)
      await s.release('action')
      await finish()
      await s.open()
      expect(await s.detail.locator('.service-desc').textContent()).toBe('Sample After')
      expect(await s.button.isEnabled()).toBe(true)
      expect(s.writes).toEqual(['/client/services/original.service/start'])
    }, 15000)
  }
  for (const timer of [true, false]) {
    check(`service slide: ${mode} fresh ${timer ? 'timer' : 'service'} history after action with unchanged status`, async () => {
      const s = await scene(timer, app)
      await s.act()
      await s.detail.locator('.service-desc', { hasText: 'Recorded' }).waitFor()
      await s.frames()
      expect(await s.history.textContent()).toContain(`Recorded ${timer ? 'original' : 'alpha'}.service`)
      expect(s.reads).toHaveLength(timer ? 4 : 2)
      expect(s.writes).toEqual([`/client/services/${timer ? 'original.service/start' : 'alpha.service/stop'}`])
    })
  }
  for (const change of ['replace', 'owner'] as const) {
    check(`service slide: ${mode} pause interrupted by ${change}`, async () => {
      const s = await scene(true, app)
      const pause = s.detail.getByRole('button', { name: 'Pause schedule' })
      const confirm = s.p.locator('.sheet-answer', { hasText: 'Pause schedule' })
      await pause.click()
      const old = await confirm.elementHandle()
      const finish = await s.slide(change)
      await old.evaluate(el => (el as HTMLElement).click())
      await finish()
      expect(s.writes).toEqual([])
      await s.open()
      await pause.click()
      await confirm.click()
      await confirm.waitFor({ state: 'detached' })
      expect(s.writes).toEqual(['/client/services/sample.timer/stop'])
    }, 15000)
    check(`service slide: ${mode} stale history failure after ${change}`, async () => {
      const s = await scene(true, app, 'events-error')
      const finish = await s.slide(change)
      await s.release('events')
      expect(s.failures).toEqual(['GET /client/services/original.service/events'])
      expect.soft(await s.failure.count()).toBe(0)
      await finish()
      await s.open()
      const target = change === 'replace' ? 'current.service' : 'original.service'
      await s.history.getByText(`After ${target}`, { exact: false }).first().waitFor()
      expect(await s.failure.count()).toBe(0)
      expect(s.writes).toEqual([])
    }, 15000)
  }
  check(`service slide: ${mode} delayed startup failure after newer list`, async () => {
    const s = await scene(true, app, 'panel-error')
    const finish = await s.slide('replace')
    await s.release('list')
    await finish()
    await s.panel.locator('.service-row', { hasText: 'Sample After' }).waitFor()
    expect(s.failures).toEqual(['GET /client/services'])
    expect(await s.failure.count()).toBe(0)
    expect(await s.panel.locator('.service-row', { hasText: 'Alpha After' }).count()).toBe(1)
    expect(s.writes).toEqual([])
  })
  check(`service slide: ${mode} fresh history outranks old decoded events`, async () => {
    const s = await scene(true, app, 'events')
    s.hold('')
    await s.act()
    await s.detail.locator('.service-desc', { hasText: 'Recorded' }).waitFor()
    await s.frames()
    await s.release('events')
    expect(await s.history.textContent()).toContain('Recorded original.service')
    expect(await s.history.textContent()).not.toContain('Before')
    expect(s.writes).toEqual(['/client/services/original.service/start'])
  })
}
