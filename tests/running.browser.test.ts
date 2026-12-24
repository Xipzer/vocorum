// Running on the Dashboard: group selection is scoped to this list. A bulk change only
// changes the setting he picked, even for a selection with different models and levels.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'
import { shownText, shownTexts, NO_CHAT } from './helpers.ts'
import { kimakiModel, MODELS, seedThreads } from './kimaki-model-bot.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { threadModel } from '../src/thread-model.ts'

const check = test.skipIf(!ready)
let f: Fold
let ids: string[]
const routes = new Map<string, string>()
const lookups: string[] = []
const runs = [
  { name: 'Check tabs', model: 'anthropic/claude-opus-5-5', level: 'high' },
  { name: 'Read docs', model: 'google/gemini-4-pro', level: 'low' },
  { name: 'Build app', model: 'anthropic/claude-fable-5-2', level: 'medium' },
]
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  MODELS.push({ value: 'openai/gpt-6.3-astra', name: 'OpenAI · GPT-6.3 Astra', label: 'GPT-6.3 Astra', levels: ['high', 'max'] })
  await kimakiModel(f.demo, thread => {
    lookups.push(thread)
    return routes.get(thread)
  })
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
  await f.go(p, phone ? '#/channels' : NO_CHAT)
  const list = (await openDashboardTab(p, 'Running', phone)).locator('.ov-section.busy')
  await list.waitFor()
  return { p, list, calls, sessions }
}

check('a held Running row and its choices follow the same run through a switch, a step and reload', async () => {
  const { p, list, calls, sessions } = await dashboard()
  try {
    const run = sessions[0]!
    const row = list.locator('.run-row', { hasText: run.title })
    const model = row.getByRole('button', { name: /^Change model/ })
    const reasoning = row.getByRole('button', { name: /^Change reasoning/ })
    await row.hover()
    expect(await shownText(model)).toBe('Claude Opus 5.5')
    const switched = threadModel(['-# *main ⋅ 1m 12s ⋅ 14% ⋅ claude-opus-5-5#high*', '-# Switched model to GPT-6.3 Astra (max)', '-# ┣ read _notes_'])!
    const next = { ...run, model: { ...switched, provider: switched.provider, effort: switched.effort! }, lastStep: 'Checking the latest build' }
    sessions[0] = next
    routes.set(run.id!, 'openai/gpt-6.3-astra')
    f.hub.events.send('SESSION_STATE', next, { channelId: run.id! })
    await f.hub.events.flush()
    if (stage) {
      await p.waitForTimeout(300)
      for (const theme of ['vocorum', 'dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await list.screenshot({ path: `${shots}/running-${stage}-${theme}.png`, animations: 'disabled' })
      }
    }
    await expect.poll(() => shownText(model), { timeout: 2000 }).toBe('GPT-6.3 Astra')
    expect(await shownText(reasoning)).toBe('Max')
    expect(await row.innerText()).toContain(next.lastStep)
    await model.click()
    await p.getByRole('menuitemradio', { name: 'GPT-6.3 Astra', checked: true }).waitFor()
    await p.keyboard.press('Escape')
    await reasoning.click()
    await p.getByRole('menuitemradio', { name: 'Max', checked: true }).waitFor()
    expect(lookups).toEqual([run.id])
    await p.keyboard.press('Escape')
    await p.reload()
    await openDashboardTab(p, 'Running')
    await row.waitFor()
    expect(await shownText(model)).toBe('GPT-6.3 Astra')
    expect(calls).toHaveLength(0)
  } finally { routes.clear(); lookups.length = 0; await p.context().close() }
}, 60_000)

check('group actions preserve each model or level; Stop addresses only selected threads without confirmation', async () => {
  const { p, list, calls } = await dashboard()
  try {
    const group = list.getByRole('checkbox', { name: 'Select library group' })
    const select = async () => { await group.click(); await list.getByText('2 selected').waitFor() }
    await select()
    expect(await shownTexts(list.locator('.run-bar').getByRole('button'))).toEqual(['Model', 'Reasoning', 'Stop'])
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
    expect(await single.locator('.run-tools button').evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label')))).toEqual(['Stop', 'Dismiss'])
    await single.getByRole('button', { name: 'Stop' }).click()
    await expect.poll(() => calls[6]).toEqual({ channelId: ids[2], name: 'abort' })
    const other = list.locator('.ov-item', { hasText: 'Read docs' })
    await other.hover()
    await other.getByRole('button', { name: 'Dismiss' }).click()
    await other.waitFor({ state: 'detached' })
    expect(calls).toHaveLength(7)
  } finally { await p.context().close() }
}, 60_000)

// A run's row on touch, as every row with actions (no swipe trays, a long press opens the
// row's full set, one hold menu per row): a hold opens its menu, which has what its tray had (Dismiss)
// and Select, which starts a selection with that run. A hold by itself selects nothing. The other way
// in stays in view at the section's head: Select, then a tap on each run.
// An error stands on the thing that failed, in the app's one style, with Retry.
for (const phone of [false, true]) check(`a Stop the bot refuses is said under that run, and goes again from there${phone ? ', on a phone' : ''}`, async () => {
  const { p, list, sessions } = await dashboard(phone)
  try {
    const asked: string[] = []
    let refuse = true
    await p.route('**/client/commands', r => {
      const { channelId } = r.request().postDataJSON()
      asked.push(channelId)
      return channelId === ids[1] && refuse ? r.fulfill({ status: 400, json: { error: 'You cannot stop this run.' } }) : r.fulfill({ json: { acknowledged: true } })
    })
    await list.getByRole('button', { name: 'Select', exact: true }).click()
    for (const i of [0, 1]) await list.locator('.run-row', { hasText: sessions[i]!.title }).getByRole('checkbox').click()
    await list.locator('.run-bar').getByRole('button', { name: 'Stop' }).click()
    const note = list.locator('.error-note')
    await note.waitFor()
    expect(await list.locator('.error-note-text').allInnerTexts()).toEqual(['The run did not stop. You cannot stop this run.'])
    // Under its own run, inside the list, and nothing else says it.
    const at = (await note.boundingBox())!, row = (await list.locator('.run-row', { hasText: sessions[1]!.title }).boundingBox())!
    expect(at.y).toBeGreaterThanOrEqual(row.y + row.height - 1)
    expect(at.y - row.y - row.height).toBeLessThan(8)
    expect(at.x + at.width).toBeLessThanOrEqual(row.x + row.width)
    expect(await p.locator('.snackbar').count()).toBe(0)
    if (stage) await p.screenshot({ path: `${shots}/run-refused-${phone ? 'phone' : 'desktop'}.png` })
    refuse = false
    await note.getByRole('button', { name: 'Retry' }).click()
    await note.waitFor({ state: 'detached' })
    expect(asked).toEqual([ids[0], ids[1], ids[1]])
  } finally { await p.context().close() }
}, 60_000)

check('in the phone app a hold opens a run\'s menu, Select starts a selection with it, and Stop only aborts the selected runs', async () => {
  const { p, list, calls } = await dashboard(true)
  try {
    const row = list.locator('.ov-main').first()
    await row.scrollIntoViewIfNeeded()
    await holdRow(row)
    const menu = p.locator('.sheet[role=menu]')
    await menu.waitFor()
    expect(await shownTexts(menu.getByRole('menuitem'))).toEqual(['Select', 'Dismiss'])
    expect(await list.getByText(/\d+ selected/).count()).toBe(0)
    await menu.getByRole('menuitem', { name: 'Select', exact: true }).tap()
    await list.getByText('1 selected').waitFor()
    await list.getByText('Build app').tap()
    await list.getByText('2 selected').waitFor()
    expect(await shownTexts(list.locator('.run-bar').getByRole('button'))).toEqual(['Model', 'Reasoning', 'Stop'])
    expect(calls).toEqual([])
    await list.getByRole('button', { name: 'Stop', exact: true }).tap()
    await expect.poll(() => calls.length).toBe(2)
    expect(calls).toEqual(expect.arrayContaining([ids[0], ids[2]].map(channelId => ({ channelId, name: 'abort' }))))
    // Stopped, the selection is over. From the head's Select: nothing chosen yet, then a tap chooses.
    await list.getByText(/\d+ selected/).waitFor({ state: 'detached' })
    await list.getByRole('button', { name: 'Select', exact: true }).tap()
    await list.getByText('0 selected').waitFor()
    await list.getByText('Read docs').tap()
    await list.getByText('1 selected').waitFor()
    await list.getByRole('button', { name: 'Cancel', exact: true }).tap()
    await list.getByText(/\d+ selected/).waitFor({ state: 'detached' })
    expect(calls).toHaveLength(2)
  } finally { await p.context().close() }
}, 60_000)

check('a Stop under way shows its ring on that run alone, also once the pointer has left', async () => {
  const { p, list, sessions } = await dashboard()
  try {
    let answer = () => {}
    const held = new Promise<void>((go) => { answer = go })
    await p.route('**/client/commands', async r => { await held; await r.fulfill({ json: { acknowledged: true } }) })
    const row = (i: number) => list.locator('.run-row', { hasText: sessions[i]!.title }), one = row(0), other = row(1)
    if (stage) await one.screenshot({ path: `${shots}/run-row.png` })
    await one.hover()
    await one.getByRole('button', { name: 'Stop' }).click()
    await p.mouse.move(2, 2)
    await one.locator('.run-tools .send-mark').waitFor()
    expect(await one.locator('.run-tools').evaluate((e) => getComputedStyle(e).opacity)).toBe('1')
    expect(await other.locator('.send-mark').count()).toBe(0)
    if (stage) await one.screenshot({ path: `${shots}/run-stopping.png` })
    answer()
    await one.locator('.run-tools .send-mark').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)
