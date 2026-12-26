// A reply to the owner's own slash command brings the chat to its end, as his own send does:
// also when he had scrolled up a little, and when the reply grows after it arrives. A select
// in a reply at the end opens with all its options in view, clear of the message box.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { AttachmentBuilder, Client, GatewayIntentBits, MessageFlags, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, owner: TestDevice, bot: Client, channel: string, picture: string
const PROVIDERS = ['Anthropic', 'OpenAI', 'Google', 'Mistral']

// A plain PNG, for a picture the page receives late.
function png(width: number, height: number) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3).fill(120); row[0] = 0
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

async function view(): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(owner.origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing('command reply scroll'))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, `${owner.origin}/#/c/${channel}`)
  await p.locator('.chat-history').getByText('Earlier note 59', { exact: true }).waitFor()
  await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
  return p
}

const fromEnd = (p: Page) => p.locator('.chat-history').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)

const run = async (p: Page, name: string) => {
  await p.locator('.composer textarea').fill(`/${name}`)
  await p.locator('.slash-item', { hasText: `/${name}` }).click()
  await p.locator('.composer textarea').press('Enter')
}

// The row is whole on screen, between the top of the chat and the top of the message box.
const inView = (p: Page, selector: string) => p.evaluate((selector) => {
  const row = document.querySelector(selector)?.getBoundingClientRect(), pane = document.querySelector('.chat-history')!.getBoundingClientRect()
  const box = document.querySelector('.footer')!.getBoundingClientRect()
  return Boolean(row && row.height > 0 && row.top >= pane.top - 1 && row.bottom <= Math.min(pane.bottom, box.top) + 1)
}, selector)

const replyRow = (p: Page, text: string) => p.locator('.message', { hasText: text }).last()

// Private replies stay for him across visits: the one to this run of /login is the one after those.
async function login(p: Page) {
  const replies = p.locator('.message.private-reply', { hasText: 'Pick a provider' })
  const before = await replies.count()
  await run(p, 'login')
  const row = replies.nth(before)
  await row.waitFor()
  return row
}

// A little way up the history, by the wheel as a person would.
async function scrollUpALittle(p: Page) {
  const pane = p.locator('.chat-history')
  const box = (await pane.boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.wheel(0, -240)
  await expect.poll(() => fromEnd(p)).toBeGreaterThan(150)
  await p.waitForTimeout(200)
}

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub, 'desktop')
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'logins' } })).id
  const text = (await bot.channels.fetch(channel)) as TextChannel
  for (let i = 0; i < 60; i++) await text.send(`Earlier note ${i}`)
  const host = await text.send({ content: 'Pictures', files: [new AttachmentBuilder(png(600, 400), { name: 'late.png' })] })
  picture = [...host.attachments.values()][0]!.url
  for (let i = 60; i < 70; i++) await text.send(`Earlier note ${i}`)
  for (const name of ['login', 'report']) await bot.application!.commands.create({ name, description: 'deferred' }, t.config.guildId)
  bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    if (i.commandName === 'login') {
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      await new Promise((r) => setTimeout(r, 300))
      await i.editReply({ content: 'Pick a provider to sign in to', components: [{ type: 1, components: [{ type: 3, custom_id: 'provider', placeholder: 'Provider', options: PROVIDERS.map((p) => ({ label: p, value: p.toLowerCase(), description: `Sign in with ${p}` })) }] }] })
    } else {
      await i.deferReply()
      await new Promise((r) => setTimeout(r, 300))
      await i.editReply('Weekly report is ready')
      await new Promise((r) => setTimeout(r, 600))
      await i.editReply({ content: 'Weekly report is ready', embeds: [{ title: 'Builds this week', description: 'Up from last week.', image: { url: picture } }] })
    }
  })
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

check('a private reply to his command ends in view, from the end and from a little way up', async () => {
  for (const up of [false, true]) {
    const p = await view()
    if (up) await scrollUpALittle(p)
    const row = await login(p)
    const id = await row.getAttribute('id')
    await expect.poll(() => inView(p, `#${id}`)).toBe(true)
    await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
    expect(await row.locator('.select-trigger').isVisible()).toBe(true)
    await p.context().close()
  }
}, 60_000)

// Opened at the end as it lands; under a tall draft in the message box; and with the field half
// under the box after a scroll (clicked on the part still showing).
check('a select at the end of the chat opens with every option in view, clear of the message box and of the words it answers', async () => {
  for (const scene of ['end', 'tall draft', 'half hidden'] as const) {
    const p = await view()
    const row = await login(p)
    await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
    if (scene === 'tall draft') {
      await p.locator('.composer textarea').fill(Array.from({ length: 8 }, (_, i) => `line ${i}`).join('\n'))
      await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
    }
    const trigger = row.locator('.select-trigger')
    if (scene === 'half hidden') {
      const pane = (await p.locator('.chat-history').boundingBox())!
      const r = (await trigger.boundingBox())!
      await p.locator('.chat-history').evaluate((el, by) => { el.scrollTop -= by }, pane.y + pane.height - r.y - r.height / 2)
      const half = (await trigger.boundingBox())!
      await p.mouse.click(half.x + 20, (half.y + pane.y + pane.height) / 2)
    } else await trigger.click()
    await p.locator('.choice-sheet [role=listbox]').waitFor()
    // The field comes out from under the box in one glide, its list with it.
    await p.waitForTimeout(500)
    const seen = await p.evaluate(() => {
      const sheet = document.querySelector('.choice-sheet')!.getBoundingClientRect()
      const trigger = document.querySelector('[aria-expanded=true].select-trigger')!.getBoundingClientRect()
      const pane = document.querySelector('.chat-history')!.getBoundingClientRect()
      const box = document.querySelector('.footer')!.getBoundingClientRect()
      const words = document.querySelector('[aria-expanded=true].select-trigger')!.closest('.message')!.querySelector('.markdown')!.getBoundingClientRect()
      const options = [...document.querySelectorAll('.choice-sheet [role=option]')].map((o) => o.getBoundingClientRect())
      return {
        count: options.length,
        allShown: options.every((o) => o.top >= sheet.top - 1 && o.bottom <= sheet.bottom + 1 && o.top >= 0 && o.bottom <= innerHeight),
        clearOfBox: sheet.bottom <= box.top + 1,
        questionShown: sheet.bottom <= words.top || sheet.top >= words.bottom,
        fieldShown: trigger.top >= pane.top - 1 && trigger.bottom <= Math.min(pane.bottom, box.top) + 1,
      }
    })
    expect(seen, scene).toEqual({ count: PROVIDERS.length, allShown: true, clearOfBox: true, questionShown: true, fieldShown: true })
    await p.context().close()
  }
}, 90_000)

check('a reply that grows after it arrives (an edit adds a picture that loads late) stays in view', async () => {
  const p = await view()
  await p.route(picture.replace(/^https?:\/\/[^/]+/, '**') + '*', async (route) => {
    await new Promise((r) => setTimeout(r, 500))
    await route.continue()
  })
  await scrollUpALittle(p)
  await run(p, 'report')
  const row = replyRow(p, 'Weekly report is ready')
  await row.waitFor()
  await row.locator('.embed-card').waitFor()
  await expect.poll(() => row.locator('img[alt="Builds this week"]').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 8000 }).toBe(true)
  const id = await row.getAttribute('id')
  await expect.poll(() => inView(p, `#${id}`)).toBe(true)
  await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
  await p.context().close()
}, 60_000)
