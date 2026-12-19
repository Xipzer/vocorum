// The question before an API key is made active (account-actions.ts activate), on an iPad with a keyboard
// attached. A touch sheet shows no X: a finger leaves by the dim or a pull, a keyboard by Escape. Opened from
// the keyboard, the question starts on its own card, never on the action that spends money (Sheet.tsx
// `costly`), so the Enter that opened it, pressed again or held, sends nothing.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { seedUsage, usageAccounts, type Seeded } from './usage-fixture.ts'

let f: Fold, seeded: Seeded
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  seeded = await seedUsage(f)
  // Beta's Claude login is at its limit and no other login is saved there: only keys are left for it.
  const now = Date.now()
  const beta = usageAccounts(now).beta.filter((a) => a.id !== 'claude:blake').map((a) => (a.id === 'claude:avery' ? { ...a, status: 'limited', until: now + 50 * 3_600_000 } : a))
  expect((await seeded.report('beta', beta)).status).toBe(200)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The machines answer as the hub's contract says; what was asked of them is kept.
async function machinesAnswer(p: Page) {
  const asked: string[] = []
  await p.route('**/client/usage/plans/**', async (r) => {
    const body = r.request().postDataJSON() as { machines: string[] }
    asked.push(`${r.request().method()} ${decodeURIComponent(new URL(r.request().url()).pathname)} ${body.machines.join(',')}`)
    await r.fulfill({ json: { results: body.machines.map((machine) => ({ machine, ok: true })) } })
  })
  return asked
}

// Where the keyboard is: on a sheet's own card, or on one of its items (by its words).
const focus = (p: Page) => p.evaluate(() => {
  const at = document.activeElement
  return { card: Boolean(at?.classList.contains('sheet')), item: at?.classList.contains('sheet-item') ? (at.querySelector('.sheet-item-text')?.firstChild?.textContent ?? '') : null }
})

test.skipIf(!ready)('an iPad with a keyboard: the key question opens on its card, and a second or held Enter sends nothing', async () => {
  const p = await f.page({ width: 1024, height: 1366 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await machinesAnswer(p)
    await f.go(p, '#/overview')
    await p.locator('.machines-button').first().click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    const chip = p.locator('.machines-panel .db-using-row', { has: p.locator('.db-using-machine', { hasText: 'beta' }) }).getByRole('button', { name: 'Anthropic on beta: avery@example.test' })
    await chip.waitFor()
    // The keyboard opens beta's list: it starts on its first choice, the usable key.
    await chip.focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => focus(p)).toEqual({ card: false, item: 'Anthropic' })
    // Enter on the key asks first. The question's card has the keyboard, not "Use this API key on beta".
    await p.keyboard.press('Enter')
    const question = p.locator('.sheet-layer', { hasText: 'Use Anthropic on beta?' })
    await question.waitFor()
    await question.locator('.sheet-item', { hasText: 'Use this API key on beta' }).waitFor()
    await expect.poll(() => focus(p)).toEqual({ card: true, item: null })
    // Enter again, then held: nothing is sent, and the question is still there.
    await p.keyboard.press('Enter')
    await p.keyboard.down('Enter')
    await p.keyboard.down('Enter')
    await p.keyboard.down('Enter')
    await p.waitForTimeout(300)
    await p.keyboard.up('Enter')
    expect(asked).toEqual([])
    await question.waitFor()
    expect(await focus(p)).toEqual({ card: true, item: null })
    // Moved onto the action and pressed there, it is the answer.
    await p.keyboard.press('ArrowDown')
    expect(await focus(p)).toEqual({ card: false, item: 'Use this API key on beta' })
    await p.keyboard.press('Enter')
    await expect.poll(() => asked).toEqual(['POST /client/usage/plans/anthropic:key:rqaa/activate beta'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('an iPad with a keyboard: Escape leaves the key question, and nothing is sent', async () => {
  const p = await f.page({ width: 1024, height: 1366 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await machinesAnswer(p)
    await f.go(p, '#/overview')
    await p.locator('.machines-button').first().click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    const chip = p.locator('.machines-panel .db-using-row', { has: p.locator('.db-using-machine', { hasText: 'beta' }) }).getByRole('button', { name: 'Anthropic on beta: avery@example.test' })
    await chip.waitFor()
    await chip.focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => focus(p)).toEqual({ card: false, item: 'Anthropic' })
    await p.keyboard.press('Enter')
    const question = p.locator('.sheet-layer', { hasText: 'Use Anthropic on beta?' })
    await question.waitFor()
    await expect.poll(() => focus(p)).toEqual({ card: true, item: null })
    await p.keyboard.press('Escape')
    await question.waitFor({ state: 'detached' })
    expect(asked).toEqual([])
    // The Machines panel is still open under it.
    expect(await p.locator('.machines-panel').isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 90_000)
