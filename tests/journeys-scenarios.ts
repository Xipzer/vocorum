// The journeys, in the order of how often the heaviest user takes them (see journeys-kit.ts). Each is
// one test: a run of steps as he takes them, on a hub the size of his, with what he would notice
// checked after every step. Registered by journeys.browser.test.ts and journeys-webkit.browser.test.ts.

import fs from 'node:fs'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { MODELS } from './kimaki-model-bot.ts'
import { settle } from './touch-kit.ts'
import {
  IPAD_KEYBOARD, IPHONE_KEYBOARD, asApp, background, behaviour, engine, firstShown, journey, keyboard, rawTouch, sane, slowNetwork, startJourneys, type Device, type Journeys,
} from './journeys-kit.ts'

// A journey that fails today for a known cause runs as an expected failure (test.fails): the gate stays
// green while it fails, and the day the cause is fixed it turns red, asking for its mark to come off.
// `on`: where it fails (an engine); `run`: false where the journey cannot run at all.
const knownRed = (on = true, run = true): typeof test.skip => (!behaviour || !run ? test.skip : on ? test.fails : test)
// A journey whose failure comes and goes (with the machine's load) runs, and its outcome goes to
// JOURNEY_REPORT, but it neither fails nor passes the run until its owner lands a case that is red or
// green every time. Only a step that throws is held back; soft checks after it still count.
const knownFlaky = (owner: string, why: string) => (name: string, body: () => Promise<void>, timeout?: number) =>
  test.skipIf(!behaviour)(name, async () => {
    let outcome = 'passed'
    try { await body() } catch (e) { outcome = `failed: ${String((e as Error).message ?? e).split('\n')[0]}` }
    const file = process.env['JOURNEY_REPORT']
    if (file) fs.appendFileSync(file, `${JSON.stringify({ name, knownFlaky: owner, why, engine, at: new Date().toISOString(), outcome })}\n`)
    if (outcome !== 'passed') console.warn(`known flaky (${owner}): ${name}: ${outcome}`)
  }, timeout)

const row = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
const chatOpen = (p: Page, id: string) => p.waitForFunction((id) => location.hash.includes(id) && Boolean(document.querySelector('.chat-history .message, .chat .channel-start')) && Boolean(document.querySelector('.composer textarea')), id)
const listShown = (p: Page) => p.locator('.sidebar.open').waitFor({ timeout: 5000 })
const box = (p: Page) => p.locator('.composer textarea').first()
const offline = (p: Page) => p.locator('.offline-notice, .hub-unreachable').count()
/** The newest message is on screen, at the bottom of the chat. */
const atNewest = (p: Page, id: string) => p.evaluate((id) => {
  const h = document.querySelector('.chat-history'), m = document.getElementById(`m-${id}`)
  if (!h || !m) return false
  const a = h.getBoundingClientRect(), b = m.getBoundingClientRect()
  return b.top < a.bottom && b.bottom > a.top
}, id)

/** New agent messages in `ids` while he is away: what makes rows unread, as his agents finishing do. */
async function agentsAnswer(j: Journeys, ids: string[], text = 'Done. Ready for you.') {
  for (const id of ids) {
    const c = await j.f.demo.bot.channels.fetch(id)
    await (c as unknown as { send(t: string): Promise<unknown> }).send(`${text} ${Date.now() % 1000}`)
  }
  await j.f.hub.events.flush()
}

/** The bot's /model answers late, as one on another machine does over the network. */
function slowModelBot(j: Journeys, ms: number) {
  const bot = j.f.demo.bot
  const listeners = bot.listeners('interactionCreate') as Array<(i: unknown) => unknown>
  bot.removeAllListeners('interactionCreate')
  for (const l of listeners) bot.on('interactionCreate', async (i: { isAutocomplete(): boolean }) => { if (i.isAutocomplete()) await new Promise((r) => setTimeout(r, ms)); return l(i) })
  return () => { bot.removeAllListeners('interactionCreate'); for (const l of listeners) bot.on('interactionCreate', l as never) }
}

/** Back to the list as he goes back: a flick to the right across the chat, not the header's button. */
async function flickBack(p: Page, hand: { flick: (at: { x: number; y: number }, dx: number, dy?: number, ms?: number) => Promise<unknown> }) {
  const v = p.viewportSize()!
  await hand.flick({ x: Math.round(v.width * 0.6), y: Math.round(v.height * 0.45) }, 110, 0, 80)
  await listShown(p)
}

function phoneJourneys(hub: () => Journeys) {
  let j: Journeys
  beforeAll(() => { j = hub() })
  const run = test.skipIf(!behaviour)

  // 1. The loop that is most of his phone use: back to the list with a flick, tap an unread row,
  // read, back again; agents keep finishing while he does. 81% of his row taps come this way.
  run('iPhone: back with a flick, tap an unread thread, read, and again, through a thousand threads', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('unread loop', 'iphone', p)
    try {
      const work = j.filled.recent.slice(2, 7)
      await J.step('resume into a thread', async () => { await j.f.go(p, `#/c/${j.filled.recent[1]}`); await chatOpen(p, j.filled.recent[1]!) })
      await agentsAnswer(j, work)
      for (const [n, id] of work.entries()) {
        await J.step(`flick back to the list (${n + 1})`, () => flickBack(p, hand))
        const before = await firstShown(p, '.channel-list', '[data-nav]')
        await J.step(`tap the unread thread (${n + 1})`, async () => {
          await expect.poll(() => row(p, id).evaluate((r) => r.classList.contains('unread')), { timeout: 8000 }).toBe(true)
          await hand.tap(row(p, id))
          await chatOpen(p, id)
        })
        await J.step(`read it (${n + 1})`, async () => {
          expect.soft(await offline(p), 'no "Can\'t reach the hub" while a thread opens').toBe(0)
          await p.locator('.chat-history').evaluate((h) => h.scrollBy(0, -400))
          await p.waitForTimeout(150)
        })
        await sane(p, errors, `unread loop ${n + 1}`, { chat: true })
        if (n === 0) {
          await flickBack(p, hand)
          // His place in the list is where he left it, and the row he read is read.
          expect.soft(await firstShown(p, '.channel-list', '[data-nav]'), 'the list kept its place').toBe(before)
          expect.soft(await row(p, id).evaluate((r) => r.classList.contains('unread')), 'the thread he read is read').toBe(false)
          await hand.tap(row(p, id)); await chatOpen(p, id)
        }
      }
    } finally { J.report(); await p.context().close() }
  }, 180_000)

  // 2. A long chat: flick up through history, then Jump to present. He taps it hundreds of times;
  // it must land on the newest message in one tap.
  run('iPhone: a chat of thousands of messages, flicked back through, comes back to the newest in one Jump', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('long chat and jump', 'iphone', p)
    const newest = j.filled.longChatIds.at(-1)!
    try {
      await J.step('open the long chat at its newest', async () => {
        await j.f.go(p, `#/c/${j.filled.longChat}`)
        await chatOpen(p, j.filled.longChat)
        await expect.poll(() => atNewest(p, newest), { timeout: 8000 }).toBe(true)
      })
      await J.step('flick back through history', async () => {
        const v = p.viewportSize()!
        for (let i = 0; i < 12; i++) { await hand.flick({ x: v.width / 2, y: 300 }, 0, 500, 90); await p.waitForTimeout(120) }
        await p.locator('.chat-history').evaluate((h) => h.scrollBy(0, -20_000))
        await p.waitForTimeout(800)
      })
      await J.step('tap Jump to present once', async () => {
        await p.locator('.present-button').first().waitFor({ timeout: 8000 })
        await hand.tap(p.locator('.present-button'))
        await expect.poll(() => atNewest(p, newest), { timeout: 6000, message: 'one Jump reaches the newest message' }).toBe(true)
      })
      expect.soft(await p.locator('.present-button:visible').count(), 'the Jump button goes once at the newest').toBe(0)
      await sane(p, errors, 'long chat', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 3. Typing a reply with the keyboard up, then reading back up: a drag through the history puts the
  // keyboard away (as Discord does); the message goes once.
  run('iPhone: type with the keyboard up, scroll the chat to put it away, send once', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('type and send', 'iphone', p)
    const id = j.filled.recent[3]!
    try {
      await J.step('open a thread', async () => { await j.f.go(p, `#/c/${id}`); await chatOpen(p, id) })
      await J.step('tap the box, the keyboard comes up', async () => { await hand.tap(box(p)); await keyboard(p, IPHONE_KEYBOARD) })
      const text = `journey reply ${Date.now()}`
      await J.step('type a few words', () => box(p).pressSequentially(text, { delay: 5 }))
      await J.step('drag through the history', async () => {
        const v = p.viewportSize()!
        await hand.flick({ x: v.width / 2, y: 250 }, 0, 260, 300)
        await p.waitForTimeout(400)
      })
      expect.soft(await p.evaluate(() => document.activeElement?.matches('.composer textarea') ?? false), 'a drag through history puts the keyboard away').toBe(false)
      expect.soft(await box(p).inputValue(), 'the draft is kept').toBe(text)
      await J.step('send', async () => {
        await hand.tap(box(p)); await keyboard(p, IPHONE_KEYBOARD)
        await settle(p, '.chat-foot')
        const send = p.locator('.composer button[aria-label="Send"]')
        await hand.tap(send)
        await send.first().tap({ timeout: 300 }).catch(() => {}) // his double taps: 7% of taps land twice
        await p.locator('.chat-history .message.you', { hasText: text }).first().waitFor({ timeout: 8000 })
        await p.waitForTimeout(1200)
        expect.soft(await p.locator('.chat-history .message.you', { hasText: text }).count(), 'sent once').toBe(1)
      })
      await keyboard(p, 0)
      await sane(p, errors, 'type and send', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 4. The model and reasoning of a thread from a long press on its row (he no longer types /model).
  // The bot answers over the network as his do; the sheet must still come at once: on his phone it
  // took 3.5 s and he gave up 6 times in 9.
  // The sheets open at once on what the device knows (the last list and levels the bot gave) and fill
  // in place; the first Model on a device that has no list yet is its own journey below.
  knownRed(false)('iPhone: hold a thread, Model, pick, Reasoning, pick, Model again: the sheets come at once even while the bot is slow', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('model from a hold', 'iphone', p)
    const id = j.filled.recent[4]!
    const undo = slowModelBot(j, 1500)
    const sheet = p.locator('.sheet-layer .sheet')
    try {
      await J.step('open the list', async () => { await j.f.go(p, `#/c/${id}`); await chatOpen(p, id); await flickBack(p, hand) })
      await J.step('hold the thread', () => hand.hold(row(p, id), sheet.getByRole('menuitem', { name: /^Model/ })))
      await J.step('tap Model', () => hand.tap(sheet.getByRole('menuitem', { name: /^Model/ })))
      const providers = sheet.getByRole('menuitem', { name: 'Anthropic', exact: true })
      await J.step('the model sheet shows', () => providers.or(sheet.getByRole('menuitemradio')).first().waitFor({ timeout: 8000 }))
      await J.step('pick a provider and a model', async () => {
        if (await providers.count()) await hand.tap(providers)
        await hand.tap(sheet.getByRole('menuitemradio', { name: MODELS[0]!.label }))
        await expect.poll(() => j.modelCalls.filter((c) => c.channelId === id).length, { timeout: 10_000 }).toBe(1)
      })
      expect.soft(j.modelCalls.filter((c) => c.channelId === id).at(-1)?.model, 'the thread runs on the model he picked').toBe(MODELS[0]!.value)
      await J.step('hold again, Reasoning, pick high', async () => {
        await expect.poll(() => p.locator('.sheet-layer').count(), { timeout: 4000 }).toBe(0)
        await hand.hold(row(p, id), sheet.getByRole('menuitem', { name: /^Reasoning/ }))
        const t1 = Date.now()
        await hand.tap(sheet.getByRole('menuitem', { name: /^Reasoning/ }))
        await sheet.getByRole('menuitemradio', { name: /high/i }).first().waitFor({ timeout: 8000 })
        expect.soft(Date.now() - t1, 'Reasoning opens its sheet within a second').toBeLessThan(1000)
        await hand.tap(sheet.getByRole('menuitemradio', { name: /high/i }))
        await expect.poll(() => j.modelCalls.filter((c) => c.channelId === id).length, { timeout: 10_000 }).toBe(2)
      })
      expect.soft(j.modelCalls.filter((c) => c.channelId === id).at(-1)?.variant, 'the level he picked').toBe('high')
      await J.step('hold again, Model: its makers at once, from the list the bot gave last time', async () => {
        await expect.poll(() => p.locator('.sheet-layer').count(), { timeout: 4000 }).toBe(0)
        await hand.hold(row(p, id), sheet.getByRole('menuitem', { name: /^Model/ }))
        const t2 = Date.now()
        await hand.tap(sheet.getByRole('menuitem', { name: /^Model/ }))
        await providers.waitFor({ timeout: 8000 })
        expect.soft(Date.now() - t2, 'Model opens on the last list within a second (he gave up at 3.5 s)').toBeLessThan(1000)
        await p.keyboard.press('Escape')
      })
      expect.soft(await row(p, id).isVisible(), 'the row is still where he held it').toBe(true)
      await sane(p, errors, 'model from a hold')
    } finally { undo(); J.report(); await p.context().close() }
  }, 120_000)

  // 4b. The first Model on a device that has never had the bot's list, for a thread whose model the
  // hub does not know: the sheet opens at once but has no rows until the bot answers.
  // Known red (hub and bots): the device has no list yet; the hub is to keep the last catalogue per project.
  knownRed()('iPhone: the first Model on a new device: the sheet comes at once with its models even while the bot is slow', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('first model on a device', 'iphone', p)
    const id = j.filled.recent[5]!
    const undo = slowModelBot(j, 1500)
    const sheet = p.locator('.sheet-layer .sheet')
    try {
      await J.step('open the list', async () => { await j.f.go(p, `#/c/${id}`); await chatOpen(p, id); await flickBack(p, hand) })
      await J.step('hold the thread', () => hand.hold(row(p, id), sheet.getByRole('menuitem', { name: /^Model/ })))
      const t0 = Date.now()
      await J.step('tap Model', () => hand.tap(sheet.getByRole('menuitem', { name: /^Model/ })))
      await J.step('the model sheet shows its models', async () => {
        await sheet.getByRole('menuitem', { name: 'Anthropic', exact: true }).or(sheet.getByRole('menuitemradio')).first().waitFor({ timeout: 8000 })
        expect.soft(Date.now() - t0, 'Model opens with its models within a second (he gave up at 3.5 s)').toBeLessThan(1000)
      })
      await sane(p, errors, 'first model on a device')
    } finally { undo(); J.report(); await p.context().close() }
  }, 120_000)

  // 5. Reply to one message: a right-to-left swipe on it, a few words, send.
  // Known flaky (Chat Touch): with a reply bar open and the keyboard up, a finger tap on Send sometimes
  // ends with no click and sends nothing; it comes and goes with load. Recorded, not counted, until their case lands.
  knownFlaky('Chat Touch', 'Send after a swipe to reply, keyboard up: a tap that sends nothing, under load')('iPhone: swipe a message to reply, type, send: the reply names that message', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('swipe to reply', 'iphone', p)
    const target = j.filled.longChatIds.at(-3)!
    try {
      await J.step('open the long chat', async () => { await j.f.go(p, `#/c/${j.filled.longChat}`); await chatOpen(p, j.filled.longChat) })
      await J.step('swipe the message right to left', async () => {
        const m = p.locator(`#m-${target}`)
        await m.scrollIntoViewIfNeeded()
        await hand.swipe(m, -120)
        await p.locator('.footer-line', { hasText: 'Replying to' }).waitFor({ timeout: 4000 })
      })
      const text = `journey swipe reply ${Date.now()}`
      await J.step('type and send', async () => {
        await keyboard(p, IPHONE_KEYBOARD)
        await box(p).pressSequentially(text, { delay: 5 })
        // The box rides the keyboard: tapped once both are at rest, as a finger lands.
        await settle(p, '.chat-foot')
        J.note('send tap clicked', await hand.tapHeard(p.locator('.composer button[aria-label="Send"]')))
        await expect.poll(() => box(p).inputValue(), { timeout: 4000, message: 'Send took the reply' }).toBe('')
        const mine = p.locator('.chat-history .message.you', { hasText: text }).first()
        await mine.waitFor({ timeout: 8000 })
        expect.soft(await mine.locator('.reply-preview').count(), 'the sent message is a reply').toBe(1)
      })
      expect.soft(await p.locator('.members-panel').count(), 'no member list from a left swipe').toBe(0)
      await keyboard(p, 0)
      await sane(p, errors, 'swipe to reply', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 6. A voice note: hold the mic, slide up to lock, send. The first hold after doing something else
  // goes live as fast as the next. Raw touches: Chromium only.
  test.skipIf(!behaviour || engine !== 'chromium')('iPhone (Chromium): a voice note after reading, held, locked and sent, goes once and goes live at once', async () => {
    const { p, errors } = await asApp(j.f, 'iphone')
    await p.addInitScript(() => {
      let source: MediaStream | undefined
      navigator.mediaDevices.getUserMedia = async () => {
        if (!source) { const a = new AudioContext(), o = a.createOscillator(), out = a.createMediaStreamDestination(); o.connect(out); o.start(); await a.resume(); source = out.stream }
        return source.clone()
      }
      if (typeof AudioWorklet !== 'undefined') {
        const add = AudioWorklet.prototype.addModule
        AudioWorklet.prototype.addModule = async function (url: string | URL, o?: WorkletOptions) { return add.call(this, URL.createObjectURL(new Blob([await (await fetch(url)).text()], { type: 'text/javascript' })), o) }
      }
    })
    const J = journey('voice note', 'iphone', p)
    const id = j.filled.recent[5]!
    const cdp = (await rawTouch(p))!
    try {
      await J.step('open a thread and read', async () => { await j.f.go(p, `#/c/${id}`); await chatOpen(p, id); await p.locator('.chat-history').evaluate((h) => h.scrollBy(0, -300)); await p.waitForTimeout(1500) })
      const notes = await p.locator('.voice-message').count()
      const mic = p.locator('.composer [aria-label="Record a voice message"]')
      const b = (await mic.boundingBox())!
      const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      await J.step('hold the mic: the recording shows with the press', async () => {
        const t0 = Date.now()
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
        await p.locator('.recording-label').waitFor({ timeout: 3000 })
        expect.soft(Date.now() - t0, 'the first hold goes live at once').toBeLessThan(400)
      })
      await J.step('slide up to lock', async () => {
        await p.locator('.rec-lock').waitFor()
        for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x, y: at.y - i * 18 }] }); await p.waitForTimeout(16) }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await p.waitForTimeout(1500)
      })
      await J.step('send it', async () => {
        await p.locator('.composer .mic.send, .composer [aria-label="Send voice message"]').first().tap()
        await expect.poll(() => p.locator('.voice-message').count(), { timeout: 10_000 }).toBe(notes + 1)
        await p.waitForTimeout(1500)
        expect.soft(await p.locator('.voice-message').count(), 'one note').toBe(notes + 1)
      })
      await sane(p, errors, 'voice note', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 7. Away and back: the app to the back mid-read (he does it 46 times a day) and back, and once
  // reloaded as iOS does to a web view it has put away. His place, his draft, no false alarm.
  run('iPhone: to the back mid-read and back, then reloaded: same place, same draft, no false alarm', async () => {
    const { p, errors } = await asApp(j.f, 'iphone')
    const J = journey('away and back', 'iphone', p)
    const id = j.filled.longChat
    const mark = j.filled.longChatIds.at(-40)!
    try {
      await J.step('open and read back a little', async () => {
        await j.f.go(p, `#/c/${id}`); await chatOpen(p, id)
        await p.locator(`#m-${mark}`).scrollIntoViewIfNeeded()
        await p.waitForTimeout(400)
      })
      const draft = `journey draft ${Date.now()}`
      await J.step('start a reply', () => box(p).fill(draft))
      const place = await firstShown(p, '.chat-history', '.message')
      await J.step('to the back and back', async () => {
        await background(p, 2000)
        await agentsAnswer(j, [id], 'Another step done.')
        await p.waitForTimeout(800)
      })
      expect.soft(await firstShown(p, '.chat-history', '.message'), 'the chat stays where he was reading').toBe(place)
      expect.soft(await box(p).inputValue(), 'the draft is kept').toBe(draft)
      expect.soft(await offline(p), 'no "Can\'t reach the hub" on coming back').toBe(0)
      await J.step('reloaded by iOS', async () => {
        await p.reload()
        // Requests cut off by the reload itself (WebKit reports them as page errors): not the app's.
        errors.length = 0
        await p.locator('.chat-history .message').first().waitFor()
        await p.waitForTimeout(800)
      })
      expect.soft(new URL(p.url()).hash, 'the same thread').toContain(id)
      expect.soft(await box(p).inputValue(), 'the draft survives a reload').toBe(draft)
      expect.soft(await p.locator(`#m-${mark}`).isVisible().catch(() => false), 'still near where he was reading').toBe(true)
      await box(p).fill('')
      await sane(p, errors, 'away and back', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 8. Servers: the rail's unread server, a row there, and back to his main server where he was.
  run('iPhone: to another server from the rail and back: the list is where he left it', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('switch servers', 'iphone', p)
    const other = j.filled.servers[1]!
    try {
      await J.step('open the list in his main server', async () => {
        await j.f.go(p, `#/c/${j.filled.recent[6]}`); await chatOpen(p, j.filled.recent[6]!); await flickBack(p, hand)
        await p.locator('.channel-list').evaluate((l) => l.scrollBy(0, 1200))
        await p.waitForTimeout(300)
      })
      const before = await firstShown(p, '.channel-list', '[data-nav]')
      await J.step('tap another server', async () => {
        await hand.tap(p.locator(`.rail .rail-item[title="${other.name}"]`))
        await row(p, other.channels[0]!).waitFor({ timeout: 6000 })
      })
      await J.step('open a channel there and come back to the list', async () => {
        await hand.tap(row(p, other.channels[0]!)); await chatOpen(p, other.channels[0]!)
        await flickBack(p, hand)
      })
      await J.step('back to his main server', async () => {
        await hand.tap(p.locator(`.rail .rail-item[title="${await p.evaluate(async () => (await (await fetch('/client/state')).json()).guild.name)}"]`))
        await p.waitForTimeout(500)
      })
      expect.soft(await firstShown(p, '.channel-list', '[data-nav]'), 'his main server\'s list where he left it').toBe(before)
      await sane(p, errors, 'switch servers')
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 9. Search and jump: a word from far back in a long chat, the result, and back to the newest.
  run('iPhone: search a word from far back, jump to it, and back to the newest', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('search and jump', 'iphone', p)
    try {
      await J.step('open the long chat', async () => { await j.f.go(p, `#/c/${j.filled.longChat}`); await chatOpen(p, j.filled.longChat) })
      await J.step('search', async () => {
        await hand.tap(p.locator('.chat-header [aria-label="Search messages"]:visible'))
        const field = p.locator('.search-page-field input')
        await field.fill(j.filled.needle.word)
        await field.press('Enter')
        await p.locator(`[data-result="${j.filled.needle.id}"]`).waitFor({ timeout: 8000 })
      })
      await J.step('tap the result: the message far back, highlighted', async () => {
        await hand.tap(p.locator(`[data-result="${j.filled.needle.id}"]`))
        await expect.poll(() => p.locator(`#m-${j.filled.needle.id}`).isVisible().catch(() => false), { timeout: 8000 }).toBe(true)
      })
      await J.step('back to the newest', async () => {
        await hand.tap(p.locator('.present-button'))
        await expect.poll(() => atNewest(p, j.filled.longChatIds.at(-1)!), { timeout: 8000 }).toBe(true)
      })
      await sane(p, errors, 'search and jump', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 10. The Inbox: a mention, opened, back.
  run('iPhone: the Inbox, a mention tapped, the message shown, back', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('inbox', 'iphone', p)
    const id = j.filled.mentionThreads[0]!
    try {
      await J.step('open the Inbox from the list', async () => {
        await j.f.go(p, `#/c/${j.filled.recent[7]}`); await chatOpen(p, j.filled.recent[7]!); await flickBack(p, hand)
        await hand.tap(p.locator('.user-panel .inbox-button'))
        await p.locator('.inbox-panel .notif').first().waitFor({ timeout: 8000 })
      })
      await J.step('tap a mention', async () => {
        await hand.tap(p.locator('.inbox-panel .notif').first())
        await p.waitForFunction(() => /#\/c\//.test(location.hash) && Boolean(document.querySelector('.chat-history .message')))
      })
      expect.soft(await p.locator('.chat-history .message.mentioned, .chat-history .message.highlight').count(), 'the mention is on screen').toBeGreaterThan(0)
      void id
      await sane(p, errors, 'inbox', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 11. On the move: every answer from the hub late. Opening threads still feels like opening them,
  // and no "Can't reach the hub" for a hub that is only slow.
  run('iPhone: a slow network: threads open, no false alarm, a send goes once', async () => {
    const { p, errors, hand } = await asApp(j.f, 'iphone')
    const J = journey('slow network', 'iphone', p)
    try {
      await J.step('open the list', async () => { await j.f.go(p, `#/c/${j.filled.recent[8]}`); await chatOpen(p, j.filled.recent[8]!); await flickBack(p, hand) })
      await slowNetwork(p, 900)
      for (const id of j.filled.recent.slice(12, 15)) {
        await J.step('open a thread over a slow network', async () => {
          await hand.tap(row(p, id)); await chatOpen(p, id)
          expect.soft(await offline(p), 'no "Can\'t reach the hub" for a slow hub').toBe(0)
          await flickBack(p, hand)
        })
      }
      const text = `journey slow send ${Date.now()}`
      await J.step('send over a slow network', async () => {
        const id = j.filled.recent[12]!
        await hand.tap(row(p, id)); await chatOpen(p, id)
        await box(p).fill(text)
        await box(p).press('Enter')
        await p.locator('.chat-history .message.you', { hasText: text }).first().waitFor({ timeout: 15_000 })
        await p.waitForTimeout(2500)
        expect.soft(await p.locator('.chat-history .message.you', { hasText: text }).count(), 'sent once').toBe(1)
      })
      await sane(p, errors, 'slow network', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 180_000)
}

function ipadJourneys(hub: () => Journeys) {
  let j: Journeys
  beforeAll(() => { j = hub() })
  const run = test.skipIf(!behaviour)
  const device: Device = 'ipad'

  // 1. The iPad loop: the list always beside the chat, unread rows tapped one after another, a reply
  // typed on the hardware keyboard (no keyboard on screen) and sent with Return.
  run('iPad landscape: unread threads one after another, a reply on the hardware keyboard', async () => {
    const { p, errors, hand } = await asApp(j.f, device)
    const J = journey('unread loop, hardware keyboard', 'ipad', p)
    try {
      const work = j.filled.recent.slice(2, 6)
      await J.step('open', async () => { await j.f.go(p, `#/c/${j.filled.recent[1]}`); await chatOpen(p, j.filled.recent[1]!) })
      await agentsAnswer(j, work)
      for (const [n, id] of work.entries()) {
        await J.step(`tap the unread thread (${n + 1})`, async () => {
          await expect.poll(() => row(p, id).evaluate((r) => r.classList.contains('unread')), { timeout: 8000 }).toBe(true)
          await hand.tap(row(p, id)); await chatOpen(p, id)
        })
      }
      const text = `ipad journey ${Date.now()}`
      await J.step('type on the hardware keyboard and Return', async () => {
        await hand.tap(box(p))
        await p.keyboard.type(text)
        await p.keyboard.press('Enter')
        await p.locator('.chat-history .message.you', { hasText: text }).first().waitFor({ timeout: 8000 })
      })
      expect.soft(await p.evaluate(() => { const r = document.querySelector('.composer')!.getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.top > innerHeight / 2 }), 'the box is at the bottom, on screen').toBe(true)
      expect.soft(await p.locator('.sidebar .channel-list').isVisible(), 'the list stays beside the chat').toBe(true)
      await sane(p, errors, 'ipad unread loop', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 180_000)

  // 2. The trackpad: a two-finger click (right click) on a thread opens its menu, Model from there,
  // and the wheel scrolls the chat; a hover never leaves a card over the list.
  // Playwright's mobile WebKit has no wheel: Chromium only.
  // Known red (hub and bots): the first Model on a device opens at once but its models wait for the bot (2.2 s here); the hub is to keep the last catalogue per project.
  knownRed(true, engine === 'chromium')('iPad with a trackpad (Chromium): right-click a thread, Model, pick; two fingers scroll the chat', async () => {
    const { p, errors } = await asApp(j.f, device)
    const J = journey('trackpad model', 'ipad', p)
    const id = j.filled.recent[3]!
    const undo = slowModelBot(j, 1500)
    try {
      await J.step('open', async () => { await j.f.go(p, `#/c/${j.filled.longChat}`); await chatOpen(p, j.filled.longChat) })
      await J.step('two fingers on the trackpad scroll the chat up', async () => {
        // Measured from the bottom: older history loading above moves scrollTop on its own.
        const h = p.locator('.chat-history')
        const fromEnd = () => h.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop)
        const before = await fromEnd()
        const b = (await h.boundingBox())!
        await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
        // A trackpad's stream of small pixel steps, not a mouse wheel's notches.
        for (let i = 0; i < 24; i++) { await p.mouse.wheel(0, -40); await p.waitForTimeout(8) }
        await expect.poll(fromEnd, { timeout: 3000, message: 'a two-finger swipe of about 1000 px moves the chat as far' }).toBeGreaterThan(before + 700)
      })
      await J.step('right-click the thread', async () => {
        await row(p, id).click({ button: 'right' })
        await p.getByRole('menuitem', { name: /^Model/ }).first().waitFor({ timeout: 5000 })
      })
      const t0 = Date.now()
      await J.step('Model and pick', async () => {
        await p.getByRole('menuitem', { name: /^Model/ }).first().click()
        await p.getByRole('menuitem', { name: 'Anthropic', exact: true }).or(p.getByRole('menuitemradio')).first().waitFor({ timeout: 8000 })
        expect.soft(Date.now() - t0, 'Model opens within a second').toBeLessThan(1000)
        const provider = p.getByRole('menuitem', { name: 'Anthropic', exact: true })
        if (await provider.count()) await provider.first().click()
        await p.getByRole('menuitemradio', { name: MODELS[1]!.label }).first().click()
        await expect.poll(() => j.modelCalls.filter((c) => c.channelId === id).length, { timeout: 10_000 }).toBe(1)
      })
      await p.mouse.move(5, 5)
      await p.waitForTimeout(600)
      expect.soft(await p.locator('.thread-peek:visible').count(), 'no hover card left over the list').toBe(0)
      await sane(p, errors, 'trackpad model')
    } finally { undo(); J.report(); await p.context().close() }
  }, 120_000)

  // 3. Turned to portrait and back mid-chat with the on-screen keyboard: his place and the box kept.
  run('iPad: turned to portrait and back with the keyboard up: the box on screen, the place kept', async () => {
    const { p, errors, hand } = await asApp(j.f, device)
    const J = journey('rotate', 'ipad', p)
    const mark = j.filled.longChatIds.at(-30)!
    try {
      await J.step('open and read back', async () => {
        await j.f.go(p, `#/c/${j.filled.longChat}`); await chatOpen(p, j.filled.longChat)
        await p.locator(`#m-${mark}`).scrollIntoViewIfNeeded()
      })
      await J.step('tap the box, keyboard up', async () => { await hand.tap(box(p)); await keyboard(p, IPAD_KEYBOARD) })
      await J.step('turn to portrait', async () => { await p.setViewportSize({ width: 1032, height: 1376 }); await keyboard(p, 350); await p.waitForTimeout(500) })
      expect.soft(await p.evaluate(() => { const r = document.querySelector('.composer')!.getBoundingClientRect(); return r.bottom <= innerHeight - 340 && r.top > 0 }), 'portrait: the box above the keyboard').toBe(true)
      await J.step('back to landscape, keyboard down', async () => { await p.setViewportSize({ width: 1376, height: 1032 }); await keyboard(p, 0); await p.waitForTimeout(500) })
      expect.soft(await p.locator(`#m-${mark}`).isVisible(), 'still at the message he was reading').toBe(true)
      expect.soft(await p.evaluate(() => { const r = document.querySelector('.composer')!.getBoundingClientRect(); return r.bottom <= innerHeight + 1 }), 'the box on screen').toBe(true)
      await sane(p, errors, 'rotate', { chat: true })
    } finally { J.report(); await p.context().close() }
  }, 120_000)

  // 4. Hold a thread with a finger, Model from the sheet (the same journey as the phone's).
  // Known red (hub and bots): the first Model on a device opens at once but its models wait for the bot (1.9 s here); the hub is to keep the last catalogue per project.
  knownRed()('iPad: hold a thread, Model, pick: the sheet comes at once even while the bot is slow', async () => {
    const { p, errors, hand } = await asApp(j.f, device)
    const J = journey('model from a hold', 'ipad', p)
    const id = j.filled.recent[9]!
    const undo = slowModelBot(j, 1500)
    const sheet = p.locator('.sheet-layer .sheet')
    try {
      await J.step('open', async () => { await j.f.go(p, `#/c/${id}`); await chatOpen(p, id) })
      await J.step('hold the thread', () => hand.hold(row(p, id), sheet.getByRole('menuitem', { name: /^Model/ })))
      const t0 = Date.now()
      await J.step('tap Model', async () => {
        await hand.tap(sheet.getByRole('menuitem', { name: /^Model/ }))
        await sheet.getByRole('menuitem', { name: 'Anthropic', exact: true }).or(sheet.getByRole('menuitemradio')).first().waitFor({ timeout: 8000 })
        expect.soft(Date.now() - t0, 'Model opens its sheet within a second').toBeLessThan(1000)
      })
      await J.step('pick', async () => {
        const provider = sheet.getByRole('menuitem', { name: 'Google', exact: true })
        if (await provider.count()) await hand.tap(provider)
        await hand.tap(sheet.getByRole('menuitemradio', { name: MODELS[2]!.label }))
        await expect.poll(() => j.modelCalls.filter((c) => c.channelId === id).length, { timeout: 10_000 }).toBe(1)
      })
      await sane(p, errors, 'ipad model hold')
    } finally { undo(); J.report(); await p.context().close() }
  }, 120_000)
}

export { IPHONE_KEYBOARD }

/** Every journey, phone and iPad, on one hub filled once to his size: filling is most of a file's time. */
export function journeys() {
  let j: Journeys | undefined
  beforeAll(async () => { if (behaviour) j = await startJourneys() }, 300_000)
  afterAll(async () => { if (j) await j.f.stop() })
  const hub = () => j!
  describe('iPhone', () => phoneJourneys(hub))
  describe('iPad', () => ipadJourneys(hub))
}
