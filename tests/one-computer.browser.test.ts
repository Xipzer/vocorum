// Usage and Machines as somebody reads them who has one computer and one login: what is not known is not claimed, nothing is
// counted of one, and what is signed out or stopped is said the same way at its name, in its row and in an empty place.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

const M = 'workstation', H = 3_600_000, now = Date.now()
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const report = async (accounts: object[]) => {
  const res = await fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.bot.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts }) })
  expect(res.status).toBe(200)
}
const key = { id: 'anthropic:key:one', provider: 'Anthropic', kind: 'key', name: 'Anthropic', hint: '…4f2a', active: true, status: 'ok', limits: [], spend: { today: 0.42, month: 1.1 }, threads: [], read_at: now }
const plan = { id: 'claude:sam@example.com', provider: 'Claude', kind: 'plan', name: 'Claude Pro', hint: 'sam@example.com', account: 'sam@example.com', active: true, status: 'ok', limits: [] as object[], threads: [], read_at: now }
const week = { id: 'seven_day', label: 'Weekly limit', used: 12, window: 168 * H, resets_at: now + 100 * H }
const flat = async (p: Page, where: string) => (await p.locator(where).innerText()).replace(/\s+/g, ' ').trim()

const LOGINS: Array<[string, object, { panel: RegExp; page: RegExp; phone: RegExp }]> = [
  ['a key alone', key, { panel: /^Accounts 1 Anthropic API key \$1\.10 this month/, page: /Your key can be used\. Its credit is not known\./, phone: /Your key can be used Anthropic/ }],
  ['a plan that tells no limits', plan, { panel: /^Accounts 1 sam Pro Limits not known/, page: /Its limits are not known\. .*Limits not known$/, phone: /Your account can be used .*Limits not known$/ }],
  ['a plan with room', { ...plan, limits: [week] }, { panel: /^Accounts 1 sam Pro 12%/, page: /Your account has room\./, phone: /Your account has room sam@example\.com/ }],
  ['signed out', { ...plan, limits: [week], status: 'login' }, { panel: /^Accounts 1 .*Sign in again/, page: /sam@example\.com Signed out Claude Pro login Workstation Signed out/, phone: /Your account cannot be used now .*Sign in again$/ }],
]
for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: one login, in each state it can be in`, async () => {
  const touch = size === 'phone'
  for (const [name, account, says] of LOGINS) {
    await report([account])
    const p = await f.page(size, {}, { touch, ios: touch })
    try {
      await rewriteState(p, (s) => ({ ...s, machines: [M], hub_owner: true, features: [...new Set([...(s.features ?? []), 'plan-usage'])] }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (touch) await p.locator('.chat-header .menu').first().tap()
      await openDashboardTab(p, 'Usage', touch)
      await expect.poll(() => flat(p, '.machines-panel .panel-body'), { message: `${name}, in Machines` }).toMatch(says.panel)
      await f.go(p, '#/x/usage')
      await expect.poll(() => flat(p, '.usage .pl'), { message: `${name}, on its page` }).toMatch(touch ? says.phone : says.page)
    } finally { await p.context().close() }
  }
}, 120_000)

for (const [why, stats, services] of [['stopped', 'No numbers while its agent is stopped.', 'No services while its agent is stopped'], ['asleep', 'No numbers while it is asleep or off.', 'No services while it is asleep or off']] as const) test.skipIf(!behaviour)(`its agent is away (${why}): an empty place says the same as its row`, async () => {
  const p = await f.page('desktop')
  try {
    await rewriteState(p, (s) => ({ ...s, machines: [M], hub_owner: true, features: [...new Set([...(s.features ?? []), 'machine-stats', 'machine-services'])] }))
    await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: M, online: false, away: { why, since: now - H }, waiting: 0, running: 0, failed: 0 }], sessions: [], server_time_ms: Date.now() } }))
    await p.route('**/client/machines/live', (r) => r.fulfill({ json: { machines: [] } }))
    await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: [], host: { machine: M, here: [M], told: 'agent' } } }))
    await p.route('**/client/services/programs', (r) => r.fulfill({ json: { programs: [] } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const panel = await openDashboardTab(p, 'Stats')
    await panel.getByText(stats, { exact: true }).waitFor()
    await openDashboardTab(p, 'Services')
    await panel.getByText(services, { exact: true }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: Activity, Timeline and Speed before anything is known look like every empty page`, async () => {
  const touch = size === 'phone', p = await f.page(size, {}, { touch, ios: touch })
  try {
    await f.go(p, '#/x/usage')
    for (const [tab, title] of [['Activity', 'Counting is off'], ['Timeline', 'Recording is off'], ['Speed', 'Recording is off']] as const) {
      const at = p.locator('.usage').getByRole('tab', { name: tab })
      await (touch ? at.tap() : at.click())
      await expect.poll(() => p.locator('.usage .empty > b').allTextContents(), { message: tab }).toEqual([title])
      if (tab === 'Activity') expect(await p.locator('.us-range').count(), 'days to choose from').toBe(0)
      // One thing helps: the switch on the page itself, or the way to it.
      expect(await p.locator('.usage').getByRole(tab === 'Activity' ? 'switch' : 'button', { name: tab === 'Activity' ? 'Count what I use' : 'Open Settings' }).count(), tab).toBe(1)
    }
    await f.hub.telemetry.set(true)
    await expect.poll(() => p.locator('.usage .empty > b').allTextContents()).toEqual(['Nothing recorded yet'])
  } finally { await f.hub.telemetry.set(false); await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: out of credit, or at its limit, a login leads to where its provider sells more`, async () => {
  const touch = size === 'phone'
  for (const [name, account, at] of [['a key', { ...key, status: 'credit' }, 'https://platform.claude.com/spending/billing'], ['a plan', { ...plan, limits: [{ ...week, used: 100 }], status: 'limited' }, 'https://claude.ai/settings/usage'], ['with room', { ...plan, limits: [week] }, '']] as const) {
    await report([account])
    const p = await f.page(size, {}, { touch, ios: touch })
    try {
      const asked: string[] = []
      await p.context().route(/^https:\/\/(platform\.claude\.com|claude\.ai)\//, (r) => { asked.push(r.request().url()); return r.fulfill({ contentType: 'text/html', body: 'The provider' }) })
      await f.go(p, '#/x/usage')
      const add = p.getByRole('button', { name: 'Add credit' })
      if (touch) {
        await p.locator('.usage .pl .settings-item.opens').first().tap()
        await p.getByText('Computers', { exact: true }).waitFor()
      } else await p.locator('.usage .pl-name', { hasText: /\w/ }).waitFor()
      expect(await add.count(), name).toBe(at ? 1 : 0)
      if (!at) continue
      await (touch ? add.tap() : add.click())
      await expect.poll(() => asked, { message: name }).toEqual([at])
      // The iPhone's app hands it to the browser itself, which no page here can show.
      if (!touch) expect(p.url(), 'the page itself stays').toContain('#/x/usage')
    } finally { await p.context().close() }
  }
}, 90_000)
