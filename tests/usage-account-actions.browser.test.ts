// The Usage rows are quick access to each account (account-actions.ts): make one the login in use,
// sign a login out or remove a key, on every machine or one, asked first; a key's provider page is
// one tap away. A right click or More on desktop, a hold or More on touch. Only masked hints are ever shown.
// The hub's endpoints are Hub's patch: here they are answered by the page as the contract says.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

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
    const response = await r.fetch()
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
  await f.go(p, '#/overview')
  await p.locator('.machines-button').first().click()
  await p.getByRole('tab', { name: 'Usage' }).click()
  await p.locator('.machines-panel .db-acct', { hasText: 'Agents key' }).waitFor()
}

const items = (p: Page) => p.locator('.sheet-layer .sheet-item').allInnerTexts().then((all) => all.map((t) => t.split('\n')[0]!.trim()))

test.skipIf(!ready)('desktop: a right click or More opens the row\'s actions; removing asks which machines first', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const asked = await hub(p)
    await usage(p)
    // Which machine uses what now: the key on desk; laptop has the login saved but active nowhere.
    expect(await p.locator('.machines-panel .db-using-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label')))).toEqual(['desk: Agents key', 'laptop: none for Anthropic'])
    const login = p.locator('.machines-panel .db-acct', { hasText: 'Max' })
    await login.click({ button: 'right' })
    // Saved on two machines and active on neither: Make active names the machine.
    expect(await items(p)).toEqual(['Make active on desk', 'Make active on laptop', 'Sign out'])
    // No key value anywhere: only the masked hint and the login.
    expect(await p.locator('.sheet-layer').innerText()).not.toMatch(/sk-[A-Za-z0-9]{8,}/)
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Sign out' }).click()
    await p.locator('.sheet-layer', { hasText: 'Sign out of someone@example.test?' }).waitFor()
    expect(await items(p)).toEqual(['Sign out on all 2 machines', 'Only on desk', 'Only on laptop'])
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Only on desk' }).click()
    await expect.poll(() => asked).toEqual([{ method: 'DELETE', path: '/client/usage/plans/claude:someone@example.test', body: { machines: ['desk'] } }])
    await login.getByRole('status').filter({ hasText: /^Signed out of someone@example.test$/ }).waitFor()

    // More, brought up by hovering the row; the key in use has no Make active, and its provider's page.
    const keyRow = p.locator('.machines-panel .db-acct', { hasText: 'Agents key' })
    const more = keyRow.getByRole('button', { name: /^More for / })
    expect(await more.evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
    await keyRow.hover()
    await expect.poll(() => more.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    await more.click()
    expect(await items(p)).toEqual(['Remove key', 'Revoke on provider\u2019s page'])
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })

    // Make active on laptop: it did not answer, and it says so.
    await login.click({ button: 'right' })
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on laptop' }).click()
    await expect.poll(() => asked.at(-1)).toEqual({ method: 'POST', path: '/client/usage/plans/claude:someone@example.test/activate', body: { machines: ['laptop'] } })
    await login.getByRole('status').filter({ hasText: /^Not done: laptop did not answer$/ }).waitFor()
    await login.click({ button: 'right' })
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on desk' }).click()
    await login.getByRole('status').filter({ hasText: /^someone@example.test is now active on desk$/ }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('touch: a hold on the row opens the same actions, and More is in sight', async () => {
  const p = await f.page({ width: 1024, height: 1366 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await hub(p)
    await usage(p)
    const keyRow = p.locator('.machines-panel .db-acct', { hasText: 'Agents key' })
    expect(await keyRow.getByRole('button', { name: /^More for / }).isVisible()).toBe(true)
    const box = (await keyRow.locator('.db-acct-kind').boundingBox())!
    const c = await p.context().newCDPSession(p)
    const at = [{ x: box.x + 20, y: box.y + box.height / 2 }]
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at })
    await p.waitForTimeout(700)
    await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Remove key' }).waitFor()
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Remove key' }).tap()
    await p.locator('.sheet-layer', { hasText: 'Remove Agents key?' }).waitFor()
    expect(await p.locator('.sheet-layer').innerText()).toContain('revoked on the provider')
    expect(await p.locator('.sheet-layer').innerText()).toContain('Another one saved for this provider takes over')
    await p.locator('.sheet-layer .sheet-item', { hasText: /^Remove$/ }).tap()
    await expect.poll(() => asked).toEqual([{ method: 'DELETE', path: '/client/usage/plans/claude:key:4f2a00000000', body: { machines: ['desk'] } }])
  } finally { await p.context().close() }
}, 90_000)
