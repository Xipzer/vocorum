// Real Machines menu, store and phone slide, with all traffic answered here. Delay
// decoded bodies so aborting a fetch alone cannot make a stale read test pass.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'
import { heardTexts, inTurn, NO_CHAT } from './helpers.ts'

const check = test.skipIf(!behaviour)
const origin = 'http://127.0.0.1:9876'
const guild = { id: '510001', name: 'Example' }
const channels = [{ id: '510005', guild_id: guild.id, name: 'notes', type: 0, permissions: '68608', position: 0 }]
const CHAT = '#/c/510005'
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

// Each tab reads one feed; what is not shown is not asked for.
type Tab = 'Stats' | 'Usage' | 'Logs'
const TABS = ['Stats', 'Usage', 'Logs'] as const
const PATHS = { Stats: '/client/machines/live', Usage: '/client/usage/plans', Logs: '/client/machines/maple/log' }
async function scene(tab: Tab | null, slide = false, phone?: 'browser' | 'app', colours = false) {
  const p = await browser.newPage({ viewport: slide ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    ...(phone && { hasTouch: true, userAgent: IOS_USER_AGENT.phone }),
    reducedMotion: slide ? 'no-preference' : 'reduce', serviceWorkers: 'block' })
  if (phone === 'app') await iosApp(p.context(), origin, 'phone')
  p.setDefaultTimeout(4000)
  const all = phone ? [...features, 'machine-log'] : features
  const machines = phone ? fleet.map(m => ({ ...m, online: true, registration_id: m.name })) : fleet
  let ws: WebSocketRoute, seq = 0, offered = all, change = '', current = machines, listed = machines
  const fresh = Promise.withResolvers<void>()
  let sample = 11, status = 200, hold = false, replaced = false
  const reads = { live: 0, plans: 0, log: 0 }, errors: string[] = []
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
  await p.route('**/*', async r => {
    const u = new URL(r.request().url()), key = u.pathname
    if (u.origin !== origin) return r.abort()
    if (phone === 'app' && key === '/app/info') return r.fallback()
    if (!key.startsWith('/client/')) {
      const file = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return file.startsWith(webDir + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
    }
    if (key.startsWith('/client/x/')) return r.fulfill({ status: 404, json: {} })
    const device = { id: change === 'device' ? 'other' : 'local', name: 'Fixture' }
    const me = { id: change === 'owner' ? '510003' : '510002', username: 'Reader' }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    const server = phone && change ? { ...guild, name: change } : guild
    if (key === '/client/state') return r.fulfill({ json: {
      me, device, guild: server, guilds: [server], bot: { id: '510004' }, users: [me], hub_owner: change !== 'member',
      ...(colours && { machine_bots: colourBots }),
      machines: listed.map(m => m.name), channels, threads: [], read: {}, features: offered, favourites: [], commands: [], roles: [], members: [],
    } })
    if (key === '/client/machines/maple/log') {
      reads.log++
      if (phone && sample === 44) await fresh.promise
      const lines = [{ text: `Log${sample}`, level: 'info', at: sample }]
      return r.fulfill({ status, headers: hold ? { 'x-held': '1' } : {}, json: { lines } })
    }
    if (key === '/client/machines/live' || key === '/client/usage/plans') {
      const live = key.endsWith('/live')
      reads[live ? 'live' : 'plans']++
      if (phone && sample === 44) await fresh.promise
      if (change === 'member') return r.fulfill({ status: 403, json: {} })
      const pair = { used: sample * 1e9, total: 100e9 }
      const json = live ? { machines: current.filter(m => m.online).map(({ name }, i) => ({
        name, cpu: [sample + i - 1, sample + i + 1], mem: pair, disk: pair,
        at: replaced && name === 'maple' && sample === 44 ? 1 : sample,
      })) }
        : { accounts: [{ id: 'same', name: 'Plan', account: `Report${sample}`, kind: 'plan', provider: 'Claude', status: 'ok',
          active: true, machines: ['maple'], threads: [], limits: [], read_at: sample }] }
      return r.fulfill({ status, headers: hold ? { 'x-held': '1' } : {}, json: status === 200 ? json : {} })
    }
    return r.fulfill({ json: { machines: current, sessions: [], requests: [], schedules: [], bookmarks: [], messages: [], items: [], links: [] } })
  })
  const panel = p.locator('.machines-panel')
  const meters = p.locator('.db-meter'), accounts = p.locator('.db-account-name')
  const history = () => p.locator('.db-spark-line').evaluateAll(rows => rows.map(el => el.getAttribute('points')!.split(' ').length))
  const shown = async (value: number) => {
    if (tab === 'Stats') await panel.locator(`.db-meter[aria-label="CPU"][aria-valuenow="${value}"]`).waitFor()
    if (tab === 'Usage') await panel.locator('.db-account-name').filter({ hasText: `Report${value}` }).waitFor()
    if (tab === 'Logs') await panel.getByText(`Log${value}`, { exact: true }).waitFor()
    await frames()
    expect(errors).toEqual([])
  }
  const poll = async (value: number, code = 200, held = false) => {
    sample = value; status = code; hold = held
    const reply = p.waitForResponse(`**${PATHS[tab!]}`)
    send('USAGE_PLANS', { at: value })
    await p.clock.fastForward(10_100)
    await (await reply).finished()
    if (held) await p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
    await frames()
    hold = false; status = 200
  }
  const release = async () => {
    await p.evaluate(() => window.dispatchEvent(new Event('release')))
    await frames()
    expect(errors).toEqual([])
  }
  const open = async (next: Tab, owner = true) => {
    // On a phone the button is in the list beside the page.
    if (!await panel.count()) await p.locator('.machines-button').first().evaluate(el => (el as HTMLElement).click())
    if (owner) await panel.getByRole('tab', { name: next, exact: true }).click()
    tab = next
    await frames()
  }
  const state = async (who = '', list = all, rows = machines, names = rows) => {
    sample = 44; change = who; offered = list; current = rows; listed = names
    // The replacement may start with an earlier CPU timestamp.
    if (rows[0] !== machines[0] || names[0] !== machines[0]) replaced = true
    const overview = p.waitForResponse('**/client/overview')
    send('GUILD_CREATE', guild)
    await (await overview).finished()
    if (who === 'owner' || who === 'device') {
      await p.waitForFunction(() => location.hash === '#/channels')
      await p.evaluate((page) => { location.hash = page }, NO_CHAT)
      if (tab) await open(tab)
    }
    await frames()
  }
  await p.goto(`${origin}/${NO_CHAT}`)
  if (phone === 'app') await overlayOn(p)
  if (tab) await open(tab)
  await shown(11)
  return { p, panel, reads, meters, accounts, history, poll, release, state, shown, open, send, frames, all, machines, fresh, errors }
}

async function pauseBack({ p }: Awaited<ReturnType<typeof scene>>) {
  await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack') && !document.querySelector('.sidebar.open'))
  await p.evaluate(() => {
    // The store holds what came for a second at most (store.hold), and this slide stands for as long as the test needs.
    const later = window.setTimeout
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => ms === 1000 ? 0 : later(fn, ms, ...args)) as typeof later
    document.querySelector<HTMLButtonElement>('.chat-header .menu')!.click()
    window.setTimeout = later
    const slide = document.querySelector('.app > .chat')!.getAnimations()
    if (!slide.length || !document.documentElement.hasAttribute('data-stack')) throw new Error('Back did not start a slide')
    for (const animation of slide) animation.pause()
    window.addEventListener('finish-slide', () => slide.forEach(a => a.play()), { once: true })
  })
}

const colourBots = {
  maple: { discord_user_id: '510008', name: 'Maple', color: 0xe74c3c },
  cedar: { discord_user_id: '510010', name: 'Cedar', color: 0xe74c3c },
}

for (const [loss, status] of inTurn([['registration', 200], ['disappearance', 403], ['registration', 403], ['disappearance', 200]] as const, 2)) {
  check(`machine colour during Back: ${loss}, late ${status}`, async () => {
    const s = await scene(null, true, 'browser', true)
    const { p } = s
    const writes = { maple: [] as number[], cedar: [] as number[] }
    const title = p.locator('.side-title')
    const picker = (name: string) => p.getByRole('group', { name: `${name} colour`, exact: true })
    const open = async () => {
      await p.locator('.sidebar.open .user-panel-me').click()
      await p.locator('.profile-dock button').click()
      await p.locator('.settings-phone-row', { hasText: /^Devices$/ }).click()
    }
    // The colours of each stand on the page behind its row.
    const over = p.locator('.settings-behind > .behind')
    const at = async (name: string, look: () => Promise<unknown>) => {
      await p.locator('.settings-push.page .settings-item.opens', { hasText: name }).click()
      await picker(name).waitFor()
      await look()
      await over.getByRole('button', { name: 'Back' }).click()
      await over.waitFor({ state: 'detached' })
    }
    try {
      s.fresh.resolve()
      await p.route('**/client/devices', r => r.fulfill({ json: { devices: [] } }))
      await p.route('**/client/machines/*/color', r => {
        const machine = new URL(r.request().url()).pathname.split('/')[3] as keyof typeof writes
        const { color } = r.request().postDataJSON()
        const first = writes[machine].push(color) === 1
        const code = first && machine === 'maple' ? status : 200
        return r.fulfill({ status: code, headers: first ? { 'x-held': '1' } : {},
          json: code === 200 ? { machine, ...colourBots[machine], color } : { error: 'Old choice refused' } })
      })
      await p.locator('.chat-header .menu').click()
      await open()
      for (const name of ['Maple', 'Cedar']) await at(name, async () => {
        await picker(name).getByRole('button', { name: '#9b59b6' }).click()
        await picker(name).getByRole('button', { name: '#1abc9c' }).click()
        expect(await picker(name).getByLabel(`${name} colour: hex`).inputValue()).toBe('1abc9c')
      })
      await p.locator('body[data-held="2"]').waitFor({ state: 'attached' })
      await p.locator('.settings-push.page .settings-phone-head').getByRole('button', { name: 'Back' }).click()
      await p.locator('.settings-push.page').waitFor({ state: 'detached' })
      await p.evaluate(() => history.back())
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      await p.evaluate((page) => {
        history.replaceState(history.state, '', '#/channels')
        location.hash = page
      }, CHAT)
      await p.locator('.app > .chat .chat-header .menu').waitFor()
      await pauseBack(s)
      const next = loss === 'registration' ? s.machines.map(m => m.name === 'maple' ? { ...m, registration_id: 'new' } : m) : s.machines
      await s.state('First snapshot', s.all, loss === 'disappearance' ? next.slice(1) : next)
      expect(await title.textContent()).toContain(guild.name)
      await s.state('Second snapshot', s.all, next)
      expect(await p.locator('html[data-stack]').count()).toBe(1)
      expect(await title.textContent()).toContain(guild.name)
      expect(writes).toEqual({ maple: [0x9b59b6], cedar: [0x9b59b6] })
      await p.evaluate(() => window.dispatchEvent(new Event('finish-slide')))
      await expect.poll(() => title.textContent()).toContain('Second snapshot')
      await s.release()
      await expect.poll(() => writes.cedar).toEqual([0x9b59b6, 0x1abc9c])
      await open()
      await at('Cedar', () => expect.poll(() => picker('Cedar').getByLabel('Cedar colour: hex').inputValue()).toBe('1abc9c'))
      await at('Maple', async () => {
        expect(await picker('Maple').getByLabel('Maple colour: hex').inputValue()).toBe('e74c3c')
        expect(await picker('Maple').getByRole('alert').count()).toBe(0)
      })
      expect(writes.maple).toEqual([0x9b59b6])
      expect(s.errors).toEqual([])
    } finally {
      await p.evaluate(() => window.dispatchEvent(new Event('release')))
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}

// Both states land before Back releases the ordinary store subscribers. Keep
// the previous poll decoded until the replacement has had a chance to load.
const LOSSES = {
  Stats: ['machine', 'registration', 'state', 'overview', 'sibling', 'machine-stats', 'unchanged'],
  Usage: ['machine', 'registration', 'state', 'overview', 'plan-usage', 'unchanged'],
  Logs: ['machine', 'registration', 'state', 'overview', 'sibling', 'machine-log', 'unchanged'],
} as const
// The slides are many and alike: a round has eight of each kind in turn. Who may still see what is in every round.
const slides: Array<[name: string, run: () => Promise<void>, ms?: number]> = []
for (const phone of ['browser', 'app'] as const) for (const tab of TABS) {
  for (const loss of LOSSES[tab]) {
    for (const code of loss === 'machine' ? [200, 403] : [200]) slides.push([`machine slide: ${phone}, ${tab}, ${loss} ${code}`, async () => {
      const s = await scene(tab, true, phone)
      const { p, panel, reads } = s
      await s.poll(22)
      await s.shown(22)
      if (tab === 'Stats') expect(await s.history()).toEqual([2, 2])
      await s.poll(77, code, true)
      const before = { ...reads }
      await pauseBack(s)
      const title = p.locator('.side-title')
      const removed = loss === 'machine' || loss === 'registration' || loss === 'overview' || loss === 'state'
      const next = loss === 'registration' ? s.machines.map((m, i) => i ? m : { ...m, registration_id: 'new' }) : s.machines
      const rows = loss === 'sibling' ? next.slice(0, 1) : next
      await s.state('First snapshot', s.all.filter(f => f !== loss),
        loss === 'machine' || loss === 'overview' ? rows.slice(1) : rows,
        loss === 'machine' || loss === 'state' ? rows.slice(1) : rows)
      expect(await p.locator('html[data-stack]').count()).toBe(1)
      expect(await title.textContent()).toContain(guild.name)
      await s.state('Second snapshot', s.all, next)
      expect(await p.locator('html[data-stack]').count()).toBe(1)
      expect(await title.textContent()).toContain(guild.name)
      expect(reads).toEqual(before)
      const first = await p.evaluate(() => new Promise(resolve => {
        const frame = () => {
          if (document.documentElement.hasAttribute('data-stack')) return void requestAnimationFrame(frame)
          resolve({
            log: !!document.querySelector('.log-row')?.textContent?.includes('Log22'),
            cpu: !!document.querySelector('[aria-label="CPU"][aria-valuenow="22"]'),
            cedar: !!document.querySelector('[aria-label="CPU"][aria-valuenow="23"]'),
            plan: document.querySelector('.db-account-name')?.textContent === 'Report22',
          })
        }
        window.dispatchEvent(new Event('finish-slide'))
        requestAnimationFrame(frame)
      }))
      expect(await title.textContent()).toContain('Second snapshot')
      const again = removed || loss === { Stats: 'machine-stats', Usage: 'plan-usage', Logs: 'machine-log' }[tab] || (tab === 'Stats' && loss === 'sibling')
      expect.soft(first).toEqual({
        log: tab === 'Logs' && !again, plan: tab === 'Usage' && !again,
        cpu: tab === 'Stats' && (!again || loss === 'sibling'),
        cedar: tab === 'Stats' && loss !== 'machine-stats' && loss !== 'sibling',
      })
      s.fresh.resolve()
      if (tab === 'Usage') await panel.getByText('Report44', { exact: true }).first().waitFor()
      await s.frames()
      await s.release()
      if (tab === 'Logs') {
        expect.soft(await panel.locator('.db-log-body').textContent()).toContain(again ? 'Log44' : 'Log77')
        expect(reads).toEqual({ ...before, log: before.log + Number(again) })
      }
      if (tab === 'Usage') {
        expect.soft(await s.accounts.allTextContents()).toEqual(['Report44'])
        expect(reads).toEqual({ ...before, plans: before.plans + 1 })
      }
      if (tab === 'Stats') {
        expect.soft(await panel.locator('[aria-label="CPU"]').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-valuenow'))))
          .toEqual(again ? ['44', '45'] : ['77', '78'])
        expect.soft(await s.history()).toEqual(loss === 'machine-stats' ? [] : again ? [3] : [3, 3])
        expect(reads).toEqual({ ...before, live: before.live + Number(again) })
      }
      await s.poll(88)
      await s.shown(88)
      if (tab === 'Stats') expect(await s.history()).toEqual(removed ? [2, 4] : loss === 'sibling' ? [4, 2] : again ? [2, 2] : [4, 4])
    }, 15000])
  }
}
for (const [name, run, ms] of inTurn(slides.splice(0), 5)) check(name, run, ms)

for (const who of ['owner', 'device']) for (const tab of ['Stats', 'Usage'] as const) check(`a new ${who} during Back clears ${tab} before the first frame`, async () => {
  const s = await scene(tab, true)
  await s.poll(22, 200, true)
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
  await s.poll(55); await s.shown(55)
  if (tab === 'Stats') expect(await s.history()).toEqual([2])
  const result = await s.p.evaluate(() => { document.body.dataset.done = 'yes'; return { ...document.body.dataset } })
  expect(result.started).toBe('true')
  expect(Number(result.frames)).toBeGreaterThan(1)
  expect.soft(result.oldMeter).toBeUndefined()
  expect.soft(result.oldPlan).toBeUndefined()
})

for (const status of [200, 403]) for (const tab of ['Stats', 'Usage'] as const) check(`newer samples win over a delayed ${status} in ${tab}`, async () => {
  const s = await scene(tab)
  await s.poll(22, status, true)
  await s.poll(33); await s.shown(33)
  await s.release()
  if (tab === 'Usage') expect.soft(await s.accounts.allTextContents()).toEqual(['Report33'])
  else {
    expect.soft(await s.meters.evaluateAll(rows => rows.map(el => el.getAttribute('aria-valuenow')))).toEqual(['33', '33', '33'])
    expect.soft(await s.history()).toEqual([2])
  }
  await s.poll(55); await s.shown(55)
  if (tab === 'Stats') expect(await s.history()).toEqual([3])
})

for (const tab of ['Stats', 'Usage'] as const) check(`removing the feature retires a held report and restores only fresh data: ${tab}`, async () => {
  const s = await scene(tab)
  await s.poll(22, 200, true)
  await s.state('', [])
  expect.soft(await s.meters.count()).toBe(0)
  expect.soft(await s.accounts.count()).toBe(0)
  const before = { ...s.reads }
  await s.p.clock.fastForward(10_100); s.send('USAGE_PLANS', {}); await s.frames()
  expect(s.reads).toEqual(before)
  await s.state(); await s.shown(44)
  await s.release()
  await s.shown(44)
  if (tab === 'Stats') expect(await s.history()).toEqual([])
  else expect(await s.accounts.allTextContents()).toEqual(['Report44'])
})

check('a member sees fleet counts without requesting advertised owner reports', async () => {
  const s = await scene('Stats')
  const before = { ...s.reads }
  await s.state('member')
  await s.open('Stats', false)
  expect(await s.panel.locator('.db-h').first().innerText()).toContain('1 of 2 online')
  // The accounts are the owner's: no tab for them, nor for services and logs.
  expect.soft(await s.panel.getByRole('tab').count()).toBe(0)
  expect.soft(await s.meters.count()).toBe(0)
  expect(s.reads).toEqual(before)
})

for (const tab of ['Stats', 'Usage'] as const) check(`a forbidden read clears ${tab} until the next authorised snapshot`, async () => {
  const s = await scene(tab)
  await s.poll(22, 403)
  expect.soft(await s.meters.count()).toBe(0)
  expect.soft(await s.accounts.count()).toBe(0)
  const denied = { ...s.reads }
  await s.p.clock.fastForward(10_100); s.send('USAGE_PLANS', {}); await s.frames()
  expect.soft(s.reads).toEqual(denied)
  await s.state()
  await s.poll(44); await s.shown(44)
  if (tab === 'Stats') expect(await s.history()).toEqual([])
})

for (const [who, tab] of [['owner', 'Usage'], ['device', 'Stats']] as const) {
  check(`a delayed reply after the ${who} changes cannot replace the reopened ${tab}`, async () => {
    const s = await scene(tab)
    await s.poll(22, 200, true)
    await s.state(who)
    await s.shown(44)
    await s.release()
    await s.shown(44)
    if (tab === 'Stats') expect(await s.history()).toEqual([])
    await s.poll(55); await s.shown(55)
    if (tab === 'Stats') expect(await s.history()).toEqual([2])
    else expect(await s.accounts.allTextContents()).toEqual(['Report55'])
  })
}

for (const tab of ['Stats', 'Usage'] as const) check(`closing ${tab} stops its reads and discards an unfinished one`, async () => {
  const s = await scene(tab)
  await s.poll(22, 200, true)
  await s.panel.getByRole('button', { name: 'Close', exact: true }).click()
  await s.panel.waitFor({ state: 'detached' })
  const before = { ...s.reads }
  await s.p.clock.fastForward(10_100); s.send('USAGE_PLANS', {}); await s.frames()
  expect(s.reads).toEqual(before)
  await s.state()
  await s.open(tab)
  await s.shown(44); await s.release()
  await s.shown(44)
  // Opened again within the moment, the line goes on from the last sample; the unfinished one is not in it.
  if (tab === 'Stats') expect(await s.history()).toEqual([2])
})

check('withdrawing one feature leaves the other report intact', async () => {
  const s = await scene('Stats')
  await s.poll(22); await s.shown(22)
  await s.state('', ['machine-stats'])
  expect(await s.history()).toEqual([2])
  await s.open('Usage')
  expect.soft(await s.accounts.count()).toBe(0)
  await s.state('', ['plan-usage'])
  await s.shown(44)
  await s.open('Stats')
  expect(await s.meters.count()).toBe(0)
})

check('Stats and Usage keep what they show through a transient failure', async () => {
  const s = await scene('Stats')
  await s.poll(22); await s.shown(22)
  await s.poll(33, 504)
  await s.shown(22)
  expect(await heardTexts(s.panel.locator('.db-machine-state'))).toEqual(['2 running', 'Offline'])
  await s.open('Usage')
  await s.shown(33)
  await s.poll(35, 504)
  expect.soft(await s.accounts.allTextContents()).toEqual(['Report33'])
  const before = s.reads.plans
  await s.poll(44); await s.shown(44)
  expect(s.reads.plans - before).toBe(1)
  expect(await s.accounts.allTextContents()).toEqual(['Report44'])
  expect(await s.panel.locator('[aria-label="Accounts"] .db-list-head').innerText().then((t) => t.trim())).toBe('Accounts\n1')
})

check('CPU history counts unique samples once and keeps the latest twelve', async () => {
  const s = await scene('Stats')
  await s.poll(11)
  expect(await s.history()).toEqual([])
  for (let i = 12; i <= 24; i++) { await s.poll(i); await s.shown(i) }
  expect(await s.history()).toEqual([12])
  await s.poll(21)
  expect(await s.panel.locator('.db-meter').first().getAttribute('aria-valuenow')).toBe('24')
})

// Keep ids across edits and handoffs. Every write, including a delayed reply,
// ends here. The real sheets, Back entries and account controls run in the page.
async function controls(phone?: 'browser' | 'app') {
  const s = await scene('Usage', !!phone, phone)
  s.fresh.resolve()
  const { p } = s
  const actions = [...features, 'plan-account']
  const rows = ['Current', 'Spare', 'Paid'].map((name, i) => ({
    id: name, name, account: name, provider: 'Claude', kind: i === 2 ? 'key' : 'plan',
    active: !i, active_on: i ? [] : ['maple'], machines: i ? ['maple', 'cedar'] : ['maple'],
    status: 'ok', threads: [], limits: [{ id: 'week', label: 'Weekly', used: 12 }], read_at: 1,
  }))
  const writes: unknown[] = []
  if (phone) rows.push(
    { ...rows[0]!, id: 'Other', account: 'Other', name: 'Other', active_on: ['cedar'], machines: ['cedar'] },
    { ...rows[2]!, id: 'Backup', account: 'Backup', name: 'Backup', machines: ['cedar'] },
  )
  let hold = false
  await p.route('**/client/usage/plans', r => {
    s.reads.plans++
    return r.fulfill({ json: { accounts: rows } })
  })
  await p.route('**/client/usage/plans/**', r => {
    const req = r.request(), body = req.postDataJSON()
    writes.push([req.method(), new URL(req.url()).pathname, body])
    return r.fulfill({ headers: hold ? { 'x-held': '1' } : {},
      json: { results: body.machines.map((machine: string) => ({ machine, ok: true })) } })
  })
  const refresh = async () => {
    const pending = p.waitForResponse('**/client/usage/plans')
    s.send('USAGE_PLANS', {})
    await (await pending).finished()
    await s.frames()
  }
  const view = s.panel
  const row = (name: string) => view.locator('.db-account-row').filter({ has: p.locator('.db-account-name', { hasText: name }) })
  const more = (name: string) => row(name).locator('button').click()
  const pick = () => view.locator('button.db-account[aria-label*="on Maple:"]').click()
  const sheet = p.locator('.sheet-layer')
  const ANSWERS = ':is(.sheet-item, .sheet-answer)'
  const item = (hasText: string) => sheet.locator(ANSWERS, { hasText })
  const pay = item('Use This API Key on Maple')
  const paid = async () => { await pick(); await item('Paid').click(); await pay.waitFor() }
  const signOut = async () => { await more('Spare'); await item('Sign Out').click(); await item('Only on Maple').waitFor() }
  const retired = async (label?: string) => {
    expect.soft(await sheet.count()).toBe(0)
    const stale = label ? item(label) : sheet.locator(`${ANSWERS}:not(:disabled)`).first()
    if (await stale.count()) await stale.click()
    await s.frames()
    expect(writes).toEqual([])
  }
  await s.state('', actions)
  await row('Spare').waitFor()
  // What stood below goes to its place over the new rows, and would take the press meant for one.
  await view.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).filter(a => Number.isFinite(a.effect!.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))))
  return { ...s, rows, writes, actions, refresh, view, row, more, pick, sheet, item, paid, pay, signOut, retired,
    hold: () => { hold = true } }
}

for (const picker of [false, true]) {
  const where = picker ? 'the machine' : 'the account'
  check(`account controls: ${where} retires the menu and sign-out question when actions go away`, async () => {
    const s = await controls()
    await s.more('Spare')
    await s.item('Sign Out').waitFor()
    await s.state()
    expect.soft(await s.sheet.count()).toBe(0)
    await s.state('', s.actions)
    expect.soft(await s.sheet.count()).toBe(0)
    if (await s.sheet.count()) await s.p.keyboard.press('Escape')
    await s.signOut()
    await s.state()
    await s.retired()
  })
  check(`account controls: ${where} sign-out cannot retain a machine no longer on the row`, async () => {
    const s = await controls()
    await s.signOut()
    s.rows[1]!.machines = ['cedar']
    await s.refresh()
    expect(await s.row('Spare').locator('.db-face').evaluateAll(all => all.map(el => el.getAttribute('aria-label')!.toLowerCase()))).toEqual(['cedar'])
    await s.retired()
  })
  check(`account controls: ${where} drops a removed choice from the machine picker`, async () => {
    const s = await controls()
    await s.pick(); await s.item('Spare').waitFor()
    s.rows.splice(1, 1)
    await s.refresh()
    expect(await s.row('Spare').count()).toBe(0)
    await s.retired('Spare')
  })
  check(`account controls: ${where} binds paid confirmation to this machine and account`, async () => {
    const s = await controls()
    await s.paid()
    s.rows[2]!.machines = ['cedar']
    await s.refresh()
    await s.retired()
  })
  check(`account controls: ${where} preserves a valid question across ordinary samples`, async () => {
    const s = await controls()
    await s.paid()
    s.rows[2]!.read_at++
    s.rows[2]!.limits[0]!.used++
    s.rows[1]!.machines = ['maple']
    await s.refresh()
    expect(s.writes).toEqual([])
    await s.pay.click()
    await expect.poll(() => s.writes).toEqual([['POST', '/client/usage/plans/Paid/activate', { machines: ['maple'], confirmed_paid: true }]])
    await s.view.locator('.db-account-said', { hasText: 'Paid is now active on Maple' }).waitFor()
  })
  check(`account controls: ${where} keeps a valid activation result when the report arrives first`, async () => {
    const s = await controls()
    s.hold()
    if (picker) { await s.pick(); await s.item('Spare').click() }
    else { await s.more('Spare'); await s.item('Make Active on Maple').click() }
    await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
    s.rows[0]!.active_on = []
    s.rows[0]!.active = false
    s.rows[1]!.active_on = ['maple']
    s.rows[1]!.active = true
    await s.refresh()
    await s.release()
    await s.view.getByRole('status').filter({ hasText: 'Spare is now active on Maple' }).waitFor()
    expect(s.writes).toHaveLength(1)
  })
}

for (const who of ['owner', 'device']) check(`account controls: ${who} handoff retires a question with identical accounts`, async () => {
  const s = await controls()
  await s.paid()
  await s.state(who, s.actions)
  await s.view.locator('button.db-account').first().waitFor()
  await s.retired()
})

check('account controls: losing the report feature retires the key question even with actions enabled', async () => {
  const s = await controls()
  await s.paid()
  await s.state('', ['machine-stats', 'plan-account'])
  await s.retired()
})

check('account controls: losing the last active machine cannot hide and later revive a paid question', async () => {
  const s = await controls()
  await s.paid()
  s.rows[0]!.active_on = []
  s.rows[0]!.active = false
  await s.refresh()
  expect(await s.view.locator('.db-runs').count()).toBe(0)
  s.rows[0]!.active_on = ['maple']
  s.rows[0]!.active = true
  await s.refresh()
  await s.retired()
})

check('account controls: changing the saved key under the same id retires its row confirmation', async () => {
  const s = await controls()
  await s.more('Paid')
  await s.item('Make Active on Maple').click()
  await s.pay.waitFor()
  s.rows[2]!.name = 'Replacement'
  await s.refresh()
  await s.row('Replacement').waitFor()
  await s.retired()
})

check('account controls: a picker reflects changed active machines when reopened', async () => {
  const s = await controls()
  await s.pick(); await s.item('Spare').waitFor()
  s.rows[0]!.active_on = []
  s.rows[0]!.active = false
  s.rows[1]!.active_on = ['maple']
  s.rows[1]!.active = true
  await s.refresh()
  await s.retired('Spare')
  await s.pick()
  expect(await s.item('Spare').getAttribute('aria-checked')).toBe('true')
})

// Hold the next task after Back lands. The selected action may already be
// queued when its sheet unmounts.
async function deferChoice(s: Awaited<ReturnType<typeof controls>>, choice: string) {
  await s.p.evaluate(() => {
    const target: Window = window
    const later = target.setTimeout
    const jobs: Array<() => void> = []
    target.setTimeout = (fn, ms, ...args) => {
      if (ms !== 0 || typeof fn !== 'function') return later(fn, ms, ...args)
      jobs.push(() => fn(...args))
      return -jobs.length
    }
    window.addEventListener('resume-choice', () => {
      target.setTimeout = later
      for (const run of jobs) run()
    }, { once: true })
  })
  await s.item(choice).click()
  await s.sheet.waitFor({ state: 'detached' })
  expect(s.writes).toEqual([])
  return async () => {
    await s.p.evaluate(() => window.dispatchEvent(new Event('resume-choice')))
    await s.frames()
  }
}

type AccountScene = Awaited<ReturnType<typeof controls>>
type Loss = 'plan-account' | 'plan-usage' | 'registration' | 'omission' | 'unchanged'
async function accountSlide(s: AccountScene, loss: Loss) {
  await pauseBack(s)
  const { p, actions, machines } = s
  const reads = s.reads.plans
  const fleet = loss === 'registration' ? machines.map((m, i) => i ? m : { ...m, registration_id: 'replacement' }) : machines
  const first = loss === 'omission' ? machines.slice(1) : fleet
  await s.state('First snapshot', actions.filter(f => f !== loss), first, machines)
  expect(await p.locator('html[data-stack]').count()).toBe(1)
  await s.state('Second snapshot', actions, fleet)
  expect(await p.locator('html[data-stack]').count()).toBe(1)
  // Other React updates (including closing a retired sheet) may redraw
  // the title. The report subscription itself must still be held.
  expect(s.reads.plans).toBe(reads)
  const readback = p.waitForResponse('**/client/usage/plans')
  return async () => {
    expect(await p.locator('html[data-stack]').count()).toBe(1)
    await p.evaluate(() => window.dispatchEvent(new Event('finish-slide')))
    await (await readback).finished()
    await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack'))
    await s.frames()
    expect(await p.locator('.side-title').textContent()).toContain('Second snapshot')
    expect(s.errors).toEqual([])
  }
}

for (const picker of [false, true]) {
  const where = picker ? 'the machine' : 'the account'
  const phone = picker ? 'app' : 'browser'
  for (const loss of ['plan-account', 'plan-usage', 'registration', 'omission', 'unchanged'] as const) {
    slides.push([`account slide: ${where} queued selection after ${loss}`, async () => {
      const s = await controls(phone)
      if (picker) await s.pick()
      else await s.more('Spare')
      const resume = await deferChoice(s, picker ? 'Spare' : 'Make Active on Maple')
      const finish = await accountSlide(s, loss)
      await resume()
      await finish()
      expect(s.writes).toEqual(loss === 'unchanged' ? [['POST', '/client/usage/plans/Spare/activate', { machines: ['maple'] }]] : [])
    }])
    slides.push([`account slide: ${where} confirmation after ${loss}`, async () => {
      const s = await controls(phone)
      if (picker) await s.paid()
      else await s.signOut()
      const action = picker ? s.pay : s.item('Only on Maple')
      const old = await action.elementHandle()
      const finish = await accountSlide(s, loss)
      expect.soft(await old.evaluate(el => el.isConnected)).toBe(loss === 'unchanged')
      await old.evaluate(el => (el as HTMLElement).click())
      await finish()
      const expected = picker ? ['POST', '/client/usage/plans/Paid/activate', { machines: ['maple'], confirmed_paid: true }]
        : ['DELETE', '/client/usage/plans/Spare', { machines: ['maple'] }]
      expect(s.writes).toEqual(loss === 'unchanged' ? [expected] : [])
    }])
    slides.push([`account slide: ${where} delayed answer after ${loss}`, async () => {
      const s = await controls(phone)
      s.hold()
      if (picker) { await s.pick(); await s.item('Spare').click() }
      else { await s.more('Spare'); await s.item('Make Active on Maple').click() }
      await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
      const finish = await accountSlide(s, loss)
      await s.release()
      const answer = s.view.locator('.db-account-said')
      expect.soft(await answer.count()).toBe(Number(loss === 'unchanged'))
      await finish()
      expect(await answer.count()).toBe(Number(loss === 'unchanged'))
      expect(s.writes).toHaveLength(1)
    }])
    slides.push([`account slide: ${where} visible feedback and delayed readback after ${loss}`, async () => {
      const s = await controls(phone)
      if (picker) { await s.pick(); await s.item('Spare').click() }
      else { await s.more('Spare'); await s.item('Make Active on Maple').click() }
      const answer = s.view.locator('.db-account-said')
      await answer.filter({ hasText: 'Spare is now active on Maple' }).waitFor()
      const stale = s.rows.map(a => a.id === 'Spare' ? { ...a, active: true, active_on: ['maple'] }
        : a.id === 'Current' ? { ...a, active: false, active_on: [] } : a)
      await s.p.route('**/client/usage/plans', r => r.fulfill({ headers: { 'x-held': '1' }, json: { accounts: stale } }), { times: 1 })
      await s.refresh()
      await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
      const finish = await accountSlide(s, loss)
      expect.soft(await answer.count()).toBe(Number(loss === 'unchanged'))
      await finish()
      await s.release()
      expect(await answer.count()).toBe(Number(loss === 'unchanged'))
      expect(await s.view.locator('.db-account[aria-label*="on Maple: Current"]').count()).toBe(1)
      expect(await s.view.locator('.db-account[aria-label*="on Cedar: Other"]').count()).toBe(1)
      expect(s.writes).toHaveLength(1)
    }])
  }
  for (const loss of ['registration', 'omission'] as const) {
    slides.push([`account slide: ${where} Cedar confirmation survives Maple ${loss}`, async () => {
      const s = await controls(picker ? 'browser' : 'app')
      const sibling = await s.view.locator('.db-runs[aria-label="Cedar"]').elementHandle()
      const account = await s.row('Other').elementHandle()
      await s.more('Backup')
      await s.item('Make Active').click()
      const button = s.item('Use This API Key on Cedar')
      await button.waitFor()
      const finish = await accountSlide(s, loss)
      await finish()
      expect(await sibling.evaluate(el => el.isConnected)).toBe(true)
      expect(await account.evaluate(el => el.isConnected)).toBe(true)
      expect(s.writes).toEqual([])
      await button.click()
      await expect.poll(() => s.writes).toEqual([['POST', '/client/usage/plans/Backup/activate', { machines: ['cedar'], confirmed_paid: true }]])
    }])
    slides.push([`account slide: ${where} independent Cedar answer survives Maple ${loss}`, async () => {
      const s = await controls(phone)
      s.hold()
      await s.more('Backup'); await s.item('Make Active').click()
      await s.item('Use This API Key on Cedar').click()
      await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
      const finish = await accountSlide(s, loss)
      await s.release()
      const answer = s.row('Backup').locator('.db-account-said')
      await answer.filter({ hasText: 'Backup is now active on Cedar' }).waitFor()
      await finish()
      expect(await answer.innerText()).toContain('Backup is now active on Cedar')
      expect(s.writes).toHaveLength(1)
    }])
  }
  for (const loss of ['plan-account', 'plan-usage', 'registration', 'omission'] as const) {
    slides.push([`account slide: ${where} old suggested switch after ${loss}`, async () => {
      const s = await controls(picker ? 'browser' : 'app')
      s.rows[0]!.status = 'limited'
      await s.refresh()
      const old = await s.view.locator('.db-switch').elementHandle()
      const finish = await accountSlide(s, loss)
      await old.evaluate(el => (el as HTMLElement).click())
      await finish()
      expect(s.writes).toEqual([])
      await s.view.locator('.db-switch').evaluate(el => (el as HTMLElement).click())
      await expect.poll(() => s.writes).toEqual([['POST', '/client/usage/plans/Spare/activate', { machines: ['maple'] }]])
    }])
    slides.push([`account slide: ${where} queued paid choice after restored report for ${loss}`, async () => {
      const s = await controls(phone)
      await s.pick()
      const resume = await deferChoice(s, 'Paid')
      const finish = await accountSlide(s, loss)
      await finish()
      await resume()
      expect(await s.sheet.count()).toBe(0)
      expect(s.writes).toEqual([])
    }])
    slides.push([`account slide: ${where} old readback before fresh reply after ${loss}`, async () => {
      const s = await controls(phone)
      const stale = s.rows.map(a => a.id === 'Current' ? { ...a, account: 'Outdated' } : a)
      await s.p.route('**/client/usage/plans', r => r.fulfill({ headers: { 'x-held': '1' }, json: { accounts: stale } }), { times: 1 })
      await s.refresh()
      await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
      const finish = await accountSlide(s, loss)
      const fresh = Promise.withResolvers<void>()
      await s.p.route('**/client/usage/plans', async r => {
        await fresh.promise
        await r.fulfill({ json: { accounts: s.rows } })
      })
      await s.release()
      const done = finish()
      await s.p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack'))
      await s.frames()
      expect.soft(await s.row('Outdated').count()).toBe(0)
      expect.soft(await s.row('Other').count()).toBe(Number(loss !== 'plan-usage'))
      fresh.resolve()
      await done
      await s.row('Current').waitFor()
    }])
  }
}
for (const [name, run, ms] of inTurn(slides.splice(0), 5)) check(name, run, ms)

for (const change of ['owner', 'device', 'scope', 'removal', 'refresh']) check(`account controls: queued login choice after ${change}`, async () => {
  const s = await controls()
  await s.more('Spare')
  const resume = await deferChoice(s, 'Make Active on Maple')
  if (change === 'scope') s.rows[1]!.machines = ['cedar']
  if (change === 'removal') s.rows.splice(1, 1)
  if (change === 'owner' || change === 'device') await s.state(change, s.actions)
  else await s.refresh()
  await resume()
  if (change === 'refresh') await expect.poll(() => s.writes).toEqual([['POST', '/client/usage/plans/Spare/activate', { machines: ['maple'] }]])
  else expect(s.writes).toEqual([])
})

check('account controls: a queued picker choice cannot open a new question after feature loss', async () => {
  const s = await controls()
  await s.pick()
  const resume = await deferChoice(s, 'Paid')
  await s.state()
  await resume()
  await s.retired()
})

check('account controls: a newer answer on the same row wins over a delayed one', async () => {
  const s = await controls()
  s.hold()
  await s.more('Spare'); await s.item('Make Active on Maple').click()
  await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
  await s.p.route('**/client/usage/plans/Spare/activate', r => r.fulfill({ json: { results: [{ machine: 'cedar', ok: false, error: 'offline' }] } }))
  await s.more('Spare'); await s.item('Make Active on Cedar').click()
  const answer = s.row('Spare').getByRole('status')
  await answer.filter({ hasText: 'Cedar is offline' }).waitFor()
  await s.release()
  expect(await answer.innerText()).toContain('Cedar is offline')
})

for (const picker of [false, true]) check(`account controls: late ${picker ? 'picker' : 'row'} feedback cannot follow a removed target`, async () => {
  const s = await controls()
  s.hold()
  if (picker) { await s.pick(); await s.item('Spare').click() }
  else { await s.more('Spare'); await s.item('Make Active on Maple').click() }
  await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
  s.rows[1]!.machines = ['cedar']
  await s.refresh()
  s.rows[1]!.machines = ['maple', 'cedar']
  await s.refresh()
  await s.release()
  expect(await s.view.locator('.db-account-said').count()).toBe(0)
  expect(s.writes).toHaveLength(1)
})

// The Hub answers once per chosen machine, in its own order and spelling.
// Exercise the feedback itself, including incomplete replies outside that contract.
const maple = { machine: 'maple', ok: true }
const cedar = { machine: 'cedar', ok: true }
const offline = { machine: 'cedar', ok: false, error: 'offline' }
for (const [label, action, reply, expected] of [
  ['empty activation', 'activate', { results: [] }],
  ['empty sign-out', 'remove', { results: [] }],
  ['missing machine', 'remove', { results: [maple] }],
  ['repeated machine', 'remove', { results: [maple, maple] }],
  ['conflicting duplicate', 'remove', { results: [maple, cedar, { ...offline, machine: 'CEDAR' }] }],
  ['wrong target', 'activate', { results: [cedar] }],
  ['extra machine', 'activate', { results: [maple, cedar] }],
  ['non-boolean success', 'activate', { results: [{ machine: 'maple', ok: 'false' }] }],
  ['success with an error', 'activate', { results: [{ ...maple, error: 'gone' }] }],
  ['failure without a machine name', 'remove', { results: [maple, { ok: false }] }],
  ['wrong result type', 'activate', { results: {} }],
  ['missing results', 'remove', {}],
  ['null entry', 'remove', { results: [maple, null] }],
  ['different case and order', 'remove', { results: [{ ...cedar, machine: 'Cedar' }, maple] }, 'Signed out of Spare on 2 machines'],
  ['activation confirmed', 'activate', { results: [maple] }, 'Spare is now active on Maple'],
  ['machine refused', 'activate', { results: [{ ...maple, ok: false, error: 'gone' }] }, 'Not done: Maple no longer has it'],
  ['one refusal', 'remove', { results: [offline, maple] }, 'Signed out of Spare, except: Cedar is offline'],
  ['all refused', 'remove', { results: [{ ...maple, ok: false, error: 'timeout' }, offline] }, 'Not done: Maple did not answer, Cedar is offline'],
  ['said by the bot', 'activate', { results: [{ ...maple, ok: false, error: 'This login needs a new sign-in (/login). The one in use stays.' }] }, 'This login needs a new sign-in (/login). The one in use stays.'],
  ['said by the bot, beside another', 'remove', { results: [{ ...maple, ok: false, error: 'The login file is locked.' }, offline] }, 'Not done: Maple: The login file is locked, Cedar is offline'],
] as const) check(`action feedback: ${label}`, async () => {
  const remove = action === 'remove'
  const s = await controls()
  const sent: unknown[] = []
  await s.p.route('**/client/usage/plans/**', r => {
    const req = r.request()
    sent.push([req.method(), new URL(req.url()).pathname, req.postDataJSON()])
    return r.fulfill({ json: reply, headers: { 'x-held': '1' } })
  })
  if (remove) {
    await s.signOut()
    expect(sent).toEqual([])
    await s.item('Sign Out on All 2 Machines').click()
  } else {
    await s.more('Spare')
    await s.item('Make Active on Maple').click()
  }
  await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
  expect(sent).toEqual([remove ? ['DELETE', '/client/usage/plans/Spare', { machines: ['maple', 'cedar'] }]
    : ['POST', '/client/usage/plans/Spare/activate', { machines: ['maple'] }]])
  await s.release()
  await expect.poll(() => s.row('Spare').locator('.db-account-said').allTextContents()).toEqual([expected ?? expect.stringMatching(/^Could not confirm/)])
})

for (const remove of [false, true]) check(`action feedback: an empty reply cannot confirm key ${remove ? 'removal' : 'activation'}`, async () => {
  const s = await controls()
  const sent: unknown[] = []
  await s.p.route('**/client/usage/plans/**', r => {
    const req = r.request()
    sent.push([req.method(), new URL(req.url()).pathname, req.postDataJSON()])
    return r.fulfill({ json: { results: [] } })
  })
  if (remove) {
    await s.more('Paid'); await s.item('Remove Key').click()
    await s.item('Only on Maple').waitFor()
  } else await s.paid()
  expect(sent).toEqual([])
  await (remove ? s.item('Only on Maple') : s.pay).click()
  await expect.poll(() => sent).toHaveLength(1)
  expect(sent).toEqual([remove ? ['DELETE', '/client/usage/plans/Paid', { machines: ['maple'] }]
    : ['POST', '/client/usage/plans/Paid/activate', { machines: ['maple'], confirmed_paid: true }]])
  const status = s.view.locator('.db-account-said')
  await status.waitFor()
  expect(await status.innerText()).toMatch(/^Could not confirm/)
})

for (const via of ['the machine', 'report']) check(`action feedback: a delayed success cannot contradict a later switch via ${via}`, async () => {
  const s = await controls()
  s.hold()
  await s.more('Spare'); await s.item('Make Active on Maple').click()
  await s.p.locator('body[data-held="1"]').waitFor({ state: 'attached' })
  // A report can arrive before the answer, or the refresh can still be in flight.
  const active = async (index: number) => {
    s.rows.forEach((a, i) => { a.active = i === index; a.active_on = a.active ? ['maple'] : [] })
    await s.refresh()
  }
  await active(1)
  if (via === 'the machine') {
    await s.p.route('**/client/usage/plans/Current/activate', r => r.fulfill({ json: { results: [maple] } }))
    await s.panel.locator('button.db-account[aria-label*="on Maple: Spare"]').click()
    await s.item('Current').click()
    await s.panel.locator('.db-account-said', { hasText: 'Current is now active on Maple' }).waitFor()
  } else await active(0)
  await s.release()
  expect(await s.panel.locator('.db-account-said').allTextContents()).toEqual(via === 'the machine' ? ['Current is now active on Maple'] : [])
})

check('action feedback: a later report clears a visible activation without reviving it', async () => {
  const s = await controls()
  await s.pick(); await s.item('Spare').click()
  const said = s.panel.locator('.db-account-said')
  await said.filter({ hasText: 'Spare is now active on Maple' }).waitFor()
  for (const active of [1, 0, 1]) {
    s.rows.forEach((a, i) => { a.active = i === active; a.active_on = a.active ? ['maple'] : [] })
    await s.refresh()
    if (!active) expect.soft(await said.count()).toBe(0)
  }
  expect(await said.count()).toBe(0)
  expect(s.writes).toHaveLength(1)
})

check('action feedback: a refusal from the Hub is still shown as a refusal', async () => {
  const s = await controls()
  await s.p.route('**/client/usage/plans/Spare/activate', r => r.fulfill({ status: 400, json: { error: 'maple does not have this account' } }))
  await s.more('Spare'); await s.item('Make Active on Maple').click()
  await s.row('Spare').getByRole('status').filter({ hasText: 'maple does not have this account' }).waitFor()
})

check('phone Back: a complete access check during the slide retires only the queued server name', async () => {
  const s = await scene(null, true)
  const { p } = s
  const me = { id: '510002', username: 'Reader' }
  const server: string[] = [], profile: string[] = []
  const title = p.locator('.side-title')
  const row = (text: string) => p.locator('.settings-phone-row', { hasText: new RegExp(`^${text}$`) })
  const field = (label: string) => p.getByRole('textbox', { name: label, exact: true })
  const pageBack = async () => {
    await p.locator('.settings-push.page .settings-phone-head').getByRole('button', { name: 'Back' }).click()
    await p.locator('.settings-push.page').waitFor({ state: 'detached' })
  }
  const queue = async (section: string, label: string, target: string[]) => {
    await row(section).click()
    const input = field(label)
    await input.fill(`First ${label}`)
    await input.press('Enter')
    await expect.poll(() => target).toEqual([`First ${label}`])
    await input.fill(`Next ${label}`)
    await input.press('Enter')
    await pageBack()
  }
  await p.route(`**/client/guilds/${guild.id}`, r => {
    const name = r.request().postDataJSON().name
    server.push(name)
    return r.fulfill({ headers: server.length === 1 ? { 'x-held': '1' } : {}, json: { ...guild, name } })
  })
  await p.route('**/client/me', r => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    const global_name = r.request().postDataJSON().global_name
    profile.push(global_name)
    return r.fulfill({ headers: profile.length === 1 ? { 'x-held': '1' } : {}, json: { user: { ...me, global_name } } })
  })
  await p.locator('.chat-header .menu').click()
  await p.locator('.sidebar.open .user-panel-me').click()
  await p.locator('.profile-dock button').click()
  await queue('Overview', 'Server Name', server)
  await queue('My Account', 'Display Name', profile)
  await p.evaluate(() => history.back())
  await p.locator('.settings-layer').waitFor({ state: 'detached' })
  await p.locator('body[data-held="2"]').waitFor({ state: 'attached' })
  await p.evaluate((page) => {
    history.replaceState(history.state, '', '#/channels')
    location.hash = page
  }, CHAT)
  await p.locator('.app > .chat .chat-header .menu').waitFor()
  await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack') && !document.querySelector('.sidebar.open'))
  let restored = false
  await p.route('**/client/state', r => {
    const server = { ...guild, name: restored ? 'Restored' : 'Revoked', permissions: restored ? '32' : '0' }
    return r.fulfill({ json: {
      me, device: { id: 'local', name: 'Fixture' }, guild: server, guilds: [server], bot: { id: '510004' }, users: [me], hub_owner: true,
      machines: fleet.map(m => m.name), channels, threads: [], read: {}, features, favourites: [], commands: [], roles: [], members: [],
    } })
  })
  // loadState requests Overview after clearing pendingAccess. Both the
  // start of the refresh and that request must fall inside the same slide.
  await p.evaluate(() => {
    const fetch = window.fetch, data = document.body.dataset
    window.fetch = (...args) => {
      if (args[0] === '/client/state' || args[0] === '/client/overview') {
        const key = args[0].split('/').pop()!
        data[key] = String(document.documentElement.hasAttribute('data-stack'))
      }
      return fetch(...args)
    }
    document.querySelector<HTMLButtonElement>('.chat-header .menu')!.click()
    if (!document.documentElement.hasAttribute('data-stack')) throw new Error('Back did not start a slide')
    const slide = document.querySelector('.app > .chat')!.getAnimations()
    if (!slide.length) throw new Error('Missing navigation animation')
    for (const a of slide) a.pause()
    window.addEventListener('finish-slide', () => slide.forEach(a => a.play()), { once: true })
  })
  const bound = p.waitForResponse('**/client/overview')
  s.send('ACCESS_CHANGED', { guild_id: guild.id })
  await (await bound).finished()
  expect(await p.evaluate(() => [document.body.dataset.state, document.body.dataset.overview])).toEqual(['true', 'true'])
  expect(await title.innerText()).toContain('Example')
  await p.evaluate(() => window.dispatchEvent(new Event('finish-slide')))
  await expect.poll(() => title.innerText()).toContain('Revoked')
  restored = true
  await s.state()
  await expect.poll(() => title.innerText()).toContain('Restored')
  await s.release()
  await expect.poll(() => profile).toEqual(['First Display Name', 'Next Display Name'])
  expect(server).toEqual(['First Server Name'])
  await title.click()
  await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
  await row('Overview').click()
  expect(await field('Server Name').inputValue()).toBe('Next Server Name')
  expect(server).toEqual(['First Server Name'])
  await p.locator('.settings-layer').getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => title.innerText()).toContain('Next Server Name')
  expect(server).toEqual(['First Server Name', 'Next Server Name'])
  expect(profile).toEqual(['First Display Name', 'Next Display Name'])
}, 30_000)
