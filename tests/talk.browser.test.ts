// Talk to a thread in the built PWA: with a Talk bot on the hub, a thread's header has a headphones
// button. It opens the thread's talk room (the hub's /client/voice?…&talk=1) with the microphone,
// floats the call as a circle (as an assistant's voice room does) on a phone and a desktop, puts it on the lock screen
// (Media Session) and keeps the screen on (Wake Lock). A tap fans out mute (held: talk while held),
// the speaker, the thread and Stop; a second tap opens the call screen; it is dragged to a side and
// stays there. Stop closes the room.
// A channel has no button, nor does a hub without a Talk bot. The microphone is Chromium's fake device.
// Then what can go wrong with it (batch470): a hold past the fan's fold or let go elsewhere, a call
// screen closed under a hold, the screen as a layer (focus, Back, the app behind), what a screen
// reader hears, a talk the hub or another device ends, a drag the browser takes back, the lock
// screen's pause, and captions of an earlier talk.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).
//
// TALK_SHOTS a folder for stills: <view>-<stage>.png (off, bubble, fanned, screen)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, pairedDevice, startTestHub, talkBotHears, visit, waitFor } from './helpers.ts'
import { signedContext, webkitRun } from './fold-kit.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'
import { allOfIt } from './thread-menu.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['TALK_SHOTS']
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let safari: Browser | undefined
let origin: string
let talkBot: { clientId: string; secret: string }

beforeAll(async () => {
  if (!ready) return
  if (shots) fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  // Open on this machine: Chromium sends no extra headers with the audio worklet's script, which
  // Tailscale Serve would otherwise carry the login on.
  hub = new Hub({ paths: t.paths, config: { ...t.config, localAccess: 'open' as const }, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  talkBot = await hub.store.addBot('talk')
  await hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  await hub.reload()
  talkBotHears(hub)
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  origin = `http://localhost:${hub.port}`
}, 90_000)
afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await safari?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function open(view: 'phone' | 'desktop') {
  const phone = view === 'phone'
  const context = await browser.newContext({ permissions: ['microphone'], serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: phone ? { width: 402, height: 874 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 3 : 1, ...(phone && { isMobile: true, hasTouch: true }) })
  // Wake locks the page asked for and let go of.
  await context.addInitScript(() => {
    const w = window as unknown as { locks: number; released: number }
    w.locks = 0
    w.released = 0
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => { w.locks++; return { release: async () => { w.released++ } } } } })
    // The lock screen's buttons, to press as the system would.
    const handlers: Record<string, MediaSessionActionHandler | null> = {}
    ;(window as unknown as { media: typeof handlers }).media = handlers
    const set = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession)
    navigator.mediaSession.setActionHandler = (action, handler) => { handlers[action] = handler; set(action, handler) }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing(`chromium-${Math.random()}`))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  return { context, page }
}

// The same in WebKit, which has no passkey to pair with here and no sound (its page crashes on the call's audio
// where there is no sound card): the session of a device already paired, and silence. What is seen is the engine's own.
async function openWebkit(view: 'phone' | 'desktop') {
  safari ??= (await webkit.launch({ executablePath: webkitRun })) as unknown as Browser
  const phone = view === 'phone'
  const context = await safari.newContext({ serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: phone ? { width: 402, height: 874 } : { width: 1440, height: 900 }, hasTouch: phone, isMobile: phone })
  await signedContext(context, (await pairedDevice(hub, `webkit-${view}`)).cookie!, origin, LOGIN, 'webkit')
  await context.addInitScript(() => {
    const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 }, port: { onmessage: null, postMessage() {}, close() {} }, fftSize: 2048, frequencyBinCount: 1024, getFloatTimeDomainData() {}, getByteTimeDomainData() {}, getByteFrequencyData() {} })
    class Silent extends EventTarget {
      state = 'running'
      currentTime = 0
      sampleRate = 48000
      destination = node()
      audioWorklet = { addModule: async () => {} }
      createGain = node
      createAnalyser = node
      createMediaStreamSource = node
      createMediaStreamDestination = () => ({ ...node(), stream: new MediaStream() })
      resume = async () => {}
      close = async () => {}
    }
    Object.assign(window, { AudioContext: Silent, AudioWorkletNode: class { constructor() { return node() } } })
    HTMLMediaElement.prototype.play = async () => {}
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, writable: true, value: null })
    const track = Object.assign(new EventTarget(), { kind: 'audio', readyState: 'live', enabled: true, stop() {}, getSettings: () => ({}) })
    const getUserMedia = async () => ({ getTracks: () => [track], getAudioTracks: () => [track] })
    const devices = navigator.mediaDevices ?? new EventTarget()
    Object.assign(devices, { getUserMedia, enumerateDevices: async () => [] })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  return { context, page }
}

const me = async () => hub.options.config.ownerUserId
const stored = (page: import('playwright-core').Page) => page.evaluate(() => localStorage.getItem('voice:mute'))

// Talk to the demo thread from its header: the circle, once the hub has the room.
async function talkTo(page: import('playwright-core').Page) {
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message').last().waitFor()
  await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
  const bubble = page.getByRole('group', { name: `${demo.thread.name} call` })
  const face = bubble.locator('.call-bubble-face')
  await face.waitFor()
  await waitFor(() => (hub.voice.talkOwner(demo.thread.id) ? true : undefined))
  return { bubble, face, actions: bubble.locator('.call-bubble-actions button') }
}

for (const view of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${view}: a thread is talked to from its header; Stop closes the room`, async () => {
    const { context, page } = await open(view)
    // A channel has no Talk.
    await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
    await page.locator('.message').last().waitFor()
    expect(await page.locator('.chat-header .talk-button').count()).toBe(0)
    await visit(page, `${origin}/#/c/${demo.thread.id}`)
    await page.locator('.message').last().waitFor()
    const talk = page.getByRole('button', { name: `Talk to ${demo.thread.name}` })
    await talk.waitFor()
    if (shots) await page.screenshot({ path: path.join(shots, `${view}-off.png`) })
    await talk.click()
    // The talk floats as a circle, on a phone and a desktop.
    const bubble = page.getByRole('group', { name: `${demo.thread.name} call` })
    const face = bubble.locator('.call-bubble-face')
    await face.waitFor()
    // One name, on and off: pressed says which.
    expect(await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).getAttribute('aria-pressed')).toBe('true')
    // The hub has his talk room (a thread opens only as one: talk=1).
    const userId = await me()
    await waitFor(() => (hub.voice.talkOwner(demo.thread.id) === userId ? true : undefined))
    // On the lock screen with a Stop, and the screen kept on.
    expect(await page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe(demo.thread.name)
    expect(await page.evaluate(() => (window as unknown as { locks: number }).locks)).toBeGreaterThanOrEqual(1)
    // No voice strip or call pill: the circle is the call.
    expect(await page.locator('.voice-strip').count()).toBe(0)
    await page.waitForTimeout(400)
    if (shots) await page.screenshot({ path: path.join(shots, `${view}-bubble.png`) })
    // A tap fans out mute, the speaker, the thread and Stop.
    await face.click()
    const actions = bubble.locator('.call-bubble-actions button')
    await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
    expect(await actions.evaluateAll((b) => b.map((x) => x.getAttribute('aria-label')))).toEqual(['Mute', 'Turn the speaker off', `Open ${demo.thread.name}`, 'Stop talking'])
    await page.waitForTimeout(400)
    if (shots) await page.screenshot({ path: path.join(shots, `${view}-fanned.png`) })
    // Muted, the mic is held to talk: on while held, off again when let go.
    await actions.nth(0).click()
    await expect.poll(() => actions.nth(0).getAttribute('aria-label')).toBe('Unmute (hold to talk)')
    const box = (await actions.nth(0).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await expect.poll(() => actions.nth(0).getAttribute('aria-label')).toBe('Mute')
    await page.mouse.up()
    await expect.poll(() => actions.nth(0).getAttribute('aria-label')).toBe('Unmute (hold to talk)')
    // A second tap opens the call screen: the figure, what it says it is doing, and the red handset at the end of its row, as in a call.
    // (Left idle for three seconds, the buttons fold; a tap then fans them out again.)
    if ((await bubble.getAttribute('data-open')) !== 'true') await face.click()
    await face.click()
    const screen = page.getByRole('dialog', { name: `Talking to ${demo.thread.name}` })
    await screen.waitFor()
    expect(await bubble.count()).toBe(0)
    expect(await screen.locator('.talk-stage').getAttribute('data-phase')).toBe('muted')
    expect(await screen.locator('.talk-stage-state b').textContent()).toBe('Muted')
    expect(await screen.locator('.voice-figure canvas').count()).toBe(1)
    await page.waitForTimeout(300)
    if (shots) await page.screenshot({ path: path.join(shots, `${view}-screen.png`) })
    // Minimised, it is the circle again; dragged to the other side, it stays there, and this device keeps the side.
    await screen.getByRole('button', { name: 'Minimise' }).click()
    await face.waitFor()
    await page.waitForTimeout(500)
    const at = (await face.boundingBox())!
    const width = page.viewportSize()!.width
    expect(at.x + at.width / 2).toBeGreaterThan(width / 2)
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(at.x + at.width / 2 - (i * (width - 80)) / 10, at.y + at.height / 2 + i * 4)
    await page.mouse.up()
    await expect.poll(() => bubble.getAttribute('data-side')).toBe('left')
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem('voice:bubble')))!).side).toBe('left')
    // Stop from the call screen ends the talk.
    await face.click()
    await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
    await face.click()
    await screen.getByRole('button', { name: 'Stop talking' }).click()
    await expect.poll(() => page.locator('.call-bubble, .talk-screen').count()).toBe(0)
    await waitFor(() => (hub.voice.talkOwner(demo.thread.id) === undefined ? true : undefined))
    expect(await page.evaluate(() => navigator.mediaSession.metadata)).toBeNull()
    expect(await page.evaluate(() => (window as unknown as { released: number }).released)).toBeGreaterThanOrEqual(1)
    await context.close()
  }, 90_000)
}

// He pauses and goes on: his row in the chat grows. It never goes and comes back, nor stands there twice.
for (const view of ['phone', 'desktop'] as const) test.skipIf(!ready)(`${view}: a spoken turn he goes on with grows in its place`, async () => {
  const { context, page } = await open(view)
  await talkTo(page)
  const say = async (content: string, joins?: string) => {
    const res = await fetch(`${hub.localUrl}/hub/talk/messages`, { method: 'POST', headers: { authorization: `Bot ${talkBot.clientId}:${talkBot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: demo.thread.id, user_id: hub.options.config.ownerUserId, content, joins }) })
    expect(res.status).toBe(200)
    return ((await res.json()) as { id: string }).id
  }
  // The agent does not answer the first half: then it would stay.
  const answers = demo.bot.listeners('messageCreate')
  demo.bot.removeAllListeners('messageCreate')
  const words = `Move the ${view} lamps`
  const half = await say(words)
  const row = page.locator('.message.you', { hasText: words })
  await row.waitFor()
  await page.evaluate((words) => {
    const seen: string[] = []
    Object.assign(window, { seen })
    const look = () => {
      const now = [...document.querySelectorAll('.message')].filter((m) => m.textContent!.includes(words) && m.querySelector('[aria-label="Said aloud"]')).map((m) => (m.textContent!.includes('second page') ? 'whole' : 'half')).join('+') || 'none'
      if (seen.at(-1) !== now) seen.push(now)
      requestAnimationFrame(look)
    }
    look()
  }, words)
  await say('to the second page.', half)
  await page.locator('.message', { hasText: `${words} to the second page.` }).waitFor()
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['half', 'whole'])
  expect(await row.getByRole('img', { name: 'Said aloud' }).count()).toBe(1)
  if (shots) await page.screenshot({ path: path.join(shots, `${view}-grown.png`) })
  for (const f of answers) demo.bot.on('messageCreate', f as never)
  await context.close()
})

// His turn as the Talk bot posts it (the hub's talk route), and the agent's answer: the turn carries
// the talk mark in the chat, and the call screen captions both, the answer in its words only.
test.skipIf(!ready)('his spoken turn is marked, and the call screen captions it and the answer', async () => {
  const { context, page } = await open('phone')
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message').last().waitFor()
  await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
  const face = page.locator('.call-bubble-face')
  await face.waitFor()
  await waitFor(() => (hub.voice.talkOwner(demo.thread.id) ? true : undefined))
  const res = await fetch(`${hub.localUrl}/hub/talk/messages`, { method: 'POST', headers: { authorization: `Bot ${talkBot.clientId}:${talkBot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: demo.thread.id, user_id: hub.options.config.ownerUserId, content: 'What is left before the release?', nonce: 'turn-1' }) })
  expect(res.status).toBe(200)
  const turn = page.locator('.message', { hasText: 'What is left before the release?', hasNotText: 'Got it' }).last()
  await turn.waitFor()
  expect(await turn.getByRole('img', { name: 'Said aloud' }).count()).toBe(1)
  // A second turn straight after keeps its mark too (a talk turn is never folded into the one before).
  const again = await fetch(`${hub.localUrl}/hub/talk/messages`, { method: 'POST', headers: { authorization: `Bot ${talkBot.clientId}:${talkBot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: demo.thread.id, user_id: hub.options.config.ownerUserId, content: 'And who signs it off?', nonce: 'turn-2' }) })
  expect(again.status).toBe(200)
  // Not the agent's "Got it", which repeats it and may be there first.
  const second = page.locator('.message', { hasText: 'And who signs it off?', hasNotText: 'Got it' }).last()
  await second.waitFor()
  expect.soft(await second.getByRole('img', { name: 'Said aloud' }).count(), 'second turn marked').toBe(1)
  // The demo agent's quick acknowledgements of both turns are in before its real answer.
  await page.locator('.message', { hasText: 'Got it: What is left before the release?' }).last().waitFor()
  await page.locator('.message', { hasText: 'Got it: And who signs it off?' }).last().waitFor()
  // A typed message has no mark.
  expect(await page.locator('.message', { hasText: 'Fix the footer that goes missing' }).getByRole('img', { name: 'Said aloud' }).count()).toBe(0)
  await face.click()
  await face.click()
  const screen = page.locator('.talk-screen')
  await screen.waitFor()
  expect(await screen.locator('.figure-words').textContent()).toContain('And who signs it off?')
  // The captions are read in place (not inert), and the state line is not announced at every change.
  expect.soft(await screen.locator('.figure-words').getAttribute('inert'), 'captions inert').toBeNull()
  expect.soft(await screen.locator('.talk-stage-state').getAttribute('role'), 'state line live').toBeNull()
  if (shots) await page.screenshot({ path: path.join(shots, 'phone-thinking.png') })
  await demo.thread.send('-# ┣ shell _Read the release notes_')
  await demo.thread.send('Two things are left. The notes need a last read, and the iPad build has to pass its check.\n```sh\npnpm release\n```\nThen it can go out.')
  await demo.thread.send('-# *main ⋅ 14s ⋅ 4% ⋅ claude-opus-5-5 ⋅ build*')
  await screen.locator('.talk-said', { hasText: 'iPad build' }).waitFor()
  expect(await screen.locator('.talk-said').last().textContent()).toMatch(/(^|\n)Two things are left. The notes need a last read, and the iPad build has to pass its check.\nCode omitted.\nThen it can go out.$/)
  if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, 'phone-captions.png') }) }
  await screen.getByRole('button', { name: 'Stop talking' }).click()
  await waitFor(() => (hub.voice.talkOwner(demo.thread.id) === undefined ? true : undefined))
  // The next talk starts with no captions: the last talk's turn is not heard again.
  const next = await talkTo(page)
  await next.face.click()
  await expect.poll(() => next.bubble.getAttribute('data-open')).toBe('true')
  await next.face.click()
  await screen.waitFor()
  expect(await screen.locator('.figure-words').count()).toBe(0)
  await screen.getByRole('button', { name: 'Stop talking' }).click()
  await context.close()
}, 90_000)

test.skipIf(!ready)('desktop: a hold on the circle\'s mic past the fold: the fan stays out, letting go anywhere mutes again, and the hold is never kept', async () => {
  const { context, page } = await open('desktop')
  const { bubble, face, actions } = await talkTo(page)
  const mic = actions.nth(0)
  await face.click()
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await mic.click()
  await expect.poll(() => mic.getAttribute('aria-label')).toBe('Unmute (hold to talk)')
  expect(await stored(page)).toBe('1')
  const box = (await mic.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect.poll(() => mic.getAttribute('aria-label')).toBe('Mute')
  expect.soft(await stored(page), 'stored while held').toBe('1')
  // Held past the fan's three idle seconds: it stays out under the finger.
  await page.waitForTimeout(3600)
  expect.soft(await bubble.getAttribute('data-open'), 'fan while held').toBe('true')
  // Let go off the button: the mic is off again.
  await page.mouse.move(box.x - 300, box.y + 200)
  await page.mouse.up()
  await expect.poll(() => mic.getAttribute('aria-label'), { timeout: 3000 }).toBe('Unmute (hold to talk)')
  expect(await stored(page)).toBe('1')
  // A hold the window loses (another window comes to the front): over too.
  if ((await bubble.getAttribute('data-open')) !== 'true') await face.click()
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect.poll(() => mic.getAttribute('aria-label')).toBe('Mute')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect.poll(() => mic.getAttribute('aria-label'), { timeout: 3000 }).toBe('Unmute (hold to talk)')
  await page.mouse.up()
  // The lock screen's pause mutes; it does not end the talk.
  if ((await bubble.getAttribute('data-open')) !== 'true') await face.click()
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await mic.click()
  await expect.poll(() => stored(page)).toBe('0')
  await page.evaluate(() => (window as unknown as { media: Record<string, (() => void) | null> }).media['pause']?.())
  await page.waitForTimeout(300)
  expect.soft(await face.count(), 'talk on after pause').toBe(1)
  expect.soft(await stored(page), 'muted by pause').toBe('1')
  // The fan, with the keyboard on one of its buttons, does not fold away under it.
  await face.focus()
  if ((await bubble.getAttribute('data-open')) === 'true') await page.keyboard.press('Escape')
  await expect.poll(() => bubble.getAttribute('data-open')).toBe(null)
  await page.keyboard.press('Enter')
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(3600)
  expect.soft(await bubble.getAttribute('data-open'), 'fan under keyboard focus').toBe('true')
  await leaveTalk(page)
  await context.close()
}, 90_000)

test.skipIf(!ready)('phone: the call screen is a layer: focus in and back, Back minimises, the app behind is inert; closed under a hold, the mic is off again', async () => {
  const { context, page } = await open('phone')
  const { bubble, face, actions } = await talkTo(page)
  // The fan's buttons are held as the call screen's are: no pan or callout takes the press.
  expect.soft(await actions.nth(0).evaluate((b) => getComputedStyle(b).touchAction), 'fan touch-action').toBe('none')
  const opened = async () => {
    if ((await bubble.getAttribute('data-open')) !== 'true') await face.click()
    await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
    await face.click()
    const screen = page.getByRole('dialog', { name: `Talking to ${demo.thread.name}` })
    await screen.waitFor()
    return screen
  }
  await face.click()
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await actions.nth(0).click()
  await expect.poll(() => actions.nth(0).getAttribute('aria-label')).toBe('Unmute (hold to talk)')
  let screen = await opened()
  const url = page.url()
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.talk-screen'))), { timeout: 2000 }).toBe(true)
  expect.soft(await page.locator('#root').getAttribute('aria-hidden'), 'app behind taken from him').toBe('true')
  // Back minimises it, and the page stays where it was; focus is on the circle again.
  await page.goBack()
  await face.waitFor({ timeout: 3000 })
  expect(page.url()).toBe(url)
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('call-bubble-face')), { timeout: 2000 }).toBe(true)
  expect(await page.locator('#root').getAttribute('aria-hidden')).toBeNull()
  // Held on the call screen, then the screen goes (Escape) before he lets go: the mic is off again.
  screen = await opened()
  const mic = screen.locator('.talk-screen-control').first()
  const box = (await mic.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect.poll(() => mic.getAttribute('aria-label')).toBe('Mute')
  expect.soft(await stored(page), 'stored while held').toBe('1')
  await page.keyboard.press('Escape')
  await face.waitFor()
  await page.mouse.up()
  await face.click()
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await expect.poll(() => actions.nth(0).getAttribute('aria-label'), { timeout: 2000 }).toBe('Unmute (hold to talk)')
  // A press that the screen's closing cuts short before it was a hold: still muted after.
  screen = await opened()
  const box2 = (await screen.locator('.talk-screen-control').first().boundingBox())!
  await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2)
  await page.mouse.down()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(600)
  await page.mouse.up()
  expect(await stored(page)).toBe('1')
  if ((await bubble.getAttribute('data-open')) !== 'true') await face.click()
  await expect.poll(() => actions.nth(0).getAttribute('aria-label'), { timeout: 2000 }).toBe('Unmute (hold to talk)')
  // A drag the browser takes back: the next tap still fans out.
  if ((await bubble.getAttribute('data-open')) === 'true') await page.mouse.click(5, 400)
  await expect.poll(() => bubble.getAttribute('data-open')).toBe(null)
  const at = (await face.boundingBox())!
  const cdp = await context.newCDPSession(page)
  const point = (x: number, y: number) => [{ x, y, id: 1 }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(at.x + 32, at.y + 32) })
  for (let i = 1; i <= 4; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(at.x + 32 - i * 10, at.y + 32) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
  await page.waitForTimeout(500)
  await face.tap()
  await expect.poll(() => bubble.getAttribute('data-open'), { message: 'tap after a cancelled drag', timeout: 2000 }).toBe('true')
  await leaveTalk(page)
  await context.close()
}, 90_000)

test.skipIf(!ready)('a talk the hub or another device ends says why, in the thread\'s words, until dismissed', async () => {
  // Another device of his starts a talk in the same thread: this one ends.
  const { context, page } = await open('phone')
  const { face } = await talkTo(page)
  const other = await open('desktop')
  await talkTo(other.page)
  await expect.poll(() => face.count()).toBe(0)
  const alert = page.locator('.talk-ended')
  await expect.poll(() => alert.textContent().catch(() => null), { message: 'ended by another device', timeout: 3000 }).toContain('another device')
  await other.page.locator('.chat-header .talk-button').click()
  await waitFor(() => (hub.voice.talkOwner(demo.thread.id) === undefined ? true : undefined))
  await other.context.close()
  await context.close()
  // The hub ends it with its own reason: access to the thread taken.
  for (const [code, reason, says] of [[4003, 'No longer allowed in this thread', 'No longer allowed in this thread. The talk ended.']] as const) {
    const { context, page } = await open('phone')
    let route: import('playwright-core').WebSocketRoute | undefined
    await context.routeWebSocket(/\/client\/voice/, (ws) => { route = ws })
    await visit(page, `${origin}/#/c/${demo.thread.id}`)
    await page.locator('.message').last().waitFor()
    await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
    await page.locator('.call-bubble-face').waitFor()
    await expect.poll(() => Boolean(route)).toBe(true)
    await page.waitForTimeout(300)
    await route!.close({ code, reason })
    await expect.poll(() => page.locator('.call-bubble-face').count()).toBe(0)
    const shown = page.locator('.talk-ended')
    await expect.poll(() => shown.textContent().catch(() => null), { message: `closed ${code}`, timeout: 3000 }).toContain(says)
    if (await shown.count()) {
      await shown.getByRole('button', { name: 'Dismiss' }).click()
      expect(await shown.count()).toBe(0)
    }
    await context.close()
  }
}, 120_000)

test.skipIf(!ready)('the line breaks: the talk stays on his screen, says that it connects again and that his words are kept, and goes on by itself', async () => {
  const { context, page } = await open('phone')
  const lines: Array<{ url: string; route: import('playwright-core').WebSocketRoute; sound: number }> = []
  let away = false
  await context.routeWebSocket(/\/client\/voice/, (route) => {
    if (away) return void route.close({ code: 1011 })
    const line = { url: route.url(), route, sound: 0 }
    lines.push(line)
    const hub = route.connectToServer()
    route.onMessage((m) => { if (typeof m !== 'string') line.sound++; hub.send(m) })
  })
  const events: Array<import('playwright-core').WebSocketRoute> = []
  await context.routeWebSocket(/\/client\/events/, (route) => {
    if (away) return void route.close({ code: 1011 })
    route.connectToServer()
    events.push(route)
  })
  await page.reload()
  const { face } = await talkTo(page)
  await expect.poll(() => lines[0]?.sound ?? 0, { timeout: 10_000 }).toBeGreaterThan(20)
  await face.tap()
  await page.waitForTimeout(400)
  await face.tap()
  const state = page.locator('.talk-stage-state')
  await state.waitFor()
  // One that is back at once shows nothing of it.
  await page.evaluate(() => {
    const seen: string[] = [], state = document.querySelector('.talk-stage-state')!
    Object.assign(window, { seen })
    new MutationObserver(() => seen.push(state.textContent!)).observe(state, { childList: true, subtree: true, characterData: true })
  })
  await lines[0]!.route.close({ code: 1011 })
  await expect.poll(() => lines[1]?.sound ?? 0, { timeout: 8000 }).toBeGreaterThan(20)
  expect((await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).filter((text) => text.includes('onnecting'))).toEqual([])
  away = true
  await lines[1]!.route.close({ code: 1011 })
  await expect.poll(() => state.textContent(), { timeout: 5000 }).toBe('ReconnectingWhat you say is kept')
  expect(hub.voice.talkOwner(demo.thread.id)).toBeDefined()
  // Muted, nothing is kept.
  await page.getByRole('button', { name: 'Mute', exact: true }).click()
  await expect.poll(() => state.textContent()).toBe('Reconnecting')
  await page.getByRole('button', { name: 'Unmute (hold to talk)', exact: true }).click()
  await expect.poll(() => state.textContent()).toBe('ReconnectingWhat you say is kept')
  // The app's own notice of it would lie over the buttons of the call.
  for (const line of events) await line.close({ code: 1011 })
  await context.setOffline(true)
  await page.waitForTimeout(5000)
  expect(await page.locator('.offline-notice').count()).toBe(0)
  await context.setOffline(false)
  away = false
  await expect.poll(() => lines.length, { timeout: 8000 }).toBe(3)
  expect(new URL(lines[2]!.url).searchParams.get('back')).toBe(new URL(lines[1]!.url).searchParams.get('line'))
  await expect.poll(() => state.textContent()).not.toContain('Reconnecting')
  await expect.poll(() => lines[2]!.sound).toBeGreaterThan(20)
  expect(await page.locator('.talk-ended').count()).toBe(0)
  await context.close()
}, 60_000)

async function leaveTalk(page: import('playwright-core').Page) {
  const bubble = page.getByRole('group', { name: `${demo.thread.name} call` })
  if ((await bubble.getAttribute('data-open')) !== 'true') await bubble.locator('.call-bubble-face').click()
  await bubble.getByRole('button', { name: 'Stop talking' }).click()
  await waitFor(() => (hub.voice.talkOwner(demo.thread.id) === undefined ? true : undefined))
}

// Muted at rest, as Discord's bar (you-bar-parity), but a talk to an agent opens with the mic live, for
// talking is its point; leaving it, the bar is muted again and nothing of the talk is kept.
test.skipIf(!ready)('a talk opens with the mic live though the bar rests muted, and the bar is muted again after', async () => {
  const { context, page } = await open('desktop')
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message').last().waitFor()
  const bar = page.locator('.user-audio-pair').first().locator('button').first()
  await expect.poll(() => bar.getAttribute('aria-label')).toBe('Unmute')
  await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
  await page.locator('.call-bubble-face').waitFor()
  await expect.poll(() => bar.getAttribute('aria-label')).toBe('Mute')
  await leaveTalk(page)
  await expect.poll(() => bar.getAttribute('aria-label')).toBe('Unmute')
  expect(await page.evaluate(() => localStorage.getItem('voice:mute'))).toBeNull()
  await context.close()
}, 60_000)

test.skipIf(!ready)('a thread beside its channel has the headphones too', async () => {
  const { context, page } = await open('desktop')
  await visit(page, `${origin}/#/c/${demo.kimaki.id}`)
  await page.locator('.thread-card', { hasText: demo.thread.name }).first().click()
  const talk = page.locator('.split-panel .talk-button')
  await talk.click()
  await expect.poll(() => talk.getAttribute('aria-pressed')).toBe('true')
  await page.locator('.call-bubble-face').waitFor()
  await context.close()
}, 60_000)

test.skipIf(!ready)('the speaker he chose is not there as a talk begins: it sounds from it once it is', async () => {
  const { context, page } = await open('desktop')
  await page.evaluate(() => localStorage.setItem('voice:output', 'headset'))
  await page.reload()
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.evaluate(() => {
    let there = false
    const sinks: string[] = []
    HTMLMediaElement.prototype.setSinkId = async (id: string) => { if (id && !there) throw new DOMException('gone', 'NotFoundError'); sinks.push(id) }
    navigator.mediaDevices.enumerateDevices = async () => (there ? [{ kind: 'audiooutput', deviceId: 'headset', label: 'Headset' }] : []) as MediaDeviceInfo[]
    Object.assign(window, { sinks, plug: () => { there = true; navigator.mediaDevices.dispatchEvent(new Event('devicechange')) } })
  })
  await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
  await page.locator('.call-bubble-face').waitFor()
  await page.waitForTimeout(1000)
  await page.evaluate(() => Reflect.get(window, 'plug')())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'sinks'))).toEqual(['headset'])
  await context.close()
}, 60_000)

test.skipIf(!ready)('a headset taken off in a talk: it goes on with the microphone and the speaker that are there', async () => {
  const { context, page } = await open('desktop')
  await page.evaluate(() => localStorage.setItem('voice:output', 'headset'))
  await page.reload()
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.evaluate(() => {
    const sinks: string[] = [], real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    let there = true
    HTMLMediaElement.prototype.setSinkId = async (id: string) => void sinks.push(id)
    navigator.mediaDevices.enumerateDevices = async () => (there ? [{ kind: 'audiooutput', deviceId: 'headset', label: 'Headset' }] : []) as MediaDeviceInfo[]
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await real(c)
      Object.assign(window, { sinks, heard: stream, headset: (on: boolean) => {
        there = on
        navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
        if (!on) stream.getAudioTracks()[0]!.dispatchEvent(new Event('ended'))
      } })
      return stream
    }
  })
  await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'heard')?.active)).toBe(true)
  const first = await page.evaluateHandle(() => Reflect.get(window, 'heard') as MediaStream)
  await page.waitForTimeout(1000)
  await page.evaluate(() => Reflect.get(window, 'headset')(false))
  await expect.poll(() => page.evaluate((was) => { const now = Reflect.get(window, 'heard') as MediaStream; return now !== was && now.active }, first)).toBe(true)
  await expect.poll(() => page.getByRole('alert').filter({ hasText: 'microphone' }).count()).toBe(0)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'sinks'))).toEqual(['headset', ''])
  await page.evaluate(() => { Reflect.get(window, 'headset')(true) })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'sinks'))).toEqual(['headset', '', 'headset'])
  await context.close()
}, 60_000)

for (const view of ['phone', 'desktop'] as const) test.skipIf(!ready)(`${view}: a talk without a microphone says why, and Retry there opens it, live`, async () => {
  const { context, page } = await open(view)
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const refuse = (why: string) => page.evaluate((why) => { Reflect.set(window, 'refuse', why) }, why)
  await refuse('NotAllowedError')
  await page.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (c) => {
      const why = Reflect.get(window, 'refuse') as string
      if (why) throw new DOMException('no', why)
      return real(c)
    }
  })
  await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
  // Beside the circle too, which shows only a mark.
  const beside = page.locator('.error-pill:has([data-words*="access is off"])')
  await beside.getByRole('button', { name: 'Retry' }).waitFor()
  // Wide enough to read, also where it goes to the head for a button at the foot.
  await expect.poll(async () => { const at = (await beside.boundingBox())!; return at.width > 200 && at.height < 90 }).toBe(true)
  await page.locator('.call-bubble-face').click()
  await page.getByRole('button', { name: 'Retry microphone' }).waitFor()
  await page.locator('.call-bubble-face').click()
  const screen = page.locator('.talk-screen')
  await screen.getByRole('alert').getByText('Microphone unavailable: access is off. Allow it beside the address of this page. You can still listen.', { exact: true }).waitFor()
  const retry = screen.getByRole('button', { name: 'Retry', exact: true })
  await refuse('NotFoundError')
  await retry.click()
  const pill = screen.locator('.error-pill')
  await screen.getByText('Microphone unavailable: none was found on this device. You can still listen.', { exact: true }).waitFor()
  // It stands over none of the talk's own buttons.
  await expect.poll(async () => {
    const at = (await pill.boundingBox())!, controls = (await screen.locator('.talk-screen-controls').boundingBox())!
    return at.y + at.height <= controls.y || at.y >= controls.y + controls.height
  }).toBe(true)
  if (shots) await page.screenshot({ path: path.join(shots, `${view}-no-mic.png`) })
  await refuse('')
  await retry.click()
  await screen.getByRole('button', { name: 'Mute', exact: true }).waitFor()
  expect(await screen.getByRole('alert').count()).toBe(0)
  await screen.getByRole('button', { name: 'Stop talking' }).click()
  await context.close()
}, 60_000)

test.skipIf(!ready)('muted while he speaks: the sound of his last word goes out before the word that he is muted, and nothing after it; on again at once he was never muted', async () => {
  const { context, page } = await open('desktop')
  await page.addInitScript(() => {
    // A voice that never stops, and all that goes to the hub.
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext(), tone = ctx.createOscillator(), out = ctx.createMediaStreamDestination()
      tone.connect(out)
      tone.start()
      return out.stream
    }
    const sent: Array<{ at: number; mute: boolean | null }> = []
    Object.assign(window, { sent })
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) {
      if (typeof data !== 'string') sent.push({ at: performance.now(), mute: null })
      else if (data.includes('"self_mute"')) sent.push({ at: performance.now(), mute: JSON.parse(data).self_mute })
      return send.call(this, data)
    }
  })
  await page.reload()
  await talkTo(page)
  type Sent = Array<{ at: number; mute: boolean | null }>
  const sent = () => page.evaluate(() => (window as unknown as { sent: Sent }).sent)
  await expect.poll(async () => (await sent()).filter((x) => x.mute === null).length).toBeGreaterThan(20)
  const press = (times: number) => page.evaluate((times) => {
    const button = document.querySelector<HTMLElement>('.user-audio-pair button')!
    ;(window as unknown as { sent: Sent }).sent.length = 0
    const at = performance.now()
    for (let i = 0; i < times; i++) button.click()
    return at
  }, times)
  const at = await press(1)
  await page.waitForTimeout(600)
  const after = await sent()
  expect(after.at(-1)!.mute).toBe(true)
  expect(after.filter((x) => x.mute !== null)).toHaveLength(1)
  expect(after.length).toBeGreaterThan(3)
  expect(after.at(-1)!.at - at).toBeLessThan(400)
  await press(1)
  await expect.poll(async () => (await sent()).filter((x) => x.mute === null).length).toBeGreaterThan(20)
  await press(2)
  await page.waitForTimeout(600)
  expect((await sent()).some((x) => x.mute)).toBe(false)
  await leaveTalk(page)
  await context.close()
}, 60_000)

test.skipIf(!ready)('Hold keeps the open sentence: mic off and nothing sent; Resume or the lock screen\'s mic opens it again; ended on hold or closed, the words stand in the thread\'s message box', async () => {
  const { context, page } = await open('phone')
  await page.addInitScript(() => {
    const sent: string[] = []
    Object.assign(window, { sent })
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && /"op":"(state|keep)"/.test(data)) sent.push(data)
      return send.call(this, data)
    }
  })
  await page.reload()
  const start = async () => {
    const { face, bubble } = await talkTo(page)
    await face.click()
    await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
    await face.click()
    await page.locator('.talk-screen').waitFor()
  }
  const says = (text: string) => hub.voice.openWords(demo.thread.id, text, { talk: true })
  const sent = () => page.evaluate(() => (window as unknown as { sent: string[] }).sent.splice(0).map((x) => JSON.parse(x)))
  await start()
  const hold = page.getByRole('button', { name: 'Hold', exact: true }), resume = page.getByRole('button', { name: 'Resume', exact: true })
  expect(await hold.count()).toBe(0)
  await expect.poll(() => (says('Move the hours'), hold.count())).toBe(1)
  expect(await page.locator('.figure-words').textContent()).toContain('Move the hours')
  const box = async (l: import('playwright-core').Locator) => (await l.boundingBox())!
  // A row of its own over the others, in the middle, for a thumb: Hold and Resume lie on the same place, and nothing else moves.
  // Once the screen has come out of the circle.
  await page.locator('.talk-screen').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect!.getComputedTiming().endTime !== Infinity).map((a) => a.finished)))
  const row = await box(page.locator('.talk-screen-controls')), place = await box(hold)
  expect(place.height).toBeGreaterThanOrEqual(52)
  expect(place.x + place.width / 2).toBeCloseTo(page.viewportSize()!.width / 2, 0)
  expect(row.y - (place.y + place.height)).toBeLessThan(2)
  await sent()
  await hold.click()
  await page.getByText('On hold', { exact: true }).first().waitFor()
  expect([await box(resume), await box(page.locator('.talk-screen-controls'))]).toEqual([place, row])
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as { sent: string[] }).sent)).length).toBe(2)
  expect(await sent()).toMatchObject([{ op: 'keep', on: true }, { op: 'state', self_mute: true }])
  says('Move the hours up')
  await expect.poll(() => page.locator('.figure-words').textContent()).toContain('Move the hours up')
  await resume.click()
  await hold.waitFor()
  expect(await sent()).toMatchObject([{ op: 'keep', on: false }, { op: 'state', self_mute: false }])
  await hold.click()
  await resume.waitFor()
  await page.locator('.talk-screen-control').first().click()
  await hold.waitFor()
  // The crossed mic held down and let go: resumed, not muted again, which would send.
  await hold.click()
  await resume.waitFor()
  await page.waitForTimeout(300)
  await sent()
  const mic = await box(page.locator('.talk-screen-control').first())
  await page.mouse.move(mic.x + 28, mic.y + 28)
  await page.mouse.down()
  await hold.waitFor()
  await page.mouse.up()
  await page.waitForTimeout(500)
  expect(await sent()).toMatchObject([{ op: 'keep', on: false }, { op: 'state', self_mute: false }])
  // Long speech: the newest words, two lines, and nothing moves.
  const button = await box(hold), tail = page.locator('.figure-tail').first(), at = await box(tail)
  says(`${'Then all the pages with a picture get a new one, and '.repeat(8)}last of all the footer`)
  await expect.poll(() => tail.textContent()).toContain('footer')
  // The box follows its words before the frame is drawn, not in the moment they are put in.
  await expect.poll(() => tail.evaluate((el) => [el.clientHeight, el.scrollHeight - el.scrollTop - el.clientHeight < 1])).toEqual([40, true])
  expect([await box(hold), await box(tail)]).toEqual([button, at])
  says('Move the hours up')
  await expect.poll(() => tail.textContent()).toBe('Move the hours up')
  // Another window opened during the hold leaves the words alone.
  await hold.click()
  await resume.waitFor()
  const other = await context.newPage()
  const typed = (p: typeof page) => p.locator('.composer textarea').inputValue()
  await visit(other, `${origin}/#/c/${demo.thread.id}`)
  await other.locator('.composer textarea').waitFor()
  await other.waitForTimeout(500)
  expect(await typed(other)).toBe('')
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('held:')).length)).toBe(1)
  // His turn ended as he pressed: it is sent, so the box stays empty, and the mic is on again.
  await sent()
  says('')
  await resume.waitFor({ state: 'detached' })
  expect(await sent()).toMatchObject([{ op: 'keep', on: false }, { op: 'state', self_mute: false }])
  await page.waitForTimeout(500)
  expect([await typed(page), await typed(other)]).toEqual(['', ''])
  await other.close()
  await expect.poll(() => (says('Move the hours up'), hold.count())).toBe(1)
  // Ended on hold: into the open box, asking nothing.
  await hold.click()
  await page.locator('.talk-screen').getByRole('button', { name: 'Stop talking' }).click()
  await page.locator('.talk-screen').waitFor({ state: 'detached' })
  const words = () => page.locator('.composer textarea').inputValue()
  await expect.poll(words).toBe('Move the hours up')
  await page.locator('.composer textarea').fill('')
  // Not held, and the app closed: nothing.
  await start()
  await expect.poll(() => (says('Never mind'), hold.count())).toBe(1)
  await page.reload()
  await page.locator('.composer textarea').waitFor()
  expect(await words()).toBe('')
  await start()
  await expect.poll(() => (says('Ask about the'), hold.count())).toBe(1)
  await hold.click()
  await resume.waitFor()
  await page.reload()
  await expect.poll(words).toBe('Ask about the')
  await page.locator('.composer textarea').fill('')
  await context.close()
}, 90_000)

test.skipIf(!ready)('a phone call takes the microphone of a talk: his open sentence is held, not sent, and it goes on by itself; a voice note rests while he talks', async () => {
  const { context, page } = await open('phone')
  await page.addInitScript(() => {
    const said: string[] = [], tracks: MediaStreamTrack[] = [], send = WebSocket.prototype.send, get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && /"op":"(state|keep)"/.test(data)) said.push(data)
      return send.call(this, data)
    }
    navigator.mediaDevices.getUserMedia = async (c) => { const stream = await get(c); tracks.push(...stream.getAudioTracks()); return stream }
    Object.assign(window, { said, silence: (on: boolean) => {
      const track = tracks.at(-1)!
      Object.defineProperty(track, 'muted', { configurable: true, value: on })
      track.dispatchEvent(new Event(on ? 'mute' : 'unmute'))
    } })
  })
  await page.reload()
  const silence = (on: boolean) => page.evaluate((o) => (window as unknown as { silence: (on: boolean) => void }).silence(o), on)
  const said = () => page.evaluate(() => (window as unknown as { said: string[] }).said.splice(0).map((x) => JSON.parse(x)))
  const says = (text: string) => hub.voice.openWords(demo.thread.id, text, { talk: true })
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  // A note he is speaking as the talk begins.
  const mic = page.getByRole('button', { name: 'Record a voice message' }), bar = page.locator('.composer .recording-label')
  await mic.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => bar.locator('.num').innerText()).toBe('0:01')
  expect(await bar.getByText('Paused').count()).toBe(0)
  const { bubble, face } = await talkTo(page)
  await bar.getByText('Paused', { exact: true }).waitFor()
  const at = await bar.locator('.num').innerText()
  await face.click()
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await face.click()
  await page.locator('.talk-screen').waitFor()
  const resume = page.getByRole('button', { name: 'Resume', exact: true }), hold = page.getByRole('button', { name: 'Hold', exact: true })
  // Taken before a word of his was heard: nothing to hold yet, and nothing says that he is done.
  await said()
  await silence(true)
  await page.waitForTimeout(300)
  expect(await said()).toEqual([])
  await expect.poll(() => (says('Move the hours'), resume.count())).toBe(1)
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as { said: string[] }).said)).length).toBe(2)
  expect(await said()).toMatchObject([{ op: 'keep', on: true }, { op: 'state', self_mute: true }])
  await silence(false)
  await hold.waitFor()
  expect(await said()).toMatchObject([{ op: 'keep', on: false }, { op: 'state', self_mute: false }])
  // He goes on himself before it is given back: it is not held a second time.
  await silence(true)
  await resume.click()
  await hold.waitFor()
  says('Move the hours up')
  await page.waitForTimeout(300)
  expect(await resume.count()).toBe(0)
  await silence(false)
  await page.getByRole('button', { name: 'Stop talking' }).click()
  await page.locator('.talk-screen').waitFor({ state: 'detached' })
  // The note goes on by itself, from where it stood.
  await bar.getByText('Paused').waitFor({ state: 'detached' })
  expect(at).toBe('0:01')
  await expect.poll(() => bar.locator('.num').innerText()).toMatch(/0:0[23]/)
  await page.getByRole('button', { name: 'Discard voice message' }).click()
  await context.close()
}, 90_000)

test.skipIf(!ready)('the word for what the call is doing reads on every theme', async () => {
  const { context, page } = await open('phone')
  const { bubble, face } = await talkTo(page)
  await face.click()
  await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
  await face.click()
  await page.locator('.talk-stage-state b').waitFor()
  const faint = await page.evaluate(() => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const light = (colour: string) => {
      canvas.fillStyle = colour
      canvas.fillRect(0, 0, 1, 1)
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const found: string[] = []
    for (const theme of ['light', 'dark', 'ash', 'onyx']) for (const phase of ['ready', 'speaking', 'listening', 'thinking', 'working', 'down', 'muted', 'offline']) {
      document.documentElement.dataset['theme'] = theme
      const stage = document.querySelector<HTMLElement>('.talk-stage')!
      stage.dataset['phase'] = phase
      const word = light(getComputedStyle(stage.querySelector('.talk-stage-state b')!).color), under = light(getComputedStyle(document.querySelector('.talk-screen')!, '::before').backgroundColor)
      const ratio = (Math.max(word, under) + 0.05) / (Math.min(word, under) + 0.05)
      if (ratio < 4.5) found.push(`${theme} ${phase} ${ratio.toFixed(1)}`)
    }
    return found
  })
  expect(faint).toEqual([])
  await context.close()
}, 60_000)

// The call shows whom he called as the chat does: the machine's picture and name, not the bot's own. Its screen
// comes out of the circle and goes back into it; with reduced motion it is simply there.
// In WebKit too, the engine of the iPhone and iPad.
const engines = [['desktop', 'chromium'], ['phone', 'chromium'], ['desktop', 'webkit'], ['phone', 'webkit']] as const
for (const [view, engine] of engines) {
  test.skipIf(!ready || (engine === 'webkit' && !fs.existsSync(webkitRun)))(`${view}, ${engine}: a call has its machine's picture and name, and its screen comes out of the circle and goes back`, async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    await hub.machineIcons.set('workstation', 'avatar', png)
    const { context, page } = await (engine === 'webkit' ? openWebkit(view) : open(view))
    const { bubble, face } = await talkTo(page)
    const icon = /\/client\/machine-icons\/workstation\/avatar/
    await expect.poll(() => face.locator('img').getAttribute('src')).toMatch(icon)
    const res = await fetch(`${hub.localUrl}/hub/talk/messages`, { method: 'POST', headers: { authorization: `Bot ${talkBot.clientId}:${talkBot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: demo.thread.id, user_id: await me(), content: `Who is this, on the ${view} in ${engine}?` }) })
    expect(res.status).toBe(200)
    const named = await page.locator('.message', { hasText: 'Found it' }).first().locator('.author').first().innerText()
    const screen = page.locator('.talk-screen')
    const opened = async () => {
      if ((await bubble.getAttribute('data-open')) !== 'true') await face.click()
      await expect.poll(() => bubble.getAttribute('data-open')).toBe('true')
      await page.waitForTimeout(400)
      const at = (await face.locator('img').boundingBox())!
      // The motions held at their first moment, in the frame they begin.
      await page.evaluate(() => {
        const w = window as unknown as { began: string[]; start: DOMRect | null }
        w.began = []
        w.start = null
        const seen = new MutationObserver(() => {
          const el = document.querySelector('.talk-screen')
          if (!el) return
          seen.disconnect()
          const moves = el.getAnimations({ subtree: true }) as CSSAnimation[]
          w.began = moves.map((a) => a.animationName).filter(Boolean)
          for (const a of moves) { a.pause(); a.currentTime = 0 }
          w.start = el.querySelector('.voice-figure-face')!.getBoundingClientRect().toJSON()
          if (getComputedStyle(el).animationPlayState !== 'paused') for (const a of moves) a.play()
        })
        seen.observe(document.body, { childList: true })
      })
      // As long as a finger lies on it: the circle is at its largest as it is let go.
      await face.click({ delay: 150 })
      await screen.waitFor()
      return { at, ...(await page.evaluate(() => { const w = window as unknown as { began: string[]; start: { x: number; y: number; width: number } }; return { began: w.began, start: w.start } })) }
    }
    // The ring round the face: from the face's middle to its inner and to its outer edge, on the screen.
    const ringOf = (canvas: string) => page.locator(canvas).evaluate(async (el) => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      const c = el as HTMLCanvasElement, ink = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data, unit = c.getBoundingClientRect().width / c.width
      const inked = (r: number, turn: number) => ink[(Math.round(c.height / 2 + Math.sin(turn) * r) * c.width + Math.round(c.width / 2 + Math.cos(turn) * r)) * 4 + 3]! > 40
      const from: number[] = [], to: number[] = []
      for (let i = 0; i < 90; i++) {
        let r = c.width / 8
        while (r < c.width / 2 - 1 && !inked(r, i)) r++
        from.push(r * unit)
        while (r < c.width / 2 - 1 && inked(r, i)) r++
        to.push(r * unit)
      }
      const middle = (all: number[]) => all.sort((a, b) => a - b)[45]!
      return [middle(from), middle(to)] as const
    })
    const ring = await ringOf('.voice-bubble-figure canvas')
    const { at, began, start } = await opened()
    expect(await screen.locator('.voice-figure-face').getAttribute('src')).toMatch(icon)
    expect(await screen.locator('.figure-words').innerText()).toContain(named)
    expect(began).toContain('from-circle')
    // On the circle as it stands at rest, not as large as the press on it makes it.
    for (const k of ['x', 'y', 'width'] as const) expect(Math.abs(start[k] - at[k]), k).toBeLessThan(0.6)
    // The app's words and the call's never show at once: the ground covers first, and opens last.
    const smear = () => page.evaluate(() => {
      const el = document.querySelector('.talk-screen')!
      const moves = (el.getAnimations({ subtree: true }) as CSSAnimation[]).filter((a) => /^(fade|talk-|from-circle|to-circle)/.test(a.animationName))
      const end = Math.max(...moves.map((a) => Number(a.effect!.getComputedTiming().endTime)))
      const both: number[] = []
      for (const a of moves) a.pause()
      for (let t = 0; t < end; t += 1000 / 60) {
        for (const a of moves) a.currentTime = t
        const ground = Number(getComputedStyle(el, '::before').opacity)
        const words = ['.talk-screen-top', '.talk-stage-state', '.talk-stage-words', '.hold-sentence', '.talk-screen-controls'].map((w) => Number(getComputedStyle(el.querySelector(w)!).opacity))
        if (ground < 0.99 && Math.max(...words) > 0.01) both.push(Math.round(t))
      }
      for (const a of moves) a.currentTime = end - 0.01
      const { x, y, width } = el.querySelector('.voice-figure-face')!.getBoundingClientRect()
      return { both, end, moves: moves.length, last: { x, y, width } }
    })
    const again = () => page.evaluate(() => {
      for (const a of document.querySelector('.talk-screen')!.getAnimations({ subtree: true })) if (/^(fade|talk-|from-circle|to-circle)/.test((a as CSSAnimation).animationName)) { a.currentTime = 0; a.play() }
    })
    // At rest it has no trace of the flight, and what is long still scrolls.
    await expect.poll(() => screen.getAttribute('data-flying')).toBeNull()
    expect(await screen.locator('.talk-stage').evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
    const leaving = page.evaluate(() => new Promise<string[]>((done) => {
      new MutationObserver((_, o) => { o.disconnect(); done((document.querySelector('.talk-screen')?.getAnimations({ subtree: true }) as CSSAnimation[]).map((a) => a.animationName)) }).observe(document.querySelector('.talk-screen')!, { attributeFilter: ['data-leaving'] })
    }))
    await screen.getByRole('button', { name: 'Minimise' }).click()
    expect(await leaving).toContain('to-circle')
    await face.waitFor()
    expect(await screen.count()).toBe(0)
    // Held from its first frame, so that a slow machine cannot miss it.
    const hold = await page.addStyleTag({ content: '.talk-screen, .talk-screen *, .talk-screen::before { animation-play-state: paused !important }' })
    await opened()
    const { last: _there, ...comes } = await smear()
    await again()
    expect(comes).toEqual({ both: [], end: 370, moves: 7 })
    await screen.getByRole('button', { name: 'Minimise' }).evaluate((b: HTMLElement) => b.click())
    const { last, ...goes } = await smear()
    const lastRing = await ringOf('.talk-screen .voice-figure canvas')
    await again()
    expect(goes).toEqual({ both: [], end: 200, moves: 7 })
    // Its last frame lies on the circle that then stands there: nothing jumps.
    for (const k of ['x', 'y', 'width'] as const) expect(Math.abs(last[k] - at[k]), k).toBeLessThan(0.6)
    // Each is read in whole pixels of its own canvas: one of the circle's, and a part of one of the figure's, shrunk.
    for (const i of [0, 1] as const) expect(Math.abs(lastRing[i] - ring[i]), `ring ${lastRing} on ${ring}`).toBeLessThan(1.5)
    await hold.evaluate((s: HTMLElement) => s.remove())
    await face.waitFor()
    // Pressed twice at once, the second press is not the app's behind it (Home, or the list, is under Minimise).
    await opened()
    await expect.poll(() => screen.getAttribute('data-flying')).toBeNull()
    const here = page.url()
    const minimise = (await screen.getByRole('button', { name: 'Minimise' }).boundingBox())!
    await page.mouse.dblclick(minimise.x + minimise.width / 2, minimise.y + minimise.height / 2)
    await face.waitFor()
    expect(page.url()).toBe(here)
    // Closed while it still flies in: from where it is, to the same circle.
    await opened()
    const early = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.talk-screen')!, figure = el.querySelector<HTMLElement>('.voice-figure')!
      const fly = (figure.getAnimations() as CSSAnimation[]).find((a) => a.animationName === 'from-circle')
      if (!fly) return null
      fly.pause()
      fly.currentTime = 60
      const x = () => el.querySelector('.voice-figure-face')!.getBoundingClientRect().x
      const was = x(), way = figure.style.getPropertyValue('--circle')
      el.querySelector<HTMLElement>('[aria-label="Minimise"]')!.click()
      const back = (figure.getAnimations() as CSSAnimation[]).find((a) => a.animationName === 'to-circle')!
      back.pause()
      back.currentTime = 0
      const now = x()
      back.play()
      return { jump: Math.abs(now - was), same: way === figure.style.getPropertyValue('--circle') }
    })
    if (early) { expect(early.same).toBe(true); expect(early.jump).toBeLessThan(2) } else await screen.getByRole('button', { name: 'Minimise' }).click()
    await face.waitFor()
    // Stop ends the talk at once; its screen fades, with no circle to go to, and its face from where it stands whole.
    await opened()
    await expect.poll(() => screen.getAttribute('data-flying')).toBeNull()
    const fades = screen.evaluate((el) => new Promise((done) => {
      new MutationObserver(() => {
        const figure = el.querySelector('.voice-figure')!, [run] = figure.getAnimations() as CSSAnimation[]
        run!.pause()
        run!.currentTime = 0
        done([run!.animationName, getComputedStyle(figure).opacity])
        run!.play()
      }).observe(el, { attributeFilter: ['data-leaving'] })
    }))
    await screen.getByRole('button', { name: 'Stop talking' }).click()
    expect(await fades).toEqual(['fade-out', '1'])
    await waitFor(() => (hub.voice.talkOwner(demo.thread.id) === undefined ? true : undefined))
    await expect.poll(() => page.locator('.call-bubble, .talk-screen').count()).toBe(0)
    // Reduced motion: there and gone, nothing moves.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.getByRole('button', { name: `Talk to ${demo.thread.name}` }).click()
    await face.waitFor()
    expect((await opened()).began).toEqual([])
    await page.keyboard.press('Escape')
    await face.waitFor()
    expect(await screen.count()).toBe(0)
    await leaveTalk(page)
    await context.close()
    await hub.machineIcons.set('workstation', 'avatar', null)
  }, 90_000)
}

for (const [engine, how] of [['chromium', open], ['webkit', openWebkit]] as const) {
  const runs = ready && (engine === 'chromium' || fs.existsSync(webkitRun))
  test.skipIf(!runs)(`${engine}: pressed before the Talk bot is there: "Getting ready", and nothing moves as if it heard him`, async () => {
    const listens = hub.twin.voice!.listens
    hub.twin.voice!.listens = () => false
    const { context, page } = await how('phone')
    try {
      // From the press on: the ring is that of a call that connects.
      await page.addInitScript(() => {
        const seen = ((window as unknown as { rings: string[] }).rings = [] as string[])
        const look = () => { const at = document.querySelector('.voice-bubble-figure')?.getAttribute('data-phase'); if (at && at !== seen.at(-1)) seen.push(at); requestAnimationFrame(look) }
        look()
      })
      if (engine === 'chromium') await page.reload()
      const { face } = await talkTo(page)
      await page.waitForTimeout(1500)
      expect(await page.evaluate(() => (window as unknown as { rings: string[] }).rings)).toEqual(['offline'])
      await face.click()
      await page.getByRole('button', { name: /Open|Return|Show/ }).first().click()
      const stage = page.locator('.talk-stage')
      await expect.poll(() => stage.locator('b').first().textContent()).toBe('Getting ready')
      // The microphone of this browser beeps every second.
      const phases = await stage.evaluate(async (el) => {
        const seen = new Set<string>()
        for (const end = performance.now() + 2500; performance.now() < end; await new Promise(requestAnimationFrame)) seen.add(`${el.getAttribute('data-phase')} ${el.querySelector('b')!.textContent}`)
        return [...seen]
      })
      expect(phases).toEqual(['offline Getting ready'])
      if (shots) await page.screenshot({ path: path.join(shots, 'phone-not-there-yet.png') })
      hub.voice.talkHears(demo.thread.id, 'yes')
      hub.twin.voice!.listens = listens
      await expect.poll(() => stage.locator('b').first().textContent()).toMatch(/Listening|Hearing you/)
    } finally {
      hub.twin.voice!.listens = listens
      await context.close()
    }
  }, 60_000)

  test.skipIf(!runs)(`${engine}: "Getting ready" shows only when it does not hear him a second into the call, and goes by itself`, async () => {
    const { context, page } = await how('phone')
    const { face } = await talkTo(page)
    // Beside the circle, which has no words of its own.
    const lost = page.getByText('Talk did not start, so it does not hear you')
    hub.voice.talkHears(demo.thread.id, 'not')
    await lost.waitFor()
    if (shots) await page.screenshot({ path: path.join(shots, 'phone-lost.png') })
    hub.voice.talkHears(demo.thread.id, 'yes')
    await lost.waitFor({ state: 'detached' })
    const label = async () => (await page.locator('.talk-stage b').first().textContent())!
    await face.click()
    await page.getByRole('button', { name: /Open|Return|Show/ }).first().click()
    // Long into the call: at once.
    await page.waitForTimeout(1000)
    hub.voice.talkHears(demo.thread.id, 'soon')
    await vi.waitFor(async () => expect(await label()).toBe('Getting ready'), 3000)
    if (shots) await page.screenshot({ path: path.join(shots, 'phone-getting-ready.png') })
    hub.voice.talkHears(demo.thread.id, 'not')
    await vi.waitFor(async () => expect(await label()).toBe('It does not hear you'), 3000)
    if (shots) await page.screenshot({ path: path.join(shots, 'phone-not-hearing.png') })
    hub.voice.talkHears(demo.thread.id, 'yes')
    await vi.waitFor(async () => expect(await label()).not.toMatch(/ready|hear you$/), 3000)
    await context.close()
  }, 60_000)
}

// His device can hold up to a second of the voice (web/src/playout.ts). The app's own output is measured, not its messages.
test.skipIf(!ready)('he speaks over the voice: it is quieter at once, and at the cut silent, whatever the device still held', async () => {
  const { context, page } = await open('phone')
  await page.addInitScript(() => {
    const given = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject')!
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { ...given, set(stream: MediaStream | null) {
      given.set!.call(this, stream)
      if (!stream) return
      const ctx = new AudioContext(), meter = ctx.createAnalyser(), none = ctx.createGain(), wave = new Float32Array(meter.fftSize = 512)
      none.gain.value = 0
      ctx.createMediaStreamSource(stream).connect(meter).connect(none).connect(ctx.destination)
      Object.assign(window, { loud: () => { meter.getFloatTimeDomainData(wave); return Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length) } })
    } })
  })
  await page.reload()
  await talkTo(page)
  const { default: Opus } = await import('opusscript')
  const encoder = new Opus(48_000, 1, Opus.Application.AUDIO)
  let at = 0
  const relay = (hub.voice as unknown as { relay(userId: string, guildId: string, channelId: string, opus: Buffer, by: { fromBot: boolean }): void })
  const frames = (n: number) => { for (let k = 0; k < n; k++) relay.relay(hub.voice.talkBot!, demo.thread.guildId, demo.thread.id, encoder.encode(Buffer.from(Int16Array.from({ length: 960 }, () => 9000 * Math.sin(at++ / 12)).buffer), 960), { fromBot: true }) }
  // The loudest of 0.3 s: on a busy computer the sound itself drops out for a moment, and that is not what is asked here.
  const loud = () => page.evaluate(async () => {
    let most = 0
    for (const end = performance.now() + 300; performance.now() < end; await new Promise((resolve) => setTimeout(resolve, 15))) most = Math.max(most, (window as unknown as { loud(): number }).loud())
    return most
  })
  // A hiccup: 0.8 s at once, and from then on as it is spoken.
  frames(40)
  // A timer that outlives a red test sends for a bot that is gone, in the tests after it.
  const speech = setInterval(() => frames(1), 20)
  onTestFinished(() => clearInterval(speech))
  let full = 0
  await vi.waitFor(async () => { full = await loud(); expect(full).toBeGreaterThan(0.1) }, 5000)
  hub.voice.talkVoice(demo.thread.id, 'low')
  await page.waitForTimeout(250)
  expect(await loud()).toBeLessThan(full * 0.4)
  hub.voice.talkVoice(demo.thread.id, 'full')
  await page.waitForTimeout(400)
  expect(await loud()).toBeGreaterThan(full * 0.8)
  clearInterval(speech)
  hub.voice.talkVoice(demo.thread.id, 'cut')
  await page.waitForTimeout(300)
  expect(await loud()).toBeLessThan(0.01)
  // The next answer is as loud as ever.
  const next = setInterval(() => frames(1), 20)
  onTestFinished(() => clearInterval(next))
  await page.waitForTimeout(700)
  expect(await loud()).toBeGreaterThan(full * 0.8)
  clearInterval(next)
  encoder.delete()
  await context.close()
}, 90_000)

test.skipIf(!ready)('what stands on the screen as he touches it counts as read in a talk, and an open thread alone does not', async () => {
  const { context, page } = await open('phone')
  await talkTo(page)
  const agents = page.locator('.chat-history [id^="m-"][data-agent]')
  const id = (await agents.last().getAttribute('id'))!.slice(2), first = (await agents.first().getAttribute('id'))!.slice(2)
  await page.waitForTimeout(1500)
  expect(hub.voice.hasRead(demo.thread.id, id)).toBe(false)
  await agents.last().dispatchEvent('pointerdown')
  await waitFor(() => hub.voice.hasRead(demo.thread.id, id) || undefined)
  const above = await agents.first().evaluate((row) => row.getBoundingClientRect().bottom <= row.closest('.chat-history')!.getBoundingClientRect().top)
  if (above) expect(hub.voice.hasRead(demo.thread.id, first)).toBe(false)
  await context.close()
}, 60_000)

test.skipIf(!ready)('Talk taken away and set up again: the button of an open app goes and comes with it', async () => {
  const { context, page } = await open('desktop')
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  const button = page.locator('.chat-header').getByRole('button', { name: /^Talk to / })
  await button.waitFor()
  await hub.store.revokeBot('talk')
  await hub.reload()
  await button.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Pinned Messages' }).waitFor()
  // The tests after this one talk again.
  talkBot = await hub.store.addBot('talk')
  await hub.reload()
  await button.waitFor()
  await context.close()
}, 90_000)

// What the app says while he talks stands whole: over his chat with the circle beside it, and over the call screen.
for (const view of ['desktop', 'phone'] as const) for (const [engine, how] of [['chromium', open], ['webkit', openWebkit]] as const) {
  test.skipIf(!ready || (engine === 'webkit' && !fs.existsSync(webkitRun)))(`${view}, ${engine}: a word of the app is whole beside the circle and over the call`, async () => {
    const { context, page } = await how(view)
    const long = 'The list of favourites could not be changed just now, because the hub is being updated. It will be back in about a minute; what you chose is kept.'
    let said = Promise.withResolvers<void>()
    await page.route('**/client/favourites/*', async (r) => { await said.promise; await r.fulfill({ status: 403, json: { error: long } }) })
    const refuse = async () => {
      said = Promise.withResolvers<void>()
      await page.locator('[data-thread-row][data-nav]').first().dispatchEvent('contextmenu', { clientX: 200, clientY: 300 })
      await allOfIt(page)
      await page.getByRole('menuitem', { name: 'Add to Favorites' }).dispatchEvent('click')
      await page.locator('.sheet-layer').waitFor({ state: 'detached' })
    }
    const whole = async () => {
      said.resolve()
      const bar = page.locator('.snackbar')
      await bar.waitFor()
      await page.waitForTimeout(500)
      if (process.env['PN']) await page.screenshot({ path: `${process.env['PN']}/talk-${view}-${engine}-${Date.now() % 1e6}.png` })
      const out = await bar.evaluate((el) => {
        const r = el.getBoundingClientRect(), on = (x: number, y: number) => el.contains(document.elementFromPoint(x, y))
        return { inside: r.left >= 4 && r.top >= 0 && r.right <= innerWidth - 4 && r.bottom <= innerHeight, seen: on(r.left + 6, r.top + r.height / 2) && on(r.right - 6, r.top + r.height / 2) && on(r.left + r.width / 2, r.bottom - 6) }
      })
      await bar.getByRole('button', { name: 'Dismiss' }).click()
      await bar.waitFor({ state: 'detached' })
      return out
    }
    const { face } = await talkTo(page)
    await refuse()
    expect(await whole()).toEqual({ inside: true, seen: true })
    await refuse()
    await face.click()
    await face.click()
    await page.getByRole('dialog', { name: `Talking to ${demo.thread.name}` }).waitFor()
    expect(await whole()).toEqual({ inside: true, seen: true })
    await context.close()
  }, 90_000)
}
