// The recording switch in settings (docs/telemetry.md), for the hub's owner: Privacy has "Record how
// I use the app", off until he turns it on, which sets it on his hub and follows a change made from
// another of his devices; "Erase what was recorded" asks first, then erases what the hub kept.
// Someone else, or an owner on a hub without the feature, sees none of it.
// FOLD_SHOTS takes it in both themes, desktop and phone.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LABEL = 'Record how I use the app'
type State = { hub_owner?: boolean; features?: string[] }
/** The Privacy page of user settings. `as`: the hub's state as this page is to be told it. */
async function privacy({ size = 'desktop', theme = 'vocorum', as }: { size?: 'desktop' | 'phone'; theme?: 'vocorum' | 'dark'; as?: (state: State) => State } = {}) {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  if (as)
    await p.route('**/client/state', async (r) => {
      const answer = await r.fetch()
      await r.fulfill({ response: answer, json: as((await answer.json()) as State) })
    })
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (size === 'phone') {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Privacy$/ }).tap()
  } else {
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User Settings' }).click()
    await p.getByRole('button', { name: 'Privacy', exact: true }).first().click()
  }
  const layer = p.locator('.settings-layer')
  await layer.getByRole('switch', { name: 'Show my status' }).waitFor()
  return { p, layer }
}
// What the page asked the hub's recording routes to change, as "METHOD path body" (its reads, the
// felt-wrong marks it lists, are not changes).
function asked(p: Page) {
  const calls: string[] = []
  p.on('request', (r) => {
    const at = new URL(r.url()).pathname
    if (at.startsWith('/client/telemetry') && r.method() !== 'POST' && r.method() !== 'GET') calls.push(`${r.method()} ${at} ${r.postData() ?? ''}`.trim())
  })
  return calls
}
const kept = () => path.join(f.hub.telemetry.dir, 'a-device', '2026-01-01.jsonl')

test.skipIf(!behaviour)('Privacy: the switch is off until he turns it on, sets it on his hub, and follows a change made elsewhere', async () => {
  await f.hub.telemetry.set(false)
  const { p, layer } = await privacy()
  const calls = asked(p)
  const sw = layer.getByRole('switch', { name: LABEL })
  expect(await sw.getAttribute('aria-checked')).toBe('false')
  // What it records, where it stays, and what it never records.
  const row = layer.locator('.settings-item', { has: p.getByRole('switch', { name: LABEL }) })
  expect(await row.locator('.settings-label').innerText()).toBe(LABEL)
  expect(await row.locator('.settings-item-note').innerText()).toBe('Records your taps, clicks, scrolls and which screens you open, on your own devices only. It is kept on your hub only and sent nowhere else. It never records typed text, message content or which thread.')
  await sw.click()
  await expect.poll(() => f.hub.telemetry.enabled).toBe(true)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('true')
  expect(calls).toEqual(['PUT /client/telemetry/setting {"on":true}'])
  // This page records from then on.
  await expect.poll(() => p.evaluate(() => document.documentElement.dataset['recording'] ?? null)).toBe('on')
  // Turned off, then on again, from another of his devices: the row follows without a reload.
  await f.hub.telemetry.set(false)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('false')
  await f.hub.telemetry.set(true)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('true')
  await sw.click()
  await expect.poll(() => f.hub.telemetry.enabled).toBe(false)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('false')
  expect(calls).toEqual(['PUT /client/telemetry/setting {"on":true}', 'PUT /client/telemetry/setting {"on":false}'])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the hub refusing the change is said under the row, and the switch stays as the hub has it', async () => {
  await f.hub.telemetry.set(false)
  const { p, layer } = await privacy()
  await p.route('**/client/telemetry/setting', (r) => r.fulfill({ status: 500, json: { error: 'The hub could not save it' } }))
  const sw = layer.getByRole('switch', { name: LABEL })
  await sw.click()
  await layer.getByRole('alert').filter({ hasText: 'The hub could not save it' }).waitFor()
  expect(await sw.getAttribute('aria-checked')).toBe('false')
  expect(f.hub.telemetry.enabled).toBe(false)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Erase what was recorded asks first: Cancel keeps it, Erase removes it from the hub and says so', async () => {
  await f.hub.telemetry.set(false)
  fs.mkdirSync(path.dirname(kept()), { recursive: true })
  fs.writeFileSync(kept(), '{}\n')
  const { p, layer } = await privacy()
  const calls = asked(p)
  const erase = layer.getByRole('button', { name: 'Erase', exact: true })
  expect(await erase.getAttribute('class')).toContain('soft-danger')
  await erase.click()
  const ask = layer.getByRole('alertdialog', { name: 'Erase' })
  expect(await ask.locator('span').first().innerText()).toBe('Erase everything recorded so far? This can’t be undone.')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => ask.count()).toBe(0)
  expect(fs.existsSync(kept())).toBe(true)
  expect(calls).toEqual([])
  await erase.click()
  expect(await ask.getByRole('button', { name: 'Erase', exact: true }).getAttribute('class')).toContain('danger-fill')
  await ask.getByRole('button', { name: 'Erase', exact: true }).click()
  await layer.getByRole('status').filter({ hasText: 'What was recorded is erased.' }).waitFor()
  expect(calls).toEqual(['DELETE /client/telemetry'])
  expect(fs.existsSync(f.hub.telemetry.dir)).toBe(false)
  // The question is gone and the row is back.
  expect(await ask.count()).toBe(0)
  expect(await erase.count()).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('his search finds it under Privacy; someone else, or a hub without it, sees no row and no such search word', async () => {
  const owner = await privacy()
  const found = async (layer: typeof owner.layer) => {
    await layer.getByRole('searchbox', { name: 'Search settings' }).fill('record')
    return layer.locator('.settings-nav-item').allTextContents()
  }
  expect(await found(owner.layer)).toEqual(['Privacy'])
  await owner.p.context().close()
  for (const as of [(s: State) => ({ ...s, hub_owner: false }), (s: State) => ({ ...s, features: (s.features ?? []).filter((x) => x !== 'telemetry') })]) {
    const { p, layer } = await privacy({ as })
    expect(await layer.getByRole('switch', { name: LABEL }).count()).toBe(0)
    expect(await layer.getByRole('button', { name: 'Erase', exact: true }).count()).toBe(0)
    expect(await layer.getByText('How you use the app').count()).toBe(0)
    expect(await found(layer)).toEqual([])
    await p.context().close()
  }
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: the recording switch and its erase question, ${size}, ${theme} theme`, async () => {
      await f.hub.telemetry.set(true)
      const { p, layer } = await privacy({ size, theme })
      const name = size === 'desktop' ? `telemetry-${theme}` : `telemetry-phone-${theme}`
      const erase = layer.getByRole('button', { name: 'Erase', exact: true })
      await erase.scrollIntoViewIfNeeded()
      await expect.poll(() => layer.getByRole('switch', { name: LABEL }).getAttribute('aria-checked')).toBe('true')
      await still(p, name)
      await erase.click()
      await layer.getByRole('alertdialog', { name: 'Erase' }).waitFor()
      await still(p, `${name}-erase`)
      await p.context().close()
      await f.hub.telemetry.set(false)
    }, 90_000)
