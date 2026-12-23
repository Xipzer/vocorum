// A deferred command reply shows Discord's "<bot> is thinking…" message, which the
// bot's edit then replaces in the same row; one never answered says so after 15 minutes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, MessageFlags, type ChatInputCommandInteraction } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, owner: TestDevice, bot: Client, channel: string
const pending: ChatInputCommandInteraction[] = []

async function view(): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(owner.origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing('thinking browser'))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, `${owner.origin}/#/c/${channel}`)
  await p.locator('.chat-history').waitFor()
  return p
}

const run = async (p: Page, name: string) => {
  const box = p.locator('.composer textarea')
  await box.fill(`/${name}`)
  // No options: it runs as it is picked.
  await p.locator('.slash-item', { hasText: `/${name}` }).click()
  return waitFor(async () => pending.find((i) => i.commandName === name))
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
  channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'reports' } })).id
  for (const name of ['report', 'secret', 'stall']) await bot.application!.commands.create({ name, description: 'deferred' }, t.config.guildId)
  bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return
    await i.deferReply(i.commandName === 'secret' ? { flags: MessageFlags.Ephemeral } : {})
    pending.push(i)
  })
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

check('the bot defers, the thinking message shows, and the edit lands in the same row', async () => {
  const p = await view()
  const interaction = await run(p, 'report')
  const thinking = p.locator('.message', { has: p.locator('.thinking') })
  await thinking.getByText(/is thinking…$/).waitFor()
  // Discord's: the name without its slash, the slash in the tooltip.
  await expect.poll(() => thinking.locator('.used-command').innerText()).toBe('report')
  expect(await thinking.locator('.used-command').getAttribute('title')).toBe('/report')
  const id = await thinking.getAttribute('id')
  // The thinking message is the status; the composer's command receipt goes.
  await expect.poll(() => p.locator('.command-receipt').count()).toBe(0)
  await interaction.editReply('Weekly report ready')
  const row = p.locator(`#${id}`)
  await row.getByText('Weekly report ready', { exact: true }).waitFor()
  expect(await row.locator('.thinking').count()).toBe(0)
  expect(await row.locator('.edited-tail').count()).toBe(0)
  expect(await p.locator('.thinking').count()).toBe(0)
  // The command in the "used" line is Discord's pill: the app commands glyph (10, 2 before the name),
  // the mention pill's tint, solid on hover, the slash in the tooltip. Both themes.
  const pill = row.locator('.used-command')
  for (const theme of ['vocorum', 'dark']) {
    await p.evaluate((t) => { if (t === 'vocorum') delete document.documentElement.dataset['theme']; else document.documentElement.dataset['theme'] = t }, theme)
    await p.mouse.move(5, 5)
    await p.waitForTimeout(250)
    const want = await p.evaluate(() => { const e = document.createElement('i'); document.body.append(e); const read = (v: string) => { e.style.background = `var(${v})`; return getComputedStyle(e).backgroundColor }; const out = { rest: read('--mention-bg'), hover: read('--mention-hover-bg'), ink: read('--command-text'), hoverInk: read('--mention-hover-text') }; e.remove(); return out })
    const look = () => pill.evaluate((el) => { const s = getComputedStyle(el); const g = el.querySelector('svg')!; return { bg: s.backgroundColor, ink: s.color, pad: [s.paddingLeft, s.paddingRight], radius: s.borderTopLeftRadius, glyph: [g.getBoundingClientRect().width, g.getBoundingClientRect().height, getComputedStyle(g).marginRight], first: el.firstElementChild === g } })
    expect(await look(), theme).toEqual({ bg: want.rest, ink: want.ink, pad: ['2px', '2px'], radius: '3px', glyph: [10, 10, '2px'], first: true })
    if (process.env['USED_SHOTS']) await row.locator('.reply-preview').screenshot({ path: `${process.env['USED_SHOTS']}/used-${theme}-rest.png` })
    await pill.hover()
    await p.locator('.tip', { hasText: '/report' }).waitFor()
    await expect.poll(async () => { const l = await look(); return [l.bg, l.ink] }, { message: theme }).toEqual([want.hover, want.hoverInk])
    if (process.env['USED_SHOTS']) { const b = (await row.locator('.reply-preview').boundingBox())!; await p.screenshot({ path: `${process.env['USED_SHOTS']}/used-${theme}-hover.png`, clip: { x: b.x, y: b.y - 44, width: b.width, height: b.height + 48 } }) }
  }
  await p.evaluate(() => { delete document.documentElement.dataset['theme'] })
  await p.context().close()
}, 45_000)

check('a private deferral shows only to the caller, and the first follow-up replaces it', async () => {
  const p = await view()
  const interaction = await run(p, 'secret')
  const thinking = p.locator('.message.private-reply', { has: p.locator('.thinking') })
  await thinking.getByText('Only you can see this').waitFor()
  const id = await thinking.getAttribute('id')
  const shared = (await owner.json<{ messages: Array<{ flags?: number }> }>(`/client/channels/${channel}/messages`)).messages
  expect(shared.some((m) => (m.flags ?? 0) & MessageFlags.Loading)).toBe(false)
  await interaction.followUp('The code is 4471\n```bash\nopencode /srv/projects --session ses_example\n```')
  await p.locator(`#${id}`).getByText('The code is 4471', { exact: true }).waitFor()
  expect(await p.locator(`#${id} .edited-tail`).count()).toBe(0)
  expect(await p.locator('.thinking').count()).toBe(0)
  // A reply only he can see, as Discord's: the accent's faint tint behind the row, Dismiss message
  // in the link colour, the shell line's command word coloured and its flag in the attribute colour
  // (beyond Discord, as before 509ab52a), and the copy button's box in the
  // theme's own control fill (code-tools.browser.test.ts), not grey. Both themes.
  const mine = p.locator(`#${id}`)
  for (const theme of ['vocorum', 'dark']) {
    await p.evaluate((t) => { if (t === 'vocorum') delete document.documentElement.dataset['theme']; else document.documentElement.dataset['theme'] = t }, theme)
    await mine.locator('.codeblock').hover()
    await p.waitForTimeout(300)
    const want = await p.evaluate(() => { const e = document.createElement('i'); document.body.append(e); const read = (v: string) => { e.style.background = `var(${v})`; return getComputedStyle(e).backgroundColor }; const out = { row: read('--private-reply-bg'), link: read('--link'), tool: read('--code-tool-bg'), line: read('--code-line, var(--line-raised)'), fn: read('--code-fn'), attr: read('--code-attr'), grey: read('--bg-4') }; e.remove(); return out })
    const got = await mine.evaluate((el) => {
      const copy = el.querySelector('.codeblock-copy')!
      return { row: getComputedStyle(el).backgroundColor, link: getComputedStyle(el.querySelector('.ephemeral button')!).color, tool: getComputedStyle(copy).backgroundColor, line: getComputedStyle(copy).borderTopColor, fn: [el.querySelector('.codeblock .tk-fn')!.textContent, getComputedStyle(el.querySelector('.codeblock .tk-fn')!).color], attr: [...el.querySelectorAll('.codeblock .tk-attr')].map((x) => [x.textContent, getComputedStyle(x).color]), max: getComputedStyle(el.querySelector('.codeblock')!).maxWidth }
    })
    expect(got, theme).toEqual({ row: want.row, link: want.link, tool: want.tool, line: want.line, fn: ['opencode', want.fn], attr: [['--session', want.attr]], max: '1280px' })
    expect(got.tool, theme).not.toBe(want.grey)
    expect(got.row, theme).toMatch(/^(rgba\(.*, 0\.05\)|color\(srgb .* \/ 0\.05\))$/)
    if (process.env['PRIVATE_SHOTS']) await mine.screenshot({ path: `${process.env['PRIVATE_SHOTS']}/private-${theme}.png` })
  }
  await p.evaluate(() => { delete document.documentElement.dataset['theme'] })
  // A refused second write clears the preceding success and leaves the
  // button ready to retry. Only successful writes should reach the clipboard.
  const copy = mine.locator('.codeblock-copy')
  const written: string[] = []
  await p.exposeFunction('recordCode', (text: string) => written.push(text))
  await p.evaluate(() => {
    let attempts = 0
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => {
      if (++attempts === 2) throw new DOMException('Copy refused', 'NotAllowedError')
      await (window as unknown as { recordCode: (s: string) => Promise<void> }).recordCode(text)
    } } })
  })
  await copy.click()
  await mine.getByRole('button', { name: 'Copied' }).waitFor()
  await copy.click()
  await mine.getByRole('alert').filter({ hasText: 'Copy failed' }).waitFor()
  expect(await copy.getAttribute('aria-label')).toBe('Copy code')
  await copy.click()
  await mine.getByRole('button', { name: 'Copied' }).waitFor()
  expect(await mine.getByRole('alert').count()).toBe(0)
  expect(written).toEqual(Array(2).fill('opencode /srv/projects --session ses_example'))
  await p.context().close()
}, 45_000)

check('a deferral never answered reads as Discord\'s timeout', async () => {
  const p = await view()
  await run(p, 'stall')
  await p.locator('.thinking').waitFor()
  const id = (await p.locator('.message', { has: p.locator('.thinking') }).getAttribute('id'))!.slice(2)
  await t.hub.twin.prisma.message.update({ where: { id }, data: { timestamp: new Date(Date.now() - 16 * 60_000) } })
  await p.reload()
  await p.locator(`#m-${id}`).getByText('The application did not respond', { exact: true }).waitFor()
  await p.context().close()
}, 45_000)
