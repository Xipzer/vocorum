// A login's own limit on the pages (KeyLimit.tsx UsageLimit, Accounts.tsx, usage/plans-view.tsx): set from the login's
// own menu for every machine or one, marked on its bar, a quiet state once reached, and what an answer says that moved on.
// The hub is the real one, the bots are stand-ins.
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

const H = 3_600_000, bots: Array<{ client: Client; report: (accounts: unknown[]) => Promise<void> }> = []
let f: Fold
const login = (who: string, used: number, active: boolean) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.com`, status: 'ok', active, threads: [], read_at: Date.now(), limits: [{ id: 'seven_day', label: 'Weekly limit', used, window: 168 * H, resets_at: Date.now() + 40 * H }] })
const fleet = async () => { await bots[0]!.report([login('sam', 34, true), login('harbour', 72, false)]); await bots[1]!.report([login('sam', 34, true), login('harbour', 72, false)]) }
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  for (const [i, m] of ['studio', 'laptop'].entries()) {
    const bot = await f.hub.store.addBot(m)
    await f.hub.reload()
    const call = async (path: string, method: string, body: unknown) => { const r = await fetch(`${f.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); expect(r.status).toBe(200) }
    const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${f.hub.localUrl}/api` } })
    client.on('raw', (p: { t: string; d: Record<string, unknown> }) => { if (p.t === 'PLAN_ACCOUNT') void call(`/hub/usage/plans/actions/${p.d['request']}`, 'PUT', { ok: true, moved_to: 'claude:sam' }) })
    const up = once(client, 'clientReady'); await client.login(`${bot.clientId}:${bot.secret}`); await up
    bots[i] = { client, report: (accounts) => call('/hub/usage/plans', 'PUT', { accounts }) }
    await call('/hub/hello', 'POST', { features: ['plan-account', 'own-limit'] })
  }
  await fleet()
}, 120_000)
afterAll(async () => { for (const b of bots) await b.client.destroy(); if (f) await f.stop() })

const row = (p: Page, name: string) => p.locator('.machines-panel .db-account-row', { hasText: name })
const marks = (p: Page, name: string) => row(p, name).first().locator('.usage-bar > b').evaluateAll((all) => all.map((e) => (e as HTMLElement).style.left))
const when = (p: Page, name: string) => row(p, name).first().locator('.db-account-when').textContent()

for (const [size, touch] of [['desktop', false], ['phone', true]] as const) test.skipIf(!behaviour)(`${size}: set for all and for one machine, marked, reached, moved on, all reached, taken off`, async () => {
  const p = await f.page(size, {}, { ios: touch }), press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  const field = (label: string) => p.getByLabel(`${label}, per cent of the week`)
  const ask = async (name: string) => { await press(row(p, name).first().getByRole('button').first()); await press(p.locator('.sheet-item', { hasText: 'Usage limit' })); await p.locator('.usage-limit').waitFor() }
  const save = async () => { await press(p.locator('.key-limit').getByRole('button', { name: 'Save' })); await p.locator('.key-limit').waitFor({ state: 'detached' }) }
  try {
    await f.go(p, touch ? `#/c/${f.demo.kimaki.id}` : NO_CHAT)
    if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
    await press(p.locator('.machines-button:visible').first()); await press(p.getByRole('tab', { name: 'Usage' }))
    await row(p, 'harbour').waitFor()
    expect(await marks(p, 'harbour')).toEqual([])
    // Only a whole per cent is taken, and with nothing typed there is nothing to save.
    await ask('harbour')
    const ok = p.locator('.key-limit').getByRole('button', { name: 'Save' })
    for (const wrong of ['', '0', '101', '7.5', 'ten']) { await field('All computers').fill(wrong); expect(await ok.isDisabled(), wrong).toBe(true) }
    await field('All computers').fill('70%')
    expect(await p.locator('.usage-limit .usage-bar > b').evaluateAll((all) => all.map((e) => (e as HTMLElement).style.left))).toEqual(['70%'])
    await save()
    await expect.poll(() => marks(p, 'harbour')).toEqual(['70%'])
    expect(await when(p, 'harbour')).toBe('At your limit')
    // Quiet: no fault, no sign-in asked.
    expect(await row(p, 'harbour').locator('.db-account').getAttribute('class')).not.toMatch(/stopped|close/)
    // One machine's own goes before the one for all.
    await ask('sam')
    await field('All computers').fill('80'); await field('Laptop').fill('50'); await save()
    const own = (m: string) => p.locator('.db-runs', { has: p.locator(`[aria-label="${m}"]`) }).or(p.getByRole('group', { name: m, exact: true })).locator('.usage-bar > b').first().evaluate((e) => (e as HTMLElement).style.left)
    await expect.poll(() => own('Laptop')).toBe('50%')
    expect(await own('Studio')).toBe('80%')
    // Used by hand while over it: it says where that machine went on.
    await press(row(p, 'harbour').getByRole('button').first()); await press(p.locator('.sheet-item', { hasText: 'Make active on Studio' }))
    await expect.poll(() => p.locator('.db-account-said').first().textContent()).toBe('harbour is at your limit. Studio uses sam')
    // Every login at it: said once, with the one agents go on with.
    expect(await p.locator('.db-accounts-past').count()).toBe(0)
    await expect.poll(() => row(p, 'harbour').count(), { timeout: 15_000 }).toBe(1)
    await ask('sam'); await field('All computers').fill('30'); await field('Laptop').fill(''); await save()
    await expect.poll(() => p.locator('.db-accounts-past').allTextContents()).toEqual(['All Claude logins are at your limit, so agents go on with sam.'])
    await f.go(p, '#/x/usage')
    await expect.poll(() => p.locator(touch ? '.pl .settings-note' : '.pl-headline').textContent()).toContain('All Claude logins are at your limit, so agents go on with sam.')
    // On a phone each is a line, and the rest of it is on the page behind.
    const account = (who: string) => p.locator(touch ? '.pl .settings-item.opens' : '.pl-account', { hasText: who }), marked = p.locator(touch ? '.behind .usage-bar > b' : '.pl-track > b')
    const setTo = (who: string, said: string) => (touch ? p.locator('.behind .settings-item.opens', { hasText: 'Your limit' }).filter({ hasText: said || 'Not set' }) : account(who).getByRole('button', { name: said ? `Limit ${said}` : 'Set limit' }))
    if (!touch) expect(await account('sam').locator('.pl-track > b').evaluateAll((all) => all.map((e) => (e as HTMLElement).style.left))).toEqual(['30%'])
    // The same dialog from the page; both taken off again.
    for (const [who, said] of [['sam', '30%'], ['harbour', '70%']] as const) {
      if (touch) { await account(who).tap(); await setTo(who, said).waitFor(); expect(await marked.evaluateAll((all) => all.map((e) => (e as HTMLElement).style.left))).toEqual([said]) }
      await setTo(who, said).evaluate((e) => (e as HTMLElement).click())
      await press(p.locator('.key-limit').getByRole('button', { name: 'Remove limit' }))
      await setTo(who, '').waitFor()
      if (!touch) continue
      expect(await marked.count()).toBe(0)
      await p.locator('.behind .settings-phone-head button').tap()
      await p.locator('.behind').waitFor({ state: 'detached' })
    }
    expect(await p.locator('.pl .usage-bar > b').count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('what is typed stays while another machine reads the login, and on one machine its own limit is the one shown', async () => {
  const p = await f.page('desktop'), account = p.locator('.pl-account', { hasText: 'sam' }), dialog = p.locator('.key-limit')
  const read = (used: number) => bots[1]!.report([{ ...login('sam', used, true), id: 'laptop:sam' }])
  const field = (label: string) => p.getByLabel(`${label}, per cent of the week`)
  try {
    await fleet()
    await f.go(p, '#/x/usage')
    await account.getByRole('button', { name: 'Set limit' }).click()
    await field('All computers').fill('70'); await field('Laptop').fill('50')
    await read(41)
    await account.locator('.pl-numbers', { hasText: '41% used' }).waitFor()
    expect([await field('All computers').inputValue(), await field('Laptop').inputValue()]).toEqual(['70', '50'])
    await dialog.getByRole('button', { name: 'Save' }).click(); await dialog.waitFor({ state: 'detached' })
    await account.getByRole('button', { name: 'Limit 70%, Laptop 50%' }).waitFor()
    await bots[0]!.report([login('harbour', 72, true)])
    await expect.poll(() => account.locator('.pl-row-name').allTextContents()).toEqual(['Laptop'])
    await account.getByRole('button', { name: /^Limit/ }).click()
    expect(await field('Use up to').inputValue()).toBe('50')
  } finally { await p.context().close() }
}, 60_000)
