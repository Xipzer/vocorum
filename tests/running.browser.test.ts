// Running on the Dashboard: group selection is scoped to this list. A bulk change only
// changes the setting he picked, even for a selection with different models and levels.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'

const check = test.skipIf(!behaviour)
let f: Fold
let ids: string[]
const runs = [
  { name: 'Check tabs', model: 'anthropic/claude-opus-5-5', level: 'high' },
  { name: 'Read docs', model: 'google/gemini-4-pro', level: 'low' },
  { name: 'Build app', model: 'anthropic/claude-fable-5-2', level: 'medium' },
]
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await kimakiModel(f.demo)
  ids = (await seedThreads(f.demo, runs)).map(t => t.id)
}, 60_000)
afterAll(async () => f?.stop())

async function dashboard(phone = false) {
  const p = await f.page(phone ? 'phone' : 'desktop', {}, { ios: phone })
  const now = Date.now()
  const sessions = runs.map((r, i) => {
    const [provider, id] = r.model.split('/')
    const project = i < 2 ? 'library' : 'client'
    return { id: ids[i], title: r.name, state: 'busy', projectId: project, project, machine: 'desktop', since: new Date(now - i * 1000).toISOString(), runStartedAt: now - i * 1000, model: { id, provider, effort: r.level } }
  })
  await p.route('**/client/overview*', r => r.fulfill({ json: { machines: [], sessions, server_time_ms: now } }))
  const calls: { channelId: string; name: string; model?: string; variant?: string; scope?: string }[] = []
  await p.route('**/client/commands', r => {
    const { channelId, name, options } = r.request().postDataJSON()
    calls.push({ channelId, name, ...Object.fromEntries(options.map((o: {name: string; value: string}) => [o.name, o.value])) })
    return r.fulfill({ json: { acknowledged: true } })
  })
  await f.go(p, '#/overview')
  const list = p.locator('.ov-section.busy')
  await list.waitFor()
  return { p, list, calls }
}

check('group actions preserve each model or level; Stop addresses only selected threads without confirmation', async () => {
  const { p, list, calls } = await dashboard()
  try {
    const group = list.getByRole('checkbox', { name: 'Select library group' })
    const select = async () => { await group.click(); await list.getByText('2 selected').waitFor() }
    await select()
    expect(await list.getByRole('button', { name: 'Kill', exact: true }).isDisabled()).toBe(true)
    await list.getByText(/Kill needs a bot update/).waitFor()
    await list.getByRole('button', { name: 'Change reasoning', exact: true }).click()
    await p.getByRole('menuitemradio', { name: 'High' }).waitFor()
    expect(await p.getByRole('menuitemradio', { name: 'Max' }).count()).toBe(0)
    await p.getByRole('menuitemradio', { name: 'Default' }).click()
    await expect.poll(() => calls.length).toBe(2)
    expect(calls).toEqual(expect.arrayContaining(runs.slice(0, 2).map((r, i) => ({ channelId: ids[i], name: 'model', model: r.model, variant: 'none', scope: 'session' }))))
    await select()
    await list.getByRole('button', { name: 'Change model', exact: true }).click()
    await p.getByRole('menuitemradio', { name: 'Claude Fable 5.2' }).click()
    await expect.poll(() => calls.length).toBe(4)
    expect(calls.slice(2)).toEqual(expect.arrayContaining(runs.slice(0, 2).map((r, i) => ({ channelId: ids[i], name: 'model', model: runs[2]!.model, variant: r.level, scope: 'session' }))))
    await select()
    await list.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect.poll(() => calls.length).toBe(6)
    expect(calls.slice(4)).toEqual(expect.arrayContaining(ids.slice(0, 2).map(channelId => ({ channelId, name: 'abort' }))))
    const single = list.locator('.ov-item', { hasText: 'Build app' })
    await single.hover()
    await single.getByRole('button', { name: 'Stop' }).click()
    await expect.poll(() => calls[6]).toEqual({ channelId: ids[2], name: 'abort' })
  } finally { await p.context().close() }
}, 60_000)

check('in the phone app a hold selects a run and Kill asks once for the whole selection', async () => {
  await f.demo.kimaki.guild.commands.create({ name: 'kill', description: 'End this session' })
  const { p, list, calls } = await dashboard(true)
  try {
    const row = list.locator('.ov-main').first()
    await row.scrollIntoViewIfNeeded()
    const box = (await row.boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 30, y: box.y + 12 }] })
    await list.getByText('1 selected').waitFor()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await list.getByText('Build app').tap()
    await list.getByText('2 selected').waitFor()
    await list.getByRole('button', { name: 'Kill', exact: true }).tap()
    const dialog = p.getByRole('dialog', { name: 'Kill 2 sessions?' })
    await dialog.getByText('Check tabs').waitFor()
    await dialog.getByText('Build app').waitFor()
    expect(await dialog.getByText('Read docs').count()).toBe(0)
    await dialog.getByRole('button', { name: 'Cancel' }).tap()
    await dialog.waitFor({ state: 'detached' })
    expect(calls).toEqual([])
    expect(await list.getByText('2 selected').isVisible()).toBe(true)
    await list.getByRole('button', { name: 'Kill', exact: true }).tap()
    await dialog.getByRole('button', { name: 'Kill', exact: true }).tap()
    await expect.poll(() => calls.length).toBe(2)
    expect(calls).toEqual(expect.arrayContaining([ids[0], ids[2]].map(channelId => ({ channelId, name: 'kill' }))))
  } finally { await p.context().close() }
}, 60_000)
