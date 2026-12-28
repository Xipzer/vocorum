// The runs under Agents over a connection that drops and comes back. The loss leaves each run's start unread until the
// sessions are read again; the time of its last step stood in for it, so every run was another one: what he had selected
// was gone, and a Stop pressed meanwhile said "This run has ended" of a run that went on.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'
import { hubGap } from './hub-gap.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'
import { openDashboardTab } from './dashboard-tab.ts'

const check = test.skipIf(!ready)
let f: Fold, ids: string[]
const names = ['Trim the wick', 'Clean the lens']
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await kimakiModel(f.demo)
  ids = (await seedThreads(f.demo, names.map((name) => ({ name, model: 'anthropic/claude-opus-5-5', level: 'high' })))).map((t) => t.id)
}, 60_000)
afterAll(async () => f?.stop())

async function agents() {
  const p = await f.page('desktop'), began = Date.now() - 600_000
  const starts = names.map((_, i) => began + i)
  let hold: Promise<void> | undefined
  await p.route('**/client/overview*', async (r) => {
    await hold
    const now = Date.now()
    await r.fulfill({ json: { machines: [], server_time_ms: now, sessions: names.map((title, i) => ({ id: ids[i], title, state: 'busy', projectId: 'light', project: 'light', machine: 'desktop', since: new Date(now - 1000).toISOString(), runStartedAt: starts[i], lastMessageId: null, model: { id: 'claude-opus-5-5', provider: 'anthropic', name: 'Claude Opus 5.5', effort: 'high' } })) } }).catch(() => {})
  })
  const stopped: string[] = []
  await p.route('**/client/commands', (r) => { stopped.push(r.request().postDataJSON().channelId); return r.fulfill({ json: { acknowledged: true } }) })
  const hub = await hubGap(f, p)
  await f.go(p, NO_CHAT)
  const list = (await openDashboardTab(p, 'Running')).locator('.ov-section.busy')
  await list.locator('.run-row').nth(1).waitFor()
  return { p, list, hub, stopped, starts, late: () => { const gate = Promise.withResolvers<void>(); hold = gate.promise; return gate.resolve } }
}

check('what he selected stays selected', async () => {
  const { p, list, hub } = await agents()
  const bar = p.locator('.run-bar')
  try {
    await list.getByRole('checkbox', { name: 'Select light group' }).click()
    await bar.getByText('2 selected').waitFor()
    // Under the pointer the list stands still.
    await p.mouse.move(700, 5)
    const row = await list.locator('.run-row').first().elementHandle()
    await hub.away()
    await p.locator('.offline-notice').waitFor()
    await p.waitForTimeout(300)
    expect(await bar.getByText('2 selected').count(), 'without the hub').toBe(1)
    await hub.back()
    await p.locator('.offline-notice').waitFor({ state: 'detached' })
    await p.waitForTimeout(500)
    expect(await bar.getByText('2 selected').count(), 'back').toBe(1)
    expect(await row!.evaluate((el) => el.isConnected), 'the same row').toBe(true)
  } finally { await p.context().close() }
}, 60_000)

for (const other of [false, true]) check(other ? 'a Stop waits for the start, and is not sent to the run that took its place' : 'a Stop pressed as the connection is back waits for the start of the run, and stops it once', async () => {
  const { p, list, hub, stopped, starts, late } = await agents()
  try {
    const row = list.locator('.run-row', { hasText: names[0] })
    await row.hover()
    const read = late()
    await hub.away()
    await p.locator('.offline-notice').waitFor()
    await hub.back()
    await p.locator('.offline-notice').waitFor({ state: 'detached' })
    await row.hover()
    await row.getByRole('button', { name: 'Stop' }).click()
    await p.waitForTimeout(600)
    expect(stopped).toEqual([])
    expect(await list.locator('.error-row').count()).toBe(0)
    if (other) starts[0] = Date.now()
    read()
    if (other) {
      await p.getByText('This run has ended').first().waitFor()
      expect(stopped).toEqual([])
    } else {
      await expect.poll(() => stopped).toEqual([ids[0]])
      await p.waitForTimeout(300)
      expect(stopped).toEqual([ids[0]])
    }
  } finally { await p.context().close() }
}, 60_000)

check('a Stop pressed without the hub on a phone that then slept an hour is not sent when it wakes', async () => {
  const { p, list, hub, stopped } = await agents()
  try {
    const row = list.locator('.run-row', { hasText: names[0] })
    await row.hover()
    await hub.away()
    await p.locator('.offline-notice').waitFor()
    await row.getByRole('button', { name: 'Stop' }).click()
    await p.waitForTimeout(300)
    await p.evaluate(() => { const now = Date.now; Date.now = () => now() + 3_600_000 })
    await hub.back()
    await p.locator('.offline-notice').waitFor({ state: 'detached' })
    await list.getByText("The run did not stop. Can't reach the hub.").waitFor()
    expect(stopped).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
