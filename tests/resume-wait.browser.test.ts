// A run waiting a minute or more to retry, in headless Chromium. Kimaki puts "Retry now" and a
// "Switch model" select (both `run-resume:<attempt>:wait`) on the retry line, with "How to log in"
// first when the login is the cause. The run does no work until then, so the row reads red as a
// failure, with when it retries as badges; its thread is marked failed in the list. Once the
// controls go, the line says when the retry was set for.
//
// WAIT_DIST   another build's web/dist, drawn with the same data for pairs (checks skipped)
// WAIT_SHOTS  a folder for stills: <stage>-<scene>-<width>.png
// WAIT_STAGE  the stage name in the stills (default: branch)
// WAIT_THEME  "dark" to draw the stills in the Dark theme

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type Interaction, type Message, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, listedThread, pairedDevice, startTestHub, visit } from './helpers.ts'

const other = process.env['WAIT_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['WAIT_SHOTS']
const stage = process.env['WAIT_STAGE'] ?? 'branch'
const og = process.env['WAIT_THEME'] === 'dark'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

const ZONE = 'Europe/London'
const LIMIT = "This request would exceed your account's rate limit. Please try again later."
const REFUSED = 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?'
// 58h 39m from now, on a whole minute.
const AT = Math.ceil((Date.now() + (58 * 60 + 39) * 60_000) / 60_000) * 60
const markup = (error: string, attempt = 2) => `-# retrying <t:${AT}:R>, at <t:${AT}:f> (attempt ${attempt}): ${error}`
const written = (error: string) => `-# retrying in 58h 39m, at ${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(AT * 1000)).replace(',', '')} UTC (attempt 2): ${error}`
const EXPLAINED = '-# It retries by itself at that time. Retry now, or carry on with another model.'
const retries = (n: number, from = 2) => Array.from({ length: n }, (_, i) => `-# retrying in ${Math.min(2 ** (i + 1), 30)}s (attempt ${i + from}): ${REFUSED}`)
const button = (custom_id: string, label: string, style = 2) => ({ type: 2, style, label, custom_id })
const row = (...components: object[]) => ({ type: 1, components })
const MODELS = [
  { label: 'GPT-5.2', value: 'openai/gpt-5.2' },
  { label: 'Gemini 3 Pro', value: 'google/gemini-3-pro' },
  { label: 'Kimi K2', value: 'moonshot/kimi-k2' },
]
const waitControls = (attempt: string) => [row(button(`run-resume:${attempt}:wait`, 'Retry now', 1)), row({ type: 3, custom_id: `run-resume:${attempt}:wait`, placeholder: 'Switch model', options: MODELS })]

type Post = string | { content: string; components: object[] }
const SCENES: Record<string, Post[]> = {
  // Waiting, the time as markup: the row the owner sees most.
  markup: [
    'Writing the release notes from the hub commits.',
    '-# ┣ shell _List the hub commits since the last tag_',
    { content: `${markup(LIMIT)}\n${EXPLAINED}`, components: waitControls('w1') },
  ],
  // Waiting, the time written as text by an older bot: shown as written.
  plain: [
    'Writing the release notes from the hub commits.',
    '-# ┣ shell _List the hub commits since the last tag_',
    { content: `${written(LIMIT)}\n${EXPLAINED}`, components: waitControls('w2') },
  ],
  // Waiting because the login expired: How to log in comes first.
  login: [
    'Writing the release notes from the hub commits.',
    '-# ┣ shell _List the hub commits since the last tag_',
    { content: `${markup('Token refresh failed: 401 Unauthorized. The refresh token is expired or revoked.')}\n${EXPLAINED}`, components: [row(button('run-resume:w3:login', 'How to log in'), button('run-resume:w3:wait', 'Retry now', 1)), row({ type: 3, custom_id: 'run-resume:w3:wait', placeholder: 'Switch model', options: MODELS })] },
  ],
  // Spent: retried now, and switched to another model.
  retried: [
    'Writing the release notes from the hub commits.',
    '-# ┣ shell _List the hub commits since the last tag_',
    `${markup(LIMIT)}\n-# Retried now by Sam`,
    'Back on it. The hub has 14 commits since the last tag.',
  ],
  switched: [
    'Writing the release notes from the hub commits.',
    '-# ┣ shell _List the hub commits since the last tag_',
    `${markup(LIMIT)}\n-# Switched to GPT-5.2 by Sam`,
    'Back on it with GPT-5.2. The hub has 14 commits since the last tag.',
  ],
  // Retried by itself: only the retry line stays.
  auto: [
    'Writing the release notes from the hub commits.',
    '-# ┣ shell _List the hub commits since the last tag_',
    markup(LIMIT),
    'Back on it. The hub has 14 commits since the last tag.',
  ],
  // A long wait that retried by itself, then short retries and a failure: one fold.
  fold: [
    'Writing the release notes from the hub commits.',
    markup(LIMIT),
    ...retries(9, 3),
    `-# ✗ ${REFUSED}`,
  ],
  // Its hour is long past and the chat went on, but a bot that was stopped left the controls standing.
  left: [
    'Writing the release notes from the hub commits.',
    { content: `${markup(LIMIT).replaceAll(String(AT), String(AT - 14 * 86_400))}\n${EXPLAINED}`, components: waitControls('w4') },
    'Back on it. The hub has 14 commits since the last tag.',
  ],
  // Short retries before a failure still fold as before.
  short: [
    'Writing the release notes from the hub commits.',
    ...retries(10),
    { content: `-# ✗ ${REFUSED}`, components: [row(button('run-resume:a7:network', 'Resume'))] },
  ],
}

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, bot: Client
const rooms: Record<string, { channel: TextChannel; url: string; last: Message; ids: string[] }> = {}

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub, 'desktop')
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  for (const [name, posts] of Object.entries(SCENES)) {
    const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
    const channel = (await bot.channels.fetch(id)) as TextChannel
    const sent: Message[] = []
    for (const post of posts) sent.push(await channel.send(post as never))
    rooms[name] = { channel, url: `${owner.origin}/#/c/${id}`, last: sent.at(-1)!, ids: sent.map((m) => m.id) }
  }
  // A thread whose run waits to retry, for its mark in the channel list.
  const parent = (await bot.channels.fetch((await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'sessions' } })).id)) as TextChannel
  const thread = await parent.threads.create({ name: 'Write the release notes' })
  await t.hub.twin.simulateUserMessage({ channelId: thread.id, userId: t.config.ownerUserId, content: 'Write the release notes from the hub commits' })
  const waiting = await thread.send({ content: `${markup(LIMIT)}\n${EXPLAINED}`, components: waitControls('w9') } as never)
  rooms['thread'] = { channel: parent, url: `${owner.origin}/#/c/${thread.id}`, last: waiting, ids: [waiting.id] }
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

const pages = new Map<number, { page: Page; context: BrowserContext }>()
async function view(width: number, height: number, scene: string): Promise<Page> {
  let open = pages.get(width)
  if (!open) {
    const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce', locale: 'en-GB', timezoneId: ZONE })
    await context.clock.install()
    const p = await context.newPage()
    p.setDefaultTimeout(8000)
    if (og) await p.addInitScript(() => localStorage.setItem('theme', 'dark'))
    const cdp = await context.newCDPSession(p)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
    await p.goto(new URL(rooms[scene]!.url).origin)
    await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`wait ${width}`))
    await p.getByText('Pair this device', { exact: true }).click()
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    open = { page: p, context }
    pages.set(width, open)
  }
  const p = open.page
  await visit(p, rooms[scene]!.url)
  await p.locator(`#m-${rooms[scene]!.last.id}`).waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}

const shoot = async (p: Page, scene: string, width: number) => {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  await p.mouse.move(0, 0)
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${stage}-${scene}-${width}.png`), animations: 'disabled', caret: 'hide' })
}

const day = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(AT * 1000)).replace(/,/g, '')
const WAITING = 'It retries by itself then. Retry now, or carry on with another model.'

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`a waiting run reads as one red row, and its settled line says when it was set for, at ${width}px`, async () => {
    for (const scene of Object.keys(SCENES)) {
      const p = await view(width, height, scene)
      if (!other) {
        const ids = rooms[scene]!.ids
        const live = ['markup', 'plain', 'login'].includes(scene)
        const line = p.locator(`#m-${ids[2]}`)
        if (live) {
          const resume = line.locator('.resume-row.resume-wait')
          await resume.waitFor()
          // Red, as a failure: the message's red band, a red clock and headline.
          expect(await line.evaluate((el) => el.classList.contains('failed'))).toBe(true)
          expect(await resume.locator('.resume-when-label').innerText()).toBe('Retrying')
          expect(await resume.locator('.wait-badge').allInnerTexts()).toEqual(scene === 'plain' ? ['in 58h 39m', written('').match(/at (.+) \(attempt/)![1], 'attempt 2'] : scene === 'login' ? ['in 2d 11h', day, 'attempt 2', 'login expired'] : ['in 2d 11h', day, 'attempt 2'])
          expect(await resume.locator('.resume-why').innerText()).toBe(scene === 'login' ? "The model's login expired. Log in again, then Retry now, or carry on with another model." : WAITING)
          // The bot's own explanation for Discord is not repeated, and no control is drawn twice.
          expect(await line.getByText('It retries by itself at that time').count()).toBe(0)
          expect(await line.locator('.action-row').count()).toBe(0)
          // The buttons side by side on one line (stacked on a phone), the select on its own line below.
          const buttons = resume.locator('.resume-buttons .button')
          expect(await buttons.allInnerTexts()).toEqual(scene === 'login' ? ['How to log in', 'Retry now'] : ['Retry now'])
          expect(await resume.locator('.button.success').allInnerTexts()).toEqual([scene === 'login' ? 'How to log in' : 'Retry now'])
          const boxes = await buttons.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))
          const select = (await resume.locator('.resume-select .select-trigger').boundingBox())!
          const actions = (await resume.locator('.resume-actions').boundingBox())!
          expect(select.y).toBeGreaterThanOrEqual(Math.max(...boxes.map((r) => r.bottom)))
          if (width < 768) {
            // Full width on a phone, as every bot button there.
            for (const r of boxes) expect(Math.abs(r.width - actions.width)).toBeLessThanOrEqual(1)
            expect(Math.abs(select.width - actions.width)).toBeLessThanOrEqual(1)
          } else if (boxes.length > 1) expect(boxes[1]!.top).toBe(boxes[0]!.top)
        }
        if (scene === 'retried' || scene === 'switched' || scene === 'auto') {
          expect(await line.locator('.resume-row').count()).toBe(0)
          const settled = line.locator('.settled-wait')
          expect(await settled.innerText()).toMatch(/^Retry set for/)
          expect(await settled.locator('.wait-badge').allInnerTexts()).toEqual([day, 'attempt 2'])
          expect(await settled.innerText()).toContain(` · ${LIMIT}`)
          if (scene !== 'auto') expect(await line.locator('.subtext:not(.settled-wait)').first().innerText()).toBe(scene === 'retried' ? 'Retried now by Sam' : 'Switched to GPT-5.2 by Sam')
          expect(await p.locator('button.retries').count()).toBe(0)
        }
        if (scene === 'fold' || scene === 'short') {
          const fold = p.locator('button.retries')
          expect(await fold.innerText()).toMatch(scene === 'fold' ? /^Retried 10 times\s+ECONNREFUSED/ : /^Retried 10 times\s+ECONNREFUSED/)
          if (scene === 'fold') {
            await fold.click()
            expect(await p.locator('.steps-list .subtext').first().innerText()).toMatch(/^Retry set for[\s\S]+attempt 2[\s\S]*· This request would exceed/)
            await shoot(p, 'fold-open', width)
            await fold.click()
          }
        }
      }
      await shoot(p, scene, width)
    }
  }, 120_000)
}

check('its thread is marked failed in the channel list, as a failed run is', async () => {
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    const p = await view(width, height, 'thread')
    if (width < 768) {
      // The page went from chat to chat by link: Back pops through those first, then the list.
      await expect.poll(async () => {
        if (await p.locator('.sidebar.open').count()) return true
        await p.locator('.chat-header button[aria-label="Channels"]:visible').first().click()
        return false
      }, { timeout: 8000 }).toBe(true)
    }
    // A failed thread is behind its channel's "N older" (LIST-009), which is marked failed: unfolded, its own row is.
    if (!other) await listedThread(p, 'Write the release notes')
    const row = p.locator('.sidebar .channel[data-thread-row]', { hasText: 'Write the release notes' })
    if (!other) await expect.poll(() => row.getAttribute('data-thread-activity')).toBe('failed')
    await shoot(p, 'thread', width)
    if (width < 768) await p.keyboard.press('Escape')
  }
}, 90_000)

check('a wait of long ago with its controls left standing reads as past, on a computer and a phone', async () => {
  if (other) return
  for (const [width, height] of [[1440, 900], [402, 874]] as const) {
    const p = await view(width, height, 'left')
    const row = p.locator(`#m-${rooms['left']!.ids[1]}`)
    await row.locator('.settled-wait').waitFor()
    expect(await row.locator('.resume-wait, button.button, .select-trigger').count()).toBe(0)
    expect(await row.getAttribute('class')).not.toMatch(/needs|failed/)
    expect(await row.innerText()).not.toMatch(/retries by itself|Retrying/)
    await shoot(p, 'left', width)
  }
}, 90_000)

check('the wait stays current, and presses send Retry now, the picked model and How to log in', async () => {
  if (other) return
  const seen: Array<{ id: string; values?: string[] }> = []
  const onClick = (i: Interaction) => {
    if (!i.isButton() && !i.isStringSelectMenu()) return
    seen.push({ id: i.customId, ...(i.isStringSelectMenu() ? { values: i.values } : {}) })
    void fetch(`${t.hub.localUrl}/api/v10/interactions/${i.id}/${i.token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
  }
  bot.on('interactionCreate', onClick)
  try {
    const p = await view(1440, 900, 'markup')

    await p.locator('.resume-wait').getByRole('button', { name: 'Retry now' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:w1:wait' })
    await p.locator('.resume-wait .select-trigger').click()
    await p.getByRole('option', { name: 'GPT-5.2' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:w1:wait', values: ['openai/gpt-5.2'] })
    // The bot spends the line: the row goes, the line says when the retry was set for and who switched.
    await rooms['markup']!.last.edit({ content: `${markup(LIMIT)}\n-# Switched to GPT-5.2 by Sam`, components: [] })
    await p.locator('.resume-wait').waitFor({ state: 'detached' })
    await p.getByText('Switched to GPT-5.2 by Sam').waitFor()
    await p.locator('.settled-wait').waitFor()

    await view(1440, 900, 'login')
    await p.locator('.resume-wait').getByRole('button', { name: 'How to log in' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:w3:login' })
    // The relative time keeps up with the clock.
    const login = p.locator('.resume-wait .resume-when')
    expect(await login.locator('.wait-badge').first().innerText()).toMatch(/^in 2d 1[01]h$/)
    await pages.get(1440)!.context.clock.fastForward('56:00:00')
    await expect.poll(() => login.locator('.wait-badge').first().innerText()).toMatch(/^in 2h \d+m$/)
  } finally {
    bot.off('interactionCreate', onClick)
  }
}, 90_000)
