// A buttons message the owner answered, in headless Chromium. Kimaki edits it after a click to one
// line, `-# clicked "<label>"`, and drops the buttons; in their place one line: a tick in the pressed
// button's colour, "Chose", the label, and when. Pressed, a button shows the ring and the others cannot be pressed
// (how they look meanwhile: press-one.browser.test.ts); not answered in time, a red line says so.
//
// CHOSEN_DIST   another build's web/dist, drawn with the same data for pairs (checks skipped)
// HUB_SCREENSHOTS  the folder for stills: <stage>-<scene>-<width>.png (default: hub-screenshots in the temp dir)
// CHOSEN_STAGE  the stage name in the stills (default: branch)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { Client, GatewayIntentBits, type Message, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const other = process.env['CHOSEN_DIST']
const webDir = other || path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const stage = process.env['CHOSEN_STAGE'] ?? 'branch'
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))

const button = (custom_id: string, label: string, style = 2) => ({ type: 2, style, label, custom_id })
const ASK = 'The docs overhaul is ready. Publish it to the public site now?'
const ROW = [{ type: 1, components: [button('agent-ui:a1:0', 'Approve and publish', 1), button('agent-ui:a1:1', 'Hold for review'), button('agent-ui:a1:2', 'Discard', 4)] }]
const CLICKED = '-# clicked "Approve and publish"'

let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, bot: Client
let channel: TextChannel, url = '', ask: Message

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
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'publish' } })).id
  channel = (await bot.channels.fetch(id)) as TextChannel
  await channel.send('Rebuilt the docs site and checked every link.')
  url = `${owner.origin}/#/c/${id}`
  browser = await chromium.launch({ executablePath })
}, 120_000)
afterAll(async () => { await browser?.close(); await bot?.destroy(); await t?.cleanup() })

async function open(width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', viewport: { width, height }, reducedMotion: 'reduce', locale: 'en-GB' })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(new URL(url).origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing(`chosen ${width}`))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, url)
  await p.evaluate(() => document.fonts.ready)
  return p
}

// A button's fill against a theme colour (a success button's --success-button, a danger button's
// --danger-fill), in the Vocorum theme and in Dark.
const fills = (b: Locator, token: string, property: 'backgroundColor' | 'color' = 'backgroundColor') => b.evaluate((el, [token, property]) => ['vocorum', 'dark'].map((theme) => {
  const root = document.documentElement
  if (theme === 'dark') root.dataset['theme'] = 'dark'
  const probe = document.createElement('div')
  probe.style.background = `var(${token})`
  document.body.append(probe)
  const pair = [getComputedStyle(el)[property], getComputedStyle(probe).backgroundColor]
  probe.remove()
  delete root.dataset['theme']
  return pair
}), [token, property] as const)
const greens = (b: Locator) => fills(b, '--success-button')
/** The same colour a fifth darker: how a button looks from the press until its answer. */
const pressedFill = (b: Locator, token: string) => b.evaluate((el, token) => {
  const probe = document.createElement('div')
  probe.style.background = `color-mix(in srgb, var(${token}), #000 20%)`
  document.body.append(probe)
  const pair = [getComputedStyle(el).backgroundColor, getComputedStyle(probe).backgroundColor]
  probe.remove()
  return pair
}, token)

const shoot = async (p: Page, scene: string, width: number) => {
  fs.mkdirSync(shots, { recursive: true })
  await p.mouse.move(0, 0)
  await p.waitForTimeout(300)
  await p.screenshot({ path: path.join(shots, `${stage}-${scene}-${width}.png`), animations: 'disabled', caret: 'hide' })
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  check(`an answered buttons message shows one line in place of its buttons: a tick in the pressed button's colour, Chose, the label and when, at ${width}px`, async () => {
    ask = await channel.send({ content: ASK, components: ROW } as never)
    const p = await open(width, height)
    const line = p.locator(`#m-${ask.id}`)
    await line.getByRole('button', { name: 'Hold for review' }).waitFor()
    await shoot(p, 'asked', width)
    // The bot's edit after the click: one line, no buttons.
    await ask.edit({ content: CLICKED, components: [] })
    const clicked = line.locator('.clicked-marker')
    await clicked.waitFor()
    await shoot(p, 'answered', width)
    // The chosen button (look B): a tick in the pressed button's colour, "Chose", the label bright, and when; no box.
    expect(await clicked.innerText()).toMatch(/^Chose\s+Approve and publish\s+\d{1,2}:\d{2}/)
    expect(await clicked.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(24)
    expect(await clicked.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).boxShadow])).toEqual(['rgba(0, 0, 0, 0)', 'none'])
    for (const [tick, accent] of await fills(clicked.locator('svg'), '--accent', 'color')) expect(tick).toBe(accent)
    expect(await line.locator('.action-row').count()).toBe(0)
    expect(await line.innerText()).not.toContain(ASK)
    await p.context().close()
  }, 90_000)
}

// Answered on another device too: the line that comes is shorter than the buttons were, and the chat above came down by
// that much at once. Further up the row folds from its height with the buttons. As the newest message it is part of the
// way the chat comes down as one, so its height is given up at once and what he sees starts where it stood.
for (const newest of [false, true]) check(`the room the buttons had is given up in one move, not at once: ${newest ? 'the newest message' : 'one further up'}`, async () => {
  const go = await channel.send({ content: '', components: [{ type: 1, components: [button('fold:1', 'Go on', 1), button('fold:2', 'Wait')] }] } as never)
  if (!newest) await channel.send('And one more line under it.')
  const p = await open(390, 844)
  const line = p.locator(`#m-${go.id}`)
  await line.getByRole('button', { name: 'Go on' }).waitFor()
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.waitForTimeout(600)
  // Held where it starts, so the first frame is what is measured.
  await p.evaluate(() => {
    const animate = Element.prototype.animate, held: Animation[] = []
    Object.assign(window, { held })
    Element.prototype.animate = function (this: Element, ...how: Parameters<typeof animate>) {
      const a = animate.apply(this, how)
      if (this.closest('.chat-history')) { a.pause(); held.push(a) }
      return a
    }
  })
  const stands = () => line.evaluate((el) => ({ top: Math.round(el.getBoundingClientRect().top), tall: (el as HTMLElement).offsetHeight }))
  const asked = await stands()
  await go.edit({ content: '-# clicked "Go on"', components: [] })
  await line.locator('.clicked-marker').waitFor()
  await p.waitForTimeout(100)
  const start = await stands(), folds = await line.evaluate((el) => el.getAnimations().filter((a) => a.id === 'answered').map((a) => Number(a.effect!.getTiming().duration)))
  expect(Math.abs(start.top - asked.top), 'the row starts where it stood').toBeLessThanOrEqual(1)
  expect(folds).toEqual(newest ? [] : [180])
  if (!newest) expect(start.tall).toBe(asked.tall)
  await p.evaluate(() => { for (const a of (window as unknown as { held: Animation[] }).held) if (a.playState === 'paused') a.finish() })
  await p.waitForTimeout(100)
  const end = await stands()
  expect(end.tall).toBeLessThan(asked.tall)
  // At the end of the chat what is above comes down by what the row gave up.
  if (newest) expect(Math.abs(end.top - asked.top - (asked.tall - end.tall))).toBeLessThanOrEqual(1)
  await p.context().close()
}, 60_000)

/** How far the ring is from the middle of its button, with the words out of it. */
const ringOff = (b: Locator) => b.evaluate((el) => {
  const r = el.getBoundingClientRect(), d = el.querySelector('.waits-ring')!.getBoundingClientRect(), w = el.querySelector('.waits-words')!
  return Math.max(Math.abs(r.left + r.width / 2 - d.left - d.width / 2), Math.abs(r.top + r.height / 2 - d.top - d.height / 2), getComputedStyle(w).opacity === '0' ? 0 : 9)
})

for (const [width, height] of [[1440, 900], [440, 956]] as const) {
  check(`a press waits with the ring in the same button, and a bot that does not answer gets Discord's red line, at ${width}px`, async () => {
    const go = await channel.send({ content: '', components: [{ type: 1, components: [button('go:1', 'Phone ready, go', 3), button('go:2', 'Not yet')] }] } as never)
    const p = await open(width, height)
    const line = p.locator(`#m-${go.id}`)
    const b = line.locator('.action-row .button').first()
    await b.waitFor()
    // Discord's size: the label's width, 32 tall, 12 each side, 8 corners, on a phone too; its words are heavier there.
    const size = await b.evaluate((el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return [Math.round(r.height), s.paddingLeft, s.borderRadius, s.fontWeight] })
    expect(size).toEqual([32, '12px', '8px', width < 768 ? '600' : '500'])
    const wide = (await b.boundingBox())!.width
    expect(wide).toBeLessThan(160)
    // The bot's style 3 is the theme's green, at rest, pressed and disabled.
    for (const [fill, green] of await greens(b)) expect(fill).toBe(green)
    await b.click()
    // Waiting: the ring in place of the label, the button as wide as before.
    await line.locator('.waits-ring').waitFor()
    expect(await b.innerText()).toMatch(/^Phone ready, go/)
    expect((await b.boundingBox())!.width).toBe(wide)
    await expect.poll(() => ringOff(b)).toBeLessThanOrEqual(1)
    // The other button: disabled at once, dimmed only by a long wait; the pressed one stays pressed.
    const other = line.getByRole('button', { name: 'Not yet' })
    expect(await other.isDisabled()).toBe(true)
    await expect.poll(() => other.evaluate((el) => Number(getComputedStyle(el).opacity))).toBeLessThan(1)
    expect(Number(await b.evaluate((el) => getComputedStyle(el).opacity))).toBe(1)
    await expect.poll(async () => { const [fill, dark] = await pressedFill(b, '--success-button'); return fill === dark }).toBe(true)
    // Side by side, each as wide as its label.
    expect(Math.round((await other.boundingBox())!.y)).toBe(Math.round((await b.boundingBox())!.y))
    // No answer in time: the label is back and the line says so under the buttons.
    const failed = line.locator('.interaction-failed')
    await failed.waitFor({ timeout: 8000 })
    expect(await failed.innerText()).toMatch(/didn't respond in time$/)
    expect(await line.locator('.send-mark:not(.failed)').count()).toBe(0)
    expect(await b.isDisabled()).toBe(false)
    expect(await other.isDisabled()).toBe(false)
    await b.evaluate((el) => { (el as HTMLButtonElement).disabled = true })
    for (const [fill, green] of await greens(b)) expect(fill).toBe(green)
    await b.evaluate((el) => { (el as HTMLButtonElement).disabled = false })
    await shoot(p, 'unanswered', width)
    // One that never got to the bot: the same line in its place, with the reason, and no notice elsewhere.
    await p.route('**/client/interactions', (r) => r.fulfill({ status: 409, json: { message: 'The bot is not connected.' } }))
    await b.click()
    await expect.poll(() => failed.innerText()).toMatch(/The bot is not connected\.$/)
    expect([await failed.count(), await p.locator('.snackbar').count(), await b.isDisabled()]).toEqual([1, 0, false])
    await shoot(p, 'refused', width)
    await p.context().close()
  }, 60_000)
}

check('a green button and a red one keep the theme\'s green and red, never the accent: at rest, pressed, beside a press and after the bot\'s edit, in both themes', async () => {
  const pick = await channel.send({ content: 'Deploy the hotfix?', components: [{ type: 1, components: [button('pick:ok', 'Approve', 3), button('pick:no', 'Reject', 4)] }] } as never)
  const p = await open(390, 844)
  const line = p.locator(`#m-${pick.id}`)
  const ok = line.getByRole('button', { name: 'Approve' }), no = line.getByRole('button', { name: 'Reject' })
  await ok.waitFor()
  const accent = await p.evaluate(() => { const d = document.createElement('div'); d.style.background = 'var(--accent)'; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c })
  const colours = async (waits = false) => {
    if (waits) await expect.poll(async () => { const [fill, dark] = await pressedFill(ok, '--success-button'); return fill === dark }).toBe(true)
    else for (const [fill, green] of await fills(ok, '--success-button')) { expect(fill).toBe(green); expect(fill).not.toBe(accent) }
    for (const [fill, red] of await fills(no, '--danger-fill')) { expect(fill).toBe(red); expect(fill).not.toBe(accent) }
  }
  await colours()
  // Under the pointer or a finger each is a darker shade of its own colour: the red one was grey.
  for (const [b, token] of [[ok, '--success-button'], [no, '--danger-fill']] as const) {
    const at = (await b.boundingBox())!
    await p.mouse.move(at.x + 20, at.y + 12)
    await p.mouse.down()
    await expect.poll(async () => { const [fill, dark] = await pressedFill(b, token); return fill === dark }).toBe(true)
    await p.mouse.move(2, 2)
    await p.mouse.up()
  }
  // Pressed: the green one stays so and waits with the ring, the red one is disabled beside it and keeps its colour.
  await ok.click()
  await line.locator('.waits-ring').waitFor()
  expect(await no.isDisabled()).toBe(true)
  await colours(true)
  // The bot's edit: the same buttons, disabled, as bots do once answered.
  await pick.edit({ content: 'Deploy the hotfix?', components: [{ type: 1, components: [{ ...button('pick:ok', 'Approve', 3), disabled: true }, { ...button('pick:no', 'Reject', 4), disabled: true }] }] } as never)
  await expect.poll(() => ok.isDisabled()).toBe(true)
  await colours()
  // Kimaki's answer: the line in their place, its tick the green of the button pressed, in both themes.
  await pick.edit({ content: '-# clicked "Approve"', components: [] })
  const marker = line.locator('.clicked-marker')
  await marker.waitFor()
  for (const [tick, green] of await fills(marker.locator('svg'), '--success-button', 'color')) expect(tick).toBe(green)
  // Its words and its time stand on one line.
  const foot = (part: string) => marker.locator(part).evaluate((el) => { const at = document.createElement('i'); at.style.cssText = 'display:inline-block;width:0;height:0'; el.append(at); const y = at.getBoundingClientRect().bottom; at.remove(); return y })
  expect(Math.abs((await foot('.clicked-label')) - (await foot('.clicked-at')))).toBeLessThan(0.1)
  // A device that opens the chat later never saw the buttons: the same green, and the line stands there.
  const later = await open(1440, 900)
  const kept = later.locator(`#m-${pick.id} .clicked-marker`)
  await kept.waitFor()
  for (const [tick, green] of await fills(kept.locator('svg'), '--success-button', 'color')) expect(tick).toBe(green)
  expect(await kept.getAttribute('class')).not.toContain('arriving')
  await later.context().close()
  await p.context().close()
}, 60_000)

// Answered on another device, or a copy of the question he pressed: the line fades in and nothing in it plays a press.
check('the line fades in where the buttons stood, and its tick draws itself only where he pressed', async () => {
  const pick = await channel.send({ content: '', components: [{ type: 1, components: [button('move:ok', 'Go', 1), button('move:no', 'Wait')] }] } as never)
  const p = await open(440, 956)
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.locator(`#m-${pick.id} .action-row`).waitFor()
  await p.evaluate(() => document.addEventListener('animationstart', (e) => ((window as unknown as { moves: string[] }).moves ??= []).push(e.animationName)))
  await pick.edit({ content: '-# clicked "Go"', components: [] })
  await p.locator(`#m-${pick.id} .clicked-marker`).waitFor()
  const moves = () => p.evaluate(() => (window as unknown as { moves?: string[] }).moves ?? [])
  await expect.poll(moves).toContain('in-place')
  // Its first picture is not an empty place.
  expect(await p.locator(`#m-${pick.id} .clicked-marker`).evaluate((el) => {
    el.classList.remove('arriving'); void getComputedStyle(el).opacity; el.classList.add('arriving')
    const [move] = el.getAnimations(); move!.pause(); move!.currentTime = 0
    return Number(getComputedStyle(el).opacity)
  })).toBeGreaterThan(0.3)
  await p.evaluate(() => { (window as unknown as { moves: string[] }).moves.length = 0 })
  expect(await moves()).not.toContain('lit-sign')
  const here = await channel.send({ content: '', components: [{ type: 1, components: [button('here:ok', 'Go', 1), button('here:no', 'Wait')] }] } as never)
  await p.locator(`#m-${here.id} .button`).first().click()
  await here.edit({ content: '-# clicked "Go"', components: [] })
  await p.locator(`#m-${here.id} .clicked-marker`).waitFor()
  await expect.poll(moves).toContain('lit-sign')
  await p.context().close()
}, 60_000)
