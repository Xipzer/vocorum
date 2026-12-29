// Agents, Machines, Usage and the Inbox: with a hub that answers late, each tab is opened and each kind of its buttons pressed once,
// and what he sees is read frame by frame (leaps-kit.ts). Nothing in them leaps: it stands, or goes there in one glide.
// SURFACES=, SIZES= are regexes; LEAPS_OUT=<dir> writes all that was found there.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Ask } from '../src/asks-types.ts'
import type { Service } from '../web/src/api.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { inTurn, pairedDevice, rewriteState } from './helpers.ts'
import { askew } from './row-lines-kit.ts'
import { leaps, watchLeaps, type Leap } from './leaps-kit.ts'

const filter = (name: string) => new RegExp(process.env[name] || '.')
const LATE = 400, MIN = 60_000, H = 60 * MIN, DAY = 24 * H, MB = 1e6
let f: Fold, inbox: { mentions: Array<{ message: { id: string } }> }, bookmarks: Array<{ message: { id: string } }>
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  const owner = await pairedDevice(f.hub, 'menus')
  for (const n of [1, 2, 3, 4]) {
    const said = await f.demo.website.send(`<@${f.owner}> Part ${n} is back from the binder and all of its pages were read again, so nothing is left to do here`)
    if (n < 4) await owner.fetch(`/client/bookmarks/${f.demo.website.id}/${said.id}`, { method: 'PUT' })
  }
  await f.hub.events.flush()
  // Each page has them all, whatever was pressed on the one before.
  ;[inbox, { bookmarks }] = await Promise.all([owner.json('/client/inbox'), owner.json('/client/bookmarks')])
}, 120_000)
afterAll(async () => { await f?.stop() })

const iso = (ago: number) => new Date(Date.now() - ago).toISOString()
const midnight = () => new Date().setHours(0, 0, 0, 0)
const service = (name: string, more: Partial<Service> = {}): Service => ({ unit: `${name}.service`, kind: 'service', description: `What ${name} is for`, status: 'running', sub: 'running', pid: 41, since: iso(5 * H), restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null, memory: 90 * MB, ...more })
function services(thread: string) {
  return [
    service('price-feed', { status: 'restarting', restarts: 14, project: 'trading', threads: [thread], lastRun: { at: iso(MIN), ok: false, error: 'connect ECONNREFUSED 127.0.0.1:5432' } }),
    service('bench', { status: 'failed', transient: true, enabled: false, since: iso(9 * DAY) }),
    service('shop-api', { project: 'shop', version: 'a41f9c2', threads: [thread] }), service('shop-web', { project: 'shop' }), service('shop-preview', { project: 'shop', status: 'stopped', since: null }),
    service('stt', { project: 'speech' }), service('tts', { project: 'speech' }),
    service('tidy', { unit: 'tidy.timer', kind: 'timer', status: 'waiting', next: new Date(Date.now() + 6 * MIN).toISOString(), runs: 'tidy.service', schedule: 'every 2 hours', project: 'speech' } as Partial<Service>),
    service('tidy', { status: 'waiting', timer: 'tidy.timer', project: 'speech', lastRun: { at: iso(H), ok: true, error: null } }),
    ...['a', 'b', 'c', 'd', 'e'].map((x) => service(`worker-${x}`, { project: 'trading' })), service('notes-sync'), service('disk-watch'),
  ]
}
const login = (provider: string, who: string, used: number, more = {}) => ({ id: `${provider}:${who}`, provider, kind: 'plan', name: 'Ultra', account: `${who}@example.test`, status: 'ok', active: true, machines: ['studio'], active_on: ['studio'], threads: [{ id: '1', name: 'Sort the pictures', working: true }], read_at: Date.now(),
  limits: [{ id: 'five', label: '5 hour', used, window: 5 * H, resets_at: Date.now() + 2 * H }, { id: 'week', label: 'Week', used: 41, window: 7 * DAY, resets_at: Date.now() + DAY }], ...more })
const ACCOUNTS = [login('Claude', 'casey', 62), login('Claude', 'robin', 12, { active: false, active_on: [], threads: [] }), login('ChatGPT', 'casey', 100, { status: 'limited', until: Date.now() + 40 * H }), login('ChatGPT', 'old', 0, { status: 'login', limits: [], active: false, active_on: [], threads: [] })]

type Size = { id: string; width: number; height: number; touch: boolean }
const SIZES: Size[] = [{ id: 'computer', width: 1440, height: 900, touch: false }, { id: 'tablet', width: 1376, height: 1032, touch: true }, { id: 'phone', width: 390, height: 844, touch: true }]
type Surface = { name: string; only?: string; go: (p: Page, touch: boolean) => Promise<unknown>; there: string }
const tab = (name: string, there: string, title = name): Surface => ({ name, there, go: (p, touch) => openDashboardTab(p, title as 'Stats', touch) })
const view = (name: string, there: string): Surface => ({ name: `usage ${name}`, there, go: async (p, touch) => {
  await p.evaluate(() => { location.hash = '#/x/usage' })
  const at = p.locator('.usage').getByRole('tab', { name })
  await (touch ? at.tap() : at.click())
} })
// A phone and a tablet have one list, with two of them behind their own buttons.
const box = (name: string, there: string, only?: string): Surface => ({ name: `inbox ${name}`, there, ...(only && { only }), go: async (p, touch) => {
  const button = p.locator('.inbox-button:visible').first(), panel = p.locator('.inbox-panel')
  await (touch ? button.tap() : button.click())
  if (!touch) await panel.getByRole('tab', { name }).click()
  else if (name !== 'For you') await panel.getByRole('button', { name, exact: true }).tap()
} })
const SURFACES: Surface[] = [
  tab('Today', '.today-row'), tab('Asked', '.asked-row'), tab('Running', '.agents-panel .ov-section'), tab('Waiting', '.agents-panel :is(.ov-item, .run-row)'), tab('Failed', '.agents-panel :is(.ov-item, .run-row)'), tab('Scheduled', '.scheduled-list'),
  tab('Stats', '.db-meter[role=meter]'), tab('Logs', '.log-row'), tab('Services', '.machines-panel button.service-row'), tab('accounts', '.machines-panel .db-account', 'Usage'),
  view('Limits', ':is(.pl-account, .pl .settings-item.opens):not([aria-hidden] *)'), view('Activity', '.us-table'), view('Timeline', '.tl-lane'), view('Speed', '.sp-rows'),
  box('For you', '.inbox-panel :is(.notif, .mention-row)'), box('Unreads', '.inbox-panel .cm-jump', 'computer'), box('Mentions', '.inbox-panel .mention-row', 'computer'), box('Bookmarks', '.inbox-panel .reminder-row'), box('Reminders', '.inbox-panel .reminder-row'),
]

async function app(size: Size) {
  const p = await f.page({ width: size.width, height: size.height }, {}, { touch: size.touch, ios: size.touch })
  p.setDefaultTimeout(10_000)
  const thread = f.demo.thread.id, other = f.demo.kimaki.id, chats = Array.from({ length: 12 }, (_, i) => `80090${String(i).padStart(2, '0')}`)
  const json = (url: string, of: (method: string, url: URL, body: () => unknown) => unknown) => p.route(url, async (r) => {
    const reply = of(r.request().method(), new URL(r.request().url()), () => r.request().postDataJSON())
    await (reply === undefined ? r.fallback() : r.fulfill({ json: reply })).catch(() => {})
  })
  await rewriteState(p, (s) => ({ ...s, machines: ['studio', 'laptop', 'attic'], features: [...new Set([...(s.features ?? []), 'asks', 'today', 'machine-log', 'plan-usage', 'telemetry-timeline', 'telemetry-speed'])], telemetry: true, read: { ...s.read, ...Object.fromEntries(chats.map((id) => [id, '1'])) }, threads: [...s.threads, ...chats.map((id, i) => ({ ...s.threads[0]!, id, name: `Piece of work ${i + 1}` }))] }))
  const session = (i: number, state: string, more = {}) => ({ id: chats[i], title: `Piece of work ${i + 1}`, state, since: iso((i + 3) * MIN), machine: i % 2 ? 'studio' : 'laptop', project: 'library', projectId: null, lastMessageId: '900', ...more })
  const words = 'Two of them are drawn, one with a frame and one without, and they do not go together on one page. Which of them should go out tomorrow?'
  await json('**/client/overview*', () => ({
    machines: ['studio', 'laptop', 'attic'].map((name, i) => ({ name, online: i < 2, waiting: 2, running: 1, failed: 1 })),
    sessions: [session(0, 'waiting', { ask: { text: words, messageId: '101' } }), session(1, 'waiting', { ask: { text: 'Publish the preview now?', messageId: '102', choices: [{ customId: 'yes', label: 'Publish', style: 1 }, { customId: 'no', label: 'Not yet', style: 2 }] } }), session(2, 'waiting', { ask: { text: words, messageId: '103' } }),
      session(3, 'failed', { error: 'The model stopped in the middle of its answer' }), session(4, 'failed', { error: words }), session(5, 'busy', { lastStep: 'Reads the pages' }), session(6, 'busy'), session(7, 'done', { since: iso(2 * DAY), activity: { source: 'agent', working: false, workers: false, background: 2 } }), ...[8, 9].map((i) => session(i, 'done', { since: iso(2 * DAY) }))],
  }))
  let presses = 0
  await json('**/client/interactions', () => ({ acknowledged: ++presses > 0 }))
  await json('**/client/today*', () => ({ since: midnight(), jobs: { [chats[5]!]: { label: 'Tests', value: 41, max: 60, unit: null } }, threads: Array.from({ length: 16 }, (_, i) => ({ id: chats[i % 12], title: `Piece of work ${i + 1}`, project: null, machine: null, runs: i === 1 ? 3 : 1, at: Date.now() - i * MIN, text: 'The total no longer jumps when a coupon is added', message_id: `${700 + i}` })).slice(0, 12) }))
  await json('**/client/today/*', () => ({ runs: [1, 2, 3].map((i) => ({ at: Date.now() - i * MIN, text: `An earlier part, number ${i}`, message_id: `${800 + i}` })) }))
  const ask = (n: number, state: Ask['state'], h: number, note?: string): Ask => ({ id: `s1:${n}`, machine: 'studio', thread: n % 2 ? thread : other, title: 'Review the cover', message_id: '103', words: `${words} And part ${n} of it`, state, at: Date.now() - h * H, changed: Date.now() - h * H / 2, ...(note && { note }) })
  let asks = [ask(1, 'waiting-you', 3, 'Two sizes are drawn. Pick one'), ask(2, 'open', 1), ask(3, 'doing', 5, 'The gallery is next'), ask(4, 'done', 28, 'Live since noon'), ask(5, 'done', 29), ...Array.from({ length: 70 }, (_, i) => ask(10 + i, 'done', 60 + i, 'Done and read back'))]
  await json('**/client/asks**', (method, url, body) => {
    if (method === 'GET') return { asks, missing: [] }
    const id = decodeURIComponent(url.pathname.split('/').at(-1)!)
    asks = asks.map((a) => (a.id === id ? { ...a, state: (body() as Ask).state, note: 'Your own word', changed: Date.now() } : a))
    return { ask: asks.find((a) => a.id === id) }
  })
  await json('**/client/schedules*', (method) => (method === 'GET' ? { schedules: ['First of them', 'Second of them', 'Third of them'].map((content, i) => ({ id: `90${i}`, kind: i ? 'message' : 'reminder', channel_id: other, message_id: null, content, cron: null, next_at: Date.now() + (i + 1) * H, last_run_at: null, status: 'pending', error: null, created_at: Date.now() - DAY, message: null })) } : undefined))
  await json('**/client/channels/80090*/messages**', (_, url) => { const id = url.pathname.split('/')[3]!; return { messages: inbox.mentions.slice(0, 2).map((m, i) => ({ ...m.message, id: `${BigInt(m.message.id) + BigInt(i + 1)}`, channel_id: id })), hasMore: false } })
  const gone = new Set<string>()
  await json('**/client/inbox*', (method) => (method === 'GET' ? { mentions: inbox.mentions.filter((m) => !gone.has(m.message.id)) } : undefined))
  await json('**/client/mentions/*', (_, url, body) => {
    const ids = (body() as { message_ids: string[] }).message_ids
    for (const id of ids) if (url.pathname.endsWith('restore')) gone.delete(id); else gone.add(id)
    return { message_ids: ids, mentions: {} }
  })
  await json('**/client/bookmarks**', (method, url) => {
    const id = url.pathname.split('/')[4]
    if (id) { if (method === 'DELETE') gone.add(`saved ${id}`); else gone.delete(`saved ${id}`) }
    return id ? bookmarks.find((b) => b.message.id === id) ?? {} : { bookmarks: bookmarks.filter((b) => !gone.has(`saved ${b.message.id}`)) }
  })
  await json('**/client/machines/live', () => ({ machines: ['studio', 'laptop'].map((name) => ({ name, cpu: [30, 50], mem: { used: 18e9, total: 64e9 }, disk: { used: 580e9, total: 1e12 }, at: Date.now() })) }))
  let list = services(thread)
  await json('**/client/services', () => ({ available: true, services: list, host: { machine: 'studio', memory: 62e9 } }))
  await json('**/client/machines/studio/log', () => ({ lines: Array.from({ length: 40 }, (_, i) => ({ at: Date.now() - (40 - i) * MIN, level: i % 9 ? 'info' : 'warn', text: `The agent of piece ${i} answered` })) }))
  await json('**/client/machines/*/services', () => ({ services: ['backup', 'photos'].map((name) => ({ unit: `${name}.service`, description: `What ${name} is for`, status: 'running', since: null, memory: 80 * MB, restarts: 0, error: null })) }))
  await json('**/client/services/programs', () => ({ programs: Array.from({ length: 6 }, (_, i) => ({ id: `${i}`, name: `preview ${i}`, age: (i + 1) * H, memory: 60 * MB, port: 3000 + i, ports: [3000 + i], thread, stops: true })) }))
  await json('**/client/services/*/*', (method, url) => {
    const [unit, verb] = url.pathname.split('/').slice(3).map(decodeURIComponent) as [string, string]
    if (verb === 'log') return { lines: [] }
    if (method === 'GET') return { events: [1, 2, 3, 4].map((i) => ({ unit, at: Date.now() - i * 2 * H, kind: i % 2 ? 'crashed' : 'version', detail: i % 2 ? null : 'a → b' })), usage: { memory: null, cpu: 0.034 } }
    if (verb === 'clear') list = list.filter((s) => s.unit !== unit)
    if (verb === 'restart' || verb === 'start') list = list.map((s) => (s.unit === unit ? { ...s, status: 'running', restarts: 0, lastRun: null, since: iso(-1000) } : s))
    if (verb === 'stop') list = list.map((s) => (s.unit === unit ? { ...s, status: 'stopped', since: null } : s))
    return { services: list, outcome: { unit, verb, at: Date.now(), status: 'running', stopped: iso(0), since: iso(-1000), ran: null } }
  })
  await json('**/client/usage/plans', () => ({ accounts: ACCOUNTS }))
  await json('**/client/x/usage/state', () => ({ on: true, since: iso(9 * DAY).slice(0, 10) }))
  await json('**/client/x/usage/report*', (_, url) => { const n = Number(url.searchParams.get('days')); return { on: true, since: iso(9 * DAY).slice(0, 10), days: n, counted: Math.min(n, 9), surfaces: ['chat', 'thread', 'inbox', 'agents'].slice(0, n === 7 ? 3 : 4).map((surface) => ({ surface, opens: n * 4, dwell: n * 900, watch: n * 60 })), viewports: [{ viewport: 'phone', dwell: n * 800, watch: 0 }], devices: [{ device: 'phone', dwell: n * 800, watch: 0 }], actions: [{ surface: 'chat', action: 'send', n: n * 9 }], total: { opens: n * 12, dwell: n * 2700, watch: n * 200, rows: 40 } } })
  await json('**/client/telemetry/timeline**', (_, url) => ({ days: url.searchParams.get('days')!.split(',').slice(0, 30).map((d, i) => ({ since: Number(d), devices: i % 6 === 4 ? [] : [{ name: 'Pocket phone', minutes: 20 + i * 3 }] })) }))
  await json('**/client/telemetry/timeline/day**', (_, url) => { const since = Number(url.searchParams.get('since')), n = 1 + (Math.round(since / DAY) % 3); return { since, lanes: ['Pocket phone', 'Kitchen tablet', 'Desk computer'].slice(0, n).map((name, i) => ({ id: `${i}`, name, minutes: 40, used: [{ from: since + 8 * H, to: since + 8.5 * H }, { from: since + 12 * H, to: since + 13 * H }], offline: [], slow: [], wrong: [since + 12.5 * H] })), most: Array.from({ length: 2 + n }, (_, i) => ({ what: `Thing ${i}`, n: 40 - i })), again: [] } })
  await json('**/client/telemetry/timeline/lines**', () => ({ total: 60, lines: Array.from({ length: 30 }, (_, i) => ({ at: Date.now() - i * MIN, text: 'Opened a chat' })) }))
  await json('**/client/telemetry/timeline/speed', () => ({ days: 7, devices: ['Pocket phone', 'Kitchen tablet'].map((name) => ({ name, wrong: 3, counts: { older: 28 }, rows: [{ id: 'open-here', n: 412, mid: 64, tenth: 118 }, { id: 'list', n: 2703, mid: 44, tenth: 61 }, { id: 'touch', n: 18416, mid: 10, tenth: 15 }] })) }))
  // The last one in is asked first: everything comes late.
  await p.route('**/client/**', async (r) => { await new Promise((done) => setTimeout(done, LATE)); await r.fallback().catch(() => {}) })
  await f.go(p, `#/c/${other}`)
  if (size.width < 700) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
  await p.locator('.agents-button:visible').first().waitFor()
  await p.waitForTimeout(700)
  return p
}
const SCOPE = '.machines-panel, .agents-panel, .usage, .inbox-panel'
const LEFT = /^(close|channels|back)$|open menu/i
// Takes every row away: the last one pressed.
const ALL = /all (as )?read/i
const buttons = (p: Page) => p.evaluate((scope) => {
  const count = new Map<string, number>()
  return [...document.querySelectorAll<HTMLElement>(scope)].flatMap((root) => [...root.querySelectorAll<HTMLElement>('button, summary, [role=switch]')]).flatMap((el, at) => {
    const r = el.getBoundingClientRect()
    if (r.width < 4 || r.height < 4 || (el as HTMLButtonElement).disabled || el.getAttribute('role') === 'tab' || el.closest('[inert]')) return []
    const kind = `${el.localName}.${[...el.classList].slice(0, 2).join('.')}`, n = (count.get(kind) ?? 0) + 1
    count.set(kind, n)
    if (n > 3) return []
    el.dataset['leapAt'] = String(at)
    return [{ at, key: `${kind} #${n}`, name: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) }]
  })
}, SCOPE)
const where = (p: Page) => p.evaluate((scope) => `${location.hash} ${document.querySelectorAll('[role=dialog], .sheet-layer, .overlay').length} ${document.querySelectorAll(scope).length} ${document.querySelectorAll('.service-detail').length} ${document.querySelectorAll('.settings-push').length}`, SCOPE)

const CASES = SIZES.filter((s) => filter('SIZES').test(s.id)).flatMap((size) => SURFACES.filter((s) => filter('SURFACES').test(s.name) && (s.only ?? size.id) === size.id).map((surface) => ({ size, surface })))
for (const { size, surface } of inTurn(CASES, 3))
  test.skipIf(!ready)(`${size.id}, ${surface.name}: nothing leaps as it loads or at a press`, async () => {
    const found: Array<{ press: string } & Leap> = [], missed: string[] = [], pressed = new Set<string>()
    // An eye that never opened finds nothing either.
    const say = async (press: string, page: Page) => { const { found: all, frames } = await leaps(page, 10); expect(frames, press).toBeGreaterThan(9); for (const l of all) found.push({ press, ...l }) }
    let p: Page | null = null
    const open = async (watch: boolean) => {
      const page = await app(size)
      if (watch) await watchLeaps(page, SCOPE)
      await surface.go(page, size.touch)
      await page.locator(surface.there).first().waitFor()
      await page.waitForTimeout(LATE * 2 + 500)
      return page
    }
    try {
      p = await open(true)
      await say('opens', p)
      expect((await askew(p, SCOPE)).map((x) => `${x.rule} ${x.off}: ${x.what}`)).toEqual([])
      for (let n = 0; n < 40; n++) {
        p ??= await open(false)
        const left = (await buttons(p)).filter((b) => !pressed.has(b.key) && !LEFT.test(b.name)), next = left.find((b) => !ALL.test(b.name)) ?? left[0]
        if (!next) break
        pressed.add(next.key)
        const what = `${next.key} ${next.name}`, before = await where(p), button = p.locator(`[data-leap-at="${next.at}"]`).first()
        try {
          await button.evaluate((el) => el.scrollIntoView({ block: 'center' }))
          if (!size.touch) await button.locator('xpath=ancestor-or-self::*[@data-row-action or contains(@class, "hold-row")][last()]').first().hover({ timeout: 1000 }).catch(() => {})
          await p.waitForTimeout(150)
          await watchLeaps(p, SCOPE)
          await (size.touch ? button.tap({ timeout: 3000 }) : button.click({ timeout: 3000 }))
          await p.waitForTimeout(LATE * 2 + 700)
          await say(what, p)
          // A question before it is done: yes.
          const yes = p.locator('.sheet-layer .sheet-item')
          if (/service|small/.test(next.key) && (await yes.count()) === 1) {
            await watchLeaps(p, SCOPE)
            await (size.touch ? yes.tap() : yes.click())
            await p.waitForTimeout(LATE * 2 + 900)
            await say(`${what}, yes`, p)
          }
          if ((await where(p)) !== before) { await p.context().close(); p = null }
        } catch (e) {
          missed.push(`${what}: ${String(e).split('\n')[0]}`)
          await p?.context().close().catch(() => {})
          p = null
        }
      }
    } finally {
      await p?.context().close().catch(() => {})
      const out = process.env['LEAPS_OUT']
      if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${size.id}-${surface.name.replace(/\W+/g, '-')}.json`), JSON.stringify({ pressed: [...pressed], missed, found }, null, 1)) }
    }
    expect({ found, missed }).toEqual({ found: [], missed: [] })
  }, 600_000)

// "Row dismissed" becomes "2 rows dismissed" in a notice that stands in the middle: its sign and Undo went apart in one frame.
for (const size of SIZES) test.skipIf(!ready)(`${size.id}: rows are dismissed one after the other, and nothing in the notice leaps`, async () => {
  const p = await app(size)
  try {
    const panel = await openDashboardTab(p, 'Waiting', size.touch), notice = panel.locator('.cm-toast'), dismiss = size.touch ? panel.locator('[data-action="dismiss"]') : panel.getByRole('button', { name: 'Dismiss' })
    await panel.locator(':is(.ov-item, .run-row)').nth(1).waitFor()
    await p.waitForTimeout(900)
    for (const says of [/^Row dismissed/, /^2 rows dismissed/]) {
      await watchLeaps(p)
      await (size.touch ? dismiss.first().tap() : dismiss.first().click())
      await expect.poll(() => notice.innerText()).toMatch(says)
      await p.waitForTimeout(1100)
      expect({ says: String(says), found: (await leaps(p)).found }).toEqual({ says: String(says), found: [] })
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('computer: a menu opens as tall as its rows, a press never makes it lower, and a smaller window takes it along', async () => {
  const p = await app(SIZES[0]!)
  try {
    const panel = await openDashboardTab(p, 'Failed')
    // Found by a press on its tab, it may have kept another tab's height: opened again it has its own.
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    await p.locator('.agents-button:visible').first().click()
    const box = async () => (await panel.boundingBox())!
    await panel.locator(':is(.ov-item, .run-row)').nth(1).waitFor()
    await p.waitForTimeout(700)
    const low = await box(), tab = (name: string) => panel.getByRole('tab', { name: new RegExp(`^${name}`) })
    expect(low.height).toBeLessThan(400)
    await tab('Today').click()
    await panel.locator('.today-row').nth(9).waitFor()
    await p.waitForTimeout(700)
    const high = await box()
    expect(high.height).toBeGreaterThan(low.height + 200)
    await tab('Failed').click()
    await p.waitForTimeout(700)
    expect(await box()).toEqual(high)
    await panel.locator('.run-row').first().hover()
    await panel.getByRole('button', { name: 'Dismiss' }).first().click()
    await p.waitForTimeout(700)
    expect(await box()).toEqual(high)
    await p.setViewportSize({ width: 1440, height: 560 })
    await p.waitForTimeout(500)
    expect((await box()).y).toBeGreaterThanOrEqual(0)
    // Opened again, it is as tall as what it holds.
    await p.keyboard.press('Escape')
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.locator('.agents-button:visible').first().click()
    await panel.locator(':is(.ov-item, .run-row)').first().waitFor()
    await p.waitForTimeout(700)
    expect((await box()).height).toBeLessThan(400)
  } finally { await p.context().close() }
}, 60_000)
