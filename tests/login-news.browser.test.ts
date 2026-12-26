// A login that ends, on the pages (Accounts.tsx, usage/plans-view.tsx, inbox-alerts.ts): when, what its machine goes on
// with, and a row in the Inbox only where nothing is left to go on with. The hub is the real one, the bots are stand-ins.
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'
const H = 3_600_000, NOW = Date.now()
let f: Fold
const bots: Client[] = [], reports = new Map<string, (accounts: unknown[]) => Promise<void>>()
const login = (provider: string, who: string, active: boolean, used: number, hours: number, more = {}) => ({ id: `${provider.toLowerCase()}:${who}`, provider, kind: 'plan', name: provider === 'Claude' ? 'Max' : 'Pro', account: `${who}@example.com`, status: 'ok', active, limits: [{ id: 'seven_day', label: 'Weekly limit', used, window: 168 * H, resets_at: NOW + hours * H }], threads: [], read_at: NOW - 60_000, ...more })
const day = 24 * H
const data: Record<string, unknown[]> = {
  Studio: [login('Claude', 'sam', true, 34, 96, { ends_at: NOW + 2 * day }), login('Claude', 'harbour', false, 72, 40, { ends_at: NOW + 19 * day }), login('ChatGPT', 'garden', true, 41, 90)],
  Laptop: [login('Claude', 'sam', true, 34, 96, { ends_at: NOW + 2 * day + H }), login('Claude', 'harbour', false, 72, 40)],
  Attic: [login('Claude', 'lantern', true, 12, 152, { status: 'login', limits: [], since: NOW - 2 * H })],
}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const m of Object.keys(data)) {
    const bot = await f.hub.store.addBot(m); await f.hub.reload()
    const call = async (path: string, method: string, body: unknown) => { const r = await fetch(`${f.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(await r.text()) }
    const c = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${f.hub.localUrl}/api` } }), ready = once(c, 'clientReady'); bots.push(c)
    await c.login(`${bot.clientId}:${bot.secret}`); await ready
    await call('/hub/hello', 'POST', { features: ['plan-account'] }); reports.set(m, (accounts) => call('/hub/usage/plans', 'PUT', { accounts })); await reports.get(m)!(data[m]!)
  }
}, 180_000)
afterAll(async () => { for (const b of bots) await b.destroy(); await f?.stop() })
for (const [size, touch] of [['phone', true], ['desktop', false]] as const) test.skipIf(!behaviour)(`${size}: when a login ends and what comes after it; the Inbox tells of the one with none after it, until it is settled`, async () => {
  const p = await f.page(size, {}, { ios: touch }), press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  const inbox = async () => { if (touch) { await f.go(p, `#/c/${f.demo.kimaki.id}`); await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) } await press(p.getByRole('button', { name: /^(Notifications|Inbox)/ }).first()) }
  try {
    await reports.get('Attic')!(data['Attic']!)
    await f.go(p, touch ? `#/c/${f.demo.kimaki.id}` : NO_CHAT)
    if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
    await press(p.locator('.machines-button:visible').first()); await press(p.getByRole('tab', { name: 'Usage' }))
    const row = (m: string, who: string) => p.getByRole('group', { name: m, exact: true }).locator('.db-account-row', { hasText: who })
    await expect.poll(() => row('Studio', 'sam').locator('.db-account-when').textContent()).toMatch(/^Ends \S+$/)
    expect(await row('Attic', 'lantern').locator('.db-account-when').textContent()).toBe('Sign in again')
    expect(await p.locator('.db-spare .db-account-when').allTextContents()).not.toContainEqual(expect.stringMatching(/^Ends/))
    await press(row('Studio', 'sam').getByRole('button').first())
    await expect.poll(() => p.locator('.sheet-item', { hasText: 'sam@example.com' }).innerText()).toMatch(/Ends .+ on Studio, then harbour@example\.com/)
    await f.go(p, '#/x/usage')
    // The one he has to sign in to stands first, not folded away.
    await expect.poll(() => p.locator('.pl-account').first().innerText()).toContain('lantern@example.com')
    expect(await p.locator('.pl-account', { hasText: 'sam@' }).locator('.pl-where').allTextContents()).toEqual(['Saved on Laptop, Studio', expect.stringMatching(/^Ends .+ on Laptop, then harbour@example\.com$/), expect.stringMatching(/^Ends .+ on Studio, then harbour@example\.com$/)])
    await inbox()
    const told = p.getByText('No other Claude login on Attic')
    await told.waitFor()
    expect(await p.getByText(/sam@example\.com (ends|has ended)/).count()).toBe(0)
    // Signed in again there: it is gone by itself.
    await reports.get('Attic')!([login('Claude', 'lantern', true, 12, 152)])
    await told.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 120_000)
