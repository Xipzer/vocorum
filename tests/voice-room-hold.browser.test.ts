// Hold in a voice room, by the app as built: a bot there with its own user tells the hub his sentence so far, and a
// large button in the middle over the call's controls keeps it open (src/voice.ts openWords, HoldSentence.tsx). A room an
// extension knows (the test fixture's) keeps the button's place always; any other has none of it until a bot there tells.
// Needs a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides); builds the fixture app itself.

import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Locator } from 'playwright-core'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { seedVoiceRoom } from './voice-room-seed.ts'
import { chrome, fixtureWeb } from './fixture-kit.ts'
import { Hub } from '../src/hub.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let room: { id: string }
let credential = ''
const before = process.env['VOCORUM_VOICE_SPEED']

beforeAll(async () => {
  if (!chrome) return
  process.env['VOCORUM_VOICE_SPEED'] = '1'
  const webDir = await fixtureWeb()
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: { ...t.config, localAccess: 'open' as const }, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  room = await seedVoiceRoom(hub, demo, { activity: null })
  const helper = await hub.store.addBot('helper')
  credential = `${helper.clientId}:${helper.secret}`
  await hub.store.setBotUser('helper', 'Helper', generateSnowflake)
  await hub.reload()
  await there(true)
  browser = await chromium.launch({ executablePath: chrome, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  origin = `http://localhost:${hub.port}`
}, 180_000)

afterAll(async () => {
  if (before === undefined) delete process.env['VOCORUM_VOICE_SPEED']
  else process.env['VOCORUM_VOICE_SPEED'] = before
  if (!chrome) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// The bot in the room, or out of it.
const there = async (on: boolean) => hub.twin.setUserVoiceChannel({ userId: (await hub.store.botUsers()).get('helper')!.userId, guildId: t.config.guildId, channelId: on ? room.id : null })
const says = async (text: string) => {
  const answer = await fetch(`${hub.localUrl}/hub/talk/open`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: room.id, text }) })
  expect(answer.status).toBe(200)
}
const box = async (l: Locator) => (await l.boundingBox())!

async function open(view: 'phone' | 'computer', storage: Record<string, string>) {
  const phone = view === 'phone'
  const context = await browser.newContext({ permissions: ['microphone'], serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: phone ? { width: 375, height: 812 } : { width: 1280, height: 800 }, ...(phone && { isMobile: true, hasTouch: true }) })
  await context.addInitScript((pairs) => {
    if (localStorage.getItem('voice:mute') === null) localStorage.setItem('voice:mute', '0')
    for (const [key, value] of Object.entries(pairs)) localStorage.setItem(key, value)
    const sent: string[] = []
    Object.assign(window, { sent })
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && /"op":"(state|keep)"/.test(data)) sent.push(data)
      return send.call(this, data)
    }
  }, storage)
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await page.goto(origin)
  await page.getByLabel('Pairing code').fill(await hub.store.createPairing(`${view}-${Math.random()}`))
  await page.getByText('Pair this device').click()
  await page.locator('.channel').first().waitFor()
  await visit(page, `${origin}/#/c/${room.id}`)
  // A fresh load on the room: on phones the channel list covers it otherwise.
  await page.reload()
  const dock = page.locator('.voice-dock-bar'), mic = dock.locator('.voice-button.mic')
  const join = async () => {
    await dock.getByRole('button', { name: 'Join voice' }).click()
    await dock.getByRole('button', { name: 'Leave voice' }).waitFor()
    await expect.poll(() => hub.voice.peopleIn(room.id).length).toBe(1)
    // Its buttons have glided to where they stand.
    await expect.poll(() => dock.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations === 1).length)).toBe(0)
  }
  await dock.getByRole('button', { name: 'Join voice' }).waitFor()
  return {
    context, page, dock, mic, join,
    row: dock.locator('.hold-sentence'), controls: dock.locator('.voice-controls'),
    hold: dock.getByRole('button', { name: 'Hold', exact: true }), resume: dock.getByRole('button', { name: 'Resume', exact: true }),
    sent: () => page.evaluate(() => (window as unknown as { sent: string[] }).sent.splice(0).map((x) => JSON.parse(x))),
  }
}

for (const view of ['phone', 'computer'] as const) {
  test.skipIf(!chrome)(`${view}: in an extension's room Hold has its place over the controls, nothing moves, and words never sent land in the box the extension names`, async () => {
    const { context, page, dock, mic, join, controls, hold, resume, sent } = await open(view, { 'fixture.bubble': room.id, 'fixture.box': demo.thread.id })
    const before = await box(controls)
    await join()
    expect(await box(controls)).toEqual(before)
    expect(await hold.count()).toBe(0)
    await dock.locator('.call-speed').waitFor()
    const line = () => controls.locator(':scope > button').evaluateAll((all) => all.map((b) => { const { x, y, width, height } = b.getBoundingClientRect(); return { x, y, width, height } }))
    const five = await line(), size = view === 'phone' ? 48 : 56
    expect(five.map(({ y, width, height }) => [y, width, height])).toEqual(Array(5).fill([five[0]!.y, size, size]))
    expect(five.every((b, i) => b.x >= before.x + 12 && b.x + size <= before.x + before.width - 12 && (!i || b.x >= five[i - 1]!.x + size + 8))).toBe(true)
    expect(await dock.locator('.call-speed').evaluate((el) => getComputedStyle(el).borderRadius)).toBe('50%')
    await says('Move the hours')
    await hold.waitFor()
    const place = await box(hold), middle = await box(controls)
    expect(middle).toEqual(before)
    expect(await line()).toEqual(five)
    // For a thumb: as large as on a talk's screen, in the middle, right over the others.
    expect([place.width, place.height]).toEqual([220, 56])
    expect(place.x + place.width / 2).toBeCloseTo(middle.x + middle.width / 2, 0)
    expect(middle.y - (place.y + place.height)).toBe(12)
    await sent()
    await hold.click()
    await resume.waitFor()
    expect([await box(resume), await box(controls), await line()]).toEqual([place, before, five])
    expect(await mic.getAttribute('aria-label')).toBe('Unmute')
    await expect.poll(() => page.evaluate(() => (window as unknown as { sent: string[] }).sent.length)).toBe(2)
    expect(await sent()).toMatchObject([{ op: 'keep', on: true }, { op: 'state', self_mute: true }])
    // The last word is heard late, and Resume opens the microphone in the same press; so does the crossed one.
    await says('Move the hours up')
    await resume.click()
    await hold.waitFor()
    expect(await mic.getAttribute('aria-label')).toBe('Mute')
    expect(await sent()).toMatchObject([{ op: 'keep', on: false }, { op: 'state', self_mute: false }])
    await hold.click()
    await resume.waitFor()
    await mic.click()
    await hold.waitFor()
    // Sent: the button goes, its place stays.
    await says('')
    await hold.waitFor({ state: 'detached' })
    expect(await box(controls)).toEqual(before)
    // His turn ended as he pressed Hold: nothing is held, and his microphone is as it was before the press.
    for (const was of ['Mute', 'Unmute']) {
      if (await mic.getAttribute('aria-label') !== was) await mic.click()
      await says('Move the hours')
      await sent()
      await hold.click()
      await resume.waitFor()
      expect(await mic.getAttribute('aria-label')).toBe('Unmute')
      // Muted is told only once the last sound is out.
      await expect.poll(() => page.evaluate(() => (window as unknown as { sent: string[] }).sent.length)).toBe(2)
      await sent()
      await says('')
      await resume.waitFor({ state: 'detached' })
      expect(await mic.getAttribute('aria-label')).toBe(was)
      expect(await sent()).toMatchObject([{ op: 'keep', on: false }, { op: 'state', self_mute: was === 'Unmute' }])
    }
    await mic.click()
    await says('Ask about the')
    await hold.click()
    await resume.waitFor()
    await dock.getByRole('button', { name: 'Leave voice' }).click()
    await dock.getByRole('button', { name: 'Join voice' }).waitFor()
    expect(await page.locator('.hold-sentence button').count()).toBe(0)
    // Hold muted for the hold alone: this device is unmuted, as he left it.
    expect(await mic.getAttribute('aria-label')).toBe('Mute')
    await visit(page, `${origin}/#/c/${demo.thread.id}`)
    await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('Ask about the')
    await page.locator('.composer textarea').fill('')
    await context.close()
  }, 120_000)

  test.skipIf(!chrome)(`${view}: any other room is as ever until a bot there tells; then words never sent land in the room's own box`, async () => {
    const { context, page, dock, join, row, controls, hold, resume } = await open(view, {})
    const before = await box(controls)
    await join()
    expect(await row.count()).toBe(0)
    expect(await box(controls)).toEqual(before)
    await says('Move the')
    await hold.waitFor()
    const place = await box(controls)
    // From then on it keeps its place for the call.
    await says('')
    await hold.waitFor({ state: 'detached' })
    expect(await box(controls)).toEqual(place)
    await says('Ask about the')
    await hold.click()
    await resume.waitFor()
    // The bot leaves: people alone have no such row, and what he held is his to send. He is not live to them unasked.
    await there(false)
    await row.waitFor({ state: 'detached' })
    await there(true)
    expect(await box(controls)).toEqual(before)
    expect(await dock.locator('.voice-button.mic').getAttribute('aria-label')).toBe('Unmute')
    await page.getByRole('button', { name: 'Show chat' }).filter({ visible: true }).click()
    await expect.poll(() => page.locator('.voice-chat .composer textarea').inputValue()).toBe('Ask about the')
    await page.locator('.voice-chat .composer textarea').fill('')
    await context.close()
  }, 120_000)
}
