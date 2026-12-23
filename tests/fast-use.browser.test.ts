// Fast use (F111, Xipz: "many surfaces malfunction under real, fast use where Discord never breaks").
// The input surfaces driven as a hurried person drives them, on a phone as the app and on a desktop,
// in Chromium and WebKit (FOLD_ENGINE=webkit): taps spammed and landing during animations, a second
// send before the first is answered, the screen turned and the keyboard moved mid-gesture, and the
// network dropping and coming back. After each burst the surface must settle in one sane state: no
// errors thrown on the page, one message per send, no layers left behind or stacked, nothing stuck.
// A reusable pass: a new surface adds its burst here.

import type { Message } from 'discord.js'
import type { CDPSession, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src'
import { waitFor } from './helpers.ts'
import { appKeyboard, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

let f: Fold
let talkBot: { clientId: string; secret: string }
const said: Array<{ channel: string; content: string }> = []
const starts: Array<{ prompt: string | null; model: string | null }> = []

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await kimakiModel(f.demo)
  const guild = f.demo.kimaki.guild
  const kept = [...(await guild.commands.fetch()).values()].filter((c) => c.name !== 'new-session').map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, { name: 'new-session', description: 'Start a new session', options: [
    { name: 'prompt', description: 'Prompt', type: 3 }, { name: 'model', description: 'Model', type: 3, autocomplete: true }, { name: 'variant', description: 'Level', type: 3, autocomplete: true },
  ] }])
  f.demo.bot.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand() || i.commandName !== 'new-session') return
    starts.push({ prompt: i.options.getString('prompt'), model: i.options.getString('model') })
    await i.reply({ content: 'Session started.' })
  })
  f.demo.bot.on('messageCreate', (m: Message) => { if (!m.author.bot) said.push({ channel: m.channelId, content: m.content }) })
  // A Talk bot, so a thread can be talked to (Talk.tsx): its circle and call screen are a surface too.
  talkBot = await f.hub.store.addBot('talk')
  await f.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  await f.hub.reload()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// A microphone the page can open at once, many times: a tone, as voice-hold's.
function microphone() {
  let source: MediaStream | undefined
  const streams: MediaStream[] = []
  navigator.mediaDevices.getUserMedia = async () => {
    if (!source) {
      const audio = new AudioContext(), osc = audio.createOscillator(), out = audio.createMediaStreamDestination()
      osc.connect(out); osc.start(); await audio.resume(); source = out.stream
    }
    const s = source.clone()
    streams.push(s)
    return s
  }
  ;(window as unknown as { micLive: () => number }).micLive = () => streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length
  // An audio worklet's script is fetched without the page's headers: it is fetched as the page does.
  if (typeof AudioWorklet !== 'undefined') {
    const add = AudioWorklet.prototype.addModule
    AudioWorklet.prototype.addModule = async function (url: string | URL, options?: WorkletOptions) {
      const text = await (await fetch(url)).text()
      return add.call(this, URL.createObjectURL(new Blob([text], { type: 'text/javascript' })), options)
    }
  }
}

type Mode = 'phone' | 'desktop'
// `browser`: a phone's browser, not the app (the app's call goes through its native side, which the fold has not).
async function open(mode: Mode, where: string, { browser = false } = {}) {
  const p = await f.page(mode, { theme: 'dark' }, mode === 'phone' && !browser ? { ios: true } : {})
  p.on('crash', () => console.log('PAGE CRASHED'))
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.context().addInitScript(microphone)
  const errors: string[] = []
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  // Uncaught errors only: a console's network noise (a dropped connection, WebKit's fold refusing the
  // event socket its cookie cannot ride) is not the page breaking.
  await f.go(p, where)
  await p.locator('.composer textarea').first().waitFor()
  await p.waitForTimeout(400)
  // Raw touches need Chromium's CDP; WebKit's phone taps go through its touchscreen.
  const cdp: CDPSession | null = mode === 'phone' && engine === 'chromium' ? await p.context().newCDPSession(p) : null
  // A tap where `selector` is now, as a finger (phone) or a click (desktop); never waits for it to be still.
  const tap = async (selector: string) => {
    const el = p.locator(selector).first()
    if (!(await el.count())) return false
    const b = await el.boundingBox({ timeout: 500 }).catch(() => null)
    if (!b) return false
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else if (mode === 'phone') await p.touchscreen.tap(at.x, at.y)
    else await p.mouse.click(at.x, at.y)
    return true
  }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => cdp!.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
  return { p, tap, touch, errors }
}

// What must hold once a burst has settled.
async function settled(p: Page, errors: string[], what: string) {
  await p.waitForTimeout(1200)
  const state = await p.evaluate(() => ({
    layers: document.querySelectorAll('.sheet-layer').length,
    leaving: document.querySelectorAll('.sheet-layer .sheet.leaving, .sheet-layer.leaving').length,
    box: Boolean(document.querySelector('.composer textarea')),
    inert: [...document.querySelectorAll('[inert], #root[aria-hidden]')].filter((el) => !el.closest('.sheet-layer')).map((el) => el.className).slice(0, 3),
    stuckNav: document.documentElement.hasAttribute('data-nav-pop'),
  }))
  expect.soft(errors, `${what}: errors on the page`).toEqual([])
  expect.soft(state.layers, `${what}: sheets left open`).toBeLessThanOrEqual(1)
  expect.soft(state.leaving, `${what}: sheets stuck leaving`).toBe(0)
  expect.soft(state.box, `${what}: the box is there`).toBe(true)
  expect.soft(state.stuckNav, `${what}: a pop left the page passing touches through`).toBe(false)
  errors.length = 0
  return state
}

const count = (content: string) => said.filter((s) => s.content === content).length

for (const mode of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${mode}: a send pressed again and again goes once`, async () => {
    const { p, tap, errors } = await open(mode, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    for (const n of [1, 2]) {
      const text = `${mode} double send ${n} ${Date.now()}`
      await box.fill(text)
      if (n === 1) for (let i = 0; i < 5; i++) await box.press('Enter')
      else if (!(await p.locator('.composer button[aria-label="Send"]').count())) continue // a desktop has no Send button, as Discord's
      else for (let i = 0; i < 5; i++) await tap('.composer button[aria-label="Send"]')
      await expect.poll(() => count(text), { timeout: 8000 }).toBeGreaterThanOrEqual(1)
      await p.waitForTimeout(1500)
      expect.soft(count(text), `${mode}: ${n === 1 ? 'Enter' : 'Send'} x5 sent it ${count(text)} times`).toBe(1)
      expect.soft(await box.inputValue()).toBe('')
    }
    await settled(p, errors, `${mode} double send`)
    await p.context().close()
  }, 90_000)

  test.skipIf(!behaviour)(`${mode}: the + menu tapped fast and during its motion settles open or shut`, async () => {
    const { p, tap, errors } = await open(mode, `#/c/${f.demo.thread.id}`)
    const plus = '.composer .icon-button.attach'
    for (const n of [3, 4, 7]) {
      for (let i = 0; i < n; i++) { await tap(plus); await p.waitForTimeout(25) }
      const s = await settled(p, errors, `${mode} + x${n}`)
      const shown = await p.evaluate(() => Boolean(document.querySelector('.sheet-layer, .attach-sheet.open, .footer.drawer, .attach-sheet:not([hidden])')))
      const said = await p.locator(plus).first().getAttribute('aria-expanded')
      expect.soft(String(shown), `${mode} + x${n}: what shows and what + says agree (layers ${s.layers})`).toBe(String(said === 'true'))
      // Shut it again for the next burst.
      if (said === 'true') { await tap(plus); await p.waitForTimeout(700) }
    }
    await settled(p, errors, `${mode} + end`)
    await p.context().close()
  }, 90_000)

  test.skipIf(!behaviour)(`${mode}: the slash list typed and deleted fast, and a row taken twice, runs once`, async () => {
    const { p, tap, errors } = await open(mode, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    await box.focus()
    for (let i = 0; i < 8; i++) { await p.keyboard.type('/'); await p.keyboard.press('Backspace') }
    await p.keyboard.type('/')
    await p.locator('.palette.commands').waitFor()
    expect.soft(await p.locator('.palette.commands').count(), `${mode}: one list`).toBe(1)
    await p.keyboard.press('Backspace')
    await p.locator('.palette.commands').waitFor({ state: 'detached' })
    await box.fill('/pins')
    await p.locator('.palette.commands [role=option]').first().waitFor()
    for (let i = 0; i < 3; i++) await tap('.palette.commands [role=option]')
    await p.waitForTimeout(800)
    const cards = await p.locator('.sheet-layer, .command-card, .vocorum-card').count()
    expect.soft(cards, `${mode}: /pins taken three times opens one thing`).toBeLessThanOrEqual(1)
    await p.keyboard.press('Escape')
    await settled(p, errors, `${mode} slash`)
    await p.context().close()
  }, 90_000)

  // Xipz, 15 Dec: "infinite loop where the last character ... is restored". A keyboard on the glass sends
  // edits and no Backspace key; one held down takes a word at a time, and its delete repeats on an empty box.
  test.skipIf(!behaviour)(`${mode}: a slash query deleted on the on-screen keyboard stays deleted`, async () => {
    const { p, errors } = await open(mode, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    await box.focus()
    const edit = (command: string, value?: string) => box.evaluate(async (_, [command, value]) => {
      document.execCommand(command!, false, value)
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    }, [command, value] as const)
    for (const query of ['/', '/i', '/inv', '/invite', '/invite ', '/pins', '/nothing-here']) {
      for (const char of query) await edit('insertText', char)
      expect.soft(await box.inputValue(), `${mode} ${query}: typed`).toBe(query)
      expect.soft(await box.evaluate((el) => el === document.activeElement), `${mode} ${query}: the box keeps its keyboard`).toBe(true)
      for (let left = query.length - 1; left >= 0; left--) {
        await edit('delete')
        expect.soft(await box.inputValue(), `${mode} ${query}: deleted to ${left}`).toBe(query.slice(0, left))
      }
      for (let i = 0; i < 3; i++) await edit('delete')
      await p.waitForTimeout(400)
      expect.soft(await box.inputValue(), `${mode} ${query}: stays empty`).toBe('')
      for (const char of query) await edit('insertText', char)
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, el.value.length))
      if (query.length > 1) await edit('delete')
      expect.soft(await box.inputValue(), `${mode} ${query}: a word taken`).toBe('/')
      await edit('delete')
      await p.waitForTimeout(400)
      expect.soft(await box.inputValue(), `${mode} ${query}: the slash after a word`).toBe('')
    }
    expect.soft(await p.locator('.palette.commands').count(), `${mode}: no list left`).toBe(0)
    await settled(p, errors, `${mode} slash deleted`)
    await p.reload()
    await box.waitFor()
    expect.soft(await box.inputValue(), `${mode}: nothing kept`).toBe('')
    await p.context().close()
  }, 90_000)

  test.skipIf(!behaviour)(`${mode}: the model pill tapped fast opens one picker, and a picked start sent twice starts one thread`, async () => {
    const { p, tap, errors } = await open(mode, `#/c/${f.demo.kimaki.id}`)
    const pill = '.new-thread-model .model-pill'
    await p.locator(pill).waitFor()
    for (let i = 0; i < 5; i++) { await tap(pill); await p.waitForTimeout(30) }
    await p.waitForTimeout(600)
    const layers = await p.locator('.sheet-layer').count()
    expect.soft(layers, `${mode}: pill x5 left ${layers} pickers`).toBeLessThanOrEqual(1)
    if (!layers) await tap(pill)
    await p.getByRole('menuitem', { name: /^Google/ }).first().click()
    await p.getByRole('menuitemradio', { name: /Gemini 4 Pro/ }).first().click()
    await expect.poll(() => p.locator(pill).innerText()).toContain('Gemini 4 Pro')
    const text = `${mode} fast start ${Date.now()}`
    const box = p.locator('.composer textarea').first()
    await box.fill(text)
    for (let i = 0; i < 4; i++) await box.press('Enter')
    await expect.poll(() => starts.filter((s) => s.prompt === text).length, { timeout: 8000 }).toBeGreaterThanOrEqual(1)
    await p.waitForTimeout(1500)
    expect.soft(starts.filter((s) => s.prompt === text).length, `${mode}: started ${starts.filter((s) => s.prompt === text).length} threads`).toBe(1)
    expect.soft(count(text), `${mode}: and no plain message as well`).toBe(0)
    await settled(p, errors, `${mode} model pill`)
    await p.context().close()
  }, 90_000)

  test.skipIf(!behaviour)(`${mode}: a send while the network drops and comes back goes once`, async () => {
    const { p, errors } = await open(mode, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    const text = `${mode} flap ${Date.now()}`
    await box.fill(text)
    await p.context().setOffline(true)
    await box.press('Enter')
    for (let i = 0; i < 3; i++) { await p.waitForTimeout(250); await p.context().setOffline(i % 2 === 1); }
    await p.context().setOffline(false)
    await expect.poll(() => count(text), { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    await p.waitForTimeout(2500)
    expect.soft(count(text), `${mode}: sent ${count(text)} times`).toBe(1)
    // His own messages only: the demo bot answers "Got it: <text>".
    const shown = await p.locator('.chat-history .message.you').filter({ hasText: text }).count()
    expect.soft(shown, `${mode}: shown ${shown} times`).toBe(1)
    await settled(p, errors, `${mode} flap`)
    await p.context().close()
  }, 90_000)
}

// Holds and drags need raw touches: Chromium only.
test.skipIf(!behaviour || engine !== 'chromium')('phone: the mic tapped fast, held and let go fast, and binned twice leaves nothing recording', async () => {
  const { p, tap, touch, errors } = await open('phone', `#/c/${f.demo.thread.id}`)
  const mic = '.composer [aria-label="Record a voice message"]'
  await p.locator(mic).waitFor()
  const notes = () => p.locator('.voice-message').count()
  const before = await notes()
  for (let i = 0; i < 6; i++) { await tap(mic); await p.waitForTimeout(20) }
  await settled(p, errors, 'mic taps')
  const b = (await p.locator(mic).boundingBox())!
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  for (let i = 0; i < 4; i++) { await touch('touchStart', at); await p.waitForTimeout(60 + i * 40); await touch('touchEnd') }
  await p.waitForTimeout(1500)
  expect.soft(await p.locator('.recording-label').count(), 'short holds: no recording left').toBe(0)
  // Hold, lock, and the bin tapped twice at once.
  await touch('touchStart', at)
  await p.locator('.rec-lock').waitFor()
  for (let i = 1; i <= 8; i++) { await touch('touchMove', { x: at.x, y: at.y - i * 18 }); await p.waitForTimeout(16) }
  await touch('touchEnd')
  const bin = p.getByRole('button', { name: 'Discard voice message' })
  await bin.waitFor()
  await tap('.composer [aria-label="Discard voice message"]')
  await tap('.composer [aria-label="Discard voice message"]')
  await p.waitForTimeout(1500)
  expect.soft(await p.locator('.recording-label').count(), 'binned: no recording left').toBe(0)
  expect.soft(await p.locator(mic).count(), 'binned: the mic is back').toBe(1)
  await expect.poll(() => p.evaluate(() => (window as unknown as { micLive: () => number }).micLive()), { timeout: 8000 }).toBe(0)
  expect.soft(await notes(), 'no note from a bin').toBeLessThanOrEqual(before + 4)
  await settled(p, errors, 'mic')
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour || engine !== 'chromium')('phone: the screen turned and the keyboard moved while the + menu and a sheet move', async () => {
  const { p, tap, errors } = await open('phone', `#/c/${f.demo.thread.id}`)
  const plus = '.composer .icon-button.attach'
  for (let i = 0; i < 3; i++) {
    await tap(plus)
    await p.setViewportSize({ width: 844, height: 390 })
    await appKeyboard(p, i % 2 ? 300 : 0)
    await p.waitForTimeout(80)
    await p.setViewportSize({ width: 390, height: 844 })
    await tap(plus)
    await appKeyboard(p, 0)
  }
  await settled(p, errors, 'turned with +')
  const fits = await p.evaluate(() => { const r = document.querySelector('.composer')!.getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.top >= 0 && r.right <= innerWidth + 1 })
  expect.soft(fits, 'the box is on the screen').toBe(true)
  // A message's sheet opened by a hold, the screen turned as it rises, then shut by a tap on the dim.
  const m = (await p.locator('.chat-history .message').last().boundingBox())!
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: m.x + 60, y: m.y + 12 }] })
  await p.waitForTimeout(550)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.setViewportSize({ width: 844, height: 390 })
  await p.waitForTimeout(60)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 80 }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  const s = await settled(p, errors, 'turned with a sheet')
  expect.soft(s.layers, 'the sheet went').toBe(0)
  await p.context().close()
}, 90_000)

// The talk (Talk.tsx, CallBubble.tsx): the circle tapped during its fan-out, dragged while fanned, the call
// screen opened and shut while an answer streams in, and Stop pressed again and again.
// Chromium only: the fold's WebKit cannot open the talk room (its sockets go without the session
// cookie, see fold-kit), and its Linux build has no audio device (its page dies playing the call).
const talks = behaviour && engine === 'chromium'
for (const mode of ['phone', 'desktop'] as const) {
  const start = async () => {
    const o = await open(mode, `#/c/${f.demo.thread.id}`, { browser: true })
    const { p } = o
    await p.locator('.message').last().waitFor()
    await p.getByRole('button', { name: `Talk to ${f.demo.thread.name}` }).click()
    await p.locator('.call-bubble-face').waitFor()
    await waitFor(() => (f.hub.voice.talkOwner(f.demo.thread.id) ? true : undefined))
    await p.waitForTimeout(500)
    return o
  }
  // One of: the circle (folded or fanned, and its face says which), or the call screen; never both, never neither.
  const one = (p: Page) => p.evaluate(() => {
    const bubble = document.querySelector<HTMLElement>('.call-bubble'), screen = document.querySelector('.talk-screen')
    const face = bubble?.querySelector('.call-bubble-face')
    const open = bubble?.dataset['open'] === 'true'
    return {
      bubbles: document.querySelectorAll('.call-bubble').length, screens: document.querySelectorAll('.talk-screen').length,
      agree: !face || face.getAttribute('aria-expanded') === String(open),
      inView: !bubble || (() => { const r = face!.getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 })(),
      moving: bubble ? 'moving' in bubble.dataset || 'dragging' in bubble.dataset : false,
    }
  })
  const sane = async (p: Page, what: string) => {
    await p.waitForTimeout(900)
    const s = await one(p)
    expect.soft(s.bubbles + s.screens, `${what}: circle or screen, exactly one`).toBe(1)
    expect.soft(s.agree, `${what}: the face says what the circle shows`).toBe(true)
    expect.soft(s.inView, `${what}: the circle is on the screen`).toBe(true)
    expect.soft(s.moving, `${what}: the circle has come to rest`).toBe(false)
    return s
  }
  const stopTalk = async (p: Page) => {
    if (await p.locator('.talk-screen').count()) await p.locator('.talk-screen-stop').click()
    else {
      if ((await p.locator('.call-bubble').getAttribute('data-open')) !== 'true') await p.locator('.call-bubble-face').click()
      await p.getByRole('button', { name: 'Stop talking' }).last().click()
    }
    await waitFor(() => (f.hub.voice.talkOwner(f.demo.thread.id) === undefined ? true : undefined))
  }

  test.skipIf(!talks)(`${mode}: the talk circle tapped during its fan-out and fold settles in one state`, async () => {
    const { p, tap, errors } = await start()
    for (const n of [2, 3, 5]) {
      for (let i = 0; i < n; i++) { await tap('.call-bubble-face, .talk-screen [aria-label="Minimise"]'); await p.waitForTimeout(40) }
      await sane(p, `${mode} talk tapped x${n}`)
      if (await p.locator('.talk-screen').count()) await p.getByRole('button', { name: 'Minimise' }).click()
      await p.waitForTimeout(400)
    }
    await stopTalk(p)
    await settled(p, errors, `${mode} talk taps`)
    await p.context().close()
  }, 90_000)

  test.skipIf(!talks)(`${mode}: the talk circle dragged while fanned folds and rests at a side`, async () => {
    const { p, errors } = await start()
    const face = p.locator('.call-bubble-face')
    await face.click()
    await expect.poll(() => p.locator('.call-bubble').getAttribute('data-open')).toBe('true')
    // Right away, as the buttons fan out, and again once they are out.
    for (const wait of [30, 500]) {
      if (wait === 500) { await face.click(); await p.waitForTimeout(wait) }
      const b = (await face.boundingBox())!
      const w = p.viewportSize()!.width
      await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
      await p.mouse.down()
      for (let i = 1; i <= 8; i++) { await p.mouse.move(b.x + b.width / 2 - (i * (w * 0.7)) / 8, b.y + b.height / 2 - i * 10); await p.waitForTimeout(16) }
      await p.mouse.up()
      const s = await sane(p, `${mode} dragged while fanned (${wait} ms)`)
      expect.soft(s.bubbles, 'the circle is still there').toBe(1)
      expect.soft(await p.locator('.call-bubble').getAttribute('data-open'), 'a drag folds the fan').toBeNull()
      // The buttons go with the face: none left out where it was.
      const stray = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.call-bubble-actions button')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && getComputedStyle(x).visibility !== 'hidden' && Number(getComputedStyle(x).opacity) > 0.05 }).length)
      expect.soft(stray, `${mode} dragged while fanned (${wait} ms): buttons left showing`).toBe(0)
      // Dragged back for the next round.
      const c = (await face.boundingBox())!
      await p.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
      await p.mouse.down()
      for (let i = 1; i <= 8; i++) { await p.mouse.move(c.x + c.width / 2 + (i * (w * 0.7)) / 8, c.y + c.height / 2); await p.waitForTimeout(16) }
      await p.mouse.up()
      await p.waitForTimeout(800)
    }
    await stopTalk(p)
    await settled(p, errors, `${mode} talk drag`)
    await p.context().close()
  }, 90_000)

  test.skipIf(!talks)(`${mode}: the call screen opened and shut while an answer streams in shows the answer once, whole`, async () => {
    const { p, errors } = await start()
    const turn = `${mode} what is left ${Date.now()}`
    const res = await fetch(`${f.hub.localUrl}/hub/talk/messages`, { method: 'POST', headers: { authorization: `Bot ${talkBot.clientId}:${talkBot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: f.demo.thread.id, user_id: f.owner, content: turn, nonce: `turn-${Date.now()}` }) })
    expect(res.status).toBe(200)
    await p.locator('.message', { hasText: turn }).last().waitFor()
    const words = ['Two things are left.', 'The notes need a last read.', 'The iPad build has to pass.', 'Then it can go out.']
    const m = await f.demo.thread.send(words[0]!)
    let text = words[0]!
    const face = p.locator('.call-bubble-face')
    for (let i = 1; i < 12; i++) {
      text = `${text} ${words[i % words.length]}`
      const edit = m.edit(text)
      // Open (two taps), shut, again: while the edits land.
      if (await p.locator('.talk-screen').count()) await p.getByRole('button', { name: 'Minimise' }).click({ timeout: 2000 }).catch(() => {})
      else { await face.click({ timeout: 2000 }).catch(() => {}); await face.click({ timeout: 2000 }).catch(() => {}) }
      await edit
      await p.waitForTimeout(60)
    }
    if (!(await p.locator('.talk-screen').count())) {
      if ((await p.locator('.call-bubble').getAttribute('data-open')) !== 'true') await face.click()
      await face.click()
    }
    const screen = p.locator('.talk-screen')
    await screen.waitFor()
    // The demo bot also answers his turn ("Got it: …"): the streamed message must be in it whole, once.
    const said = async () => { const t = (await screen.locator('.talk-said').last().textContent()) ?? ''; return t.split(text).length - 1 + (t.includes(`${text} ${words[0]}`) ? 10 : 0) }
    await expect.poll(said, { timeout: 8000 }).toBe(1)
    expect.soft(await screen.locator('.talk-said').count(), 'one answer shown').toBe(1)
    expect.soft(await screen.locator('.figure-words').textContent(), 'his turn is the one heard').toContain(turn)
    await sane(p, `${mode} streaming`)
    await stopTalk(p)
    await settled(p, errors, `${mode} talk stream`)
    await p.context().close()
  }, 90_000)

  test.skipIf(!talks)(`${mode}: Stop pressed again and again ends the talk once, and a new talk starts clean`, async () => {
    for (const where of ['circle', 'screen'] as const) {
      const { p, tap, errors } = await start()
      const face = p.locator('.call-bubble-face')
      await face.click()
      await expect.poll(() => p.locator('.call-bubble').getAttribute('data-open')).toBe('true')
      let target = '.call-bubble-actions [aria-label="Stop talking"]'
      if (where === 'screen') { await face.click(); await p.locator('.talk-screen').waitFor(); target = '.talk-screen-stop' }
      // Fanned out: on its way, Stop is still under the face, and a press there opens the call screen.
      else await expect.poll(() => p.locator('.call-bubble-actions').evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
      for (let i = 0; i < 6; i++) { await tap(target); await p.waitForTimeout(15) }
      await expect.poll(() => p.locator('.call-bubble, .talk-screen').count(), { timeout: 8000 }).toBe(0)
      await waitFor(() => (f.hub.voice.talkOwner(f.demo.thread.id) === undefined ? true : undefined))
      await p.waitForTimeout(1200)
      expect.soft(f.hub.voice.talkOwner(f.demo.thread.id), `${mode} ${where}: no talk opened again`).toBeUndefined()
      const talk = p.getByRole('button', { name: `Talk to ${f.demo.thread.name}` })
      expect.soft(await talk.count(), `${mode} ${where}: the header offers Talk again`).toBe(1)
      expect.soft(await p.evaluate(() => navigator.mediaSession.metadata), `${mode} ${where}: off the lock screen`).toBeNull()
      // Stop spam on the header button too, which is the talk's own off switch.
      await talk.click()
      await p.locator('.call-bubble-face').waitFor()
      await waitFor(() => (f.hub.voice.talkOwner(f.demo.thread.id) ? true : undefined))
      for (let i = 0; i < 5; i++) { await tap('.chat-header .talk-button'); await p.waitForTimeout(15) }
      await p.waitForTimeout(1500)
      const on = Boolean(f.hub.voice.talkOwner(f.demo.thread.id)), shown = await p.locator('.call-bubble, .talk-screen').count()
      expect.soft(String(on), `${mode} ${where}: the hub and the page agree after the header x5 (hub ${on}, shown ${shown})`).toBe(String(shown > 0))
      if (on) await stopTalk(p)
      await settled(p, errors, `${mode} stop x6 (${where})`)
      await p.context().close()
    }
  }, 120_000)
}
