// The pages of the app as somebody has them who began a minute ago: one computer, one channel, no category, no plan,
// nobody else. What stands there is true for that person, and does something.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const serverMenu = async (p: Page) => {
  await p.locator('.side-title').click()
  await p.locator('.sheet-item').first().waitFor()
  return (await p.locator('.sheet-item').allInnerTexts()).map((t) => t.split('\n')[0]!.trim())
}

test.skipIf(!behaviour)('the server menu offers to collapse categories only where there is one', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  expect(await serverMenu(p)).toContain('Collapse All Categories')
  await rewriteState(p, (s) => ({ ...s, channels: s.channels.filter((c) => c.type !== 4).map((c) => ({ ...c, parent_id: null })) }))
  await p.reload()
  await f.go(p, `#/c/${f.demo.website.id}`)
  const menu = await serverMenu(p)
  expect(menu).toContain('Hide Muted Channels')
  expect(menu).not.toContain('Collapse All Categories')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Roles tells the owner what a role is, not that a rank limits them', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  await serverMenu(p)
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
  await p.locator('.settings-nav-item').filter({ hasText: /^Roles$/ }).click()
  await p.getByRole('button', { name: 'Create role' }).waitFor()
  const page = await p.locator('.settings-content').innerText()
  expect(page).toContain('A role decides what the people who have it may do.')
  expect(page).not.toContain('below your own highest role')
  await still(p, 'roles')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a channel\'s permissions name the agent as the chat does, and do not offer the owner', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-header button[aria-label="More"]').first().click()
  await p.locator('.sheet-item', { hasText: 'Edit Channel' }).click()
  await p.locator('.settings-nav-item').filter({ hasText: /^Permissions$/ }).click()
  const add = p.getByRole('combobox', { name: 'Add a role or member' })
  await add.waitFor()
  const owner = await p.evaluate(async () => (await (await fetch('/client/state')).json()).me.id as string)
  expect(await add.locator(`option[value="1:${owner}"]`).count()).toBe(0)
  const said = await add.locator('option').allInnerTexts()
  expect(said).toEqual(['Add a role or member…', 'Workstation'])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('without a plan it is said what answers until then', async () => {
  const p = await f.page('desktop')
  // Its machine has reported, and has none.
  await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [] } }))
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: /^Machines\b/ }).click()
  await p.locator('.machines-panel').getByRole('tab', { name: 'Usage' }).click()
  await p.getByText('No AI plan connected').waitFor()
  await p.getByText('Until then your agents use a free model, which soon reaches its limit.').waitFor()
  await still(p, 'no-plan')
  await p.context().close()
}, 60_000)
