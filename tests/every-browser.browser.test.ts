// "Ask every browser to pair" for real: a hub of its own in the background, pressed in the browser on its computer, which
// starts it again. What that browser is told first, what it had waiting, and where its drafts are afterwards. The same
// press from a phone, with its passkey. Needs `pnpm build` and a Playwright Chromium.
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { hubPaths, initHub, loadConfig, type HubConfig, type HubPaths } from '../src/config.ts'
import { hubLatency } from '../src/doctor.ts'
import { startBackground, stopBackground } from '../src/setup.ts'
import { outsideStore } from '../src/store.ts'
import { executablePath, ready as built } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

const NAME = 'hub.home.arpa', repo = path.resolve(import.meta.dirname, '..')
const ready = built && fs.existsSync(path.join(repo, 'dist/hub.mjs')) && process.platform !== 'win32'
const LOOK = process.env['LOOK']
const shot = async (p: Page, name: string) => { if (LOOK) { await p.waitForTimeout(400); await p.screenshot({ path: path.join(LOOK, `${name}.png`) }) } }

let root: string, paths: HubPaths, config: HubConfig, browser: Browser, bot: Client<true>, notes: string, general: string
const cli = (...args: string[]) => promisify(execFile)(process.execPath, [path.join(repo, 'bin/vocorum.js'), ...args], { env: { ...process.env, VOCORUM_DIR: root } })
const free = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)) }) })
const answers = () => waitFor(async () => typeof (await hubLatency(config, paths)) === 'number', { timeout: 30_000 })
async function code(name: string) {
  const store = outsideStore(paths)
  try { return await store.createPairing(name) } finally { store.close() }
}
const there = () => `https://${NAME}:${config.privateListener!.port}`, here = () => `http://localhost:${config.port}`

beforeAll(async () => {
  if (!ready) return
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-press-'))
  paths = hubPaths(root)
  config = initHub(paths, { localAccess: 'open', port: await free(), privateListener: { address: '127.0.0.1', port: await free(), httpPort: await free(), names: [NAME], allowedCidrs: ['127.0.0.0/8'] } })
  const store = outsideStore(paths)
  await store.migrate()
  const minted = await store.addBot('attic')
  store.close()
  await startBackground(paths, repo)
  await answers()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `http://127.0.0.1:${config.port}/api` } }) as Client<true>
  bot.on('error', () => {})
  const up = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await up
  const guild = await bot.guilds.fetch(config.guildId)
  const own = await guild.channels.create({ name: 'attic', type: ChannelType.GuildCategory })
  notes = (await guild.channels.create({ name: 'notes', type: ChannelType.GuildText, parent: own.id })).id
  general = (await guild.channels.create({ name: 'garden', type: ChannelType.GuildText, parent: own.id })).id
  const spki = crypto.createHash('sha256').update(new crypto.X509Certificate(fs.readFileSync(path.join(paths.ca, 'server.crt'))).publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  browser = await chromium.launch({ executablePath, args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.1`, `--ignore-certificate-errors-spki-list=${spki}`] })
}, 120_000)
afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await bot?.destroy()
  if (paths) await stopBackground(paths)
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

const SIZES = { phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, computer: { viewport: { width: 1440, height: 900 } } }
async function window(size: keyof typeof SIZES, reducedMotion: 'reduce' | 'no-preference' = 'reduce') {
  const context = await browser.newContext({ ...SIZES[size], reducedMotion })
  const p = await context.newPage(), cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  return p
}
async function pair(p: Page, name: string) {
  await p.goto(there())
  await p.getByLabel('Pairing code').fill(await code(name))
  await p.getByText('Pair this device').click()
  await p.locator('.app > .chat').waitFor({ timeout: 20_000 })
}
const go = (p: Page, hash: string) => p.evaluate((to) => { location.hash = to }, hash)
const box = (p: Page) => p.locator('.composer [contenteditable], .composer textarea').first()
const typed = (p: Page) => box(p).evaluate((el) => (el instanceof HTMLTextAreaElement ? el.value : el.textContent) ?? '')
const kept = (p: Page) => p.evaluate(() => Object.entries(localStorage).filter(([k, v]) => /^(draft|outbox:send):/.test(k) && v).map(([, v]) => v).join(' '))
const wordsOf = async (channel: string) => {
  const chat = await bot.channels.fetch(channel) as unknown as { messages: { fetch(): Promise<Map<string, { content: string }>> } }
  return [...(await chat.messages.fetch()).values()].map((m) => m.content)
}
async function openAgain() {
  await cli('config', 'set', 'localAccess', 'open')
  await cli('restart')
  await answers()
}
const closed = () => loadConfig(paths)!.localAccess !== 'open'
// Where the press is: Setup and health, among what is fine there.
async function level(p: Page, at?: string) {
  await (at ? p.goto(`${at}/#/settings/health`) : go(p, '#/settings/health'))
  await p.getByText(/^\d+ fine/).first().click({ timeout: 20_000 })
}
const press = (p: Page) => p.getByRole('button', { name: 'Ask every browser to pair' })
const question = (p: Page) => p.locator('.confirm-card')
const yes = (p: Page) => question(p).getByRole('button', { name: 'Ask every browser', exact: true })
const says = (p: Page) => question(p).locator('p').allInnerTexts()

test.skipIf(!ready)('at the hub\'s own computer: a device first, what waits is sent, and it pairs again at the new address without its drafts', async () => {
  const phone = await window('phone'), desk = await window('computer')
  await level(desk, here())
  await desk.getByText('Add a device first, so that you can get back in.').waitFor()
  expect(await press(desk).count()).toBe(0)
  await desk.locator('.every-browser').getByRole('button', { name: 'Add a device' }).click()
  await desk.locator('.settings-layer').getByRole('heading', { name: 'Add a device' }).waitFor()

  await pair(phone, 'phone')
  await desk.goto(`${here()}/#/c/${notes}`)
  await desk.reload()
  await box(desk).click()
  await desk.keyboard.type('half a thought about the roof')
  await expect.poll(() => kept(desk)).toContain('the roof')
  expect(await typed(desk)).toBe('half a thought about the roof')

  // A message the hub does not answer: kept here, and tried again.
  const blocked = (url: URL) => url.pathname.endsWith('/messages')
  await desk.context().route(blocked, (r) => r.request().method() === 'POST' ? r.abort() : r.fallback())
  await go(desk, `#/c/${general}`)
  await desk.waitForTimeout(300)
  await box(desk).click()
  await desk.keyboard.type('water the beans')
  await desk.keyboard.press('Enter')
  await expect.poll(() => kept(desk)).toContain('water the beans')

  await level(desk)
  await press(desk).waitFor()
  await shot(desk, 'health-before-computer')
  await press(desk).click()
  await expect.poll(() => says(desk)).toEqual(['This browser asks for a code too. You get it on phone: Settings, Devices, Add a device.', '1 draft here will be out of reach. Copy it first.'])
  await shot(desk, 'question-computer')

  // It cannot go: nothing changes, and he is told.
  await yes(desk).click()
  await question(desk).getByText('1 message did not go. Press again to leave it here.').waitFor({ timeout: 90_000 })
  expect(closed()).toBe(false)
  await shot(desk, 'question-not-sent-computer')
  await desk.context().unroute(blocked)
  await yes(desk).click()
  const open = desk.getByRole('link', { name: 'Open it' })
  await open.waitFor({ timeout: 90_000 })
  expect(closed()).toBe(true)
  expect(await wordsOf(general)).toEqual(['water the beans'])
  // The dialog says it: no pill goes on about a hub that starts again.
  await expect.poll(() => desk.locator('.offline-pill').count()).toBe(0)
  await desk.waitForTimeout(4000)
  expect(await desk.locator('.offline-pill').count()).toBe(0)
  expect(await desk.getByText('Restarting the hub').count()).toBe(0)
  await shot(desk, 'after-computer')

  // An old bookmark leads on, in this browser with the app's worker and in one that was never here.
  const old = await desk.context().newPage(), stranger = await window('phone')
  for (const p of [old, stranger]) {
    expect((await p.goto(`${here()}/#/c/${notes}`))!.status()).toBe(403)
    await p.getByRole('heading', { name: 'Vocorum has a new address here' }).waitFor()
    expect(await p.getByRole('link').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href))).toEqual([`${there()}/`, `http://127.0.0.1:${config.privateListener!.httpPort}/`])
  }
  await shot(old, 'old-address-computer')
  await shot(stranger, 'old-address-phone')
  await stranger.getByRole('link', { name: there() }).click()
  await stranger.getByLabel('Pairing code').waitFor({ timeout: 20_000 })
  await stranger.context().close()
  // The draft is still the browser's, and out of reach.
  expect(await kept(old)).toContain('the roof')
  expect(await kept(old)).not.toContain('water the beans')

  // The way the question named: a code from the phone, at the new address.
  await phone.reload()
  await phone.locator('.app > .chat').waitFor({ timeout: 30_000 })
  await go(phone, '#/settings/add-device')
  const given = phone.locator('.settings-add-code').first()
  await given.waitFor({ timeout: 30_000 })
  await shot(phone, 'code-phone')
  const digits = (await given.locator('code').innerText()).replace(/\s/g, '')
  // A passkey is made only on the page in front.
  await desk.bringToFront()
  await open.click()
  await desk.getByRole('link', { name: 'Open Vocorum' }).click()
  await desk.getByLabel('Pairing code').fill(digits)
  await desk.getByText('Pair this device').click()
  await desk.locator('.app > .chat').waitFor({ timeout: 20_000 })
  expect(new URL(desk.url()).origin).toBe(there())
  await go(desk, `#/c/${notes}`)
  await box(desk).waitFor()
  await desk.waitForTimeout(1000)
  expect(await typed(desk)).toBe('')
  expect(await kept(desk)).toBe('')

  // Opened again on that computer, by hand: the draft is there.
  await openAgain()
  await old.goto(`${here()}/#/c/${notes}`)
  await old.reload()
  await expect.poll(() => typed(old), { timeout: 20_000 }).toBe('half a thought about the roof')
  await Promise.all([desk, phone].map((p) => p.context().close()))
}, 300_000)

test.skipIf(!ready)('from a phone: its passkey, and the hub says so once it is back', async () => {
  if (closed()) await openAgain()
  const phone = await window('phone')
  await pair(phone, 'tablet')
  await phone.locator('.user-panel-me').tap()
  await phone.locator('.profile-dock button').tap()
  await phone.locator('.settings-phone-row', { hasText: /^Setup and health$/ }).tap()
  await phone.getByText(/^\d+ fine$/).first().tap()
  await phone.getByRole('button', { name: /^Security level/ }).tap()
  await press(phone).waitFor({ timeout: 20_000 })
  await press(phone).scrollIntoViewIfNeeded()
  await shot(phone, 'health-phone')
  await press(phone).click()
  expect(await says(phone)).toEqual(["The hub's computer asks for a code too. Get it here: Settings, Devices, Add a device."])
  await shot(phone, 'question-phone')
  await question(phone).getByRole('button', { name: 'Cancel' }).click()
  await question(phone).waitFor({ state: 'detached' })
  expect(closed()).toBe(false)
  await press(phone).click()
  await yes(phone).click()
  await expect.poll(closed, { timeout: 20_000 }).toBe(true)
  await expect.poll(() => press(phone).count(), { timeout: 60_000 }).toBe(0)
  await phone.getByText('Every browser pairs').filter({ visible: true }).waitFor({ timeout: 60_000 })
  await shot(phone, 'health-after-phone')
  await phone.context().close()
}, 200_000)

test.skipIf(!ready)('a message that cannot go is left behind by a second press, and stays with the old address', async () => {
  if (closed()) await openAgain()
  const desk = await window('computer')
  await desk.context().route((url) => url.pathname.endsWith('/messages'), (r) => r.request().method() === 'POST' ? r.abort() : r.fallback())
  await desk.goto(`${here()}/#/c/${general}`)
  await box(desk).click()
  await desk.keyboard.type('feed the cat')
  await desk.keyboard.press('Enter')
  await expect.poll(() => kept(desk)).toContain('feed the cat')
  await level(desk)
  await press(desk).click()
  expect(await says(desk)).toHaveLength(1)
  await yes(desk).click()
  await question(desk).getByText('1 message did not go. Press again to leave it here.').waitFor({ timeout: 90_000 })
  expect(closed()).toBe(false)
  await yes(desk).click()
  await desk.getByRole('link', { name: 'Open it' }).waitFor({ timeout: 90_000 })
  expect(closed()).toBe(true)
  expect(await wordsOf(general)).not.toContain('feed the cat')
  expect(await kept(desk)).toContain('feed the cat')
  await desk.context().close()
}, 300_000)

test.skipIf(!ready)('a hub that does not start again: he is told, and the button is there once more', async () => {
  if (closed()) await openAgain()
  const desk = await window('computer')
  // The hub's answers around a restart that never came (local-access.test.ts has them from the hub itself).
  let state = 'open', asks = 0
  await desk.context().route((url) => url.pathname.startsWith('/client/setup/local-access'), async (r) => {
    if (r.request().method() === 'POST') { asks++; state = 'closing' }
    await r.fulfill({ json: { state, here: true, confirm: false, restarts: true, needs: null, device: { id: 'x', name: 'phone' }, opens_at: 'http://127.0.0.1:1/' } })
  })
  await level(desk, here())
  await press(desk).click()
  await yes(desk).click()
  await desk.getByRole('heading', { name: 'This browser needs a code now' }).waitFor()
  state = 'open'
  await desk.getByText('The hub did not start again. Try once more.').waitFor()
  expect(await desk.getByRole('heading', { name: 'This browser needs a code now' }).count()).toBe(0)
  await shot(desk, 'did-not-start-again-computer')
  await press(desk).click()
  await yes(desk).click()
  await desk.getByRole('heading', { name: 'This browser needs a code now' }).waitFor()
  expect([asks, closed()]).toEqual([2, false])
  expect(await desk.getByText('The hub did not start again').count()).toBe(0)
  await desk.context().close()
}, 120_000)

test.skipIf(!ready)('called off while a message is still going: the message goes, and nothing else changes', async () => {
  if (closed()) await openAgain()
  const phone = await window('phone'), desk = await window('computer', 'no-preference')
  await pair(phone, 'spare')
  // Cancelled well before it goes, and at the moment it goes, when the question is still on its way out.
  for (const [text, late] of [['and the peas', false], ['and the leeks', true]] as const) {
    let hold = true
    const release: Array<() => void> = []
    const blocked = (url: URL) => url.pathname.endsWith('/messages')
    await desk.context().route(blocked, async (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      if (hold && !late) return r.abort()
      if (hold) await new Promise<void>((go) => release.push(go))
      await r.continue()
    })
    await desk.goto(`${here()}/#/c/${general}`)
    await box(desk).click()
    await desk.keyboard.type(text)
    await desk.keyboard.press('Enter')
    await expect.poll(() => kept(desk)).toContain(text)
    await level(desk)
    await press(desk).click()
    await yes(desk).click()
    if (late) {
      // Gone from this browser's list in the same step in which he cancels, with an exit longer than its next look at that list.
      await desk.evaluate(() => {
        const slow = new CSSStyleSheet()
        slow.replaceSync('@keyframes slow-exit { to { opacity: 0 } } .confirm-layer[data-leaving] { animation: slow-exit 1500ms !important }')
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, slow]
        const cancel = [...document.querySelectorAll<HTMLButtonElement>('.confirm-card button')].find((b) => b.textContent === 'Cancel')!
        cancel.click()
        for (const key of Object.keys(localStorage)) if (key.startsWith('outbox:send:')) localStorage.removeItem(key)
      })
      await desk.waitForTimeout(700)
      expect(await question(desk).count()).toBe(1)
    } else await question(desk).getByRole('button', { name: 'Cancel' }).click()
    hold = false
    release.forEach((go) => go())
    await question(desk).waitFor({ state: 'detached' })
    await expect.poll(() => wordsOf(general), { timeout: 60_000 }).toContain(text)
    await desk.waitForTimeout(2000)
    expect(closed(), text).toBe(false)
    await desk.context().unroute(blocked)
  }
  await Promise.all([desk, phone].map((p) => p.context().close()))
}, 200_000)

test.skipIf(!ready)('while no device can reach the hub it is not offered, and it comes back by itself', async () => {
  if (closed()) await openAgain()
  const desk = await window('computer')
  let needs: string | null = 'network'
  await desk.context().route((url) => url.pathname === '/client/setup/local-access', (r) => r.fulfill({ json: { state: 'open', here: true, confirm: false, restarts: true, needs, device: { id: 'x', name: 'phone' }, opens_at: null } }))
  await level(desk, here())
  await desk.getByText("Your devices can't reach this hub right now. Is Tailscale on?").waitFor()
  expect(await press(desk).count()).toBe(0)
  await shot(desk, 'no-network-computer')
  needs = null
  await press(desk).waitFor({ timeout: 15_000 })
  await desk.context().close()
}, 100_000)
