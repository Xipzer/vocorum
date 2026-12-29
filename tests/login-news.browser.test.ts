// A login that ends, on the pages (Accounts.tsx, usage/plans-view.tsx, inbox-alerts.ts): when, what its machine goes on
// with, and a row in the Inbox only where nothing is left to go on with. The hub is the real one, the bots are stand-ins.
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT, rewriteState } from './helpers.ts'
const H = 3_600_000, NOW = Date.now()
let f: Fold, attic = ''
const ran: string[] = []
const bots: Client[] = [], reports = new Map<string, (accounts: unknown[]) => Promise<void>>()
const login = (provider: string, who: string, active: boolean, used: number, hours: number, more = {}) => ({ id: `${provider.toLowerCase()}:${who}`, provider, kind: 'plan', name: provider === 'Claude' ? 'Max' : 'Pro', account: `${who}@example.com`, status: 'ok', active, limits: [{ id: 'seven_day', label: 'Weekly limit', used, window: 168 * H, resets_at: NOW + hours * H }], threads: [], read_at: NOW - 60_000, ...more })
const day = 24 * H
/** Each login on the Usage page: on a phone a line, with the rest of it on the page behind. */
const logins = (p: Page) => p.locator('.pl-account, .pl .settings-item.opens')
const data: Record<string, unknown[]> = {
  Studio: [login('Claude', 'sam', true, 34, 96, { ends_at: NOW + 2 * day }), login('Claude', 'harbour', false, 72, 40, { ends_at: NOW + 19 * day }), login('ChatGPT', 'garden', true, 41, 90)],
  Laptop: [login('Claude', 'sam', true, 34, 96, { ends_at: NOW + 2 * day + H, stays: true }), login('Claude', 'harbour', false, 72, 40)],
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
    if (m !== 'Attic') continue
    const guild = c.guilds.cache.first()!, category = await guild.channels.create({ name: 'Kimaki Attic', type: ChannelType.GuildCategory })
    attic = (await guild.channels.create({ name: 'harbour-log', type: ChannelType.GuildText, parent: category.id })).id
    await guild.commands.set([{ name: 'login', description: 'Sign in', defaultMemberPermissions: '8' }])
    c.on('interactionCreate', (i) => { if (i.isChatInputCommand()) ran.push(`${i.commandName} in ${i.channelId}`) })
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
    await expect.poll(() => p.locator('.sheet-item', { hasText: 'sam@example.com' }).innerText()).toMatch(touch ? /\nEnds \S+\s*$/ : /Ends .+ on Studio, then harbour@example\.com/)
    await f.go(p, '#/x/usage')
    // The one he has to sign in to stands first, not folded away.
    await expect.poll(() => logins(p).first().innerText()).toContain('lantern@example.com')
    if (touch) await logins(p).filter({ hasText: 'sam@' }).tap()
    const rows = touch ? p.locator('.behind .settings-item.with-lead') : logins(p).filter({ hasText: 'sam@' }).locator('.pl-rows > li')
    await rows.first().waitFor()
    expect(await rows.evaluateAll((all) => all.map((li) => [li.querySelector('.pl-row-name, .settings-name')!.firstChild!.textContent, li.querySelector('small, .settings-item-note')?.textContent]))).toEqual([['Studio', expect.stringMatching(/^Ends .+, then harbour@example\.com$/)], ['Laptop', expect.stringMatching(/^Ends .+, then sign in or choose another$/)]])
    await inbox()
    const told = p.getByText('No other Claude login on Attic')
    await told.waitFor()
    expect(await p.getByText(/sam@example\.com (ends|has ended)/).count()).toBe(0)
    // Signed in again there: it is gone by itself.
    await reports.get('Attic')!([login('Claude', 'lantern', true, 12, 152)])
    await told.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 120_000)

// It said "Run kimaki login on Attic", a word for a terminal, and could not be pressed.
for (const [size, touch] of [['phone', true], ['desktop', false]] as const) test.skipIf(!behaviour)(`${size}: signing in again starts with one press, at the computer it is for; with no account at all, at Home`, async () => {
  const p = await f.page(size, {}, { ios: touch }), press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  const started = async (what: string) => { await expect.poll(() => ran, { message: what }).toEqual([`login in ${attic}`]); expect(p.url()).toContain(attic); await p.waitForTimeout(500); expect(ran.splice(0)).toHaveLength(1) }
  const gone = async () => { await expect.poll(() => p.getByRole('tab', { name: 'Usage' }).count()).toBe(0); expect(await p.locator('.app > .chat').isVisible()).toBe(true) }
  try {
    await reports.get('Attic')!(data['Attic']!)
    await rewriteState(p, (state) => ({ ...state, general_agent: { machine: 'Attic', channel_id: attic } }))
    await f.go(p, touch ? `#/c/${f.demo.kimaki.id}` : NO_CHAT)
    if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
    await press(p.locator('.machines-button:visible').first()); await press(p.getByRole('tab', { name: 'Usage' }))
    await press(p.getByRole('group', { name: 'Attic', exact: true }).locator('.db-account-row').getByRole('button').first())
    await press(p.getByRole('menuitem', { name: 'Sign in again on Attic' }))
    await started('from its menu')
    // The question comes in that chat, which the panel lay over.
    await gone()
    await f.go(p, '#/x/usage')
    const card = logins(p).filter({ hasText: 'lantern@' })
    if (touch) await card.tap()
    await press(touch ? p.locator('.behind').getByRole('button', { name: /^Sign in/i }) : card.getByRole('button', { name: 'Sign in again' }))
    await started('from the Usage page')
    await p.route('**/client/usage/plans', (r) => r.fulfill({ json: { accounts: [] } }))
    await f.go(p, '#/x/usage')
    await press(p.getByRole('button', { name: 'Connect a plan' }))
    await started('with no account')
    if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(700) }
    await press(p.locator('.machines-button:visible').first()); await press(p.getByRole('tab', { name: 'Usage' }))
    await press(p.locator('.machines-panel').getByRole('button', { name: 'Connect a plan' }))
    await started('with no account, from Machines, with its chat behind it')
    await gone()
  } finally { await p.context().close() }
}, 120_000)

// An app's alert opened the app and led nowhere: it carries the page now, and a cold start opens on it (place.rs).
test.skipIf(!behaviour)('the notification leads to the page, also when it starts the app', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.goto(`${new URL(p.url()).origin}/?channel=x:usage`)
    await logins(p).first().waitFor()
    expect(new URL(p.url()).hash).toBe('#/x/usage')
  } finally { await p.context().close() }
}, 60_000)
