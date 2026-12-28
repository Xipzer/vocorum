// What is measured has a hue of its own, the same on every page that tells of it, and a warning takes the hue's place at the
// share it always did (web/src/styles/68-measures.css). A page of nine logins is not a page of nine colours.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const H = 3_600_000
const machine = (name: string, cpu: number, mem: number, disk: number) => ({ name, cpu: [cpu, cpu], mem: { used: mem * 1e9, total: 100e9 }, disk: { used: disk * 1e9, total: 100e9 }, at: Date.now() })
const limit = (id: string, label: string, used: number, hours: number) => ({ id, label, used, window: hours * H, resets_at: Date.now() + H })
const login = (who: string, ...limits: object[]) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.test`, status: 'ok', active: true, active_on: ['studio'], machines: ['studio'], limits, threads: [], read_at: Date.now() })
const key = (name: string, month: number) => ({ id: `or:${name}`, provider: 'OpenRouter', kind: 'key', name, status: 'ok', active: false, machines: ['studio'], limits: [], spend: { today: 1, month }, spend_limit: { month: 50 }, threads: [], read_at: Date.now() })

/** The one colour each of them is drawn in, by what stands beside it: the name of a token. */
const hues = (all: Locator, name: string) => all.evaluateAll((all, name) => {
  const style = getComputedStyle(document.documentElement), plain = (colour: string) => { const i = document.createElement('i'); i.style.color = colour; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c }
  const names = new Map(['--warn-icon', '--danger-icon', ...['cpu', 'memory', 'disk', 'session', 'week', 'spend'].map((m) => `--measure-${m}`)].map((token) => [plain(style.getPropertyValue(token)), token.replace(/^--(measure-)?/, '')]))
  return all.map((el) => {
    const drawn = el.querySelector('.db-spark-line, :scope .measure-bar > i, :scope .usage-bar > i')!, look = getComputedStyle(drawn)
    const at = look.backgroundImage !== 'none' ? 'a run of colour' : look.stroke !== 'none' ? look.stroke : look.backgroundColor
    return `${el.querySelector(name)!.textContent} ${names.get(at) ?? at}`
  })
}, name)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: Machines and Usage give one measure one hue, and warn where they always did`, async () => {
  const p: Page = await f.page(size)
  await rewriteState(p, (s) => ({ ...s, features: [...new Set([...(s.features ?? []), 'machine-stats', 'plan-usage'])], machines: ['studio', 'laptop', 'shed'], hub_owner: true }))
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: ['studio', 'laptop', 'shed'].map((name) => ({ name, online: true, waiting: 0, running: 0, failed: 0 })), sessions: [], server_time_ms: Date.now() } }))
  await p.route('**/client/machines/live', (r) => r.fulfill({ json: { machines: [machine('studio', 74, 40, 2), machine('laptop', 75, 89, 74), machine('shed', 90, 0, 97)] } }))
  await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [
    login('casey', limit('five_hour', '5-hour limit', 12, 5), limit('seven_day', 'Weekly limit', 79, 168)), login('robin', limit('day', 'Daily limit', 9, 24)), login('sasha', limit('seven_day', 'Weekly limit', 80, 168)),
    login('jamie', limit('five_hour', '5-hour limit', 100, 5)), key('Shop key', 18), key('Test key', 41), key('Old key', 60),
  ] } }))
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
    const panel = await openDashboardTab(p, 'Stats', size === 'phone')
    await panel.locator('.db-meter[role=meter]').nth(8).waitFor()
    // The line of a processor needs two readings.
    await expect.poll(() => panel.locator('.db-spark-line').count(), { timeout: 30_000 }).toBe(3)
    expect(await hues(panel.locator('.db-meter'), '.db-meter-value')).toEqual(['74% cpu', '40% memory', '2% disk', '75% warn-icon', '89% warn-icon', '74% disk', '90% danger-icon', '0% memory', '97% danger-icon'])
    await openDashboardTab(p, 'Usage', size === 'phone')
    await panel.locator('.db-account').nth(6).waitFor()
    expect((await hues(panel.locator('.db-account'), '.db-account-name')).sort()).toEqual(['Old key danger-icon', 'Shop key spend', 'Test key warn-icon', 'casey week', 'jamie warn-icon', 'robin session', 'sasha warn-icon'])
    await f.go(p, '#/x/usage')
    await p.locator('.pl-limit .usage-bar').nth(7).waitFor()
    const page = await hues(p.locator('.pl-limit:has(.usage-bar)'), '.pl-reset')
    expect((await p.locator('.pl-limit:has(.usage-bar)').evaluateAll((all) => all.map((el) => `${el.closest('.pl-account')!.querySelector('.pl-name')!.textContent!.split('@')[0]}, ${el.querySelector('.pl-label')!.textContent}`))).map((said, i) => `${said}: ${page[i]!.split(' ').at(-1)}`).sort())
      .toEqual(['Old key, Spent: danger-icon', 'Shop key, Spent: spend', 'Test key, Spent: warn-icon', 'casey, 5-hour limit: session', 'casey, Weekly limit: week', 'jamie, 5-hour limit: warn-icon', 'robin, Daily limit: session', 'sasha, Weekly limit: warn-icon'])
    expect(await p.locator('.usage-bar').evaluateAll((all) => [...new Set(all.map((el) => el.getBoundingClientRect().height))])).toEqual([6])
  } finally { await p.context().close() }
}, 90_000)
