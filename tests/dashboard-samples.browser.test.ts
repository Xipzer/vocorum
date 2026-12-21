// Real Dashboard, store and phone slide, with all traffic answered here. Delay
// decoded bodies so aborting a fetch alone cannot make a stale read test pass.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, webDir } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
const origin = 'http://127.0.0.1:9876'
const guild = { id: '510001', name: 'Example' }
const features = ['machine-stats', 'plan-usage']
const fleet = ['maple', 'cedar'].map((name, i) => ({ name, online: !i, running: i ? 0 : 2, failed: 0, waiting: 0 }))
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

async function scene(slide = false) {
  const p = await browser.newPage({ viewport: slide ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    reducedMotion: slide ? 'no-preference' : 'reduce', serviceWorkers: 'block' })
  p.setDefaultTimeout(4000)
  let ws: WebSocketRoute, seq = 0, offered = features, change = ''
  let sample = 11, status = 200, hold = false
  const reads = { live: 0, plans: 0 }, errors: string[] = []
  const send = (t: string, d: unknown) => ws.send(JSON.stringify({ t, d, s: ++seq }))
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  p.on('pageerror', e => errors.push(e.message))
  await p.clock.install()
  await p.addInitScript(() => {
    const read = Response.prototype.text
    Response.prototype.text = async function () {
      const body = await read.call(this)
      if (this.headers.has('x-held')) await new Promise<void>(resolve => {
        document.body.dataset.held = String(Number(document.body.dataset.held ?? 0) + 1)
        window.addEventListener('release', () => resolve(), { once: true })
      })
      return body
    }
  })
  await p.routeWebSocket('**/*', socket => { ws = socket; send('HELLO', {}) })
  await p.route('**/*', r => {
    const u = new URL(r.request().url()), key = u.pathname
    if (u.origin !== origin) return r.abort()
    if (!key.startsWith('/client/')) {
      const file = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return file.startsWith(webDir + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
    }
    if (key.startsWith('/client/x/')) return r.fulfill({ status: 404, json: {} })
    const device = { id: change === 'device' ? 'other' : 'local', name: 'Fixture' }
    const me = { id: change === 'owner' ? '510003' : '510002', username: 'Reader' }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild, guilds: [guild], bot: { id: '510004' }, users: [me], hub_owner: change !== 'member',
      machines: fleet.map(m => m.name), channels: [], threads: [], read: {}, features: offered, favourites: [], commands: [], roles: [], members: [],
    } })
    if (key === '/client/machines/live' || key === '/client/usage/plans') {
      const live = key.endsWith('/live')
      reads[live ? 'live' : 'plans']++
      if (change === 'member') return r.fulfill({ status: 403, json: {} })
      const pair = { used: sample * 1e9, total: 100e9 }
      const json = live ? { machines: [{ name: 'maple', cpu: [sample - 1, sample + 1], mem: pair, disk: pair, at: sample }] }
        : { accounts: [{ id: 'same', name: 'Plan', account: `Report${sample}`, kind: 'plan', provider: 'Claude', status: 'ok',
          active: true, machines: ['maple'], threads: [], limits: [], read_at: sample }] }
      return r.fulfill({ status, headers: hold ? { 'x-held': '1' } : {}, json: status === 200 ? json : {} })
    }
    return r.fulfill({ json: { machines: fleet, sessions: [], requests: [], schedules: [], bookmarks: [], messages: [], items: [], links: [] } })
  })
  const page = p.locator('.chat.overview'), panel = p.locator('.machines-panel')
  const meters = p.locator('.db-meter'), accounts = p.locator('.db-acct-name')
  const history = () => p.locator('.db-spark-line').evaluateAll(rows => rows.map(el => el.getAttribute('points')!.split(' ').length))
  const shown = async (value: number) => {
    await page.locator(`.db-meter[aria-label="CPU"][aria-valuenow="${value}"]`).waitFor()
    await page.locator('.db-acct-name').filter({ hasText: `Report${value}` }).waitFor()
    await frames()
    expect(errors).toEqual([])
  }
  const sampleBoth = async (value: number, code = 200, held = false) => {
    sample = value; status = code; hold = held
    const live = p.waitForResponse('**/client/machines/live'), plans = p.waitForResponse('**/client/usage/plans')
    send('USAGE_PLANS', { at: value })
    await p.clock.fastForward(10_100)
    await Promise.all([live, plans].map(async reply => (await reply).finished()))
    if (held) await p.locator('body[data-held="2"]').waitFor({ state: 'attached' })
    await frames()
    hold = false; status = 200
  }
  const release = async () => {
    await p.evaluate(() => window.dispatchEvent(new Event('release')))
    await frames()
    expect(errors).toEqual([])
  }
  const state = async (who = '', list = features) => {
    sample = 44; change = who; offered = list
    const overview = p.waitForResponse('**/client/overview')
    send('GUILD_CREATE', guild)
    await (await overview).finished()
    if (who === 'owner' || who === 'device') {
      await p.waitForFunction(() => location.hash === '#/channels')
      await p.evaluate(() => { location.hash = '#/overview' })
      await page.locator('.db-machine').first().waitFor()
    }
    await frames()
  }
  const open = async (tab: string) => {
    if (!await panel.count()) await p.locator('.machines-button').first().click()
    await panel.getByRole('tab', { name: tab, exact: true }).click()
    await frames()
  }
  await p.goto(`${origin}/#/overview`)
  await shown(11)
  return { p, page, panel, reads, meters, accounts, history, sampleBoth, release, state, shown, open, send, frames }
}

for (const who of ['owner', 'device']) check(`a new ${who} during Back clears both reports before the first frame`, async () => {
  const s = await scene(true)
  await s.sampleBoth(22, 200, true)
  await s.p.evaluate(() => {
    const fetch = window.fetch
    window.fetch = (...args) => {
      if (args[0] === '/client/overview' && !document.body.dataset.started) {
        // loadState asks for the overview after it binds the new viewer.
        const data = document.body.dataset
        data.started = String(document.documentElement.hasAttribute('data-stack'))
        const observe = () => {
          if (document.querySelector('.db-meter[aria-valuenow="11"],.db-meter[aria-valuenow="22"]')) data.oldMeter = 'yes'
          if (/Report(11|22)/.test(document.body.textContent ?? '')) data.oldPlan = 'yes'
          data.frames = String(Number(data.frames ?? 0) + 1)
          if (!data.done) requestAnimationFrame(observe)
        }
        requestAnimationFrame(observe)
      }
      return fetch(...args)
    }
    const read = Response.prototype.text
    Response.prototype.text = async function () {
      const text = await read.call(this)
      if (this.url.endsWith('/client/state') && !document.body.dataset.started) document.querySelector<HTMLButtonElement>('.chat-header .menu')!.click()
      return text
    }
  })
  await s.state(who)
  await s.shown(44)
  await s.release()
  expect(await s.history()).toEqual([])
  await s.sampleBoth(55); await s.shown(55)
  expect(await s.history()).toEqual([2])
  const result = await s.p.evaluate(() => { document.body.dataset.done = 'yes'; return { ...document.body.dataset } })
  expect(result.started).toBe('true')
  expect(Number(result.frames)).toBeGreaterThan(1)
  expect.soft(result.oldMeter).toBeUndefined()
  expect.soft(result.oldPlan).toBeUndefined()
})

for (const status of [200, 403]) check(`newer samples win over a delayed ${status} in both feeds`, async () => {
  const s = await scene()
  await s.sampleBoth(22, status, true)
  await s.sampleBoth(33); await s.shown(33)
  await s.release()
  expect.soft(await s.accounts.allTextContents()).toEqual(['Report33'])
  expect.soft(await s.meters.evaluateAll(rows => rows.map(el => el.getAttribute('aria-valuenow')))).toEqual(['33', '33', '33'])
  expect.soft(await s.history()).toEqual([2])
  await s.sampleBoth(55); await s.shown(55)
  expect(await s.history()).toEqual([3])
})

check('removing both features retires held reports and restores only fresh data', async () => {
  const s = await scene()
  await s.sampleBoth(22, 200, true)
  await s.state('', [])
  expect.soft(await s.meters.count()).toBe(0)
  expect.soft(await s.accounts.count()).toBe(0)
  const before = { ...s.reads }
  await s.p.clock.fastForward(10_100); s.send('USAGE_PLANS', {}); await s.frames()
  expect(s.reads).toEqual(before)
  await s.state(); await s.shown(44)
  await s.release()
  expect(await s.history()).toEqual([])
  expect(await s.accounts.allTextContents()).toEqual(['Report44'])
})

check('a member sees fleet counts without requesting advertised owner reports', async () => {
  const s = await scene()
  const before = { ...s.reads }
  await s.state('member')
  await s.open('Stats')
  expect(await s.panel.locator('.db-h').first().innerText()).toContain('1 of 2 online')
  await s.open('Usage')
  expect.soft(await s.meters.count()).toBe(0)
  expect.soft(await s.accounts.count()).toBe(0)
  expect(s.reads).toEqual(before)
})

check('forbidden reads clear both reports until the next authorised snapshot', async () => {
  const s = await scene()
  await s.sampleBoth(22, 403)
  expect.soft(await s.meters.count()).toBe(0)
  expect.soft(await s.accounts.count()).toBe(0)
  const denied = { ...s.reads }
  await s.p.clock.fastForward(10_100); s.send('USAGE_PLANS', {}); await s.frames()
  expect.soft(s.reads).toEqual(denied)
  await s.state()
  await s.sampleBoth(44); await s.shown(44)
  expect(await s.history()).toEqual([])
})

for (const [who, tab] of [['owner', 'Usage'], ['device', 'Stats']] as const) {
  check(`a delayed reply after the ${who} changes cannot replace the reopened ${tab} or Overview`, async () => {
    const s = await scene()
    await s.sampleBoth(22, 200, true)
    await s.open(tab)
    await s.state(who)
    await s.shown(44); await s.open(tab)
    await s.release()
    await s.shown(44)
    expect(await s.history()).toEqual([])
    await s.sampleBoth(55); await s.shown(55)
    if (tab === 'Stats') expect(await s.history()).toEqual([2, 2])
    else expect(await s.accounts.allTextContents()).toEqual(['Report55', 'Report55'])
  })
}

check('the last reader leaving stops both sources and discards unfinished reads', async () => {
  const s = await scene()
  await s.sampleBoth(22, 200, true)
  await s.p.evaluate(() => { location.hash = '#/channels' })
  await s.page.waitFor({ state: 'detached' })
  const before = { ...s.reads }
  await s.p.clock.fastForward(10_100); s.send('USAGE_PLANS', {}); await s.frames()
  expect(s.reads).toEqual(before)
  await s.state()
  await s.p.evaluate(() => { location.hash = '#/overview' })
  await s.shown(44); await s.release()
  await s.shown(44)
  expect(await s.history()).toEqual([])
})

check('withdrawing one feature leaves the other report intact', async () => {
  const s = await scene()
  await s.sampleBoth(22); await s.shown(22)
  await s.state('', ['machine-stats'])
  expect.soft(await s.accounts.count()).toBe(0)
  expect(await s.history()).toEqual([2])
  await s.state('', ['plan-usage'])
  await s.page.locator('.db-acct-name').filter({ hasText: 'Report44' }).waitFor()
  expect(await s.meters.count()).toBe(0)
})

check('Overview, Stats and Usage share samples and preserve counts through a transient failure', async () => {
  const s = await scene()
  await s.sampleBoth(22); await s.shown(22)
  await s.open('Stats')
  await s.panel.locator('.db-meter').first().waitFor()
  expect.soft(await s.history()).toEqual([2, 2])
  const before = { ...s.reads }
  await s.sampleBoth(33, 504)
  expect.soft(s.reads.live - before.live).toBe(1)
  expect(await s.panel.locator('.db-machine-state').allTextContents()).toEqual(['2 running', 'Offline'])
  await s.open('Usage')
  await s.panel.locator('.db-acct-name').waitFor()
  expect.soft(await s.accounts.allTextContents()).toEqual(['Report22', 'Report22'])
  await s.sampleBoth(44); await s.shown(44)
  expect(s.reads.plans - before.plans).toBe(2)
  expect(await s.accounts.allTextContents()).toEqual(['Report44', 'Report44'])
  expect(await s.page.locator('[aria-label="Accounts"] .db-h').innerText()).toContain('1 of 1 with room')
  expect(await s.history()).toEqual([3])
})

check('CPU history counts unique samples once and keeps the latest twelve', async () => {
  const s = await scene()
  await s.sampleBoth(11)
  expect(await s.history()).toEqual([])
  for (let i = 12; i <= 24; i++) { await s.sampleBoth(i); await s.shown(i) }
  expect(await s.history()).toEqual([12])
  await s.sampleBoth(21)
  expect(await s.page.locator('.db-meter').first().getAttribute('aria-valuenow')).toBe('24')
})
