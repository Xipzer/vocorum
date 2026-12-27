// Terminal, a page of its own, in a real browser over the private listener with a passkey: each machine's one next
// step, a session opened with a passkey, bytes both ways through a fake machine shell, the red bar, a shell that goes
// on while he looks elsewhere, End, what ran, and on a phone the keys its keyboard has not. The screen's colours are
// the theme's tokens. Needs `pnpm build:web` and a Playwright Chromium.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { NO_CHAT, startTestHub, waitFor } from './helpers.ts'

const NAME = 'hub.home.arpa'
const MACHINE = 'desk'
const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chromiumPath =
  process.env['PLAYWRIGHT_CHROMIUM'] ??
  (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = fs.existsSync(path.join(webDir, 'index.html')) && Boolean(chromiumPath)

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let origin = ''
let botToken = ''
let bot: Client<true>
let relay: WebSocket | null = null
let browser: Browser
let page: Page
// A chat, for when he looks elsewhere.
let elsewhere = ''
let phone: Page
const typed = new Map<number, string>()

function openRelay() {
  relay = new WebSocket(`ws://127.0.0.1:${hub.port}/hub/terminal/relay`, { headers: { authorization: `Bot ${botToken}` } })
  relay.on('message', (raw, binary) => {
    if (binary) {
      const b = raw as Buffer
      const num = b.readUInt32BE(0)
      const input = b.subarray(4).toString()
      typed.set(num, (typed.get(num) ?? '') + input)
      relay!.send(Buffer.concat([b.subarray(0, 4), Buffer.from(input === '\r' ? '\r\n$ ' : input.length > 9999 ? '' : input)]))
      if (input === '\r') relay!.send(JSON.stringify({ t: 'TERMINAL_COMMAND', d: { session: num, line: typed.get(num)!.split('\r').at(-2)!.replace(/\x1b\[[\d;]*[A-Z]|[\x00-\x1f]/g, '').trim().slice(0, 99) } }))
      return
    }
    const m = JSON.parse(String(raw)) as { t: string; d: { session: number } }
    if (m.t === 'TERMINAL_OPEN') {
      relay!.send(JSON.stringify({ t: 'TERMINAL_READY', d: { session: m.d.session } }))
      const prompt = Buffer.alloc(4 + 2)
      prompt.writeUInt32BE(m.d.session, 0)
      prompt.write('$ ', 4)
      relay!.send(prompt)
    }
  })
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir })
  await hub.start()
  origin = `https://${NAME}:${hub.privateListener!.port}`
  const minted = await hub.store.addBot(MACHINE)
  botToken = `${minted.clientId}:${minted.secret}`
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string; d: { on?: boolean } }) => {
    if (p.t === 'TERMINAL_RELAY') openRelay()
    if (p.t === 'TERMINAL_SWITCH') void hello(['terminal-switch', ...(p.d.on ? ['terminal'] : [])])
  })
  const up = once(bot, 'clientReady')
  await bot.login(botToken)
  await up
  // As every Kimaki does, or the hub takes it for one that is still coming back.
  await hello([])
  // The machine's category, as Kimaki makes one: Machines lists those that have one.
  const guild = await bot.guilds.fetch(hub.options.config.guildId)
  const own = await guild.channels.create({ name: MACHINE, type: ChannelType.GuildCategory })
  elsewhere = `#/c/${(await guild.channels.create({ name: 'notes', type: ChannelType.GuildText, parent: own.id })).id}`
  await hub.store.addBot('attic')
  await guild.channels.create({ name: 'attic', type: ChannelType.GuildCategory })

  const cert = new crypto.X509Certificate(fs.readFileSync(hub.privateListener!.files.cert))
  const spki = crypto.createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  browser = await chromium.launch({ executablePath: chromiumPath, args: [`--host-resolver-rules=MAP ${NAME} 127.0.0.1`, `--ignore-certificate-errors-spki-list=${spki}`] })
  page = await device({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  phone = await device({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', hasTouch: true, isMobile: true })
}, 90_000)

async function device(options: Parameters<Browser['newContext']>[0]) {
  const context = await browser.newContext(options)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const p = await context.newPage()
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(origin)
  await p.getByLabel('Pairing code').fill(await hub.store.createPairing(options!.isMobile ? 'phone' : 'chromium'))
  await p.getByText('Pair this device').click()
  await p.locator('.app > .chat').waitFor({ timeout: 15_000 })
  return p
}
// The machine's own switch (`kimaki terminal on` there).
const hello = (features: string[]) => fetch(`${hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
const machineSwitch = (on: boolean) => hello(on ? ['terminal'] : ['machine-log'])
const at = (p: Page) => p.locator('.terminal-page')
const card = (p: Page, name: RegExp) => at(p).getByRole('listitem', { name })
const words = async (l: Locator) => (await l.innerText()).replace(/\s+/g, ' ').trim()
const go = (p: Page, hash: string) => p.evaluate((to) => { location.hash = to }, hash)
const shot = async (p: Page, name: string) => {
  const dir = process.env['FOLD_SHOTS'] && process.env['HUB_SCREENSHOTS']
  if (!dir) return
  const was = await p.evaluate(() => document.documentElement.getAttribute('data-theme'))
  for (const theme of ['vocorum', 'dark', 'light']) {
    await p.evaluate((t) => (t === 'vocorum' ? document.documentElement.removeAttribute('data-theme') : document.documentElement.setAttribute('data-theme', t)), theme)
    await p.waitForTimeout(300)
    await p.screenshot({ path: path.join(dir, `after-terminal-${name}-${theme}.png`) })
  }
  await p.evaluate((was) => (was ? document.documentElement.setAttribute('data-theme', was) : document.documentElement.removeAttribute('data-theme')), was)
}
const said = () => [...typed.values()].at(-1) ?? ''

afterAll(async () => {
  if (!ready) return
  relay?.close()
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('each machine says its one next step, and a session opens with a passkey', async () => {
  await openDashboardTab(page, 'Stats')
  await page.locator('.machines-panel .db-machine').getByRole('button', { name: /^Terminal on desk$/i }).click()
  await at(page).waitFor()
  await expect.poll(() => words(card(page, /attic/i))).toMatch(/Offline/)
  expect(await card(page, /attic/i).getByRole('button').count()).toBe(0)
  const desk = card(page, /desk/i)
  await expect.poll(() => words(desk)).toMatch(/Off Turn on$/)
  // The passkey is what turns it on: this signed-in page itself gets nothing without one.
  expect(await page.evaluate((url) => fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"on":true}' }).then((r) => r.status), `/client/machines/${MACHINE}/terminal`)).toBe(400)
  expect((await hub.store.db.execute('SELECT * FROM terminal_switches')).rows).toEqual([])
  await desk.getByRole('button', { name: /^Turn on/ }).click()
  // On in the hub: the machine's own switch is left, and the page sees it turned on there.
  await expect.poll(() => words(desk)).toMatch(/On in the hub\. Run this on Desk too · Turn off kimaki terminal on$/)
  await desk.getByRole('button', { name: 'Copy kimaki terminal on' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('kimaki terminal on')
  // What a new person has to know before the first press.
  const rules = await words(at(page).locator('.tm-rules'))
  for (const said of [/full shell/, /other devices are told/, /15 minutes without typing/, /kept until you remove it/]) expect(rules).toMatch(said)
  await shot(page, 'setup-desktop')
  await machineSwitch(true)
  await expect.poll(() => words(desk), { timeout: 10_000 }).toMatch(/Ready · Turn off Open$/)
  await desk.getByRole('button', { name: /^Open on/ }).click()
  await at(page).getByRole('status').filter({ hasText: /^Live shell on desk\s*2h left/i }).waitFor()
  await at(page).locator('.xterm-rows', { hasText: '$' }).waitFor()
  await page.keyboard.type('ls')
  await page.keyboard.press('Enter')
  await waitFor(() => said().includes('ls\r'))
}, 60_000)

test.skipIf(!ready)("the shell's keys are the shell's: Ctrl+F, Ctrl+K, Escape and Alt with an arrow; copy and paste as in a terminal", async () => {
  await page.keyboard.press('Control+f'); await page.keyboard.press('Control+k'); await page.keyboard.press('Escape'); await page.keyboard.press('Alt+ArrowLeft')
  await waitFor(() => said().endsWith('\x06\x0b\x1b\x1b[1;3D') || said().endsWith('\x06\x0b\x1b\x1bb'))
  expect(await page.locator('.search-panel, .switcher').count()).toBe(0)
  expect(await page.evaluate(() => location.hash)).toBe('#/x/terminal')
  await page.evaluate(() => navigator.clipboard.writeText('echo pasted'))
  await page.keyboard.press('Control+v')
  await waitFor(() => said().endsWith('echo pasted'))
  await page.keyboard.press('Enter')
  // More than the hub takes in one frame.
  await page.evaluate(() => navigator.clipboard.writeText('é'.repeat(2_500_000)))
  await page.keyboard.press('Control+v')
  await waitFor(() => said().endsWith('é'.repeat(9)) && said().length >= 2_500_000)
  await page.keyboard.type('.')
  await waitFor(() => said().endsWith('.'))
  expect(await at(page).locator('.tm-left').first().innerText()).toMatch(/left$/)
  await page.keyboard.press('Enter')
}, 30_000)

test.skipIf(!ready)('it goes on while he looks elsewhere: a red mark in the list with the way back and End', async () => {
  const mark = page.locator('.sidebar').getByRole('group', { name: 'Terminal' })
  expect(await mark.count()).toBe(0)
  await go(page, elsewhere)
  await mark.waitFor()
  expect(await words(mark)).toMatch(/^Live shell on desk 2h left End$/i)
  // The channel list ends above it, and it stands clear of his own bar.
  const [m, bar] = [(await mark.boundingBox())!, (await page.locator('.sidebar > .user-panel').boundingBox())!]
  expect(m.y + m.height).toBeLessThanOrEqual(bar.y)
  await shot(page, 'elsewhere-desktop')
  // Bytes that come meanwhile are there when he is back.
  const num = [...typed.keys()].at(-1)!, frame = Buffer.concat([Buffer.alloc(4), Buffer.from('\r\nbuild done\r\n$ ')])
  frame.writeUInt32BE(num, 0)
  relay!.send(frame)
  await mark.getByRole('button', { name: /^Live shell/ }).click()
  await at(page).locator('.xterm-rows', { hasText: 'build done' }).waitFor()
  await page.keyboard.type('pwd')
  await page.keyboard.press('Enter')
  await waitFor(() => said().includes('pwd\r'))
  await shot(page, 'live-desktop')
  // The list folded away: the mark is still in sight, with its End.
  await go(page, elsewhere)
  await mark.waitFor()
  await page.keyboard.press('Control+b')
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset['sideCollapsed'])).toBe('true')
  await page.waitForTimeout(400)
  for (const b of await mark.getByRole('button').all()) { const box = (await b.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(72); expect(box.width).toBeGreaterThanOrEqual(24) }
  await shot(page, 'folded-desktop')
  await page.keyboard.press('Control+b')
  await mark.getByRole('button', { name: /^Live shell/ }).click()
}, 60_000)

test.skipIf(!ready)("the screen's colours are the theme's tokens and follow a theme change", async () => {
  // xterm paints its theme's background on its scrolling element.
  const viewport = at(page).locator('.xterm-scrollable-element')
  await viewport.waitFor()
  const bg = () => viewport.evaluate((el) => getComputedStyle(el).backgroundColor)
  const token = (name: string) =>
    page.evaluate((n) => {
      const probe = document.body.appendChild(document.createElement('i'))
      probe.style.backgroundColor = `var(${n})`
      const value = getComputedStyle(probe).backgroundColor
      probe.remove()
      return value
    }, name)
  // With no theme saved the app is in Dark, which has a colour for code.
  expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark')
  const dark = await token('--code-bg')
  await expect.poll(bg).toBe(dark)
  // Ours has no --code-bg: the screen is on --bg-3, as a code block is.
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
  expect(await token('--bg-3')).not.toBe(dark)
  await expect.poll(bg).toBe(await token('--bg-3'))
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await expect.poll(bg).toBe(dark)
}, 30_000)

test.skipIf(!ready)('what the hub itself lacks is said once, not on every machine', async () => {
  const p = await page.context().newPage()
  await p.route('**/client/machines/*/terminal', (r) => r.fulfill({ json: { hub_on: false, machine_on: false, online: true, level_ok: false, level_commands: ['vocorum config set localAccess off', 'vocorum restart'], session: null } }))
  await p.goto(`${origin}/#/x/terminal`)
  await card(p, /desk/i).getByRole('button', { name: /^Turn on for/ }).waitFor()
  await at(p).getByText(`First, every browser has to pair with this hub. On the hub's computer, run:`).waitFor()
  expect(await at(p).getByText(/security level/).count()).toBe(0)
  // The app knows a machine is away before the hub's own list of streams does.
  expect(await words(card(p, /attic/i))).toMatch(/Offline$/)
  await shot(p, 'level-desktop')
  // This hub was started by hand, so nothing would start it again after a press: the commands stand there to be copied.
  for (const text of ['vocorum config set localAccess off', 'vocorum restart']) expect(await at(p).getByRole('button', { name: `Copy ${text}` }).count()).toBe(1)
  expect(await at(p).getByRole('button', { name: 'Ask every browser to pair' }).count()).toBe(0)
  await p.close()
}, 30_000)

test.skipIf(!ready)('a computer that can have no terminal is offered nothing: no Turn on, no passkey, no command, one line that says why', async () => {
  const p = await page.context().newPage()
  const asked: string[] = []
  await p.route('**/client/machines/*/terminal**', (r) => {
    asked.push(`${r.request().method()} ${new URL(r.request().url()).pathname}`)
    // On a hub that lacks the level too.
    return r.fulfill({ json: { hub_on: false, machine_on: false, missing: 'admin', online: true, level_ok: false, level_commands: ['vocorum setup'], session: null } })
  })
  await p.goto(`${origin}/#/x/terminal`)
  await expect.poll(() => words(card(p, /desk/i))).toMatch(/Desk Not while Kimaki runs as administrator there$/i)
  expect(await card(p, /desk/i).getByRole('button').count()).toBe(0)
  // Nor is he led to have every browser pair for it.
  expect(await at(p).getByText(/First, every browser/).count()).toBe(0)
  expect(asked.filter((a) => !a.startsWith('GET'))).toEqual([])
  await shot(p, 'windows-desktop')
  await p.close()
}, 30_000)

test.skipIf(!ready)('End ends it at once, and What ran keeps the commands', async () => {
  await at(page).getByRole('button', { name: /^End the shell/ }).click()
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).waitFor()
  expect(await page.locator('.xterm').count()).toBe(0)
  await at(page).getByRole('button', { name: 'What ran' }).click()
  const record = at(page).getByRole('list', { name: 'What ran' })
  await expect.poll(async () => (await record.locator('code').allTextContents()).includes('pwd')).toBe(true)
  await expect.poll(() => record.innerText()).toContain('Ended from the app')
  await shot(page, 'record-desktop')
  // Each session has one Remove. It asks once, and Cancel leaves everything.
  const remove = record.getByRole('button', { name: /^Remove the session of/ })
  expect(await remove.count()).toBe(1)
  const question = page.getByRole('dialog', { name: 'Remove this session?' })
  await remove.click()
  await question.getByText('Its nightly backups can keep it up to five weeks.').waitFor()
  await shot(page, 'record-remove-desktop')
  await question.getByRole('button', { name: 'Cancel' }).click()
  await question.waitFor({ state: 'detached' })
  expect(await record.locator('code').count()).toBeGreaterThan(0)
  await remove.click()
  await question.getByRole('button', { name: 'Remove' }).click()
  await at(page).getByText('Nothing has run yet').waitFor()
  await question.waitFor({ state: 'detached' })
  await at(page).getByRole('button', { name: 'What ran' }).click()
}, 30_000)

test.skipIf(!ready)('a new version of the app waits for the shell: nothing that runs in it is cut off, and the app moves once it has ended', async () => {
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  await at(page).locator('.xterm-rows', { hasText: '$' }).waitFor()
  const entry = () => page.locator('script[type="module"][src^="/assets/"]').getAttribute('src')
  const old = (await entry())!, loads: string[] = []
  const load = () => loads.push('load')
  page.on('load', load)
  const next = (html: string) => html.replace(old, old.replace(/\.js$/, '-next.js'))
  // The hub has a new build; the page learns of it as its connection comes back.
  await page.route((url) => url.pathname === '/', async (r) => r.request().resourceType() === 'fetch' ? r.fulfill({ contentType: 'text/html', body: next(fs.readFileSync(path.join(webDir, 'index.html'), 'utf8')) }) : r.fallback())
  const look = async (hidden: boolean) => {
    await page.evaluate((on) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (on ? 'hidden' : 'visible') })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await page.waitForTimeout(500)
  }
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname === '/' && r.request().resourceType() === 'fetch', { timeout: 20_000 })
  for (const c of hub.events['sockets'].keys()) (c as unknown as { close: (code?: number) => void }).close(4000)
  await asked
  await look(true)
  await look(false)
  expect(loads).toEqual([])
  await page.keyboard.type('still')
  await waitFor(() => said().endsWith('still'))
  await at(page).getByRole('button', { name: /^End the shell/ }).click()
  await look(true)
  await expect.poll(() => loads).toEqual(['load'])
  page.off('load', load)
  await page.unroute((url) => url.pathname === '/')
}, 60_000)

test.skipIf(!ready)('phone: the header is the red bar, the row of keys types what its keyboard has not, and the mark is under other headers', async () => {
  // A phone opens on the list of channels, over any page: a link opens the page itself.
  await phone.goto(`${origin}/#/x/terminal`)
  await phone.reload()
  const desk = card(phone, /desk/i)
  await desk.getByRole('button', { name: /^Open on/ }).waitFor()
  expect(await at(phone).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await shot(phone, 'setup-phone')
  // What ran, with its Remove: on the screen, on the line of the session's end, and as large under a finger as a button is.
  await at(phone).getByRole('button', { name: 'What ran' }).tap()
  const remove = at(phone).getByRole('button', { name: /^Remove the session of/ }).first(), question = phone.getByRole('dialog', { name: 'Remove this session?' })
  await remove.waitFor()
  expect(await at(phone).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  const place = (await remove.boundingBox())!, time = (await at(phone).locator('.tm-record > li .num').first().boundingBox())!
  expect(place.x + place.width).toBeLessThanOrEqual(390 - 16 + 1)
  expect(time.height).toBeLessThanOrEqual(21)
  expect(Math.abs(place.y + place.height / 2 - (time.y + time.height / 2))).toBeLessThanOrEqual(2)
  await shot(phone, 'record-phone')
  await phone.touchscreen.tap(place.x + place.width / 2, place.y + place.height + 8)
  await question.waitFor()
  await shot(phone, 'record-remove-phone')
  await question.getByRole('button', { name: 'Cancel' }).tap()
  await question.waitFor({ state: 'detached' })
  await at(phone).getByRole('button', { name: 'What ran' }).tap()
  await desk.getByRole('button', { name: /^Open on/ }).tap()
  const keys = at(phone).getByRole('toolbar', { name: 'Terminal keys' })
  await keys.waitFor()
  const header = at(phone).locator('.chat-header')
  expect(await words(header.locator('.chat-titles'))).toMatch(/^Live shell on desk 2h left$/i)
  await at(phone).locator('.xterm-rows', { hasText: '$' }).waitFor()
  await at(phone).locator('.tm-screen').tap()
  typed.clear()
  for (const key of ['tab', 'esc', 'Pipe', 'Up']) await keys.getByRole('button', { name: key, exact: true }).tap()
  await expect.poll(() => said()).toBe('\t\x1b|\x1b[A')
  // Ctrl holds for one key.
  await keys.getByRole('button', { name: 'ctrl', exact: true }).tap()
  expect(await keys.getByRole('button', { name: 'ctrl', exact: true }).getAttribute('aria-pressed')).toBe('true')
  await phone.keyboard.type('cd')
  await expect.poll(() => said()).toBe('\t\x1b|\x1b[A\x03d')
  expect(await keys.getByRole('button', { name: 'ctrl', exact: true }).getAttribute('aria-pressed')).toBe('false')
  // The keys leave the field its focus, so the keyboard stays; all are in reach, and the screen ends above them.
  expect(await phone.evaluate(() => document.activeElement?.closest('.tm-host') !== null)).toBe(true)
  for (const b of await keys.getByRole('button').all()) { const box = (await b.boundingBox())!; expect(box.width).toBeGreaterThanOrEqual(26); expect(box.x + box.width).toBeLessThanOrEqual(390) }
  const [s, k] = [(await at(phone).locator('.tm-screen').boundingBox())!, (await keys.boundingBox())!]
  expect(s.y + s.height).toBeLessThanOrEqual(k.y + 1)
  await shot(phone, 'live-phone')
  await go(phone, elsewhere)
  const mark = phone.locator('.app > .chat > .shell-mark')
  await mark.waitFor()
  const [m, h, body] = [(await mark.boundingBox())!, (await phone.locator('.app > .chat > .chat-header').boundingBox())!, (await phone.locator('.app > .chat .messages').boundingBox())!]
  expect(m.y).toBeGreaterThanOrEqual(h.y + h.height)
  expect(body.y).toBeGreaterThanOrEqual(m.y + m.height)
  await shot(phone, 'elsewhere-phone')
  await mark.getByRole('button', { name: /^End the shell/ }).tap()
  await mark.waitFor({ state: 'detached' })
}, 60_000)

test.skipIf(!ready)('a reload, a lost network and a closed app find the shell again as it was; a second window leaves it alone', async () => {
  await go(page, '#/x/terminal')
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  const screen = at(page).locator('.xterm-rows')
  await screen.filter({ hasText: '$' }).waitFor()
  await page.keyboard.type('echo kept')
  await page.keyboard.press('Enter')
  await screen.filter({ hasText: 'echo kept' }).waitFor()
  const left = () => at(page).locator('.tm-left').first().innerText()
  // Another window of his does not take it.
  const second = await page.context().newPage()
  await second.goto(`${origin}/#/x/terminal`)
  await card(second, /desk/i).filter({ hasText: /Open on/ }).waitFor()
  expect(await second.locator('.shell-mark').count()).toBe(0)
  await second.close()
  await page.reload()
  await screen.filter({ hasText: 'echo kept' }).waitFor()
  await at(page).locator('.tm-screen').click()
  await page.keyboard.type('again')
  await screen.filter({ hasText: 'again' }).waitFor()
  // The network goes: it says so, and is back by itself with what the shell showed meanwhile.
  await page.context().setOffline(true)
  for (const s of (hub.terminal as unknown as { sessions: Map<string, { client: { terminate(): void } | null }> }).sessions.values()) s.client?.terminate()
  await expect.poll(left).toBe('Reconnecting')
  await shot(page, 'away-desktop')
  await page.context().setOffline(false)
  await expect.poll(left, { timeout: 15_000 }).toMatch(/left$/)
  await screen.filter({ hasText: 'again' }).waitFor()
  await page.keyboard.type('!')
  await screen.filter({ hasText: 'again!' }).waitFor()
  // Ended from here it is gone, also for the next start.
  await at(page).getByRole('button', { name: /^End the shell/ }).first().click()
  await card(page, /desk/i).filter({ hasText: 'Ready' }).waitFor()
  await page.reload()
  await card(page, /desk/i).filter({ hasText: 'Ready' }).waitFor()
}, 60_000)

test.skipIf(!ready)('what the shell showed is drawn again, and what a program asked the terminal then is not answered again', async () => {
  await go(page, '#/x/terminal')
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  const screen = at(page).locator('.xterm-rows')
  await screen.filter({ hasText: '$' }).waitFor()
  // A program asks the terminal what it is, as editors and shells do: it is told once.
  const show = (text: string) => {
    const frame = Buffer.concat([Buffer.alloc(4), Buffer.from(text)])
    frame.writeUInt32BE([...typed.keys()].at(-1)!, 0)
    relay!.send(frame)
  }
  await page.keyboard.type('vi')
  await expect.poll(said).toBe('vi')
  const [held] = [...(hub.terminal as unknown as { sessions: Map<string, { lastInput: number }> }).sessions.values()], typedAt = held!.lastInput
  show('\x1b[c')
  await expect.poll(said).toMatch(/^vi\x1b\[\?[\d;]+c$/)
  // Nor is that answer a key of his: the 15 minutes run on.
  expect(held!.lastInput).toBe(typedAt)
  const once = said()
  await page.reload()
  await screen.filter({ hasText: 'vi' }).waitFor()
  await at(page).locator('.tm-screen').click()
  await page.keyboard.type('x')
  await expect.poll(said).toBe(`${once}x`)
  // Without a reload too.
  for (const s of (hub.terminal as unknown as { sessions: Map<string, { client: { terminate(): void } | null }> }).sessions.values()) s.client?.terminate()
  await expect.poll(async () => { await page.keyboard.type('y'); return said().includes('y') }, { timeout: 15_000 }).toBe(true)
  expect(said().replace(/y+$/, '')).toBe(`${once}x`)
  await at(page).getByRole('button', { name: /^End the shell/ }).first().click()
  await card(page, /desk/i).filter({ hasText: 'Ready' }).waitFor()
}, 60_000)

test.skipIf(!ready)('two windows never take a shell from each other in turns', async () => {
  await go(page, '#/x/terminal')
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  await at(page).locator('.xterm-rows').filter({ hasText: '$' }).waitFor()
  await page.keyboard.type('vi')
  await expect.poll(said).toBe('vi')
  const sessions = (hub.terminal as unknown as { sessions: Map<string, { client: { terminate(): void } | null }> }).sessions
  const cut = () => { for (const s of sessions.values()) s.client?.terminate() }
  // This window loses its network just as another one starts: that one has the shell now, and keeps it.
  const second = await page.context().newPage()
  await second.goto(`${origin}/#/x/terminal`)
  await card(second, /desk/i).filter({ hasText: /Open on/ }).waitFor()
  await page.route('**/terminal/back', (route) => route.abort())
  cut()
  await expect.poll(() => at(page).locator('.tm-left').first().innerText()).toBe('Reconnecting')
  await second.reload()
  await at(second).locator('.xterm-rows').filter({ hasText: 'vi' }).waitFor()
  await page.unroute('**/terminal/back')
  await page.waitForTimeout(8000)
  const backs = async () => Number((await hub.store.db.execute("SELECT COUNT(*) AS n FROM terminal_audit WHERE text = 'back'")).rows[0]!['n'])
  const before = await backs()
  await page.waitForTimeout(2000)
  expect(await backs()).toBe(before)
  expect(before).toBeLessThan(10)
  const [mine, others] = [await at(page).innerText(), await at(second).innerText()]
  expect([mine, others].filter((w) => w.includes('It goes on in another window'))).toHaveLength(1)
  // The window that has it finds it again after a reload.
  const holder = mine.includes('It goes on in another window') ? second : page
  await holder.reload()
  await at(holder).locator('.xterm-rows').filter({ hasText: 'vi' }).waitFor()
  await at(holder).getByRole('button', { name: /^End the shell/ }).first().click()
  await second.close()
  await page.reload()
  await card(page, /desk/i).filter({ hasText: 'Ready' }).waitFor()
}, 60_000)

test.skipIf(!ready)('End while the hub cannot be reached is said until the hub has heard it, over a reload too', async () => {
  await go(page, '#/x/terminal')
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  await at(page).locator('.xterm-rows').filter({ hasText: '$' }).waitFor()
  const sessions = (hub.terminal as unknown as { sessions: Map<string, { client: { terminate(): void } | null }> }).sessions
  await page.route('**/client/machines/*/terminal**', (route) => route.abort())
  await page.route('**/client/machines/*/terminal/**', (route) => route.abort())
  for (const s of sessions.values()) s.client?.terminate()
  await expect.poll(() => at(page).locator('.tm-left').first().innerText()).toBe('Reconnecting')
  await at(page).getByRole('button', { name: /^End the shell/ }).first().click()
  await card(page, /desk/i).filter({ hasText: 'The shell ends once the hub hears of it' }).waitFor()
  await shot(page, 'ending-desktop')
  await page.reload()
  await card(page, /desk/i).filter({ hasText: 'The shell ends once the hub hears of it' }).waitFor()
  expect(sessions.size).toBe(1)
  await page.unroute('**/client/machines/*/terminal**')
  await page.unroute('**/client/machines/*/terminal/**')
  await expect.poll(() => sessions.size, { timeout: 15_000 }).toBe(0)
  await card(page, /desk/i).filter({ hasText: 'Ready' }).waitFor()
  expect(await page.locator('.xterm').count()).toBe(0)
  expect(await page.evaluate(() => localStorage.getItem('ending-shells'))).toBeNull()
}, 60_000)

test.skipIf(!ready)('End that the hub refuses is answered: it is not asked again, and nothing stands on the card', async () => {
  await go(page, '#/x/terminal')
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  await at(page).locator('.xterm-rows').filter({ hasText: '$' }).waitFor()
  let asked = 0
  await page.route('**/terminal/close', (route) => { asked++; return route.fulfill({ status: 403, json: { error: 'Only the owner' } }) })
  await at(page).getByRole('button', { name: /^End the shell/ }).first().click()
  await card(page, /desk/i).filter({ hasText: 'Ready' }).waitFor()
  await page.waitForTimeout(1500)
  expect(asked).toBe(1)
  expect(await page.evaluate(() => localStorage.getItem('ending-shells'))).toBeNull()
  await page.unroute('**/terminal/close')
}, 60_000)

test.skipIf(!ready)('a reload while the machine is on its way back to the hub asks until the shell is there', async () => {
  await go(page, '#/x/terminal')
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  await at(page).locator('.xterm-rows').filter({ hasText: '$' }).waitFor()
  await page.keyboard.type('make')
  await expect.poll(said).toBe('make')
  let asked = 0
  await page.route('**/terminal/back', (route) => (++asked < 3 ? route.fulfill({ status: 503, json: { error: 'The machine is on its way back' } }) : route.fallback()))
  await page.reload()
  await card(page, /desk/i).filter({ hasText: 'Reconnecting' }).waitFor()
  await at(page).locator('.xterm-rows').filter({ hasText: 'make' }).waitFor()
  expect(asked).toBe(3)
  await page.unroute('**/terminal/back')
  await at(page).getByRole('button', { name: /^End the shell/ }).first().click()
  await card(page, /desk/i).filter({ hasText: 'Ready' }).waitFor()
}, 60_000)

test.skipIf(!ready)('a shell that ends by itself says why wherever he is, and its screen stays to be read', async () => {
  await go(page, '#/x/terminal')
  await card(page, /desk/i).getByRole('button', { name: /^Open on/ }).click()
  await at(page).locator('.xterm-rows', { hasText: '$' }).waitFor()
  await go(page, elsewhere)
  await page.locator('.sidebar > .shell-mark').waitFor()
  await hub.terminal.sweep(performance.now() + 16 * 60_000)
  await page.getByText(/^The shell on desk ended\. Ended after 15 minutes without input\.$/i).waitFor()
  await expect.poll(() => page.locator('.sidebar > .shell-mark').count()).toBe(0)
  await go(page, '#/x/terminal')
  await at(page).getByRole('status').filter({ hasText: /Ended on desk\s*Ended after 15 minutes without input/i }).waitFor()
  await at(page).locator('.xterm-rows', { hasText: '$' }).waitFor()
  await at(page).getByRole('button', { name: 'Close', exact: true }).last().click()
  await card(page, /desk/i).waitFor()
}, 30_000)

test.skipIf(!ready)('where the machine takes it, one Turn on is enough: nothing is left to run there', async () => {
  await hello(['terminal-switch'])
  await go(page, NO_CHAT)
  const desk = card(page, /desk/i)
  // On in the hub from before, off on the machine: still one step, and no command.
  await expect.poll(() => words(desk), { timeout: 10_000 }).toMatch(/On in the hub only · Turn off Turn on$/)
  await desk.getByRole('button', { name: /^Turn on/ }).click()
  await expect.poll(() => words(desk), { timeout: 10_000 }).toMatch(/Ready · Turn off Open$/)
  await desk.getByRole('button', { name: /^Turn off/ }).click()
  await expect.poll(() => words(desk), { timeout: 10_000 }).toMatch(/Off Turn on$/)
}, 60_000)
