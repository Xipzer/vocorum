// A key's monthly limit (KeyLimit.tsx): typed once from the key's own menu, shown beside what was spent as a bar,
// on every device at once; the hub is the real one.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
const key = (id: string, name: string, month?: number) => ({ id: `claude:key:${id}`, provider: 'Claude', kind: 'key', name, hint: 'sk-…4f2a', status: 'ok', active: false, limits: [], threads: [], ...(month !== undefined && { spend: { today: 1.2, month } }) })
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  const bot = await f.hub.store.addBot('desk')
  await f.hub.reload()
  const r = await fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts: [key('shop', 'Shop key', 18.4), key('video', 'Video key', 7.6), key('film', 'Film key', 1284.5), key('new', 'New key')] }) })
  expect(r.status).toBe(200)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const row = (p: Page, name: string) => p.locator('.machines-panel .db-account-row', { hasText: name })
const line = (p: Page, name: string) => row(p, name).locator('.db-account').evaluate((e) => ['num', 'when'].map((c) => e.querySelector(`.db-account-${c}`)?.textContent ?? '').join(' '))
const bar = (p: Page, name: string) => row(p, name).locator('.usage-bar i').evaluateAll((all) => all.map((e) => getComputedStyle(e).getPropertyValue('--part')))
const press = async (p: Page, touch: boolean, sel: ReturnType<Page['locator']>) => (touch ? sel.tap() : sel.click())
async function usage(p: Page, touch: boolean) {
  await f.go(p, touch ? `#/c/${f.demo.kimaki.id}` : NO_CHAT)
  if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
  await press(p, touch, p.locator('.machines-button:visible').first())
  await press(p, touch, p.getByRole('tab', { name: 'Usage' }))
  await row(p, 'Shop key').waitFor()
}
async function ask(p: Page, touch: boolean, name: string) {
  await press(p, touch, row(p, name).getByRole('button'))
  await press(p, touch, p.locator('.sheet-layer .sheet-item', { hasText: 'Monthly limit' }))
  await p.locator('.key-limit input').waitFor()
}
const save = (p: Page, touch: boolean) => press(p, touch, p.locator('.key-limit').getByRole('button', { name: 'Save' }))

for (const [size, touch] of [['desktop', false], ['phone', true]] as const) test.skipIf(!behaviour)(`${size}: a limit is typed, shown beside what was spent on another device too, changed and taken off`, async () => {
  const p = await f.page(size, {}, { ios: touch }), other = await f.page('desktop')
  try {
    await usage(other, false); await usage(p, touch)
    expect(await line(p, 'Shop key')).toBe('$18.40 this month')
    expect(await bar(p, 'Shop key')).toEqual([])
    await ask(p, touch, 'Shop key')
    const ok = p.locator('.key-limit').getByRole('button', { name: 'Save' })
    expect(await p.locator('.key-limit').getByRole('button', { name: 'Remove limit' }).count()).toBe(0)
    for (const wrong of ['', '0', 'ten', '-5', '1.234', '0,500']) { await p.locator('.key-limit input').fill(wrong); expect(await ok.isDisabled(), wrong).toBe(true) }
    await p.locator('.key-limit input').fill('$25')
    await save(p, touch)
    await p.locator('.key-limit').waitFor({ state: 'detached' })
    for (const at of [p, other]) await expect.poll(() => line(at, 'Shop key')).toBe('$18.40 of $25')
    expect(await bar(p, 'Shop key')).toEqual(['0.736'])
    expect(await p.locator('.machines-panel').count()).toBe(1)
    // Near it, past it: that is only shown, the key stays as usable as it was.
    await ask(p, touch, 'Shop key')
    expect(await p.locator('.key-limit input').inputValue()).toBe('25')
    await p.locator('.key-limit input').fill('20'); await p.keyboard.press('Enter')
    await expect.poll(() => row(p, 'Shop key').locator('.db-account.close').count()).toBe(1)
    await ask(p, touch, 'Shop key'); await p.locator('.key-limit input').fill('10.5'); await save(p, touch)
    await expect.poll(() => line(other, 'Shop key')).toBe('$18.40 of $10.50')
    await expect.poll(() => row(p, 'Shop key').locator('.db-account.stopped').count()).toBe(1)
    expect(await p.locator('.db-list-says').first().innerText()).toBe('3 with room')
    await ask(p, touch, 'Shop key')
    await press(p, touch, p.locator('.key-limit').getByRole('button', { name: 'Remove limit' }))
    for (const at of [p, other]) await expect.poll(() => line(at, 'Shop key')).toBe('$18.40 this month')
    await press(p, touch, p.getByRole('button', { name: 'Undo', exact: true }))
    for (const at of [p, other]) await expect.poll(() => line(at, 'Shop key')).toBe('$18.40 of $10.50')
    await ask(p, touch, 'Shop key')
    await press(p, touch, p.locator('.key-limit').getByRole('button', { name: 'Remove limit' }))
    for (const at of [p, other]) await expect.poll(() => line(at, 'Shop key')).toBe('$18.40 this month')
  } finally { await p.context().close(); await other.context().close() }
}, 120_000)

test.skipIf(!behaviour)('the hub refuses it: the amount stays in the field, with the reason', async () => {
  const p = await f.page('desktop')
  try {
    await usage(p, false); await ask(p, false, 'Video key')
    await p.route('**/client/usage/plans/**', (r) => r.fulfill({ status: 500, json: { error: 'no' } }))
    await p.locator('.key-limit input').fill('40'); await save(p, false)
    await p.locator('.key-limit [role=alert]').waitFor()
    expect(await p.locator('.key-limit input').inputValue()).toBe('40')
    await p.unroute('**/client/usage/plans/**')
    await save(p, false); await p.locator('.key-limit').waitFor({ state: 'detached' })
    await expect.poll(() => line(p, 'Video key')).toBe('$7.60 of $40')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a report without the key while the amount is typed: the words stay', async () => {
  const p = await f.page('desktop')
  try {
    await usage(p, false); await ask(p, false, 'Video key')
    await p.locator('.key-limit input').fill('33')
    const all = f.hub.planUsage['reports'], kept = new Map(all)
    for (const [machine, report] of kept) all.set(machine, { ...report, accounts: report.accounts.filter((x) => x.name !== 'Video key') })
    f.hub.events.send('USAGE_PLANS', { at: Date.now() }, { hubOwner: true })
    await row(p, 'Video key').waitFor({ state: 'detached' })
    expect(await p.locator('.key-limit input').inputValue()).toBe('33')
    for (const [machine, report] of kept) all.set(machine, report)
    await save(p, false); await p.locator('.key-limit').waitFor({ state: 'detached' })
    await expect.poll(() => line(p, 'Video key')).toBe('$7.60 of $33')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!stills)('stills', async () => {
  for (const [name, month] of [['shop', 25], ['video', 9], ['film', 1200], ['new', 50]] as const) await f.hub.planUsage['setKeyLimit']({ id: `claude:key:${name}`, kind: 'key', provider: 'Claude' } as never, month, 'test')
  for (const [size, touch] of [['desktop', false], ['phone', true], [{ width: 320, height: 640 }, true]] as const) {
    const label = typeof size === 'string' ? size : 'narrow'
    const p = await f.page(size, {}, { ios: touch, touch })
    await usage(p, touch); await p.waitForTimeout(500); await still(p, `key-limit-${label}-list`)
    await press(p, touch, row(p, 'Shop key').getByRole('button')); await p.waitForTimeout(500); await still(p, `key-limit-${label}-menu`)
    await press(p, touch, p.locator('.sheet-layer .sheet-item', { hasText: 'Monthly limit' })); await p.locator('.key-limit input').waitFor(); await p.waitForTimeout(500); await still(p, `key-limit-${label}-ask`)
    if (!touch) { await p.keyboard.press('Escape'); await p.locator('.key-limit').waitFor({ state: 'detached' }); await p.getByRole('button', { name: 'Usage page' }).click(); await p.locator('.pl-account').first().waitFor(); await p.waitForTimeout(800); await still(p, `key-limit-${label}-page`) }
    await p.context().close()
  }
}, 120_000)
