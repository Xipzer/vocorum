// The Resume row on a run that died on an error, in headless Chromium. Kimaki puts its Resume
// controls (custom_id `run-resume:<attempt>:<cause>`) on the failure line; the row says what the
// controls will do for that cause, and a press goes to the bot as an ordinary interaction.
//
// RESUME_DIST   another build's web/dist, drawn with the same data for pairs (checks skipped)
// RESUME_SHOTS  a folder for stills: <stage>-<scene>-<width>.png
// RESUME_STAGE  the stage name in the stills (default: branch)
// RESUME_THEME  "dark" to draw the stills in the Dark theme

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type Interaction, type Message, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const other = process.env['RESUME_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['RESUME_SHOTS']
const stage = process.env['RESUME_STAGE'] ?? 'branch'
const og = process.env['RESUME_THEME'] === 'dark'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

const REFUSED = 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?'
const retries = (n: number, reason = REFUSED) => Array.from({ length: n }, (_, i) => `-# retrying in ${Math.min(2 ** (i + 1), 30)}s (attempt ${i + 2}): ${reason}`)
const LONG = 'Server error 502 from the provider: upstream connect error or disconnect/reset before headers. reset reason: connection termination. The gateway closed the stream while the model was writing a reply, after 41 seconds and 2,184 output tokens; nothing was saved for this step.'
const button = (custom_id: string, label: string, style = 1) => ({ type: 2, style, label, custom_id })
const row = (...components: object[]) => ({ type: 1, components })
const MODELS = [
  { label: 'GPT-5.2', value: 'openai/gpt-5.2' },
  { label: 'Gemini 3 Pro', value: 'google/gemini-3-pro' },
  { label: 'Kimi K2', value: 'moonshot/kimi-k2' },
]

type Post = string | { content: string; components: object[] }
// Each scene is a channel: what the agent said, its steps, the retries and the failure line.
const SCENES: Record<string, Post[]> = {
  network: [
    'Checking the hub commits for the release notes.',
    '-# ┣ shell _List the hub commits since the last tag_',
    ...retries(10),
    { content: `-# ✗ ${REFUSED}`, components: [row(button('run-resume:a7:network', 'Resume'))] },
  ],
  blocked: [
    'Reading the scanner logs for the report.',
    '-# ┣ read _logs/scanner.txt_',
    { content: '-# ✗ The provider blocked this response under its usage policy (cyber).\n-# The provider blocked this reply, so the same model would be blocked again. Pick another model to resume on.', components: [row({ type: 3, custom_id: 'run-resume:b1:blocked', placeholder: 'Resume on another model', options: MODELS })] },
  ],
  models: [
    'Reading the scanner logs for the report.',
    '-# ┣ read _logs/scanner.txt_',
    { content: '-# ✗ The provider blocked this response under its usage policy (cyber).', components: [row(button('run-resume:b2:blocked:openai/gpt-5.2', 'Resume on GPT-5.2'), button('run-resume:b2:blocked:google/gemini-3-pro', 'Resume on Gemini 3 Pro'))] },
  ],
  login: [
    'Writing the changelog entry.',
    '-# ┣ edit _CHANGELOG.md_',
    { content: '-# ✗ Token refresh failed: 400 invalid_grant. The refresh token is expired or revoked.\n-# The login expired. Log in again, then resume.', components: [row(button('run-resume:c3:login', 'How to log in', 2))] },
  ],
  request: [
    'Looking at the screenshot of the settings page.',
    '-# ┣ read _shots/settings.png_',
    { content: '-# ✗ This model does not support image input.', components: [row(button('run-resume:d4:request', 'Resume without the image'))] },
  ],
  long: [
    'Checking the hub commits for the release notes.',
    { content: `-# ✗ ${LONG}`, components: [row(button('run-resume:e5:network', 'Resume'))] },
  ],
  spent: [
    'Checking the hub commits for the release notes.',
    '-# ┣ shell _List the hub commits since the last tag_',
    ...retries(10),
    `-# ✗ ${REFUSED}\n-# Resumed by Sam`,
    'The hub has 14 commits since the last tag. Writing them up.',
  ],
  retrying: [
    'Checking the hub commits for the release notes.',
    ...retries(3),
  ],
  plain: [
    'Checking the hub commits for the release notes.',
    '-# ┣ shell _List the hub commits since the last tag_',
    `-# ✗ ${REFUSED}`,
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
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

const pages = new Map<number, Page>()
async function view(width: number, height: number, scene: string): Promise<Page> {
  let p = pages.get(width)
  if (!p) {
    const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, hasTouch: width < 768, isMobile: width < 768, reducedMotion: 'reduce' })
    p = await context.newPage()
    p.setDefaultTimeout(8000)
    if (og) await p.addInitScript(() => localStorage.setItem('theme', 'dark'))
    const cdp = await context.newCDPSession(p)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
    await p.goto(new URL(rooms[scene]!.url).origin)
    await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`resume ${width}`))
    await p.getByText('Pair this device', { exact: true }).click()
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    pages.set(width, p)
  }
  await visit(p, rooms[scene]!.url)
  await p.locator(`#m-${scene === 'retrying' ? rooms[scene]!.ids[0] : rooms[scene]!.last.id}`).waitFor()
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

const EXPLAIN: Record<string, string> = {
  network: 'Resume carries on the same task; nothing is posted in the chat.',
  long: 'Resume carries on the same task; nothing is posted in the chat.',
  blocked: 'The provider blocked this reply. Pick another model to carry on.',
  models: 'The provider blocked this reply. Pick another model to carry on.',
  login: "The model's login expired. Log in again, then Resume here.",
  request: 'The model refused the request as sent. “Resume without the image” fixes that and carries on.',
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`each cause reads as one failure row at ${width}px`, async () => {
    for (const scene of Object.keys(SCENES)) {
      const p = await view(width, height, scene)
      const failure = p.locator(`#m-${rooms[scene]!.ids.at(scene === 'spent' ? -2 : -1)}`)
      if (!other) {
        const resume = failure.locator('.resume-row')
        if (scene in EXPLAIN) {
          await resume.waitFor()
          expect(await resume.locator('.resume-why').innerText()).toBe(EXPLAIN[scene])
          expect(await resume.locator('.resume-error-text').innerText()).not.toMatch(/^✗/)
          expect(await failure.locator('.action-row').count()).toBe(0)
          // Kimaki's own line explaining the controls on Discord is not repeated under the row's.
          expect(await failure.innerText()).not.toMatch(/same model would be blocked again|The login expired/)
          // The controls always take the waiting row's layout, a single Resume too: buttons side
          // by side on their own row under the sentence, the select under them, all at full width
          // on a phone, drawn 36px there with a 44pt touch area.
          // Measured in one go once the list holds still across a frame: a channel's last render can
          // grow the list after the list kept its end, and the list scrolls back to the end only on
          // the next frame, before it is drawn. Boxes read one by one in between would mix the two.
          const settled = () => resume.evaluate((row) => new Promise<Record<'row' | 'why' | 'actions' | 'buttons' | 'select', DOMRect[]> | null>((done) => {
            const rects = () => {
              const all = (q: string) => [...row.querySelectorAll(q)].map((el) => el.getBoundingClientRect().toJSON() as DOMRect)
              return { row: [row.getBoundingClientRect().toJSON() as DOMRect], why: all('.resume-why'), actions: all('.resume-actions'), buttons: all('.resume-buttons .button'), select: all('.resume-select .select-trigger') }
            }
            const before = rects()
            requestAnimationFrame(() => requestAnimationFrame(() => {
              const after = rects()
              done(JSON.stringify(after) === JSON.stringify(before) ? after : null)
            }))
          }))
          let layout: Awaited<ReturnType<typeof settled>> = null
          await expect.poll(async () => (layout = await settled())).not.toBeNull()
          const { why: [why], actions: [actions], buttons: boxes, select: [trigger], row: [box] } = layout!
          expect(actions!.top).toBeGreaterThanOrEqual(why!.bottom)
          for (const r of boxes) expect(r.top).toBeGreaterThanOrEqual(why!.bottom)
          expect(await resume.locator('.button.success').count()).toBe(boxes.length)
          const select = scene === 'blocked' ? trigger! : null
          if (select) expect(select.top).toBeGreaterThanOrEqual(why!.bottom)
          const buttons = resume.locator('.resume-buttons .button')
          if (width < 768) {
            for (const r of boxes) expect(Math.abs(r.width - actions!.width)).toBeLessThanOrEqual(1)
            for (const r of boxes) expect(r.height).toBe(32)
            if (select) expect(Math.abs(select.width - actions!.width)).toBeLessThanOrEqual(1)
            expect(Math.abs(actions!.width - box!.width)).toBeLessThanOrEqual(1)
            // 44pt to a finger (the page is opened as a phone, with touch): 6pt over the first button and under the last still lands on it.
            if (boxes.length) {
              const [first, last] = [boxes[0]!, boxes.at(-1)!]
              const hit = await buttons.evaluateAll((els, [x, y1, y2]) => [els[0]!.contains(document.elementFromPoint(x!, y1!)), els.at(-1)!.contains(document.elementFromPoint(x!, y2!))], [(first.left + first.right) / 2, first.top - 5.5, last.bottom + 5.5])
              expect(hit, `${scene}: 44pt touch area`).toEqual([true, true])
            }
          } else if (boxes.length > 1) expect(boxes[1]!.top).toBe(boxes[0]!.top)
        } else expect(await resume.count()).toBe(0)
        // The retries next to a failure fold into one line, opened on a click.
        if (scene === 'network' || scene === 'spent') {
          const fold = p.locator('button.retries')
          expect(await fold.innerText()).toMatch(/^Retried 10 times\s+ECONNREFUSED: Unable to connect/)
          expect(await p.locator('.message', { hasText: '(attempt 3)' }).count()).toBe(0)
        }
        // Nothing works here any more: tries that led to no failure say nothing (while a run is at them: trying-line).
        if (scene === 'retrying') expect(await p.locator('button.retries, .message:has-text("(attempt")').count()).toBe(0)
      }
      // A long error shows its first line (two on a phone) and opens in full on a click.
      if (scene === 'long' && !other) {
        const text = failure.locator('.resume-error-text')
        const short = (await text.boundingBox())!.height
        expect(short).toBeLessThanOrEqual(width < 768 ? 40 : 20)
        await failure.getByRole('button', { name: 'Show all' }).click()
        expect((await text.boundingBox())!.height).toBeGreaterThan(short)
        expect(await text.innerText()).toBe(LONG)
        await shoot(p, 'long-open', width)
        await failure.getByRole('button', { name: 'Show less' }).click()
      }
      await shoot(p, scene, width)
    }
  }, 120_000)
}

check('a press sends the button or the picked model, and a spent line is the plain message again', async () => {
  if (other) return
  const seen: Array<{ id: string; values?: string[] }> = []
  const onClick = (i: Interaction) => {
    if (!i.isButton() && !i.isStringSelectMenu()) return
    seen.push({ id: i.customId, ...(i.isStringSelectMenu() ? { values: i.values } : {}) })
    void fetch(`${t.hub.localUrl}/api/v10/interactions/${i.id}/${i.token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
  }
  bot.on('interactionCreate', onClick)
  try {
    const p = await view(1440, 900, 'network')
    await p.locator('.resume-row').getByRole('button', { name: 'Resume' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:a7:network' })
    // The bot spends the line: no controls, a subtext line. The row goes; the message reads as any other.
    await rooms['network']!.last.edit({ content: `-# ✗ ${REFUSED}\n-# Resumed by Sam`, components: [] })
    await p.locator('.resume-row').waitFor({ state: 'detached' })
    await p.getByText('Resumed by Sam').waitFor()

    await view(1440, 900, 'blocked')
    await p.locator('.resume-row .select-trigger').click()
    await p.getByRole('option', { name: 'Gemini 3 Pro' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:b1:blocked', values: ['google/gemini-3-pro'] })

    await view(1440, 900, 'models')
    await p.locator('.resume-row').getByRole('button', { name: 'Resume on Gemini 3 Pro' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:b2:blocked:google/gemini-3-pro' })

    await view(1440, 900, 'login')
    await p.locator('.resume-row').getByRole('button', { name: 'How to log in' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:c3:login' })
    // After he logs in, the same line carries a Resume: the row says what Resume does.
    await rooms['login']!.last.edit({ components: [row(button('run-resume:c3:network', 'Resume'))] })
    await p.locator('.resume-row .resume-why', { hasText: EXPLAIN['network']! }).waitFor()
    await p.locator('.resume-row').getByRole('button', { name: 'Resume' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:c3:network' })

    await view(1440, 900, 'request')
    await p.locator('.resume-row').getByRole('button', { name: 'Resume without the image' }).click()
    await expect.poll(() => seen.at(-1)).toEqual({ id: 'run-resume:d4:request' })
  } finally {
    bot.off('interactionCreate', onClick)
  }
}, 90_000)
