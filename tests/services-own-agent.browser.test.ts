// Services on a hub that does not read its own computer's: a Mac's agent tells them, as other machines' agents do, and on
// Windows nobody does.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { MachineService, ServicesHost } from '../web/src/api.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const job = (unit: string, more: Partial<MachineService> = {}): MachineService => ({ unit, description: '', status: 'running', since: new Date(Date.now() - 7_200_000).toISOString(), memory: 90 * 1024 ** 2, restarts: 0, error: null, ...more })
type Says = MachineService[] | number | 'off' | 'cannot tell'
const panel = (p: Page) => p.locator('.machines-panel')
const words = async (p: Page) => (await panel(p).locator('.services-list').innerText()).replace(/\s+/g, ' ').trim()

/** `says`: what each machine's agent answers: its services, or the status of a refusal. */
async function open(host: Partial<ServicesHost>, says: Record<string, Says>, { size = 'desktop' as 'desktop' | 'phone', chat = f.demo.kimaki.id, tab = 'all' } = {}) {
  const p = await f.page(size, { servicesTab: tab })
  const asked = new Set<string>()
  await rewriteState(p, (s) => ({ ...s, machines: Object.keys(says) }))
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: Object.entries(says).map(([name, it]) => ({ name, online: it !== 'off', waiting: 0, running: 0, failed: 0 })), sessions: [] } }))
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [], host: { machine: null, memory: 16 * 1024 ** 3, ...host } } }))
  await p.route('**/client/machines/*/services', (r) => {
    const name = new URL(r.request().url()).pathname.split('/')[3]!, it = says[name]!
    asked.add(name)
    if (it === 'cannot tell') return r.fulfill({ status: 409, json: { error: 'The machine cannot tell its services', reason: 'cannot_tell' } })
    return Array.isArray(it) ? r.fulfill({ json: { services: it } }) : r.fulfill({ status: Number(it), json: { error: 'no' } })
  })
  await f.go(p, `#/c/${chat}`)
  if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
  await openDashboardTab(p, 'Services', size === 'phone')
  return { p, asked, says }
}
const MAC = { told: 'agent' as const }

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: a Mac's own services are there under its own name, once, with Admin on it too`, async () => {
  const its = [job('dev.vocorum'), job('shop.nightly', { status: 'failed', since: null, memory: null, error: 'exit 78' })]
  const { p, asked } = await open({ ...MAC, machine: 'studio', here: ['studio', 'admin'] }, { studio: its, admin: its, attic: [job('backup')] }, { size })
  try {
    await panel(p).getByText('dev.vocorum').waitFor()
    await panel(p).getByText('backup').waitFor()
    expect(await panel(p).locator('.service-head').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ').trim()))).toEqual(['On Studio 2 90 MB', 'On Attic 1 90 MB'])
    expect(await words(p)).toContain('exit 78')
    expect(await words(p)).not.toMatch(/Admin|No services/)
    expect([...asked].sort()).toEqual(['attic', 'studio'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('while its own agent is off, Admin tells them, still under the name of the computer or none', async () => {
  for (const [machine, title] of [['studio', 'On Studio'], [null, 'On the hub’s computer']] as const) {
    const { p } = await open({ ...MAC, machine, here: [...(machine ? [machine] : []), 'admin'] }, { ...(machine && { [machine]: 'off' }), admin: [job('dev.vocorum')] })
    try {
      await panel(p).getByText('dev.vocorum').waitFor()
      expect(await words(p)).toContain(title)
      expect(await words(p)).not.toMatch(/On Admin|Offline/)
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('"No services" is said of an answer alone', async () => {
  const own = { ...MAC, machine: 'studio', here: ['studio'] }
  for (const [says, line] of [[[], /^No services/], ['off', /^No services while it is offline$/], [504, /Couldn't load the services\. Retry$/], ['cannot tell', /Couldn't load the services\. Retry$/]] as Array<[Says, RegExp]>) {
    const { p, says: now } = await open(own, { studio: says })
    try {
      await expect.poll(() => words(p)).toMatch(line)
      if (says !== 504 && !Array.isArray(says)) expect(await words(p)).not.toMatch(/No services(?! while it is offline)/)
      if (says !== 504) continue
      now['studio'] = [job('dev.vocorum')]
      await panel(p).getByRole('button', { name: 'Retry' }).click()
      await panel(p).getByText('dev.vocorum').waitFor()
      expect(await words(p)).not.toContain('load')
    } finally { await p.context().close() }
  }
  // No agent has said that it is on this computer.
  const { p } = await open({ ...MAC, here: [] }, { attic: [] })
  try { await expect.poll(() => words(p)).toMatch(/^No agent here yet/) } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a Mac does not know which agent runs what, and says where they are', async () => {
  const { p } = await open({ ...MAC, machine: 'studio', here: ['studio'] }, { studio: [job('dev.vocorum')] }, { chat: f.demo.thread.id, tab: 'thread' })
  try {
    await expect.poll(() => words(p)).toContain('On a Mac they are all under All.')
    await panel(p).getByRole('tab', { name: 'All' }).click()
    await panel(p).getByText('dev.vocorum').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("on Linux the hub's own list stands under the computer's name, and Admin on it is not listed as another machine", async () => {
  const { p, asked } = await open({ told: 'hub', machine: 'studio', here: ['studio', 'admin'] }, { studio: [job('one')], admin: [job('one')], attic: [job('backup')] })
  try {
    await panel(p).getByText('backup').waitFor()
    expect([...asked]).toEqual(['attic'])
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: Windows: the page says for which computers it shows services, of the hub's own and of another one`, async () => {
  const own = { told: null, machine: 'studio', here: ['studio'] }
  const alone = await open(own, { studio: 'cannot tell' }, { size, chat: f.demo.thread.id, tab: 'thread' })
  try {
    const line = 'Not shown for this computer Services are shown for Linux and Mac.'
    await expect.poll(() => words(alone.p)).toBe(line)
    await panel(alone.p).getByRole('tab', { name: 'All' }).click()
    await expect.poll(() => words(alone.p)).toBe(line)
    expect([...alone.asked]).toEqual([])
  } finally { await alone.p.context().close() }
  // Beside others: one line each, and one that gave no answer says so.
  const { p } = await open(own, { studio: 'cannot tell', attic: [job('backup')], office: 'cannot tell', porch: 504 }, { size })
  try {
    await panel(p).getByText('On Porch').waitFor()
    expect(await panel(p).locator('.service-head').evaluateAll((all) => all.map((el) => el.textContent))).toEqual(['On Attic 190 MB', 'On Studio Shown for Linux and Mac only', 'On Office Shown for Linux and Mac only', 'On Porch No answer'])
    expect(await panel(p).locator('.service-head').evaluateAll((all) => new Set(all.map((el) => el.getBoundingClientRect().height)).size)).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('another computer that is Windows has its line beside a list of the hub; one that told them before keeps what it told', async () => {
  const { p, says } = await open({ told: 'hub', machine: 'studio', here: ['studio'] }, { studio: [], office: 'cannot tell', attic: [job('backup')] })
  try {
    await panel(p).getByText('On Office Shown for Linux and Mac only').waitFor()
    says['attic'] = 'cannot tell'
    await p.reload()
    await openDashboardTab(p, 'Services')
    await panel(p).getByText('On Office').waitFor()
    expect(await panel(p).locator('.service-elsewhere.earlier').innerText()).toMatch(/On Attic[\s\S]*backup/)
  } finally { await p.context().close() }
}, 60_000)
