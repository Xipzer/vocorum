// Machines > Usage on an iPhone, answering "how do you change the active account?". The
// lines at the top are the control: each machine, per provider, the one login or key in use; a tap lists what
// else that machine has for the provider, the one in use ticked, each with its room, and a pick makes it the one
// there. A card says where it is active, and has a More button a finger can see. What cannot be used now goes
// below what can, and when the one in use runs out a usable one saved there is offered.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { hold, seedUsage, usageAccounts, type Seeded } from './usage-fixture.ts'
import { shownText, shownTexts } from './helpers.ts'

let f: Fold, seeded: Seeded
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  seeded = await seedUsage(f)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The machines answer as Hub's contract says; the hub's own path to them is plan-account.test.ts's.
async function machinesAnswer(p: Page) {
  const asked: Array<{ path: string; body: unknown }> = []
  await p.route('**/client/usage/plans/**', async (r) => {
    const body = r.request().postDataJSON() as { machines: string[] }
    asked.push({ path: decodeURIComponent(new URL(r.request().url()).pathname), body })
    await r.fulfill({ json: { results: body.machines.map((machine) => ({ machine, ok: true })) } })
  })
  return asked
}

async function usage(p: Page) {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .menu').first().tap()
  await p.locator('.user-panel > .machines-button').tap()
  await p.getByRole('tab', { name: 'Usage' }).tap()
  await p.locator('.machines-panel .db-acct').first().waitFor()
}

const panel = (p: Page) => p.locator('.machines-panel')
const row = (p: Page, machine: string) => panel(p).locator('.db-using-row', { has: p.locator('.db-using-machine', { hasText: machine }) })
const items = (p: Page) => p.locator('.sheet-layer [role=menuitemradio]').evaluateAll((els) => els.map((el) => ({
  name: el.querySelector('.sheet-item-text')?.firstChild?.textContent?.trim() ?? '',
  checked: el.getAttribute('aria-checked') === 'true',
  sub: el.querySelector('.sheet-sub-label')?.textContent?.trim() ?? '',
})))

test.skipIf(!ready)('phone: each machine\'s login in use is a control; a pick makes another one active there', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await machinesAnswer(p)
    await usage(p)
    // Per machine, per provider, the one in use, each a button that says what it changes.
    const chips = (machine: string) => row(p, machine).locator('button.db-using-acct').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
    expect(await chips('alpha')).toEqual(['Anthropic on alpha: blake@example.test'])
    expect(await chips('beta')).toEqual(['Anthropic on beta: avery@example.test', 'OpenAI on beta: casey@example.test'])
    // Tidy at 390: each machine on one line, each chip a finger's 44 apart from the next row's.
    for (const m of ['alpha', 'beta', 'gamma']) {
      const tops = await row(p, m).locator('button.db-using-acct').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))
      expect(Math.max(...tops) - Math.min(...tops), m).toBe(0)
    }
    const pitch = await panel(p).locator('.db-using-row').evaluateAll((els) => els.slice(1).map((el, i) => Math.round(el.getBoundingClientRect().top - els[i]!.getBoundingClientRect().top)))
    expect(Math.min(...pitch)).toBeGreaterThanOrEqual(44)

    // Beta's Anthropic: what it has, usable first, the one in use ticked, each with its room.
    await row(p, 'beta').getByRole('button', { name: 'Anthropic on beta: avery@example.test' }).tap()
    await p.locator('.sheet-layer', { hasText: 'Anthropic on beta' }).waitFor()
    const list = await items(p)
    expect(list.map((i) => [i.name, i.checked])).toEqual([['avery@example.test', true], ['blake@example.test', false], ['Anthropic', false], ['Anthropic 5', false]])
    expect(list[0]!.sub).toContain('Weekly limit 54%')
    expect(list[3]!.sub).toContain('Out of credit')
    await p.locator('.sheet-layer [role=menuitemradio]', { hasText: 'blake@example.test' }).tap()
    await expect.poll(() => asked).toEqual([{ path: '/client/usage/plans/claude:blake/activate', body: { machines: ['beta'] } }])
    await row(p, 'beta').locator('xpath=following-sibling::*[1]').getByRole('status').filter({ hasText: 'blake@example.test is now active on beta' }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

// A hold on a card: blake's Claude login is saved on alpha and beta and active on alpha
// only (beta runs avery for Claude). Its card read "in use" and its hold menu had only Sign out, as Make
// active was hidden while any machine used it. Active is per machine: the card says where, and the menu
// offers it for beta.
test.skipIf(!ready)('phone: a login active on one machine and saved on another offers Make active on the other', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await machinesAnswer(p)
    await usage(p)
    const card = panel(p).locator('.db-acct', { has: p.locator('.db-acct-kind', { hasText: 'Claude Ultra login' }) }).filter({ hasText: 'blake@example.test' })
    await hold(p, card.locator('.db-acct-kind'))
    await p.locator('.sheet-layer .sheet-item').first().waitFor()
    const items = await p.locator('.sheet-layer .sheet-item').allInnerTexts()
    expect(items.map((t) => t.split('\n')[0]!.trim())).toEqual(['Make active on beta', 'Sign out'])
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on beta' }).tap()
    await expect.poll(() => asked).toEqual([{ path: '/client/usage/plans/claude:blake/activate', body: { machines: ['beta'] } }])
    await card.getByRole('status').filter({ hasText: 'blake@example.test is now active on beta' }).waitFor()
    expect(await shownText(card.locator('.db-acct-where'))).toBe('Active on alpha · also saved on beta')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('phone: cards say where each is active, show More, and put what cannot be used below', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await usage(p)
    const cards = panel(p).locator('.db-acct')
    expect(await shownTexts(cards.locator('.db-acct-name'))).toEqual(['blake@example.test', 'blake@example.test', 'avery@example.test', 'Anthropic', 'casey@example.test', 'Anthropic 5'])
    expect(await panel(p).innerText()).not.toContain('in use')
    const where = await shownTexts(cards.locator('.db-acct-where'))
    expect(where).toEqual(['Active on gamma', 'Active on alpha · also saved on beta', 'Active on beta, gamma', 'Saved on beta, not active', 'Active on beta', 'Saved on beta, not active'])
    // A finger sees More on every card; the head is one line.
    for (const card of await cards.all()) {
      expect(await card.getByRole('button', { name: /^More for / }).isVisible()).toBe(true)
      expect(await card.locator('.db-acct-head').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(24)
    }
    // More opens the same menu as a hold.
    await cards.nth(1).getByRole('button', { name: /^More for / }).tap()
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on beta' }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('phone: when the one in use runs out, a usable one saved there is offered in one tap', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await machinesAnswer(p)
    await usage(p)
    // Beta's ChatGPT is at its limit with nothing else saved there for it: nothing to offer.
    expect(await panel(p).locator('.db-switch').count()).toBe(0)
    const now = Date.now()
    const beta = usageAccounts(now).beta.map((a) => (a.id === 'claude:avery' ? { ...a, status: 'limited', until: now + 50 * 3_600_000 } : a))
    expect((await seeded.report('beta', beta)).status).toBe(200)
    const offer = panel(p).getByRole('button', { name: 'Switch beta to blake@example.test' })
    await offer.waitFor()
    expect(await panel(p).locator('.db-switch').count()).toBe(1)
    await offer.tap()
    await expect.poll(() => asked).toEqual([{ path: '/client/usage/plans/claude:blake/activate', body: { machines: ['beta'] } }])
  } finally {
    await seeded.report('beta', usageAccounts(Date.now()).beta)
    await p.context().close()
  }
}, 90_000)

// A key is paid by use: it is never the one-tap suggestion, and wherever one is picked (a machine's list, a
// card's Make active) it says so and asks first, naming the machine.
test.skipIf(!ready)('phone: an API key is never suggested, says it is pay per use, and asks before it is made active', async () => {
  const now = Date.now()
  // Beta's Claude login is at its limit and no other login is saved there: only keys are left for it.
  const beta = usageAccounts(now).beta.filter((a) => a.id !== 'claude:blake').map((a) => (a.id === 'claude:avery' ? { ...a, status: 'limited', until: now + 50 * 3_600_000 } : a))
  expect((await seeded.report('beta', beta)).status).toBe(200)
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await machinesAnswer(p)
    await usage(p)
    await row(p, 'beta').getByRole('button', { name: 'Anthropic on beta: avery@example.test' }).waitFor()
    expect(await shownTexts(panel(p).locator('.db-switch'))).toEqual([])

    // The machine's list: each key says what it is; picking one asks first.
    await row(p, 'beta').getByRole('button', { name: 'Anthropic on beta: avery@example.test' }).tap()
    await p.locator('.sheet-layer', { hasText: 'Anthropic on beta' }).waitFor()
    const list = await items(p)
    expect(list.map((i) => [i.name, i.sub.startsWith('API key, pay per use')])).toEqual([['Anthropic', true], ['avery@example.test', false], ['Anthropic 5', true]])
    await p.locator('.sheet-layer [role=menuitemradio]', { hasText: /^Anthropic(?! 5)/ }).tap()
    const question = p.locator('.sheet-layer', { hasText: 'Use Anthropic on beta?' })
    await question.waitFor()
    expect(await question.innerText()).toContain('API key, pay per use')
    expect(asked).toEqual([])
    await question.locator('.sheet-item', { hasText: 'Use this API key on beta' }).tap()
    // Only this question says the person confirmed a key billed by use; the hub makes none active without it.
    await expect.poll(() => asked).toEqual([{ path: '/client/usage/plans/anthropic:key:rqaa/activate', body: { machines: ['beta'], confirmed_paid: true } }])

    // The key's own card: Make active says what it is and asks the same.
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    const card = panel(p).locator('.db-acct', { has: p.locator('.db-acct-kind', { hasText: '...RQAA' }) })
    await card.getByRole('button', { name: /^More for / }).tap()
    const make = p.locator('.sheet-layer .sheet-item', { hasText: 'Make active' })
    await make.waitFor()
    expect(await make.innerText()).toContain('API key, pay per use')
    await make.tap()
    await p.locator('.sheet-layer', { hasText: 'Use Anthropic on beta?' }).waitFor()
    expect(asked.length).toBe(1)
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Use this API key on beta' }).tap()
    await expect.poll(() => asked.length).toBe(2)
    expect(asked[1]).toEqual({ path: '/client/usage/plans/anthropic:key:rqaa/activate', body: { machines: ['beta'], confirmed_paid: true } })
  } finally {
    await seeded.report('beta', usageAccounts(Date.now()).beta)
    await p.context().close()
  }
}, 90_000)

// The question that spends money never opens with the keyboard on its paying action: a second Enter, or a
// held one, does nothing. The action takes only a press that began on it.
test.skipIf(!ready)('desktop keyboard: Enter twice, or held, never makes an API key active', async () => {
  const now = Date.now()
  const beta = usageAccounts(now).beta.filter((a) => a.id !== 'claude:blake').map((a) => (a.id === 'claude:avery' ? { ...a, status: 'limited', until: now + 50 * 3_600_000 } : a))
  expect((await seeded.report('beta', beta)).status).toBe(200)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const asked = await machinesAnswer(p)
    await f.go(p, '#/overview')
    await p.locator('.machines-button').first().click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    const chip = row(p, 'beta').getByRole('button', { name: 'Anthropic on beta: avery@example.test' })
    await chip.waitFor()
    await chip.focus()
    await p.keyboard.press('Enter')
    // The list opens on its first choice, the usable key; Enter on it asks.
    await expect.poll(() => p.evaluate(() => document.activeElement?.querySelector('.sheet-item-text')?.firstChild?.textContent)).toBe('Anthropic')
    await p.keyboard.press('Enter')
    const question = p.locator('.sheet-layer', { hasText: 'Use Anthropic on beta?' })
    await question.waitFor()
    const pay = question.locator('.sheet-item', { hasText: 'Use this API key on beta' })
    await pay.waitFor()
    const onPay = () => pay.evaluate((el) => el === document.activeElement)
    await p.waitForTimeout(300)
    expect(await onPay()).toBe(false)
    // A second Enter, then a held one.
    await p.keyboard.press('Enter')
    await p.keyboard.down('Enter')
    await p.keyboard.down('Enter')
    await p.keyboard.down('Enter')
    await p.waitForTimeout(300)
    expect(asked).toEqual([])
    await question.waitFor()
    // Still held, the keyboard moves to the action: the held key's repeats are not a press on it.
    await p.keyboard.press('ArrowDown')
    expect(await onPay()).toBe(true)
    await p.keyboard.down('Enter')
    await p.keyboard.down('Enter')
    await p.waitForTimeout(300)
    expect(asked).toEqual([])
    await p.keyboard.up('Enter')
    await p.waitForTimeout(100)
    expect(asked).toEqual([])
    // A press that begins on it is the answer.
    await p.keyboard.press('Enter')
    await expect.poll(() => asked.map((a) => a.path)).toEqual(['/client/usage/plans/anthropic:key:rqaa/activate'])
  } finally {
    await seeded.report('beta', usageAccounts(Date.now()).beta)
    await p.context().close()
  }
}, 90_000)
