// Machines > Usage by machine (B of upgrade-21dec/usage), on an iPhone: each machine by its picture with
// a line for each login or key it runs on, then what is saved and not in use. A tap on a machine's line lists what else
// that machine has for the provider, the one in use ticked, each with its room, and a pick makes it the one there. When
// the one in use runs out a usable one saved there is offered.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openDashboardTab } from './dashboard-tab.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { hold, seedUsage, usageAccounts, type Seeded } from './usage-fixture.ts'
import { shownTexts, NO_CHAT } from './helpers.ts'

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
  // Not the outline of them, which has the same shape.
  await p.locator('.machines-panel button.db-account').first().waitFor()
}

const panel = (p: Page) => p.locator('.machines-panel')
const on = (p: Page, machine: string) => panel(p).locator(`.db-runs[aria-label="${machine}"]`)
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
    const chips = (machine: string) => on(p, machine).locator('button.db-account').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
    expect(await chips('Alpha')).toEqual(['Anthropic on Alpha: blake@example.test'])
    expect(await chips('Beta')).toEqual(['Anthropic on Beta: avery@example.test', 'OpenAI on Beta: casey@example.test'])
    // Every line has the height of two: the login, and its plan under it.
    const lines = await panel(p).locator('.db-account').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))
    expect(lines).toEqual(lines.map(() => 52))

    // Beta's Anthropic: what it has, usable first, the one in use ticked, each with its room.
    await on(p, 'Beta').getByRole('button', { name: 'Anthropic on Beta: avery@example.test' }).tap()
    await p.locator('.sheet-layer', { hasText: 'Anthropic on Beta' }).waitFor()
    const list = await items(p)
    expect(list.map((i) => [i.name, i.checked])).toEqual([['avery@example.test', true], ['blake@example.test', false], ['Anthropic', false], ['Anthropic 5', false]])
    expect(list[0]!.sub).toMatch(/^Ultra54% · /)
    expect(list[3]!.sub).toContain('Out of credit')
    await p.locator('.sheet-layer [role=menuitemradio]', { hasText: 'blake@example.test' }).tap()
    await expect.poll(() => asked).toEqual([{ path: '/client/usage/plans/claude:blake/activate', body: { machines: ['beta'] } }])
    await on(p, 'Beta').getByRole('status').filter({ hasText: 'blake@example.test is now active on Beta' }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

// blake's Claude login is saved on alpha and beta and in use on alpha only (beta runs avery for Claude): the menu of
// its line offers it for beta, and says what the line leaves out.
test.skipIf(!ready)('phone: a login in use on one machine and saved on another offers Make active on the other', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked = await machinesAnswer(p)
    await usage(p)
    await hold(p, on(p, 'Alpha').locator('.db-account-name'))
    await p.locator('.sheet-layer .sheet-item').first().waitFor()
    const all = await p.locator('.sheet-layer .sheet-item').allInnerTexts()
    expect(all.map((t) => t.trim().split('\n')[0]!.trim())).toEqual(['blake@example.test', 'Make Active on Beta', 'Sign Out'])
    expect((await p.locator('.sheet-layer .sheet-item .sheet-sub-label').first().innerText()).trim()).toBe('Ultra\n0% · 6d 1h')
    await p.locator('.sheet-layer .sheet-item', { hasText: 'Make active on Beta' }).tap()
    await expect.poll(() => asked).toEqual([{ path: '/client/usage/plans/claude:blake/activate', body: { machines: ['beta'] } }])
    const before = await panel(p).locator('.db-accounts').evaluate((el) => el.scrollHeight)
    await on(p, 'Alpha').getByRole('status').filter({ hasText: 'blake@example.test is now active on Beta' }).waitFor()
    // The answer stands in the line's place: nothing under it moves.
    expect(await panel(p).locator('.db-accounts').evaluate((el) => el.scrollHeight)).toBe(before)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('phone: each machine with what it runs on, then what is not in use, one line each', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await usage(p)
    const words = (within: Locator) => within.locator('.db-account').evaluateAll((els) => els.map((el) => ['.db-account-name', '.db-account-num', '.db-account-when'].map((part) => {
      const at = el.querySelector<HTMLElement>(part)
      return at?.innerText.trim() ?? ''
    }).join(' | ')))
    expect(await words(on(p, 'Alpha'))).toEqual(['blake | 0% | 6d 1h'])
    expect(await words(on(p, 'Beta'))).toEqual(['avery | 54% | 6d 1h', expect.stringMatching(/^casey \| 100% \| \w{3} \d\d:\d\d$/)])
    expect(await words(on(p, 'Gamma'))).toEqual(['avery | 54% | 6d 1h', 'blake | 0% | Unused'])
    expect(await words(panel(p).locator('.db-spare'))).toEqual(['Anthropic | $0.00 | this month', 'Anthropic 5 | $225.77 | Out of credit'])
    // A tap on a machine's picture says which it is.
    await on(p, 'Beta').locator('> .db-face').tap()
    await p.locator('.tip', { hasText: /^Beta$/i }).waitFor()
    // What is not in use has its computers beside it, one or several, and says them in words to a screen reader.
    const spare = panel(p).locator('.db-spare .db-account'), faces = () => spare.evaluateAll((all) => all.map((el) => [...el.querySelectorAll<HTMLElement>('.db-faces > *')].filter((x) => x.checkVisibility()).map((x) => x.getAttribute('aria-label') ?? x.textContent).join(' ')))
    expect(await faces()).toEqual(['Beta', 'Beta'])
    await seeded.report('gamma', [...usageAccounts(Date.now()).gamma, usageAccounts(Date.now()).beta.at(-1)])
    await expect.poll(faces).toEqual(['Beta Gamma', 'Beta'])
    expect(await spare.first().getAttribute('aria-description')).toMatch(/^Saved on Beta, Gamma · /)
    // The way to the page is a row as they are: the whole width, a finger high.
    const ways = await panel(p).evaluate((el) => ['.db-spare', '.db-usage'].map((s) => el.querySelector(s)!.getBoundingClientRect()).map((r) => [Math.round(r.left), Math.round(r.right), Math.round(r.height)]))
    expect([ways[1]![0]! - ways[0]![0]!, ways[0]![1]! - ways[1]![1]!].every((d) => d >= 0 && d <= 1) && ways[1]![2]! >= 44).toBe(true)
    // Nothing is cut, and no words of where it is saved.
    expect(await panel(p).locator('.db-account :is(.db-account-name, .db-account-num, .db-account-when)').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent))).toEqual([])
    expect(await panel(p).innerText()).not.toMatch(/Active on|saved on|Saved on/)
  } finally {
    await seeded.report('gamma', usageAccounts(Date.now()).gamma)
    await p.context().close()
  }
}, 90_000)

test.skipIf(!ready)('however many computers a login is saved on, its line keeps its height and its columns: two circles on a phone, five on a computer', async () => {
  const names = ['Attic', 'Barn', 'Cellar', 'Den', 'Eaves', 'Foyer', 'Garage']
  const saved = names.map((_, i) => ({ ...usageAccounts(Date.now()).beta[3]!, id: `many:${i}`, account: `many${i}@example.test`, active: false, active_on: [], threads: [], machines: names.slice(0, i + 1) }))
  for (const [size, most] of [['phone', 2], ['desktop', 5]] as const) {
    const p = await f.page(size, {}, { ios: size === 'phone' })
    try {
      await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: saved } }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await openDashboardTab(p, 'Usage', size === 'phone')
      await panel(p).locator('.db-spare .db-account').nth(names.length - 1).waitFor()
      const lines = await panel(p).locator('.db-spare .db-account').evaluateAll((all) => all.map((el) => {
        const of = (s: string) => el.querySelector(s)!.getBoundingClientRect(), shown = [...el.querySelectorAll<HTMLElement>('.db-faces > *')].filter((x) => x.checkVisibility())
        return { n: Number(/many(\d)/.exec(el.textContent!)![1]) + 1, circles: shown.length, last: shown.at(-1)!.textContent!.trim(), high: el.getBoundingClientRect().height, bar: Math.round(of('.db-account-track').left), clear: of('.db-account-track').left - shown.at(-1)!.getBoundingClientRect().right, name: of('.db-account-name').right <= shown[0]!.getBoundingClientRect().left || of('.db-account-name').bottom <= shown[0]!.getBoundingClientRect().top }
      }))
      expect(lines.length).toBe(names.length)
      for (const line of lines) {
        const fits = line.n <= most
        expect([size, line.n, line.circles, line.high, line.name, line.clear > 0]).toEqual([size, line.n, Math.min(line.n, most), size === 'phone' ? 52 : 44, true, true])
        if (!fits) expect(line.last).toBe(`+${line.n - most + 1}`)
      }
      expect(new Set(lines.map((l) => l.bar)).size).toBe(1)
    } finally { await p.context().close() }
  }
}, 90_000)

test.skipIf(!ready)('a name is whole while its circles can give way: from five to two and a number, and on a phone its last word is whole', async () => {
  const now = Date.now(), all = ['Attic', 'Barn', 'Cellar', 'Den', 'Eaves', 'Foyer', 'Garage']
  const long = { ...usageAccounts(now).beta[3]!, id: 'long:1', account: 'harbour.workshop@example.test', name: 'Team', active: false, active_on: [], threads: [], machines: all, ends: [{ machine: 'attic', at: now + 86_400_000 }] }
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size === 'phone' ? { width: 440, height: 956 } : size, {}, { touch: size === 'phone', ios: size === 'phone' })
    try {
      await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [long, { ...long, id: 'long:2', account: 'sam@example.test', ends: undefined }] } }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await openDashboardTab(p, 'Usage', size === 'phone')
      const lines = panel(p).locator('.db-spare .db-account')
      await lines.nth(1).waitFor()
      expect(await lines.locator(':scope > :is(.db-account-name, .db-account-when)').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent))).toEqual([])
      const circles = (words: string) => lines.filter({ hasText: words }).locator('.db-faces > *').evaluateAll((els) => els.filter((el) => el.checkVisibility()).map((el) => el.textContent!.trim()))
      expect([(await circles('harbour')).length, (await circles('harbour')).at(-1), (await circles('sam')).length]).toEqual(size === 'phone' ? [2, '+6', 2] : [3, '+5', 5])
    } finally { await p.context().close() }
  }
}, 90_000)

test.skipIf(!ready)('the time a login is back stands whole, and the word before it where there is room', async () => {
  const back = new Date(Date.now() + 3 * 86_400_000).setHours(23, 0, 0, 0)
  const full = { ...usageAccounts(Date.now()).beta[3]!, id: 'full:1', account: 'sam@example.test', name: 'Team', active: false, active_on: [], threads: [], machines: ['Attic', 'Barn'], status: 'limited', until: back }
  for (const [size, clock, word] of [['desktop', '12', false], ['iPad', '12', false], ['desktop', '24', true], ['phone', '12', false]] as const) {
    const touch = size !== 'desktop'
    const p = await f.page(size === 'phone' ? { width: 440, height: 956 } : size === 'iPad' ? { width: 834, height: 1194 } : size, { timeFormat: clock }, { touch, ios: touch })
    try {
      await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [full] } }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await openDashboardTab(p, 'Usage', size === 'phone')
      const seen = await panel(p).locator('.db-spare .db-account-when').evaluate((el) => {
        const box = el.getBoundingClientRect(), inside = (node: Node) => { const at = document.createRange(); at.selectNodeContents(node); const r = at.getBoundingClientRect(); return r.width > 0 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1 }
        return { time: el.lastChild!.textContent, whole: inside(el.lastChild!), word: inside(el.firstChild!) }
      })
      expect([size, clock, seen]).toEqual([size, clock, { time: expect.stringMatching(clock === '12' ? /^\w{3} 11:00 PM$/ : /^\w{3} 23:00$/), whole: true, word }])
    } finally { await p.context().close() }
  }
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
    const offer = panel(p).getByRole('button', { name: 'Switch Beta to blake@example.test' })
    await offer.waitFor()
    expect(await panel(p).locator('.db-switch').count()).toBe(1)
    // On the narrowest phone the address ends in dots: the button stays in its card, as tall as every other.
    const fits = () => offer.evaluate((el) => { const b = el.getBoundingClientRect(), words = el.querySelector('.button-words')!; return [Math.round(el.closest('.db-card')!.getBoundingClientRect().right - b.right) >= 12, words.scrollWidth <= words.clientWidth, b.height] })
    expect(await fits()).toEqual([true, true, 32])
    await p.setViewportSize({ width: 300, height: 844 })
    await expect.poll(fits).toEqual([true, false, 32])
    await p.setViewportSize({ width: 390, height: 844 })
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
    await on(p, 'Beta').getByRole('button', { name: 'Anthropic on Beta: avery@example.test' }).waitFor()
    expect(await shownTexts(panel(p).locator('.db-switch'))).toEqual([])

    // The machine's list: each key says what it is; picking one asks first.
    await on(p, 'Beta').getByRole('button', { name: 'Anthropic on Beta: avery@example.test' }).tap()
    await p.locator('.sheet-layer', { hasText: 'Anthropic on Beta' }).waitFor()
    const list = await items(p)
    expect(list.map((i) => i.name)).toEqual(['Anthropic', 'avery@example.test', 'Anthropic 5'])
    await p.locator('.sheet-layer [role=menuitemradio]', { hasText: /^Anthropic(?! 5)/ }).tap()
    const question = p.locator('.sheet-layer', { hasText: 'Use Anthropic on Beta?' })
    await question.waitFor()
    expect(await question.innerText()).toContain('API key, pay per use')
    expect(asked).toEqual([])
    await question.locator('.sheet-answer', { hasText: 'Use this API key on Beta' }).tap()
    // Only this question says the person confirmed a key billed by use; the hub makes none active without it.
    await expect.poll(() => asked).toEqual([{ path: '/client/usage/plans/anthropic:key:rqaa/activate', body: { machines: ['beta'], confirmed_paid: true } }])

    // The key's own line: Make active says what it is and asks the same.
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    await panel(p).locator('.db-spare .db-account', { has: p.locator('.db-account-name', { hasText: /^Anthropic$/ }) }).tap()
    const make = p.locator('.sheet-layer .sheet-item', { hasText: 'Make active' })
    await make.waitFor()
    expect(await make.innerText()).toContain('API key, pay per use')
    await make.tap()
    await p.locator('.sheet-layer', { hasText: 'Use Anthropic on Beta?' }).waitFor()
    expect(asked.length).toBe(1)
    await p.locator('.sheet-layer .sheet-answer', { hasText: 'Use this API key on Beta' }).tap()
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
    await f.go(p, NO_CHAT)
    await p.locator('.machines-button').first().click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    const chip = on(p, 'Beta').getByRole('button', { name: 'Anthropic on Beta: avery@example.test' })
    await chip.waitFor()
    await chip.focus()
    await p.keyboard.press('Enter')
    // The list opens on its first choice, the usable key; Enter on it asks.
    await expect.poll(() => p.evaluate(() => document.activeElement?.querySelector('.sheet-item-text')?.firstChild?.textContent)).toBe('Anthropic')
    await p.keyboard.press('Enter')
    const question = p.locator('.sheet-layer', { hasText: 'Use Anthropic on Beta?' })
    await question.waitFor()
    const pay = question.locator('.sheet-item', { hasText: 'Use this API key on Beta' })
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
