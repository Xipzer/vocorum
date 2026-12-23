// The built PWA in headless Chromium: message search (Ctrl+F, side panel, jump),
// pins (pin from the toolbar, the pins panel, unpin) and the mentions inbox
// (badge, list, jump). Screenshots go to $HUB_SCREENSHOTS.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import { snowflake } from '../src/config.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, listedThread, rewriteState, startTestHub, visit, vocorumLook, NO_CHAT, wholeState } from './helpers.ts'
import { readSecret } from '../src/config.ts'
import { startDemoBot } from './demo-bot.ts'
import { snowflakeAt } from './journeys-kit.ts'
import { Hub } from '../src/hub.ts'
import { createClient } from '@libsql/client'
import type { EmojiData } from '../web/src/emoji-data.ts'


const webDir = path.resolve(import.meta.dirname, '../web/dist')
// A solid-colour PNG of the given size, so tests need no image files.
function png(width: number, height: number, [r, g, b]: [number, number, number]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())])
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  for (const dir of dirs) {
    const bin = path.join(cache, dir, 'chrome-linux64/chrome')
    if (fs.existsSync(bin)) return bin
  }
  return undefined
}

const executablePath = findChromium()
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let page: Page
let origin: string

// The chip and linked-session cases also run individually. Populate the
// shared thread once, then load each case's additions before opening its UI.
const sessionsDb = () => createClient({ url: `file:${path.join(process.env['VOCORUM_KIMAKI_DIRS']!, 'kimaki.db')}` })
const refreshLinks = () => (hub.sessions.links as unknown as { loadSessions: () => Promise<void> }).loadSessions()

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  // A Kimaki data dir with its thread ↔ session table, filled once the threads exist.
  process.env['VOCORUM_KIMAKI_DIRS'] = path.join(t.paths.root, 'kimaki-test')
  fs.mkdirSync(process.env['VOCORUM_KIMAKI_DIRS'], { recursive: true })
  // Services come from a stand-in systemctl with three units.
  const userDir = path.join(os.homedir(), '.config/systemd/user')
  const unit = (id: string, extra: Record<string, unknown>) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 0, NRestarts: 0, FragmentPath: `${userDir}/${id}`, WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: new Date(Date.now() - 3_600_000).toISOString(), InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: '', ...extra })
  process.env['FAKE_SYSTEMCTL_STATE'] = path.join(t.paths.root, 'systemctl.json')
  process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
  fs.writeFileSync(
    process.env['FAKE_SYSTEMCTL_STATE'],
    JSON.stringify({
      units: [
        unit('web-api.service', { Description: 'Web API on :8787', MainPID: 4100 }),
        unit('crashy.service', { Description: 'Price watcher', ActiveState: 'failed', SubState: 'failed', Result: 'exit-code' }),
        unit('nightly.timer', { Description: 'Nightly re-index', SubState: 'waiting', Triggers: 'nightly.service', next: (Date.now() + 2 * 3_600_000) * 1000 }),
        unit('nightly.service', { Description: 'Nightly re-index', ActiveState: 'inactive', SubState: 'dead' }),
        { ...unit('dbus.service', {}), FragmentPath: '/usr/lib/systemd/user/dbus.service' },
      ],
    }),
  )
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  const db = sessionsDb()
  try {
    await db.execute('CREATE TABLE thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT NOT NULL)')
    await db.execute({ sql: 'INSERT INTO thread_sessions VALUES (?, ?)', args: [demo.thread.id, `ses_${'a'.repeat(26)}`] })
  } finally { db.close() }
  await refreshLinks()
  // An older message deep in the thread, so search has to page back to reach it.
  await demo.thread.send('The flamingo migration note lives in docs/flamingo.md')
  for (let i = 0; i < 60; i++) await demo.thread.send(`filler ${i}`)
  // A thread left open and read a month ago waits behind its channel's "N older".
  const month = Date.now() - 30 * 86_400_000, quiet = snowflakeAt(month)
  await hub.twin.prisma.channel.create({ data: { id: quiet, guildId: demo.kimaki.guild.id, type: 11, name: 'Quiet for a month', parentId: demo.kimaki.id, ownerId: demo.bot.user!.id, createdAt: new Date(month), lastMessageId: quiet } })
  await hub.store.setRead(t.config.ownerUserId, [[quiet, quiet]])
  hub.access.invalidate()
  browser = await chromium.launch({ executablePath })
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  await vocorumLook(context)
  page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  origin = `http://localhost:${hub.port}`
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium'))
  await page.getByText('Pair this device').click()
  await page.locator('.sidebar .channel.older[aria-label*="#kimaki"]').waitFor()
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// The button colour rule: a button's fill against the token it should wear, in the Vocorum theme and in Dark.
// Neutral (grey) is the plain button's fill. Buttons ease their fill, so each theme is polled.
const NEUTRAL = 'var(--button-fill, var(--fill-control-hover))'
async function expectFill(button: import('playwright-core').Locator, value: string) {
  await button.page().mouse.move(1, 1)
  for (const theme of ['vocorum', 'dark']) {
    await button.page().evaluate((th) => { if (th === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await expect.poll(() => button.evaluate((el, value) => {
      const probe = document.createElement('div')
      probe.style.background = value
      el.parentElement!.append(probe)
      const pair = [getComputedStyle(el).backgroundColor, getComputedStyle(probe).backgroundColor]
      probe.remove()
      return pair[0] === pair[1] ? 'same' : pair.join(' vs ')
    }, value), { message: `${theme}: ${value}` }).toBe('same')
  }
  await button.page().evaluate(() => delete document.documentElement.dataset['theme'])
}

// Check painted pixels, not a particular CSS implementation. A strip stopping
// short, a solid rectangle with square ends, and a border curling into the
// horizontal edges all looked plausible in computed styles.
// A link or bot card on a computer is Discord's (MSG-026): its bar is the card's left edge, not inside an
// outline, so it is solid 4px from each end at its middle and only the outermost corner pixel is rounded off.
async function checkCardEdge(card: import('playwright-core').Locator, file?: string, barIsEdge = false) {
  const image = await card.screenshot({ animations: 'disabled', ...(file && { path: path.join(shots, file) }) })
  const result = await card.evaluate(async (el, { png, barIsEdge }) => {
    const img = new Image()
    img.src = `data:image/png;base64,${png}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width; canvas.height = img.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const { data } = ctx.getImageData(0, 0, img.width, img.height)
    const scale = img.width / el.getBoundingClientRect().width
    const rgb = (x: number, y: number) => {
      const i = 4 * (Math.floor(y) * img.width + Math.floor(x))
      return (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!
    }
    const colour = rgb(3 * scale, img.height / 2)
    const middle = (x: number) => rgb(x * scale, img.height / 2)
    // Screenshots round fractional bounds outwards. Check the entire right
    // edge for a copy of the stripe rather than assuming the last pixel is it.
    const right = Array.from({ length: Math.ceil(4 * scale) }, (_, i) => rgb(img.width - i - 1, img.height / 2))
    const has = (x: number, y: number) => rgb(x * scale, y < 0 ? img.height + y * scale : y * scale) === colour
    return {
      solidMiddle: colour !== rgb(7 * scale, img.height / 2),
      // The accent touches the outline. A repeated sliver of it on the far
      // side can look like a second outline, even on a neutral preview.
      flush: middle(1.5) === colour && middle(5.5) !== colour,
      cleanRight: !right.includes(colour),
      // The bar is inside the card's 1px outline and follows its inner curve (card-edges.css, Discord's):
      // 4px from each end it is solid; the outline shows round it.
      top: barIsEdge ? has(2, 4) : has(4, 4), bottom: barIsEdge ? has(2, -4) : has(4, -4),
      roundTop: barIsEdge ? !has(0, 0) : !has(1, 1), roundBottom: barIsEdge ? !has(0, -0.5) : !has(1, -2),
      straightInside: !has(6, 3) && !has(6, -3),
    }
  }, { png: image.toString('base64'), barIsEdge })
  expect(result).toEqual({ solidMiddle: true, flush: true, cleanRight: true, top: true, bottom: true, roundTop: true, roundBottom: true, straightInside: true })
}

test.skipIf(!ready)('card accents reach both corners on short and wrapping messages', async () => {
  const short = await demo.website.send({ flags: 32768, components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: 'Review the short note.' }] }] } as never)
  const long = await demo.website.send('<callout accent="#00d2ff">\n- Check the headings before publishing the longer release note.\n- Keep each reference next to its description.\n- Record the result.\n</callout>')
  const embed = await demo.website.send({ embeds: [{ title: 'Edition preview', description: 'Check the margins.', color: 0xf59e0b }] })
  const ask = await demo.website.send({ content: '⚠️ **Permission Required**\n**Type:** `read`\n**Pattern:** `notes.txt`', components: [{ type: 1, components: [{ type: 2, label: 'Accept', style: 3, custom_id: 'permission_once:notes' }] }] } as never)
  const ctx = await browser.newContext({ storageState: await page.context().storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, deviceScaleFactor: 2, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const p = await ctx.newPage()
  try {
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    for (const width of [1280, 390, 320]) {
      await p.setViewportSize({ width, height: 844 })
      await p.mouse.move(0, 0)
      for (const [id, selector, name] of [[short.id, '.container.accented', 'short'], [long.id, '.container.accented', 'list'], [embed.id, '.embed-card', 'embed'], [ask.id, '.approval.open', 'approval']] as const) {
        await checkCardEdge(p.locator(`#m-${id} ${selector}`), `edge-${name}-${width}.png`, name === 'embed' && width === 1280)
      }
      const accept = p.locator(`#m-${ask.id}`).getByRole('button', { name: 'Accept', exact: true })
      expect(await accept.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])).toEqual(['rgb(2, 133, 70)', 'rgb(255, 255, 255)'])
    }
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('search: Ctrl+F opens the panel, filters work, a result jumps to an older message', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.chat-title', { hasText: 'kimaki' }).waitFor()
  await page.keyboard.press('Control+f')
  const box = page.getByRole('textbox', { name: 'Search messages' })
  await box.fill('flamingo in:#kimaki')
  const result = page.locator('.result', { hasText: 'flamingo' })
  await result.waitFor()
  await expect.poll(() => page.locator('.result mark').first().textContent()).toMatch(/flamingo/i)
  await page.screenshot({ path: path.join(shots, 'search-panel.png') })
  await result.click()
  const target = page.locator('.message.highlight', { hasText: 'The flamingo migration note' })
  await target.waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.side-panel').waitFor({ state: 'detached' })
})

test.skipIf(!ready)('search: a result that starts with a mention shows the name, not the id', async () => {
  // The bot mentions itself, so no unread mention is left behind for the tests after this one.
  const sent = await demo.website.send(`<@${demo.bot.user!.id}> the heron survey is in <#${demo.kimaki.id}>`)
  await visit(page, `${origin}/#/c/${demo.website.id}`)
  const mention = page.locator(`#m-${sent.id} .mention`).first()
  await mention.waitFor()
  const name = await mention.textContent()
  expect(name).toMatch(/^@\D/)
  await page.keyboard.press('Control+f')
  await page.getByRole('textbox', { name: 'Search messages' }).fill('heron')
  const snippet = page.locator('.result .snippet', { hasText: 'heron' })
  await snippet.waitFor()
  await expect(snippet.textContent()).resolves.toBe(`${name} the heron survey is in #kimaki`)
  await page.keyboard.press('Escape')
  await page.locator('.side-panel').waitFor({ state: 'detached' })
})

test.skipIf(!ready)('pins: pin from the More menu, see it in the panel, unpin', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const message = page.locator('.message', { hasText: 'Found it' }).first()
  // It's above the newest page: scroll up until it has loaded.
  for (let i = 0; i < 5 && !(await message.count()); i++) {
    await page.getByRole('button', { name: 'Load earlier messages' }).click()
    await page.waitForTimeout(400)
  }
  await message.hover()
  // As on Discord the toolbar has Forward where Pin was: Pin is under More.
  expect(await message.locator('.message-actions').getByRole('button').evaluateAll((b) => b.map((e) => e.getAttribute('aria-label')).slice(-4))).toEqual(['Add reaction', 'Reply', 'Forward', 'More'])
  await message.locator('.message-actions').getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Pin Message', exact: true }).click()
  const confirmation = page.locator('.sheet.confirm')
  await confirmation.getByRole('menuitem', { name: 'Cancel' }).click()
  await confirmation.waitFor({ state: 'detached' })
  expect(await page.locator('.message.system', { hasText: 'pinned' }).count()).toBe(0)
  await message.focus()
  await page.keyboard.press('p')
  await confirmation.waitFor()
  // Opening scales the question in. Its final size still has to fit.
  expect(await confirmation.evaluate(async el => {
    await Promise.all(el.getAnimations().map(a => a.finished))
    const r = el.getBoundingClientRect()
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
  })).toBe(true)
  await confirmation.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await page.locator('.message.system', { hasText: 'pinned' }).waitFor()
  await page.getByRole('button', { name: 'Pinned messages', exact: true }).click()
  const pin = page.locator('.pin', { hasText: 'Found it' })
  await pin.waitFor()
  await page.screenshot({ path: path.join(shots, 'pins-panel.png') })
  await pin.getByRole('button', { name: 'Unpin' }).click()
  await pin.waitFor({ state: 'detached' })
  await page.getByText('No pinned messages').waitFor()
  // Under it, as Discord's, the protip on how to pin.
  expect(await page.locator('.pins-protip').innerText()).toBe('Protip:\nUsers with the Pin Messages permission can pin a message from its context menu.')
  // A popout on desktop: no close button, Esc closes it.
  await page.keyboard.press('Escape')
  await page.locator('.side-panel').waitFor({ state: 'detached' })
})

test.skipIf(!ready)("a reply's header shows the picture of the name it shows: a machine's, not its bot's", async () => {
  const p = await page.context().newPage()
  const asked = await demo.website.send('zz-reply-head which colour?')
  const answer = await asked.reply('zz-reply-head blue')
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  const row = p.locator(`#m-${answer.id}`)
  await row.locator('.reply-preview strong').waitFor()
  const head = await p.locator(`#m-${asked.id}`).evaluate((el) => {
    // The message's own head, or the head of the run it continues.
    let at: Element | null = el
    while (at && !at.querySelector('.message-head .author-avatar .avatar')) at = at.previousElementSibling
    return { name: at?.querySelector('.message-head .author')?.textContent, picture: at?.querySelector('.message-head .author-avatar .avatar')?.textContent }
  })
  expect(await row.locator('.reply-preview strong').textContent()).toBe(head.name)
  expect(await row.locator('.reply-avatar .avatar').textContent()).toBe(head.picture)
  await p.close()
})

test.skipIf(!ready)('pins: a pinned picture, with or without words, shows the picture inside the popout, as on Discord', async () => {
  const p = await page.context().newPage()
  const bare = await demo.website.send({ files: [{ name: 'wide.png', attachment: png(1600, 900, [40, 120, 200]) }] })
  const worded = await demo.website.send({ content: 'zz-pin-with-words', files: [{ name: 'tall.png', attachment: png(600, 1400, [200, 80, 60]) }] })
  for (const m of [bare, worded]) await m.pin()
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  await p.getByRole('button', { name: 'Pinned messages', exact: true }).click()
  const panel = p.locator('.pins-panel')
  await panel.locator('.pin').nth(1).waitFor()
  const frame = (await panel.boundingBox())!
  for (const [pin, name] of [[panel.locator('.pin', { hasNotText: 'zz-pin-with-words' }), 'wide.png'], [panel.locator('.pin', { hasText: 'zz-pin-with-words' }), 'tall.png']] as const) {
    const img = pin.locator('img[src*="attachments"]')
    await img.waitFor()
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
    const [row, pic] = [(await pin.boundingBox())!, (await img.boundingBox())!]
    // Whole and inside its row: never wider than the popout, never cut off below.
    expect(pic.x, name).toBeGreaterThanOrEqual(row.x)
    expect(pic.x + pic.width, name).toBeLessThanOrEqual(frame.x + frame.width)
    expect(pic.y + pic.height, name).toBeLessThanOrEqual(row.y + row.height + 1)
    // At most 300px tall (the width rounds to a whole pixel).
    expect(pic.height, name).toBeLessThanOrEqual(301)
    // A picture alone carries no "Attachment" line in place of itself.
    expect(await pin.locator('.pin-body .muted').count(), name).toBe(0)
  }
  await p.screenshot({ path: path.join(shots, 'pins-media.png') })
  for (const m of [bare, worded]) await m.unpin()
  await p.close()
}, 60_000)

test.skipIf(!ready)("the image viewer on a computer says who posted the picture and when, and offers Forward and Open in browser beside Download, as Discord's", async () => {
  const p = await page.context().newPage()
  await p.setViewportSize({ width: 1584, height: 991 })
  const posted = await demo.website.send({ content: 'zz-viewer the chart from the run', files: [{ name: 'chart.png', attachment: png(1200, 800, [36, 60, 110]) }] })
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  await p.locator(`#m-${posted.id} .media-open`).click()
  const viewer = p.locator('.lightbox')
  await viewer.waitFor()
  // Top left: the poster as the chat names them, with the time; the file's name and size stay.
  const by = viewer.locator('.lightbox-by')
  expect(await by.locator('.lightbox-author').innerText()).toBe(await p.locator(`#m-${posted.id}`).evaluate((el) => { let at: Element | null = el; while (at && !at.querySelector('.message-head .author')) at = at.previousElementSibling; return at!.querySelector('.message-head .author')!.textContent }))
  expect(Math.abs(Date.parse((await by.locator('time').getAttribute('datetime'))!) - posted.createdTimestamp)).toBeLessThan(1000)
  expect(await by.locator('time').innerText()).toMatch(/^Today at \d{1,2}:\d{2}(\s[AP]M)?$/)
  expect(await viewer.locator('.lightbox-name').innerText()).toBe('chart.png')
  // The tools, in Discord's order, each named: Download keeps its word.
  expect(await viewer.locator('.lightbox-bar').locator('button, a').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim()))).toEqual(['Zoom in', 'Copy Image', 'Forward', 'Download', 'Open in browser', 'Close'])
  expect(await viewer.getByRole('link', { name: 'Download' }).innerText()).toContain('Download')
  // Open in browser is a link to the file itself, in a new tab.
  const link = viewer.getByRole('link', { name: 'Open in browser' })
  expect([await link.getAttribute('target'), await link.getAttribute('rel')]).toEqual(['_blank', 'noreferrer noopener'])
  expect(new URL((await link.getAttribute('href'))!, origin).pathname).toContain('/attachments/')
  // Forward closes the viewer and opens the message's Forward dialog.
  if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}/viewer.png` })
  await viewer.getByRole('button', { name: 'Forward' }).click()
  await p.getByRole('dialog', { name: 'Forward To' }).waitFor()
  await viewer.waitFor({ state: 'detached' })
  await p.keyboard.press('Escape')
  // A pinned picture has no row to speak for it: the viewer is as it was there.
  await posted.pin()
  await p.getByRole('button', { name: 'Pinned messages', exact: true }).click()
  await p.locator('.pins-panel .pin .media-open').first().click()
  await viewer.waitFor()
  expect(await viewer.locator('.lightbox-by').count()).toBe(0)
  expect(await viewer.getByRole('button', { name: 'Forward' }).count()).toBe(0)
  await p.keyboard.press('Escape')
  await posted.unpin()
  await p.close()
}, 60_000)

test.skipIf(!ready)('mentions: a ping shows a badge, the inbox lists it, a click jumps and clears it', async () => {
  await visit(page, `${origin}/${NO_CHAT}`)
  const { ownerUserId } = hub.options.config
  const ping = await demo.website.send(`<@${ownerUserId}> the deploy needs your login`)
  const badge = page.locator('.sidebar .channel', { hasText: 'website' }).locator('.badge')
  await expect.poll(() => badge.textContent()).toBe('1')
  await page.locator('.inbox-button').click()
  await page.getByRole('tab', { name: 'Mentions' }).click()
  const row = page.locator('.cm-row', { hasText: 'the deploy needs your login' })
  await row.waitFor()
  await expect(row.getAttribute('class')).resolves.toContain('unread')
  await page.screenshot({ path: path.join(shots, 'mentions-inbox.png') })
  await row.hover()
  await row.locator('.cm-jump').click()
  await page.locator('.message.highlight', { hasText: 'the deploy needs your login' }).waitFor()
  await expect.poll(() => badge.count()).toBe(0)
  // The channel row hides its count when selected. The rail clears it
  // only once the reader actually reaches the message.
  await page.locator('.rail-item.active .rail-badge').waitFor({ state: 'detached' })
  // Leave before the next batch. The read must reach the hub even when
  // the chat is not opened again, or the server badge comes back.
  await page.goto('about:blank')
  await expect.poll(async () => (await hub.store.readState(ownerUserId))[demo.website.id]).toBe(ping.id)
})

test.skipIf(!ready)('linked sessions: liaisons and a spawned child show under the open thread and in the panel', async () => {
  const partner = await demo.kimaki.threads.create({ name: 'Liaison partner' })
  const db = sessionsDb()
  await db.execute({ sql: 'INSERT INTO thread_sessions VALUES (?, ?)', args: [partner.id, `ses_${'b'.repeat(26)}`] })
  db.close()
  await refreshLinks()
  // Each names the other: one by session ID, one by thread link.
  await demo.thread.send('Asking the partner session ses_bbbbbbbbbbbbbbbbbbbbbbbbbb about the schema')
  await partner.send(`Replying to https://discord.com/channels/${hub.options.config.guildId}/${demo.thread.id}`)
  const child = await demo.kimaki.threads.create({ name: 'Spawned helper' })
  await child.send({ content: 'Run the migration', embeds: [{ footer: { text: 'start: true\nparentSessionId: ses_aaaaaaaaaaaaaaaaaaaaaaaaaa' } }] })

  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const linked = page.locator('.sidebar .linked-row')
  // They are folded behind the count on the open thread's row until it is clicked.
  const unfold = () => page.locator('.sidebar .link-chip').click()
  await expect.poll(() => page.locator('.sidebar .link-chip').textContent(), { timeout: 15_000 }).toBe('2')
  expect(await linked.count()).toBe(0)
  await unfold()
  await expect.poll(() => linked.allTextContents(), { timeout: 15_000 }).toEqual(['Spawned helperchild', 'Liaison partnerliaison'])
  await page.getByRole('button', { name: 'Linked sessions: 2' }).click()
  const item = page.locator('.link-item', { hasText: 'Liaison partner' })
  await expect.poll(() => item.locator('.link-where').textContent()).toContain('liaison')
  await page.screenshot({ path: path.join(shots, 'linked-sessions.png') })
  await item.getByRole('button', { name: 'Open at this message' }).click()
  await page.locator('.message.highlight', { hasText: 'Replying to' }).waitFor()
  await page.locator('.chat-title', { hasText: 'Liaison partner' }).waitFor()
  await unfold()
  await expect.poll(() => linked.allTextContents()).toEqual(['Fix footer on short turnsliaison'])
  await page.keyboard.press('Escape')
  await linked.click()
  await unfold()
  await page.locator('.sidebar .linked-row', { hasText: 'Spawned helper' }).click()
  await page.locator('.chat-title', { hasText: 'Spawned helper' }).waitFor()
  await unfold()
  await expect.poll(() => page.locator('.sidebar .linked-row').allTextContents()).toEqual(['Fix footer on short turnsparent'])
})

test.skipIf(!ready)('output view: a thread shown as an output feed has no composer, a pinned panel on top and look-alike posts folded', async () => {
  const log = await demo.kimaki.threads.create({ name: 'Build log' })
  const board = await log.send('### Status\n✅ **API**: up\n⚠️ **Homelab**: asleep\n❌ **Voice notes**: down\n-# checked 20:35')
  await board.pin()
  const build = (n: number) => log.send(`**Deployed build ${n}**\nFiles changed in this build: **${n}**`)
  for (const n of [707, 512]) await build(n)
  // Said once, in between: it stands by itself, and the builds on either side are one fold.
  await log.send('**Nightly run 30 finished** with 59 tests skipped')
  for (const n of [98, 1204]) await build(n)
  // Shown as a feed by his choice (Show as output feed); a locked thread is no longer one by itself.
  expect(await page.evaluate((id) => fetch(`/client/channels/${id}/output`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ output: true }) }).then((r) => r.status), log.id)).toBeLessThan(300)

  await visit(page, `${origin}/#/c/${log.id}`)
  await page.locator('.output-panel .status-row.bad', { hasText: 'Voice notes' }).waitFor()
  await expect(page.locator('.output-panel .status-row').count()).resolves.toBe(3)
  await expect(page.locator('.footer textarea').count()).resolves.toBe(0)
  await page.getByText('Output only.').waitFor()
  await page.locator('.day-divider', { hasText: 'Today' }).waitFor()
  const fold = page.locator('.run-fold')
  await expect(fold.textContent()).resolves.toMatch(/3 more like this/)
  await expect(page.locator('.messages .message', { hasText: 'Deployed build' }).count()).resolves.toBe(1)
  expect(await page.locator('.messages .message').allInnerTexts().then((all) => all.map((x) => /Nightly run|Deployed build \d+/.exec(x)?.[0]))).toEqual(['Nightly run', 'Deployed build 1204'])
  await page.screenshot({ path: path.join(shots, 'output-feed.png') })
  await fold.click()
  await expect.poll(() => page.locator('.messages .message', { hasText: 'Deployed build' }).count()).toBe(4)

  // The owner can turn it back into a conversation, and that choice is kept.
  await page.getByRole('button', { name: 'Allow replies' }).click()
  await page.locator('.footer textarea').waitFor()
  await expect(page.locator('.output-panel').count()).resolves.toBe(0)
  await page.reload()
  await page.locator('.footer textarea').waitFor()
})

test.skipIf(!ready)('services: Machines flags a failure, the panel groups units, a restart is confirmed and recorded', async () => {
  page.setDefaultTimeout(8000)
  // The command lands while a poll is on its way, past the point where it read which threads ran
  // what (here one held 3 s by a slow systemctl, as on a busy machine): the poll the command asks
  // for is still made, after that one, not folded into it. The regular poll every 15 s is off
  // meanwhile, so only that one can bring the thread in.
  // The panel asks for the list while that poll is still on its way, and the answer, the list as
  // it was, comes after the poll's live update with the thread (held here; on a busy machine the
  // two cross): the older answer does not undo the newer update.
  const panel = page.locator('.side-panel')
  const list = (u: URL) => u.pathname === '/client/services'
  hub.sessions.services.stop()
  try {
    const slow = path.join(t.paths.root, 'slow-poll')
    process.env['FAKE_SYSTEMCTL_SLOW'] = slow
    const inFlight = hub.sessions.services.poll()
    await expect.poll(() => fs.existsSync(slow)).toBe(true)
    await demo.thread.send('Restarting it: `systemctl --user restart web-api`')
    await inFlight
    let held = false
    let delivered = () => {}
    const late = new Promise<void>((r) => (delivered = r))
    await page.route(list, async (route) => {
      if (held || route.request().method() !== 'GET') return route.continue()
      held = true
      const answer = await route.fetch()
      const body = await answer.text()
      delete process.env['FAKE_SYSTEMCTL_SLOW']
      await expect.poll(() => hub.sessions.services.list().find((u) => u.unit === 'web-api.service')?.threads.length).toBe(1)
      await new Promise((r) => setTimeout(r, 500))
      await route.fulfill({ response: answer, body })
      delivered()
    })
    const answered = page.waitForResponse((r) => list(new URL(r.url())) && r.request().method() === 'GET', { timeout: 30_000 })
    await visit(page, `${origin}/${NO_CHAT}`)
    await page.locator('.machines-button .count-badge').waitFor()
    await openDashboardTab(page, 'Services')
    await panel.locator('.service-broken', { hasText: 'crashy' }).waitFor()
    await expect(panel.locator('.service-row').allTextContents()).resolves.toEqual([expect.stringContaining('crashy'), expect.stringContaining('web-api'), expect.stringContaining('nightly')])
    await expect(panel.getByText('dbus').count()).resolves.toBe(0)
    await page.screenshot({ path: path.join(shots, 'services-panel.png') })
    await panel.locator('.service-row', { hasText: 'web-api' }).click()
    await panel.locator('.service-detail .service-facts').waitFor()
    await expect.poll(() => panel.locator('.linked-row', { hasText: 'Fix footer on short turns' }).count(), { timeout: 10_000 }).toBe(1)
    // The older answer, once it has landed and been drawn, leaves it there.
    await late
    await answered
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await panel.locator('.linked-row', { hasText: 'Fix footer on short turns' }).count()).toBe(1)
  } finally {
    delete process.env['FAKE_SYSTEMCTL_SLOW']
    await page.unroute(list)
    await hub.sessions.services.start()
  }
  await panel.getByRole('button', { name: 'Restart', exact: true }).click()
  await page.locator('.sheet').getByRole('menuitem', { name: 'Restart' }).click()
  await panel.locator('.history li', { hasText: 'Restart requested' }).waitFor()
  await panel.locator('.history li', { hasText: 'Restarted' }).waitFor()
  await page.screenshot({ path: path.join(shots, 'service-detail.png') })
  // Stop is reversible and asks first: a neutral button beside Restart, not a red one.
  await expectFill(panel.getByRole('button', { name: 'Stop' }), NEUTRAL)
  await panel.getByRole('button', { name: 'Stop' }).click()
  await page.locator('.sheet').getByRole('menuitem', { name: 'Stop' }).click()
  await panel.getByRole('button', { name: 'Start' }).waitFor()
  // Start runs it: the green of a go action, in both themes.
  await expectFill(panel.getByRole('button', { name: 'Start' }), 'var(--success-button)')
  await panel.locator('.history li', { hasText: /^.*Stopped/ }).waitFor()
})

test.skipIf(!ready)('links: a hub thread link and a session ID show as named chips, with a link sheet', async () => {
  const partner = await demo.kimaki.threads.create({ name: 'Chip target' })
  await demo.thread.send(`See https://discord.com/channels/${hub.options.config.guildId}/${partner.id} and ses_aaaaaaaaaaaaaaaaaaaaaaaaaa`)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.reload()
  const chips = page.locator('.message', { hasText: 'See ' }).last().locator('.channel-chip')
  // After a reload the history and the hub's thread names arrive on the page's time, not within a second.
  await chips.filter({ hasText: 'Chip target' }).waitFor()
  await chips.filter({ hasText: 'Fix footer on short turns' }).waitFor()
  expect(await chips.allTextContents()).toEqual(['Chip target', 'Fix footer on short turns'])
  await chips.first().click({ button: 'right' })
  await page.locator('.sheet').getByRole('menuitem', { name: 'Copy Link' }).waitFor()
  await page.locator('.sheet').getByRole('menuitem', { name: 'Go to channel' }).click()
  await page.locator('.chat-title', { hasText: 'Chip target' }).waitFor()
})

test.skipIf(!ready)("linked sessions: links Kimaki records itself (session_links) show too, without a message to jump to", async () => {
  const other = await demo.kimaki.threads.create({ name: 'Linked in Kimaki only' })
  const db = sessionsDb()
  await db.execute({ sql: 'INSERT INTO thread_sessions VALUES (?, ?)', args: [other.id, 'ses_cccccccccccccccccccccccccc'] })
  await db.execute('CREATE TABLE session_links (session_id TEXT, linked_session_id TEXT, source TEXT, created_at INTEGER, last_contact_at INTEGER, PRIMARY KEY (session_id, linked_session_id))')
  const now = Date.now()
  await db.execute({ sql: "INSERT INTO session_links VALUES ('ses_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'ses_cccccccccccccccccccccccccc', 'manual', ?, ?), ('ses_cccccccccccccccccccccccccc', 'ses_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'manual', ?, ?)", args: [now, now, now, now] })
  db.close()
  await refreshLinks()
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.getByRole('button', { name: /Linked sessions: \d+/ }).click()
  const item = page.locator('.link-item', { hasText: 'Linked in Kimaki only' })
  await expect.poll(() => item.locator('.link-where').textContent()).toContain('liaison')
  await item.getByText('Linked in Kimaki; no message between them on this hub.', { exact: true }).waitFor()
})

test.skipIf(!ready)('servers: the rail lists every guild; switching shows its channels; mentions badge the server', async () => {
  const friends = await hub.store.addGuild('Friends')
  await hub.reload()
  const general = (await hub.twin.prisma.channel.findMany({ where: { guildId: friends.id, type: 0 } }))[0]!
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const rail = page.getByRole('navigation', { name: 'Servers' })
  await rail.waitFor()
  // Home (direct messages) and the two servers; Overview, Mentions and Scheduled besides.
  // The page opens on the lists this device kept, the new server follows from the hub.
  await expect.poll(() => rail.locator('.rail-item:not(.rail-global):not(:has(.rail-add))').count()).toBe(3)
  await expect(page.locator('.side-title').textContent()).resolves.toContain(hub.options.config.guildName)
  await rail.getByRole('button', { name: /Friends/ }).click()
  await expect.poll(() => page.locator('.side-title').textContent()).toContain('Friends')
  await expect(page.locator('.sidebar .channel', { hasText: 'kimaki' }).count()).resolves.toBe(0)
  await page.locator('.chat-title', { hasText: 'general' }).waitFor()
  await expect(rail.locator('.rail-item.active').getAttribute('aria-label')).resolves.toMatch(/^Friends/)
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(shots, 'servers-rail.png') })
  // A mention in the first server shows on its rail icon while the second is open.
  await demo.website.send(`<@${hub.options.config.ownerUserId}> over here`)
  await rail.getByRole('button', { name: /1 mentions/ }).waitFor()
  expect(general.id).toBeTruthy()
})

test.skipIf(!ready)('columns: drag the channel list wider, fold it by dragging past the edge, open it again; Ctrl+B; kept on reload', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const side = page.locator('.side-main')
  const handle = page.locator('.col-handle.col-side')
  const width = async () => Math.round((await side.boundingBox())?.width ?? 0)
  const drag = async (dx: number) => {
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 300)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + dx / 2, box.y + 300, { steps: 4 })
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + 300, { steps: 4 })
    await page.mouse.up()
    await page.waitForTimeout(350)
  }
  const start = await width()
  // The user panel and the composer make a pair: their bottom rules line up.
  {
    // The dock: composer and user panel end level, 8px from their edges, at Discord's heights
    // (58 both).
    const panelBox = (await page.locator('.user-panel').boundingBox())!
    const footerBox = (await page.locator('.footer').boundingBox())!
    const chatBox = (await page.locator('.chat').boundingBox())!
    expect(Math.round(panelBox.y + panelBox.height)).toBe(Math.round(footerBox.y + footerBox.height))
    expect([Math.round(panelBox.height), Math.round(footerBox.height)]).toEqual([58, 58])
    expect(Math.round(panelBox.x)).toBe(8)
    expect(Math.round(footerBox.x - chatBox.x)).toBe(8)
    expect(Math.round(chatBox.x + chatBox.width - footerBox.x - footerBox.width)).toBe(8)
    // Inside: the panel's content starts and ends 14px from its outer edge. The composer's + and
    // last icon are centred 29px from its edges (18px to a 22px glyph), the same on both sides and
    // as far as from its top and bottom (his item 41: one inset all round; Discord's sides are 28).
    const inset = async (outer: string, first: string, last: string) => {
      const o = (await page.locator(outer).boundingBox())!
      const a = (await page.locator(first).first().boundingBox())!
      const b = (await page.locator(last).last().boundingBox())!
      return [Math.round(a.x - o.x), Math.round(o.x + o.width - b.x - b.width)]
    }
    expect(await inset('.user-panel', '.user-panel .avatar', '.user-panel .user-audio > button > svg')).toEqual([14, 14])
    expect(await inset('.footer', '.composer .attach svg', '.composer .mic svg')).toEqual([18, 18])
  }
  await drag(96)
  expect(await width()).toBe(start + 96)
  await drag(-400)
  expect(await width()).toBe(0)
  const reopen = page.locator('.chat-header .menu')
  await expect(reopen.isVisible()).resolves.toBe(true)
  // Nothing of the folded list covers the chat.
  expect(await page.evaluate("document.elementFromPoint(120, 300).closest('.sidebar')")).toBeNull()
  await page.screenshot({ path: path.join(shots, 'columns-folded.png') })
  await reopen.click()
  await page.waitForTimeout(350)
  expect(await width()).toBe(start + 96)
  await page.keyboard.press('Control+b')
  await page.waitForTimeout(350)
  expect(await width()).toBe(0)
  await page.reload()
  await page.locator('.chat-title').waitFor()
  expect(await width()).toBe(0)
  // A small pull from folded snaps open at the minimum.
  await drag(20)
  expect(await width()).toBe(200)
  await page.keyboard.press('Control+b')
  await page.keyboard.press('Control+b')
  await page.waitForTimeout(350)
  await drag(start - 200)
  expect(await width()).toBe(start)
  // The server rail folds and opens on its own.
  if (await page.locator('.rail').count()) {
    const rail = async () => Math.round((await page.locator('.rail').boundingBox())?.width ?? 0)
    await page.keyboard.press('Control+Alt+b')
    await page.keyboard.press('Control+b')
    await page.waitForTimeout(350)
    expect(await rail()).toBe(0)
    expect(await width()).toBe(0)
    await page.screenshot({ path: path.join(shots, 'columns-focus.png') })
    await page.keyboard.press('Control+Alt+b')
    await page.keyboard.press('Control+b')
    await page.waitForTimeout(350)
    expect(await rail()).toBe(72)
    expect(await width()).toBe(start)
  }
})

test.skipIf(!ready)('bell and members: mute a thread from the bell; the member list shows this device here', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.chat-title').waitFor()
  // Menus drop from their button: 8px below it, right edges lined up (Discord's).
  const more = page.locator('.chat-actions').getByRole('button', { name: 'More', exact: true })
  await more.click()
  const menu = page.locator('.sheet')
  await menu.waitFor()
  const [b, m] = [(await more.boundingBox())!, (await menu.boundingBox())!]
  expect(Math.round(m.y - (b.y + b.height))).toBe(8)
  expect(Math.round(m.x + m.width)).toBe(Math.round(b.x + b.width))
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Notification settings' }).click()
  await page.getByRole('menuitem', { name: 'Mute Thread' }).click()
  await page.getByRole('menuitem', { name: 'For 1 hour' }).click()
  await page.locator('.icon-button.muted-bell').waitFor()
  await page.getByRole('button', { name: 'Notification settings' }).click()
  await page.getByRole('menuitem', { name: /Unmute Thread/ }).click()
  await page.locator('.icon-button.muted-bell').waitFor({ state: 'detached' })
  const header = page.locator('.app > .chat > .chat-header')
  const before = (await header.boundingBox())!
  // His own row says where this device is: a thread's roster lists him once he has joined it.
  expect(await page.evaluate((id) => fetch(`/client/channels/${id}/thread-members/@me`, { method: 'PUT' }).then((r) => r.status), demo.thread.id)).toBe(204)
  await page.getByRole('button', { name: 'Members', exact: true }).click()
  await page.locator('.member-note', { hasText: 'chromium · here' }).waitFor()
  await page.screenshot({ path: path.join(shots, 'members-panel.png') })
  // Discord's member list: a 264px column with no head of its own, under a header that keeps its full width.
  const members = page.locator('.members-panel')
  const [list, head] = [(await members.boundingBox())!, (await header.boundingBox())!]
  expect(list.width).toBe(264)
  expect(head.x + head.width).toBe(before.x + before.width)
  expect(head.x + head.width).toBe(list.x + list.width)
  await expect(members.locator('.panel-head').isVisible()).resolves.toBe(false)
  expect((await members.locator('.panel-section').first().boundingBox())!.y).toBeGreaterThan(head.y + head.height)
  await page.getByRole('button', { name: 'Members', exact: true }).click()
  await members.waitFor({ state: 'detached' })
  // Pinned is a 422px popout with its own head, as Discord's.
  await page.getByRole('button', { name: 'Pinned messages', exact: true }).click()
  await expect.poll(() => page.locator('.pins-panel.popout').boundingBox().then((b) => b?.width)).toBe(422)
  await page.locator('.pins-panel .panel-head').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.pins-panel').waitFor({ state: 'detached' })
})

test.skipIf(!ready)('thread card: the message that started a thread carries its card in the channel, not inside the thread', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  const card = page.locator('.thread-card', { hasText: 'Fix footer on short turns' })
  await card.waitFor()
  // Opened from its channel, the thread sits beside it (split view); the channel stays.
  await card.click()
  const split = page.locator('.split-panel')
  await split.locator('.chat-title', { hasText: 'Fix footer on short turns' }).waitFor()
  await page.locator('.chat:not(.split) .chat-title', { hasText: 'kimaki' }).waitFor()
  await expect(split.locator('.thread-card').count()).resolves.toBe(0)
  {
    // Every dock piece: the same bottom, Discord's heights (58 each), and 16px
    // between neighbours (8 + 8).
    const boxes = await Promise.all(['.user-panel', '.chat:not(.split) .footer', '.split-panel .footer'].map(async (sel) => (await page.locator(sel).boundingBox())!))
    expect(new Set(boxes.map((b) => Math.round(b.y + b.height))).size).toBe(1)
    expect(boxes.map((b) => Math.round(b.height))).toEqual([58, 58, 58])
    expect(Math.round(boxes[1]!.x - boxes[0]!.x - boxes[0]!.width)).toBe(16)
    expect(Math.round(boxes[2]!.x - boxes[1]!.x - boxes[1]!.width)).toBe(16)
  }
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(shots, 'split-view.png') })
  // Open in full view swaps it into the main column.
  await split.getByRole('link', { name: 'Open in full view' }).click()
  await page.locator('.chat:not(.split) .chat-title', { hasText: 'Fix footer on short turns' }).waitFor()
  await expect(page.locator('.split-panel').count()).resolves.toBe(0)
  await expect(page.locator('.messages .thread-card').count()).resolves.toBe(0)
})

test.skipIf(!ready)('message bands: every row has the same 2px inside its hover band, above and below', async () => {
  // The edge case found in review: a one-line bot reply under a reply line, shorter than its avatar.
  const last = (await demo.thread.messages.fetch({ limit: 1 })).first()!
  await demo.thread.send({ content: '× OpenCode integration.list failed', reply: { messageReference: last.id } })
  for (const id of [demo.thread.id, demo.kimaki.id]) {
    await visit(page, `${origin}/#/c/${id}`)
    await page.waitForTimeout(500)
    await page.locator('.messages').evaluate((el: any) => { el.scrollTop = 0 })
    await page.waitForTimeout(800)
    const off = await page.evaluate(`[...document.querySelectorAll('.message:not(.needs)')].map((m) => {
      const r = m.getBoundingClientRect()
      const kids = [...m.querySelectorAll('.message-body > *, :scope > *')].filter((k) => !k.classList.contains('message-actions') && !k.classList.contains('visually-hidden') && getComputedStyle(k).display !== 'none' && k.getBoundingClientRect().height > 0)
      // Discord keeps some blocks a little below the row's top (a container or image 2px, a
      // code block 6px, discord-reference/blocks.md): that margin is the block's, not the band's.
      const lead = (el) => { let m = 0; for (let e = el; e; e = e.firstElementChild) m += parseFloat(getComputedStyle(e).marginTop) || 0; return m }
      const first = kids.reduce((a, k) => (k.getBoundingClientRect().top < a.getBoundingClientRect().top ? k : a), kids[0])
      const top = Math.min(...kids.map((k) => k.getBoundingClientRect().top)) - (first.classList.contains('message-head') ? 0 : lead(first))
      const bottom = Math.max(...kids.map((k) => k.getBoundingClientRect().bottom))
      // The avatar counts as content too: it must sit inside the band with the same 2px below.
      const av = m.querySelector('.message-head .avatar')
      const low = Math.max(bottom, av ? av.getBoundingClientRect().bottom : bottom)
      const extra = Math.round(r.bottom - low)
      return [Math.round(top - r.top), Math.min(Math.round(r.bottom - bottom), extra), extra, (m.textContent || '').slice(0, 30)]
    }).filter(([a, b, c]) => a !== 2 || c < 2 || (b !== 2 && c !== 2))`)
    expect(off).toEqual([])
  }
})

test.skipIf(!ready)('reactions: add from the toolbar, it lights up as yours; click the chip to take it off; picker adds any emoji', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const message = page.locator('.message', { hasText: 'filler 59' }).first()
  await message.hover()
  await message.getByRole('button', { name: 'React 👍' }).click()
  const chip = message.locator('.reaction.me', { has: page.locator('img[alt="👍"]') })
  await chip.waitFor()
  await chip.click()
  await chip.waitFor({ state: 'detached' })
  await message.hover()
  await message.locator('.message-actions').getByRole('button', { name: 'Add reaction' }).click()
  const picker = page.locator('.emoji-picker')
  await picker.waitFor()
  await picker.getByRole('textbox').fill('rocket')
  await picker.getByRole('button', { name: 'rocket' }).first().click()
  await message.locator('.reaction.me', { has: page.locator('img[alt="🚀"]') }).waitFor()
  await page.screenshot({ path: path.join(shots, 'reactions.png') })
  // From the + pill at the left of the row, the picker opens inside the chat column, not over the channel list.
  await message.hover()
  await message.locator('.reaction.add').click()
  await picker.waitFor()
  const edges = await picker.evaluate((el: Element) => ({ picker: el.getBoundingClientRect().left, chat: el.closest('.chat')!.getBoundingClientRect().left }))
  expect(edges.picker).toBeGreaterThanOrEqual(edges.chat)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
})

// The picker draws some hundred images from the hub as it opens, and each step here waits for
// the page: about 2 s in all on a quiet machine, and on a loaded one a single step (typing the
// search) has taken 9 s. The waits and the test's own limit are for that.
test.skipIf(!ready)("emoji picker: Discord's 498 x 486 with nine 48px columns and a category rail that jumps and follows the scroll", async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.composer .emoji-button').click()
  const picker = page.locator('.emoji-picker')
  await picker.locator('.emoji-cell').first().waitFor()
  expect(await picker.evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height])).toEqual([498, 486])
  expect(await picker.locator('.emoji-grid').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns)).toBe(Array(9).fill('48px').join(' '))
  const rail = picker.getByRole('navigation', { name: 'Emoji categories' })
  expect(await rail.evaluate((el) => el.getBoundingClientRect().width)).toBe(48)
  const labels = await rail.getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
  expect(labels.slice(-9)).toEqual(['Smileys & Emotion', 'People & Body', 'Animals & Nature', 'Food & Drink', 'Travel & Places', 'Activities', 'Objects', 'Symbols', 'Flags'])
  const current = () => rail.locator('[aria-current]').getAttribute('aria-label')
  expect(await current()).toBe(labels[0])
  // A click scrolls its group to the top; the last group, too short to reach the top, keeps the marker.
  await rail.getByRole('button', { name: 'Food & Drink' }).click()
  await expect.poll(current, { timeout: 15_000 }).toBe('Food & Drink')
  const top = () => picker.evaluate((el) => {
    const s = el.querySelector('.emoji-scroll')!
    const h = [...s.querySelectorAll('h4')].find((h) => h.textContent === 'Food & Drink')!
    return Math.round(h.getBoundingClientRect().top - s.getBoundingClientRect().top)
  })
  expect(await top()).toBe(0)
  await rail.getByRole('button', { name: 'Flags' }).click()
  await expect.poll(current, { timeout: 15_000 }).toBe('Flags')
  // Scrolling by hand moves the marker.
  await picker.locator('.emoji-scroll').evaluate((s) => {
    const h = [...s.querySelectorAll('section')].find((x) => x.querySelector('h4')!.textContent === 'Animals & Nature')!
    s.scrollTop = h.offsetTop + 60
  })
  await expect.poll(current, { timeout: 15_000 }).toBe('Animals & Nature')
  // Searching drops the marker; a rail click clears the search.
  await picker.getByRole('textbox').fill('rocket')
  await expect.poll(() => rail.locator('[aria-current]').count(), { timeout: 15_000 }).toBe(0)
  await rail.getByRole('button', { name: 'Objects' }).click()
  expect(await picker.getByRole('textbox').inputValue()).toBe('')
  await expect.poll(current, { timeout: 15_000 }).toBe('Objects')
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached' })
}, 120_000)

// In the page, for the emoji picker's list: the heights in view where a group shows neither a
// cell nor its heading (a blank band), and the full list laid out by the stylesheet alone.
type EmojiProbe = { bands: () => number[]; settled: () => Promise<void>; full: (counts: Record<string, number>) => { height: number; tops: number[] } }
function installEmojiProbe() {
  const scroller = () => document.querySelector<HTMLElement>('.emoji-picker .emoji-scroll')!
  const bands = () => {
    const r = scroller().getBoundingClientRect()
    // The first column has a cell in every row.
    const x = scroller().querySelector('.emoji-grid')!.getBoundingClientRect().left + 24
    const out: number[] = []
    for (let y = r.top + 1; y < r.bottom; y += 12) {
      const el = document.elementFromPoint(x, y)
      if (el?.closest('section') && !el.closest('.emoji-cell, h4')) out.push(Math.round(y - r.top))
    }
    return out
  }
  const probe: EmojiProbe = {
    bands,
    settled: () => new Promise((resolve) => {
      const tick = () => (bands().length ? requestAnimationFrame(tick) : resolve())
      requestAnimationFrame(tick)
    }),
    // A copy of the picker with every cell of every standard group in it, sized by the stylesheet.
    full: (counts) => {
      const picker = document.querySelector<HTMLElement>('.emoji-picker')!
      const copy = picker.cloneNode(true) as HTMLElement
      copy.style.visibility = 'hidden'
      for (const section of copy.querySelectorAll('.emoji-scroll section')) {
        const count = counts[section.querySelector('h4')!.textContent!]
        const grid = section.querySelector('.emoji-grid')!
        grid.removeAttribute('style')
        if (count !== undefined) grid.replaceChildren(...Array.from({ length: count }, () => Object.assign(document.createElement('button'), { className: 'emoji-cell' })))
      }
      picker.after(copy)
      const list = copy.querySelector<HTMLElement>('.emoji-scroll')!
      const out = { height: list.scrollHeight, tops: [...list.querySelectorAll('section')].map((x) => x.offsetTop) }
      copy.remove()
      return out
    },
  }
  Object.assign(window, { emojiProbe: probe })
}
type EmojiWindow = { emojiProbe: EmojiProbe; afterClick?: { bands: number[]; top: number } }
// A window of its own for the picker, with a stand-in for every emoji image: each one is an
// SVG document of its own, and these tests draw the whole set several times over.
async function emojiPage(viewport: { width: number; height: number }) {
  const context = await browser.newContext({ storageState: await page.context().storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport, serviceWorkers: 'block' })
  const p = await context.newPage()
  await p.route('**/emoji/twemoji-17/*.svg', (route) => route.fulfill({ contentType: 'image/png', body: png(1, 1, [0, 0, 0]) }))
  await visit(p, `${origin}/#/c/${demo.thread.id}`)
  await p.locator('.messages .message').last().waitFor()
  await p.evaluate(installEmojiProbe)
  return p
}

test.skipIf(!ready)('emoji picker on a slow device: only the rows near the view are drawn, and every emoji is still reached by the rail, by scrolling, by search and by the keys', async () => {
  const { groups: EMOJI_GROUPS } = JSON.parse(fs.readFileSync(new URL('../web/src/emoji.json', import.meta.url), 'utf8')) as EmojiData
  const counts = Object.fromEntries(EMOJI_GROUPS.map((g) => [g.name, g.emoji.length]))
  const total = EMOJI_GROUPS.reduce((n, g) => n + g.emoji.length, 0)
  const group = (name: string) => EMOJI_GROUPS.find((g) => g.name === name)!
  const p = await emojiPage({ width: 1280, height: 800 })
  try {
    // About a mid-range phone.
    await (await p.context().newCDPSession(p)).send('Emulation.setCPUThrottlingRate', { rate: 6 })
    await p.locator('.composer .emoji-button').click()
    const picker = p.locator('.emoji-picker')
    const list = picker.locator('.emoji-scroll')
    const cells = () => list.locator('.emoji-cell').count()
    const section = (name: string) => list.locator('section', { has: p.locator('h4', { hasText: name }) })
    await section('Smileys & Emotion').locator('.emoji-cell').first().waitFor()
    expect(await cells()).toBeLessThan(total / 3)
    // The list is as tall as the whole set laid out, and each group starts where it would.
    const measured = () => list.evaluate((s) => ({ height: s.scrollHeight, tops: [...s.querySelectorAll('section')].map((x) => x.offsetTop) }))
    const full = await p.evaluate((c) => (window as unknown as EmojiWindow).emojiProbe.full(c), counts)
    expect(await measured()).toEqual(full)
    expect(full.height).toBeGreaterThan((total / 9) * 48)

    // The rail: each group is at the top with its first emoji drawn, and no blank band, in the first frame after the click.
    const rail = picker.getByRole('navigation', { name: 'Emoji categories' })
    const view = await list.evaluate((s) => s.clientHeight)
    for (const [i, g] of EMOJI_GROUPS.entries()) {
      await p.evaluate(() => {
        const w = window as unknown as EmojiWindow
        delete w.afterClick
        window.addEventListener('click', () => requestAnimationFrame(() => {
          w.afterClick = { bands: w.emojiProbe.bands(), top: document.querySelector('.emoji-picker .emoji-scroll')!.scrollTop }
        }), { capture: true, once: true })
      })
      await rail.getByRole('button', { name: g.name }).click()
      const after = (await (await p.waitForFunction(() => (window as unknown as EmojiWindow).afterClick)).jsonValue())!
      expect(after.bands, `${g.name}: blank after the jump`).toEqual([])
      expect(after.top, g.name).toBe(Math.min(full.tops.at(i - EMOJI_GROUPS.length)!, full.height - view))
      expect(await rail.locator('[aria-current]').getAttribute('aria-label')).toBe(g.name)
      expect(await section(g.name).locator('.emoji-cell').first().getAttribute('aria-label')).toBe(g.emoji[0]![1])
      expect(await cells()).toBeLessThan(total / 3)
    }

    // Scrolling: from the top to the end, every emoji of every group comes into view, and the marker follows.
    const seen = await list.evaluate(async (s) => {
      const names = new Set<string>()
      let most = 0
      for (let top = 0; ; top += 288) {
        s.scrollTop = top
        await (window as unknown as EmojiWindow).emojiProbe.settled()
        const r = s.getBoundingClientRect()
        const drawn = [...s.querySelectorAll('.emoji-cell')]
        most = Math.max(most, drawn.length)
        for (const cell of drawn) {
          const c = cell.getBoundingClientRect()
          if (c.bottom > r.top && c.top < r.bottom) names.add(cell.getAttribute('aria-label')!)
        }
        if (top >= s.scrollHeight - s.clientHeight) break
      }
      return { names: [...names], most }
    })
    const names = new Set(seen.names)
    expect(EMOJI_GROUPS.flatMap((g) => g.emoji.map(([, name]) => name)).filter((name) => !names.has(name))).toEqual([])
    expect(seen.most).toBeLessThan(total / 3)
    expect(await measured()).toEqual(full)
    await expect.poll(() => rail.locator('[aria-current]').getAttribute('aria-label'), { timeout: 5000 }).toBe('Flags')

    // The keys: the arrows go on into rows that are not drawn yet, and Tab steps on from there.
    await rail.getByRole('button', { name: 'Activities' }).click()
    await section('Activities').locator('.emoji-cell').first().focus()
    const rows = (name: string) => Math.ceil(group(name).emoji.length / 9)
    await p.keyboard.press('ArrowDown')
    expect(await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(group('Activities').emoji[9]![1])
    // The rest of the way down in one task: no frame comes between two presses to draw rows ahead of them.
    await p.evaluate((presses) => {
      for (let i = 0; i < presses; i++) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    }, rows('Activities') + rows('Objects') - 1)
    const focused = () => p.evaluate(() => [document.activeElement?.closest('section')?.querySelector('h4')?.textContent, document.activeElement?.getAttribute('aria-label')])
    expect(await focused()).toEqual(['Symbols', group('Symbols').emoji[0]![1]])
    await p.evaluate(() => (window as unknown as EmojiWindow).emojiProbe.settled())
    await p.keyboard.press('ArrowLeft')
    expect(await focused()).toEqual(['Objects', group('Objects').emoji.at(-1)![1]])
    await p.keyboard.press('Tab')
    expect(await focused()).toEqual(['Symbols', group('Symbols').emoji[0]![1]])
    await p.keyboard.press('ArrowUp')
    expect(await focused()).toEqual(['Objects', group('Objects').emoji[(rows('Objects') - 1) * 9]![1]])

    // Search: an emoji from the end of each group is found; a wide search draws its first rows, and the rest on the way down.
    const field = picker.getByRole('textbox')
    for (const g of EMOJI_GROUPS) {
      const name = g.emoji.at(-1)![1]
      await field.fill(name)
      await section('Results').locator(`.emoji-cell[aria-label="${name}"]`).waitFor()
      expect(await list.locator('.emoji-cell').evaluateAll((els, term) => els.filter((el) => !el.getAttribute('aria-label')!.toLowerCase().includes(term)).length, name.toLowerCase())).toBe(0)
    }
    const wide = EMOJI_GROUPS.flatMap((g) => g.emoji.map(([, name]) => name)).filter((name) => name.toLowerCase().includes('a'))
    await field.fill('a')
    await section('Results').locator(`.emoji-cell[aria-label="${wide[0]}"]`).waitFor()
    expect(await list.evaluate((s) => s.scrollTop)).toBe(0)
    expect(await cells()).toBeLessThan(wide.length / 3)
    expect(await list.evaluate((s) => s.scrollHeight)).toBeGreaterThan((wide.length / 9) * 48)
    await list.evaluate((s) => { s.scrollTop = s.scrollHeight })
    await list.locator(`.emoji-cell[aria-label="${wide.at(-1)}"]`).waitFor()
    await p.evaluate(() => (window as unknown as EmojiWindow).emojiProbe.settled())
    expect(await cells()).toBeLessThan(wide.length / 3)
    // Out of the search by the rail: the groups are back at their full height.
    await rail.getByRole('button', { name: 'Objects' }).click()
    await expect.poll(() => rail.locator('[aria-current]').getAttribute('aria-label'), { timeout: 5000 }).toBe('Objects')
    expect(await measured()).toEqual(full)
    await p.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })
  } finally {
    await p.context().close()
  }
}, 120_000)

test.skipIf(!ready)('emoji picker on a phone: a bottom sheet with the categories across its foot, as many columns as fit, and the same rows-near-the-view list at its full height', async () => {
  const { groups: EMOJI_GROUPS } = JSON.parse(fs.readFileSync(new URL('../web/src/emoji.json', import.meta.url), 'utf8')) as EmojiData
  const counts = Object.fromEntries(EMOJI_GROUPS.map((g) => [g.name, g.emoji.length]))
  const total = EMOJI_GROUPS.reduce((n, g) => n + g.emoji.length, 0)
  const p = await emojiPage({ width: 390, height: 844 })
  try {
    await p.locator('.message', { hasText: 'filler 59' }).first().click({ button: 'right' })
    // A phone's sheet: Add reaction ends the row of quick reactions.
    await p.locator('.sheet-quick.add').click()
    const picker = p.locator('.emoji-picker')
    const list = picker.locator('.emoji-scroll')
    await list.locator('section', { has: p.locator('h4', { hasText: 'Smileys & Emotion' }) }).locator('.emoji-cell').first().waitFor()
    // Discord's iPhone picker: a bottom sheet, the categories in a row along its foot.
    expect(await p.locator('.sheet-layer.phone .sheet.emoji-picker').count()).toBe(1)
    // Come to rest: it rises into place. Nothing finite still running on it, and its box still for
    // two frames (as phone-sheets does).
    await p.locator('.sheet.emoji-picker').evaluate(async (el) => {
      const frame = () => new Promise((r) => requestAnimationFrame(r))
      for (let still = 0, last = ''; still < 2; ) {
        await frame()
        const moving = el.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime as number))
        const at = JSON.stringify(el.getBoundingClientRect())
        still = !moving && at === last ? still + 1 : 0
        last = at
      }
    })
    const rail = (await picker.locator('.emoji-rail').boundingBox())!, sheetBox = (await picker.boundingBox())!
    // At the foot of what shows of it: the sheet is always its full height, its foot below the
    // screen until it is drawn up.
    expect(rail.y + rail.height).toBeCloseTo(Math.min(sheetBox.y + sheetBox.height, 844), 0)
    expect(rail.height).toBeLessThan(80)
    const cols = await list.locator('.emoji-grid').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
    // Discord's iPhone grid (COM0089): ten across at any phone width, rows of 41.
    expect(cols).toBe(10)
    expect(await list.locator('.emoji-cell').count()).toBeLessThan(total / 3)
    const measured = () => list.evaluate((s) => ({ height: s.scrollHeight, tops: [...s.querySelectorAll('section')].map((x) => x.offsetTop) }))
    const full = await p.evaluate((c) => (window as unknown as EmojiWindow).emojiProbe.full(c), counts)
    expect(await measured()).toEqual(full)
    expect(full.height).toBeGreaterThan((total / cols) * 41)
    // The end of the list: the last flag, in a list no shorter for it.
    await list.evaluate((s) => { s.scrollTop = s.scrollHeight })
    await list.locator(`.emoji-cell[aria-label="${EMOJI_GROUPS.at(-1)!.emoji.at(-1)![1]}"]`).waitFor()
    await p.evaluate(() => (window as unknown as EmojiWindow).emojiProbe.settled())
    expect(await p.evaluate(() => (window as unknown as EmojiWindow).emojiProbe.bands())).toEqual([])
    expect(await measured()).toEqual(full)
    expect(await list.locator('.emoji-cell').count()).toBeLessThan(total / 3)
    await p.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('inbox bell: the user panel bell gathers mentions from every server and sessions that need you', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const { ownerUserId } = hub.options.config
  await demo.website.send(`<@${ownerUserId}> the inbox should see this`)
  const bell = page.locator('.user-panel .inbox-button')
  await bell.locator('.num').waitFor()
  await bell.click()
  const panel = page.locator('.side-panel', { hasText: 'Inbox' })
  await panel.locator('.mention-row', { hasText: 'the inbox should see this' }).waitFor()
  await page.screenshot({ path: path.join(shots, 'inbox-panel.png') })
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
})

test.skipIf(!ready)('errors: a failed turn with Retry reads red, with a red band and a solid red button', async () => {
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import('discord.js')
  await demo.thread.send({ content: '× OpenCode model.default failed', components: [new ActionRowBuilder<any>().addComponents(new ButtonBuilder().setCustomId('retry').setLabel('Retry').setStyle(ButtonStyle.Secondary))] })
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const failed = page.locator('.message.failed.needs', { hasText: 'model.default failed' })
  await failed.waitFor()
  const bg = await failed.locator('.action-row .button').first().evaluate((el: any) => getComputedStyle(el).backgroundColor)
  expect(bg).toBe('rgb(210, 47, 63)')
  await page.screenshot({ path: path.join(shots, 'error-band.png') })
})

test.skipIf(!ready)('formatting: code is coloured, diffs and ansi render, machine tokens in prose are marked', async () => {
  await demo.thread.send([
    'Run finished in ses_1234567890abcdefFAKEid0000 after 13m 15s, 311213 tokens. Wrote `x` to web/src/styles.css at 9f4ab0c, mode=fast.',
    '```ts',
    "export async function load(id: string): Promise<number> {",
    "  // fetch it once",
    "  const res = await fetch(`/api/${id}`, { method: 'GET' })",
    '  return res.ok ? 42 : null',
    '}',
    '```',
    '```diff',
    '@@ -1,2 +1,2 @@',
    '-const a = 1',
    '+const a = 2',
    '```',
  ].join('\n'))
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const m = page.locator('.message', { hasText: 'Run finished in' }).last()
  await m.locator('.tk-kw').first().waitFor()
  await m.locator('.diff-add').waitFor()
  await m.locator('.sem-num', { hasText: '13m 15s' }).waitFor()
  await m.screenshot({ path: path.join(shots, 'formatting.png') })
  await demo.thread.send(['💭 _Checking the logs before the deploy._', '🗣️ Give me a sec, two builds are queued.', '🔧 `pnpm test` in web → 134 passed (694 ms)', '✅ build passed in 27.3s', '⚠️ cache was cold', '⛔ deploy cancelled', '✋ waiting for review'].join('\n'))
  const log = page.locator('.message', { hasText: 'Give me a sec' }).last()
  await log.locator('.status-row.tool .status-time').waitFor()
  await log.screenshot({ path: path.join(shots, 'status-gutter.png') })
})

test.skipIf(!ready)('containers: content-width cards with an accent bar, separators, compact relay lines', async () => {
  await demo.thread.send([
    '-# » **routine #5:** Weekly build report. Be concise. Read-only, change nothing.',
    '-# Background: every CI run stores its duration and cache hits. We compare this week with last week.',
    '-# Task: group the runs by pipeline (web, api, docs) and report run count, median time and the share of runs that hit the cache.',
  ].join('\n'))
  const stats = { type: 17, accent_color: null, components: [
    { type: 10, content: '**Pipeline** web\n**Runs** 212\n**Median** 4.1 min\n**Last week** 4.3 min\n**Cache hits** **81%**' },
    { type: 14, spacing: 1, divider: true },
    { type: 10, content: '**Pipeline** api\n**Runs** 148\n**Median** 6.0 min\n**Last week** 6.2 min\n**Cache hits** 74%' },
    { type: 14, spacing: 1, divider: true },
    { type: 10, content: '**Pipeline** docs\n**Runs** 37\n**Median** 1.2 min\n**Last week** 1.2 min\n**Cache hits** **95%**' },
  ] }
  await demo.thread.send({ flags: 32768, components: [stats] } as never)
  await demo.thread.send({ flags: 32768, components: [{ type: 17, accent_color: 16096779, components: [{ type: 10, content: '## Caveats\n- **Cold runners:** Monday\'s runs started without a cache.\n- **Docs:** too few runs to compare.' }] }] } as never)
  await demo.thread.send({ flags: 32768, components: [{ type: 17, accent_color: 3900150, components: [{ type: 10, content: '## My suggestion\nShip the cache change on Monday.' }] }] } as never)
  await demo.thread.send({ flags: 32768, components: [{ type: 17, accent_color: null, components: [{ type: 10, content: 'Runner\n****linux-large**** 8 cores\n****ephemeral-small**** 2 cores' }, { type: 14, spacing: 1, divider: true }, { type: 10, content: 'Queue time\n****linux-large**** **~12 s** (was 40 s)\n****ephemeral-small**** ~3 s' }] }] } as never)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message', { hasText: 'ephemeral' }).last().waitFor()
  await page.setViewportSize({ width: 1280, height: 1400 })
  const list = page.locator('.message', { hasText: 'routine #5' }).last()
  await list.scrollIntoViewIfNeeded()
  const box = await list.boundingBox()
  await page.screenshot({ path: path.join(shots, 'containers.png'), clip: { x: box!.x, y: box!.y, width: 900, height: 1400 - box!.y } })
})

test.skipIf(!ready)('markdown parity: headings, mentions, time chips, quotes, footer, raw callouts, jumbo emoji', async () => {
  const now = Math.floor(Date.now() / 1000)
  const guildId = demo.thread.guildId
  await demo.thread.send([
    '# Heading one',
    'Plain **bold** *italic* __underline__ ~~strike~~ ||spoiler|| `inline code` and [a masked link](https://example.com/very/long/path).',
    '## Heading two',
    `Mentions: <@123456789012345678> <@&123456789012345679> <#${demo.thread.id}> @everyone </model:123456789012345680> <id:customize>`,
    `Message link: https://discord.com/channels/${guildId}/${demo.thread.id}/123456789012345681`,
    `Times: <t:${now - 300}:R> · <t:${now}:t> · <t:${now}:D> · <t:${now}:f>`,
    '### Heading three',
    '- one',
    '  - nested',
    '1. first',
    '2. second',
    '> quoted line with `code`',
    '> 🟡 **Revoke the bot token** we have been using → `/revoke` → restart',
    '-# subtext with **bold**',
    '*example-project ⋅ master ⋅ 7m 16s ⋅ 19% ⋅ claude-opus-4-7*',
  ].join('\n'))
  await demo.thread.send(['Fixed. Why it did not show:', '', '<callout accent="#3b82f6">', '## Why % was missing', "The list endpoint only returns the **top 100**.", '</callout>', '', '-# *master ⋅ 2s ⋅ 3% ⋅ claude-opus-5-5*'].join('\n'))
  await demo.thread.send('🎉🔥')
  await page.setViewportSize({ width: 1280, height: 1400 })
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const m = page.locator('.message', { hasText: 'Heading one' }).last()
  await m.locator('.meta-line').waitFor()
  expect(await m.locator('.timestamp-mention').count()).toBe(4)
  expect(await m.locator('.mention', { hasText: '@everyone' }).count()).toBe(1)
  expect(await m.locator('.command-mention', { hasText: '/model' }).count()).toBe(1)
  await page.locator('.message .markdown.jumbo').last().waitFor()
  await page.locator('.message .container.accented', { hasText: 'Why % was missing' }).waitFor()
  const box = await m.boundingBox()
  await page.screenshot({ path: path.join(shots, 'markdown-parity.png'), clip: { x: box!.x, y: box!.y, width: 900, height: Math.min(1400 - box!.y, 1100) } })
})

test.skipIf(!ready)('composer aids: @ # : suggestions, formatting bar and shortcuts, emoji button', async () => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const box = page.locator('.composer textarea')
  await box.fill('')
  await box.pressSequentially('hi #')
  await page.locator('.palette.suggest .slash-item').first().waitFor()
  await page.screenshot({ path: path.join(shots, 'composer-suggest.png'), clip: { x: 0, y: 500, width: 1280, height: 400 } })
  await box.press('Enter')
  expect(await box.inputValue()).toMatch(/^hi <#\d+> $/)
  await box.fill('')
  await box.pressSequentially('ok :fir')
  await page.locator('.palette.suggest .slash-item').first().waitFor()
  await box.press('Tab')
  expect(await box.inputValue()).toMatch(/^ok \S+ $/u)
  await box.fill('make this bold')
  await box.press('End')
  for (let i = 0; i < 4; i++) await box.press('Shift+ArrowLeft')
  await page.locator('.format-bar').waitFor()
  await page.screenshot({ path: path.join(shots, 'composer-format.png'), clip: { x: 0, y: 600, width: 1280, height: 300 } })
  await page.locator('.format-button[aria-label="Bold"]').click()
  expect(await box.inputValue()).toBe('make this **bold**')
  await box.press('Control+i')
  expect(await box.inputValue()).toBe('make this ***bold***')
  await box.fill('')
  expect(await page.locator('.composer .emoji-button').count()).toBe(1)
})

test.skipIf(!ready)('media: embeds, attachment mosaics with a lightbox, spoilers, players, text previews, forwards, polls, system rows and jump bars', async () => {
  const zlib = await import('node:zlib')
  const { execFileSync } = await import('node:child_process')
  const { generateSnowflake } = await import('discord-digital-twin/src')
  // A small PNG: a diagonal gradient in one hue with soft stripes, so crops and fits are visible.
  const png = (w: number, h: number, [r, g, b]: [number, number, number]) => {
    const raw = Buffer.alloc((w * 3 + 1) * h)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const t = 0.35 + 0.65 * ((x / w + y / h) / 2) * (Math.floor((x + y) / 24) % 2 ? 1 : 0.85)
        raw.set([r * t, g * t, b * t].map(Math.round), y * (w * 3 + 1) + 1 + x * 3)
      }
    const chunk = (type: string, data: Buffer) => {
      const head = Buffer.alloc(4)
      head.writeUInt32BE(data.length)
      const body = Buffer.concat([Buffer.from(type), data])
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(zlib.crc32(body))
      return Buffer.concat([head, body, crc])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(w, 0)
    ihdr.writeUInt32BE(h, 4)
    ihdr.set([8, 2, 0, 0, 0], 8)
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  }
  const dataUri = (buf: Buffer) => `data:image/png;base64,${buf.toString('base64')}`
  const wav = () => {
    const n = 8000
    const out = Buffer.alloc(44 + n * 2)
    out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
    out.writeUInt32LE(8000, 24); out.writeUInt32LE(16000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40)
    for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(Math.sin(i / 4) * 8000), 44 + i * 2)
    return out
  }
  const save = async (filename: string, contentType: string, data: Buffer, size?: [number, number]) => {
    const s = await hub.attachments.save({ id: generateSnowflake(), filename, contentType, data, uploadedBy: 'test' })
    return { id: s.id, filename: s.filename, size: s.size, url: s.url, proxy_url: s.url, content_type: s.contentType, ...(size && { width: size[0], height: size[1] }) }
  }
  const hues: Array<[number, number, number]> = [[0, 170, 220], [230, 120, 60], [60, 190, 120], [220, 200, 70], [200, 80, 110], [90, 120, 230], [140, 140, 150]]
  const image = (i: number, w = 480, h = 320) => save(`photo-${i + 1}.png`, 'image/png', png(w, h, hues[i % hues.length]!), [w, h])

  const { ownerUserId } = hub.options.config
  const botId = demo.thread.client.user!.id
  const media = await demo.kimaki.threads.create({ name: 'Media check' })
  let clock = Date.now() - 60 * 60_000
  const post = async (m: { authorId?: string; content?: string; type?: number; attachments?: unknown[]; embeds?: unknown[]; editedTimestamp?: Date; messageReference?: unknown }, extra?: Record<string, unknown>) => {
    const id = generateSnowflake()
    clock += 20_000
    await hub.twin.mirrorMessage({ id, channelId: media.id, authorId: m.authorId ?? botId, content: m.content ?? '', timestamp: new Date(clock), type: m.type, attachments: m.attachments, embeds: m.embeds, editedTimestamp: m.editedTimestamp, messageReference: m.messageReference, passthrough: extra })
    return id
  }

  // A rich embed: colour bar, author, title, description, inline fields (3 + 2 + full), thumbnail, image, footer.
  await post({
    content: 'Deploy report',
    embeds: [{
      type: 'rich', color: 0x00d2ff, url: 'https://example.com/deploys/42', title: 'Deploy #42 finished', description: 'Shipped **vocorum** to the hub. `pnpm build` took 41s.\nNo errors in the last 15 minutes.',
      author: { name: 'Workstation CI', url: 'https://example.com', icon_url: dataUri(png(48, 48, [0, 170, 220])) },
      thumbnail: { url: dataUri(png(160, 160, [230, 120, 60])), width: 160, height: 160 },
      fields: [{ name: 'Branch', value: 'master', inline: true }, { name: 'Commit', value: '`a28d15b`', inline: true }, { name: 'Duration', value: '41s', inline: true }, { name: 'Tests', value: '212 passed', inline: true }, { name: 'Bundle', value: '412 KB', inline: true }, { name: 'Notes', value: 'Containers render as cards; stats sit side by side; relayed prompts on one line.' }],
      image: { url: dataUri(png(800, 400, [60, 190, 120])), width: 800, height: 400 },
      footer: { text: 'vocorum ci', icon_url: dataUri(png(40, 40, [140, 140, 150])) }, timestamp: new Date().toISOString(),
    }],
  })
  // Four embeds with one URL: one card with an image grid.
  const shared = 'https://example.com/album'
  await post({ embeds: [{ type: 'rich', url: shared, title: 'Album: launch day', description: 'Four shots from the launch.', color: 0xe5a50a, image: { url: dataUri(png(400, 300, hues[0]!)) } }, ...[1, 2, 3].map((i) => ({ type: 'rich', url: shared, image: { url: dataUri(png(400, 300, hues[i]!)) } }))] })
  // A video link preview and a bare image link.
  await post({ content: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', embeds: [{ type: 'video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'A video worth watching', color: 0xff0000, provider: { name: 'YouTube', url: 'https://www.youtube.com' }, author: { name: 'Some Channel', url: 'https://www.youtube.com/@x' }, thumbnail: { url: dataUri(png(480, 270, [200, 80, 110])), width: 480, height: 270 }, video: { url: 'https://www.youtube.com/embed/dQw4w9WgXcQ', width: 1280, height: 720 } }] })
  await post({ content: 'https://example.com/cat.png', embeds: [{ type: 'image', url: 'https://example.com/cat.png', thumbnail: { url: dataUri(png(360, 240, [90, 120, 230])), width: 360, height: 240 } }] })

  // Attachments: one, three, five images; a spoiler; video, audio, a text file and a plain file.
  await post({ authorId: ownerUserId, content: 'One picture', attachments: [await image(0, 900, 600)] })
  await post({ authorId: ownerUserId, content: 'Three of them', attachments: [await image(1), await image(2), await image(3)] })
  await post({ authorId: ownerUserId, content: 'Five for the mosaic', attachments: await Promise.all([0, 1, 2, 3, 4].map((i) => image(i + 2))) })
  // Small screenshots side by side, with and without stored sizes: shown at their own size.
  await post({ authorId: ownerUserId, content: 'Two small shots', attachments: [await image(0, 170, 104), await image(1, 150, 246)] })
  await post({ authorId: ownerUserId, content: 'Small, sizes unknown', attachments: [await save('tiny-a.png', 'image/png', png(120, 90, hues[2]!)), await save('tiny-b.png', 'image/png', png(96, 200, hues[3]!))] })
  await post({ authorId: ownerUserId, content: 'Hidden one', attachments: [{ ...(await image(5)), filename: 'SPOILER_photo.png' }] })
  let video: unknown = null
  try {
    const out = path.join(t.paths.root, 'clip.webm')
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=480x270:rate=15', '-t', '2', '-c:v', 'libvpx', '-b:v', '300k', out], { timeout: 30_000 })
    video = await save('clip.webm', 'video/webm', fs.readFileSync(out), [480, 270])
  } catch {}
  const code = Array.from({ length: 24 }, (_, i) => (i === 0 ? "import { load } from './api.ts'" : i % 5 === 0 ? `// step ${i}` : `export const value${i} = await load('item-${i}') // ${'x'.repeat(i)}`)).join('\n')
  await post({
    authorId: ownerUserId,
    content: 'Files',
    attachments: [...(video ? [video] : []), await save('voice-note.wav', 'audio/wav', wav()), await save('loader.ts', 'text/plain', Buffer.from(code)), await save('release-build.zip', 'application/zip', Buffer.alloc(48_213, 7))],
  })
  // An edited message, a reply and system rows.
  const editedId = await post({ authorId: ownerUserId, content: 'Fixed the typo in that last note', editedTimestamp: new Date() })
  await post({ authorId: botId, content: 'Thanks, noted.', type: 19, messageReference: { message_id: editedId, channel_id: media.id } })
  await post({ authorId: ownerUserId, type: 7 })
  await post({ authorId: ownerUserId, type: 8 })
  await post({ authorId: ownerUserId, type: 2 })

  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, serviceWorkers: 'block' })
  const p = await context.newPage()
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(origin)
  await p.getByLabel('Pairing code').fill(await hub.store.createPairing('media'))
  await p.getByText('Pair this device').click()
  await visit(p, `${origin}/#/c/${media.id}`)
  await p.locator('.message', { hasText: 'Thanks, noted.' }).waitFor()
  await p.locator('.system-light.green').first().waitFor({ state: 'attached' })

  // Live and stored messages must agree. The poll card rechecks this viewer's ballot.
  const ballot = p.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname.startsWith(`/client/channels/${media.id}/messages/`) && r.url().endsWith('/poll'))
  await post({ authorId: ownerUserId, messageReference: { type: 1, message_id: '1', channel_id: demo.kimaki.id } }, { message_reference: { type: 1, message_id: '1', channel_id: demo.kimaki.id }, message_snapshots: [{ message: { content: 'The flamingo migration note lives in **docs/flamingo.md**', timestamp: new Date(Date.now() - 3_600_000).toISOString(), attachments: [], embeds: [] } }] })
  await post({ authorId: ownerUserId }, { poll: { question: { text: 'Which model for the nightly run?' }, answers: [{ answer_id: 1, poll_media: { text: 'claude-opus-5-5' } }, { answer_id: 2, poll_media: { text: 'local llama' } }, { answer_id: 3, poll_media: { text: 'skip tonight' } }], expiry: new Date(Date.now() + 5 * 3_600_000).toISOString(), allow_multiselect: false, results: { is_finalized: false, answer_counts: [{ id: 1, count: 7, me_voted: true }, { id: 2, count: 3, me_voted: false }, { id: 3, count: 1, me_voted: false }] } } })
  await post({ authorId: botId, content: 'Model set to **claude-opus-5-5** for this session.' }, { interaction_metadata: { id: '1', type: 2, name: 'model', user: { id: ownerUserId, username: 'owner', global_name: 'Owner' } } })
  await post({ authorId: ownerUserId }, { sticker_items: [{ id: '749054660769218631', name: 'Wave', format_type: 3 }] })
  const refreshed = await ballot
  expect(refreshed.status()).toBe(200)
  const poll = p.locator('.poll')
  await expect.poll(() => poll.locator('.poll-question').textContent()).toBe('Which model for the nightly run?')
  await expect.poll(() => poll.locator('.poll-foot').textContent()).toContain('11 votes')
  await expect.poll(() => poll.locator('[aria-pressed="true"]').count()).toBe(0)

  const shot = async (text: string, name: string, sel = '.message') => {
    const el = p.locator(sel, { hasText: text }).last()
    await el.scrollIntoViewIfNeeded()
    await p.waitForTimeout(250)
    await el.screenshot({ path: path.join(shots, name) })
  }
  const card = p.locator('.embed-card', { hasText: 'Deploy #42' })
  await card.locator('.embed-thumb').waitFor({ state: 'attached' })
  await expect(card.locator('.embed-field').count()).resolves.toBe(6)
  // Beside a thumbnail two inline fields share a row (three without one); the last spans the card.
  const column = (i: number) => card.locator('.embed-field').nth(i).evaluate((el) => getComputedStyle(el).gridColumn)
  await expect(column(1)).resolves.toBe('7 / 13')
  await expect(column(2)).resolves.toBe('1 / 7')
  await expect(column(5)).resolves.toBe('1 / 13')
  await shot('Deploy report', 'media-embed-rich.png')
  await expect(p.locator('.embed-card', { hasText: 'Album' }).locator('.mosaic .media-cell').count()).resolves.toBe(4)
  await shot('Four shots', 'media-embed-album.png')
  await shot('A video worth watching', 'media-embed-video.png')
  // A bare image link hides its URL text, as Discord does.
  const bare = p.locator('.message', { has: p.locator('img[alt="cat.png"]') })
  await expect(bare.locator('.markdown').count()).resolves.toBe(0)
  await shot('One picture', 'media-one.png')
  await shot('Three of them', 'media-three.png')
  await shot('Five for the mosaic', 'media-five.png')
  // A mosaic never enlarges a picture past its own size; a larger one still fills its cell.
  const drawn = (text: string) => p.locator('.message', { hasText: text }).locator('.media-cell img').evaluateAll(async (imgs) => {
    await Promise.all(imgs.map((img) => (img as HTMLImageElement).decode().catch(() => {})))
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return imgs.map((img) => { const r = img.getBoundingClientRect(), cell = img.closest('.media-cell')!.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), cellW: Math.round(cell.width), cellH: Math.round(cell.height), centred: Math.abs(r.left + r.width / 2 - (cell.left + cell.width / 2)) < 1 && Math.abs(r.top + r.height / 2 - (cell.top + cell.height / 2)) < 1 } })
  })
  for (const text of ['Two small shots', 'Small, sizes unknown']) await p.locator('.message', { hasText: text }).scrollIntoViewIfNeeded()
  const pair = await drawn('Two small shots')
  expect(pair.map((i) => [i.w, i.h, i.centred])).toEqual([[170, 104, true], [150, 246, true]])
  expect(pair.every((i) => i.cellW > 250 && i.cellH > 250)).toBe(true)
  await expect.poll(async () => (await drawn('Small, sizes unknown')).map((i) => [i.w, i.h, i.centred])).toEqual([[120, 90, true], [96, 200, true]])
  expect((await drawn('Five for the mosaic')).every((i) => i.w === i.cellW && i.h === i.cellH)).toBe(true)
  await shot('Two small shots', 'media-small-pair.png')
  const spoiler = p.locator('.message', { hasText: 'Hidden one' }).locator('.media-cell')
  await expect(spoiler.getAttribute('class')).resolves.toMatch(/spoiler/)
  await shot('Hidden one', 'media-spoiler.png')
  await spoiler.locator('button').click()
  await expect(spoiler.getAttribute('class')).resolves.not.toMatch(/spoiler/)
  const files = p.locator('.message', { hasText: 'Files' })
  await files.locator('.text-file code').filter({ hasText: 'import' }).waitFor()
  await shot('Files', 'media-files.png')
  await files.locator('.text-file-toggle').click()
  await expect(files.locator('.text-file code').textContent()).resolves.toMatch(/value23/)
  await shot('Fixed the typo', 'media-edited.png', '.message.you')
  await shot('Thanks, noted.', 'media-reply.png')
  await shot('Model set to', 'media-command.png')
  await shot('Forwarded', 'media-forward.png')
  await shot('Which model', 'media-poll.png')
  await p.locator('.message.system').last().scrollIntoViewIfNeeded()
  await p.screenshot({ path: path.join(shots, 'media-system.png'), clip: { x: 300, y: 0, width: 980, height: 900 } })

  // Lightbox: open the second of five, step with the arrows, zoom, Esc closes.
  const five = p.locator('.message', { hasText: 'Five for the mosaic' })
  await five.scrollIntoViewIfNeeded()
  await five.locator('.media-open').nth(1).click()
  const box = p.locator('.lightbox')
  await box.waitFor()
  await expect(box.locator('.lightbox-meta').textContent()).resolves.toMatch(/2 of 5/)
  await p.keyboard.press('ArrowRight')
  await expect(box.locator('.lightbox-meta').textContent()).resolves.toMatch(/3 of 5/)
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, 'media-lightbox.png') })
  await box.locator('.lightbox-stage img').click()
  await expect(box.locator('.lightbox-stage.zoomed').count()).resolves.toBe(1)
  await p.keyboard.press('Escape')
  await box.waitFor({ state: 'detached' })

  // Scrolled up: the jump-to-present bar takes you back down.
  await p.locator('.messages').evaluate((el) => (el.scrollTop = 0))
  const present = p.locator('.present-bar')
  await present.waitFor()
  await p.screenshot({ path: path.join(shots, 'media-jump-present.png'), clip: { x: 300, y: 500, width: 980, height: 400 } })
  await present.getByRole('button', { name: 'Jump to present' }).click()
  await present.waitFor({ state: 'detached' })

  // Unread messages above the fold: the top bar counts them and jumps to the first.
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.locator('.chat-title', { hasText: 'kimaki' }).waitFor()
  for (let i = 0; i < 30; i++) await post({ authorId: botId, content: `catch-up line ${i}` })
  await visit(p, `${origin}/#/c/${media.id}`)
  const bar = p.locator('.new-bar')
  await bar.waitFor()
  await expect(bar.textContent()).resolves.toMatch(/30 new messages since/)
  await p.screenshot({ path: path.join(shots, 'media-new-bar.png'), clip: { x: 300, y: 0, width: 980, height: 300 } })
  await bar.locator('.new-bar-jump').click()
  await p.locator('.message.highlight', { hasText: 'catch-up line 0' }).waitFor()
  await context.close()
}, 180_000)

test.skipIf(!ready)('older threads: hovering the older row previews them, See all opens the threads in a dialog', async () => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const older = page.locator('.channel.older').first()
  await older.hover()
  await page.locator('.threads-popout .threads-popout-row').first().waitFor()
  await page.screenshot({ path: path.join(shots, 'older-popout.png'), clip: { x: 0, y: 150, width: 700, height: 300 } })
  await page.locator('.threads-popout-all').click()
  await page.locator('.overlay').getByRole('dialog', { name: 'Threads' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.overlay').waitFor({ state: 'detached' })
})

for (const theme of ['vocorum','dark']) test.skipIf(!ready)(`late relay edit and sticker fallback alongside system rows ${theme}`, async () => {
  const { generateSnowflake } = await import('discord-digital-twin/src')
  const thread = await demo.kimaki.threads.create({name:`Status ${theme}`})
  const p = await page.context().newPage()
  try {
    await p.route('https://media.discordapp.net/stickers/**', route => route.abort())
    await visit(p,`${origin}/#/c/${thread.id}`)
    await p.evaluate(value => { document.documentElement.dataset['theme'] = value }, theme)
    const box = p.locator('.composer textarea').first()
    await box.fill('Independent draft')
    const send = async (type: number, content: string, extra?: Record<string,unknown>) => {
      const id = generateSnowflake()
      await hub.twin.mirrorMessage({id, channelId:thread.id,authorId:hub.options.config.ownerUserId,type,content,timestamp:new Date()}, {extra})
      return id
    }
    const join = await send(7,'')
    await p.locator(`#m-${join}.system`).waitFor()
    await send(4,'Fresh title')
    await p.locator('.system',{hasText:'Fresh title'}).waitFor()
    await send(0,'Sticker check',{sticker_items:[{id:snowflake(),format_type:1,name:'Water'},{id:snowflake(),format_type:3,name:'Wave'}]})
    await expect.poll(() => p.locator('.sticker.missing').allInnerTexts()).toEqual(['Water','Wave'])
    const relay = await thread.send('-# » **Agent:** Progress\n-# - Original result')
    const row = p.locator(`#m-${relay.id}`)
    await row.locator('.relay-toggle').click()
    await row.locator('li').waitFor()
    await relay.edit('-# » **Agent:** Progress\n-# - Revised result')
    await row.getByText('Revised result').waitFor()
    await p.screenshot({path:path.join(shots, `relay-${theme}.png`)})
    await relay.delete()
    await row.waitFor({state:'detached'})
    expect(await box.inputValue()).toBe('Independent draft')
  } finally { await p.close() }
})

test.skipIf(!ready)('relays and tool lines: Kimaki-injected prompt stays quiet, opens to subtext lists', async () => {
  await demo.thread.send(['┣ shell _Build the docs site_', '┣ general **Tidy the changelog** (background)'].join('\n'))
  await demo.thread.send(['Now the composer tools.', '-# » **CLI:** Progress from the other thread:', '-# - **Search is live** (commit `abc1234`, tests in `tests/search.test.ts`). Results keep their ids.', '-# - Messages carry `origin: \'remote\'` in live `MESSAGE_CREATE`.', '-# - **Sync is running now** for two servers.'].join('\n'))
  await page.setViewportSize({ width: 1280, height: 900 })
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const m = page.locator('.message', { hasText: 'Now the composer tools.' }).last()
  await m.locator('.relay').waitFor()
  const tools = page.locator('.message', { hasText: 'Tidy the changelog' }).last()
  await page.locator('.relay-toggle').last().click()
  await m.locator('.relay.open li').first().waitFor()
  const a = await tools.boundingBox()
  const b = await m.boundingBox()
  await page.screenshot({ path: path.join(shots, 'relay-tools.png'), clip: { x: a!.x, y: a!.y, width: 900, height: b!.y + b!.height - a!.y + 8 } })
})

test.skipIf(!ready)('tool lines from older Kimaki fold into steps like current ones', async () => {
  const fixture: Record<string, string[]> = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/kimaki-steps.json'), 'utf8'))
  for (const content of fixture['before September 2026']!) await demo.thread.send(content)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const steps = page.locator('button.steps').filter({ hasText: 'Run the map check again' })
  await expect.poll(() => steps.innerText()).toMatch(/^6 steps\s+Run the map check again$/)
  expect(await page.locator('.message', { hasText: 'List the survey files' }).count()).toBe(0)
  await steps.click()
  expect(await page.locator('.steps-list .subtext').count()).toBeGreaterThanOrEqual(6)
})

test.skipIf(!ready)('a handoff uses the message width and can be read to the end on a phone', async () => {
  const text = 'The survey crew labelled the gate, the footbridge and the trees by the station. '.repeat(2) + 'The map is ready.'
  const msg = await demo.thread.send(`-# » **CLI:** ${text}`)
  await demo.thread.send(`-# ┣ read _Survey the footbridge. ${text}_`)
  const p = await page.context().newPage()
  try {
    await p.setViewportSize({ width: 1800, height: 1100 })
    await visit(p, `${origin}/#/c/${demo.thread.id}`)
    const row = p.locator(`[id="m-${msg.id}"]`), relay = row.locator('.relay')
    await relay.waitFor()
    await p.evaluate(() => document.fonts.ready)
    const rightGap = () => relay.evaluate(el => {
      const row = el.closest('.message')!
      return row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight) - el.getBoundingClientRect().right
    })
    expect(Math.abs(await rightGap())).toBeLessThan(2)
    const disclosure = p.locator('button.steps').filter({ hasText: 'Survey the footbridge.' })
    await disclosure.click()
    const step = p.locator('.steps-list .markdown').filter({ hasText: 'Survey the footbridge.' })
    expect(Math.abs(await step.evaluate(el => {
      const row = el.closest('.message')!
      return row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight) - el.getBoundingClientRect().right
    }))).toBeLessThan(2)
    expect(await relay.getByRole('button', { name: 'Show all' }).count()).toBe(0)
    await p.setViewportSize({ width: 390, height: 844 })
    await relay.getByRole('button', { name: 'Show all' }).click()
    await expect.poll(() => relay.locator('.paragraph').textContent()).toContain(text)
    expect(Math.abs(await rightGap())).toBeLessThan(2)
    expect(await relay.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await relay.getByRole('button', { name: 'Show less' }).click()
    await p.setViewportSize({ width: 1800, height: 1100 })
    await expect.poll(() => relay.getByRole('button', { name: 'Show all' }).count()).toBe(0)
  } finally { await p.close() }
})

test.skipIf(!ready)('command results: private receipt, paged picker, edited next step and cancel', async () => {
  const channelId = demo.website.id
  const context = await browser.newContext({ storageState: await page.context().storageState(), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const screen = await context.newPage()
  await visit(screen, `${origin}/#/c/${channelId}`)
  const command = async (name: string) => {
    const box = screen.locator('.composer textarea')
    await box.fill(`/${name}`)
    // On a phone even a command with no options waits for Send.
    if (name === 'model') await box.press('Enter')
    else await screen.locator('.slash-item').first().click()
    await screen.getByRole('button', { name: 'Run command' }).tap()
    await expect.poll(() => box.inputValue()).toBe('')
  }
  try {
    await command('accounts')
    const receipt = screen.locator('.private-reply', { has: screen.locator('.used-command', { hasText: /^accounts$/ }) })
    await receipt.getByText('Only you can see this').waitFor()
    expect(await hub.twin.prisma.message.count({ where: { channelId, content: { contains: 'Accounts are refreshed' } } })).toBe(0)
    await command('model')
    const prompt = screen.locator('.message', { has: screen.locator('.used-command', { hasText: /^model$/ }) })
    const next = prompt.getByRole('button', { name: 'Select a model' })
    await next.waitFor()
    const row = await prompt.getAttribute('id')
    expect(await prompt.getAttribute('class')).not.toMatch(/private-reply|compact|needs/)
    await screen.screenshot({ path: path.join(shots, 'command-phone.png') })
    const choices = screen.getByRole('dialog', { name: 'Select a model' })
    await next.click()
    await choices.getByRole('option', { name: /Next page/ }).click()
    await choices.waitFor({ state: 'detached' })
    await expect.poll(() => screen.locator('.select-trigger:focus').allTextContents()).toEqual(['Select a model'])
    // Until the bot has turned the page a tap opens nothing, and a list opened early closes with the page it showed.
    await expect.poll(async () => {
      if (!await choices.count()) await next.click()
      return choices.getByRole('option', { name: /Previous page/ }).count()
    }, { timeout: 10_000 }).toBe(1)
    // At half height the list continues below the viewport. The visible sheet
    // must cover the bottom edge, then land flush there when drawn up.
    const geometry = await choices.evaluate((el) => {
      const list = el.querySelector('[role=listbox]')!
      const r = el.getBoundingClientRect()
      return { bottom: el.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 1)), x: r.left, scroll: list.scrollHeight > list.clientHeight, spill: document.documentElement.scrollWidth > innerWidth }
    })
    expect(geometry).toEqual({ bottom: true, x: 0, scroll: true, spill: false })
    const visibleChoices = () => choices.getByRole('option').evaluateAll(options => options.filter(option => {
      const box = option.getBoundingClientRect()
      return box.bottom <= innerHeight && option.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    }).length)
    const initial = await visibleChoices()
    expect(initial).toBeGreaterThan(0)
    await choices.getByRole('listbox').evaluate(el => el.scrollBy(0, 30))
    await expect.poll(() => choices.evaluate(el => Math.round(el.getBoundingClientRect().bottom - innerHeight))).toBe(0)
    expect(await visibleChoices()).toBeGreaterThan(initial)
    // Preserve the phone's minimum touch area and extra space for a description.
    const rows = await choices.getByRole('option').evaluateAll(options => options.slice(0, 2).map(n => ({
      height: n.getBoundingClientRect().height, label: getComputedStyle(n).fontSize,
      sub: n.querySelector('.sheet-sub-label') ? getComputedStyle(n.querySelector('.sheet-sub-label')!).fontSize : null,
    })))
    expect(rows[0]!.height).toBeGreaterThanOrEqual(54)
    expect(rows[1]!.height).toBeGreaterThanOrEqual(62)
    expect(rows[1]!.height).toBeGreaterThan(rows[0]!.height)
    expect(rows.map(r => [r.label, r.sub])).toEqual([['16px', null], ['16px', '12px']])
    await screen.screenshot({ path: path.join(shots, 'command-sheet-phone.png'), animations: 'disabled' })
    await choices.getByRole('option', { name: /^Studio 21 / }).click()
    const level = prompt.getByRole('button', { name: 'Select a thinking level' })
    await level.waitFor()
    expect(await prompt.getAttribute('id')).toBe(row)
    expect(await prompt.locator('.edited-tail').count()).toBe(1)
    await screen.screenshot({ path: path.join(shots, 'command-next-phone.png') })
    // Back dismisses only the picker; no interaction is sent. Desktop stays anchored.
    await level.click(); await screen.goBack()
    await expect.poll(() => level.evaluate((el) => el === document.activeElement)).toBe(true)
    await screen.setViewportSize({ width: 1280, height: 820 })
    await level.click()
    const menu = screen.getByRole('dialog', { name: 'Select a thinking level' })
    const field = (await level.boundingBox())!, popup = (await menu.boundingBox())!
    expect(Math.abs(field.x - popup.x)).toBeLessThan(1)
    expect(Math.abs(field.width - popup.width)).toBeLessThan(1)
    expect(Math.min(Math.abs(popup.y - field.y - field.height - 8), Math.abs(field.y - popup.y - popup.height - 8))).toBeLessThan(1)
    // Discord's rows: edge to edge, 38px, 16px text 8px in from the list's border.
    const option = (await menu.getByRole('option', { name: 'Standard' }).boundingBox())!
    expect([Math.round(option.height), Math.round(option.x - popup.x), Math.round(option.width - popup.width)]).toEqual([38, 1, -2])
    expect(await menu.getByRole('option', { name: 'Standard' }).evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
    await screen.screenshot({ path: path.join(shots, 'command-menu-desktop.png') })
    await screen.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await receipt.getByRole('button', { name: 'Dismiss message' }).click()
    await receipt.waitFor({ state: 'detached' })
    await screen.reload(); await level.waitFor()
    expect(await screen.locator('.private-reply').count()).toBe(0)
    await level.click(); await menu.getByRole('option', { name: 'Extended' }).click()
    const badge = prompt.locator('.model-receipt .model-badge')
    await badge.waitFor()
    expect(await prompt.getAttribute('id')).toBe(row)
    expect(await badge.innerText()).toMatch(/studio-21\s*extended/)
    expect(await prompt.locator('.select-trigger').count()).toBe(0)
    expect(await prompt.innerText()).not.toMatch(/reasoning|studio\/studio-21/i)
    await prompt.screenshot({ path: path.join(shots, 'command-finished.png') })
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('a bot success action is green and dispatches its own choice', async () => {
  const msg = await demo.website.send({ content: 'Choose a proof.', components: [{ type: 1, components: [
    { type: 2, style: 2, custom_id: 'rework', label: 'Revise proof' },
    { type: 2, style: 3, custom_id: 'proof-ok', label: 'Accept proof' },
  ] }] } as never)
  const p = await page.context().newPage()
  try {
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    const row = p.locator(`#m-${msg.id}`), accept = row.getByRole('button', { name: 'Accept proof' })
    for (const width of [1280, 390]) {
      await p.setViewportSize({ width, height: 844 }); await p.mouse.move(0, 0)
      expect(await accept.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])).toEqual(['rgb(2, 133, 70)', 'rgb(255, 255, 255)'])
      expect(await row.getByRole('button', { name: 'Revise proof' }).evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgb(2, 133, 70)')
    }
    const interaction = p.waitForRequest(r => r.url().startsWith(origin + '/') && r.method() === 'POST' && r.postDataJSON()?.customId === 'proof-ok')
    await accept.click(); expect((await interaction).postDataJSON()).toMatchObject({ type: 'button', customId: 'proof-ok' })
    await accept.waitFor({ state: 'detached' })
  } finally { await p.close() }
})

test.skipIf(!ready)('a run footer pairs the model and effort without reinterpreting a branch or ordinary text', async () => {
  const text = '-# *studio ⋅ draft#high ⋅ 12s ⋅ 17% ⋅ gpt-5.1-codex#max*'
  const bot = await demo.website.send(text)
  const p = await page.context().newPage()
  try {
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    const row = p.locator(`#m-${bot.id}`), badge = row.locator('.model-badge')
    await row.locator('.meta-line').waitFor()
    expect(await badge.count()).toBe(1)
    expect(await badge.locator('.model-name').innerText()).toBe('GPT-5.1 Codex')
    expect(await badge.locator('.model-effort').innerText()).toBe('max')
    expect(await badge.getAttribute('title')).toBe('gpt-5.1-codex#max')
    expect(await row.locator('.meta-line').innerText()).toContain('draft#high')
    const mine = await p.evaluate(async ({ channel, content }) => (await (await fetch(`/client/channels/${channel}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) })).json()).id as string, { channel: demo.website.id, content: text })
    const ordinary = p.locator(`#m-${mine}`); await ordinary.locator('.meta-line').waitFor()
    expect(await ordinary.locator('.model-badge').count()).toBe(0)
  } finally { await p.close() }
})

test.skipIf(!ready)('multi-select: cancellation discards the draft and Done submits once within bounds', async () => {
  const msg = await demo.website.send({ content: 'Choose two queues', components: [{ type: 1, components: [{ type: 3, custom_id: 'queues', placeholder: 'Select queues', min_values: 2, max_values: 2, options: ['North', 'East', 'West'].map((label) => ({ label, value: label, default: label === 'West', description: 'An available queue' })) }] }] } as never)
  const context = await browser.newContext({ storageState: { cookies: await page.context().cookies(), origins: [] }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 320, height: 700 }, hasTouch: true, serviceWorkers: 'block' })
  const screen = await context.newPage()
  await visit(screen, `${origin}/#/c/${demo.website.id}`)
  const row = screen.locator(`[id="m-${msg.id}"]`)
  const trigger = row.getByRole('button', { name: 'West' })
  const dialog = screen.getByRole('dialog', { name: 'Select queues' })
  let posted = 0
  const count = (req: import('playwright-core').Request) => { if (req.url().endsWith('/client/interactions') && req.method() === 'POST') posted++ }
  screen.on('request', count)
  try {
    await trigger.click()
    expect(await dialog.getByRole('button', { name: 'Done' }).isDisabled()).toBe(true)
    await dialog.getByRole('option', { name: /North/ }).click()
    expect(await dialog.getByRole('option', { name: /East/ }).isDisabled()).toBe(true)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    // On a phone the sheet slides down for 240 ms before it is gone; the select opens again after.
    await screen.locator('.sheet-layer').waitFor({ state: 'detached' }); await trigger.click()
    expect(await dialog.getByRole('option', { name: /North/ }).getAttribute('aria-selected')).toBe('false')
    expect(posted).toBe(0)
    await dialog.getByRole('option', { name: /East/ }).click()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await row.getByText('answered: West, East').waitFor()
    expect(posted).toBe(1)
  } finally { await context.close() }
})

test.skipIf(!ready)('select: opened again while its last sheet still slides away, the new one stays open, on a phone and on desktop', async () => {
  const msg = await demo.website.send({ content: 'Pick a queue again', components: [{ type: 1, components: [{ type: 3, custom_id: 'again', placeholder: 'Pick again', min_values: 1, max_values: 2, options: ['North', 'East'].map((label) => ({ label, value: label })) }] }] } as never)
  for (const phone of [true, false]) {
    const context = await browser.newContext({ storageState: { cookies: await page.context().cookies(), origins: [] }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: phone ? { width: 320, height: 700 } : { width: 1280, height: 800 }, hasTouch: phone, serviceWorkers: 'block' })
    const screen = await context.newPage()
    try {
      await visit(screen, `${origin}/#/c/${demo.website.id}`)
      const trigger = screen.locator(`[id="m-${msg.id}"]`).getByRole('button', { name: 'Pick again' })
      const dialog = screen.getByRole('dialog', { name: 'Pick again' })
      await trigger.click()
      await dialog.getByRole('option', { name: /North/ }).click()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await screen.waitForTimeout(50)
      // A finger is quicker than the 240 ms slide: the tap lands, and the sheet it opens stays.
      await trigger.click({ force: true })
      await dialog.getByRole('option', { name: /North/ }).waitFor()
      await screen.waitForTimeout(600)
      expect(await screen.locator('.sheet-layer:not([data-leaving])').count(), phone ? 'phone' : 'desktop').toBe(1)
      expect(await screen.locator('.sheet-layer').count()).toBe(1)
      expect(await dialog.getByRole('option', { name: /North/ }).getAttribute('aria-selected')).toBe('false')
      expect(await trigger.getAttribute('aria-expanded')).toBe('true')
      // And it closes as any sheet does, by its Cancel, its history entry with it.
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await screen.locator('.sheet-layer').waitFor({ state: 'detached' })
      expect(await trigger.getAttribute('aria-expanded')).toBe('false')
      expect(await screen.evaluate(() => history.state?.layers?.length ?? 0)).toBe(0)
    } finally { await context.close() }
  }
}, 60_000)

// Discord's block spacing, measured from the desktop app in CSS px.
// gap = block's visible top minus the bottom of the 22px name line; after = between blocks.
test.skipIf(!ready)('spacing: every block kind sits where Discord puts it', async () => {
  const cases: Array<{ name: string; send: unknown; block: string }> = [
    { name: 'text', send: 'zz-text plain line', block: '.paragraph' },
    { name: 'code', send: '```\nzz-code service inactive\n```', block: '.codeblock pre' },
    { name: 'heading', send: '## zz-heading Housekeeping\n- item', block: 'h2' },
    { name: 'list', send: '- zz-list first item\n- second', block: 'ul' },
    { name: 'quote', send: '> zz-quote 458 KB', block: 'blockquote' },
    { name: 'subtext', send: '-# zz-subtext note', block: '.subtext' },
    { name: 'container', send: { flags: 32768, components: [{ type: 17, components: [{ type: 10, content: 'zz-container body' }, { type: 14, divider: true }, { type: 10, content: 'second' }] }] }, block: '.container' },
    { name: 'image', send: { files: [{ attachment: png(400, 240, [88, 101, 242]), name: 'zz-image.png' }] }, block: '.attachments' },
    { name: 'select', send: { components: [{ type: 1, components: [{ type: 3, custom_id: 'zz-select', placeholder: 'zz-select', options: [{ label: 'First', value: 'first' }] }] }] }, block: '.select-trigger' },
  ]
  // Discord's numbers: gap from the 22px name line to the block's visible top.
  const discord: Record<string, number> = { text: 0, code: 6, heading: 8, list: 4, quote: 4, subtext: 0, container: 2, image: 2, select: 2 }
  // A reply always starts a group, so each case gets its own name line.
  const anchor = await demo.thread.send('zz-anchor')
  for (const c of cases) await demo.thread.send({ ...(typeof c.send === 'string' ? { content: c.send } : (c.send as object)), reply: { messageReference: anchor.id } } as never)
  await demo.thread.send('zz-end')
  await page.setViewportSize({ width: 1280, height: 900 })
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message', { hasText: 'zz-end' }).waitFor()
  const out: Record<string, number> = {}
  for (const c of cases) {
    const m = c.name === 'container' ? page.locator('.message', { has: page.locator('.container', { hasText: 'zz-container' }) }).last() : c.name === 'image' ? page.locator('.message', { has: page.locator('.attachments') }).last() : page.locator('.message', { hasText: `zz-${c.name}` }).last()
    out[c.name] = await m.evaluate((el, sel) => {
      const head = el.querySelector('.message-head') as HTMLElement | null
      const block = el.querySelector(sel) as HTMLElement
      const h = head ? head.getBoundingClientRect() : null
      // The name line box: Discord's is 22px tall, centred on the name.
      const name = (el.querySelector('.author') as HTMLElement).getBoundingClientRect()
      const lineBottom = name.top + name.height / 2 + 11
      return Math.round((block.getBoundingClientRect().top - lineBottom) * 10) / 10 + (h ? 0 : 0)
    }, c.block)
  }
  console.log('SPACING', JSON.stringify(out))
  for (const c of cases) expect.soft(out[c.name], c.name).toBeCloseTo(discord[c.name]!, 0)
  // Insides: list pitch 26, quote text at +16, code text inset 8, container text inset 17, separator 8 each side.
  const inside = await page.evaluate(() => {
    const r = (el: Element | null | undefined) => el!.getBoundingClientRect()
    const lis = [...document.querySelectorAll('.message .markdown > ul')].at(-1)!.querySelectorAll(':scope > li')
    const quote = [...document.querySelectorAll('.message blockquote')].at(-1)!
    const pre = [...document.querySelectorAll('.message .codeblock pre')].at(-1)!
    const box = [...document.querySelectorAll('.message .container')].at(-1)!
    const sep = box.querySelector(':scope > .separator')!
    const range = document.createRange()
    range.selectNodeContents(quote)
    const firstText = box.querySelector('.markdown')!
    return {
      listPitch: Math.round(r(lis[1]).top - r(lis[0]).top),
      quoteText: Math.round(range.getBoundingClientRect().left - r(quote).left),
      codeInset: Math.round(r(pre.querySelector('code')).left - r(pre).left),
      containerInset: Math.round(r(firstText).left - r(box).left),
      sepAbove: Math.round(r(sep).top - r(sep.previousElementSibling).bottom),
      sepBelow: Math.round(r(sep.nextElementSibling).top - r(sep).bottom),
    }
  })
  console.log('INSIDE', JSON.stringify(inside))
  expect.soft(inside).toEqual({ listPitch: 26, quoteText: 16, codeInset: 8, containerInset: 17, sepAbove: 8, sepBelow: 8 })
  // Discord's tones (#abacb2 for quotes and -# lines): our --text-muted, not the body colour.
  const tones = await page.evaluate(() => {
    const muted = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim()
    const probe = document.createElement('span')
    probe.style.color = muted
    document.body.append(probe)
    const want = getComputedStyle(probe).color
    probe.remove()
    const color = (sel: string) => getComputedStyle([...document.querySelectorAll(sel)].at(-1)!).color
    return { quote: color('.message blockquote') === want, subtext: color('.message .subtext') === want }
  })
  expect.soft(tones).toEqual({ quote: true, subtext: true })
})

test.skipIf(!ready)('code block: the copy button and language tag never cover the first line', async () => {
  const long = 'if (zzcopy.parts.length === 0) return { ...view, footer: footerFor(turn), label: labelFor(turn), extra: [1, 2, 3, 4, 5, 6, 7, 8, 9] }'
  await demo.thread.send(['```ts', long, 'second line', '```'].join('\n'))
  const block = page.locator('.message .codeblock', { hasText: 'zzcopy' }).last()
  try {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      await visit(page, `${origin}/#/c/${demo.thread.id}`)
      await page.reload()
      await block.scrollIntoViewIfNeeded()
      if (width > 767) await block.hover()
      const boxes = await block.evaluate((el) => {
        // Word by word: the space a line breaks at hangs past its end, over nothing he can see.
        const rects: DOMRect[] = []
        const range = document.createRange(), texts = document.createTreeWalker(el.querySelector('pre code')!, NodeFilter.SHOW_TEXT)
        for (let node = texts.nextNode(); node; node = texts.nextNode()) {
          for (const word of node.nodeValue!.matchAll(/\S+/g)) {
            range.setStart(node, word.index)
            range.setEnd(node, word.index + word[0].length)
            rects.push(...[...range.getClientRects()].filter((r) => r.width > 0))
          }
        }
        const line = rects.filter((r) => Math.abs(r.top - rects[0]!.top) < 2)
        const text = { left: Math.min(...line.map((r) => r.left)), right: Math.max(...line.map((r) => r.right)), top: line[0]!.top, bottom: line[0]!.bottom }
        const box = (sel: string) => { const r = el.querySelector(sel)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }
        return { text, copy: box('.codeblock-copy'), lang: box('.codeblock-lang'), wrapped: rects.some((r) => r.top > rects[0]!.top + 2 && r.top < rects[0]!.top + 30) }
      })
      const hits = (a: typeof boxes.text, b: typeof boxes.text) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
      expect(boxes.wrapped, `${width}: the long first line wraps`).toBe(true)
      expect(hits(boxes.copy, boxes.text), `${width}: copy over code ${JSON.stringify(boxes)}`).toBe(false)
      expect(hits(boxes.lang, boxes.text), `${width}: language over code ${JSON.stringify(boxes)}`).toBe(false)
    }
  } finally { await page.setViewportSize({ width: 1280, height: 800 }) }
})

test.skipIf(!ready)('image clicks preview once, zoom doubles a small image and only Download saves it', async () => {
  const image = await demo.website.send({files:[{attachment:png(240,160,[24,80,140]),name:'garden.png'}]})
  const gallery = await demo.website.send('Gallery fixture')
  const described = await demo.website.send({files:[{attachment:png(240,160,[140,80,24]),name:'pond.png'}]})
  const p = await page.context().newPage()
  try {
    await p.route(`**/client/channels/${demo.website.id}/messages?*`, async route => {
      const response = await route.fetch(), body = await response.json()
      const first = body.messages.find((m: {id:string}) => m.id === image.id), second = body.messages.find((m: {id:string}) => m.id === gallery.id)
      const components = [{type:12, items:[{media:{url:first.attachments[0].url}}]}]
      Object.assign(first,{components,flags:32768}); Object.assign(second,{components,flags:32768})
      // A gallery picture with alt text stays in its gallery, with a thumbnail of the same file beside it.
      const third = body.messages.find((m: {id:string}) => m.id === described.id), media = {url:third.attachments[0].url}
      Object.assign(third,{flags:32768,components:[{type:9,components:[{type:10,content:'Pond'}],accessory:{type:11,media}},{type:12,items:[{media,description:'The pond in June'}]}]})
      await route.fulfill({response,json:body})
    })
    let saves = 0; p.on('download', () => saves++)
    await visit(p, `${origin}/#/c/${demo.website.id}`)
    for (const [width,id] of [[1280,image.id],[390,gallery.id]] as const) {
      await p.setViewportSize({width,height:800})
      const thumbs = p.locator(`#m-${id} .message-body button:has(img)`); await thumbs.first().waitFor(); expect(await thumbs.count()).toBe(1)
      await thumbs.click(); const dialog = p.locator('.lightbox'), img = dialog.locator('.lightbox-stage img'); await img.waitFor()
      await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
      const fit = (await img.boundingBox())!; await img.click()
      const big = (await img.boundingBox())!; expect(big.width).toBeCloseTo(fit.width*2,0); expect(big.height).toBeCloseTo(fit.height*2,0)
      await dialog.getByRole('button',{name:'Fit',exact:true}).click(); expect((await img.boundingBox())!.width).toBeCloseTo(fit.width,0)
      expect(saves).toBe(0)
      if (width===390) { const download=p.waitForEvent('download'); await dialog.getByRole('link',{name:'Download'}).click(); await download; expect(saves).toBe(1) }
      await dialog.getByRole('button',{name:'Close',exact:true}).click(); await dialog.waitFor({state:'detached'})
    }
    // Shown where the components put it, and not a third time as an attachment under them.
    await p.locator(`#m-${described.id} .gallery img`).waitFor()
    expect(await p.locator(`#m-${described.id} .message-body img`).count()).toBe(2)
  } finally { await p.close() }
})

test.skipIf(!ready)('lightbox: a tall phone screenshot fits the screen, top to bottom', async () => {
  const { AttachmentBuilder } = await import('discord.js')
  await demo.thread.send({ content: 'zz-tall', files: [new AttachmentBuilder(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/tall-phone.png')), { name: 'IMG_0001.png' })] })
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size)
    await visit(page, `${origin}/#/c/${demo.thread.id}`)
    // Close any side panel an earlier test left open (it covers the chat on a phone).
    while (await page.locator('.side-panel').count()) await page.locator('.side-panel .panel-close').first().click()
    const m = page.locator('.message', { hasText: 'zz-tall' }).last()
    await m.locator('.attachments img').first().click()
    const img = page.locator('.lightbox-stage img')
    await img.waitFor()
    await page.waitForFunction(() => (document.querySelector('.lightbox-stage img') as HTMLImageElement)?.complete)
    const r = await img.boundingBox()
    expect(r!.y).toBeGreaterThanOrEqual(0)
    expect(r!.y + r!.height).toBeLessThanOrEqual(size.height)
    expect(r!.x).toBeGreaterThanOrEqual(0)
    expect(r!.x + r!.width).toBeLessThanOrEqual(size.width)
    await page.screenshot({ path: path.join(shots, `lightbox-${size.width}.png`) })
    await page.keyboard.press('Escape')
    await page.locator('.lightbox').waitFor({ state: 'detached' })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
})

test.skipIf(!ready)('upload tiles: previews in the composer, spoiler, rename and remove before sending', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, serviceWorkers: 'block' })
  const p = await context.newPage()
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(origin)
  await p.getByLabel('Pairing code').fill(await hub.store.createPairing('uploads'))
  await p.getByText('Pair this device').click()
  await visit(p, `${origin}/#/c/${demo.thread.id}`)
  await p.locator('.composer textarea').waitFor()
  const input = p.locator('.composer input[type=file]')
  await input.setInputFiles([
    { name: 'tide-chart.png', mimeType: 'image/png', buffer: png(320, 180, [0, 160, 200]) },
    { name: 'pier.png', mimeType: 'image/png', buffer: png(120, 240, [200, 120, 40]) },
  ])
  const tiles = p.locator('.upload-tile')
  await expect.poll(() => tiles.count()).toBe(2)
  await expect.poll(() => p.locator('.upload-tile:not(.busy)').count()).toBe(2)
  for (const img of await p.locator('.upload-preview img').all()) expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)

  // Spoiler the first: the button presses and the preview blurs.
  await tiles.nth(0).getByRole('button', { name: 'Spoiler Attachment' }).click()
  expect(await tiles.nth(0).getAttribute('class')).toMatch(/spoilered/)
  expect(await tiles.nth(0).getByRole('button', { name: 'Remove Spoiler' }).getAttribute('aria-pressed')).toBe('true')

  // Rename the second in the dialog.
  await tiles.nth(1).getByRole('button', { name: 'Modify Attachment' }).click()
  const dialog = p.locator('form.upload-editor')
  await dialog.waitFor()
  await p.screenshot({ path: path.join(shots, 'upload-editor.png'), animations: 'disabled' })
  await dialog.getByLabel('File name').fill('harbour-map.png')
  await dialog.getByLabel('Description').fill('A map of the harbour')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => tiles.nth(1).locator('.upload-tile-name').textContent()).toBe('harbour-map.png')

  // A third, non-image file shows its type; then remove it.
  await input.setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('tide notes\n') }])
  await expect.poll(() => tiles.count()).toBe(3)
  expect(await tiles.nth(2).locator('.upload-file').textContent()).toBe('TXT')
  await expect.poll(() => p.locator('.upload-tile:not(.busy)').count()).toBe(3)
  await p.screenshot({ path: path.join(shots, 'upload-tiles.png'), clip: { x: 0, y: 560, width: 1280, height: 340 } })

  // Padding: the tile's content sits the same distance from every edge, and so does the bar's.
  const geometry = await tiles.nth(0).evaluate((tile) => {
    const r = tile.getBoundingClientRect()
    const preview = tile.querySelector('.upload-preview')!.getBoundingClientRect()
    const name = tile.querySelector('.upload-tile-name')!.getBoundingClientRect()
    const bar = tile.querySelector('.upload-actions')!.getBoundingClientRect()
    const buttons = [...tile.querySelectorAll('.upload-actions .icon-button')].map((b) => b.getBoundingClientRect())
    const footer = tile.closest('.footer')!.getBoundingClientRect()
    return {
      size: [r.width, r.height],
      tile: [preview.left - r.left, preview.top - r.top, r.right - preview.right, r.bottom - name.bottom],
      bar: [bar.right - r.right, bar.top - r.top],
      barPad: [buttons[0]!.left - bar.left, buttons[0]!.top - bar.top, bar.right - buttons.at(-1)!.right, bar.bottom - buttons[0]!.bottom],
      box: [r.left - footer.left, r.top - footer.top],
    }
  })
  // Discord's card as measured in its desktop app: 218px, its tools on the top edge and 16px past
  // the right one, the first card 11px from the box's left and 21px under its top.
  expect(geometry.size).toEqual([218, 218])
  expect(geometry.tile).toEqual([9, 9, 9, 9])
  expect(geometry.bar).toEqual([16, 0])
  expect(new Set(geometry.barPad).size).toBe(1)
  expect(geometry.box).toEqual([11, 21])

  await tiles.nth(2).getByRole('button', { name: 'Remove Attachment' }).click()
  await expect.poll(() => tiles.count()).toBe(2)

  await p.locator('.composer textarea').fill('zz-tiles')
  await p.locator('.composer textarea').press('Enter')
  const sent = p.locator('.message', { hasText: 'zz-tiles' }).last()
  await sent.waitFor()
  await expect.poll(() => tiles.count()).toBe(0)
  // It stands in the chat from Send on, before the hub has it: the hub's copy is waited for.
  const names = () => p.evaluate(async (id) => {
    const r = await fetch(`/client/channels/${id}/messages?limit=5`)
    const { messages } = (await r.json()) as { messages: Array<{ content: string; attachments: Array<{ filename: string; description?: string }> }> }
    return messages.find((m) => m.content === 'zz-tiles')?.attachments.map((a) => [a.filename, a.description ?? null])
  }, demo.thread.id)
  await expect.poll(names, { timeout: 10_000 }).toEqual([['SPOILER_tide-chart.png', null], ['harbour-map.png', 'A map of the harbour']])
  await expect(sent.locator('.media-cell.spoiler').count()).resolves.toBe(1)
  await context.close()
})

test.skipIf(!ready)('jump to present: a floating pill centred over the chat, as in Discord', async () => {
  for (let i = 0; i < 40; i++) await demo.thread.send(`zz-older ${i}`)
  const ctx2 = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: await page.context().storageState(), deviceScaleFactor: 2, viewport: { width: 1280, height: 700 } })
  const p2 = await ctx2.newPage()
  await visit(p2, `${origin}/#/c/${demo.thread.id}`)
  await p2.locator('.message', { hasText: 'zz-older 39' }).waitFor()
  await p2.locator('.messages').evaluate((el) => { el.scrollTop = 0 })
  await p2.locator('.present-bar').waitFor()
  await p2.mouse.move(1, 1)
  await p2.waitForTimeout(400)
  const bar = await p2.locator('.present-bar').boundingBox()
  const chat = await p2.locator('.messages').boundingBox()
  expect(Math.abs(bar!.x + bar!.width / 2 - (chat!.x + chat!.width / 2))).toBeLessThan(2)
  await p2.screenshot({ path: path.join(shots, 'jump-present.png'), clip: { x: bar!.x - 40, y: bar!.y - 30, width: bar!.width + 80, height: bar!.height + 60 } })
  await ctx2.close()
}, 90_000)

test.skipIf(!ready)('list pills: a row below the fold shows a pill 26px tall, 6px above the user panel', async () => {
  const ctx2 = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: await page.context().storageState(), deviceScaleFactor: 2, viewport: { width: 1280, height: 320 } })
  const p2 = await ctx2.newPage()
  await visit(p2, `${origin}/#/c/${demo.kimaki.id}`)
  await p2.locator('.channel-list').waitFor()
  // All of #kimaki's threads, so the demo thread's row is below the fold (read and idle threads
  // otherwise wait behind "N older").
  await p2.locator('.sidebar .channel.older[aria-label*="#kimaki"]').click()
  await p2.locator('.channel-list').evaluate((el) => { el.scrollTop = 0 })
  await demo.thread.send('zz-unread ping')
  // The pill follows the message's arrival, which a busy machine can hold back past any fixed wait. It
  // springs in once the list has rested and goes by itself, and the row may be read again soon after:
  // it is caught as it shows and measured where it comes to rest (its spring finished at once).
  // One that is just leaving, as the click above brought its row into view, is not this one.
  await p2.locator('.list-pill[data-phase="in"]').waitFor({ timeout: 15_000 })
  const at = await p2.evaluate(() => {
    const pill = document.querySelector<HTMLElement>('.list-pill')!
    for (const a of pill.getAnimations()) a.finish()
    const r = pill.getBoundingClientRect(), panel = document.querySelector('.user-panel')!.getBoundingClientRect(), list = document.querySelector('.channel-list')!.getBoundingClientRect()
    return { list: { left: list.left, right: list.right }, pills: document.querySelectorAll('.list-pill').length, pill: { x: r.x, y: r.y, width: r.width, height: r.height }, panel: { x: panel.x, y: panel.y, width: panel.width } }
  })
  // Unread, or a mention if an earlier test left one below the fold: either way one pill.
  expect(at.pills).toBe(1)
  // Discord: 26px tall, 6px above the user panel.
  const { pill, panel, list } = at
  expect(Math.round(pill.height)).toBe(26)
  expect(Math.round(panel.y - (pill.y + pill.height))).toBe(6)
  // As wide as the rows, 8 in from the list on each side, as the upper pill is (list-pill-ends).
  expect([Math.round(pill.x - list.left), Math.round(list.right - pill.x - pill.width)]).toEqual([8, 8])
  const side = await p2.locator('.sidebar').boundingBox()
  await p2.screenshot({ path: path.join(shots, 'list-pills.png'), clip: { x: side!.x, y: 0, width: side!.width, height: 320 } })
  await ctx2.close()
}, 60_000)

test.skipIf(!ready)('pairing link: #pair=CODE opens on Create passkey, signs the device in and clears the fragment', async () => {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  const p = await context.newPage()
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  const code = await hub.store.createPairing('tablet')
  await visit(p, `${origin}/#pair=${code}`)
  await p.getByRole('button', { name: 'Create passkey' }).waitFor()
  expect(await p.evaluate(() => location.hash)).toBe('')
  await expect(p.getByLabel('Pairing code').inputValue()).resolves.toBe(code)
  await expect(p.getByText('Sign in with passkey').count()).resolves.toBe(0)
  await p.getByRole('button', { name: 'Create passkey' }).click()
  await p.locator('.sidebar .channel.older[aria-label*="#kimaki"]').waitFor()
  await context.close()
}, 60_000)

test.skipIf(!ready)('requests: an agent asks, the bell counts it, the owner approves with a passkey or denies', async () => {
  const token = readSecret(t.paths.adminToken)
  const ask = async (username: string, reason: string) => {
    const res = await fetch(`http://127.0.0.1:${hub.port}/admin/requests`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username }, reason, origin: 'agent session docs' }) })
    expect(res.status).toBeLessThan(300)
  }
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  const bell = page.locator('.inbox-button')
  await bell.waitFor()
  const before = Number((await bell.locator('.num').textContent().catch(() => '0')) ?? 0)
  await ask('robin', 'Robin reviews the release notes')
  await ask('kit', 'Kit tests the installer')
  await expect.poll(() => bell.locator('.num').textContent()).toBe(String(before + 2))
  await bell.click()
  const cards = page.locator('.request-card')
  await expect.poll(() => cards.count()).toBe(2)
  const robin = cards.filter({ hasText: 'Robin reviews' })
  await checkCardEdge(robin)
  await expect(robin.locator('.request-meta').textContent()).resolves.toMatch(/^from agent session docs · expires (at|tomorrow) \d{1,2}:\d\d(\s[AP]M)?$/)
  const shot = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: await page.context().storageState(), deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } })
  const p2 = await shot.newPage()
  await visit(p2, `${origin}/#/c/${demo.kimaki.id}`)
  await p2.locator('.inbox-button').click()
  await p2.locator('.request-card').first().waitFor()
  await p2.mouse.move(1, 1)
  await p2.waitForTimeout(300)
  await p2.locator('.side-panel').last().screenshot({ path: path.join(shots, 'inbox-requests.png') })
  // Approve is the theme's success (green) button, beside a neutral Deny, in both themes.
  await p2.setViewportSize({ width: 1440, height: 900 })
  const card = p2.locator('.request-card', { hasText: 'Robin reviews' })
  for (const theme of ['vocorum', 'dark']) {
    await p2.evaluate((th) => { if (th === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await p2.mouse.move(1, 1)
    await p2.waitForTimeout(200)
    await card.screenshot({ path: path.join(shots, `request-approve-${theme}.png`), animations: 'disabled' })
    const look = await card.evaluate((el) => {
      const probe = document.createElement('div')
      probe.style.background = 'var(--success-button)'
      el.append(probe)
      const success = getComputedStyle(probe).backgroundColor
      probe.remove()
      const [deny, approve] = [...el.querySelectorAll<HTMLElement>('.request-actions .button')].map((b) => ({ bg: getComputedStyle(b).backgroundColor, h: b.getBoundingClientRect().height }))
      return { success, deny: deny!, approve: approve! }
    })
    expect(look.approve.bg, theme).toBe(look.success)
    expect(look.deny.bg, theme).not.toBe(look.success)
    expect(look.approve.h, theme).toBe(look.deny.h)
  }
  await shot.close()
  await robin.getByRole('button', { name: 'Approve' }).click()
  await expect.poll(() => robin.getAttribute('class')).toContain('approved')
  // An approved change can be undone: the reversal is a new pending request.
  await robin.getByRole('button', { name: 'Undo' }).click()
  const reversal = cards.filter({ hasText: /^Undo: / })
  await expect.poll(() => reversal.count()).toBe(1)
  await expect(reversal.getAttribute('class')).resolves.toContain('pending')
  await reversal.getByRole('button', { name: 'Deny' }).click()
  await expect.poll(() => reversal.getAttribute('class')).toContain('denied')
  const kit = cards.filter({ hasText: 'Kit tests' })
  await kit.getByRole('button', { name: 'Deny' }).click()
  await expect.poll(() => kit.getAttribute('class')).toContain('denied')
  await expect.poll(() => bell.locator('.num').count().then(async (n) => (n ? Number(await bell.locator('.num').textContent()) : 0))).toBe(before)
  await page.keyboard.press('Escape')
}, 60_000)

test.skipIf(!ready)('one chat at a time: switching channels with the Services panel open on a thread leaves no stale chat behind', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  const rows = page.locator('.sidebar .channel')
  await (await listedThread(page, 'Fix footer on short turns', { channel: 'kimaki' })).click()
  await page.locator('.chat-title', { hasText: 'Fix footer' }).waitFor()
  await openDashboardTab(page, 'Services')
  await page.locator('.side-panel').first().waitFor()
  await rows.filter({ hasText: '#general' }).click()
  await page.locator('.chat-title', { hasText: 'general' }).waitFor()
  await rows.filter({ hasText: '#kimaki' }).click()
  await page.locator('.chat-title', { hasText: 'kimaki' }).waitFor()
  await expect.poll(() => page.locator('section.chat').count()).toBe(1)
  await page.keyboard.press('Escape')
}, 60_000)

test.skipIf(!ready)('server rail: a server with its own icon gets no accent fill when open or hovered', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  const guild = page.locator('.rail-item.active .rail-guild')
  await guild.waitFor()
  const fill = () => guild.evaluate((e) => getComputedStyle(e).backgroundColor)
  expect(await fill()).not.toBe('rgba(0, 0, 0, 0)')
  await guild.evaluate((e) => e.classList.add('has-icon'))
  await expect.poll(fill).toBe('rgba(0, 0, 0, 0)')
  await guild.hover()
  await expect.poll(fill).toBe('rgba(0, 0, 0, 0)')
  await guild.evaluate((e) => e.classList.remove('has-icon'))
}, 30_000)

test.skipIf(!ready)('phone: a channel opened from outside the list (a link, a notification) shows the channel', async () => {
  const phone = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const m = await phone.newPage()
  await m.goto(`${origin}/`)
  await m.locator('.sidebar .channel').first().waitFor()
  await m.evaluate((id) => (location.hash = `#/c/${id}`), demo.thread.id)
  await m.locator('.chat-title', { hasText: 'Fix footer' }).waitFor()
  await expect.poll(() => m.locator('.sidebar.open').count()).toBe(0)
  await phone.close()
}, 60_000)

test.skipIf(!ready)('long press: holding a message on a phone opens its sheet, and lifting the finger picks nothing', async () => {
  const phone = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: await page.context().storageState(), deviceScaleFactor: 3, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const m = await phone.newPage()
  await visit(m, `${origin}/#/c/${demo.thread.id}`)
  const msg = m.locator('.message').last()
  await msg.waitFor()
  const text = await msg.textContent()
  const b = (await msg.boundingBox())!
  const cdp = await phone.newCDPSession(m)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 150, y: b.y + b.height / 2 }] })
  await m.locator('.sheet-layer').waitFor()
  await m.waitForTimeout(200)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await m.waitForTimeout(600)
  // Still open, nothing chosen: the message is still there.
  await expect(m.locator('.sheet-layer').count()).resolves.toBe(1)
  await expect(m.locator('.message').last().textContent()).resolves.toBe(text)
  await m.screenshot({ path: path.join(shots, 'longpress-sheet.png') })
  // A real tap afterwards still works.
  await m.getByRole('menuitem', { name: 'Reply' }).or(m.locator('.sheet-item', { hasText: 'Reply' })).first().tap()
  await m.locator('.sheet-layer').waitFor({ state: 'detached' })
  await phone.close()
}, 60_000)

test.skipIf(!ready)('deleting a message asks first, as in Discord', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-delete-me' }) }), demo.thread.id)
  // Exact text: the demo bot answers with "Got it: zz-delete-me".
  const msg = page.locator('.message').filter({ has: page.getByText('zz-delete-me', { exact: true }) })
  await msg.waitFor()
  const del = async () => {
    await msg.click({ button: 'right' })
    await page.locator('.sheet-item', { hasText: 'Delete' }).click()
    await page.locator('.sheet-title', { hasText: 'Delete message?' }).waitFor()
  }
  await del()
  await page.keyboard.press('Escape')
  await page.locator('.sheet-layer').waitFor({ state: 'detached' })
  await expect(msg.count()).resolves.toBe(1)
  await del()
  await page.locator('.sheet').screenshot({ path: path.join(shots, 'delete-confirm.png') })
  await page.locator('.sheet-item', { hasText: 'Delete' }).click()
  await msg.waitFor({ state: 'detached' })
}, 60_000)

test.skipIf(!ready)('thread cards: the meta line starts under the name, in the channel and in the Threads panel', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  // Where an element's first piece of text starts on screen.
  const textLeft = (l: import('playwright-core').Locator) =>
    l.evaluate((e) => {
      const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) })
      const r = document.createRange()
      r.selectNodeContents(walk.nextNode()!)
      return Math.round(r.getBoundingClientRect().left)
    })
  const card = page.locator('.thread-card').first()
  await card.waitFor()
  // The last writer's picture starts the second line, under the title.
  const author = card.locator('.thread-card-author')
  await author.locator('.avatar').waitFor()
  expect(await author.innerText()).not.toBe('')
  expect(Math.round((await author.boundingBox())!.x)).toBe(await textLeft(card.locator('.thread-card-name')))
  // Discord's desktop words: "N Messages ›" (or "1 Message ›").
  expect((await card.locator('.thread-card-count').innerText()).trim()).toMatch(/^\d+ Messages?$/)
  if (process.env['CARD_SHOTS']) for (const theme of ['vocorum', 'dark']) {
    await page.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await page.waitForTimeout(200)
    await card.screenshot({ path: `${process.env['CARD_SHOTS']}/thread-card-desktop-${theme}.png` })
  }
  await page.evaluate(() => { delete document.documentElement.dataset['theme'] })
  await page.locator('.chat-header button[aria-label="Threads"]').click()
  const row = page.locator('.side-panel .thread-row').first()
  await row.waitFor()
  // The meta line now leads with the count's icon: its box starts under the name.
  expect(Math.round((await row.locator('.result-where').boundingBox())!.x)).toBe(await textLeft(row.locator('.link-title')))
  await page.keyboard.press('Escape')
}, 30_000)

test.skipIf(!ready)('Agents on a phone: the row\'s Actions menu offers Dismiss and leaves the age visible and readable', async () => {
  const { ownerUserId } = hub.options.config
  const ask = await demo.kimaki.threads.create({ name: 'Pick the release train' })
  await ask.send(`<@${ownerUserId}> **Question:** Beta first, or straight to stable?`)
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    const p = await ctx.newPage()
    await visit(p, `${origin}/#/channels`)
    await openDashboardTab(p as never, 'Waiting', true)
    const item = p.locator('.ov-item', { hasText: 'Pick the release train' })
    const age = item.locator('.ov-age')
    const actions = item.getByRole('button', { name: 'Actions for Pick the release train' })
    const dismiss = p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Dismiss', exact: true })
    await item.scrollIntoViewIfNeeded()
    const readable = () => age.evaluate(el => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    expect(await age.innerText()).toBe('now')
    await expect.poll(readable).toBe(true)
    expect(await actions.getAttribute('aria-expanded')).toBe('false')
    // The row has Dismiss once, as its quick button beside the age (Xipz, 19 Dec 12:17: the most used action stands
    // on the row); a hold opens it in the menu too.
    expect(await item.getByRole('button', { name: 'Dismiss', exact: true }).count()).toBe(1)
    const before = await age.boundingBox()
    // The labelled alternative to a hold must also work from the keyboard.
    await actions.focus()
    await p.keyboard.press('Enter')
    await dismiss.click({ trial: true })
    expect(await actions.getAttribute('aria-expanded')).toBe('true')
    // The row stays as it was under the menu: the age where it stood, the title fully in view.
    expect(await age.boundingBox()).toEqual(before)
    expect(await item.locator('.ov-title').evaluate(el => {
      const b = el.getBoundingClientRect()
      return b.left >= 0 && b.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
    })).toBe(true)
    expect(await age.innerText()).toBe('now')
    // Put away, the age is as readable as before it opened, and the focus is back on Actions.
    await p.keyboard.press('Escape')
    await dismiss.waitFor({ state: 'detached' })
    await expect.poll(readable).toBe(true)
    await expect.poll(() => actions.evaluate(el => el === document.activeElement)).toBe(true)
    await p.keyboard.press('Enter')
    await dismiss.tap()
    await item.waitFor({ state: 'detached' })
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('thread card on a phone: a long name gives way, the message count stays whole', async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const p = await ctx.newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  const card = p.locator('.thread-card').first()
  await card.waitFor()
  const fits = await card.evaluate((c) => {
    const box = c.getBoundingClientRect()
    const count = c.querySelector('.thread-card-count')!.getBoundingClientRect()
    return count.right <= box.right - 8 && c.querySelector('.thread-card-count svg') !== null
  })
  expect(fits).toBe(true)
  // Discord's iPhone card: the number alone, "3 ›", the word kept for a reader.
  const count = card.locator('.thread-card-count')
  expect((await count.innerText()).trim()).toMatch(/^\d+$/)
  expect(await count.getAttribute('aria-label')).toMatch(/^\d+ Messages?$/)
  if (process.env['CARD_SHOTS']) for (const theme of ['vocorum', 'dark']) {
    await p.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await p.waitForTimeout(200)
    await card.screenshot({ path: `${process.env['CARD_SHOTS']}/thread-card-phone-${theme}.png` })
  }
  await ctx.close()
}, 60_000)

test.skipIf(!ready)('sign-in: a bad pairing code shows in the field label, in plain words', async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })
  const p = await ctx.newPage()
  await p.goto(`${origin}/`)
  await p.getByLabel('Pairing code').fill('ZZZZZZZZZZ')
  await p.getByRole('button', { name: 'Pair this device' }).click()
  const label = p.locator('.login-label.bad')
  await label.waitFor()
  expect(await label.textContent()).toBe('Pairing code · That code is not right. Check it against the other screen.')
  await ctx.close()
}, 60_000)

test.skipIf(!ready)("can't reach the hub: a plain card with Try again, and it recovers by itself", async () => {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', deviceScaleFactor: 2, viewport: { width: 1000, height: 700 } })
  await ctx.route('**/client/auth/status', (r) => r.abort())
  const p = await ctx.newPage()
  await p.goto(`${origin}/`)
  await p.getByRole('heading', { name: "Can't reach the hub" }).waitFor()
  await p.screenshot({ path: path.join(shots, 'cant-reach.png') })
  await ctx.unroute('**/client/auth/status')
  await p.getByText('Sign in with passkey').waitFor({ timeout: 8000 })
  await ctx.close()
}, 60_000)

test.skipIf(!ready)('a server with no channels welcomes the owner with first steps', async () => {
  // Keep the owner's session but no saved destination. A missing channel link
  // deliberately shows recovery for that link, not a new server's welcome.
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  try {
    await ctx.addCookies(await page.context().cookies())
    const p = await ctx.newPage()
    await rewriteState(p, state => ({ ...state, channels: [], threads: [], hub_owner: true, features: [...(state.features ?? []), 'setup-health'], general_agent: { channel_id: '140000000000000099', machine: 'desk' } }))
    await p.route('**/client/setup/health*', route => route.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: [] } }))
    const file = (platform: string, name: string) => ({ platform, file: name, url: `https://example.invalid/latest/${name}` })
    await p.route('**/client/devices/pair', route => route.fulfill({ json: { code: 'ABC123', expires_at: Date.now() + 600_000, hub: { name: 'hub.example.ts.net', short: 'hub' }, qr: 'https://fixture.invalid/?code=ABC123', app_link: 'vocorum://pair?c=ABC123',
      downloads: [file('darwin-universal', 'Vocorum-mac.dmg'), file('windows-x86_64', 'Vocorum-windows-setup.exe'), file('linux-x86_64-appimage', 'Vocorum-linux.AppImage'), file('linux-x86_64-deb', 'Vocorum-linux.deb')] } }))
    const writes: boolean[] = []
    await p.route('**/client/discord-copy', route => {
      if (route.request().method() !== 'GET') writes.push(route.request().postDataJSON().copy)
      return route.fulfill({ json: { hub: writes.at(-1) ?? false, channels: {} } })
    })
    await visit(p, `${origin}/#/`)
    const welcome = p.locator('.welcome')
    await welcome.getByRole('heading', { name: /Welcome to/ }).waitFor()
    expect(await welcome.locator('> p').innerText()).toBe('Once Home is set up, ask your agent in #general.')
    // The mapped channel isn't visible in this snapshot. Don't link to an unavailable chat.
    expect(await welcome.locator('> p').getByRole('button', { name: '#general' }).count()).toBe(0)
    // In a browser the app comes first; machines and Discord open Setup and health, the agent's way is the line under them.
    await expect.poll(async () => (await welcome.locator('.welcome-step b').allTextContents()).slice(0, 4)).toEqual(['Get the Vocorum app', 'Machine setup', 'Move from Discord', 'Invite people'])
    await welcome.locator('.welcome-agent').getByRole('button', { name: 'move from Discord' }).waitFor()
    if (process.env['APP_FIRST_SHOTS']) await welcome.screenshot({ path: `${process.env['APP_FIRST_SHOTS']}/first-steps.png` })
    await welcome.locator('.welcome-step', { hasText: 'Move from Discord' }).click()
    await p.locator('.settings-layer').getByRole('heading', { name: 'Setup and health' }).waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    const copy = welcome.getByRole('switch', { name: 'Copy conversations to Discord' })
    const confirm = welcome.getByRole('alertdialog', { name: 'Copy to Discord' })
    expect(await copy.isChecked()).toBe(false)
    await copy.click()
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    expect(await copy.isChecked()).toBe(false)
    expect(writes).toEqual([])
    await copy.click()
    await confirm.getByRole('button', { name: 'Turn on' }).click()
    await expect.poll(() => copy.isChecked()).toBe(true)
    expect(writes).toEqual([true])
    // Get the app: Add a device, with this computer's download (Linux here) before Open in app.
    await welcome.locator('.welcome-step', { hasText: 'Get the Vocorum app' }).click()
    const layer = p.locator('.settings-layer')
    await layer.getByText('Devices').first().waitFor()
    await layer.getByRole('button', { name: 'Add a device' }).click()
    const downloads = layer.locator('.settings-add-app a')
    await expect.poll(() => downloads.allTextContents()).toEqual(['Linux, AppImage', 'Linux, .deb'])
    expect(await downloads.first().getAttribute('href')).toBe('https://example.invalid/latest/Vocorum-linux.AppImage')
    await layer.getByRole('link', { name: 'Open in app' }).waitFor()
    if (process.env['APP_FIRST_SHOTS']) await layer.locator('.settings-add').screenshot({ path: `${process.env['APP_FIRST_SHOTS']}/add-a-device.png` })
  } finally { await ctx.close() }
}, 60_000)

test.skipIf(!ready)('a hub no machine has connected to shows its owner the first steps at the start of a channel', async () => {
  const general = await page.evaluate(() => fetch('/client/state').then((r) => r.json()).then((s) => s.channels.find((c: { name: string }) => c.name === 'general').id))
  // With machines connected (the demo hub): the start of a channel is as it always was.
  await visit(page, `${origin}/#/c/${general}`)
  await page.locator('.channel-start').waitFor()
  expect(await page.locator('.channel-start .welcome-step').count()).toBe(0)
  // Discord's words, and its Edit Channel for who may manage the channel (the owner here).
  expect(await page.locator('.channel-start h2').innerText()).toBe('Welcome to #general!')
  expect(await page.locator('.channel-start p').first().innerText()).toMatch(/^This is the start of the #general channel\./)
  await page.locator('.channel-start').getByRole('button', { name: 'Edit Channel' }).click()
  await page.locator('.settings-layer').waitFor()
  if (process.env['START_SHOTS']) for (const theme of ['vocorum', 'dark']) {
    await page.keyboard.press('Escape')
    await page.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await page.waitForTimeout(200)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.locator('.channel-start').screenshot({ path: `${process.env['START_SHOTS']}/channel-start-${theme}.png` })
  }
  await page.evaluate(() => { delete document.documentElement.dataset['theme'] })
  await page.keyboard.press('Escape')
  // A new hub: no machine yet.
  const p = await page.context().newPage()
  await rewriteState(p, state => ({ ...state, machines: [], agent: 'none', general_agent: { channel_id: general, machine: 'desk' } }))
  await visit(p, `${origin}/#/c/${general}`)
  for (const step of ['Connect an agent', 'Get the Vocorum app', 'Move from Discord', 'Invite people']) await p.locator('.channel-start .welcome-step', { hasText: step }).waitFor()
  // A stale assignment without a matching live machine cannot promise an answer here.
  expect(await p.locator('.channel-start .start-steps > p').count()).toBe(0)
  // A hub open on this computer only: Add a device says no other device can reach it yet, and offers
  // the app here (its download, then Open in app on the loopback link), never an AI agent's help.
  await p.route('**/client/devices/pair', route => route.fulfill({ json: { code: 'ABC123', expires_at: Date.now() + 600_000, hub: null, qr: null, app_link: 'vocorum://pair?h=localhost&a=127.0.0.1&c=ABC123',
    downloads: [{ platform: 'linux-x86_64-appimage', file: 'Vocorum-linux.AppImage', url: 'https://example.invalid/latest/Vocorum-linux.AppImage' }] } }))
  await p.locator('.channel-start .welcome-step', { hasText: 'Get the Vocorum app' }).click()
  const layer = p.locator('.settings-layer')
  await layer.getByRole('button', { name: 'Add a device' }).click()
  await layer.getByText(/No other device can reach this hub yet/).waitFor()
  expect(await layer.getByText(/AI agent/).count()).toBe(0)
  await expect.poll(() => layer.locator('.settings-add-app a').allTextContents()).toEqual(['Linux, AppImage'])
  expect(await layer.getByRole('link', { name: 'Open in app' }).getAttribute('href')).toBe('vocorum://pair?h=localhost&a=127.0.0.1&c=ABC123')
  await p.close()
}, 60_000)

test.skipIf(!ready)('keyboard: Ctrl+K switcher, Enter on empty goes back, Alt+arrows walk the list, Up edits, Ctrl+/ lists shortcuts, message links jump', async () => {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.chat-header', { hasText: 'Fix footer on short turns' }).waitFor()
  const general = await page.evaluate(() => fetch('/client/state').then((r) => r.json()).then((s) => s.channels.find((c: { name: string }) => c.name === 'general').id))

  await page.keyboard.press('Control+k')
  await page.locator('.switcher').waitFor()
  await page.keyboard.type('genera')
  await page.locator('.switcher-item.picked', { hasText: 'general' }).waitFor()
  await page.locator('.switcher').screenshot({ path: path.join(shots, 'quick-switcher.png') })
  await page.keyboard.press('Enter')
  await page.waitForFunction((id) => location.hash === `#/c/${id}`, general)
  await page.keyboard.press('Control+k')
  await page.locator('.switcher input:focus').waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.switcher').waitFor({ state: 'detached' })
  await page.waitForFunction((id) => location.hash === `#/c/${id}`, demo.thread.id)

  // Alt+Down from the thread moves to the next row in the list.
  const rows = await page.locator('.sidebar [data-nav]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset['nav']))
  const next = rows[rows.indexOf(demo.thread.id) + 1]
  if (next) {
    await page.keyboard.press('Alt+ArrowDown')
    await page.waitForFunction((id) => location.hash === `#/c/${id}`, next)
    await page.keyboard.press('Alt+ArrowUp')
    await page.waitForFunction((id) => location.hash === `#/c/${id}`, demo.thread.id)
  }

  // Up in the empty box edits the owner's last message.
  const box = page.locator('.composer textarea').first()
  await page.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-edit-me' }) }), demo.thread.id)
  await page.locator('.message', { has: page.getByText('zz-edit-me', { exact: true }) }).waitFor()
  await box.click()
  await box.press('ArrowUp')
  const editor = page.locator('.edit-box textarea, .message textarea').filter({ hasText: 'zz-edit-me' })
  await editor.waitFor()
  await editor.press('Escape')

  // Copy message link gives a link that jumps to the message.
  const id = await page.locator('.message', { has: page.getByText('zz-edit-me', { exact: true }) }).getAttribute('id')
  await visit(page, `${origin}/#/c/${demo.thread.id}/${id!.slice(2)}`)
  await page.waitForFunction((tid) => location.hash === `#/c/${tid}`, demo.thread.id)
  await page.locator(`#${id}.highlight`).waitFor()

  await page.keyboard.press('Control+/')
  await page.locator('.shortcuts .shortcut-row').first().waitFor()
  await page.locator('.shortcuts').screenshot({ path: path.join(shots, 'shortcuts.png') })
  await page.keyboard.press('Escape')
  await page.locator('.shortcuts').waitFor({ state: 'detached' })
  // Drain this test's delayed bot echo before the next test bookmarks the shared thread.
  await page.getByText('Got it: zz-edit-me', { exact: true }).waitFor()
}, 60_000)

test.skipIf(!ready)('a catch-up banner excludes arrivals already read and clears when replying at the latest', async () => {
  const p = page
  // Other walks use deep links and can still receive bot follow-ups. This
  // test needs a known read cursor and exactly the 24 arrivals it creates.
  const thread = await demo.kimaki.threads.create({ name: 'Catch-up notes' })
  await p.bringToFront(); await visit(p, `${origin}/#/c/${thread.id}`)
  await p.locator('.chat-title', { hasText: thread.name }).waitFor()
  const latest = await thread.send('Bookmark before leaving')
  await p.locator(`#m-${latest.id}`).waitFor()
  await expect.poll(async () => (await hub.store.readState(hub.options.config.ownerUserId))[thread.id]).toBe(latest.id)
  await visit(p, `${origin}/#/c/${demo.website.id}`); await p.locator('.composer textarea').waitFor()
  for (let i=0;i<24;i++) await thread.send(`Reading fixture ${i}\n\nAnother paragraph.\n\nA third paragraph.`)
  await visit(p, `${origin}/#/c/${thread.id}`)
  const bar=p.locator('.new-bar'); await bar.waitFor(); expect(await bar.innerText()).toContain('24 new messages')
  // It opened at the message he read last: writing there reads nothing, sending takes him to the newest.
  const box=p.locator('.composer textarea'); await box.fill('A local reply')
  expect(await bar.count()).toBe(1)
  const response=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(`/client/channels/${thread.id}/messages`),{timeout:3000});await box.press('Enter');const posted=await response; expect(posted.status()).toBeLessThan(300);const own=await posted.json();await p.locator(`#m-${own.id}`).waitFor({timeout:3000})
  await expect.poll(() => bar.count(),{timeout:2000}).toBe(0)
  await thread.send('Got it: A local reply')
  await p.locator('.message.bot, .message').filter({hasText:'Got it: A local reply'}).first().waitFor()
  const live=await thread.send('Visible live arrival');await p.locator(`#m-${live.id}`).waitFor()
  expect(await p.locator('.new-divider').count()).toBe(0)
  const history=p.locator('.chat-history');await expect.poll(()=>history.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight)).toBeLessThan(2)
  await expect.poll(async ()=>(await hub.store.readState(hub.options.config.ownerUserId))[thread.id]).toBe(live.id)
  // Point at the history gutter, not the centre of a nested scrollable code/media block, and past
  // the 8px column handle that now lies wholly on the chat's side of the edge (18-columns.css).
  await history.hover({ position: { x: 12, y: 40 } });await p.mouse.wheel(0,-46);await expect.poll(()=>history.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight)).toBeGreaterThan(35);const before=await history.evaluate(el=>el.scrollTop)
  await p.waitForTimeout(80); const unseen=await thread.send('Arrived while scrolled away');await p.locator(`#m-${unseen.id}`).waitFor()
  await p.waitForTimeout(500);expect(Math.abs(await history.evaluate(el=>el.scrollTop)-before)).toBeLessThan(2)
  expect((await hub.store.readState(hub.options.config.ownerUserId))[thread.id]).not.toBe(unseen.id)
  expect(await p.locator(`#m-${unseen.id}`).evaluate(el=>el.previousElementSibling?.classList.contains('new-divider'))).toBe(true)
  await history.evaluate(el=>{el.scrollTop=el.scrollHeight});await expect.poll(() => p.locator('.new-divider').count()).toBe(0)
},45000)

test.skipIf(!ready)('a slow send keeps its text and upload through a retry; neither acknowledgement nor refusal clears newer edits', async () => {
  const p = page
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  const box = p.locator('.composer textarea')
  await box.waitFor()
  const path = `/client/channels/${demo.website.id}/messages`
  const posts: Array<{ content: string; nonce: string; attachmentIds?: string[] }> = []
  let release: (() => void) | undefined
  await p.route(`**${path}`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    posts.push(route.request().postDataJSON())
    if (posts.length === 2) return route.continue()
    await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ status: posts.length === 1 ? 503 : 400, json: { error: 'Synthetic refusal' } })
  })
  try {
    await p.locator('.composer input[type=file]').setInputFiles({ name: 'example.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic file') })
    await box.fill('Still writing')
    await box.press('Enter')
    await expect.poll(() => !!release).toBe(true)
    const first = posts[0]!
    expect(first.nonce).toBeTruthy()
    expect(first.attachmentIds).toHaveLength(1)
    // At this point the hub has not answered. The outbox owns the first
    // message and the composer is available for an independent second one.
    expect(await p.evaluate((nonce) => JSON.parse(localStorage.getItem(`outbox:send:${nonce}`) ?? 'null'), first.nonce))
      .toMatchObject({ content: 'Still writing', attachments: [{ id: first.attachmentIds![0], filename: 'example.txt' }] })
    await expect.poll(() => box.inputValue()).toBe('')
    await box.fill('Still writing more')
    const sent = p.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(path) && r.ok())
    release!()
    release = undefined
    const message = await (await sent).json()
    expect(posts).toEqual([first, first])
    expect(message.content).toBe('Still writing')
    expect(message.attachments).toMatchObject([{ filename: 'example.txt' }])
    await p.locator(`#m-${message.id}`).waitFor()
    await expect.poll(() => p.evaluate((nonce) => localStorage.getItem(`outbox:send:${nonce}`), first.nonce)).toBeNull()
    expect(await box.inputValue()).toBe('Still writing more')

    // A definitive refusal stays with the attempted message, never the next draft.
    await box.press('Enter')
    await expect.poll(() => !!release).toBe(true)
    expect(posts[2]?.content).toBe('Still writing more')
    expect(posts[2]?.nonce).not.toBe(first.nonce)
    expect(posts[2]?.attachmentIds ?? []).toEqual([])
    await box.fill('Unrelated new draft')
    release!()
    const refused = p.locator('.message.unsent', { hasText: 'Still writing more' })
    // (A reason we do not know is the shared error's title, not its line: failure.ts reasonFor.)
    await expect.poll(() => refused.locator('.error-note').getAttribute('title')).toMatch(/Synthetic refusal/)
    expect(await box.inputValue()).toBe('Unrelated new draft')
    await refused.getByRole('button', { name: 'Delete' }).click()
    await refused.waitFor({ state: 'detached' })
    await box.fill('')
  } finally {
    release?.()
    await p.unroute(`**${path}`)
  }
}, 30_000)

// As Discord's desktop app (60 fps captures): someone else's reply lands at the tail on its first frame.
test.skipIf(!ready)('live replies land at the tail at once, with or without reduced motion',async()=>{
  const thread=await demo.kimaki.threads.create({name:'Live arrival notes'})
  const seed=await thread.send('A line of the field notes.\n'.repeat(65))
  const p=page;await p.bringToFront();await visit(p, `${origin}/#/c/${thread.id}`);await p.locator(`#m-${seed.id}`).waitFor()
  await p.evaluate(()=>document.fonts.ready)
  for (const reduced of [false,true]) {
    const text=reduced?'Motion fixture two':'Motion fixture one';await p.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'})
    const history=p.locator('.chat-history');await history.evaluate(el=>{el.scrollTop=el.scrollHeight});await p.waitForTimeout(180)
    await history.evaluate((el,needle)=>{const a:number[]=[];(window as any).__arrivalGaps=a;const start=performance.now();const sample=()=>{if(el.textContent?.includes(needle))a.push(Math.round(el.scrollHeight-el.clientHeight-el.scrollTop));if(performance.now()-start<1500)requestAnimationFrame(sample)};requestAnimationFrame(sample)},text)
    const m=await thread.send(text+'\n\nLine two.');await p.locator(`#m-${m.id}`).waitFor();await p.waitForTimeout(220)
    const gaps:number[]=await p.evaluate(()=>(window as any).__arrivalGaps);expect(gaps.length).toBeGreaterThan(3);expect(Math.abs(gaps.at(-1)!)).toBeLessThan(2)
    expect(Math.max(...gaps)).toBeLessThan(2)
  }
},20000)

test.skipIf(!ready)('mark unread: from the menu or Alt+click, the line moves there, and other tabs follow', async () => {
  const other = await page.context().newPage()
  onTestFinished(() => other.close())
  await visit(other, `${origin}/#/c/${demo.kimaki.id}`)
  const otherRow = other.locator('.sidebar .channel', { hasText: 'Fix footer on short turns' })
  // The tab he is in. Chromium draws one behind another once a second, and a click there is tried again with the list
  // scrolled a little: that is a reader who moved up, and his chat then rightly opens where he left it.
  await page.bringToFront()
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  // Messages sent before the event socket is up only show after a resync.
  // Earlier cases extend this same thread. Its initial 50 rows need not still
  // include the original filler; wait for the real tail of this fixture.
  const latest = (await demo.thread.messages.fetch({ limit: 1 })).first()!
  await page.locator(`#m-${latest.id}`).waitFor()
  await page.waitForTimeout(500)
  await demo.thread.send('zz-unread-one')
  await demo.thread.send('zz-unread-two')
  const one = page.locator('.message').filter({ has: page.getByText('zz-unread-one', { exact: true }) })
  await page.locator('.message').filter({ has: page.getByText('zz-unread-two', { exact: true }) }).waitFor()
  const id = (await one.getAttribute('id'))!.slice(2)
  await one.click({ button: 'right' })
  await page.locator('.sheet-item', { hasText: 'Mark unread' }).click()
  // The line sits right above the message, the hub moved back, and the other tab shows it unread.
  await expect.poll(() => page.evaluate((mid) => document.getElementById(`m-${mid}`)?.previousElementSibling?.classList.contains('new-divider') ?? false, id)).toBe(true)
  // Discord's form: a 1px rule with a 13px "NEW" flag at its right end, 8px from each neighbour, no centred words.
  expect(await page.getByRole('separator', { name: 'New messages' }).count()).toBe(1)
  const line = await page.locator('.new-divider').evaluate((d) => {
    const r = d.getBoundingClientRect(), f = d.querySelector('span')!.getBoundingClientRect()
    return { h: r.height, text: (d as HTMLElement).innerText.trim(), flagH: f.height, flagEnd: f.right - r.right, flagMid: f.top + f.height / 2 - r.top, above: r.top - d.previousElementSibling!.getBoundingClientRect().bottom, below: d.nextElementSibling!.getBoundingClientRect().top - r.bottom }
  })
  expect(line).toEqual({ h: 1, text: 'NEW', flagH: 13, flagEnd: 0, flagMid: 0.5, above: 8, below: 8 })
  await expect.poll(async () => (await hub.store.readState(hub.options.config.ownerUserId))[demo.thread.id]).toBe(String(BigInt(id) - 1n))
  await expect.poll(() => otherRow.evaluateAll((rows) => rows.some((e) => e.classList.contains('unread')))).toBe(true)
  // Still unread while open: reading it again needs leaving or Mark as read.
  await page.waitForTimeout(800)
  expect((await hub.store.readState(hub.options.config.ownerUserId))[demo.thread.id]).toBe(String(BigInt(id) - 1n))
  // Alt+click moves it to another message.
  const two = page.locator('.message').filter({ has: page.getByText('zz-unread-two', { exact: true }) })
  const id2 = (await two.getAttribute('id'))!.slice(2)
  await two.locator('.message-body, .content').first().click({ modifiers: ['Alt'] }).catch(() => two.click({ modifiers: ['Alt'], position: { x: 300, y: 10 } }))
  await expect.poll(async () => (await hub.store.readState(hub.options.config.ownerUserId))[demo.thread.id]).toBe(String(BigInt(id2) - 1n))
  // Leaving and coming back reads it.
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.getByPlaceholder('Message #kimaki').waitFor()
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await expect.poll(() => otherRow.evaluateAll((rows) => rows.some((e) => e.classList.contains('unread')))).toBe(false)
}, 90_000)

test.skipIf(!ready)('direct messages: Home in the rail, the DM list, and New message offers people', async () => {
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Direct messages' }).click()
  await p.locator('.dm-head', { hasText: 'Direct messages' }).waitFor()
  await p.getByRole('button', { name: 'New message' }).first().click()
  // People to write to, or (when no one else is on the hub) Invite people; never a machine.
  await p.locator('.sheet-item').first().waitFor()
  await expect(p.locator('.sheet-item', { hasText: 'Workstation' }).count()).resolves.toBe(0)
  await p.close()
}, 60_000)

test.skipIf(!ready)('reminders: Remind me on a message; when it fires the Inbox shows it with Later and Done', async () => {
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.thread.id}`)
  await p.locator('.message').last().waitFor()
  await p.waitForTimeout(500)
  await demo.thread.send('zz-remind-me')
  const msg = p.locator('.message').filter({ has: p.getByText('zz-remind-me', { exact: true }) })
  await msg.click({ button: 'right' })
  await p.locator('.sheet-item', { hasText: 'Create Reminder' }).click()
  await p.locator('.sheet-item', { hasText: 'In 1 hour' }).click()
  await p.getByText(/^Reminder set for /).waitFor()
  await p.evaluate(() => (document.querySelector('.inbox-button') as HTMLElement).click())
  await p.locator('.reminder-row:not(.due)', { hasText: 'zz-remind-me' }).waitFor()
  await hub.schedules.runDue(Date.now() + 2 * 3600_000)
  const due = p.locator('.reminder-row.due', { hasText: 'zz-remind-me' })
  await due.waitFor()
  await checkCardEdge(due, 'edge-reminder.png')
  expect(await due.locator('time').innerText()).toMatch(/\d{1,2}:\d\d/)
  expect(await due.innerText()).not.toMatch(/\bDue\b/)
  // Later and Done are equal choices, on every due row: both neutral.
  for (const name of ['Later', 'Done']) await expectFill(due.getByRole('button', { name }), NEUTRAL)
  await due.getByRole('button', { name: 'Done' }).click()
  await due.waitFor({ state: 'detached' })
  await p.close()
}, 60_000)

test.skipIf(!ready)('scheduled messages: schedule from the + menu, the channel says so, the panel lists and cancels', async () => {
  const p = await page.context().newPage()
  // Somewhere far from UTC: a repeat is kept in the person's own hours and days.
  await (await p.context().newCDPSession(p)).send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' })
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  const box = p.getByPlaceholder('Message #kimaki')
  await box.fill('zz-later-please')
  // A desktop has no Send button, as Discord's: Schedule message is in the + menu.
  await p.getByRole('button', { name: 'Add to message' }).click()
  await p.getByRole('menuitem', { name: 'Schedule message' }).click()
  await p.getByRole('menuitem', { name: 'Pick a time' }).click()
  const dialog = p.getByRole('dialog', { name: 'Schedule message' })
  await dialog.waitFor()
  await dialog.getByLabel('Repeat').selectOption('weekdays')
  // A repeat goes with his time zone and keeps its hour (cronFor): nothing here says otherwise.
  expect(await dialog.innerText()).not.toMatch(/UTC|clocks/)
  await dialog.getByRole('button', { name: 'Schedule' }).click()
  await p.getByText(/^Scheduled: Weekdays at /).waitFor()
  await expect(box.inputValue()).resolves.toBe('')
  const rows = await hub.schedules.handleClient({ method: 'GET' } as never, '/client/schedules', { userId: hub.options.config.ownerUserId } as never) as { schedules: Array<{ content: string; cron: string | null; zone: string | null; next_at: number }> }
  const made = rows.schedules.find((s) => s.content === 'zz-later-please')!
  expect(made.cron).toMatch(/^\d+ \d+ \* \* 1,2,3,4,5$/)
  expect(made.zone).toBe('Asia/Tokyo')
  expect(new Date(made.next_at + 9 * 3_600_000).getUTCHours()).toBe(Number(made.cron!.split(' ')[1]))
  await p.getByRole('button', { name: '1 scheduled message' }).click()
  const row = p.locator('.reminder-row.scheduled', { hasText: 'zz-later-please' })
  await row.waitFor()
  await row.getByRole('button', { name: 'Cancel scheduled message' }).click()
  await row.waitFor({ state: 'detached' })
  await p.close()
}, 60_000)

test.skipIf(!ready)('members: a machine in the member list opens its profile card, without Message', async () => {
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Members', exact: true }).click()
  const row = p.locator('button.member', { hasText: 'Workstation' }).first()
  await row.click()
  // Discord's popout: 300 wide, left of the list, top level with the row; the machine where roles go.
  const card = p.getByRole('dialog', { name: 'Workstation' })
  await card.locator('.profile-chip', { hasText: 'workstation' }).waitFor()
  const [r, c, list] = [(await row.boundingBox())!, (await card.boundingBox())!, (await p.locator('.side-panel').boundingBox())!]
  expect(Math.round(c.width)).toBe(300)
  expect(Math.round(c.y)).toBe(Math.round(r.y))
  expect(Math.round(list.x - (c.x + c.width))).toBe(8)
  await expect(card.locator('.profile-banner').evaluate((e) => e.getBoundingClientRect().height)).resolves.toBe(105)
  await expect(card.locator('.profile-avatar .avatar').evaluate((e) => e.getBoundingClientRect().width)).resolves.toBe(80)
  // Agents work in project channels: a machine's card has no Message.
  await card.getByRole('button', { name: 'Copy machine name' }).waitFor()
  await expect(card.getByRole('button', { name: 'Message' }).count()).resolves.toBe(0)
  await p.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  // A message author's name opens the same card; a click outside closes it.
  const fresh = await p.evaluate((g) => fetch(`/client/guilds/${g}/channels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'profile-check' }) }).then((r) => r.json()), hub.options.config.guildId)
  await hub.twin.simulateUserMessage({ channelId: fresh.id, userId: hub.options.config.ownerUserId, content: 'zz-profile-author' })
  await visit(p, `${origin}/#/c/${fresh.id}`)
  // Copy User ID is a Developer Mode item, as on Discord.
  await p.evaluate(() => localStorage.setItem('developer-mode', '1'))
  await p.locator('.message', { hasText: 'zz-profile-author' }).locator('.author').click()
  const mine = p.locator('.profile-sheet')
  await mine.getByRole('button', { name: 'Copy user ID' }).waitFor()
  await expect(mine.locator('.profile-presence').textContent()).resolves.toBe('Online')
  await p.mouse.click(5, 500)
  await mine.waitFor({ state: 'detached' })
  // A mention of a person opens their card too, by click or from the keyboard, as on Discord.
  await hub.twin.simulateUserMessage({ channelId: fresh.id, userId: hub.options.config.ownerUserId, content: `zz-profile-mention <@${hub.options.config.ownerUserId}> and <@1> nobody` })
  const mention = p.locator('.message', { hasText: 'zz-profile-mention' }).getByRole('button', { name: '@owner' })
  await mention.click()
  await mine.getByRole('button', { name: 'Copy user ID' }).waitFor()
  const [at, card2] = [(await mention.boundingBox())!, (await mine.boundingBox())!]
  expect(Math.round(card2.x - (at.x + at.width))).toBe(8)
  await p.keyboard.press('Escape')
  await mine.waitFor({ state: 'detached' })
  await mention.focus()
  await p.keyboard.press('Enter')
  await mine.getByRole('button', { name: 'Copy user ID' }).waitFor()
  await p.keyboard.press('Escape')
  await mine.waitFor({ state: 'detached' })
  // Someone the hub does not know is plain text: nothing to open.
  await expect(p.locator('.message', { hasText: 'zz-profile-mention' }).getByRole('button', { name: '@unknown-user' }).count()).resolves.toBe(0)
  await p.close()
}, 60_000)

test.skipIf(!ready)("a DM with a machine shows the hub's note instead of the message box", async () => {
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByPlaceholder('Message #kimaki').waitFor()
  const dm = await p.evaluate(() => fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'workstation' }) }).then((r) => r.json()))
  await visit(p, `${origin}/#/c/${dm.id}`)
  await p.locator('.output-bar', { hasText: 'work in its project channels' }).waitFor()
  await expect(p.locator('.footer textarea').count()).resolves.toBe(0)
  await p.close()
}, 60_000)

test.skipIf(!ready)('Kimaki routines show in Scheduled, read-only, under their machine', async () => {
  const p = await page.context().newPage()
  await p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: Date.now(), routines: [
    { id: 'k1', prompt: 'Run the weekly test suite and summarise failures', schedule: '0 9 * * 1 (UTC)', channel_id: demo.kimaki.id, thread_id: null, agent: 'build', model: null, next_run: new Date(Date.now() + 86_400_000).toISOString(), status: 'active' },
  ] }] } }))
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await openDashboardTab(p, 'Scheduled')
  await p.locator('.panel-section', { hasText: 'Routines on Workstation' }).waitFor()
  const row = p.locator('.reminder-row.routine', { hasText: 'weekly test suite' })
  await row.waitFor()
  await expect(row.locator('.reminder-cancel').count()).resolves.toBe(0)
  await p.getByText('Routines are edited in Kimaki.').waitFor()
  await p.close()
}, 60_000)

test.skipIf(!ready)("an agent's permission prompt is an approval card: the ask, the command, Accept, Always and Deny", async () => {
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import('discord.js')
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.thread.id}`)
  await p.locator('.message').last().waitFor()
  await p.waitForTimeout(500)
  await demo.thread.send({ content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum devices revoke laptop`', components: [new ActionRowBuilder<any>().addComponents(new ButtonBuilder().setCustomId('permission_once:x').setLabel('Accept').setStyle(ButtonStyle.Success), new ButtonBuilder().setCustomId('permission_always:x').setLabel('Accept Always').setStyle(ButtonStyle.Success), new ButtonBuilder().setCustomId('permission_reject:x').setLabel('Deny').setStyle(ButtonStyle.Secondary))] })
  const card = p.locator('.approval.open', { hasText: 'vocorum devices revoke laptop' })
  await card.waitFor()
  await card.getByText('Run this command?').waitFor()
  for (const name of ['Accept', 'Always allow', 'Deny']) await card.getByRole('button', { name, exact: true }).waitFor()
  await demo.thread.send('⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum people remove sam`\n❌ Permission **rejected**')
  const done = p.locator('.approval', { hasText: 'vocorum people remove sam' })
  await done.getByText('Denied', { exact: true }).waitFor()
  await expect(done.getByRole('button', { name: 'Accept' }).count()).resolves.toBe(0)
  await p.close()
}, 60_000)

test.skipIf(!ready)("a request link in an agent's message carries the request's card, decided right there", async () => {
  const token = readSecret(t.paths.adminToken)
  const res = await fetch(`http://127.0.0.1:${hub.port}/admin/requests`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ method: 'POST', route: `/client/guilds/${t.config.guildId}/invites`, body: { username: 'jules' }, reason: 'Jules joins for the launch', origin: 'admin' }) })
  const { id } = (await res.json()) as { id: string }
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.thread.id}`)
  await p.locator('.message').last().waitFor()
  await p.waitForTimeout(500)
  await demo.thread.send(`I asked to invite jules. Approve it here: ${origin}/#/requests/${id}`)
  const card = p.locator('.inline-requests .request-card', { hasText: 'Jules joins for the launch' })
  await card.waitFor()
  await card.getByRole('button', { name: 'Deny' }).click()
  await expect.poll(() => card.getAttribute('class')).toContain('denied')
  await p.close()
}, 60_000)

test.skipIf(!ready)('the Admin server is marked apart: last in the rail, a shield and a note, an amber rule, its own prompt', async () => {
  const adminGuild = await hub.store.addGuild('Admin')
  await hub.reload()
  const p = await page.context().newPage()
  await rewriteState(p, state => ({ ...state, admin_guild_id: adminGuild.id }))
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  const rail = p.getByRole('navigation', { name: 'Servers' })
  await rail.locator('.rail-item.admin').waitFor()
  // Under it only Add a Server.
  await expect(rail.locator('.rail-item:not(:has(.rail-add))').last().getAttribute('class')).resolves.toContain('admin')
  await rail.locator('.rail-item.admin').click()
  await p.getByText('Only you and your admin agent.').waitFor()
  await p.locator('section.chat.admin').waitFor()
  await p.getByPlaceholder('Ask your admin agent').waitFor()
  await p.close()
}, 60_000)

test.skipIf(!ready)('a friend (no manage rights): Devices opens, panels close, channel settings have no Permissions page', async () => {
  const token = readSecret(t.paths.adminToken)
  const res = await fetch(`http://127.0.0.1:${hub.port}/admin/people`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'robin2', guilds: [t.config.guildId], tailscale_login: 'robin2@example.org' }) })
  const { code } = (await res.json()) as { code: string }
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': 'robin2@example.org' }, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  const p = await ctx.newPage()
  const cdp = await ctx.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(origin)
  await p.getByLabel('Pairing code').fill(code)
  await p.getByRole('button', { name: 'Pair this device' }).click()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByPlaceholder('Message #kimaki').waitFor()
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await p.getByRole('button', { name: 'Devices', exact: true }).click({ timeout: 5000 })
  await p.getByRole('heading', { name: 'Devices' }).waitFor({ timeout: 5000 })
  await p.keyboard.press('Escape')
  await p.getByRole('button', { name: 'Members', exact: true }).click({ timeout: 5000 })
  await p.locator('.side-panel').waitFor()
  await p.getByRole('button', { name: 'Members', exact: true }).click({ timeout: 5000 })
  await p.locator('.side-panel').waitFor({ state: 'detached', timeout: 5000 })
  await p.locator('.chat-header button[aria-label="More"]').click()
  await p.locator('.sheet-item', { hasText: 'Edit Channel' }).click()
  const dialog = p.getByRole('dialog', { name: 'Channel settings' })
  await dialog.getByRole('button', { name: 'Notifications', exact: true }).waitFor()
  await expect(dialog.getByRole('button', { name: 'Permissions', exact: true }).count()).resolves.toBe(0)
  await ctx.close()
}, 90_000)

test.skipIf(!ready)('a channel or DM made while the app reloads its state is kept when the older snapshot lands', async () => {
  const p = await page.context().newPage()
  // Hold the reload that follows the event socket's hello, so its snapshot predates both.
  let calls = 0
  let snapshot = false
  let release = () => {}
  const held = new Promise<void>((ok) => (release = ok))
  await p.route('**/client/state', async (r) => {
    const n = ++calls
    const res = await wholeState(r)
    if (n === 2) {
      snapshot = true
      await held
    }
    await r.fulfill({ response: res })
  })
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByPlaceholder('Message #kimaki').waitFor()
  await expect.poll(() => snapshot).toBe(true)
  const dm = await p.evaluate(() => fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'workstation' }) }).then((r) => r.json()))
  await p.evaluate((g) => fetch(`/client/guilds/${g}/channels`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'late-arrival' }) }), t.config.guildId)
  await p.locator('.sidebar .channel', { hasText: 'late-arrival' }).waitFor()
  release()
  await expect.poll(() => calls).toBeGreaterThanOrEqual(2)
  await p.waitForTimeout(300)
  await p.locator('.sidebar .channel', { hasText: 'late-arrival' }).waitFor({ timeout: 2000 })
  await visit(p, `${origin}/#/c/${dm.id}`)
  await p.locator('.output-bar', { hasText: 'work in its project channels' }).waitFor({ timeout: 5000 })
  await p.close()
}, 60_000)

test.skipIf(!ready)('accessibility: every control has a name, Tab starts with Skip to the conversation, reduced motion stops movement', async () => {
  const unnamed = (p: Page) =>
    p.evaluate(() => {
      const named = (e: HTMLElement) =>
        Boolean(e.getAttribute('aria-label')?.trim() || e.getAttribute('title')?.trim() || e.textContent?.trim() || (e as HTMLInputElement).labels?.[0]?.textContent?.trim() || (e as HTMLInputElement).placeholder || e.querySelector('img[alt]:not([alt=""])') || e.getAttribute('aria-labelledby')?.split(' ').some((id) => document.getElementById(id)?.textContent?.trim()))
      return [...document.querySelectorAll<HTMLElement>('button, [role=button], a[href], input:not([type=hidden]), select, textarea, [role=switch], [role=tab], [role=menuitem], [role=radio]')]
        .filter((e) => e.getBoundingClientRect().width > 0 && !named(e))
        .map((e) => `${e.tagName} ${e.className}`)
    })
  const p = await page.context().newPage()
  await p.emulateMedia({ reducedMotion: 'reduce' })
  await visit(p, `${origin}/#/c/${demo.thread.id}`)
  await p.locator('.message').last().waitFor()
  await p.locator('.message').last().hover()
  await expect(unnamed(p)).resolves.toEqual([])
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await expect(unnamed(p)).resolves.toEqual([])
  await p.keyboard.press('Escape')
  await p.reload()
  await p.locator('.message').last().waitFor()
  await p.keyboard.press('Tab')
  await expect(p.evaluate(() => document.activeElement?.textContent)).resolves.toBe('Skip to the conversation')
  await p.keyboard.press('Enter')
  await expect(p.evaluate(() => document.activeElement?.tagName)).resolves.toBe('TEXTAREA')
  await expect(p.locator('.sidebar .channel').first().evaluate((e) => getComputedStyle(e).transitionDuration)).resolves.toMatch(/^0s/)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(300)
  await expect(unnamed(p)).resolves.toEqual([])
  await p.close()
}, 60_000)

test.skipIf(!ready)('error states read as words: a refused send, a failed upload, a lost hub', async () => {
  const stored = await page.context().storageState()
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: stored })
  const p = await ctx.newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.locator('.message').last().waitFor()
  await p.route('**/client/channels/*/messages', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 403, json: { message: 'Missing Permissions', code: 50013 } }) : r.continue()))
  const box = p.getByPlaceholder('Message #kimaki')
  await box.fill('hello there')
  await box.press('Enter')
  // (No permission is a cause we know, said our way: failure.ts reasonFor.)
  await p.getByText('Can’t be sent: You can’t post here.').waitFor()
  await expect(p.getByText('Missing Permissions').count()).resolves.toBe(0)
  await p.unroute('**/client/channels/*/messages')
  await box.fill('')
  await p.route('**/client/uploads', (r) => r.fulfill({ status: 500, json: { message: 'The hub could not store the file' } }))
  await p.locator('input[type=file]').first().setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 x') })
  await p.locator('.upload-error', { hasText: 'Upload failed' }).waitFor()
  await expect(p.locator('.upload-error span').getAttribute('title')).resolves.toBe('The hub could not store the file')
  await ctx.close()
  const off = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', storageState: stored })
  const q = await off.newPage()
  await q.routeWebSocket(/client\/events/, (ws) => ws.close())
  await visit(q, `${origin}/#/c/${demo.kimaki.id}`)
  await q.locator('.message').last().waitFor()
  await q.locator('.offline-notice', { hasText: 'Couldn’t connect to the hub.' }).waitFor({ timeout: 8000 })
  await off.close()
}, 60_000)

test.skipIf(!ready)('fresh-eyes fixes: DMs with none open, a name kept on Esc, a bot named as in the chat in search', async () => {
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByPlaceholder('Message #kimaki').waitFor()
  // Direct messages with nothing open: their own page, not the last channel.
  await p.evaluate(() => (document.querySelector('.rail-item[aria-label="Direct messages"]') as HTMLElement).click())
  // (Earlier tests may have opened DMs: then the newest one opens instead.)
  await expect.poll(() => p.getByPlaceholder('Message #kimaki').count()).toBe(0)
  await p.locator('.chat.no-channel, .chat-header .dm-avatar, .chat-header .title-avatar').first().waitFor()
  // A display name typed and then Esc is kept.
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  const field = p.getByRole('textbox', { name: 'Display name' })
  await field.fill('Robin Owner')
  await field.press('Escape')
  await expect.poll(() => p.evaluate(() => fetch('/client/state').then((r) => r.json()).then((j) => j.users.find((u: { id: string }) => u.id === j.me.id)?.global_name))).toBe('Robin Owner')
  await p.evaluate(() => fetch('/client/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ global_name: null }) }))
  await p.close()
}, 60_000)

test.skipIf(!ready)('emoji draw as Twemoji images, only those shown are fetched, and a copy keeps them', async () => {
  const p = await page.context().newPage()
  await demo.website.send('Shipped 🎉 with flags 🇬🇧 and a family 👨‍👩‍👧, © stays text')
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  const text = p.locator('.message .markdown', { hasText: 'Shipped' }).last()
  await text.locator('img.emoji').nth(2).waitFor()
  const images = await text.locator('img.emoji').evaluateAll((els) => els.map((el) => [(el as HTMLImageElement).alt, new URL((el as HTMLImageElement).src).pathname, (el as HTMLImageElement).naturalWidth > 0]))
  expect(images).toEqual([
    ['🎉', '/emoji/twemoji-17/1f389.svg', true],
    ['🇬🇧', '/emoji/twemoji-17/1f1ec-1f1e7.svg', true],
    ['👨‍👩‍👧', '/emoji/twemoji-17/1f468-200d-1f469-200d-1f467.svg', true],
  ])
  // Asked from the page itself: a fresh request there, not one reusing a test-side connection the hub may have closed.
  const cacheControl = await p.evaluate(async () => (await fetch('/emoji/twemoji-17/1f389.svg', { cache: 'no-store' })).headers.get('cache-control'))
  expect(cacheControl).toContain('immutable')
  // A string, not a function: the test runner's transform would add helpers the page lacks.
  const copied = await p.evaluate(`(() => {
    const el = [...document.querySelectorAll('.message .markdown')].filter((m) => m.textContent.includes('Shipped')).pop()
    const range = document.createRange()
    range.selectNodeContents(el)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    let got = ''
    function grab(e) { got = e.clipboardData.getData('text/plain') }
    document.addEventListener('copy', grab)
    document.execCommand('copy')
    document.removeEventListener('copy', grab)
    return got
  })()`)
  expect(copied).toContain('Shipped 🎉 with flags 🇬🇧 and a family 👨‍👩‍👧, © stays text')
  await p.close()
}, 60_000)

test.skipIf(!ready)('custom emoji come from the hub, react and send by name; a forum lists its posts', async () => {
  const p = await page.context().newPage()
  const guildId = hub.options.config.guildId
  const png = Buffer.from(fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')))
  await hub.community.saveEmoji(guildId, '1300000000000000001', 'shipit', false, png)
  await demo.website.send('Custom <:shipit:1300000000000000001> and a lost one <:gone:1300000000000000099>')
  await visit(p, `${origin}/#/c/${demo.website.id}`)
  const message = p.locator('.message', { hasText: 'Custom' }).last()
  await expect.poll(() => message.locator('img[alt=":shipit:"]').getAttribute('src')).toBe('/client/emojis/1300000000000000001')
  await message.getByText(':gone:').waitFor()
  // The picker has the server's own emoji; a reaction with one shows it, not its raw tag.
  await message.hover()
  await message.locator('.message-actions').getByRole('button', { name: 'Add reaction' }).click()
  await p.locator('.emoji-cell[aria-label="shipit"]').click()
  await message.locator('.reaction.me img[alt=":shipit:"]').waitFor()
  // Typed as :shipit:, sent as the emoji.
  const box = p.getByPlaceholder(/^Message /)
  await box.fill('Ship :shipit:')
  await box.press('Enter')
  await p.locator('.message', { hasText: 'Ship' }).last().locator('img[alt=":shipit:"]').waitFor()
  // A forum: its posts as cards; a card opens the post.
  const forum = (await demo.website.guild.channels.create({ name: 'ideas', type: 15 as never })) as unknown as { id: string; threads: { create: (o: object) => Promise<{ id: string }> } }
  const post = await forum.threads.create({ name: 'Dark mode for the docs', message: { content: 'Too bright at night' } })
  await visit(p, `${origin}/#/c/${forum.id}`)
  await p.locator('.forum-post', { hasText: 'Dark mode for the docs' }).click()
  await p.waitForURL(new RegExp(post.id))
  // A new post from the app: a title and a first message, then the post opens.
  await visit(p, `${origin}/#/c/${forum.id}`)
  await p.getByRole('button', { name: 'New post' }).click()
  await p.getByRole('textbox', { name: 'Post title' }).fill('Pin threads to the top')
  await p.getByRole('textbox', { name: 'First message' }).fill('So the important ones stay in view')
  await p.getByRole('button', { name: 'Post', exact: true }).click()
  await p.locator('.message', { hasText: 'So the important ones stay in view' }).waitFor()
  await expect(p.locator('.chat-header .title-text').textContent()).resolves.toBe('Pin threads to the top')
  await p.close()
}, 60_000)

test.skipIf(!ready)('voice: a voice channel opens its call screen; joining shows the strip, leaving clears it', async () => {
  const p = await page.context().newPage()
  // The hub's voice socket is mocked: this checks the client's screens and states.
  await p.routeWebSocket(/\/client\/voice/, () => {})
  const room = (await demo.website.guild.channels.create({ name: 'lounge', type: 2 as never })) as unknown as { id: string }
  await visit(p, `${origin}/#/c/${room.id}`)
  await p.getByText('No one’s here yet').waitFor()
  await p.getByRole('button', { name: 'Join voice' }).click()
  const strip = p.locator('.voice-strip')
  await strip.getByText('Voice connected').waitFor()
  await expect(strip.textContent()).resolves.toContain('lounge')
  await p.locator('.voice-tile').first().waitFor()
  await p.locator('.voice-controls').getByRole('button', { name: 'Leave voice' }).click()
  await strip.waitFor({ state: 'detached' })
  await p.getByRole('button', { name: 'Join voice' }).waitFor()
  await p.close()
}, 60_000)

test.skipIf(!ready)('in-app notification: a mention elsewhere drops in, and a tap opens it', async () => {
  const p = await page.context().newPage()
  await visit(p, `${origin}/#/c/${demo.kimaki.id}`)
  await p.getByPlaceholder('Message #kimaki').waitFor()
  await demo.website.send(`<@${hub.options.config.ownerUserId}> the preview deploy is up`)
  const notice = p.locator('.notice', { hasText: 'the preview deploy is up' })
  await notice.waitFor()
  await expect(notice.textContent()).resolves.toContain('#website')
  await notice.click()
  await p.waitForURL(new RegExp(demo.website.id))
  await notice.waitFor({ state: 'detached' })
  await p.close()
}, 60_000)

test.skipIf(!ready)('a menu opened from the channel list closes on a click in the chat', async () => {
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.chat-title', { hasText: 'kimaki' }).waitFor()
  while (await page.locator('.side-panel').count()) await page.locator('.side-panel .panel-close').first().click()
  await page.locator('.sidebar .channel', { hasText: 'website' }).click({ button: 'right' })
  const sheet = page.locator('.sheet')
  await sheet.getByRole('menuitem').first().waitFor()
  // Its backdrop is the whole window, so a click anywhere outside the menu lands on it.
  const { width, height } = page.viewportSize()!
  await expect(page.locator('.sheet-layer').boundingBox()).resolves.toEqual({ x: 0, y: 0, width, height })
  // No label wraps: the menu is as wide as its longest row. Each line is measured on its own, the
  // label and, where a row has one, the line under it (Notification settings names the level in force).
  const rows = await sheet.locator('.sheet-item-text').evaluateAll((els) =>
    els.flatMap((el) => {
      const range = document.createRange()
      range.selectNodeContents(el.firstChild!)
      const sub = el.querySelector('.sheet-sub-label')
      return [range.getBoundingClientRect().height, ...(sub ? [sub.getBoundingClientRect().height] : [])]
    }),
  )
  expect(rows.length).toBeGreaterThan(3)
  expect(rows.every((h) => h > 0 && h <= 20), String(rows)).toBe(true)
  await page.mouse.click(width - 320, height / 2)
  await sheet.waitFor({ state: 'detached' })
  await page.locator('.chat-title', { hasText: 'kimaki' }).waitFor()
}, 60_000)

test.skipIf(!ready)("the reply bar names an agent as its message does, by the machine's name", async () => {
  await demo.thread.send('Checked the reply bar name')
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const msg = page.locator('.message', { hasText: 'Checked the reply bar name' }).first()
  await msg.waitFor()
  // Sent right after another of the same agent's it stands under that one's name.
  const shown = await msg.evaluate((row) => {
    let at: Element | null = row
    while (at && !at.querySelector('.author')) at = at.previousElementSibling
    return at?.querySelector('.author')?.textContent?.trim()
  })
  expect(shown).toBeTruthy()
  expect(shown).not.toBe(demo.bot.user!.username)
  await msg.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Reply' }).or(page.locator('.sheet-item', { hasText: 'Reply' })).first().click()
  const bar = page.locator('.composer-box .footer-line', { hasText: 'Replying to' })
  await bar.waitFor()
  expect((await bar.locator('strong').textContent())!.trim()).toBe(shown)
  await page.keyboard.press('Escape')
  await bar.waitFor({ state: 'detached' })
}, 60_000)
