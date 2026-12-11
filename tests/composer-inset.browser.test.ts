// The message box's row of buttons has one inset all round: the first button (+) and the last one
// (the mic, Send, or the last of the ways to send) are centred as far from the box's left and right
// edges as from its top and bottom, in every state (empty, with text, recording, with the ways of a
// busy agent's thread) on a desktop and a phone. Measured on the button's centre, so a 36pt Send in
// its 44pt slot counts as its slot.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, pairedDevice, startTestHub, visit, waitFor, type TestDevice } from './helpers.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let bot: Client<true>
let token: string
let owner: TestDevice
let browser: Browser
let busy: ThreadChannel
let plain: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  const empty = path.join(t.paths.root, 'no-kimaki')
  fs.mkdirSync(empty)
  process.env['VOCORUM_KIMAKI_DIRS'] = empty
  process.env['VOCORUM_SYSTEMCTL'] = '/bin/false'
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const minted = await hub.store.addBot(machine)
  token = `${minted.clientId}:${minted.secret}`
  await hub.reload()
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api` } })
  const up = once(client, 'clientReady')
  await client.login(token)
  await up
  bot = client as Client<true>
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
  const project = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  plain = project.id
  busy = (await project.threads.create({ name: 'Speed up cold start' })) as ThreadChannel
  await busy.send('Looking at the start timeline.')
  await waitFor(() => hub.sessions.summaryOf(busy.id)?.machine === machine)
  const hello = await fetch(`${hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['delivery'] }) })
  expect(hello.status).toBe(200)
  await busy.send('-# ┣ read src/startup.ts')
  await waitFor(() => hub.sessions.summaryOf(busy.id)?.sendChoice === true && hub.sessions.summaryOf(busy.id)?.state === 'busy')
  owner = await pairedDevice(hub, 'chromium')
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function open(size: 'desktop' | 'phone', channel: string): Promise<Page> {
  const phone = size === 'phone'
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone && { isMobile: true, hasTouch: true }), serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const origin = `http://localhost:${hub.port}`
  const split = owner.cookie!.indexOf('=')
  await context.addCookies([{ name: owner.cookie!.slice(0, split), value: owner.cookie!.slice(split + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${origin}/#/c/${channel}`)
  await page.locator('.composer textarea').waitFor()
  return page
}

// From the centre of the first and of the last button on the box's top row to the box's edges:
// left, right, and for each, top and bottom, with one line of text (a desktop 28px, inside its rule, as
// Discord's; a phone 29pt, as Discord's iPhone app).
const insets = (p: Page) => p.evaluate(() => {
  const phone = innerWidth < 768
  const box = document.querySelector(phone ? '.composer-box' : '.footer')!.getBoundingClientRect()
  const rule = phone ? 0 : 1
  const shown = [...document.querySelectorAll<HTMLElement>('.composer button')].filter((b) => b.offsetParent && b.closest('.composer') && !b.closest('.spoken-ways') && b.getBoundingClientRect().width >= 24)
  const rects = shown.map((b) => b.getBoundingClientRect())
  const first = rects.reduce((a, b) => (b.left < a.left ? b : a)), last = rects.reduce((a, b) => (b.right > a.right ? b : a))
  const mid = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const r = (n: number) => Math.round(n)
  const a = mid(first), b = mid(last)
  return {
    left: r(a.x - box.left - rule), right: r(box.right - rule - b.x),
    firstTop: r(a.y - box.top - rule), lastTop: r(b.y - box.top - rule),
    firstBottom: r(box.bottom - rule - a.y), lastBottom: r(box.bottom - rule - b.y),
    last: shown[rects.indexOf(last)]!.getAttribute('aria-label'),
  }
})
const even = (g: Awaited<ReturnType<typeof insets>>) => [g.left, g.right, g.firstTop, g.lastTop, g.firstBottom, g.lastBottom]

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: the first and last buttons sit as far from the sides as from the top and bottom, in every state`, async () => {
    const want = size === 'desktop' ? 28 : 29
    const seen: Record<string, unknown> = {}
    // An ordinary channel: empty, then with text.
    let p = await open(size, plain)
    try {
      seen['empty'] = await insets(p)
      await p.locator('.composer textarea').fill('Next step')
      seen['text'] = await insets(p)
      await p.locator('.composer textarea').fill('')
      // Recording, locked (Enter on the mic).
      await p.getByRole('button', { name: 'Record a voice message' }).focus()
      await p.keyboard.press('Enter')
      await p.locator('.recording-label').waitFor()
      seen['recording'] = await insets(p)
      await p.keyboard.press('Escape')
    } finally {
      await p.context().close()
    }
    // A busy agent's thread: the ways in the box on a desktop; text and Send on a phone.
    p = await open(size, busy.id)
    try {
      if (size === 'desktop') await p.locator('.composer .inline-ways').waitFor()
      seen['busy'] = await insets(p)
      await p.locator('.composer textarea').fill('Queue it')
      seen['busy with text'] = await insets(p)
    } finally {
      await p.context().close()
    }
    for (const [state, g] of Object.entries(seen)) expect(even(g as Awaited<ReturnType<typeof insets>>), `${size}, ${state}: ${JSON.stringify(g)}`).toEqual([want, want, want, want, want, want])
  }, 90_000)
}
