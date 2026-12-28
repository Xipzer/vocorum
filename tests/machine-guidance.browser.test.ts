import { afterAll, beforeAll, expect, test } from 'vitest'
import { healthRows } from '../src/setup-health.ts'
import { behaviour, startEmptyFold, stepsOpen, NEW_PROJECT } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

// A hub that cannot connect its own computer from the app (connect-computer.browser.test.ts has one that can), nor move from
// Discord, which came later.
const older = (features: string[] | undefined) => (features ?? []).filter(x => x !== 'machine-setup' && x !== 'discord-move' && x !== 'discord-bring')

let f: Awaited<ReturnType<typeof startEmptyFold>>
let home: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startEmptyFold()
  await stepsOpen(f)
  home = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
  // This hub's own first word on it, which would come over the ones these tests give their pages.
  f.hub.sessions.checkMachines()
}, 90_000)
afterAll(async () => { await f?.stop() })

for (const phone of [false, true]) {
  const device = phone ? 'phone' : 'desktop'
  const page = () => f.page(device, {}, phone ? { ios: true } : { windows: true })
  test.skipIf(!behaviour)(`${device}: Home requires a visible text channel and its own online machine`, async () => {
    const p = await page()
    try {
      const row = (name: string, online: boolean | null) => ({ name, registration_id: `registered-${name}`, online, features: ['projects'], waiting: 0, running: 0, failed: 0 })
      const other = row('other', true)
      let machines = [other, row('desk', false)]
      let channel = home
      await rewriteState(p, s => ({ ...s, features: [...(s.features ?? []), 'project-registration'], machines: ['desk', 'other'], agent: 'connected', general_agent: { channel_id: channel, machine: 'desk' } }))
      await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions: [] } }))
      await p.route('**/client/machines/desk/projects*', r => r.fulfill({ json: { registration_id: 'registered-desk', root: null, projects: [], candidates: [] } }))
      const entry = p.locator(NEW_PROJECT)
      const field = p.getByLabel('Project name')
      const update = (online: boolean | null) => {
        machines = [other, row('desk', online)]
        f.hub.events.send('MACHINES_UPDATE', machines, { hubOwner: true })
      }
      await f.go(p, `#/c/${home}`)
      await p.locator('.channel-start').waitFor()
      expect.soft(await entry.count()).toBe(0)
      update(true)
      await entry.click()
      await field.fill('Keep this name')
      update(null)
      await expect.poll(() => entry.count(), { timeout: 2500 }).toBe(0)
      expect(await field.inputValue()).toBe('Keep this name')
      update(true)
      await entry.waitFor()
      expect(await field.inputValue()).toBe('Keep this name')
      channel = '140000000000000099'
      await p.reload()
      await p.locator('.channel-start').waitFor()
      expect(await entry.count()).toBe(0)
    } finally { await p.context().close() }
  }, 30_000)
  test.skipIf(!behaviour)(`${device}: machine guidance uses live status, never enrols or changes consent`, async () => {
    const p = await page()
    try {
      const draft = 'Keep my question here'
      const touched: string[] = []
      const box = p.locator('.composer textarea')
      const step = p.locator('.welcome-step:has(.welcome-text b)').first()
      const machine = (name: string, online: boolean | null) => ({ name, online, waiting: 0, running: 0, failed: 0 })
      let machines: ReturnType<typeof machine>[] = []
      const announce = (...list: typeof machines) => {
        machines = list
        f.hub.events.send('MACHINES_UPDATE', list, { hubOwner: true })
      }
      await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions: [] } }))
      let registered = false
      let assigned = false
      await rewriteState(p, state => ({ ...state, features: older(state.features), machines: machines.map(m => m.name), agent: machines.length ? 'away' : 'none',
        general_agent: assigned ? { channel_id: home, machine: 'desk' } : null,
        // As on a hub that is just being set up, whichever of these tests' devices came first.
        first_steps: true,
      }))
      await p.route('**/client/setup/health*', r => r.fulfill({ json: {
        checked_at: Date.now(),
        rows: [
          ...healthRows([{ id: 'bots', status: registered ? 'ok' : 'warn', detail: registered ? 'active: helper' : 'no bots yet' }]),
          { id: 'future', group: 'machines', title: 'Host', state: 'todo', line: 'Unavailable', run: { id: 'machine-connect', label: 'Connect now' } },
        ],
      } }))
      await p.route('**/client/setup/machines/**', r => { touched.push('host'); return r.abort() })
      p.on('request', r => {
        if (r.method() !== 'GET' && /\/client\/(setup\/|devices\/pair|discord-copy|machines\/|channels\/.*\/messages$)/.test(r.url())) touched.push('write')
      })
      await f.go(p, `#/c/${home}`)
      await box.fill(draft)
      expect.soft(await step.locator('b').innerText()).toBe('Machine setup')
      expect.soft(await p.locator('.welcome-step', { hasText: phone ? 'Add a device' : 'Add your phone' }).innerText()).toContain('another device')
      if (phone) await step.tap()
      else await step.click()
      // On a phone the row has its first words, and the page behind it all of them.
      const row = p.locator('[data-check="bots"]'), bots = phone ? p.locator('.settings-behind > .behind') : row
      if (phone) await row.tap()
      // Until the live connection is up, the row says it waits for the hub.
      await expect.poll(() => bots.innerText()).toContain('Kimaki')
      expect.soft(await bots.innerText()).toContain('Set up Kimaki on the hub computer')
      expect.soft(await bots.innerText()).toContain('hub computer')
      expect.soft(await bots.innerText()).toContain('Check now')
      registered = true
      const check = (phone ? bots : p).getByRole('button', { name: 'Check now' })
      await check.click()
      await expect.poll(() => check.isEnabled()).toBe(true)
      expect.soft(await bots.innerText()).not.toMatch(/Connected:|helper/)
      expect.soft(await bots.getByRole('button').count()).toBe(phone ? 2 : 0)
      expect(await p.locator('[data-check="future"] button').count()).toBe(0)
      announce(machine('desk', null))
      await expect.poll(() => bots.innerText()).toContain('If Kimaki is starting')
      announce(machine('desk', false), machine('other', true))
      await expect.poll(() => bots.innerText()).toContain('Its setup is not finished yet')
      await step.waitFor({ state: 'detached' })
      // A machine can finish setup without supporting project creation.
      assigned = true
      await check.click()
      await expect.poll(() => bots.innerText()).toContain('Desk is offline')
      expect(await bots.innerText()).not.toContain('Set up Kimaki')
      expect(await p.locator(NEW_PROJECT).count()).toBe(0)
      announce(machine('desk', true), machine('other', true))
      await expect.poll(() => bots.innerText()).toContain('Desk is online')
      expect(await bots.innerText()).toContain('#general')
      expect(await bots.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      if (phone) {
        for (const gone of [bots, row]) {
          await p.goBack()
          await gone.waitFor({ state: 'detached' })
        }
        await p.goBack()
      } else await p.keyboard.press('Escape')
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      expect(await box.inputValue()).toBe(draft)
      expect(touched).toEqual([])
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!behaviour)(`${device}: a missing machine check cannot report a completed setup`, async () => {
    const p = await page()
    try {
      await rewriteState(p, s => ({ ...s, features: older(s.features) }))
      await p.route('**/client/setup/health*', r => r.fulfill({ json: { checked_at: Date.now(), rows: [] } }))
      await f.go(p, `#/c/${home}`)
      await p.locator('.welcome-step', { hasText: 'Machine setup' }).click()
      await p.locator(phone ? '.settings-item-note' : '.settings-note').first().filter({ hasText: 'Checked' }).waitFor()
      expect(await p.locator('.settings-content').last().innerText()).not.toContain('All set')
      await p.locator('[data-check="bots"]').getByText(phone ? 'No machine is connected yet.' : /Kimaki/).waitFor()
    } finally { await p.context().close() }
  }, 30_000)

  test.skipIf(!behaviour)(`${device}: a hub without setup checks offers only a copy for the owner`, async () => {
    const p = await page()
    try {
      let owner = true
      const calls: string[] = []
      await p.route('**/client/setup/**', r => { calls.push(r.request().method()); return r.abort() })
      await rewriteState(p, s => ({ ...s, hub_owner: owner, channels: [], threads: [],
        general_agent: { channel_id: home, machine: 'desk' }, features: older(s.features).filter(x => x !== 'setup-health') }))
      await p.goto(f.origin)
      const welcome = p.locator('.welcome')
      await welcome.locator('.welcome-step').first().waitFor()
      expect.soft(await welcome.innerText()).toContain('Copy setup instructions')
      expect.soft(await welcome.innerText()).toContain('hub computer')
      expect.soft(await welcome.getByRole('button', { name: '#general' }).count()).toBe(0)
      owner = false
      await p.reload()
      await welcome.locator('.welcome-step').first().waitFor()
      expect(await welcome.innerText()).not.toMatch(/Connect a machine|Machine setup|Copy setup instructions/)
      expect(calls).toEqual([])
    } finally { await p.context().close() }
  }, 30_000)
}

test.skipIf(!behaviour)('machines and sessions whose reads were lost are read again, with nothing pressed', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    // Read once as the page opens, and once more when its live connection is up: both are lost.
    let asked = 0
    await p.route('**/client/overview', r => ++asked <= 2 ? r.fulfill({ status: 503, json: {} }) : r.fulfill({ json: { machines: [], sessions: [] } }))
    await rewriteState(p, s => ({ ...s, features: older(s.features) }))
    await f.go(p, `#/c/${home}`)
    await p.locator('.welcome-step', { hasText: 'Machine setup' }).click()
    const bots = p.locator('[data-check="bots"]')
    await expect.poll(() => bots.innerText(), { timeout: 10_000 }).toContain('No machine is connected yet')
    expect(asked).toBe(3)
  } finally { await p.context().close() }
}, 30_000)
