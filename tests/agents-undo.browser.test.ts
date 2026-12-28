// Dismiss in Agents hides a row on this device only (the run and its thread are untouched), and as
// Notifications does it offers Undo: a hidden Waiting row may be a question he still owes, so one tap brings it
// back where it was, on a desktop as on touch. Dismissals in a row add up under one Undo. Undo outlives a reload
// as the dismissal does (both kept on the device); after it the row stays back.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NOW = new Date().toISOString()
const sessions = [
  { id: '123456789012345671', title: 'Release notes for 2.4', machine: 'Studio', state: 'waiting', since: NOW, ask: { text: 'Which version name?', messageId: '123456789012345601' } },
  { id: '123456789012345672', title: 'Pick the cover art', machine: 'Studio', state: 'waiting', since: NOW, ask: { text: 'Which cover?', messageId: '123456789012345602' } },
  { id: '123456789012345673', title: 'Fix the flaky gateway test', machine: 'Studio', state: 'busy', since: NOW },
  { id: '123456789012345674', title: 'Move site to static hosting', machine: 'Studio', state: 'failed', since: NOW },
  { id: '123456789012345675', title: 'Tidy the changelog', machine: 'Studio', state: 'done', since: new Date(Date.now() - 2 * 86_400_000).toISOString(), lastMessageId: '123456789012345699' },
]
const open = async (size: { width: number; height: number }, touch: boolean) => {
  const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : undefined)
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 1, waiting: 2, failed: 1 }], sessions } }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (touch && size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
  const button = p.locator('.user-panel > .agents-button')
  await (touch ? button.tap() : button.click())
  return p
}
const titles = (p: Page) => p.locator('.agents-panel :is(.ov-item, .run-row) .ov-title').evaluateAll((all) => all.map((t) => t.firstChild?.textContent?.trim() ?? ''))
const strip = (p: Page) => p.locator('.agents-panel .cm-toast')
const undo = (p: Page) => strip(p).getByRole('button', { name: 'Undo' })

test.skipIf(!behaviour)('a desktop: Dismiss offers Undo, which brings every row dismissed since back', async () => {
  const p = await open({ width: 1440, height: 900 }, false)
  try {
    const panel = p.locator('.agents-panel')
    await panel.getByRole('tab', { name: /^Waiting/ }).click()
    await panel.locator(':is(.ov-item, .run-row)', { hasText: 'Pick the cover art' }).waitFor()
    for (const title of ['Release notes for 2.4', 'Pick the cover art']) {
      const row = panel.locator(':is(.ov-item, .run-row)', { hasText: title })
      await row.hover()
      await row.getByRole('button', { name: 'Dismiss' }).click()
      await row.waitFor({ state: 'detached' })
    }
    await expect.poll(() => strip(p).textContent()).toMatch(/^2 rows dismissed/)
    expect(await strip(p).getAttribute('role')).toBe('status')
    await undo(p).click()
    await expect.poll(() => titles(p)).toEqual(['Release notes for 2.4', 'Pick the cover art'])
    expect(await strip(p).count()).toBe(0)
    await p.reload()
    await p.locator('.agents-button').click()
    await panel.getByRole('tab', { name: /^Waiting/ }).click()
    await expect.poll(() => titles(p)).toEqual(['Release notes for 2.4', 'Pick the cover art'])
    // A run finished before today: Dismiss also reads it; Undo puts its row back.
    await panel.getByRole('tab', { name: /^Today/ }).click()
    const done = panel.locator(':is(.ov-item, .run-row)', { hasText: 'Tidy the changelog' })
    await done.hover()
    await done.getByRole('button', { name: 'Dismiss' }).click()
    await done.waitFor({ state: 'detached' })
    await undo(p).click()
    await done.waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a desktop: Undo stays while the pointer is on it, and goes once it has left', async () => {
  const p = await open({ width: 1440, height: 900 }, false)
  try {
    const panel = p.locator('.agents-panel')
    await panel.getByRole('tab', { name: /^Waiting/ }).click()
    const row = panel.locator(':is(.ov-item, .run-row)', { hasText: 'Pick the cover art' })
    await row.hover()
    await row.getByRole('button', { name: 'Dismiss' }).click()
    await undo(p).hover()
    await p.waitForTimeout(9000)
    expect(await undo(p).count()).toBe(1)
    await p.mouse.move(2, 2)
    await undo(p).waitFor({ state: 'detached', timeout: 10_000 })
    expect(await row.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: Dismiss offers Undo, from the quick button and from the hold menu`, async () => {
    const p = await open(size, true)
    try {
      const panel = p.locator('.agents-panel')
      await panel.getByRole('tab', { name: /^Waiting/ }).tap()
      const row = panel.locator(':is(.ov-item, .run-row)', { hasText: 'Release notes for 2.4' })
      await row.locator('.hold-row-quick > button[data-action="dismiss"]').tap()
      await row.waitFor({ state: 'detached' })
      await expect.poll(() => strip(p).textContent()).toMatch(/^Row dismissed/)
      await undo(p).tap()
      await row.waitFor()
      // A running row has no quick Dismiss: its hold menu's Dismiss offers the same Undo.
      await panel.getByRole('tab', { name: /^Running/ }).tap()
      const run = panel.locator(':is(.ov-item, .run-row)', { hasText: 'Fix the flaky gateway test' })
      await holdRow(run.locator('.hold-row[data-hold]'))
      await p.locator('.sheet-layer .sheet-item', { hasText: 'Dismiss' }).tap()
      await run.waitFor({ state: 'detached' })
      await undo(p).tap()
      await run.waitFor()
    } finally { await p.context().close() }
  }, 90_000)
