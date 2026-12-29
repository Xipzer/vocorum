// More of what the surfaces (surfaces-kit.ts) can show, each a state one of them has only now and then: something at work, what
// failed, a list with more in it. For the walk that reads every card's edges (edges-walk.browser.test.ts), which finds a fault only
// where the part stands on the page. A state worth reading gets its line here.

import fs from 'node:fs'
import { generateSnowflake } from 'discord-digital-twin/src'
import { ChannelType, type TextChannel, type ThreadChannel } from 'discord.js'
import type { Route } from 'playwright-core'
import type { BackupView } from '../src/night-copy-types.ts'
import type { UsageReport } from '../src/usage/allow.ts'
import type { ServiceEvent } from '../web/src/api.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { dock, list, mac, samsMac, samsPc } from './dock-kit.ts'
import { atRest, IOS_APP_FEATURES } from './fold-kit.ts'
import { rewriteState, signedOut, waitFor } from './helpers.ts'
import { kimakiModel } from './kimaki-model-bot.ts'
import { ago, channels, chat, DAY, dialog, docked, fleet, HOUR, menu, message, midnight, MIN, panel, pick, PICTURE, SEC, service, settings, type Surface, type Walk } from './surfaces-kit.ts'

const tell = async ({ f }: Walk, method: string, route: string, body: string | object, headers: Record<string, string> = {}) => {
  const r = await fetch(`${f.hub.localUrl}/hub/${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  if (!r.ok) throw new Error(`${route}: ${r.status} ${await r.text()}`)
  return r
}
const thread = async ({ f }: Walk, name: string) => await f.demo.kimaki.threads.create({ name }) as ThreadChannel
const box = ({ p }: Walk) => p.locator('.app > .chat .composer textarea').first()
const send = async (at: Walk, words: string) => { await box(at).fill(words); await (at.touch ? at.p.locator('.composer .send').first().tap() : box(at).press('Enter')) }

/** A sound file that long, with nothing to hear in it. */
const silence = (seconds: number) => {
  const size = seconds * 16_000, wave = Buffer.alloc(44 + size)
  wave.write('RIFF', 0); wave.writeUInt32LE(36 + size, 4); wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22); wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(16_000, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write('data', 36); wave.writeUInt32LE(size, 40)
  return wave
}

/** What the counts, the timeline and the waits of his devices could be. */
const COUNTS = {
  on: true, since: ago(20 * DAY).slice(0, 10), days: 7, counted: 7, total: { opens: 412, dwell: 32_400, watch: 3600, rows: 40 },
  surfaces: [{ surface: 'thread', opens: 300, dwell: 25_200, watch: 3600 }, { surface: 'inbox', opens: 90, dwell: 3600, watch: 0 }, { surface: 'settings', opens: 22, dwell: 1200, watch: 0 }],
  viewports: [{ viewport: 'wide', dwell: 21_600, watch: 3600 }, { viewport: 'phone', dwell: 7200, watch: 0 }], devices: [{ device: 'desktop', dwell: 21_600, watch: 3600 }, { device: 'phone', dwell: 7200, watch: 0 }, { device: 'tablet', dwell: 3600, watch: 0 }],
  actions: [{ surface: 'composer', action: 'send', n: 210 }, { surface: 'inbox', action: 'open', n: 12 }],
} satisfies UsageReport
const SPEED = { days: 7, devices: [
  { name: 'Pocket phone', wrong: 12, counts: { older: 28, retried: 1 }, rows: [{ id: 'open-here', n: 412, mid: 64, tenth: 118 }, { id: 'open-kept', n: 88, mid: 96, tenth: 340 }, { id: 'open-hub', n: 12 }, { id: 'list', n: 2703, mid: 44, tenth: 61, was: 72 }, { id: 'mic', n: 32, mid: 733, tenth: 1144 }] },
  { name: 'Desk computer in the upstairs room', wrong: 0, counts: {}, rows: [{ id: 'open-hub', n: 40, mid: 380, tenth: 900 }, { id: 'wheel', n: 4065, mid: 12, tenth: 13 }] },
] }
/** Logins and keys of every kind: one that ends, one out of credit, one past his own limit, one signed out, one that waits. */
const plans = ({ f, s }: Walk) => {
  const now = Date.now(), week = (used: number, left = 3 * DAY) => ({ id: 'seven_day', label: 'Weekly', used, window: 7 * DAY, resets_at: now + left }), threads = [f.demo.thread, s.pier, s.mill, s.queue, s.cards].map(({ id, name }, i) => ({ id, name, working: i === 0 }))
  const one = (id: string, more: object) => ({ id, provider: 'Claude', kind: 'plan', name: 'Max', status: 'ok', active: false, machines: ['studio'], limits: [], threads: [], read_at: now - MIN, ...more }), many = ['studio', 'laptop', 'workstation', 'attic', 'cellar', 'boat']
  return [
    one('claude:sam', { account: 'sam@example.com', machines: ['studio', 'laptop', 'workstation'], active: true, active_on: ['studio', 'laptop'], threads, limits: [{ id: 'five_hour', label: '5-hour', used: 84, window: 5 * HOUR, resets_at: now + 2 * HOUR }, week(47)], own_limit: { all: 60 }, own_limit_on: ['studio'], extra: { enabled: true, used: 12, limit: 50 } }),
    one('claude:shop', { account: 'shop@example.com', status: 'limited', until: now + 2 * DAY, limited_by: { limit: 'Weekly' }, limits: [week(100)], own_limit_on: ['studio'], own_limit: { all: 40 }, at_own_limit: ['studio'], active: true, active_on: ['studio'] }),
    one('chatgpt:robin', { provider: 'ChatGPT', name: 'Pro', account: 'robin@example.com', status: 'login', threads: threads.slice(0, 1) }),
    one('chatgpt:old', { provider: 'ChatGPT', name: 'Free', account: 'old@example.com', status: 'login' }),
    one('anthropic:key', { provider: 'Anthropic', kind: 'key', name: 'Agents key', hint: 'sk-…4f2a', status: 'credit', since: now - 2 * HOUR, spend: { today: 4.2, month: 231.64 }, spend_limit: { month: 300 }, limits: [{ id: 'rpm', label: 'Requests', used: 12, limit: 50, unit: 'requests', window: MIN, resets_at: now + 30 * SEC }] }),
    one('claude:ends', { name: 'Pro', account: 'studio@example.com', machines: many, limits: [week(20)], ends: [{ machine: 'studio', at: now + DAY, about: true }] }),
  ]
}
const withPlans = async (at: Walk) => {
  const read = Date.now(), accounts = plans(at)
  await at.p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts, read_at: read } }))
}

/** As their machine has it: one agent sleeps, another left two things running and knows when they end. */
const resting = async ({ p, s }: Walk) => {
  const now = Date.now(), how: Record<string, object> = {
    [s.pier.id]: { sleep: { until: now + HOUR, reason: 'The paint has to dry' } },
    [s.mill.id]: { activity: { source: 'agent', working: false, workers: false, background: 2, endsFrom: now - 12 * MIN, endsAt: now + 28 * MIN } },
  }
  await p.route('**/client/overview*', async (r) => {
    const response = await r.fetch(), body = await response.json() as { sessions: Array<{ id: string }> }
    await r.fulfill({ response, json: { ...body, sessions: body.sessions.map((one) => how[one.id] ? { ...one, state: 'idle', sendChoice: true, ...how[one.id] } : one) } })
  })
}

/** The app before it is let in: with no hub yet or, with `info`, as it says of itself. What it does with a code waits for `answers`. */
const first = async (at: Walk, info: object = {}) => {
  const { p, f, touch } = at
  await signedOut(at.p)
  await p.addInitScript(`(() => {
    const app = (window.__TAURI_INTERNALS__ ??= { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async () => null }), inner = app.invoke
    const said = { hubs: [{ id: 'a1', name: 'Attic', own: true, here: true, front: true, unread: 0, call: false }, { id: 'b2', name: 'Studio', own: false, here: false, front: false, unread: 3, call: false }], hub_known: { id: 'b2', name: 'Studio', changed: true } }
    app.invoke = async (cmd, args) => /^pair/.test(cmd) ? new Promise((_, no) => { window.answers = no }) : said[cmd] ?? inner(cmd, args)
  })()`)
  await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.97', platform: touch ? 'ios' : 'linux', paired: false, signedOut: false, origin: null, device: null, pendingLink: null, features: ['pair-code', 'pair-advanced'], ...info } }))
  await p.goto(`${f.origin}/`)
}
/** Two hubs in the app, this page that of the first. */
const beside = (place: object) => ({ features: ['pair-code', 'pair-advanced', 'two-hubs'], place: { id: 'a1', name: 'Attic', named: true, others: 1, new: false, ...place } })

export const STATES: Surface[] = [
  { name: 'usage, its views', walk: async (at) => {
    const { p, press, look } = at, view = (name: string) => p.locator('.usage').getByRole('tab', { name })
    await fleet(at); await withPlans(at)
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, features: [...new Set([...(state.features ?? []), 'telemetry-timeline', 'telemetry-speed', 'plan-usage'])] }))
    await p.route('**/client/x/usage/report*', (r) => r.fulfill({ json: COUNTS }))
    await p.route('**/client/telemetry/timeline/speed', (r) => r.fulfill({ json: SPEED }))
    await at.f.go(p, '#/x/usage')
    await p.locator('.pl-list, .pl > .cards').first().waitFor(); await look('Usage, limits of every kind')
    if (await p.locator('.pl > .cards').count()) { await press(p.locator('.pl .settings-item.opens', { hasText: 'sam@example.com' })); await p.locator('.behind').waitFor(); await look('Usage, a login on its page') }
    const paged = await p.locator('.behind').count() > 0
    const more = paged ? p.locator('.behind .settings-item.opens', { hasText: 'Threads' }) : p.locator('.pl-uses[aria-haspopup]').first()
    await press(more); await p.waitForTimeout(400); await look('Usage, who uses a login'); await p.keyboard.press('Escape')
    if (paged) { await p.waitForTimeout(400); await press(p.locator('.behind .settings-phone-head button')); await p.locator('.behind').waitFor({ state: 'detached' }) }
    await press(view('Activity')); await p.locator('.us-table').first().waitFor(); await look('Usage, activity')
    await press(p.getByRole('button', { name: 'Clear usage data' })); await p.waitForTimeout(400); await look('Dialog, clear usage data'); await p.keyboard.press('Escape')
    await press(view('Speed')); await p.locator('.sp-rows').first().waitFor(); await look('Usage, speed')
  } },
  { name: 'usage in machines', walk: async (at) => {
    const { p, press, look, touch } = at
    await fleet(at); await withPlans(at)
    await channels(at); await openDashboardTab(p, 'Usage', touch); await p.locator('.machines-panel .db-account').first().waitFor(); await look('Machines, usage of every kind')
    const rows = p.locator('.machines-panel .db-account')
    for (const i of [0, 1]) { await press(rows.nth(i)); await p.waitForTimeout(500); await look(`Machines, a login's own card ${i + 1}`); await p.keyboard.press('Escape'); await p.waitForTimeout(400) }
    await press(rows.first()); await p.waitForTimeout(500); await pick(at, 'Usage Limit'); await p.locator('.usage-limit').waitFor(); await look('Dialog, a limit of his own')
  } },
  { name: 'terminal, what ran', walk: async (at) => {
    const { p, press, look } = at, one = (kind: string, text: string, i: number) => ({ session: '1', kind, text, device: 'desktop', at: Date.now() - i * MIN })
    await fleet(at)
    await p.route('**/client/machines/*/terminal/history', (r) => r.fulfill({ json: { entries: [one('end', 'Ended after 15 minutes without typing', 1), one('command', 'journalctl --user -u shop-preview.service --since today | tail -n 40', 2), one('command', 'df -h', 3), one('open', '', 4)] } }))
    await at.f.go(p, '#/x/terminal')
    await press(p.getByRole('button', { name: 'What ran' })); await p.locator('.tm-record > li').first().waitFor(); await look('Terminal, what ran')
  } },
  { name: 'services, all of them', walk: async (at) => {
    const { p, press, look, f, s } = at, unit = 'shop-api.service'
    const timer = { unit: 'site-nightly.timer', kind: 'timer', status: 'waiting', next: ago(-6 * MIN), runs: 'site-nightly.service', schedule: 'every 2 hours', project: 'shop' }
    const events: ServiceEvent[] = [{ unit, at: Date.now() - 2 * HOUR, kind: 'version', detail: '9c1e0b7 → a41f9c2' }, { unit, at: Date.now() - 3 * DAY, kind: 'crashed', detail: null }, { unit, at: Date.now() - 3 * DAY - MIN, kind: 'crashed', detail: null }]
    await panel(at, 'Stats')
    // Started, it does not stay up.
    let fell = false
    const list = () => [
      service('price-feed', { status: 'restarting', restarts: 14, project: 'trading', description: 'Prices from three exchanges', threads: [f.demo.thread.id, s.pier.id], lastRun: { at: ago(MIN), ok: false, error: 'connect ECONNREFUSED 127.0.0.1:5432' } }),
      service('shop-api', { project: 'shop', description: 'Orders and stock on :8787', memory: 4e8, version: 'a41f9c2', threads: [f.demo.thread.id, s.pier.id, s.mill.id] }),
      service('shop-web', { project: 'shop', memory: 2e8 }), service('shop-preview', { project: 'shop', status: fell ? 'failed' : 'stopped', since: null }), service('site-nightly', timer), service('site-nightly', { status: 'waiting', timer: timer.unit, project: 'shop', lastRun: { at: ago(HOUR), ok: true, error: null } }), service('disk-watch', { memory: 1e7 }),
    ]
    await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, host: { machine: 'workstation', memory: 62e9 }, services: list() } }))
    await p.route('**/client/services/*/*', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { lines: [{ at: Date.now() - 4 * SEC, level: 'error', text: 'connect ECONNREFUSED 127.0.0.1:5432' }], events, usage: { memory: null, cpu: 0.034 } } })
      : r.fulfill({ json: (fell = r.request().url().includes('shop-preview')) ? { services: list(), outcome: { unit: 'shop-preview.service', verb: 'start', at: Date.now(), status: 'failed' } }
        : { services: list(), outcome: { unit, verb: 'restart', at: Date.now(), status: 'running', stopped: ago(0), since: ago(-SEC), ran: 4 * DAY } } }))
    await openDashboardTab(p, 'Services', at.touch); await p.locator('.machines-panel .service-broken').first().waitFor(); await look('Services, by project')
    const all = p.locator('.machines-panel')
    const shop = all.locator('.service-project', { hasText: 'shop' }).first(), row = all.locator('.service-row', { hasText: 'shop-api' }).first()
    if (!(await row.isVisible())) await press(shop)
    await press(row); await all.locator('.service-detail .history li').first().waitFor(); await look('One service, its history')
    await press(all.getByRole('button', { name: 'Ask agent' }).first()); await p.locator('.ask-form').waitFor(); await look('Ask an agent about a service'); await p.keyboard.press('Escape'); await p.waitForTimeout(400)
    await press(all.getByRole('button', { name: 'Restart', exact: true }).first()); await p.waitForTimeout(400); await look('One service, a restart asked')
    await pick(at, 'Restart')
    await all.locator('.service-outcome').first().waitFor(); await look('One service, what a restart did')
    const other = async (name: string) => { await p.getByRole('button', { name: 'All services' }).first().dispatchEvent('click'); await press(all.locator('.service-row', { hasText: name }).first()); await all.locator('.service-detail').waitFor() }
    await other('site-nightly'); await p.waitForTimeout(300); await look('One service, a job by the clock')
    await press(all.getByRole('button', { name: 'Ask agent' }).first()); await p.locator('.ask-list').waitFor(); await look('Ask an agent, which one'); await p.keyboard.press('Escape'); await p.waitForTimeout(400)
    await other('shop-preview'); await look('One service, one that is stopped'); await press(all.getByRole('button', { name: 'Start', exact: true }).first()); await p.waitForTimeout(400); await pick(at, 'Start')
    await all.locator('.service-outcome.bad').waitFor(); await look('One service, one that did not stay up')
  } },
  { name: 'logs, what repeats', walk: async (at) => {
    const { p, press, look, f } = at, line = (s: number, text: string, level = 'info') => ({ at: Date.now() - (600 - s) * SEC, level, text })
    await fleet(at)
    await p.route('**/client/machines/*/log', (r) => r.request().url().includes('laptop') ? r.fulfill({ status: 409, json: { error: 'offline' } }) : r.fulfill({ json: { lines: [
      ...Array.from({ length: 9 }, (_, i) => line(i, `[TYPING] typing sent to ${i % 3 + 1} threads`)), ...Array.from({ length: 12 }, (_, i) => line(20 + i, `[EVENTS] event came late, taken in order, ${180 + i} ms`, 'warn')),
      line(395, `[EVENTS] run started in thread ${f.demo.thread.id}`), line(400, '[HUB] connect ECONNREFUSED 127.0.0.1:5432', 'error'), line(560, '[JOBS] job card done'),
    ] } }))
    await channels(at); await openDashboardTab(p, 'Logs', at.touch)
    const rows = p.locator('.machines-panel .log-row')
    await rows.first().waitFor(); await look('Logs')
    await press(rows.getByRole('button', { name: /Show each/ }).first()); await p.waitForTimeout(300); await look('Logs, each time of a line')
    await press(rows.filter({ hasText: 'ECONNREFUSED' }).first()); await p.waitForTimeout(300); await look('Logs, a line picked')
    const ask = p.locator('.machines-panel').getByRole('button', { name: /agent/i }).last()
    if (await ask.count()) { await press(ask); await p.waitForTimeout(500); await look('Ask an agent') }
  } },
  { name: 'people in direct messages', walk: async (at) => {
    const { p, press, look } = at, someone = (i: number, name: string) => ({ id: `80000000000000000${i}`, username: name.toLowerCase(), global_name: name, discriminator: '0', avatar: null })
    const people = [someone(1, 'Robin'), someone(2, 'Sam'), someone(3, 'Casey of the far end of the harbour')]
    await rewriteState(p, (state) => ({ ...state, users: [...state.users, ...people], private_channels: people.map((one, i) => ({ id: `81000000000000000${i + 1}`, type: 1, last_message_id: `82000000000000000${i + 1}`, last_message: { id: `82000000000000000${i + 1}`, author_id: one.id, content: 'The latch is ordered, and the keys come on Monday.', attachments: 0 }, recipients: [one] })), mentions: { ...state.mentions, 810000000000000002: 3 } }))
    await channels(at)
    await press(p.getByRole('button', { name: 'Direct messages' }).first()); await p.locator('.dm-row').first().waitFor(); await look('Direct messages, people')
    await press(p.getByRole('button', { name: 'New message' }).first()); await p.getByRole('menuitem').first().waitFor(); await look('New message, to whom'); await p.keyboard.press('Escape'); await p.waitForTimeout(400)
    await menu(at, p.locator('.dm-row').first()); await look('Menu, a direct message')
  } },
  { name: 'someone with a Vocorum of their own', walk: async (at) => {
    const { p, press, look, touch } = at, until = Date.now() + DAY, link = `vocorum://connect/${'a1B2'.repeat(40)}`
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, features: [...new Set([...(state.features ?? []), 'connect-v1'])] }))
    // The app has a camera for the code.
    if (touch) await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.97', platform: 'ios', paired: true, signedOut: false, origin: at.f.origin, device: 'phone', pendingLink: null, features: [...IOS_APP_FEATURES, 'scan'] } }))
    await p.route('**/client/friends', (r) => r.fulfill({ json: { friends: [] } }))
    const mine = { id: 'c1', until, places: 2, taken: [{ id: '1', name: 'Sam' }] }, others = [{ id: 'c2', until, places: 3, taken: [{ id: '2', name: 'Mia' }] }, { id: 'c3', until, places: 1, taken: [] }]
    let made = others
    await p.route('**/client/friends/link', (r) => {
      if (r.request().method() !== 'POST') return r.fulfill({ json: { links: made } })
      made = [mine, ...others]
      return r.fulfill({ json: { ...mine, link } })
    })
    await p.route('**/client/friends/look', (r) => r.fulfill({ json: { name: 'Robin', until } }))
    await channels(at)
    await press(p.getByRole('button', { name: 'Direct messages' }).first()); await press(p.getByRole('button', { name: 'New message' }).first())
    await p.getByRole('menuitem', { name: /^Connect with someone/i }).waitFor(); await pick(at, /^Connect with someone/i)
    const links = dialog(at, 'Connect with someone')
    await links.waitFor(); await look('Dialog, connect with someone')
    // Who has no name yet gives it first (in another script he has one). The hub keeps none, for what is walked after this.
    await p.route('**/client/me', (r) => (r.request().method() === 'PATCH' ? r.fulfill({ json: {} }) : r.fallback()))
    const own = links.getByLabel('Your name, as they see it')
    if (await own.count()) await own.fill('Alex')
    await press(links.getByRole('button', { name: 'Make a link' })); await links.getByRole('img', { name: 'QR code of the link' }).waitFor(); await look('Dialog, connect with someone, a link of his')
    await links.getByLabel('Got a link?').fill(link); await dialog(at, /^Connect with (?!someone)/).waitFor(); await look('Dialog, connect with someone, whose link it is')
  } },
  { name: 'servers in a folder', walk: async (at) => {
    const { p, press, look } = at, names = ['Alpha', 'Bravo', 'Cedar', 'Delta'], id = (i: number) => `70000000000000000${i}`
    await rewriteState(p, (state) => ({ ...state, guilds: [...(state.guilds ?? (state.guild ? [state.guild] : [])), ...names.map((name, i) => ({ id: id(i), name }))], server_order: { revision: 1, items: [state.guild!.id, { id: 'folder0001', name: 'Garden', color: 0x3ba55d, servers: [id(0), id(1)] }, { id: 'folder0002', name: null, color: null, servers: [id(2), id(3)] }] } }))
    await channels(at)
    const folder = p.locator('.rail > .rail-folder').first().locator('.rail-item').first()
    await folder.waitFor(); await look('Servers in folders')
    await press(folder); await p.waitForTimeout(400); await look('Servers, a folder open')
    await (at.touch ? folder.dispatchEvent('contextmenu') : folder.click({ button: 'right' })); await p.getByRole('menuitem', { name: 'Folder Settings' }).waitFor(); await look('Menu, a folder')
    await pick(at, 'Folder Settings'); await p.getByRole('dialog').last().waitFor(); await look('Dialog, a folder')
  } },
  { name: 'at work', walk: async (at) => {
    const { p, press, look, f } = at, one = await thread(at, 'Draw the island'), min = (n: number) => Date.now() - n * MIN
    await one.send('The harbour stands. Next are the bridges.')
    const { activityEpoch } = await (await tell(at, 'POST', 'hello', { features: ['live', 'delivery', 'activity-v1', 'thread-background'] })).json() as { activityEpoch: string }
    await waitFor(() => f.hub.sessions.summaryOf(one.id)?.sendChoice)
    const items = [{ id: 'ses_1', kind: 'task', title: 'Find photos that show the same beach', startedAt: min(9), line: 'Reading the album', lineAt: min(0) }, ...['cd ~/code/garden; sed -i "s/red/green/" lamps.txt', 'Sort the photos of the beach', 'Watch for new photos'].map((title, i) => ({ id: `sh_${i}`, kind: 'shell', title, startedAt: min(20 + i), lastOutput: 'one line' }))]
    const hears = (packet: { t: string; d: { request: string } }) => { if (packet.t === 'THREAD_BACKGROUND') void tell(at, 'PUT', `background/${packet.d.request}`, { items }).catch(() => {}) }
    f.demo.bot.on('raw' as never, hears as never)
    try {
      for (const [i, [label, value, max, unit]] of ([['Bake the terrain', 412, 960, 'tiles'], ['Upload the sounds', 38, 64, 'files']] as const).entries()) await tell(at, 'PUT', `jobs/${one.id}/job-${i}`, { label, value, max, unit, run_id: `run-of-the-harbour-${i}`, at: 1, cancellable: true, message_id: (await one.send(`**${label}** · ${value} of ${max} ${unit}`)).id })
      await tell(at, 'PUT', `queues/${one.id}`, { seq: 1, merge_auto: false, sleep: null, left: [], items: [{ id: 'q-0', from: { kind: 'person', name: 'Sam', userId: f.owner }, text: 'Then look at the harbour lights.', queuedAt: min(3) }, { id: 'q-1', from: { kind: 'agent', name: 'Relay' }, text: '3 messages as one', parts: ['The lamps are up.', 'The pier is short.', 'The sign is done.', 'The boats are in.', 'The nets are dry.'].map((text, i) => ({ id: `q-1-${i}`, queuedAt: min(2), text, from: { kind: 'agent', name: 'Relay' } })), queuedAt: min(2) }] })
      await tell(at, 'PUT', 'activity', { epoch: activityEpoch, seq: 1, threads: [{ id: one.id, running: false, workers: false, waiting: false, background: items.length }] })
      await chat(at, one.id)
      await press(p.locator('.strip-count').first()); await p.locator('.wait-panel[data-open] .wait-section:not(.wait-pending)').nth(1).waitFor(); await look('At work, all of it')
      const rows = p.locator('.wait-panel .job-line')
      if (await rows.count()) { await press(rows.last()); await p.waitForTimeout(500); await look('At work, what a command says') }
    } finally { f.demo.bot.off('raw' as never, hears as never); await tell(at, 'PUT', 'activity', { epoch: activityEpoch, seq: 2, threads: [{ id: one.id, running: false, workers: false, waiting: false }] }) }
  } },
  { name: 'agents at rest', walk: async (at) => {
    await resting(at)
    await channels(at, at.s.mill.id); await openDashboardTab(at.p, 'Running', at.touch)
    await at.p.locator('.agents-panel :is(.ov-item, .run-row) .tally').nth(1).waitFor(); await at.look('Agents, one at rest and how far its work is')
  } },
  { name: 'an agent that sleeps', walk: async (at) => {
    const { p, press, look, s, screen } = at
    await resting(at)
    await chat(at, s.pier.id)
    if (screen === 'computer') { await press(p.locator('.chat-header').getByRole('button', { name: 'More', exact: true })); await p.getByRole('menuitem', { name: 'Wake' }).waitFor(); return void await look('Menu of a thread, its agent asleep') }
    await press(p.locator('.chat-header .chat-title'))
    await p.locator('.agent-now .agent-moon').waitFor(); await look('Page of a thread, its agent asleep')
  } },
  { name: 'files on their way', walk: async (at) => {
    const { p, look, f } = at, file = (name: string, size: number, mimeType: string) => ({ name, mimeType, buffer: Buffer.alloc(size, 7) })
    await p.route(/\/client\/(channels\/\d+\/attachments|uploads?)(\/|\?|$)/, async (r) => { if (/refused/.test(r.request().postData() ?? r.request().url())) return r.fulfill({ status: 413, json: { error: 'Too large for this hub' } }); await new Promise((yes) => setTimeout(yes, 60_000)).catch(() => {}); await r.abort().catch(() => {}) })
    await chat(at, f.demo.website.id)
    await p.locator('input[type=file]').first().setInputFiles([file('harbour.bin', 9 * 1_048_576, 'application/octet-stream'), file('notes.txt', 2000, 'text/plain')])
    await p.locator('.upload-tile, .upload-thumb').nth(1).waitFor(); await look('Files going up')
    await box(at).fill('@'); await p.locator('.palette').first().waitFor(); await look('Files going up, and whom to name'); await box(at).fill('')
    await send(at, 'The files'); await p.waitForTimeout(600); await look('A message with files going up')
  } },
  { name: 'files that did not go up', walk: async (at) => {
    const { p, look, f } = at
    await p.route(/\/client\/(channels\/\d+\/attachments|uploads?)(\/|\?|$)/, (r) => r.fulfill({ status: 413, json: { error: 'This hub takes files up to 100 MB' } }))
    await chat(at, f.demo.website.id)
    await p.locator('input[type=file]').first().setInputFiles([{ name: 'harbour.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2_000_000, 7) }])
    await p.locator('.upload-tile.failed, .upload-thumb.failed').first().waitFor(); await look('A file that did not go up')
  } },
  { name: 'older messages', walk: async (at) => {
    const { p, look } = at, one = await thread(at, 'A long talk')
    for (let i = 0; i < 70; i++) await one.send(`Step ${i + 1} of the plan, said once and then done.`)
    await one.send('# A heading first\n\nand its words')
    await one.send('### A small heading first\n\n- a list\n  - in it one more\n    1. and a third\n- its end')
    await one.send('- a list first\n- its second')
    await one.send('1. numbers first\n2. its second')
    await one.send('> a quote alone')
    await one.send('-# small words alone')
    await one.send('||hidden words|| and\n||hidden\n\nin two parts||')
    for (const content of ['# A card with a heading\nand its words', '### A small heading\n- a list in a card\n- its second']) await one.send({ flags: 1 << 15, components: [{ type: 17, accent_color: 0x3ba55d, components: [{ type: 10, content }] }] } as never)
    let held: (() => void) | null = null
    await p.route('**/client/channels/*/messages?*before=*', async (r) => { if (held === null) await new Promise<void>((yes) => { held = yes }); await r.fulfill({ status: 502, json: { error: 'The hub did not answer' } }).catch(() => {}) })
    await chat(at, one.id); await look('Words of every form')
    await p.locator('.app > .chat .messages').first().evaluate((el) => { el.scrollTop = 0 }); await p.waitForTimeout(500); await look('Older messages on their way')
    ;(held as (() => void) | null)?.(); await p.waitForTimeout(700); await look('Older messages that did not come')
  } },
  { name: 'messages not read', walk: async (at) => {
    const { p, look, f } = at, one = await f.demo.kimaki.guild.channels.create({ name: 'harbour-news', type: ChannelType.GuildText, parent: f.demo.kimaki.parentId! }) as TextChannel
    const first = await one.send('The boats are in.')
    for (let i = 0; i < 3; i++) await one.send(`And the nets are dry, all ${i + 2} of them.`)
    await rewriteState(p, (state) => ({ ...state, read: { ...state.read, [one.id]: first.id } }))
    await at.f.go(p, `#/c/${one.id}`); await p.locator('.new-divider').first().waitFor(); await look('Messages not read yet')
  } },
  { name: 'the workspace, more kinds', walk: async (at) => {
    const { p, press, look, f } = at, one = await thread(at, 'Things to look at'), pane = p.locator('.workspace-pop')
    await one.send('To look at')
    await one.send({ content: 'A table, a sound and a film', files: [{ attachment: Buffer.from('name,kind,count\nLamp,light,4\nRope,gear,12\nSign,wood,1\n'), name: 'stock.csv' }, { attachment: silence(1), name: 'bell.wav' }, { attachment: Buffer.alloc(64), name: 'pier.webm' }] })
    await tell(at, 'PUT', `workspace/${one.id}/items/first`, '<!doctype html><title>First</title><h1>First</h1>', { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'First', 'x-ws-show': '1' })
    await f.go(p, `#/c/${one.id}?w=first`); await pane.waitFor(); await p.waitForTimeout(500)
    await press(pane.locator('.wsp-title')); await p.waitForTimeout(500); await look('Workspace, files in its list')
    const names = ['stock.csv', 'bell.wav', 'pier.webm']
    for (const name of names) {
      const item = p.locator('.wsl-item', { hasText: name }).first()
      if (!(await item.count())) { await press(pane.locator('.wsp-title')); await p.waitForTimeout(400) }
      await press(item); await p.waitForTimeout(700); await look(`Workspace, ${name}`)
    }
  } },
  { name: 'the model of a run', walk: async (at) => {
    await panel(at, 'Running'); 
    if (at.touch) { await menu(at, at.p.locator('.run-row .run-hold').first()); await at.press(at.p.getByRole('menuitem', { name: 'Change Model' })) } else await at.press(at.p.locator('.run-model button').first())
     await at.p.waitForTimeout(500); await at.look('Menu, the model of a run')
  } },
  { name: 'his status', walk: async (at) => {
    const { p, press, look } = at
    await channels(at)
    await press(p.locator('.user-panel-me')); await p.locator('.self-card, .profile-dock').first().waitFor()
    await press(p.locator('.profile-presence').or(p.getByRole('button', { name: /^Status:/ })).first()); await p.waitForTimeout(400); await look('Menu, his status')
  } },
  { name: 'shared from another app', walk: async (at) => {
    const { p, look, f } = at
    await chat(at, f.demo.website.id)
    await p.evaluate(async () => {
      const c = await caches.open('vocorum-share')
      for (const i of [0, 1]) await c.put(`/share/file/hold/${i}`, new Response(`notes ${i}`, { headers: { 'x-name': `notes-${i + 1}.txt`, 'content-type': 'text/plain' } }))
      await c.put('/share/meta', Response.json({ id: 'hold', text: 'For the harbour', files: 2 }))
      location.hash = '#/share'
    })
    await p.locator('.share-file').first().waitFor(); await look('Dialog, shared from another app')
  } },
  { name: 'docked chats, their devices', walk: async (at) => {
    const { p, look, f } = at, own = { compare: null, job: null, large: [], devices: [mac, { ...samsPc, id: 'mine-pc', mine: true, name: 'Attic computer' }], absent: [] }
    await docked(at, { list: list([dock({ label: 'Sam', devices: [mac, samsMac, samsPc] })], { own } as never) })
    await f.go(p, '#/x/docked'); await p.waitForTimeout(700); await look('Docked chats, his devices')
  } },
  { name: 'what other agents wrote', walk: async (at) => {
    const { p, press, look, f } = at, garden = await f.demo.website.threads.create({ name: 'Garden pages' }), shop = await f.demo.website.threads.create({ name: 'Checkout page' })
    const agent = (content: string, more: object = {}) => f.hub.twin.simulateUserMessage({ channelId: shop.id, userId: f.hub.options.config.botUserId, content, ...more })
    const from = (options: object) => ({ embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab12', options })}` } }], extra: { writer: { machine: 'studio', thread: garden.id } } })
    await agent('Yes. I ask the garden pages which ones sell best.')
    await agent('Garden to Checkout: which three plants sell best in winter?\n\n- one line for each\n- no more than **three**', from({ sourceThreadId: garden.id }))
    await agent('**Garden pages** answers "Which three plants sell best?":\n\nFern, ivy and holly. The pictures are in the shop’s folder.', from({ answers: { id: 'q1', thread: garden.id, state: 'answered' } }))
    await agent(`-# » Merged 3 queued messages\n-# **CLI** 14:45: The pictures are cut to the new size.\n-# from studio · thread ${garden.id} · session ses_example\n-# **CLI** 14:47: The price of the fern is 12.\n-# **CLI** 14:49: The page is up.\n-# Merged into one queued message`)
    await agent('The three plants stand under the basket now.')
    await agent(`<@${f.hub.options.config.ownerUserId}> The ferns are sold out. Which others shall stand there?`, from({ threadId: shop.id, sourceThreadId: garden.id }))
    await chat(at, shop.id); await p.locator('.message .steps').first().waitFor(); await look('What other agents wrote')
    // A long name of a thread lies over the middle of its line.
    for (const one of await p.locator('.message .steps > button').all()) { await one.dispatchEvent('click'); await p.waitForTimeout(150) }
    await p.waitForTimeout(400); await look('What other agents wrote, all of it')
  } },
  { name: 'an agent that asks for something', walk: async (at) => {
    const { p, press, look } = at, ask = (id: string, more: object) => ({ id, kind: 'invite', summary: 'Invite robin to this server', reason: 'Robin reviews the release notes', origin: 'agent session docs', status: 'pending', created_at: Date.now() - HOUR, expires_at: Date.now() + DAY, ...more })
    await p.route('**/client/requests', (r) => r.fulfill({ json: { requests: [ask('r1', {}), ask('r2', { summary: 'Invite kit to this server', status: 'failed', decided_at: Date.now() - MIN, result: { error: 'The name is taken' } })] } }))
    await channels(at); await press(p.locator('.inbox-button').first()); await p.locator('.request-card').first().waitFor(); await look('Inbox, an agent that asks')
  } },
  { name: 'the devices of docked chats', walk: async (at) => {
    const { p, press, look } = at, own = { compare: null, large: [{ dock: 'dock-sam', device: 'mine-pc', bytes: 4.2e8 }], devices: [{ ...mac, device: mac.id, in: true, kind: 'macos' }, { ...samsPc, device: 'mine-pc', id: 'mine-pc', mine: true, name: 'Attic computer', kind: 'windows', in: false, signed_in: Date.now() - DAY }], absent: [{ device: mac.id, docks: ['dock-sam'] }], job: null }
    await docked(at, { list: list([dock({ label: 'Sam', devices: [mac, samsMac, samsPc] })], { own } as never) })
    await channels(at); await press(p.getByRole('button', { name: 'Direct messages' }).first())
    await press(p.getByRole('button', { name: 'Docked chats menu' }).first()); await p.waitForTimeout(300); await pick(at, 'Your Devices')
    await p.locator('.dock-own').waitFor(); await look('Docked chats, his own devices')
  } },
  { name: 'a docked chat with two devices', walk: async (at) => {
    const { p, press, look } = at
    await docked(at, { list: list([dock({ label: 'Sam', devices: [mac, samsMac, samsPc] })]), said: { 'dock-sam': { messages: [{ id: 'm1', device: samsMac.id, mine: false, text: 'Did the keys arrive?', at: Date.now() - HOUR, copiedFrom: null }], lines: [{ line: 'docked', at: Date.now() - DAY, device: samsMac.id, name: samsMac.name, mine: false, by: null }], more: false } } })
    await channels(at); await press(p.getByRole('button', { name: 'Direct messages' }).first()); await press(p.locator('.dock-list .channel', { hasText: 'Sam' }))
    await p.getByRole('button', { name: 'Start writing' }).waitFor(); await look('Docked chat, who reads it on two devices')
    await press(p.getByRole('button', { name: 'Start writing' })); await p.getByPlaceholder('Message Sam').waitFor(); await look('Docked chat, two devices')
    await press(p.getByRole('button', { name: 'Who can read this' }).first()); await p.getByRole('dialog').last().waitFor(); await look('Dialog, who can read a docked chat')
  } },
  { name: 'settings of his devices', walk: async (at) => {
    const { p, press, look, screen } = at, bot = (n: number, name: string, color: number | null) => ({ discord_user_id: `83000000000000000${n}`, name, color })
    await fleet(at)
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, machine_bots: { workstation: bot(1, 'Workstation', 0x3ba55d), studio: bot(2, 'Studio', null) } }))
    await settings(at)
    await press(p.locator(screen === 'phone' ? '.settings-phone-row' : '.settings-nav-item').filter({ hasText: /^Devices/ }).first())
    const body = p.locator(screen === 'phone' ? '.settings-push.page .settings-content' : '.settings-content').last(), button = (name: string | RegExp) => body.getByRole('button', { name }).first()
    if (screen === 'phone') {
      const over = p.locator('.settings-behind > .behind')
      await press(button('desktop')); await press(over.getByRole('button', { name: 'Rename' })); await over.getByRole('textbox', { name: 'Device name' }).fill('Desk upstairs'); await p.waitForTimeout(300); await look('Settings, Devices, another name')
      await press(over.getByRole('button', { name: 'Log Out' })); await p.waitForTimeout(300); await look('Settings, Devices, one to be signed out')
      return
    }
    await button('Rename').waitFor(); await button(/change colour$/).click(); await p.waitForTimeout(300); await look('Settings, Devices, a colour of a machine')
    await button('Rename').click(); await body.getByRole('textbox', { name: 'Device name' }).first().fill('Desk upstairs'); await p.waitForTimeout(300); await look('Settings, Devices, another name'); await body.getByRole('button', { name: 'Cancel' }).first().click()
    await button('Log Out').click(); await p.waitForTimeout(300); await look('Settings, Devices, one to be signed out')
  } },
  { name: 'nothing there', walk: async (at) => {
    const { p, look, touch } = at
    await fleet(at)
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: 'studio', online: true, waiting: 0, running: 0, failed: 0 }], sessions: [], server_time_ms: Date.now() } }))
    await p.route('**/client/today*', (r) => r.fulfill({ json: { since: midnight(), threads: [], jobs: {} } }))
    await p.route('**/client/asks**', (r) => r.fulfill({ json: { missing: [], asks: [] } }))
    await p.route('**/client/schedules', (r) => r.fulfill({ json: { schedules: [] } }))
    await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [] } }))
    await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, host: { machine: 'studio', memory: 62e9 }, services: [] } }))
    await p.route('**/client/services/programs', (r) => r.fulfill({ json: { programs: [] } }))
    await p.route('**/client/machines/*/log', (r) => r.fulfill({ json: { lines: [] } }))
    await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [], read_at: Date.now() } }))
    for (const tab of ['Today', 'Asked', 'Running', 'Waiting', 'Failed', 'Scheduled', 'Services', 'Logs', 'Usage'] as const) {
      if (tab === 'Today' || tab === 'Services') { await at.f.go(p, '#/'); await channels(at) }
      await openDashboardTab(p, tab, touch); await p.waitForTimeout(400); await look(`Nothing there, ${tab}`)
    }
  } },
  { name: 'where threads begin', walk: async (at) => {
    const { p, look, f } = at, { kimaki, bot } = f.demo, field = box(at), had = bot.rawListeners('interactionCreate')
    const kept = [...(await kimaki.guild.commands.fetch()).values()].map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
    await kimakiModel(f.demo)
    try {
      await kimaki.send('The next one starts here.')
      await chat(at, kimaki.id)
      await p.locator('.new-thread-model .model-pill').waitFor(); await look('Message box, the model of a new thread')
      await field.fill('/compact '); await p.locator('.slash-head').waitFor(); await look('Message box, a command under the model'); await field.fill('')
      await menu(at, message(at, 'The next one starts here.').locator('.markdown').first()); await pick(at, /^Reply$/)
      await p.getByRole('button', { name: 'Cancel reply' }).waitFor(); await look('Message box, an answer under the model')
      await field.fill('/compact '); await p.locator('.slash-head').waitFor(); await look('Message box, a command in an answer')
    } finally {
      bot.removeAllListeners('interactionCreate'); for (const one of had) bot.on('interactionCreate', one as never)
      await kimaki.guild.commands.set(kept)
    }
  } },
  { name: 'steps of a run', walk: async (at) => {
    const { p, look, f } = at, one = await thread(at, 'Speed up the docs')
    await tell(at, 'POST', 'hello', { features: ['live', 'delivery'] })
    for (const line of ['The map is ready. Now the docs.', '-# ┣ shell _Build the docs_', '-# thought · 15s · The build is slow because of the images', '-# ┣ read _docs/images.md_', '-# thinking · 12s · Resize the images before the build']) await one.send(line)
    await waitFor(() => f.hub.sessions.summaryOf(one.id)?.machine)
    await chat(at, one.id); await one.sendTyping()
    const live = (seq: number, body: object) => tell(at, 'PUT', `live/${one.id}`, { seq, run: 'run-1', ...body })
    await live(1, { reasoning: { block: 'b1', offset: 0, text: '**Sizing the images**\n\nThe build spends most of its time on them.\n\n- made once\n- kept with the pages' }, tools: [{ id: 't1', name: 'shell', title: 'Resize the images', status: 'running', progress: '[01/41] map-1.png\n[02/41] map-2.png' }] })
    await p.locator('.steps-live').waitFor(); await look('Steps of a run, as it goes on')
    await live(2, { reasoning: null, tools: [] })
  } },
  { name: 'voice notes', walk: async (at) => {
    const { p, press, look } = at, one = await thread(at, 'Said aloud'), said = [await one.send('A note'), await one.send('Another')].map((m) => m.id), sound = silence(12)
    await p.route(`**/client/channels/${one.id}/messages?*`, async (r) => {
      const json = await (await r.fetch()).json() as { messages: Array<{ id: string }> }
      for (const m of json.messages) if (said.includes(m.id)) Object.assign(m, { flags: 8192, content: m.id === said[0] ? 'The pier is open, and the lamps are lit.' : '', voice_note: { attachment_id: m.id, duration_secs: 12 }, attachments: [{ id: m.id, filename: 'voice-message.ogg', content_type: 'audio/wav', size: sound.length, duration_secs: 12, waveform: 'AAhgfA==', url: `/attachments/${m.id}/voice-message.ogg?ex=12&hm=ab` }] })
      await r.fulfill({ json })
    })
    await p.route('**/attachments/**', (r) => said.some((id) => r.request().url().includes(id)) ? r.fulfill({ contentType: 'audio/wav', body: sound }) : r.fallback())
    await chat(at, one.id); await p.locator('.voice-message').nth(1).waitFor(); await look('Voice notes, one with its words')
    await press(p.locator('.voice-message').last().getByRole('button').first()); await p.waitForTimeout(500); await look('A voice note that plays')
  } },
  { name: 'in a call, muted', walk: async (at) => {
    const { p, press, look, s } = at, by = (name: RegExp) => p.locator('.voice-room, .voice-controls').getByRole('button', { name }).first()
    await p.routeWebSocket(/\/client\/voice/, () => {})
    await at.f.go(p, `#/c/${s.lounge.id}`)
    await press(p.getByRole('button', { name: 'Join voice' })); await p.locator('.voice-controls').first().waitFor()
    if (await by(/^Mute$/).count()) await press(by(/^Mute$/))
    await p.waitForTimeout(300); await look('In a call, muted')
    await press(p.getByRole('button', { name: /^(Voice Settings|Audio Output)$/ }).first()); await p.locator('.sheet, [role="menu"]').first().waitFor(); await p.waitForTimeout(300); await look('Menu, a call')
  } },
  { name: 'the nightly backup', walk: async (at) => {
    const { p, press, look, f } = at, good = { at: midnight() - DAY + 3 * HOUR, bytes: 84e6 }, found = ['Dropbox', 'attic'].map((name) => ({ name, path: `/media/${name}` }))
    await p.context().addInitScript(() => { const bytes = new Uint8Array([1]).buffer; Object.assign(window, { PublicKeyCredential: class {} }); Object.defineProperty(navigator, 'credentials', { value: { get: async () => ({ id: 'AQ', rawId: bytes, type: 'public-key', getClientExtensionResults: () => ({}), response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: null } }) } }) })
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, confirm_on: [{ id: state.device.id, name: state.device.name }] }))
    await p.route(/\/client\/backup(\?places)?$/, (r) => r.fulfill({ json: { choice: 'folder', running: false, looking: false, found, folder: found[0]!.path, name: 'Dropbox', here: { ...good, why: 'The disk of the hub’s computer is full. Free some space there: it tries again by itself.' }, there: { at: good.at, bytes: 6.8e9 } } satisfies BackupView }))
    await p.route('**/client/secrets/backup-key{,/*}', (r) => r.fulfill({ json: r.request().url().endsWith('/confirm') ? { challengeId: 'c', options: { challenge: 'AQ', allowCredentials: [] } } : { value: 'EXAMP-0EKEY-0MADE-0VPKG-00000-11111' } }))
    await f.go(p, `#/c/${f.demo.website.id}`); await p.evaluate(() => { location.hash = '#/settings/backup' })
    const page = p.locator('.settings-content').last()
    await page.getByRole('radiogroup', { name: 'Every night' }).waitFor(); await look('Settings, Backup, one that failed')
    if (at.screen === 'phone') { await press(page.locator('.settings-item.opens').first()); const over = p.locator('.settings-behind > .behind'); await over.waitFor(); await look('Settings, Backup, what failed'); await atRest(p); await over.getByRole('button', { name: 'Back', exact: true }).tap(); await over.waitFor({ state: 'detached' }) }
    // The app confirms by itself, which nothing stands in for here.
    if (await p.evaluate(() => !('__TAURI_INTERNALS__' in window))) { await press(page.getByRole('button', { name: 'Show', exact: true })); await page.locator('.settings-secret-value').waitFor(); await look('Settings, Backup, its key') }
    await press(page.getByRole('button', { name: 'Change', exact: true })); if (at.screen === 'phone') await press(page.getByRole('button', { name: 'Another folder' })); await page.getByRole('textbox', { name: 'Full path of a folder' }).waitFor(); await look('Settings, Backup, another folder')
  } },
  { name: 'what the setup lacks', walk: async (at) => {
    const { p, press, look, screen } = at, row = (id: string, more: object) => ({ id, group: 'hub', state: 'todo', title: 'Alerts on iPhone and iPad', line: 'Apple gives no key for them yet.', ...more })
    const computers = [{ name: 'studio', online: true }, { name: 'laptop', online: false }].map((one) => ({ ...one, registration_id: `r-${one.name}`, features: ['projects'], running: 0, waiting: 0, failed: 0 }))
    const folder = (name: string, under_root: boolean) => ({ path: `${under_root ? '/srv/work' : '/srv/older'}/${name}`, name, kind: 'git', under_root })
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, machines: computers.map((one) => one.name), features: [...new Set([...(state.features ?? []), 'setup-health', 'project-registration'])] }))
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: computers, sessions: [], server_time_ms: Date.now() } }))
    await p.route('**/client/machines/studio/projects*', (r) => r.fulfill({ json: { registration_id: 'r-studio', root: { path: '/srv/work', how: 'kept' }, projects: ['harbour', 'lamps', 'tides'].map((name, i) => ({ channel_id: `${i + 1}`, name, directory: `/srv/work/${name}` })), candidates: [folder('timetable', true), folder('old-mill', false)] } }))
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), rows: [
      row('projects studio', { group: 'machines', title: 'Projects on Studio', line: 'New projects go in /srv/work. 3 connected. 2 more folders there look like projects.', projects: { machine: 'studio', path: '/srv/work', connected: 3, more: 2 } }), row('projects laptop', { group: 'machines', state: 'problem', title: 'Projects on Laptop', line: 'Laptop didn’t say where its projects are.', projects: { machine: 'laptop', path: null, connected: 0, more: 0 } }),
      row('level', { group: 'security', title: 'Who reaches the hub', line: 'Every program on this computer can.', commands: ['vocorum config set localAccess off', 'vocorum restart'] }), row('apple-push', { ignorable: true, commands: ['vocorum apple-key add <AuthKey.p8>'] }), row('comes-back', { title: 'After a restart', line: 'The hub does not come back by itself.', commands: ['crontab -e, then add: @reboot VOCORUM_DIR=/srv/vocorum/state /usr/local/lib/node/bin/node /srv/vocorum/share/releases/latest/bin/vocorum.js restart'] }),
      row('tailscale', { group: 'machines', state: 'problem', title: 'Tailscale', line: 'It does not run on this computer.', fix: 'Repair' }), row('bots', { group: 'machines', state: 'done', title: 'Agents', line: 'All of them answer.' }), row('old', { group: 'discord', ignored: true, title: 'Old Server', line: 'Not brought over.' }),
    ] } }))
    await settings(at)
    await press(p.locator(screen === 'phone' ? '.settings-phone-row' : '.settings-nav-item').filter({ hasText: /^Setup and health/ }).first())
    // On a phone each check is a line, and what to run stands on the page behind it.
    if (screen === 'phone') {
      await press(p.locator('.settings-content .settings-item.opens', { hasText: 'Who reaches the hub' }))
      const behind = p.locator('.settings-behind > .behind')
      await behind.locator('.command-line').nth(1).waitFor(); await look('Settings, Setup and health, what to run')
      await atRest(p); await behind.getByRole('button', { name: 'Back', exact: true }).tap(); await behind.waitFor({ state: 'detached' })
      await press(p.locator('.settings-content .settings-item.opens', { hasText: 'Studio' }))
      await behind.locator('.settings-item', { hasText: 'old-mill' }).waitFor(); await look('Settings, Setup and health, a computer’s projects')
    } else { await p.locator('.settings-content .command-line').nth(1).waitFor(); await look('Settings, Setup and health, what to run') }
  } },
  { name: 'moving from Discord', walk: async (at) => {
    const { p, press, look, screen } = at, servers = [{ id: '1', name: 'Garden Club', icon: null }, { id: '2', name: 'Weather Station', icon: null }]
    const none = { here: true, computer: 'studio', found: null, stage: null, failed: null, on: false, servers: [] }
    let now: object = { ...none, found: { bot: 'Helper', you: 'sam', threads: 412, keys: ['GARDEN_PLAN'], without: true, servers } }
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, features: [...new Set([...(state.features ?? []), 'setup-health', 'discord-move'])] }))
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), rows: [{ id: 'hub', group: 'hub', state: 'done', title: 'Hub running', line: 'Answers in 18 ms.' }] } }))
    await p.route('**/client/setup/discord', (r) => r.fulfill({ json: now }))
    const health = async () => { await settings(at); await press(p.locator(screen === 'phone' ? '.settings-phone-row' : '.settings-nav-item').filter({ hasText: /^Setup and health/ }).first()) }
    await health(); await press(p.locator('[data-check="discord-move"]').getByRole('button', { name: 'Move' })); await dialog(at, 'Move from Discord').waitFor(); await look('Dialog, move from Discord')
    now = { ...none, found: { bot: 'Helper', you: 'sam', threads: 412, keys: [], without: false, servers } }
    await p.reload(); await health(); await press(p.locator('[data-check="discord-move"]').getByRole('button', { name: 'Move' })); await p.locator('.move-servers + .move-theirs').waitFor(); await look('Dialog, move from Discord, nothing to choose')
    now = { ...none, stage: 'ready', on: true, servers: [{ id: '1', name: 'Garden Club', state: 'step' }, { id: '2', name: 'Weather Station', state: 'off' }] }
    await p.reload(); await health(); await p.locator('[data-check="discord-side 2"]').waitFor(); await look('Settings, Setup and health, together with Discord')
  } },
  { name: 'deleting a channel', walk: async (at) => {
    const { p, press, look } = at
    await p.route('**/client/channels/*', (r) => r.request().method() === 'DELETE' ? r.fulfill({ status: 403, json: { error: 'Only the owner of the server deletes a channel' } }) : r.fallback())
    await channels(at)
    await menu(at, p.locator('.sidebar .channel', { hasText: 'website' }).first()); await pick(at, /^Edit Channel$/i)
    await press(p.locator('.settings-nav-item, .settings-phone-row, .settings-phone-group button', { hasText: /^Delete/ }).first())
    const body = p.locator('.settings-content').last(), field = body.locator('.settings-field input').last()
    await field.waitFor(); await look('Channel settings, Delete')
    await field.fill('website'); await press(body.locator('.settings-actions .button.danger').last()); await p.locator('.error-row, .error-pill').first().waitFor(); await look('Channel settings, one that was not deleted')
  } },
  { name: 'several messages to delete', walk: async (at) => {
    const { p, press, look, f, touch } = at
    await p.route('**/client/channels/*/messages/**', (r) => r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 403, json: { error: 'You cannot delete there' } }))
    await chat(at, f.demo.website.id)
    await menu(at, message(at, 'Track the importer rollout').locator('.markdown').first()); await pick(at, /^Select Messages$/)
    await press(p.locator('.pick-delete')); await p.getByRole('alertdialog').or(p.locator('.confirm-card, .sheet')).first().waitFor(); await look('Several messages, are they to go')
    await press(p.getByRole('button', { name: touch ? 'Yes' : 'Delete', exact: true }).last()); await p.locator('.selection-dock .error-row').waitFor({ timeout: 6000 }).catch(() => {}); await look('Several messages, some that did not go')
  } },
  { name: 'a message while Shift is held', on: ['computer'], walk: async (at) => {
    const { p, look, f } = at
    await chat(at, f.demo.website.id)
    await message(at, 'Track the importer rollout').hover(); await p.keyboard.down('Shift'); await p.locator('.message-actions .danger').first().waitFor(); await look('The bar of a message, Shift held'); await p.keyboard.up('Shift')
  } },
  { name: 'a secret in an edit', walk: async (at) => {
    const { p, look, f } = at, field = p.locator('.edit-box textarea, .composer[data-edit] textarea').first()
    await chat(at, f.demo.website.id)
    await menu(at, message(at, 'Track the importer rollout').locator('.markdown').first()); await pick(at, /^Edit Message$/)
    await field.waitFor()
    await field.fill(`now with ANTHROPIC_KEY=${['sk', 'ant', 'api03'].join('-')}-${'Q7mZx2Lp9VtR4wYc8NbD1fHs6KjE3gAu'}0001abcdEFGH`)
    await (await p.locator('.edit-box').count() ? field.press('Enter') : p.locator('.composer[data-edit] .send').tap())
    await p.locator('.secret-bar').waitFor(); await look('A secret in an edited message')
  } },
  { name: 'a picture he is about to send', on: ['iPad', 'phone'], walk: async (at) => {
    const { p, press, look, f } = at
    await chat(at, f.demo.website.id); await p.locator('input[type=file]').first().setInputFiles([{ name: 'harbour.png', mimeType: 'image/png', buffer: fs.readFileSync(PICTURE) }])
    await press(p.locator('.upload-thumb-open').last()); await p.locator('.attachment-preview').waitFor(); await look('Files in the message box, one of them')
  } },
  { name: 'a picture he was sent', walk: async (at) => {
    const { p, press, look, s } = at, picture = p.locator('.app > .chat .attachments img').first()
    await chat(at, s.cards.id); await picture.waitFor(); await press(picture); await p.locator('.lightbox').waitFor(); await p.waitForTimeout(400); await look('Picture viewer, who sent it')
  } },
  { name: 'pictures that do not come', walk: async (at) => {
    const { p, look, s } = at
    await p.route(() => true, (r) => r.request().resourceType() === 'image' && !/avatar|emoji|icon/.test(r.request().url()) ? r.fulfill({ status: 404, body: '' }) : r.fallback())
    await chat(at, s.cards.id); await p.locator('.app > .chat .media-cell').first().scrollIntoViewIfNeeded(); await p.locator('.media-cell.failed').first().waitFor(); await look('Chat, pictures that do not come')
  } },
  { name: 'more cards of a bot', walk: async (at) => {
    const { p, look, f } = at, one = await thread(at, 'Cards of a bot'), text = (content: string) => ({ type: 10, content }), line = (spacing: number) => ({ type: 14, spacing, divider: true })
    const { hub } = f, bot = hub.options.config.botUserId, owner = hub.options.config.ownerUserId, picture = await one.send({ files: [{ attachment: PICTURE, name: 'harbour.png' }] }).then((m) => m.attachments.first()!.url)
    const post = async (authorId: string, more: object) => hub.twin.mirrorMessage({ id: generateSnowflake(), channelId: one.id, authorId, content: '', timestamp: new Date(), ...more } as never)
    await one.send({ flags: 32768, components: [{ type: 17, accent_color: null, components: [text('**Pipeline** web\n**Runs** 212\n**Median** 4.1 min\n**Cache hits** **81%**'), line(1), text('**Pipeline** api\n**Runs** 148\n**Median** 6.0 min\n**Cache hits** 74%'), line(1), text('**Pipeline** docs\n**Runs** 37\n**Median** 1.2 min\n**Cache hits** 95%')] }] } as never)
    await one.send({ flags: 32768, components: [{ type: 17, accent_color: null, components: [text('Runner\n****linux-large**** 8 cores\n****linux-small**** 2 cores'), line(2), text('Queue time\n****linux-large**** **~12 s** (was 40 s)\n****linux-small**** ~3 s')] }] } as never)
    await one.send({ flags: 32768, components: [{ type: 17, accent_color: 16096779, components: [text('## Before it goes out\n- **Lamps:** the third one is dark.\n- **Rope:** too short.'), line(2), text('Look at both before Monday.')] }] } as never)
    await one.send('What it found\n- ||# The third lamp\n  is dark||\n- the rope\n1. first\n   - under it')
    const wide = (url: string) => ({ url, width: 480, height: 270 })
    await post(bot, { content: 'Deploy report', embeds: [{ type: 'rich', color: 0x00d2ff, url: 'https://example.com/deploys/43', title: 'Deploy 43 finished', description: 'Shipped to the hub.', author: { name: 'Workstation CI', url: 'https://example.com', icon_url: picture }, thumbnail: { url: picture, width: 160, height: 160 }, fields: [{ name: 'Branch', value: 'main', inline: true }, { name: 'Tests', value: '212 passed', inline: true }, { name: 'Notes', value: 'Every page is a little smaller.' }], image: wide(picture), footer: { text: 'harbour ci', icon_url: picture }, timestamp: new Date().toISOString() }] })
    await post(bot, { content: 'https://example.com/film', embeds: [{ type: 'video', url: 'https://example.com/film', title: 'A walk round the harbour', provider: { name: 'Films', url: 'https://example.com' }, author: { name: 'Harbour films', url: 'https://example.com/films' }, thumbnail: wide(picture), video: { url: 'https://example.com/film/embed', width: 1280, height: 720 } }] })
    await post(owner, { content: 'A note from another thread', passthrough: { message_reference: { type: 1, message_id: '1', channel_id: f.demo.kimaki.id }, message_snapshots: [{ message: { content: 'The timetable is in **docs/harbour.md**', timestamp: ago(HOUR), attachments: [], embeds: [] } }] } })
    await post(owner, { type: 8 }); await post(owner, { type: 7 })
    await post(bot, { content: 'Model set to **claude-opus-5-6** for this session.', passthrough: { interaction_metadata: { id: '1', type: 2, name: 'model', user: { id: owner, username: 'owner', global_name: 'Owner' } } } })
    await one.send({ files: [{ attachment: Buffer.alloc(2048, 7), name: 'SPOILER_gift-list.zip' }] })
    await one.send({ flags: 32768, components: [{ type: 17, spoiler: true, components: [text('The third lamp is a gift.')] }] } as never)
    await post(bot, { content: '-# clicked "Keep it"' })
    await chat(at, one.id); await p.locator('.clicked-marker').first().waitFor(); await p.waitForTimeout(400); await look('Chat, more cards of a bot')
    await p.locator('.app > .chat .message').first().scrollIntoViewIfNeeded(); await p.waitForTimeout(400); await look('Chat, more cards of a bot, the first ones')
  } },
  { name: 'a hundred mentions elsewhere', walk: async (at) => {
    await rewriteState(at.p, (state) => ({ ...state, mentions: { ...state.mentions, [at.s.quiet.id]: 121 } }))
    await channels(at); await at.look('Channels, a hundred mentions elsewhere')
    await chat(at, at.s.pier.id); await at.look('Chat, a hundred mentions elsewhere')
  } },
  { name: 'someone who types', walk: async (at) => {
    const { p, press, look, f, screen } = at, one = await thread(at, 'Letters')
    await one.send('The first one is written.'); await chat(at, one.id)
    if (screen === 'computer') await press(p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }))
    else { await press(p.locator('.chat-header .chat-title')); await press(p.locator('.channel-panel').getByRole('tab', { name: 'Members' })) }
    await one.sendTyping(); await p.locator('.presence.typing').first().waitFor(); await look('Members, someone who types')
  } },
  { name: 'a thread with a role', walk: async (at) => {
    const { p, press, look, s, screen } = at
    await rewriteState(p, (state) => ({ ...state, threads: state.threads.map((t) => t.id === s.pier.id ? { ...t, role_line: 'Keeps the harbour lights and the timetable' } : t) }))
    if (screen === 'phone') { await chat(at, s.pier.id); await press(p.locator('.chat-header .chat-title')); await p.locator('.agent-card').first().waitFor(); await look('Page of a thread, its role'); await at.f.go(p, `#/c/${at.f.demo.website.id}`) }
    await channels(at, s.pier.id); await look('Channels, a thread with a role')
  } },
  { name: 'profile of a person', walk: async (at) => {
    const { p, press, look, f } = at
    await rewriteState(p, (state) => ({ ...state, user_status: { ...state.user_status, custom_status: { text: 'Out on the water', expires_at: null } } }))
    await chat(at, f.demo.website.id)
    await press(message(at, 'Track the importer rollout').locator('.author').first())
    await p.locator('.profile, .profile-sheet').first().waitFor(); await p.waitForTimeout(400); await look('Profile of a person')
    const activity = p.getByRole('tab', { name: 'Activity' }).last()
    if (await activity.count()) { await press(activity); await p.waitForTimeout(300); await look('Profile of a person, activity') }
  } },
  { name: 'a menu of a message', walk: async (at) => {
    const { look, f } = at
    await chat(at, f.demo.website.id)
    await menu(at, message(at, 'Track the importer rollout').locator('.markdown').first()); await look('Menu, a message')
    await pick(at, /^(Create Thread|Create thread)$/); await dialog(at, /./).waitFor({ timeout: 4000 }).catch(() => {}); await at.p.waitForTimeout(300); await look('Dialog, a thread from a message')
  } },
  { name: 'first steps on a laptop', walk: async ({ p, look, f, s }) => {
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, first_steps: true, agent: 'connected', machines: ['studio'], general_agent: { channel_id: s.quiet.id, machine: 'studio' }, hub_computer: { kind: 'Mac', sleeps: true } }))
    await p.route('**/client/setup/awake', (r) => r.fulfill({ json: { can: true, on: false, sleeps: true } }))
    await f.go(p, `#/c/${s.quiet.id}`)
    await p.locator('.welcome-awake').waitFor(); await look('First steps, a computer that sleeps')
  } },
  // --- before the app
  { name: 'sign in, the app, a code', walk: async (at) => {
    const { p, press, look } = at, answers = (why: string) => p.evaluate((why) => (window as unknown as { answers: (why: string) => void }).answers(why), why)
    await first(at)
    await press(p.getByRole('button', { name: 'Enter code' })); await p.locator('#pairing-code').fill('ABC123')
    await p.locator('.first[data-busy]').waitFor(); await look('Sign in, a code on its way')
    await answers('WHICH_HUB: more than one hub answered.\nstudio (203.0.113.7:17080)\t203.0.113.7:17080\nstudio (203.0.113.7:47080)\t203.0.113.7:47080')
    await p.locator('.first-row').first().waitFor(); await look('Sign in, two hubs answered')
    await press(p.locator('.first-row').first()); await answers('NO_HUB: hub-not-found'); await p.locator('.error-pill').waitFor(); await look('Sign in, no hub answered')
    await press(p.getByRole('button', { name: 'Add this device' })); await answers('CERT_MISMATCH: no'); await p.getByRole('button', { name: 'Open Advanced setup' }).waitFor(); await look('Sign in, another certificate')
    await press(p.getByRole('button', { name: 'Open Advanced setup' })); await p.locator('.first-doubt').waitFor(); await look('Sign in, advanced setup, another certificate')
  } },
  { name: 'sign in, the app, beside a hub', walk: async (at) => {
    const { p, f, press, look } = at
    await first(at, { ...beside({ new: true, named: false }), pendingLink: 'vocorum://pair?h=studio.example.net&a=203.0.113.7&p=47443&fp=ab&c=ABCDEFGHJK' })
    await dialog(at, /^Add studio/).waitFor(); await look('Dialog, a link to a further hub')
    await p.unroute('**/app/info')
    await first(at, { ...beside({}), paired: true, signedOut: true, origin: f.origin })
    await p.getByRole('button', { name: 'Sign in' }).waitFor(); await look('Sign in, signed out of one of two hubs')
    await press(p.getByRole('button', { name: 'Remove Attic from this app' })); await dialog(at, 'Remove Attic?').waitFor(); await look('Dialog, a hub taken out of the app')
  } },
  { name: 'sign in, the ways of a browser', browser: true, walk: async (at) => {
    const { p, f, press, look } = at
    await signedOut(at.p)
    await p.goto(`${f.origin}/`)
    await press(p.getByRole('button', { name: /^Advanced/ })); await p.locator('#device-name').waitFor(); await look('Sign in, with a name for the device')
    await p.goto(`${f.origin}/#pair=ABCDE12345`); await p.reload()
    await p.getByRole('button', { name: 'Create passkey' }).waitFor(); await look('Sign in, by a link')
  } },
  { name: 'no server', walk: async ({ p, f, look }) => {
    await rewriteState(p, (state) => ({ ...state, guild: null, guilds: [] }))
    await p.goto(`${f.origin}/`)
    await p.getByRole('heading', { name: 'No servers yet' }).waitFor(); await look('No server yet')
  } },
  { name: 'unreachable, and why', walk: async (at) => {
    const { p, f, look } = at
    // The app, which knows its hub by name: at localhost it would be the hub's own computer, and no network is missed there.
    await first(at, { paired: true, origin: 'https://hub.example.test' })
    let why = ''
    const none = (r: Route) => r.fulfill({ status: 502, headers: { 'x-vocorum-app': 'no-connection', 'x-vocorum-why': why }, json: { error: "Can't reach the hub. Check the connection and try again." } })
    await p.route('**/client/auth/status', none)
    await p.route(/\/client\/state(\?|$)/, none)
    for (const [said, words] of [['offline', 'No internet'], ['refused', /^Vocorum stopped on /]] as const) {
      why = said
      await p.goto(`${f.origin}/`)
      await p.getByRole('heading', { name: words }).waitFor({ timeout: 20_000 }); await look(`The hub is not there: ${said}`)
    }
    await p.route('**/client/auth/status', (r) => r.fulfill({ status: 502, json: { error: 'No', reason: 'certificate' } }))
    await p.goto(`${f.origin}/`)
    await p.getByRole('button', { name: 'Add this device again' }).waitFor(); await look('The hub has another certificate')
  } },
  { name: 'something went wrong', walk: async (at) => {
    const { p, f, look } = at
    // No part of its own takes this up: not one time of day can be written. Then nor can the picture be drawn.
    const breaks = [() => { Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', { get() { throw new RangeError('The time could not be written') } }) }, () => { window.ResizeObserver = class { constructor() { throw new RangeError('Nothing can be measured') } } as unknown as typeof ResizeObserver }]
    for (const [i, how] of breaks.entries()) {
      await p.goto('about:blank')
      await chat(at, f.demo.website.id)
      await p.evaluate(how)
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.thread.id)
      await p.getByRole('heading', { name: 'Something went wrong' }).waitFor(); await look(`Something went wrong${i ? ', with the picture as well' : ''}`)
    }
  } },
]
