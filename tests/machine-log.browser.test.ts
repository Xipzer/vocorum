// The built app, with every response and event supplied by this page. Hold the
// decoded body after fetch so even aborting the request cannot prevent a late reply.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Locator, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, webDir } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
const origin = 'http://127.0.0.1:9876'
const guild = { id: '510001', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
const users = [{ id: '510002', username: 'First' }, { id: '510003', username: 'Second' }]
const machine = (name: string, online = true) => ({ name, online, waiting: 0, running: 0, failed: 0 })
const maple = machine('maple'), cedar = machine('cedar'), ash = machine('ash', false)
const letters = (i: number) => String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))
let browser: Browser
beforeAll(async () => {
  if (!behaviour) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse()
    .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: path.join(cache, 'webkit-2248/pw_run.sh') }) as unknown as Browser
    : await chromium.launch({ executablePath })
})
afterEach(async () => { for (const c of browser?.contexts() ?? []) await c.close() })
afterAll(async () => { await browser?.close() })

async function scene(dark = false, view?: string) {
  const slide = view === 'slide'
  const p = await browser.newPage({ viewport: slide ? { width: 390, height: 844 } : { width: 1440, height: 900 }, reducedMotion: slide ? 'no-preference' : 'reduce', serviceWorkers: 'block' })
  p.setDefaultTimeout(3500)
  let socket: WebSocketRoute, seq = 0, fleet = [maple, cedar, ash], viewer = 0, logs = true
  let hold = '', status = 200
  let next: 'owner' | 'device' | undefined
  const reads: string[] = [], errors: string[] = []
  const send = (t: string, d: unknown) => socket.send(JSON.stringify({ t, d, s: ++seq }))
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  p.on('pageerror', e => errors.push(e.message))
  await p.clock.install()
  await p.addInitScript(dark => {
    if (dark) localStorage.setItem('theme', 'dark')
    const read = Response.prototype.text
    Response.prototype.text = async function () {
      const body = await read.call(this)
      if (this.headers.has('x-held-log')) await new Promise<void>(resolve => {
        window.addEventListener('release-log', () => resolve(), { once: true })
        document.body.dataset.held = 'yes'
      })
      return body
    }
  }, dark)
  await p.routeWebSocket('**/*', ws => { socket = ws; send('HELLO', {}) })
  await p.route('**/*', r => {
    const u = new URL(r.request().url()), key = u.pathname
    if (u.origin !== origin) return r.abort()
    if (!key.startsWith('/client/')) {
      const file = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return file.startsWith(webDir + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
    }
    // This fixture supplies no extensions. A fleet response is not an extension state.
    if (key.startsWith('/client/x/')) return r.fulfill({ status: 404, json: {} })
    const me = users[next === 'owner' ? 1 : viewer]
    const paired = next === 'device' ? { ...device, id: 'other' } : device
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device: paired } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device: paired } })
    if (key === '/client/state') return r.fulfill({ headers: next ? { 'x-handoff': '1' } : {}, json: {
      me, device: paired, guild, guilds: [guild], bot: { id: '510004' }, users, hub_owner: viewer === 0,
      machines: fleet.map(m => m.name),
      channels: view ? [{ id: '510005', guild_id: guild.id, name: 'notes', type: 0, permissions: '68608', position: 0 }] : [],
      threads: [], read: {}, features: logs ? ['machine-log'] : [], favourites: [], commands: [], roles: [], members: [],
    } })
    const name = key.match(/^\/client\/machines\/(\w+)\/log$/)?.[1]
    if (name) {
      const held = hold === name
      if (held) hold = ''
      reads.push(name)
      const line = held ? 'Retired' : `${next ? 'Fresh ' : ''}${name} ${reads.length}`
      // Each its own words: lines that differ only by a number are one row (log-lines.ts).
      const lines = Array.from({ length: 90 }, (_, i) => ({ level: 'info', text: `${line} row ${letters(i)}`, at: 1700000000000 + i }))
      return r.fulfill({ status, headers: held ? { 'x-held-log': '1' } : {}, json: status === 200 ? { lines } : {} })
    }
    return r.fulfill({ json: { machines: fleet, sessions: [], requests: [], schedules: [], bookmarks: [], messages: [], items: [], links: [] } })
  })
  const route = view === 'channel' ? '#/c/510005' : '#/overview'
  await p.goto(origin + '/' + route)
  const page = p.locator('.chat.overview'), panel = p.locator('.machines-panel')
  const chips = (scope: Locator) => scope.getByRole('group', { name: 'Machines' }).getByRole('button')
  // This machine alone: its log on, then the others off.
  const pick = async (name: string, scope = page) => {
    const it = chips(scope).filter({ hasText: name })
    if (await it.getAttribute('aria-pressed') !== 'true') await it.click()
    for (const other of await chips(scope).filter({ hasNotText: name }).all()) if (await other.getAttribute('aria-pressed') === 'true') await other.click()
  }
  const open = async () => {
    if (view === 'channel') await p.locator('.chat-history').waitFor()
    await p.locator('.machines-button').first().click()
    await panel.getByRole('tab', { name: 'Logs', exact: true }).click()
  }
  const update = async (...list: typeof fleet) => {
    fleet = list
    send('MACHINES_UPDATE', fleet)
    await expect.poll(() => page.locator('.db-machine').count()).toBe(list.length)
    await frames()
  }
  const refresh = async (feature: boolean, user = 0) => {
    logs = feature; viewer = user
    const response = p.waitForResponse('**/client/state')
    if (user) send('ACCESS_CHANGED', { guild_id: guild.id })
    else await socket.close()
    await (await response).finished()
    await frames()
  }
  const wait = async () => { await p.locator('body[data-held]').waitFor({ state: 'attached' }); await frames() }
  const release = async () => {
    await p.evaluate(() => window.dispatchEvent(new Event('release-log')))
    await frames()
    expect(errors).toEqual([])
    expect(await p.locator('.log').allTextContents().then(rows => rows.join(''))).not.toContain('Retired')
  }
  const poll = async () => { await p.clock.fastForward(10_100); await frames() }
  const handoff = async (who: 'owner' | 'device') => {
    next = who
    send('GUILD_CREATE', guild)
    await p.waitForFunction(() => location.hash === '#/channels')
    await frames()
    await p.evaluate(route => { location.hash = route }, route)
    if (view === 'channel') await open()
  }
  if (view === 'channel') await open()
  const reader = view === 'channel' ? panel : page
  // Every machine that is on is read until he chooses; what follows is about one.
  await reader.getByRole('log').getByText(/^cedar .* row aa$/).waitFor()
  await reader.getByRole('log').getByText(/^maple .* row aa$/).waitFor()
  await pick('Maple', reader)
  return { p, page, panel, open, pick, update, refresh, poll, handoff, reads, hold: (name: string) => { hold = name },
    reply: (code: number) => { status = code }, wait, release }
}

const selected = (scope: Locator) => scope.locator('.log-source-chip[aria-pressed=true]').evaluateAll((all) => all.map((el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('')))

for (const who of ['owner', 'device'] as const) for (const view of ['Overview', 'Logs', 'Stats', 'channel', 'slide']) {
  check(`same fleet: new ${who} with ${view}`, async () => {
    const s = await scene(who === 'device', view)
    const { p } = s
    const page = view === 'channel' ? s.panel : s.page
    const name = view === 'Overview' || view === 'Stats' ? 'cedar' : 'maple'
    if (name === 'cedar') await s.pick('Cedar')
    await page.getByText(new RegExp(`^${name} .* row aa$`)).waitFor()
    await page.getByRole('log').scrollIntoViewIfNeeded()
    if (view === 'Logs') {
      await s.open()
      await s.panel.getByText(/^maple .* row aa$/).waitFor()
    }
    if (view === 'Stats') {
      await p.locator('.machines-button').first().click()
      await s.panel.locator('.db-machine').first().waitFor()
      s.reply(403)
    }
    s.hold(name); await s.poll(); await s.wait()
    s.reply(200)
    const n = s.reads.length
    await p.evaluate(slide => {
      const read = Response.prototype.text, fetch = window.fetch
      let waiting = false
      Response.prototype.text = async function () {
        const text = await read.call(this)
        if (this.headers.has('x-handoff') && !document.body.dataset.started) {
          if (slide) document.querySelector<HTMLButtonElement>('.chat-header .menu')!.click()
          waiting = true
        }
        return text
      }
      // loadState requests the new overview after binding its viewer and clearing
      // the fleet, even when the slide holds the ordinary store notifications.
      window.fetch = (...args) => {
        if (waiting && args[0] === '/client/overview') {
          waiting = false
          const data = document.body.dataset
          data.started = String(document.documentElement.hasAttribute('data-stack'))
          const observe = () => {
            const old = Array.from(document.querySelectorAll('.log-row')).filter(el => !el.textContent?.includes('Fresh '))
            if (!data.frames) data.first = String(old.length)
            if (old.length) data.stale = String(1 + Number(data.stale ?? 0))
            data.frames = String(Number(data.frames ?? 0) + 1)
            if (!data.done) requestAnimationFrame(observe)
          }
          requestAnimationFrame(observe)
        }
        return fetch(...args)
      }
    }, view === 'slide')
    await s.handoff(who)
    await page.getByText(/^Fresh maple .* row aa$/).waitFor()
    const overlap = view === 'Logs' || view === 'Stats'
    if (overlap) await s.open()
    await s.release()
    // A new viewer has chosen nothing yet: the machines that are on.
    expect(await selected(page)).toEqual(['Maple', 'Cedar'])
    expect(await page.getByRole('log').innerText()).not.toContain('Log unavailable')
    if (overlap) expect(await selected(s.panel)).toEqual(['Maple', 'Cedar'])
    expect(s.reads.slice(n).sort()).toEqual(['cedar', 'maple'])
    await s.poll()
    await expect.poll(() => s.reads.slice(n).sort()).toEqual(['cedar', 'cedar', 'maple', 'maple'])
    for (const scope of overlap ? [page, s.panel] : [page]) await scope.getByText(new RegExp(`^Fresh maple (${n + 3}|${n + 4}) row aa$`)).waitFor()
    const result = await p.evaluate(() => {
      document.body.dataset.done = '1'
      return { ...document.body.dataset }
    })
    expect(result.started).toBe(String(view === 'slide'))
    expect(Number(result.frames)).toBeGreaterThan(1)
    expect(result.first).toBe('0')
    expect(result.stale).toBeUndefined()
  })
}

for (const where of ['Overview', 'Machines']) check(`${where}: the selected machine leaves during a log refresh`, async () => {
  const s = await scene(where === 'Machines')
  const scope = where === 'Machines' ? s.panel : s.page
  if (where === 'Machines') await s.open()
  await s.pick('Cedar', scope)
  await scope.getByText(/^cedar .* row aa$/).waitFor()
  s.hold('cedar'); await s.poll(); await s.wait()
  await s.update(ash, maple)
  expect(await selected(scope)).toEqual(['Maple'])
  expect(await scope.getByRole('log').innerText()).not.toContain('cedar')
  await scope.getByText(/^maple .* row aa$/).waitFor()
  await s.release()
  const start = s.reads.length
  await s.poll()
  expect(s.reads.slice(start)).toEqual(['maple'])
})

check('empty fleet retires the read even if the same name immediately returns', async () => {
  const s = await scene()
  s.hold('cedar'); await s.pick('Cedar'); await s.wait()
  await s.update()
  expect(await s.page.getByRole('log').count()).toBe(0)
  const n = s.reads.length
  await s.poll()
  expect(s.reads).toHaveLength(n)
  await s.update(cedar)
  await s.page.getByText(/^cedar .* row aa$/).waitFor()
  await s.release()
  // One machine: there is nothing to choose between.
  expect(await s.page.getByRole('group', { name: 'Machines' }).count()).toBe(0)
})

for (const status of [200, 403]) check(`a rapid return to the same name ignores the earlier ${status}`, async () => {
  const s = await scene(true)
  s.reply(status)
  s.hold('cedar'); await s.pick('Cedar'); await s.wait()
  s.reply(200)
  await s.pick('Maple'); await s.pick('Cedar')
  await s.page.getByText(/^cedar .* row aa$/).waitFor()
  await s.release()
  expect(await selected(s.page)).toEqual(['Cedar'])
  expect(await s.page.getByRole('log').innerText()).toContain('cedar')
})

check('a late poll cannot overwrite newer lines from the same machine', async () => {
  const s = await scene()
  s.hold('maple'); await s.poll(); await s.wait()
  const n = s.reads.length
  await s.poll()
  await s.page.getByText(`maple ${n + 1} row aa`, { exact: true }).waitFor()
  await s.release()
})

check('Stats keeps the log choice without polling a hidden log', async () => {
  const s = await scene()
  await s.p.evaluate(() => { location.hash = '#/channels' })
  await s.page.waitFor({ state: 'detached' })
  await s.p.locator('.machines-button').first().click()
  await s.panel.locator('.db-machine').filter({ hasText: 'Cedar' }).getByRole('button', { name: 'Log of Cedar' }).click()
  await s.panel.getByText(/^cedar .* row aa$/).waitFor()
  await s.panel.getByRole('tab', { name: 'Stats', exact: true }).click()
  await s.panel.getByRole('log').waitFor({ state: 'detached' })
  const n = s.reads.length
  await s.poll()
  expect(s.reads).toHaveLength(n)
  await s.panel.getByRole('tab', { name: 'Logs', exact: true }).click()
  await expect.poll(() => selected(s.panel)).toEqual(['Cedar'])
})

check('both entry points keep the explicit choice, expansion and reading position across fleet updates', async () => {
  const s = await scene(true)
  await s.pick('Cedar')
  await s.page.getByText(/^cedar .* row aa$/).waitFor()
  await s.page.getByRole('button', { name: 'Expand log' }).click()
  const body = s.page.getByRole('log')
  await body.evaluate(el => { el.scrollTop = 211 })
  const n = s.reads.length
  await s.update(ash, maple, machine('cedar', false))
  expect(await selected(s.page)).toEqual(['Cedar'])
  await s.open()
  expect(await selected(s.panel)).toEqual(['Cedar'])
  expect(s.reads).toHaveLength(n)
  await s.poll()
  await s.panel.getByText(`cedar ${n + 1} row aa`, { exact: true }).waitFor()
  expect(await body.evaluate(el => el.scrollTop)).toBe(211)
  expect(await s.page.locator('.db-log').getAttribute('data-expanded')).toBe('true')
  await s.pick('Maple', s.panel)
  await expect.poll(() => selected(s.page)).toEqual(['Maple'])
})

check('feature withdrawal stops a read and restoring it starts with fresh lines', async () => {
  const s = await scene()
  s.hold('maple'); await s.poll(); await s.wait()
  await s.refresh(false)
  await s.page.getByRole('log').waitFor({ state: 'detached' })
  const n = s.reads.length
  await s.poll()
  expect(s.reads).toHaveLength(n)
  await s.refresh(true)
  await s.page.getByText(/^maple .* row aa$/).waitFor()
  await s.release()
})

check('a new viewer without owner access receives no log even when the hub advertises logs', async () => {
  const s = await scene(true)
  s.hold('maple'); await s.poll(); await s.wait()
  const n = s.reads.length
  await s.refresh(true, 1)
  await s.p.waitForFunction(() => location.hash === '#/channels')
  await s.p.evaluate(() => { location.hash = '#/overview' })
  await s.page.locator('.db-machine').first().waitFor()
  await s.open()
  await s.release(); await s.poll()
  expect(s.reads).toHaveLength(n)
  expect(await s.p.locator('.log').count()).toBe(0)
  expect(await s.page.getByRole('button', { name: /^Log of / }).count()).toBe(0)
})

check('a forbidden refresh removes the old log and stops polling it', async () => {
  const s = await scene()
  s.reply(403)
  const refused = s.p.waitForResponse(r => r.status() === 403)
  await s.poll(); await (await refused).finished()
  const n = s.reads.length
  await s.poll()
  expect.soft(await s.p.locator('.log-row').count()).toBe(0)
  expect(s.reads).toHaveLength(n)
})
