// Machines and Agents begin with what this device read last, quietly marked, and with the outline of what comes where it
// read nothing yet. Nothing moves when the hub's answer takes the place, and "none" is said only of an answer.
// FOLD_SHOTS=after takes stills, on a slow line.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { ready, startFold, still, type Fold } from './fold-kit.ts'
import { rewriteState, wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

type Size = 'desktop' | 'phone'
const pair = (used: number) => ({ used, total: 64e9 })
const service = (unit: string, memory: number) => ({ unit: `${unit}.service`, kind: 'service', description: `What ${unit} does`, status: 'running', sub: 'running', pid: 41, since: new Date(Date.now() - 5 * 3_600_000).toISOString(), restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null, memory })
const account = { id: 'claude:casey', provider: 'Claude', kind: 'plan', name: 'Ultra', account: 'casey@example.test', status: 'ok', active: true, machines: ['studio'], active_on: ['studio'], limits: [{ id: 'week', label: '168 hour', used: 41, window: 604_800_000, resets_at: Date.now() + 86_400_000 }], threads: [], read_at: Date.now() }

async function app(size: Size) {
  const p = await f.page(size)
  const holds = new Set<string>()
  let cpu = 20, open: Array<() => void> = []
  const answer = (name: string, url: string, json: () => unknown) => p.route(url, async (r) => {
    if (holds.has(name)) await new Promise<void>((done) => open.push(done))
    await r.fulfill({ json: json() }).catch(() => {})
  })
  const running = { id: '8009001', title: 'Sort the pictures', state: 'busy', since: new Date(Date.now() - 300_000).toISOString(), machine: 'studio', project: 'library', projectId: null, lastMessageId: null }
  // Its machines, and the chat of its session, are ones the hub's state names.
  await rewriteState(p, (s) => ({ ...s, machines: ['studio', 'laptop'], threads: [...s.threads, { ...s.threads[0]!, id: running.id, name: running.title }] }))
  await answer('fleet', '**/client/overview', () => ({ machines: ['studio', 'laptop'].map((name) => ({ name, online: true, waiting: 0, running: 1, failed: 0 })), sessions: [running] }))
  await answer('live', '**/client/machines/live', () => ({ machines: ['studio', 'laptop'].map((name) => ({ name, cpu: [cpu, cpu], mem: pair(18e9), disk: pair(40e9), at: Date.now() })) }))
  await answer('services', '**/client/services', () => ({ available: true, services: [service('shop-web', 230e6), service('speech', 710e6)], host: { machine: 'studio', memory: 62e9 } }))
  await answer('elsewhere', '**/client/machines/laptop/services', () => ({ services: [{ unit: 'backup.service', description: 'Copies the notes', status: 'running', since: null, memory: 80e6, restarts: 0, error: null }] }))
  await answer('plans', '**/client/usage/plans', () => ({ accounts: [account] }))
  const start = async () => {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
  }
  const show = async (tab: Parameters<typeof openDashboardTab>[1]) => {
    // On a phone one sheet lies over the button of the other.
    const other = p.locator(tab === 'Running' ? '.machines-panel' : '.agents-panel')
    if (size === 'phone' && await other.count()) { await p.goBack(); await other.waitFor({ state: 'detached' }) }
    return openDashboardTab(p, tab, size === 'phone')
  }
  const release = () => { holds.clear(); for (const go of open) go(); open = [] }
  return { p, holds, start, show, release, load: (n: number) => { cpu = n } }
}
const panel = (p: Page) => p.locator('.machines-panel, .agents-panel').last()
/** Where every part of it stands, by its own box: the same before and after. */
const boxes = (p: Page, what: string) => panel(p).locator(what).evaluateAll((all) => all.map((el) => { const b = el.getBoundingClientRect(); return [b.top, b.height].map(Math.round).join('+') }))
/** What was kept, as if from a while ago. */
const older = (p: Page) => p.evaluate(() => {
  for (const key of Object.keys(localStorage)) if (key.startsWith('lastRead:')) { const v = JSON.parse(localStorage.getItem(key)!); v.at -= 600_000; localStorage.setItem(key, JSON.stringify(v)) }
})
const again = async (it: Awaited<ReturnType<typeof app>>) => {
  // Written as the app is put away; the page that comes then finds it older.
  await it.p.reload()
  await older(it.p)
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: read for the first time, every tab has the room of what comes and says nothing it does not know`, async () => {
  const it = await app(size)
  const { p } = it
  try {
    for (const name of ['fleet', 'live', 'services', 'plans']) it.holds.add(name)
    await it.start()
    await it.show('Stats')
    const phone = size === 'phone', machine = phone ? '.in-lines .settings-item' : '.db-machine'
    await panel(p).locator(':is(.db-meters, .db-mini) .to-come').first().waitFor()
    // Each number and the graph under CPU have their place, drawn as such.
    if (!phone) expect(await panel(p).locator('.db-machine:first-of-type .db-spark').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
    expect(await panel(p).innerText()).not.toMatch(/–|No machines|Idle|Offline|undefined/)
    // Of the first machine: how many there are is part of what is not read yet.
    const heights = async () => (await boxes(p, machine)).slice(0, 1).concat((await boxes(p, `${machine}:first-of-type :is(.db-meters, .db-meter, .db-meter-value, .db-meter-detail)`)).slice(0, 10)).map((b) => b.split('+')[1])
    const before = await heights()
    await still(p, `earlier-none-stats-${size}`)
    await it.show('Services')
    await panel(p).getByRole('status', { name: 'Loading services' }).waitFor()
    // From the top of the menu: a computer's stands on its foot and grows upward.
    const fieldAt = () => panel(p).locator('.service-search').evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.machines-panel')!.getBoundingClientRect().top))
    const field = await fieldAt()
    await still(p, `earlier-none-services-${size}`)
    await it.show('Usage')
    await panel(p).getByRole('status', { name: 'Loading accounts' }).waitFor()
    await still(p, `earlier-none-usage-${size}`)
    await it.show('Running')
    await panel(p).getByRole('status', { name: 'Loading agents' }).waitFor()
    expect(await panel(p).innerText()).not.toMatch(/No agents/)
    // A pointer that rests on the list holds its rows, not that they are still to come.
    if (size === 'desktop') await panel(p).locator('.ov').hover()
    const cardLeft = () => panel(p).locator('.run-row').first().evaluate((el) => { const b = el.getBoundingClientRect(); return [b.left, b.width].map(Math.round) })
    const room = await cardLeft()
    await still(p, `earlier-none-running-${size}`)
    it.release()
    await panel(p).getByText('Sort the pictures').waitFor()
    expect(await cardLeft()).toEqual(room)
    await it.show('Services')
    await panel(p).getByText('What speech does').waitFor()
    expect(await fieldAt()).toBe(field)
    await it.show('Stats')
    await panel(p).getByRole('meter', { name: 'CPU' }).first().waitFor()
    expect(await panel(p).locator('.to-come').count()).toBe(0)
    expect(await heights()).toEqual(before)
    // The three names stand on one line, and so do the words under them.
    for (const part of phone ? ['.db-meter'] : ['.db-meter-label', '.db-meter-detail']) expect(new Set(await boxes(p, `${machine}:first-of-type ${part}`)).size).toBe(1)
  } finally { it.release(); await p.context().close() }
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: opened again, it begins with what was read last, marked, and the hub's answer changes it in place`, async () => {
  const it = await app(size)
  const { p } = it
  try {
    await it.start()
    for (const tab of ['Stats', 'Usage', 'Services'] as const) { await it.show(tab); await panel(p).locator('.db-meter, .db-account, .service-row, .service-project').first().waitFor() }
    await panel(p).getByText('On Laptop').waitFor()
    await again(it)
    for (const name of ['fleet', 'live', 'services', 'elsewhere', 'plans']) it.holds.add(name)
    it.load(80)
    await p.reload()
    await it.start()
    await it.show('Stats')
    const cpu = panel(p).getByRole('meter', { name: 'CPU' }).first()
    await cpu.waitFor()
    expect(await cpu.getAttribute('aria-valuenow')).toBe('20')
    expect(await panel(p).locator('.earlier .db-meter').count()).toBe(6)
    expect(await panel(p).locator('.db-h, .db-list-head').first().innerText()).toMatch(/2 of 2 online\s*from /)
    const before = await boxes(p, '.db-machine, .db-meters, .in-lines .settings-item, .db-mini')
    await still(p, `earlier-kept-stats-${size}`)
    // What is done to a service is done to what runs now.
    await it.show('Services')
    expect(await panel(p).locator('.services-read.earlier[inert]').innerText()).toContain('On Studio')
    expect(await panel(p).locator('.service-elsewhere.earlier[inert]').innerText()).toMatch(/On Laptop[\s\S]*backup/)
    await still(p, `earlier-kept-services-${size}`)
    await it.show('Usage')
    await panel(p).locator('.earlier .db-account').first().waitFor()
    await it.show('Running')
    expect(await panel(p).locator('.earlier[inert]').innerText()).toContain('Sort the pictures')
    await it.show('Stats')
    it.release()
    await expect.poll(() => cpu.getAttribute('aria-valuenow'), { timeout: 15_000 }).toBe('80')
    expect(await panel(p).locator('.earlier, .db-from').count()).toBe(0)
    expect(await boxes(p, '.db-machine, .db-meters, .in-lines .settings-item, .db-mini')).toEqual(before)
    await still(p, `earlier-now-stats-${size}`)
    await it.show('Services')
    await panel(p).locator('.service-elsewhere:not(.earlier)').getByText('backup').waitFor()
    await it.show('Stats')
    // Closed and opened again within the moment: the numbers of just now, unmarked.
    it.holds.add('live')
    await it.show('Usage')
    await it.show('Stats')
    expect(await cpu.getAttribute('aria-valuenow')).toBe('80')
    expect(await panel(p).locator('.earlier, .to-come').count()).toBe(0)
  } finally { it.release(); await p.context().close() }
}, 90_000)

test.skipIf(!ready)('an outline is quiet among messages, clear over a wallpaper and on a card', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await openDashboardTab(p, 'Stats')
    await panel(p).locator('.db-machine').first().waitFor()
    // As painted: how much of the tint lies over what is under it.
    const tone = (where: string) => p.locator(where).first().evaluate((host) => {
      const bar = host.appendChild(document.createElement('i'))
      bar.className = 'skeleton-bar'
      const painted = getComputedStyle(bar).backgroundColor
      bar.remove()
      return Number(painted.match(/[\d.]+(?=\)$)/)?.[0])
    })
    expect(await tone('.app > .chat')).toBeCloseTo(0.0525, 2)
    expect(await tone('.db-machine')).toBeCloseTo(0.09, 2)
    await p.evaluate(() => { document.documentElement.dataset.wallpaper = 'on' })
    expect(await tone('.app > .chat')).toBeCloseTo(0.24, 2)
    expect(await tone('.db-machine')).toBeCloseTo(0.09, 2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('when who may see what changes, an open list stands as it was last shown until the hub says it anew', async () => {
  const it = await app('desktop')
  const { p } = it
  const thread = await f.demo.website.threads.create({ name: 'Water the plants' })
  const holds: Array<() => void> = []
  let held = false, title = 'Water the plants'
  try {
    await rewriteState(p, (s) => ({ ...s, machines: ['studio'] }))
    await p.route('**/client/overview', async (r) => {
      if (held) await new Promise<void>((done) => holds.push(done))
      await r.fulfill({ json: { machines: [{ name: 'studio', online: true, waiting: 0, running: 1, failed: 0 }], sessions: [{ id: thread.id, title, state: 'busy', since: new Date(Date.now() - 300_000).toISOString(), machine: 'studio', project: 'garden', projectId: null, lastMessageId: null }] } }).catch(() => {})
    })
    await it.start()
    await it.show('Services')
    await panel(p).getByText('shop-web').first().waitFor()
    await it.show('Running')
    await panel(p).getByText('Water the plants').waitFor()
    await panel(p).locator('.ov').hover()
    held = true
    title = 'Feed the birds'
    const state = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await (await state).finished()
    await expect.poll(() => holds.length).toBeGreaterThan(0)
    // Not empty, not an outline: the row of a moment ago, not to be pressed.
    await panel(p).locator('.earlier[inert]').getByText('Water the plants').waitFor()
    held = false
    for (const go of holds) go()
    await panel(p).getByText('Feed the birds').waitFor()
    expect(await panel(p).locator('.earlier').count()).toBe(0)
  } finally { held = false; for (const go of holds) go(); it.release(); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('what was kept and cannot be drawn is let go: one Reload, and the panel opens again', async () => {
  const it = await app('desktop')
  const { p } = it
  try {
    await it.start()
    await it.show('Stats')
    await panel(p).getByRole('meter', { name: 'CPU' }).first().waitFor()
    await p.reload()
    // As an app of another version may have left it.
    await p.evaluate(() => {
      const kept = JSON.parse(localStorage.getItem('lastRead:machines-live')!)
      localStorage.setItem('lastRead:programs', JSON.stringify({ ...kept, value: { rows: 1 } }))
    })
    await it.show('Services').catch(() => {})
    await p.getByText('Something went wrong').waitFor()
    await p.getByRole('button', { name: 'Reload', exact: true }).click()
    await p.locator('.chat-header').waitFor()
    // Nor did the failed window write down again what it had, as it went.
    expect(await p.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('lastRead:')))).toEqual([])
    await it.show('Services')
    await panel(p).getByText('shop-web').first().waitFor()
  } finally { it.release(); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a device the hub signed out keeps none of it', async () => {
  const it = await app('desktop')
  const { p } = it
  const kept = () => p.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('lastRead:')).length)
  try {
    await it.start()
    await it.show('Stats')
    await panel(p).getByRole('meter', { name: 'CPU' }).first().waitFor()
    await p.reload()
    expect(await kept()).toBeGreaterThan(0)
    await p.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, open: false, setup: false } }))
    await p.reload()
    await expect.poll(kept).toBe(0)
  } finally { it.release(); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the services and numbers go from the device of a person who no longer owns the hub', async () => {
  const it = await app('desktop')
  const { p } = it
  const kept = () => p.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('lastRead:')).map((key) => key.slice(9)).sort())
  try {
    await it.start()
    await it.show('Stats')
    await panel(p).getByRole('meter', { name: 'CPU' }).first().waitFor()
    await p.reload()
    expect(await kept()).toEqual(expect.arrayContaining(['machines-live', 'services']))
    await p.route('**/client/state*', async (r) => {
      // A reload may take the page away from under an answer.
      try { const answer = await wholeState(r); await r.fulfill({ response: answer, json: { ...await answer.json(), hub_owner: false } }) } catch { await r.abort().catch(() => {}) }
    })
    await p.reload()
    await p.locator('.chat-header').waitFor()
    // As soon as the hub says so, with no panel opened and the app not put away; what anyone may see stays.
    await expect.poll(kept).toEqual(['fleet'])
    await p.reload()
    expect(await kept()).toEqual(['fleet'])
  } finally { it.release(); await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: the line under CPU is as wide as its column, as the bars beside it are`, async () => {
  const { p, start, show } = await app(size)
  try {
    await p.clock.install()
    await start()
    await show('Stats')
    // On a phone it is on the machine's own page, in the place of the bar.
    if (size === 'phone') await panel(p).locator('.in-lines .settings-item').first().click()
    // It is drawn from the second look on; with one load all along it lies flat, which a browser calls hidden.
    await expect.poll(async () => { await p.clock.runFor(5000); return panel(p).locator('.db-spark-line').count() }).toBe(size === 'phone' ? 1 : 2)
    if (size === 'phone') {
      const [line, words] = await panel(p).locator('.behind .settings-item').first().evaluate((el) => ['.db-spark-line', '.settings-item-text'].map((one) => el.querySelector(one)!.getBoundingClientRect().width))
      return expect(Math.abs(line! - words!)).toBeLessThanOrEqual(2)
    }
    // Its two ends against the column's own.
    const sides = await panel(p).locator('.db-machine').evaluateAll((all) => all.map((m) => {
      const line = m.querySelector('.db-spark-line')!.getBoundingClientRect(), [cpu, memory] = [...m.querySelectorAll('.db-meter')].map((el) => el.getBoundingClientRect())
      return [Math.abs(line.left - cpu!.left), Math.abs(line.right - cpu!.right), Math.abs(line.width - memory!.width)].map((off) => off <= 2)
    }))
    expect(sides).toEqual([[true, true, true], [true, true, true]])
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: no services known, and then none read: that is said in the middle of the empty panel`, async () => {
  const it = await app(size)
  const { p } = it
  let refuse = false
  await p.route('**/client/machines/laptop/services', (r) => r.fulfill({ json: { services: [] } }))
  try {
    await p.route('**/client/services', (r) => (refuse ? r.abort() : r.fulfill({ json: { available: true, services: [], host: { machine: 'studio', memory: 62e9 } } })))
    await it.start()
    await it.show('Services')
    await panel(p).getByText('No services').waitFor()
    refuse = true
    await it.show('Usage')
    await it.show('Services')
    const said = panel(p).locator('.not-loaded')
    await said.waitFor()
    expect(await said.getAttribute('class')).toContain('empty')
    expect(await panel(p).getByText('No services').count()).toBe(0)
  } finally { await p.close() }
}, 60_000)

