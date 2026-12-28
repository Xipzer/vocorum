import { openDashboardTab } from './dashboard-tab.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { heardTexts, rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('a superseded role snapshot cannot reopen search or restore dashboard labels during a second revocation', async () => {
  const p = await f.page('desktop')
  const thread = await f.demo.website.threads.create({ name: 'Amber review' })
  await thread.send('Pending')
  const shared = await f.demo.website.threads.create({ name: 'Birch review' })
  await shared.send('Still available')
  const start = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const change = () => f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId })
  const labels = async () => p.locator('.agents-button, .machines-button').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')))
  let reads = 0
  await p.route('**/client/state', async r => {
    const n = ++reads
    const response = await r.fetch({ headers: { ...r.request().headers(), 'x-vocorum-state': '' } })
    const state = await response.json()
    delete state.checkpoint
    state.hub_owner = n === 2
    if (n > 2) state.threads = state.threads.filter((t: { id: string }) => t.id !== thread.id)
    if (n === 2) await start.promise
    if (n === 3) await finish.promise
    await r.fulfill({ response, json: state })
  })
  await p.route('**/client/overview', r => r.fulfill({ json: { machines: [], sessions: [] } }))
  await p.route('**/client/services', r => r.fulfill({ json: { services: [{ unit: 'sample.service', status: 'failed' }] } }))
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+k')
    const field = p.locator('.switcher input')
    await field.fill(thread.name)
    const option = p.locator('.switcher-item', { hasText: thread.name })
    await option.waitFor()
    change()
    await expect.poll(() => reads).toBe(2)
    await option.waitFor({ state: 'detached' })
    change()
    await expect.poll(() => reads).toBe(3)
    const old = p.waitForResponse('**/client/state')
    start.resolve()
    await (await old).finished()
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    f.hub.events.send('SESSION_STATE', { id: thread.id, title: thread.name, machine: 'bench', state: 'waiting', since: new Date().toISOString() })
    f.hub.events.send('GUILD_UPDATE', { id: thread.guildId, name: 'Second review' })
    await p.getByText('Second review', { exact: true }).first().waitFor({ state: 'attached' })
    expect.soft(await option.count()).toBe(0)
    expect.soft(await labels()).toEqual(['Agents', 'Machines'])
    const current = p.waitForResponse('**/client/state')
    finish.resolve()
    await (await current).finished()
    await field.fill(shared.name)
    await p.locator('.switcher-item', { hasText: shared.name }).first().waitFor()
    await field.fill(thread.name)
    await option.waitFor({ state: 'detached' })
    expect(await labels()).toEqual(['Agents', 'Machines'])
  } finally { start.resolve(); finish.resolve(); await p.context().close() }
}, 30_000)

// The hub sends a filtered overview to members. Only owners get fleet-wide
// updates. Cross the snapshot with a session change and delayed owner events.
for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`${size} ${theme}: Machines follows visible sessions and loses owner labels after access changes`, async () => {
    const p = await f.page(size, { theme }, { ios: size === 'phone' })
    const { thread, kimaki } = f.demo
    const shared = await kimaki.threads.create({ name: 'Shared review' })
    await shared.send('Sample review')
    const since = new Date().toISOString()
    const visible = { id: shared.id, title: shared.name, machine: 'bench', state: 'done', since }
    const hidden = { ...visible, id: thread.id, title: 'Owner review', state: 'waiting' }
    const machines = [{ name: 'Bench', online: true, running: 0, waiting: 1, failed: 0 }]
    const services = [{ unit: 'sample.service', status: 'failed', kind: 'service', threads: [], since }]
    const release = Promise.withResolvers<void>(), confirm = Promise.withResolvers<void>()
    let owner = true, holding = false
    await rewriteState(p, s => ({ ...s, hub_owner: owner, threads: s.threads.filter(t => owner || t.id !== thread.id) }))
    await p.route('**/client/services', r => r.fulfill({ json: { services, available: true } }))
    await p.route('**/client/overview', async r => {
      if (owner) return r.fulfill({ json: { machines, sessions: [visible, hidden] } })
      holding = true
      await release.promise
      await r.fulfill({ json: { machines: [{ ...machines[0], waiting: 0 }], sessions: [visible] } })
    })
    const mark = p.locator('.machines-button')
    const agents = p.locator('.agents-button')
    const stats = p.locator('.machines-panel .db-machine-state')
    // A machine keeps its name while it is asked again; what it says goes.
    const said = async () => (await heardTexts(stats)).filter(Boolean)
    const send = (event: string, data: object) => f.hub.events.send(event, data)
    const dashboard = async () => [await agents.getAttribute('aria-label'), await mark.getAttribute('aria-label'),
      // A tooltip that shows takes the title into data-tip.
      await mark.getAttribute('title') ?? await mark.getAttribute('data-tip'), await mark.locator('.count-badge').count(), ...await said()]
    const restricted = ['Agents', 'Machines', 'Machines', 0]
    const late = () => {
      send('SERVICES', { services })
      send('SERVICES_CHANGED', { changed: [{ ...services[0], unit: 'late.service' }], removed: [] })
      send('MACHINES_UPDATE', [{ ...machines[0], running: 7 }])
      send('SESSION_STATE', hidden)
    }
    try {
      await f.go(p, `#/c/${kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await expect.poll(() => mark.getAttribute('aria-label')).toBe('Machines: 1 failed')
      // A failed service opens it on Services.
      await openDashboardTab(p, 'Stats')
      await expect.poll(said).toEqual(['1 needs you'])
      owner = false
      await p.route('**/client/state', async r => { await confirm.promise; await r.fallback() }, { times: 1 })
      const checking = p.waitForRequest('**/client/state')
      send('ACCESS_CHANGED', { guild_id: thread.guildId })
      await checking
      late()
      // A subsequent event gives a barrier while the old role is still in memory.
      send('GUILD_UPDATE', { id: thread.guildId, name: 'Rechecking permissions' })
      await p.getByText('Rechecking permissions', { exact: true }).first().waitFor({ state: 'attached' })
      // The hub has not said otherwise yet: he sees what he saw. With its answer it goes, before the machines are read.
      expect((await dashboard())[0]).toBe('Agents: 1 needs you')
      confirm.resolve()
      await expect.poll(() => holding).toBe(true)
      expect(await dashboard()).toEqual(restricted)
      send('SESSION_STATE', { ...visible, state: 'waiting' })
      await expect.poll(() => agents.getAttribute('aria-label')).toBe('Agents: 1 needs you')
      release.resolve()
      await expect.poll(said).toEqual(['1 needs you'])
      // Owner-only snapshots and a revoked thread must not repopulate the
      // badges. A legitimate update from the remaining thread still works.
      late()
      send('SESSION_STATE', { ...visible, state: 'busy' })
      await expect.poll(dashboard).toEqual([...restricted, '1 running'])
      send('SESSION_STATE', { ...hidden, state: 'busy' })
      send('SESSION_STATE', { ...visible, state: 'busy', activity: { working: false, workers: false, source: 'agent' } })
      await expect.poll(dashboard).toEqual(size === 'phone' ? restricted : [...restricted, 'Idle'])
      send('SESSION_STATE', { ...visible, state: 'failed' })
      await expect.poll(said).toEqual([size === 'phone' ? '1 failed' : 'Idle 1 failed'])
      send('SESSION_STATE', { id: visible.id, removed: true })
      await expect.poll(dashboard).toEqual(restricted)
      send('SESSION_STATE', { ...visible, state: 'busy' })
      await expect.poll(dashboard).toEqual([...restricted, '1 running'])
      owner = true
      send('ACCESS_CHANGED', { guild_id: thread.guildId })
      await expect.poll(() => mark.getAttribute('aria-label')).toBe('Machines: 1 failed')
      await expect.poll(said).toEqual(['1 needs you'])
      send('MACHINES_UPDATE', [{ ...machines[0], online: false }])
      // On a phone's line what it does goes, and that it is away stands at the right.
      await expect.poll(() => (size === 'phone' ? p.locator('.machines-panel .settings-item .settings-value') : stats).allInnerTexts()).toEqual(['Offline'])
    } finally { confirm.resolve(); release.resolve(); await p.context().close() }
  }, 30_000)
}
