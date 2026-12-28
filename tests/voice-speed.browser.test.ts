// The voice's speed in the built app (VOCORUM_VOICE_SPEED=1 for the voice room): the talk's call screen has one speed button showing
// his speed. A press is the next speed and opens nothing; it is kept by the hub for his next call;
// holding it shows the faster speed and tells the hub, and letting go brings it back at once. Without the hub's
// word the button is not there. A voice room with a bot in it has the same button in its row.
// Needs a web build (VOCORUM_TEST_WEB_DIR, else web/dist) and a Playwright Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, startTestHub, talkBotHears, visit, waitFor } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_TEST_WEB_DIR'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
const before = process.env['VOCORUM_VOICE_SPEED']

beforeAll(async () => {
  if (!ready) return
  process.env['VOCORUM_VOICE_SPEED'] = '1'
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: { ...t.config, localAccess: 'open' as const }, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  await hub.store.addBot('talk')
  await hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  await hub.reload()
  talkBotHears(hub)
  hub.voice.speed.offered()
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  origin = `http://localhost:${hub.port}`
}, 90_000)
afterAll(async () => {
  if (before === undefined) delete process.env['VOCORUM_VOICE_SPEED']
  else process.env['VOCORUM_VOICE_SPEED'] = before
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test.skipIf(!ready)('one button: each press is the next speed and is kept, hold for faster and back at once', async () => {
  const context = await browser.newContext({ permissions: ['microphone'], serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  // The hub's words come `slow` ms late, as over a phone's line.
  await page.addInitScript(() => {
    const own = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!
    Object.defineProperty(WebSocket.prototype, 'onmessage', { ...own, set(fn: (e: MessageEvent) => void) {
      own.set!.call(this, (e: MessageEvent) => { const late = (window as unknown as { slow?: number }).slow; if (late) setTimeout(() => fn.call(this, e), late); else fn.call(this, e) })
    } })
  })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium-speed'))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message').last().waitFor()
  await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
  const face = page.getByRole('group', { name: `${demo.thread.name} call` }).locator('.call-bubble-face')
  await face.waitFor()
  await waitFor(() => (hub.voice.talkOwner(demo.thread.id) ? true : undefined))
  await face.click()
  await face.click()
  const screen = page.getByRole('dialog', { name: `Talking to ${demo.thread.name}` })
  const speed = screen.locator('.call-speed')
  await speed.waitFor()
  expect(await speed.innerText()).toBe('1×')
  const others = () => screen.locator('.talk-screen-controls > *').evaluateAll((all) => all.map((el) => { const { x, width, height } = el.getBoundingClientRect(); return [x, width, height] }))
  const row = await others()
  for (const next of ['1.25×', '1.5×', '1.75×', '2×', '1×', '1.25×']) {
    await speed.click()
    expect(await speed.innerText()).toBe(next)
    expect(await others()).toEqual(row)
  }
  expect(await page.locator('.sheet').count()).toBe(0)
  const me = hub.options.config.ownerUserId
  await expect.poll(async () => Number((await hub.store.db.execute({ sql: 'SELECT rate FROM voice_speed WHERE user_id = ?', args: [me] })).rows[0]?.['rate'])).toBe(1.25)

  // A tap of any usual length is the next speed and never a hold, by mouse and by finger, also
  // when the page is busy as it is let go. The input's own times are given, so this machine's load is not in them.
  const box = (await speed.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.evaluate(() => {
    const w = window as unknown as { holds: number }
    w.holds = 0
    // How long each press was for the page itself: a busy machine brings the end of a tap late.
    let from = 0
    window.addEventListener('pointerdown', () => { from = performance.now() }, true)
    window.addEventListener('pointerup', () => { Object.assign(window, { pressed: performance.now() - from }) }, true)
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) { if (typeof data === 'string' && data.includes('"on":true')) w.holds++; return send.call(this, data) }
  })
  const press = async (kind: 'mouse' | 'touch', ms: number, busy = 0) => {
    const t0 = Date.now() / 1000
    const at = (type: string, timestamp: number) => kind === 'mouse'
      ? cdp.send('Input.dispatchMouseEvent', { type: type as 'mousePressed', x, y, button: 'left', clickCount: 1, timestamp })
      : cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: type === 'touchStart' ? [{ x, y }] : [], timestamp })
    if (busy) await page.evaluate((stall) => window.addEventListener('pointerdown', () => setTimeout(() => { const end = performance.now() + stall; while (performance.now() < end); }, 20), { once: true }), busy)
    const down = at(kind === 'mouse' ? 'mousePressed' : 'touchStart', t0)
    await new Promise((r) => setTimeout(r, ms))
    await Promise.all([down, at(kind === 'mouse' ? 'mouseReleased' : 'touchEnd', t0 + ms / 1000)])
  }
  const after: Record<string, string> = { '1×': '1.25×', '1.25×': '1.5×', '1.5×': '1.75×', '1.75×': '2×', '2×': '1×' }
  for (const kind of ['mouse', 'touch'] as const) for (const ms of [80, 100, 120, 140, 160, 180]) for (const busy of ms === 120 ? [0, 400] : [0]) {
    const was = await speed.innerText()
    await press(kind, ms, busy)
    await expect.poll(() => speed.innerText()).toBe(after[was])
    const { holds, pressed } = await page.evaluate(() => { const w = window as unknown as { holds: number; pressed: number }; return { holds: w.holds, pressed: w.pressed } })
    if (pressed < 200) expect(holds, `${kind} ${ms} ms`).toBe(0)
    await page.evaluate(() => { (window as unknown as { holds: number }).holds = 0 })
  }

  while ((await speed.innerText()) !== '1.25×') await speed.click()

  // A little longer is a hold, not a press.
  for (const kind of ['mouse', 'touch'] as const) {
    // On a busy machine the page may see a press of 260 ms as one of under 200: that was a tap, and it is pressed again.
    await expect.poll(async () => {
      while ((await speed.innerText()) !== '1.25×') await speed.click()
      await press(kind, 260)
      await page.waitForTimeout(100)
      const { holds, pressed } = await page.evaluate(() => { const w = window as unknown as { holds: number; pressed: number }; return { holds: w.holds, pressed: w.pressed } })
      return pressed < 200 ? 'a tap' : holds
    }).toBe(1)
    await expect.poll(() => speed.innerText()).toBe('1.25×')
    await page.evaluate(() => { (window as unknown as { holds: number }).holds = 0 })
  }

  // Held: the button shows it from the first moment, then the faster speed shows and the hub has the hold;
  // let go, and it is back.
  await page.mouse.move(x, y)
  await page.evaluate(() => window.addEventListener('pointerdown', () => { const b = document.querySelector('[role=dialog] .call-speed')!; const look = () => { if (b.classList.contains('holding')) Object.assign(window, { shown: b.textContent }); else requestAnimationFrame(look) }; look() }, { once: true, capture: true }))
  await page.mouse.down()
  await expect.poll(() => speed.innerText()).toBe('1.88×')
  expect(await speed.getAttribute('class')).toContain('holding')
  // Filled before the hold began: its number was still his own speed.
  expect(await page.evaluate(() => (window as unknown as { shown: string }).shown)).toBe('1.25×')
  if (process.env['SPEED_SHOTS']) await page.screenshot({ path: path.join(process.env['SPEED_SHOTS'], 'talk-speed-held.png') })
  await page.mouse.up()
  await expect.poll(() => speed.innerText()).toBe('1.25×')

  // Let go before the hub's word that he holds has come: that word is old then, and the button does not go back to faster.
  await page.evaluate(() => {
    Object.assign(window, { slow: 400, said: [] })
    const b = document.querySelector('[role=dialog] .call-speed')!
    new MutationObserver(() => (window as unknown as { said: string[] }).said.push(b.textContent!)).observe(b, { subtree: true, childList: true, characterData: true })
  })
  await page.mouse.down()
  await expect.poll(() => speed.innerText()).toBe('1.88×')
  await page.mouse.up()
  await page.waitForTimeout(1000)
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(['1.88×', '1.25×'])

  // Pressed twice before the hub has answered: its word on the first press does not bring that speed back.
  await page.evaluate(() => { (window as unknown as { said: string[] }).said.length = 0 })
  await speed.click()
  await speed.click()
  await page.waitForTimeout(1000)
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(['1.5×', '1.75×'])

  // With Hold above and Stop beside it the row stays one line within the screen.
  await expect.poll(() => (hub.voice.openWords(demo.thread.id, 'Move the opening hours up, and then I think we', { talk: true }), screen.getByRole('button', { name: 'Hold', exact: true }).count())).toBe(1)
  for (const [name, width, height] of [['small phone', 320, 568], ['iphone', 375, 812], ['ipad', 834, 1194], ['computer', 1280, 800]] as const) {
    await page.setViewportSize({ width, height })
    const boxes = await screen.locator('.talk-screen-controls > button').evaluateAll((all) => all.map((el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height } }))
    expect(boxes, name).toHaveLength(4)
    expect(new Set(boxes.map((b) => Math.round(b.y))).size, name).toBe(1)
    expect(boxes.slice(0, 3).map((b) => [Math.round(b.width), Math.round(b.height)]), name).toEqual([[56, 56], [56, 56], [56, 56]])
    expect(boxes[0]!.x, name).toBeGreaterThanOrEqual(8)
    expect(boxes[3]!.x + boxes[3]!.width, name).toBeLessThanOrEqual(width - 8)
    if (process.env['SPEED_SHOTS']) await page.screenshot({ path: path.join(process.env['SPEED_SHOTS'], `talk-${name}.png`) })
  }
  await context.close()
}, 60_000)

test.skipIf(!ready)('in a voice room the button comes once an agent\'s bot is there: round, in the row, and the row fits a phone', async () => {
  const agent = await hub.store.addBot('desk-pc')
  await hub.store.setBotUser('desk-pc', 'Helper', generateSnowflake)
  await hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], rest: { api: `${hub.localUrl}/api`, version: '10' } })
  const told: Array<{ rate: number }> = []
  bot.on('raw', (p: { t?: string; d?: { rate: number } }) => { if (p.t === 'VOICE_LISTENER_SPEED') told.push(p.d!) })
  const online = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${agent.clientId}:${agent.secret}`)
  await online
  const guild = bot.guilds.cache.first()!
  const room = await guild.channels.create({ name: 'Lounge', type: ChannelType.GuildVoice })
  const context = await browser.newContext({ permissions: ['microphone'], serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing('chromium-room'))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  await visit(page, `${origin}/#/c/${room.id}`)
  await page.getByRole('button', { name: 'Join voice' }).click()
  await page.getByRole('button', { name: 'Deafen' }).waitFor()
  const speed = page.locator('.voice-controls .call-speed')
  await page.waitForTimeout(2500)
  expect(await speed.count()).toBe(0)
  guild.shard.send({ op: 4, d: { guild_id: guild.id, channel_id: room.id, self_mute: false, self_deaf: false } })
  await speed.waitFor()
  const was = await speed.innerText()
  await speed.tap()
  await expect.poll(() => told.at(-1)?.rate).not.toBe(Number(was.slice(0, -1)))
  for (const [name, width, height] of [['iphone', 375, 812], ['ipad', 834, 1194], ['computer', 1280, 800]] as const) {
    await page.setViewportSize({ width, height })
    // The layout moves over to its new width.
    await expect.poll(async () => { const b = (await page.locator('.voice-controls').boundingBox())!; return b.x >= 0 && b.x + b.width <= width }).toBe(true)
    await page.waitForTimeout(400)
    const boxes = await page.locator('.voice-controls > button:visible').evaluateAll((all) => all.map((el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height, round: getComputedStyle(el).borderRadius } }))
    expect(boxes, name).toHaveLength(5)
    expect(new Set(boxes.map((b) => Math.round(b.y))).size, name).toBe(1)
    expect(boxes[2], name).toMatchObject({ round: '50%', width: boxes[1]!.width, height: boxes[1]!.height })
    expect(boxes[0]!.x, name).toBeGreaterThanOrEqual(0)
    expect(boxes[4]!.x + boxes[4]!.width, name).toBeLessThanOrEqual(width)
    if (process.env['SPEED_SHOTS']) await page.screenshot({ path: path.join(process.env['SPEED_SHOTS'], `room-${name}.png`) })
  }
  // It leaves: people alone have no button.
  await page.setViewportSize({ width: 375, height: 812 })
  guild.shard.send({ op: 4, d: { guild_id: guild.id, channel_id: null, self_mute: false, self_deaf: false } })
  await speed.waitFor({ state: 'detached' })
  expect(await page.locator('.voice-controls > button:visible').count()).toBe(4)
  guild.shard.send({ op: 4, d: { guild_id: guild.id, channel_id: room.id, self_mute: false, self_deaf: false } })
  await speed.waitFor()
  await bot.destroy()
  await context.close()
}, 60_000)
