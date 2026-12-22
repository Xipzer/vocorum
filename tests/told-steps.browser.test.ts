// A finished run's steps, opened: the machine that ran the agent is asked for the whole stretch, so
// the thoughts can be read and the steps without a line in the chat are there (web/src/told-steps.ts).
//
// TOLD_SHOTS a folder for stills
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { snowflakeTime } from '../src/discord/rest.ts'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit, waitFor } from './helpers.ts'

const machine = 'fixture-runner'
const webDir = path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['TOLD_SHOTS']
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>, browser: Browser, bot: Client<true>, token: string
let thread: ThreadChannel, url: string
const asked: Array<Record<string, any>> = []
// What the machine says to its next questions; undefined: it does not answer.
let tell: ((q: Record<string, any>) => { steps: unknown[]; next: string | null }) | undefined
const sent: string[] = []

const hub = (pathname: string, method: string, body: unknown) => fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const at = (n: number) => snowflakeTime(sent[n]!)

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub, 'desktop')
  const minted = await t.hub.store.addBot(machine)
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  bot.on('raw', (p: { t: string; d: Record<string, any> }) => {
    if (p.t !== 'THREAD_STEPS') return
    asked.push(p.d)
    if (tell) void hub(`/hub/steps/${p.d['request']}`, 'PUT', tell(p.d))
  })
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  const parent = (await guild.channels.create({ name: 'footbridge', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  thread = (await parent.threads.create({ name: 'Survey the footbridge' })) as ThreadChannel
  for (const content of [
    'I will check the footbridge survey.',
    '-# thought · 34s · The gate labels come from the survey',
    '-# ┣ shell _Run the map check_ (background)',
    '-# ⨯ The map check was stopped',
    'The map is ready.',
    '-# *main ⋅ 2m 4s ⋅ 12% ⋅ fixture-model*',
  ]) sent.push((await thread.send(content)).id)
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  await hub('/hub/hello', 'POST', { features: ['live', 'thread-steps'] })
  url = `${owner.origin}/#/c/${thread.id}`
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup(); vi.unstubAllEnvs() })

async function view(width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce' })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(new URL(url).origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`told ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, url)
  await p.getByText('The map is ready.').waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}
const shoot = async (p: Page, name: string) => {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled', caret: 'hide' })
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) check(`opened steps are the whole stretch, and a thought can be read, at ${width}px`, async () => {
  asked.length = 0
  const told = [
    { id: 'p/m1/0', at: at(1) - 90, line: '-# thought · 34s · The gate labels come from the survey', text: '**Where the labels come from**\n\nThe map has none, so they must be in the survey.' },
    { id: 't/m1/a', at: at(1) + 1, line: '-# ┣ read _notes/footbridge.md_' },
    { id: 't/m1/b', at: at(1) + 2, line: '-# ┣ grep _gate_' },
    { id: 't/m1/c', at: at(2) - 1, line: '-# ┣ shell _Run the map check_ (background)' },
  ]
  // In two parts, as a long stretch comes.
  tell = (q) => (q['next'] ? { steps: told.slice(2), next: null } : { steps: told.slice(0, 2), next: `${at(1)}.7` })
  const p = await view(width, height)
  const fold = p.locator('button.steps')
  await expect.poll(() => fold.innerText()).toMatch(/^3 steps/)
  expect(asked).toEqual([])
  await shoot(p, `${width}-closed`)
  await fold.click()
  const rows = p.locator('.steps-list .subtext')
  await expect.poll(() => rows.allInnerTexts()).toEqual([
    expect.stringMatching(/^\s*34s\s*The gate labels come from the survey\s*Show reasoning$/),
    '┣ read notes/footbridge.md',
    '┣ grep gate',
    '┣ shell Run the map check (background)',
    '⨯ The map check was stopped',
  ])
  expect(await fold.innerText()).toMatch(/^5 steps/)
  expect(asked.map((q) => [q['from'], q['to'], q['next']])).toEqual([[at(0), at(4), undefined], [at(0), at(4), `${at(1)}.7`]])
  await p.getByText('Show reasoning').click()
  await p.getByText('The map has none, so they must be in the survey.').waitFor()
  expect(await p.locator('.step-reasoning b').innerText()).toBe('Where the labels come from')
  await shoot(p, `${width}-open`)
  // Folded and opened again: nothing is asked twice.
  await fold.click()
  await fold.click()
  await expect.poll(() => rows.count()).toBe(5)
  expect(asked).toHaveLength(2)
  await p.context().close()
}, 60_000)

check('a machine that says nothing leaves the steps as the chat has them', async () => {
  tell = undefined
  asked.length = 0
  const p = await view(1440, 900)
  const fold = p.locator('button.steps')
  await fold.click()
  await expect.poll(() => asked.length).toBe(1)
  expect(await p.locator('.steps-list .subtext').count()).toBe(3)
  expect(await fold.innerText()).toMatch(/^3 steps/)
  await p.context().close()
}, 60_000)
