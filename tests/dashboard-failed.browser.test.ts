// What Agents, Machines, the Usage page and Terminal say while the hub does not answer: that it could not be read, with a
// Retry that reads it, and never that there is nothing. What was read before stays, and says from when it is.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
async function app(size: 'desktop' | 'phone') {
  const p = await f.page(size)
  const down = new Set<string>(), asked: Record<string, number> = {}
  const answer = (name: string, url: string, json: (at: URL) => unknown) => p.route(url, async (r) => {
    asked[name] = (asked[name] ?? 0) + 1
    await (down.has(name) ? r.fulfill({ status: 500, json: { error: 'made up' } }) : r.fulfill({ json: json(new URL(r.request().url())) })).catch(() => {})
  })
  const wait = (id: string, title: string, min: number) => ({ id, title, state: 'waiting', since: ago(min), machine: 'studio', project: 'library', projectId: null, lastMessageId: '101', ask: { text: 'Shall I?', messageId: '101' } })
  const sessions = [wait('8009002', 'The younger one', 5), wait('8009003', 'The older one', 50), { ...wait('8009001', 'Sort the pictures', 9), state: 'busy', ask: undefined }]
  await rewriteState(p, (s) => ({ ...s, features: [...new Set([...(s.features ?? []), 'machine-stats', 'machine-log', 'plan-usage', 'terminal'])], machines: ['studio', 'laptop'], threads: [...s.threads, ...sessions.map((x) => ({ ...s.threads[0]!, id: x.id, name: x.title }))] }))
  await answer('fleet', '**/client/overview', () => ({ machines: ['studio', 'laptop'].map((name) => ({ name, online: true, waiting: 0, running: 1, failed: 0 })), sessions }))
  await answer('live', '**/client/machines/live', () => ({ machines: ['studio', 'laptop'].map((name) => ({ name, cpu: [20, 20], mem: { used: 18e9, total: 64e9 }, disk: { used: 40e9, total: 64e9 }, at: Date.now() })) }))
  await answer('plans', '**/client/usage/plans', () => ({ accounts: [{ id: 'claude:casey', provider: 'Claude', kind: 'plan', name: 'Ultra', account: 'casey@example.test', status: 'ok', active: true, machines: ['studio'], active_on: ['studio'], limits: [], threads: [], read_at: Date.now() }] }))
  await answer('log', '**/client/machines/*/log', (at) => ({ lines: [{ at: Date.now(), level: 'info', text: `A line of ${at.pathname.split('/')[3]}` }] }))
  await answer('terminal', '**/client/machines/*/terminal', () => ({ hub_on: true, machine_on: true, switches: true, online: true, level_ok: true, session: null }))
  await answer('ran', '**/client/machines/*/terminal/history', () => ({ entries: [{ session: '1', kind: 'command', text: 'df -h', device: 'desktop', at: Date.now() - 60_000 }] }))
  const start = async (hash = `#/c/${f.demo.kimaki.id}`) => {
    await f.go(p, hash)
    if (size === 'phone' && hash.startsWith('#/c/')) await p.locator('.chat-header .menu').first().tap()
  }
  const show = async (tab: Parameters<typeof openDashboardTab>[1]) => {
    const other = p.locator(['Stats', 'Logs', 'Usage'].includes(tab) ? '.agents-panel' : '.machines-panel')
    if (size === 'phone' && await other.count()) { await p.goBack(); await other.waitFor({ state: 'detached' }) }
    return openDashboardTab(p, tab, size === 'phone')
  }
  const press = (l: ReturnType<Page['locator']>) => size === 'phone' ? l.tap() : l.click()
  return { p, down, asked, start, show, press }
}
const order = async (p: Page) => (await p.locator('.agents-panel .ov-title').allInnerTexts()).map((t) => /The (?:older|younger) one/.exec(t)?.[0])

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: agents and machines that could not be read are said, with a Retry that reads them`, async () => {
  const { p, down, asked, start, show, press } = await app(size)
  try {
    down.add('fleet').add('live').add('log')
    await start()
    for (const tab of ['Today', 'Running', 'Waiting', 'Failed'] as const) {
      const panel = await show(tab)
      await panel.getByRole('alert').waitFor()
      expect(await panel.getByRole('alert').innerText()).toContain("Couldn't load the agents.")
      expect(await panel.getByRole('status', { name: 'Loading agents' }).count()).toBe(0)
      expect(await panel.innerText()).not.toMatch(/No agents|Nothing needs you|No failed|No new/)
    }
    const stats = await show('Stats')
    // One line for both reads; what the machines do is neither guessed nor drawn as still coming.
    await expect.poll(() => stats.getByRole('alert').allInnerTexts()).toEqual([expect.stringContaining("Couldn't load the machines.")])
    expect(await stats.locator('.db-machine-name, .in-lines .settings-name').allInnerTexts()).toEqual(['Studio', 'Laptop'])
    expect(await stats.locator('.to-come').count()).toBe(0)
    expect(await stats.innerText()).not.toMatch(/online|Idle|Offline/i)
    // The line stands where the cards under it do.
    const left = (sel: string) => stats.locator(sel).first().evaluate((el) => el.getBoundingClientRect().left)
    expect(await left('.not-loaded')).toBe(await left('.db-machine, .in-lines > .settings-group'))
    // The logs too: no machine answered, so there is one line and no box.
    const logs = await show('Logs')
    await expect.poll(() => logs.getByRole('alert').allInnerTexts()).toEqual([expect.stringContaining("Couldn't load the log.")])
    expect(await logs.locator('.log-frame').count()).toBe(0)
    // Nothing else is there: it stands in the middle, as an empty tab says that it is empty.
    expect(await logs.locator('.not-loaded.empty').evaluate((el) => { const own = el.getBoundingClientRect(), of = el.closest('.panel-body')!.getBoundingClientRect(); return Math.abs(own.left + own.right - of.left - of.right) })).toBeLessThanOrEqual(2)
    down.delete('log')
    await press(logs.getByRole('button', { name: 'Retry' }))
    await logs.getByText('A line of studio').waitFor()
    await show('Stats')
    const before = asked['live']!
    down.clear()
    await press(stats.getByRole('button', { name: 'Retry' }))
    await stats.getByRole('meter', { name: 'CPU' }).first().waitFor()
    await stats.getByText('2 of 2 online').waitFor()
    expect(asked['live']!).toBeGreaterThan(before)
    expect(await stats.getByRole('alert').count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('numbers the hub no longer renews say from when they are, until it answers again', async () => {
  const { p, down, start, show } = await app('desktop')
  try {
    await p.clock.install()
    await start()
    const stats = await show('Stats'), from = stats.locator('.db-from')
    await stats.getByRole('meter', { name: 'CPU' }).first().waitFor()
    down.add('live')
    await p.clock.runFor(12_000)
    // A look that failed once says nothing yet: they are as good as now.
    expect(await from.count()).toBe(0)
    await p.clock.runFor(30_000)
    await from.waitFor()
    expect(await from.innerText()).toMatch(/^from \d\d:\d\d$/)
    expect(await stats.locator('.db-meters.earlier').count()).toBe(2)
    expect(await stats.getByRole('meter', { name: 'CPU' }).first().getAttribute('aria-valuenow')).toBe('20')
    down.clear()
    await p.clock.runFor(10_500)
    await from.waitFor({ state: 'detached' })
    expect(await stats.locator('.db-meters.earlier').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with the hub out of reach the numbers and accounts stay, marked as earlier, and are as now once it is back', async () => {
  const { p, down, start, show } = await app('desktop')
  let away = false
  const lines: Array<{ close(): unknown }> = []
  try {
    await p.routeWebSocket('**/client/events', (ws) => { if (away) return void ws.close(); ws.connectToServer(); lines.push(ws) })
    await p.clock.install()
    await start()
    const panel = await show('Usage'), account = panel.locator('.db-account'), marked = panel.locator('.now-or-earlier.earlier')
    await account.first().waitFor()
    away = true
    for (const name of ['fleet', 'live', 'plans']) down.add(name)
    for (const line of lines.splice(0)) await line.close()
    await p.clock.runFor(40_000)
    await marked.waitFor()
    expect(await account.count()).toBe(1)
    away = false
    down.clear()
    await expect.poll(async () => { await p.clock.runFor(5000); return marked.count() }, { timeout: 20_000 }).toBe(0)
    expect(await account.count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what waits stands in the same order before the answer of the hub and after it', async () => {
  const { p, down, start, show } = await app('desktop')
  try {
    await start()
    await show('Waiting')
    await expect.poll(() => order(p)).toEqual(['The older one', 'The younger one'])
    down.add('fleet')
    await p.reload()
    await start()
    await show('Waiting')
    await p.locator('.ov-section.earlier').waitFor()
    expect(await order(p)).toEqual(['The older one', 'The younger one'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the Usage page keeps the limits it has while a later look fails', async () => {
  const { p, down, start } = await app('desktop')
  try {
    await p.clock.install()
    down.add('plans')
    await start('#/x/usage')
    const page = p.locator('.usage'), alert = page.getByRole('alert'), account = page.getByText('casey@example.test').first()
    await alert.waitFor()
    down.clear()
    await page.getByRole('button', { name: 'Retry' }).click()
    await account.waitFor()
    expect(await alert.count()).toBe(0)
    down.add('plans')
    await p.clock.runFor(61_000)
    await alert.waitFor()
    expect(await account.isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Terminal names the machines it could not ask, and does not say that nothing has run', async () => {
  const { p, down, start } = await app('desktop')
  try {
    for (const name of ['fleet', 'terminal', 'ran']) down.add(name)
    await start('#/x/terminal')
    const page = p.locator('.terminal-page'), studio = page.getByRole('listitem', { name: 'Studio' })
    await studio.getByRole('alert').waitFor()
    expect(await page.innerText()).not.toMatch(/No machines/)
    await page.getByRole('button', { name: 'What ran' }).click()
    await page.getByText("Couldn't load what ran.").waitFor()
    expect(await page.innerText()).not.toMatch(/Nothing has run/)
    down.clear()
    await page.getByRole('button', { name: 'Retry' }).click()
    await page.getByText('df -h').first().waitFor()
    expect(await page.getByRole('alert').count()).toBe(0)
    await page.getByRole('button', { name: 'What ran' }).click()
    await studio.getByText('Ready').waitFor()
    // A press the hub could not follow says what was not done.
    down.add('terminal')
    await studio.getByRole('button', { name: 'Turn off on Studio' }).click()
    await studio.getByText('Not turned off.').waitFor()
    // The state that is read after it does not come either: his press is still what the line is about.
    await p.waitForTimeout(500)
    expect(await studio.getByRole('alert').innerText()).toMatch(/^Not turned off\./)
    down.clear()
    // A refusal says its own reason, not that it could not be read.
    await p.route('**/client/machines/*/terminal', (r) => r.fulfill({ status: 403, json: { error: 'refused', reason: 'not_private' } }))
    await p.reload()
    await studio.getByText('Open the app over your private network to use the terminal.').waitFor()
  } finally { await p.context().close() }
}, 60_000)
