// Machines and Agents where nothing is listed: "there is none" is said of an answer alone. Where nobody could be asked (away,
// still asked, no answer, an older Kimaki that does not tell it) the place says that. FOLD_SHOTS=after takes stills.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ServicesHost } from '../web/src/api.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { ready, startFold, still, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

/** `none`: it answers that it has nothing. `waits`: it has not answered yet. */
type How = 'none' | 'off' | 'asleep' | 'fails' | 'old' | 'cannot tell' | 'waits' | 'no agent'
type Fleet = Record<string, How>
const gone = (how: How) => how === 'off' || how === 'asleep'
const said = async (p: Page, kind: 'machines' | 'agents' = 'machines') => (await p.locator(`.${kind}-panel .panel-body`).last().innerText()).replace(/\s+/g, ' ').trim()

async function open(tab: Parameters<typeof openDashboardTab>[1], fleet: Fleet, { host = { told: 'hub', machine: null, here: [] }, size = 'desktop', chat = f.demo.kimaki.id, servicesTab = 'all', silent, missing }: { host?: Partial<ServicesHost>; size?: 'desktop' | 'phone'; chat?: string; servicesTab?: string; silent?: string[]; missing?: string[] } = {}) {
  const p = await f.page(size, { servicesTab }), names = Object.keys(fleet)
  await rewriteState(p, (s) => ({ ...s, machines: names, features: [...new Set([...(s.features ?? []), 'asks', 'plan-usage', 'machine-services'])] }))
  await p.route('**/client/overview*', async (r) => r.fulfill({ json: { sessions: servicesTab === 'thread' ? (await (await r.fetch()).json() as { sessions: object[] }).sessions : [], machines: Object.entries(fleet).map(([name, how]) => ({ name, online: how === 'no agent' ? null : !gone(how), ...(how === 'asleep' && { away: { why: 'asleep', since: null } }), waiting: 0, running: 0, failed: 0 })) } }))
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: [], host: { memory: 16e9, ...host } } }))
  await p.route('**/client/services/programs', (r) => r.fulfill({ json: { programs: [] } }))
  await p.route('**/client/machines/*/services', (r) => {
    const how = fleet[new URL(r.request().url()).pathname.split('/')[3]!]!
    if (how === 'waits') return
    if (how === 'none') return r.fulfill({ json: { services: [] } })
    return r.fulfill({ status: how === 'fails' ? 504 : 409, json: { error: 'no', ...(how === 'cannot tell' && { reason: 'cannot_tell' }) } })
  })
  await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [], ...(silent && { silent }) } }))
  await p.route('**/client/asks?*', (r) => r.fulfill({ json: { asks: [], missing: missing ?? [] } }))
  await f.go(p, `#/c/${chat}`)
  if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
  await openDashboardTab(p, tab, size === 'phone')
  return p
}

const SERVICES: Array<[name: string, fleet: Fleet, line: string, host?: Partial<ServicesHost>]> = [
  ['every one is away, and the hub does not know which is its own', { studio: 'off', attic: 'off' }, 'No services while they are offline On Studio Offline On Attic Offline'],
  ['all answered, and run nothing', { studio: 'none', attic: 'none' }, 'No services What runs in the background on these computers shows here.', { told: 'agent', machine: 'studio', here: ['studio'] }],
  ['the only one is away', { studio: 'off' }, 'No services while it is offline', { told: 'agent', machine: 'studio', here: ['studio'] }],
  ['every one is away', { studio: 'off', attic: 'asleep' }, 'No services while they are offline On Studio Offline On Attic Asleep or off', { told: 'agent', machine: 'studio', here: ['studio'] }],
  ['the hub’s own has none, the others are away', { studio: 'none', attic: 'off', porch: 'asleep' }, 'No services on Studio What runs in the background on this computer shows here. On Attic Offline On Porch Asleep or off', { told: 'hub', machine: 'studio', here: ['studio'] }],
  ['one gives no answer, one has an older Kimaki', { studio: 'none', attic: 'fails', porch: 'old' }, 'No services on Studio What runs in the background on this computer shows here. On Attic No answer On Porch Not told yet', { told: 'hub', machine: 'studio', here: ['studio'] }],
  ['an older Kimaki alone', { studio: 'old' }, 'No services from this computer yet', { told: 'agent', machine: 'studio', here: ['studio'] }],
  ['none of them said a thing, each for its own reason', { studio: 'off', attic: 'old' }, 'No services now On Attic Not told yet On Studio Offline', { told: 'agent', machine: 'attic', here: ['attic'] }],
]
for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: Services: none is said of those that answered, and why nothing is known of the others`, async () => {
  for (const [name, fleet, line, host] of SERVICES) {
    const p = await open('Services', fleet, { size, ...(host && { host }) })
    try {
      await expect.poll(() => said(p), { message: name }).toBe(line)
      await still(p, `services-${size}-${SERVICES.findIndex(([n]) => n === name)}`)
    } finally { await p.context().close() }
  }
}, 120_000)

test.skipIf(!ready)('Services: while one is still asked it loads; where none answered, Retry asks them all', async () => {
  const waits = await open('Services', { studio: 'none', attic: 'waits' }, { host: { told: 'hub', machine: 'studio', here: ['studio'] } })
  try {
    await waits.locator('.machines-panel').getByRole('status', { name: 'Loading services' }).waitFor()
    expect(await said(waits)).not.toContain('No services')
  } finally { await waits.context().close() }
  const fleet: Fleet = { studio: 'fails', attic: 'fails' }
  const p = await open('Services', fleet, { host: { told: 'agent', machine: 'studio', here: ['studio'] } })
  try {
    await expect.poll(() => said(p)).toMatch(/^Couldn't load the services\. Retry/)
    Object.assign(fleet, { studio: 'none', attic: 'none' })
    await p.locator('.machines-panel').getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => said(p)).toMatch(/^No services What/)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Services of a thread that runs on another computer: they are not listed by thread there', async () => {
  const p = await open('Services', { studio: 'none', workstation: 'none' }, { host: { told: 'hub', machine: 'studio', here: ['studio'] }, chat: f.demo.thread.id, servicesTab: 'thread' })
  try {
    await expect.poll(() => said(p)).toBe('Not listed by thread On Workstation they are all under All.')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Running: what runs on a computer that is away nobody knows', async () => {
  for (const [fleet, line] of [
    [{ studio: 'none', attic: 'none' }, 'No agents running'],
    [{ studio: 'off' }, 'No runs while it is offline'],
    [{ studio: 'off', attic: 'asleep' }, 'No runs while they are offline'],
    [{ studio: 'none', attic: 'asleep' }, 'No agents running Attic is asleep or off.'],
  ] as Array<[Fleet, string]>) {
    const p = await open('Running', fleet)
    try { await expect.poll(() => said(p, 'agents')).toBe(line) } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('Asked: an empty list of which a computer did not tell is not "Nothing open"', async () => {
  for (const [fleet, missing, line] of [
    [{ studio: 'none' }, [], 'Nothing open What you asked your agents shows here.'],
    [{ studio: 'off' }, ['studio'], 'No answers while it is offline'],
    [{ studio: 'old' }, ['studio'], 'No answers from this computer yet'],
    [{ studio: 'none', attic: 'off', porch: 'old' }, ['attic', 'porch'], 'Nothing open Something is missing: Attic is offline, Porch did not answer in full.'],
  ] as Array<[Fleet, string[], string]>) {
    const p = await open('Asked', fleet, { missing })
    try { await expect.poll(() => said(p, 'agents')).toBe(line) } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('Usage: no plan is said where the computers said so', async () => {
  for (const [fleet, silent, line] of [
    [{ studio: 'none' }, undefined, /^No AI plan connected /],
    [{ studio: 'off' }, ['studio'], /^No accounts while it is offline/],
    [{ studio: 'old' }, ['studio'], /^No accounts from this computer yet/],
    [{ studio: 'none', attic: 'off', porch: 'old' }, ['attic', 'porch'], /^No AI plan known Attic is offline, Porch has not told its own yet\./],
  ] as Array<[Fleet, string[] | undefined, RegExp]>) {
    const p = await open('Usage', fleet, { ...(silent && { silent }) })
    try {
      await expect.poll(() => said(p)).toMatch(line)
      if (silent) expect(await said(p)).not.toContain('free model')
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('Stats: a machine with no agent is neither on nor idle', async () => {
  const p = await open('Stats', { studio: 'none', attic: 'no agent' })
  try {
    await expect.poll(() => said(p)).toContain('1 of 2 online')
    const state = (name: string) => p.locator('.db-machine', { hasText: name }).locator('.db-machine-state').innerText()
    expect([await state('Studio'), await state('Attic')]).toEqual(['Idle', 'No agent'])
  } finally { await p.context().close() }
}, 60_000)
