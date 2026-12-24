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

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const bots = await Promise.all(['desk', 'laptop'].map((m) => f.hub.store.addBot(m)))
  await f.hub.reload()
  const report = (bot: (typeof bots)[number], accounts: unknown[]) =>
    fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts }) })
  expect((await report(bots[0]!, [max, key])).status).toBe(200)
  expect((await report(bots[1]!, [max])).status).toBe(200)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The hub as Hub's contract has it: the feature listed, each action answered per machine.
async function hub(p: Page) {
  const asked: Array<{ method: string; path: string; body: unknown }> = []
  await p.route('**/client/state*', async (r) => {
    const response = await wholeState(r)
    const json = await response.json()
    await r.fulfill({ response, json: { ...json, features: [...(json.features ?? []), 'plan-account'] } })
  })
  await p.route('**/client/usage/plans/**', async (r) => {
    const body = r.request().postDataJSON() as { machines: string[] }
    asked.push({ method: r.request().method(), path: decodeURIComponent(new URL(r.request().url()).pathname), body })
    await r.fulfill({ json: { results: body.machines.map((machine) => ({ machine, ok: machine !== 'laptop', ...(machine === 'laptop' && { error: 'timeout' }) })) } })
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
