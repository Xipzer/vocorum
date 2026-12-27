// The Usage rows are quick access to each account (account-actions.ts): make one the login in use,
// sign a login out or remove a key, on every machine or one, asked first; a key's provider page is
// one tap away. A press, a right click or a hold on its line. Only masked hints are ever shown.
// The hub's endpoints are Hub's patch: here they are answered by the page as the contract says.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { hold } from './usage-fixture.ts'
import { shownText, NO_CHAT, wholeState } from './helpers.ts'

let f: Fold
const max = { id: 'claude:someone@example.test', provider: 'Claude', kind: 'plan', name: 'Max', account: 'someone@example.test', hint: 'someone@example.test', status: 'ok', active: false, limits: [{ id: '5h', label: '5-hour limit', used: 42 }], threads: [], read_at: 1000 }
const key = { id: 'claude:key:4f2a00000000', provider: 'Claude', kind: 'key', name: 'Agents key', hint: 'sk-…4f2a', status: 'ok', active: true, limits: [], threads: [], read_at: 1000 }

let report: (machine: 'desk' | 'laptop', accounts: unknown[]) => Promise<void>

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const bots = { desk: await f.hub.store.addBot('desk'), laptop: await f.hub.store.addBot('laptop') }
  await f.hub.reload()
  report = async (machine, accounts) => {
    const res = await fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bots[machine].clientId}:${bots[machine].secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts }) })
    expect(res.status).toBe(200)
  }
  await report('desk', [max, key])
  await report('laptop', [max])
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The hub as Hub's contract has it: the feature listed, each action answered per machine. `error`: why the laptop does not do it.
async function hub(p: Page, error = 'timeout') {
  const asked: Array<{ method: string; path: string; body: unknown }> = []
  await p.route('**/client/state*', async (r) => {
    const response = await wholeState(r)
    const json = await response.json()
    await r.fulfill({ response, json: { ...json, features: [...(json.features ?? []), 'plan-account'] } })
  })
  await p.route('**/client/usage/plans/**', async (r) => {
    const body = r.request().postDataJSON() as { machines: string[] }
    asked.push({ method: r.request().method(), path: decodeURIComponent(new URL(r.request().url()).pathname), body })
    await r.fulfill({ json: { results: body.machines.map((machine) => ({ machine, ok: machine !== 'laptop', ...(machine === 'laptop' && { error }) })) } })
  })
  return asked
}

async function usage(p: Page) {
  await f.go(p, NO_CHAT)
  await p.locator('.machines-button').first().click()
  await p.getByRole('tab', { name: 'Usage' }).click()
  await p.locator('.machines-panel .db-account-row', { hasText: 'Agents key' }).waitFor()
}

const items = (p: Page) => p.locator('.sheet-layer .sheet-item').allInnerTexts().then((all) => all.map((t) => t.trim().split('\n')[0]!))

test.skipIf(!ready)('desktop: a press or a right click opens the row\'s actions; removing asks which machines first', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const asked = await hub(p)
    await usage(p)
    // Which machine uses what now: the key on desk; laptop has the login saved but runs on none, so it is not in use.
    expect(await p.locator('.machines-panel .db-runs button').evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label')))).toEqual(['Anthropic on Desk: Agents key'])
    const login = p.locator('.machines-panel .db-spare .db-account-row')
    expect(await login.locator('.db-account-name').innerText()).toBe('someone')
    await login.click({ button: 'right' })
    // Saved on two machines and active on neither: Make active names the machine.
    expect(await items(p)).toEqual(['Make active on Desk', 'Make active on Laptop', 'Sign out'])
    // No key value anywhere: only the masked hint and the login.
    expect(await shownText(p.locator('.sheet-layer'))).not.toMatch(/sk-[A-Za-z0-9]{8,}/)
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Sign out' }).click()
    await p.locator('.sheet-layer', { hasText: 'Sign out of someone@example.test?' }).waitFor()
    expect(await items(p)).toEqual(['Sign out on all 2 machines', 'Only on Desk', 'Only on Laptop'])
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Only on Desk' }).click()
    await expect.poll(() => asked).toEqual([{ method: 'DELETE', path: '/client/usage/plans/claude:someone@example.test', body: { machines: ['desk'] } }])
    await login.getByRole('status').filter({ hasText: /^Signed out of someone@example.test$/ }).waitFor()

    // The line in use begins with what else desk can run on; then what its own row offers: no Make active, and its provider's page.
    const keyRow = p.locator('.machines-panel .db-account-row', { hasText: 'Agents key' })
    await keyRow.getByRole('button').click()
    expect(await items(p)).toEqual(['Agents key', 'someone@example.test', 'Monthly limit', 'Remove key', 'Revoke on provider\u2019s page'])
    expect(await p.locator('.sheet-layer [role=menuitemradio][aria-checked=true]').innerText()).toContain('Agents key')
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })

    // Make active on Laptop: it did not answer, and it says so.
    await login.click({ button: 'right' })
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on Laptop' }).click()
    await expect.poll(() => asked.at(-1)).toEqual({ method: 'POST', path: '/client/usage/plans/claude:someone@example.test/activate', body: { machines: ['laptop'] } })
    await login.getByRole('status').filter({ hasText: /^Not done: Laptop did not answer$/ }).waitFor()
    await login.click({ button: 'right' })
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on Desk' }).click()
    await login.getByRole('status').filter({ hasText: /^someone@example.test is now active on Desk$/ }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

// One press for every computer that is there. The one that is off says so on its own line and is not asked, so nothing
// is told as failed; a key still asks first, and names where.
test.skipIf(!ready)('all at once: the computers that are there, and the one that is off is said, not asked', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  const asked: unknown[] = []
  const all = ['desk', 'laptop', 'attic'], off = new Set(['attic'])
  const row = { ...max, id: 'claude:sam@example.test', account: 'sam@example.test', hint: 'sam@example.test', machines: all, active_on: [] }
  const spare = { ...key, id: 'claude:key:0000000000aa', name: 'Spare key', active: false, machines: ['desk', 'laptop'], active_on: [] }
  try {
    await p.route('**/client/state*', async (r) => {
      const response = await wholeState(r), json = await response.json()
      await r.fulfill({ response, json: { ...json, features: [...(json.features ?? []), 'plan-account'] } })
    })
    await p.route('**/client/overview*', async (r) => {
      const response = await r.fetch(), json = await response.json()
      await r.fulfill({ response, json: { ...json, machines: all.map((name) => ({ ...json.machines.find((m: { name: string }) => m.name === name), name, online: !off.has(name), ...(off.has(name) && { away: { why: 'asleep' } }) })) } })
    })
    await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [row, spare], machines: all.map((name) => ({ name, at: Date.now() })) } }))
    await p.route('**/client/usage/plans/**', async (r) => {
      const body = r.request().postDataJSON() as { machines: string[] }
      asked.push(body)
      await r.fulfill({ json: { results: body.machines.map((machine) => ({ machine, ok: true })) } })
    })
    await f.go(p, NO_CHAT)
    await p.locator('.machines-button').first().click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    const line = (name: string) => p.locator('.machines-panel .db-account-row', { hasText: name })
    const lines = () => p.locator('.sheet-layer .sheet-item').evaluateAll((el) => el.map((e) => (e as HTMLElement).innerText.trim().replace(/\s*\n\s*/g, ' | ')))
    await line('sam').click({ button: 'right' })
    await expect.poll(lines).toEqual(['Make active on all | Not on Attic', 'Make active on Desk', 'Make active on Laptop', 'Make active on Attic | Asleep or off', 'Sign out'])
    await p.locator('.sheet-item', { hasText: 'Make active on all' }).click()
    await expect.poll(() => asked).toEqual([{ machines: ['desk', 'laptop'] }])
    await line('sam').getByRole('status').filter({ hasText: /^sam@example.test is now active on Desk, Laptop$/ }).waitFor()
    await line('Spare key').click({ button: 'right' })
    expect((await lines())[0]).toBe('Make active on all | API key, pay per use')
    await p.locator('.sheet-item', { hasText: 'Make active on all' }).click()
    await p.locator('.sheet-layer', { hasText: 'Use Spare key on Desk, Laptop?' }).waitFor()
    expect(asked).toHaveLength(1)
    await p.locator('.sheet-item', { hasText: 'Use this API key on Desk, Laptop' }).click()
    await expect.poll(() => asked.at(-1)).toEqual({ machines: ['desk', 'laptop'], confirmed_paid: true })
  } finally { await p.context().close() }
}, 90_000)

// Fine on the desk, while the laptop keeps an old sign-in of it that has expired and says only the address it is saved
// under. The desk's line read "Sign in again", and the old one stood under "Not in use" as an account of its own.
test.skipIf(!ready)('phone: a login signed out on another machine is fine on its own line, and its menu says and ends it for that machine alone', async () => {
  const p = await f.page({ width: 393, height: 852 }, { theme: 'dark' }, { touch: true, ios: true })
  const line = (machine: string) => p.locator(`.machines-panel .db-runs[aria-label="${machine}"] .db-account-row`)
  const words = (machine: string) => line(machine).locator('.db-account').evaluateAll((all) => all.map((el) => [el.className, ...['name', 'num', 'when'].map((part) => el.querySelector(`.db-account-${part}`)?.textContent ?? '')].join(' | ')))
  const cut = () => p.locator('.machines-panel :is(.db-account-name, .db-account-num, .db-account-when)').evaluateAll((all) => all.filter((el) => {
    const text = document.createRange()
    text.selectNodeContents(el)
    return text.getBoundingClientRect().width > el.getBoundingClientRect().width
  }).map((el) => el.textContent))
  const open = async (machine: string, name: string) => {
    await line(machine).getByRole('button', { name }).tap()
    await p.locator('.sheet-layer .sheet-item').first().waitFor()
    return p.locator('.sheet-layer .sheet-item').evaluateAll((all) => all.map((el) => `${(el as HTMLButtonElement).disabled ? 'off: ' : ''}${(el as HTMLElement).innerText.trim().replace(/\s*\n\s*/g, ' | ')}`))
  }
  const shut = async () => { await p.goBack(); await p.locator('.sheet-layer').waitFor({ state: 'detached' }) }
  const someone = { ...max, active: true, limits: [{ id: 'seven_day', label: 'Weekly limit', used: 90 }] }
  const old = { id: 'claude:login:0a1b2c3d4e5f', provider: 'Claude', kind: 'plan', name: 'someone@example.test (2)', hint: 'someone@example.test (2)', status: 'login', until: null, active: false, limits: [], threads: [], read_at: Date.now() }
  const other = { ...max, id: 'claude:other@example.test', account: 'other@example.test', hint: 'other@example.test', active: true, limits: [{ id: 'seven_day', label: 'Weekly limit', used: 7 }] }
  try {
    const asked = await hub(p, 'signed-out')
    await report('desk', [someone])
    await report('laptop', [{ ...someone, active: false }, other])
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.user-panel > .machines-button').first().tap()
    await p.getByRole('tab', { name: 'Usage' }).tap()
    // It expired there since this page last read: the hub holds the line, and says why.
    await expect.poll(() => words('Desk')).toEqual(['db-account close | someone | 90% | '])
    await open('Desk', 'someone@example.test')
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on Laptop' }).tap()
    await line('Desk').getByRole('status').filter({ hasText: /^Not done: Laptop needs a new sign-in$/ }).waitFor()
    // The machine knows better than the hub: its own words, whole within the line on the narrowest phone.
    const refusal = 'This login needs a new sign-in (/login). The one in use stays.'
    await p.route('**/client/usage/plans/*/activate', (r) => r.fulfill({ json: { results: [{ machine: 'laptop', ok: false, error: refusal }] } }))
    await p.setViewportSize({ width: 320, height: 640 })
    await open('Desk', 'someone@example.test')
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on Laptop' }).tap()
    const told = line('Desk').getByRole('status').filter({ hasText: refusal })
    await told.waitFor()
    const room = await told.evaluate((el) => { const text = document.createRange(); text.selectNodeContents(el); const t = text.getBoundingClientRect(), row = el.parentElement!.getBoundingClientRect(); return { over: Math.round(row.top - t.top), under: Math.round(t.bottom - row.bottom), right: Math.round(t.right - row.right), row: Math.round(row.height) } })
    expect([room.over <= 0, room.under <= 0, room.right <= 0]).toEqual([true, true, true])
    await p.unroute('**/client/usage/plans/*/activate')
    await p.setViewportSize({ width: 393, height: 852 })

    await report('laptop', [old, other])
    await p.locator('.machines-panel .db-list-head', { hasText: 'Accounts 2' }).waitFor()
    expect([await words('Desk'), await words('Laptop'), await p.locator('.machines-panel .db-spare').count()]).toEqual([['db-account close | someone | 90% | '], ['db-account ok | other | 7% | '], 0])
    expect(await open('Desk', 'someone@example.test')).toEqual(['someone@example.test | Claude Max login · Weekly limit 90%', 'off: Signed out on Laptop | Run kimaki login on Laptop', 'Remove login on Laptop', 'Sign out'])
    await p.locator('.sheet-layer .sheet-item', { hasText: /^Sign out$/ }).tap()
    await p.locator('.sheet-layer', { hasText: 'Sign out of someone@example.test?' }).waitFor()
    expect(await items(p)).toEqual(['Sign out on all 2 machines', 'Only on Desk'])
    await shut()
    // Where it has expired it stays signed out, and cannot be chosen.
    expect((await open('Laptop', 'other@example.test')).slice(0, 2)).toEqual(['other@example.test | Claude Max login · Weekly limit 7%', 'off: someone@example.test | Claude Max login · Signed out · Weekly limit 90%'])
    await shut()
    await open('Desk', 'someone@example.test')
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Remove login on Laptop' }).tap()
    await p.locator('.sheet-layer', { hasText: 'Remove someone@example.test on Laptop?' }).waitFor()
    // Not in use there: nothing takes over from it.
    expect(await shownText(p.locator('.sheet-layer'))).not.toMatch(/takes over|running/)
    await p.locator('.sheet-layer .sheet-item', { hasText: /^Remove$/ }).tap()
    await expect.poll(() => asked.at(-1)).toEqual({ method: 'DELETE', path: '/client/usage/plans/claude:someone@example.test', body: { machines: ['laptop'] } })

    // In use there: that line says what to do, with the account's own number, and nothing of it is cut.
    await report('laptop', [{ ...old, active: true }, { ...other, active: false }])
    await expect.poll(() => words('Laptop')).toEqual(['db-account stopped | someone | 90% | Sign in again'])
    expect(await words('Desk')).toEqual(['db-account close | someone | 90% | '])
    expect(await cut()).toEqual([])
    expect(await shownText(p.locator('.machines-panel .db-switch'))).toBe('Switch Laptop to other@example.test')
    await report('laptop', [{ ...old, active: true, status: 'unreachable' }])
    await expect.poll(() => words('Laptop')).toEqual(['db-account ok | someone | 90% | Not reachable'])
    expect(await cut()).toEqual([])
  } finally {
    await p.context().close()
    await report('desk', [max, key])
    await report('laptop', [max])
  }
}, 120_000)

test.skipIf(!ready)('touch: a hold on the row opens the same actions', async () => {
  const p = await f.page({ width: 1024, height: 1366 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await hub(p)
    await usage(p)
    await hold(p, p.locator('.machines-panel .db-account-row', { hasText: 'Agents key' }).locator('.db-account-name'))
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Remove key' }).waitFor()
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Remove key' }).tap()
    await p.locator('.sheet-layer', { hasText: 'Remove Agents key?' }).waitFor()
    expect(await p.locator('.sheet-layer').innerText()).toContain('revoked on the provider')
    expect(await p.locator('.sheet-layer').innerText()).toContain('Another one saved for this provider takes over')
    await p.locator('.sheet-layer .sheet-item', { hasText: /^Remove$/ }).tap()
    await expect.poll(() => asked).toEqual([{ method: 'DELETE', path: '/client/usage/plans/claude:key:4f2a00000000', body: { machines: ['desk'] } }])
  } finally { await p.context().close() }
}, 90_000)
