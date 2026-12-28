// An account signed in on every computer, one approval each (web/src/sign-in-all.ts, docs/plan-usage.md "Signing a computer
// in"). The hub is the real one; the computers' bots and the maker's page stand in. What the page ends on goes to the hub
// alone, one computer after another, and nothing he closes stays open on a computer.
import { once } from 'node:events'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, GatewayIntentBits } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

const NAMES = ['studio', 'laptop', 'office', 'attic'], SAM = 'claude:sam@example.com'
const login = (who: string, more: object = {}) => ({ id: `claude:${who}@example.com`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.com`, hint: `${who}@example.com`, status: 'ok', active: false, threads: [], limits: [], read_at: Date.now(), ...more })
const back = (machine: string, more = 'code=made-up-code-0123456789') => `http://localhost:53692/callback?${more}&state=mark-of-${machine}`
const pageOf = (machine: string) => `https://claude.ai/oauth/authorize?redirect_uri=${encodeURIComponent('http://localhost:53692/callback')}&state=mark-of-${machine}`

let f: Fold
const keys: Record<string, string> = {}, bots: Record<string, Client> = {}
/** What each computer was asked, and how it ends what it is given. */
let steps: string[] = [], ends: Record<string, object> = {}, quiet = new Set<string>()
const call = (machine: string, method: string, route: string, body?: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${keys[machine]}`, 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })
const report = (machine: string, accounts: unknown[]) => call(machine, 'PUT', '/hub/usage/plans', { accounts }).then((r) => expect(r.status).toBe(200))

async function heard(machine: string, ref: string) {
  const step = (await (await call(machine, 'GET', `/hub/usage/sign-ins/${ref}`)).json()) as { step?: string; answer?: string }
  steps.push(`${machine} ${step.step}${step.answer ? ` ${step.answer}` : ''}`)
  if (step.step === 'begin' && !quiet.has(machine)) await call(machine, 'PUT', `/hub/usage/sign-ins/${ref}`, { url: pageOf(machine), paste: true })
  if (step.step !== 'finish') return
  const end = ends[machine] ?? { state: 'done', account: SAM }
  await report(machine, [login('sam'), login('harbour')])
  await call(machine, 'PUT', `/hub/usage/sign-ins/${ref}`, end)
}

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const machine of NAMES) keys[machine] = await f.hub.store.addBot(machine).then((m) => `${m.clientId}:${m.secret}`)
  await f.hub.reload()
  for (const machine of NAMES) {
    const bot = bots[machine] = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${f.hub.localUrl}/api` } })
    bot.on('raw', (p: { t: string; d: { ref: string } }) => { if (p.t === 'SIGN_IN') void heard(machine, p.d.ref) })
    const up = once(bot, 'clientReady')
    await bot.login(keys[machine]); await up
    expect(await (await call(machine, 'POST', '/hub/hello', { features: ['plan-account', 'sign-in', 'sign-in-all'] })).json()).toMatchObject({ features: expect.arrayContaining(['sign-in', 'sign-in-all']) })
  }
  await bots['attic']!.destroy()
  await vi.waitFor(async () => expect((await f.hub.sessions.machines()).find((m) => m.name === 'attic')?.online).toBe(false), { timeout: 10_000 })
}, 120_000)
afterAll(async () => { await Promise.all(Object.values(bots).map((bot) => bot.destroy())); await f?.stop() })
beforeEach(async () => {
  steps = []; ends = {}; quiet = new Set()
  if (!behaviour) return
  await report('studio', [login('sam', { active: true }), login('harbour')])
  await report('laptop', [login('sam', { status: 'login' }), login('harbour')])
  await report('office', [login('harbour')])
})

const SIZES = { computer: { width: 1280, height: 860 }, phone: { width: 440, height: 956 } }
async function menu(at: keyof typeof SIZES, app?: string[], ready?: (p: Page) => Promise<unknown>) {
  const touch = at === 'phone', p = await f.page(SIZES[at], { theme: 'dark' }, { touch, ...(app && { ios: app }) })
  const press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
  await p.context().route('https://claude.ai/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Approve</title>' }))
  await ready?.(p)
  await f.go(p, touch ? `#/c/${f.demo.kimaki.id}` : NO_CHAT)
  if (touch) { await p.locator('.chat-header .menu').first().tap(); await p.waitForTimeout(600) }
  await press(p.locator('.machines-button:visible').first())
  await press(p.getByRole('tab', { name: 'Usage' }))
  await press(p.locator('.machines-panel .db-account-row', { hasText: 'sam' }).getByRole('button').first())
  await p.locator('.sheet-item').first().waitFor()
  const rows = () => p.locator('.sign-all .usage-limit-row').evaluateAll((all) => all.map((el) => (el as HTMLElement).innerText.replace(/^\w\n/, '').trim().replace(/\s*\n\s*/g, ' | ')))
  return { p, press, rows, item: p.locator('.sheet-item', { hasText: 'Sign In on' }), button: (name: string | RegExp) => p.getByRole('dialog').getByRole('button', { name }), field: p.getByRole('textbox', { name: /^Address of the last page/ }) }
}
/** As he pastes it: all of it at once. */
const paste = (field: ReturnType<Page['locator']>, text: string) => field.evaluate((el, text) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}, text)

for (const size of ['computer', 'phone'] as const) test.skipIf(!behaviour)(`${size}, in a browser: one after another, by the address of the last page`, async () => {
  const { p, press, rows, item, button, field } = await menu(size)
  try {
    expect((await item.innerText()).split('\n').map((l) => l.trim()).filter(Boolean)).toEqual(['Sign In on All Computers', 'Not signed in on Laptop, Office, Attic'])
    // One line for all of them, not one for each beside it; taking the ended one away is still there.
    expect(await p.locator('.sheet-item', { hasText: 'Sign In Again' }).count()).toBe(0)
    expect(await p.locator('.sheet-item', { hasText: 'Remove Login on Laptop' }).count()).toBe(1)
    await press(item)
    await expect.poll(rows).toEqual(['Studio | Signed in', 'Laptop | Approve in the browser', 'Office | Next', 'Attic | Offline'])
    // The next one says its page while he still approves this one.
    await expect.poll(() => steps).toEqual(['laptop begin', 'office begin'])
    // Opened by the press that began it, or by its button.
    const other = p.context().pages().length > 1 ? undefined : p.context().waitForEvent('page')
    if (other) await press(button(/^Open/))
    await other
    expect(p.context().pages()[1]!.url()).toBe(pageOf('laptop'))
    // The address of another computer's page is not sent: it would end this one.
    await paste(field, back('office'))
    await p.getByText('That is not the page for Laptop').waitFor()
    expect(steps).toHaveLength(2)
    await paste(field, '')
    await paste(field, back('laptop'))
    await expect.poll(rows).toEqual(['Studio | Signed in', 'Laptop | Signed in', 'Office | Approve in the browser', 'Attic | Offline'])
    expect(await field.inputValue()).toBe('')
    ends['office'] = { state: 'other', account: 'claude:harbour@example.com' }
    await paste(field, back('office'))
    await expect.poll(rows).toEqual(['Studio | Signed in', 'Laptop | Signed in', 'Office | Signed in as harbour@example.com | Try again', 'Attic | Offline'])
    expect(await field.count()).toBe(0)
    delete ends['office']
    await press(button('Try again on Office'))
    await expect.poll(() => steps.filter((s) => s === 'office begin').length).toBe(2)
    await button(/^Open/).and(p.locator(':enabled')).waitFor()
    await paste(field, back('office'))
    await expect.poll(rows).toEqual(['Studio | Signed in', 'Laptop | Signed in', 'Office | Signed in', 'Attic | Offline'])
    await press(button('Done'))
    await p.getByRole('dialog', { name: 'Sign in on all computers' }).waitFor({ state: 'detached' })
    expect(steps.filter((s) => s.includes('finish'))).toEqual([`laptop finish ${back('laptop')}`, `office finish ${back('office')}`, `office finish ${back('office')}`])
    // Now one alone is left, and it is off.
    await press(p.locator('.machines-panel .db-account-row', { hasText: 'sam' }).getByRole('button').first())
    await expect.poll(() => item.innerText().then((t) => t.trim().split(/\s*\n\s*/))).toEqual(['Sign In on Attic', 'Offline'])
    expect(await item.isDisabled()).toBe(true)
  } finally { await p.context().close() }
}, 90_000)

// The app hears the maker's answer: nothing to copy, and the next page comes by itself in the same place.
const APP = `(() => {
  const app = window.__TAURI_INTERNALS__, ask = app.invoke
  window.asked = []
  window.says = {}
  app.invoke = async (cmd, args) => {
    if (!cmd.startsWith('sign_in_')) return ask(cmd, args)
    window.asked.push(cmd + (args?.computer ? ' ' + args.computer : ''))
    if (cmd === 'sign_in_stop') return null
    const u = new URL(args.url), own = window.says[args.computer]
    await new Promise((r) => setTimeout(r, 300))
    if (own?.fails) throw own.fails
    if (own) return own
    return { address: u.searchParams.get('redirect_uri') + '?code=made-up-code-0123456789&state=' + u.searchParams.get('state') }
  }
})()`
const FEATURES = ['keyboard', 'keyboard-overlay', 'viewport', 'sign-in-page']

test.skipIf(!behaviour)('in the app: one press for the row, and each page by itself', async () => {
  const { p, press, rows, item, button } = await menu('phone', FEATURES, (p) => p.addInitScript(APP))
  try {
    await press(item)
    await expect.poll(rows, { timeout: 10_000 }).toEqual(['Studio | Signed in', 'Laptop | Signed in', 'Office | Signed in', 'Attic | Offline'])
    expect(await p.evaluate('window.asked')).toEqual(['sign_in_page Laptop', 'sign_in_next Office'])
    await button('Done').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('in the app: refused there, it stops and asks; a page the app does not take is pasted', async () => {
  const { p, press, rows, item, button, field } = await menu('phone', FEATURES, (p) => p.addInitScript(APP))
  try {
    await p.evaluate((address) => { (window as any).says = { Laptop: { refused: true, address } } }, back('laptop', 'error=access_denied'))
    await press(item)
    await expect.poll(rows).toEqual(['Studio | Signed in', 'Laptop | Not approved | Try again', 'Office | Next', 'Attic | Offline'])
    // No other page comes up by itself after he said no.
    await p.waitForTimeout(500)
    expect(await p.evaluate('window.asked')).toEqual(['sign_in_page Laptop'])
    await p.evaluate(() => { (window as any).says = { Office: { fails: 'NOT_A_SIGN_IN' } } })
    await press(button('Go on with Office'))
    await button('Open page').and(p.locator(':enabled')).waitFor()
    await paste(field, back('office'))
    await expect.poll(rows).toEqual(['Studio | Signed in', 'Laptop | Not approved | Try again', 'Office | Signed in', 'Attic | Offline'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('closed on the way: what is signed in stays, and nothing stays open on a computer', async () => {
  const { p, press, item, button, field, rows } = await menu('computer')
  try {
    await press(item)
    await expect.poll(() => steps).toEqual(['laptop begin', 'office begin'])
    await paste(field, back('laptop'))
    await expect.poll(rows).toContain('Office | Approve in the browser')
    await press(button('Stop'))
    await expect.poll(() => steps.at(-1)).toBe('office cancel')
    expect(await p.locator('.sign-all').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer that takes long for its page: nothing is there to approve yet, and the row says so', async () => {
  quiet.add('laptop')
  const { p, press, item, button, rows } = await menu('computer')
  try {
    await press(item)
    await expect.poll(rows).toContain('Laptop | Getting the page')
    expect(await button('Open page').isDisabled()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// Everywhere it is offered it is the same window: the Usage page's "Sign in again", and an agent's button after its /login.
test.skipIf(!behaviour)('from the Usage page and from an agent\'s message', async () => {
  const p = await f.page(SIZES.computer, { theme: 'dark' }), box = p.getByRole('dialog', { name: 'Sign in on all computers' })
  await p.context().route('https://claude.ai/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Approve</title>' }))
  const t = await f.demo.kimaki.threads.create({ name: 'Signing in' })
  const row = (id: string, label: string) => new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Success))
  await t.send({ content: 'Signed in.', components: [row(`vocorum:sign-in-all:${SAM}`, 'Sign in on all computers')] })
  // Known on no computer: nothing to press, and no empty room for it. Neither asks him anything.
  await t.send({ content: 'Signed in elsewhere.', components: [row('vocorum:sign-in-all:claude:nobody@example.com', 'Sign in on all computers')] })
  await t.send('Signed in as ever.')
  try {
    await f.go(p, '#/x/usage')
    await p.getByRole('button', { name: 'Sign in again on Laptop' }).click()
    await box.getByText('Approve in the browser').waitFor()
    await box.getByRole('button', { name: 'Stop' }).click()
    await box.waitFor({ state: 'detached' })
    await f.go(p, `#/c/${t.id}`)
    const buttons = p.locator('.chat .message').getByRole('button', { name: 'Sign in on all computers' })
    await buttons.waitFor()
    expect(await buttons.count()).toBe(1)
    const [offered, known, plain] = await p.locator('.chat .message', { hasText: 'Signed in' }).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))
    expect(offered! - known!).toBeGreaterThan(30)
    expect(Math.abs(known! - plain!)).toBeLessThan(1)
    expect(await p.locator('.chat .message.needs').count()).toBe(0)
    await buttons.click()
    await box.getByText('Approve in the browser').waitFor()
  } finally { await p.context().close() }
}, 60_000)
