// The voice's speed in the built app (VOCORUM_VOICE_SPEED=1): the talk's call screen has one speed button showing
// his speed. A press opens the choices (1.5× marked as the usual pace, and what holding gives); a pick
// is kept by the hub for his next call; holding it shows the faster speed and tells the hub, and
// letting go brings it back at once. Without the hub's word the button is not there.
// Needs a web build (VOCORUM_TEST_WEB_DIR, else web/dist) and a Playwright Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, startTestHub, visit, waitFor } from './helpers.ts'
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

test.skipIf(!ready)('one button: press for the choices, a pick is kept, hold for faster and back at once', async () => {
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
  const speed = screen.locator('.voice-speed')
  await speed.waitFor()
  expect(await speed.innerText()).toBe('1.5×')

  await speed.click()
  const menu = page.locator('.sheet')
  await menu.getByText('Usual pace').waitFor()
  expect(await menu.innerText()).toContain('While you hold: 2×')
  if (process.env['SPEED_SHOTS']) await page.screenshot({ path: path.join(process.env['SPEED_SHOTS'], 'talk-speed-menu.png') })
  await menu.getByText('1.25×', { exact: true }).click()
  await expect.poll(() => speed.innerText()).toBe('1.25×')
  const me = hub.options.config.ownerUserId
  await expect.poll(async () => Number((await hub.store.db.execute({ sql: 'SELECT rate FROM voice_speed WHERE user_id = ?', args: [me] })).rows[0]?.['rate'])).toBe(1.25)

  // A tap of any usual length opens the choices and never makes it faster, by mouse and by finger, also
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
  for (const kind of ['mouse', 'touch'] as const) for (const ms of [80, 100, 120, 140, 160, 180]) for (const busy of ms === 120 ? [0, 400] : [0]) {
    await press(kind, ms, busy)
    await menu.getByText('Usual pace').waitFor()
    expect(await speed.innerText()).toBe('1.25×')
    const { holds, pressed } = await page.evaluate(() => { const w = window as unknown as { holds: number; pressed: number }; return { holds: w.holds, pressed: w.pressed } })
    if (pressed < 200) expect(holds, `${kind} ${ms} ms`).toBe(0)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await page.evaluate(() => { (window as unknown as { holds: number }).holds = 0 })
  }

  // A little longer is a hold, and opens nothing.
  for (const kind of ['mouse', 'touch'] as const) {
    await press(kind, 260)
    await expect.poll(() => page.evaluate(() => (window as unknown as { holds: number }).holds)).toBe(1)
    await expect.poll(() => speed.innerText()).toBe('1.25×')
    expect(await page.locator('.sheet').count()).toBe(0)
    await page.evaluate(() => { (window as unknown as { holds: number }).holds = 0 })
  }

  // Held: the button shows it from the first moment, then the faster speed shows and the hub has the hold;
  // let go, and it is back.
  await page.mouse.move(x, y)
  await page.evaluate(() => window.addEventListener('pointerdown', () => { const b = document.querySelector('[role=dialog] .voice-speed')!; const look = () => { if (b.classList.contains('holding')) Object.assign(window, { shown: b.textContent }); else requestAnimationFrame(look) }; look() }, { once: true, capture: true }))
  await page.mouse.down()
  await expect.poll(() => speed.innerText()).toBe('1.88×')
  expect(await speed.getAttribute('class')).toContain('holding')
  // Filled before the hold began: its number was still his own speed.
  expect(await page.evaluate(() => (window as unknown as { shown: string }).shown)).toBe('1.25×')
  if (process.env['SPEED_SHOTS']) await page.screenshot({ path: path.join(process.env['SPEED_SHOTS'], 'talk-speed-held.png') })
  await page.mouse.up()
  await expect.poll(() => speed.innerText()).toBe('1.25×')
  // A hold is not a press: no menu opened.
  expect(await page.locator('.sheet').count()).toBe(0)

  // Let go before the hub's word that he holds has come: that word is old then, and the button does not go back to faster.
  await page.evaluate(() => {
    Object.assign(window, { slow: 400, said: [] })
    const b = document.querySelector('[role=dialog] .voice-speed')!
    new MutationObserver(() => (window as unknown as { said: string[] }).said.push(b.textContent!)).observe(b, { subtree: true, childList: true, characterData: true })
  })
  await page.mouse.down()
  await expect.poll(() => speed.innerText()).toBe('1.88×')
  await page.mouse.up()
  await page.waitForTimeout(1000)
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(['1.88×', '1.25×'])
  await context.close()
}, 60_000)
