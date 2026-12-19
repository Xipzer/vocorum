// Talk to a thread in the built PWA: with a Talk bot on the hub, a thread's header has a headphones
// button. It opens the thread's talk room (the hub's /client/voice?…&talk=1) with the microphone,
// floats the call as a circle (as an assistant's voice room does) on a phone and a desktop, puts it on the lock screen
// (Media Session) and keeps the screen on (Wake Lock). A tap fans out mute (held: talk while held),
// the speaker, the thread and Stop; a second tap opens the call screen; it is dragged to a side and
// stays there. Stop closes the room.
// A channel has no button, nor does a hub without a Talk bot. The microphone is Chromium's fake device.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).
//
// TALK_SHOTS a folder for stills: <view>-<stage>.png (off, bubble, fanned, screen)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, startTestHub, visit, waitFor } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['TALK_SHOTS']
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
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
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  origin = `http://localhost:${hub.port}`
}, 90_000)
afterAll(async () => {
  if (!ready) return
  await browser?.close()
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

const me = async () => hub.options.config.ownerUserId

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
    expect(await page.getByRole('button', { name: 'Stop talking' }).first().getAttribute('aria-pressed')).toBe('true')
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
    // A second tap opens the call screen: the figure, what it says it is doing, and a large Stop.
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
    await screen.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect.poll(() => page.locator('.call-bubble, .talk-screen').count()).toBe(0)
    await waitFor(() => (hub.voice.talkOwner(demo.thread.id) === undefined ? true : undefined))
    expect(await page.evaluate(() => navigator.mediaSession.metadata)).toBeNull()
    expect(await page.evaluate(() => (window as unknown as { released: number }).released)).toBeGreaterThanOrEqual(1)
    await context.close()
  }, 90_000)
}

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
  const turn = page.locator('.message', { hasText: 'What is left before the release?' }).last()
  await turn.waitFor()
  expect(await turn.getByRole('img', { name: 'Said aloud' }).count()).toBe(1)
  // A typed message has no mark.
  expect(await page.locator('.message', { hasText: 'Fix the footer that goes missing' }).getByRole('img', { name: 'Said aloud' }).count()).toBe(0)
  await face.click()
  await face.click()
  const screen = page.locator('.talk-screen')
  await screen.waitFor()
  expect(await screen.locator('.figure-words').textContent()).toContain('What is left before the release?')
  if (shots) await page.screenshot({ path: path.join(shots, 'phone-thinking.png') })
  await demo.thread.send('-# ┣ shell _Read the release notes_')
  await demo.thread.send('Two things are left. The notes need a last read, and the iPad build has to pass its check.\n```sh\npnpm release\n```\nThen it can go out.')
  await demo.thread.send('-# *main ⋅ 14s ⋅ 4% ⋅ claude-opus-5-5 ⋅ build*')
  await screen.locator('.talk-said', { hasText: 'iPad build' }).waitFor()
  expect(await screen.locator('.talk-said').last().textContent()).toBe('Two things are left. The notes need a last read, and the iPad build has to pass its check.\nCode omitted.\nThen it can go out.')
  if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, 'phone-captions.png') }) }
  await screen.getByRole('button', { name: 'Stop', exact: true }).click()
  await context.close()
}, 90_000)

test.skipIf(!ready)('no Talk bot, no Talk', async () => {
  await hub.store.revokeBot('talk')
  await hub.reload()
  const { context, page } = await open('desktop')
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.locator('.message').last().waitFor()
  await page.getByRole('button', { name: 'Pinned messages' }).waitFor()
  expect(await page.locator('.chat-header .talk-button').count()).toBe(0)
  await context.close()
}, 90_000)
