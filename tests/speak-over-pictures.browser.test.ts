// He speaks over the pictures in the box (R249): the mic stays beside Send, each picture has its number while he speaks,
// a tap on one marks that moment, and voice and pictures go out as one message.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { atRest, behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { leaps, watchLeaps, type Leap } from './leaps-kit.ts'

let f: Fold, pictures: string[] = []
// WebKit here has no microphone.
const speaks = behaviour && engine === 'chromium'
const OUT = process.env['SPEAK_SHOTS']

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  await says(['delivery', 'voice-marks'])
  // It answers in these tests as they say.
  f.demo.bot.removeAllListeners('messageCreate')
  const dir = path.join(f.hub.options.paths.root, 'pictures')
  fs.mkdirSync(dir)
  pictures = await Promise.all(['#c2410c', '#0f766e', '#4338ca'].map(async (background, i) => {
    const file = path.join(dir, `shot-${i + 1}.png`)
    await sharp({ create: { width: 600, height: 900, channels: 3, background } }).png().toFile(file)
    return file
  }))
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

/** What the machine's bot can do, as it says so itself. */
async function says(features: string[]) {
  const said = await fetch(`${f.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
  expect(said.status).toBe(200)
  f.hub.events.send('MACHINES_UPDATE', await f.hub.sessions.machines(), { hubOwner: true })
}

function microphone() {
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext(), sound = audio.createOscillator(), out = audio.createMediaStreamDestination()
    sound.connect(out)
    sound.start()
    await audio.resume()
    ;(window as unknown as { sound: MediaStream }).sound = out.stream
    return out.stream
  }
}
type Size = 'phone' | 'desktop' | { width: number; height: number }
async function open(size: Size, ready?: (p: Page) => Promise<unknown>) {
  const touch = size !== 'desktop'
  const p = await f.page(size, OUT ? { theme: 'dark' } : {}, { touch, ios: touch, ...(OUT && { scale: 2 }) })
  await ready?.(p)
  await p.context().addInitScript(microphone)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.composer textarea').waitFor()
  before.set(p, (await last(p)).id)
  return p
}
const pick = async (p: Page, n = 2) => {
  await p.locator('.composer > input[type=file]').first().setInputFiles(pictures.slice(0, n))
  await expect.poll(() => p.locator(':is(.upload-thumb, .upload-tile):not(.busy)').count()).toBe(n)
}
const middle = async (p: Page, what: string, at = 0) => {
  const b = (await p.locator(what).nth(at).boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
/** Fingers, each by its own number: a second one comes while the first holds. */
async function fingers(p: Page) {
  const cdp = await p.context().newCDPSession(p), down = new Map<number, { x: number; y: number; id: number }>()
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number; id: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  return {
    down: (id: number, at: { x: number; y: number }) => { down.set(id, { ...at, id }); return send('touchStart', [...down.values()]) },
    move: (id: number, at: { x: number; y: number }) => { down.set(id, { ...at, id }); return send('touchMove', [...down.values()]) },
    // The one that leaves, by itself.
    up: async (id: number) => { const at = down.get(id)!; down.delete(id); await send('touchEnd', down.size ? [at] : []) },
  }
}
/** What his newest row held, frame by frame, from the release on: from the first moment what it stays. */
const watchRow = (p: Page) => p.evaluate(() => {
  const before = [...document.querySelectorAll('.message')].at(-1)!.id, seen = ((window as unknown as { seen: string[] }).seen = [] as string[])
  const look = () => {
    const row = [...document.querySelectorAll('.message')].at(-1)!, n = (what: string) => row.querySelectorAll(what).length
    const holds = `${n('.voice-note-label') && n('.voice-message') ? 'voice' : 'no voice'}, ${n('.media-cell')} pictures, ${n('.file-box') + n('.voice-unavailable')} files`
    if (row.id !== before && seen.at(-1) !== holds) seen.push(holds)
    requestAnimationFrame(look)
  }
  look()
})
const rowsSeen = (p: Page) => p.evaluate(() => (window as unknown as { seen: string[] }).seen)
const shot = (p: Page, name: string) => (OUT ? p.screenshot({ path: path.join(OUT, `${name}.png`) }) : undefined)
type Sent = { id: string; flags?: number; content: string; attachments: { filename: string; content_type?: string; duration_secs?: number }[]; voice_marks?: { at: number; n: number }[] }
const last = (p: Page) => p.evaluate(async (id) => ((await fetch(`/client/channels/${id}/messages`).then((r) => r.json())) as { messages: Sent[] }).messages.at(-1)!, f.demo.thread.id)
/** What the hub has since this page was opened. */
const before = new WeakMap<Page, string>()
const sentBy = async (p: Page) => { const m = await last(p); return m.id === before.get(p) ? [] : names(m) }
const names = (m: Sent) => m.attachments.map((a) => a.filename.replace(/^voice-message\..*/, 'voice'))

// What opens over the box or says "Release to Send" stands above the pictures: also when their row was measured with the foot on its way.
for (const size of ['phone', { width: 1024, height: 1366 }] as const) test.skipIf(!behaviour)(`the room over the box is that of the pictures, while their row comes and after: ${size === 'phone' ? size : 'iPad'}`, async () => {
  const p = await open(size, (p) => p.context().addInitScript(() => {
    const animate = Element.prototype.animate, held: Animation[] = []
    Object.assign(window, { held })
    Element.prototype.animate = function (...how) { const run = animate.apply(this, how); if (this.closest('.chat-foot')) { run.pause(); held.push(run) } return run }
  }))
  try {
    const room = () => p.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
      const row = document.querySelector<HTMLElement>('.upload-row')!, foot = row.closest<HTMLElement>('.footer')!, box = foot.querySelector('.composer')!.getBoundingClientRect()
      return { moves: (window as unknown as { held: Animation[] }).held.length, over: Math.round(box.top - parseFloat(foot.style.getPropertyValue('--stack-h')) - row.querySelector('.upload-thumb')!.getBoundingClientRect().top) }
    })
    // The foot goes only for somebody who looks on at the chat's end, and not in the first second of the chat.
    await expect.poll(() => p.locator('.chat-history').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(1)
    await atRest(p, '.chat-history > *')
    await p.waitForTimeout(1200)
    await pick(p)
    const coming = await room()
    expect(coming.moves).toBeGreaterThan(0)
    await p.evaluate(() => { for (const run of (window as unknown as { held: Animation[] }).held) run.finish() })
    const there = await room()
    // Clear of them, and no gap either.
    expect(there.over).toBeLessThanOrEqual(0)
    expect(there.over).toBeGreaterThan(-30)
    expect(coming.over).toBe(there.over)
  } finally { await p.context().close() }
})

for (const [name, size] of [['phone', 'phone'], ['iPad', { width: 1024, height: 1366 }]] as const) {
  test.skipIf(!speaks)(`${name}: holding the mic beside Send, a tap on a picture marks the moment, and all goes as one message`, async () => {
    const p = await open(size)
    try {
      await pick(p)
      const mic = await middle(p, '.composer .mic'), send = await middle(p, '.composer .send'), smile = await middle(p, '.composer .emoji-button')
      expect(smile.x).toBeLessThan(mic.x)
      expect(mic.x).toBeLessThan(send.x)
      expect(await p.locator('.upload-number').count()).toBe(0)
      await shot(p, `${name}-1-box`)
      const touch = await fingers(p)
      await touch.down(1, mic)
      await expect.poll(() => p.locator('.upload-number').allTextContents()).toEqual(['1', '2'])
      expect(await p.locator('.upload-thumb-remove:visible').count()).toBe(0)
      await p.waitForTimeout(1200)
      await touch.down(2, await middle(p, '.upload-mark', 1))
      await p.waitForTimeout(60)
      await touch.up(2)
      await expect.poll(() => p.locator('.upload-thumb.lit .upload-number').allTextContents()).toEqual(['2'])
      // The first finger still holds.
      expect(await p.locator('.rec-tip').innerText()).toBe('Release to Send')
      const tip = (await p.locator('.rec-tip').boundingBox())!, row = (await p.locator('.upload-thumb').first().boundingBox())!
      expect(tip.y + tip.height).toBeLessThanOrEqual(row.y)
      expect(Math.abs((await middle(p, '.composer .mic.send')).x - send.x)).toBeLessThan(2)
      await shot(p, `${name}-2-speaking`)
      await p.waitForTimeout(500)
      await touch.down(2, await middle(p, '.upload-mark', 0))
      await p.waitForTimeout(60)
      await touch.up(2)
      await p.waitForTimeout(300)
      await watchRow(p)
      await touch.up(1)
      const sentRow = p.locator('.message').last()
      await expect.poll(() => sentRow.locator('.media-cell').count()).toBe(2)
      expect(await sentRow.locator('.voice-message').count()).toBe(1)
      await expect.poll(() => p.locator('.upload-thumb:not(.leaving)').count()).toBe(0)
      await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png', 'shot-2.png'])
      const sent = await last(p)
      expect((sent.flags ?? 0) & (1 << 13)).toBeTruthy()
      expect(sent.voice_marks!.map((m) => m.n)).toEqual([2, 1])
      expect(sent.voice_marks![0]!.at).toBeGreaterThan(0.9)
      expect(sent.voice_marks![1]!.at - sent.voice_marks![0]!.at).toBeGreaterThan(0.4)
      expect(sent.voice_marks![1]!.at).toBeLessThan(sent.attachments[0]!.duration_secs!)
      await expect.poll(() => sentRow.locator('.media-cell').evaluateAll((all) => all.map((e) => getComputedStyle(e, '::after').content))).toEqual(['"1"', '"2"'])
      await expect.poll(() => p.locator(`#m-${sent.id}`).count()).toBe(1)
      await p.waitForTimeout(300)
      expect(await rowsSeen(p)).toEqual(['voice, 2 pictures, 0 files'])
      await shot(p, `${name}-3-sent`)
    } finally { await p.context().close() }
  })
}

test.skipIf(!speaks)('computer: a click starts it, a click on a picture marks, Enter sends all together and leaves the words typed', async () => {
  const p = await open('desktop')
  try {
    await p.locator('.composer textarea').fill('For later')
    await pick(p)
    await shot(p, 'computer-1-box')
    await p.locator('.composer .mic').click()
    await expect.poll(() => p.locator('.upload-number').allTextContents()).toEqual(['1', '2'])
    expect(await p.locator('.upload-actions').count()).toBe(0)
    await p.waitForTimeout(1200)
    await p.locator('.upload-mark').nth(1).click()
    await expect.poll(() => p.locator('.upload-tile.lit .upload-number').allTextContents()).toEqual(['2'])
    // The second click of a quick double one is the same mark.
    await p.locator('.upload-mark').nth(1).click()
    await shot(p, 'computer-2-speaking')
    await watchRow(p)
    await p.keyboard.press('Enter')
    await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png', 'shot-2.png'])
    const sent = await last(p)
    expect(sent.content).toBe('')
    expect(sent.voice_marks!.map((m) => m.n)).toEqual([2])
    await expect.poll(() => p.locator('.composer textarea').inputValue()).toBe('For later')
    expect(await p.locator('.upload-tile').count()).toBe(0)
    await expect.poll(() => p.locator(`#m-${sent.id}`).count()).toBe(1)
    await p.waitForTimeout(300)
    expect(await rowsSeen(p)).toEqual(['voice, 2 pictures, 0 files'])
    await shot(p, 'computer-3-sent')
    // What the agent's bot heard is the note's words, with the numbers in them, and has no row of its own.
    // The rows: the list's own box grows with any new line, and its middle with it.
    await watchLeaps(p, '.chat-history .message', true)
    const channel = await f.demo.bot.channels.fetch(f.demo.thread.id) as ThreadChannel
    const echo = await channel.send({ content: '-# » **owner:** The total jumps here when I add a coupon, and this button [picture 2] is cut off, [picture 7].', reply: { messageReference: sent.id } })
    const words = p.locator(`#m-${sent.id} .voice-transcript`)
    await expect.poll(() => words.count()).toBe(1)
    expect((await words.innerText()).replace(/\s+/g, ' ')).toBe('The total jumps here when I add a coupon, and this button 2 is cut off, [picture 7].')
    expect(await words.locator('.said-number').getAttribute('aria-label')).toBe('picture 2')
    expect(await p.locator(`#m-${echo.id}`).count()).toBe(0)
    await p.waitForTimeout(500)
    // Known and not cured yet: the words come while the line that says it is sent still folds away, and the pictures go down by
    // theirs at once (`heights(inner)` in Chat.tsx shows whatever else changes then in one frame).
    const known = ({ x, y, what }: Leap) => !x && y === 20 && what.startsWith('div.media-cell')
    expect((await leaps(p)).found.filter((leap) => !known(leap))).toEqual([])
    await shot(p, 'computer-4-words')
    // A search that finds those words leads to the note.
    await f.go(p, `#/c/${f.demo.thread.id}/${echo.id}`)
    await expect.poll(() => p.locator(`#m-${sent.id}`).isVisible()).toBe(true)
    expect(await p.getByText('hidden in this view').count()).toBe(0)
  } finally { await p.context().close() }
})

/** Locked on, as a computer records: `said` seconds, with a tap on picture n after each of `taps`. */
async function speak(p: Page, taps: [after: number, n: number][] = []) {
  await p.locator('.composer .mic').click()
  await p.locator('.rec-dot').waitFor()
  await expect.poll(() => p.locator('.recording-label .num').innerText()).toMatch(/0:0[1-9]/)
  for (const [after, n] of taps) {
    await p.waitForTimeout(after)
    await p.locator('.upload-mark').nth(n - 1).click()
  }
  await p.waitForTimeout(300)
}
/** The hub's messages with a voice note, since the page was opened. */
const notes = (p: Page) => p.evaluate(async ([id, after]) => ((await fetch(`/client/channels/${id}/messages`).then((r) => r.json())) as { messages: Sent[] }).messages.filter((m) => BigInt(m.id) > BigInt(after) && m.attachments.length), [f.demo.thread.id, before.get(p)!] as const)

test.skipIf(!speaks)('one picture and no tap: one message, and no numbers anywhere in it', async () => {
  const p = await open('desktop')
  try {
    await pick(p, 1)
    await speak(p)
    await p.keyboard.press('Enter')
    await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png'])
    const sent = await last(p)
    expect(sent.voice_marks).toBeUndefined()
    await p.locator(`#m-${sent.id}`).waitFor()
    expect(await p.locator(`#m-${sent.id} [data-n]`).count()).toBe(0)
  } finally { await p.context().close() }
})

test.skipIf(!speaks)('the bin keeps the pictures, with their X again, and sends nothing', async () => {
  const p = await open('phone')
  try {
    await pick(p)
    await p.locator('.composer .mic').focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => p.locator('.recording-label .num').innerText()).toMatch(/0:0[1-9]/)
    await p.locator('.upload-mark').first().click()
    await expect.poll(() => p.locator('.upload-thumb.lit').count()).toBe(1)
    await p.locator('.rec-trash').click()
    await expect.poll(() => p.locator('.upload-thumb-remove').count()).toBe(2)
    expect(await p.locator('.upload-number, .upload-thumb.lit').count()).toBe(0)
    await p.waitForTimeout(400)
    expect(await notes(p)).toEqual([])
    // A mark of the one he dropped is none of the next.
    await p.locator('.composer .mic').focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => p.locator('.recording-label .num').innerText()).toMatch(/0:0[1-9]/)
    await p.locator('.composer .mic.send').click()
    await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png', 'shot-2.png'])
    expect((await last(p)).voice_marks).toBeUndefined()
  } finally { await p.context().close() }
})

test.skipIf(!speaks)('pictures still on their way: it is in the chat at once, and goes as one message when they are up', async () => {
  let go!: () => void
  const held = new Promise<void>((done) => { go = done })
  const p = await open('desktop', (p) => p.route('**/client/uploads**', async (r) => { await held; await r.continue() }))
  try {
    await p.locator('.composer > input[type=file]').first().setInputFiles(pictures.slice(0, 2))
    await expect.poll(() => p.locator('.upload-tile.busy').count()).toBe(2)
    await speak(p, [[100, 2]])
    await watchRow(p)
    await p.keyboard.press('Enter')
    await expect.poll(() => p.locator('.message').last().locator('.media-cell').count()).toBe(2)
    expect(await p.locator('.upload-tile').count()).toBe(0)
    await p.waitForTimeout(600)
    expect(await notes(p)).toEqual([])
    go()
    await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png', 'shot-2.png'])
    expect((await last(p)).voice_marks!.map((m) => m.n)).toEqual([2])
    await p.locator(`#m-${(await last(p)).id}`).waitFor()
    expect(await rowsSeen(p)).toEqual(['voice, 2 pictures, 0 files'])
    expect(await notes(p)).toHaveLength(1)
  } finally { go(); await p.context().close() }
})

test.skipIf(!speaks)('taken back while it goes up: pictures and recording are in the box again, and Retry sends them together, once', async () => {
  let go!: () => void
  const held = new Promise<void>((done) => { go = done })
  const p = await open('desktop', (p) => p.route('**/client/uploads**', async (r) => { await held; await r.continue() }))
  try {
    await p.locator('.composer > input[type=file]').first().setInputFiles(pictures.slice(0, 2))
    await expect.poll(() => p.locator('.upload-tile.busy').count()).toBe(2)
    await speak(p, [[100, 2]])
    await p.keyboard.press('Enter')
    await p.locator('.message').last().getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => p.locator('.upload-tile').count()).toBe(2)
    await expect.poll(() => p.locator('.voice-recovery').innerText()).toContain('Voice note not sent')
    expect(await p.locator('.message .media-cell .upload-progress').count()).toBe(0)
    go()
    await p.locator('.voice-recovery').getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png', 'shot-2.png'])
    expect((await last(p)).voice_marks!.map((m) => m.n)).toEqual([2])
    await expect.poll(() => p.locator('.voice-recovery, .upload-tile').count()).toBe(0)
    await p.reload()
    await p.locator(`#m-${(await last(p)).id}`).waitFor()
    await p.waitForTimeout(500)
    expect(await p.locator('.voice-recovery, .upload-tile').count()).toBe(0)
    expect(await notes(p)).toHaveLength(1)
  } finally { go(); await p.context().close() }
})

test.skipIf(!speaks)('the line is lost as it is sent: it waits in the chat, also over a restart, and goes once', async () => {
  let away = false, tries = 0
  const p = await open('desktop', (p) => p.route(/\/client\/channels\/\d+\/messages(\/when-uploaded)?$/, async (r) => {
    if (r.request().method() !== 'POST' || !away) return r.continue()
    // Nor may the hub send it by itself once its files are up: the page has to.
    if (r.request().url().endsWith('/when-uploaded')) return r.abort('connectionreset')
    tries++
    // The first one arrives and its answer is lost.
    if (tries === 1) await r.fetch().catch(() => {})
    await r.abort('connectionreset')
  }))
  try {
    await pick(p)
    away = true
    await speak(p, [[100, 1]])
    await p.keyboard.press('Enter')
    await expect.poll(() => tries).toBeGreaterThan(0)
    await p.waitForTimeout(500)
    await p.reload()
    await expect.poll(() => p.locator('.message').last().locator('.media-cell').count()).toBe(2)
    expect(await p.locator('.message').last().locator('.voice-message').count()).toBe(1)
    away = false
    await expect.poll(() => p.locator('.message.sending, .message.uploading').count(), { timeout: 20_000 }).toBe(0)
    const all = await notes(p)
    expect(all.map(names)).toEqual([['voice', 'shot-1.png', 'shot-2.png']])
    expect(all[0]!.voice_marks!.map((m) => m.n)).toEqual([1])
    expect(await p.locator('.voice-recovery, .upload-tile').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!speaks)('the microphone gives out: pictures, recording and marks stay in the box, and Retry sends all of it', async () => {
  const p = await open('desktop')
  try {
    await pick(p)
    await speak(p, [[100, 2]])
    await p.evaluate(() => { const [t] = (window as unknown as { sound: MediaStream }).sound.getAudioTracks(); t!.stop(); t!.dispatchEvent(new Event('ended')) })
    await expect.poll(() => p.locator('.voice-recovery').count()).toBe(1)
    expect(await p.locator('.upload-tile').count()).toBe(2)
    expect(await p.locator('.upload-number').count()).toBe(0)
    // Taken out by mistake and back, the picture is still the one he marked.
    await p.locator('.upload-tile').nth(1).hover()
    await p.locator('.upload-tile').nth(1).getByRole('button', { name: 'Remove Attachment' }).click()
    await expect.poll(() => p.locator('.upload-tile:not(.leaving)').count()).toBe(1)
    await p.locator('.snackbar', { hasText: 'File removed' }).getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => p.locator('.upload-tile:not(.busy, .leaving)').count()).toBe(2)
    await p.locator('.voice-recovery').getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png', 'shot-2.png'])
    expect((await last(p)).voice_marks!.map((m) => m.n)).toEqual([2])
    await expect.poll(() => p.locator('.voice-recovery, .upload-tile').count()).toBe(0)
  } finally { await p.context().close() }
})

test.skipIf(!speaks)('a bot that knows no marks gets both together without them; a hub that cannot take both keeps the box as it was', async () => {
  await says(['delivery'])
  const p = await open('phone')
  try {
    await pick(p)
    await p.locator('.composer .mic').focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => p.locator('.recording-label .num').innerText()).toMatch(/0:0[1-9]/)
    expect(await p.locator('.upload-number').count()).toBe(0)
    expect(await p.locator('.upload-thumb-remove').count()).toBe(2)
    await p.locator('.composer .mic.send').click()
    await expect.poll(() => sentBy(p)).toEqual(['voice', 'shot-1.png', 'shot-2.png'])
  } finally { await p.context().close(); await says(['delivery', 'voice-marks']) }
  const old = await open('phone', (p) => rewriteState(p, (state) => ({ ...state, features: state.features.filter((x) => x !== 'voice-with-files') })))
  try {
    expect(await old.locator('.composer .mic').count()).toBe(1)
    await pick(old)
    expect(await old.locator('.composer .mic').count()).toBe(0)
    expect(await old.locator('.composer .send').count()).toBe(1)
  } finally { await old.context().close() }
})

test.skipIf(!speaks)('the app is ended at any moment after he let go: all of it went, once, or all of it is in the box', async () => {
  for (const after of [0, 40, 90, 160, 260, 420]) {
    const p = await open('desktop')
    try {
      await pick(p)
      await speak(p, [[100, 1]])
      await p.keyboard.press('Enter')
      await p.waitForTimeout(after)
      await p.reload()
      await p.locator('.composer textarea').waitFor()
      const stands = async () => ({ sent: (await notes(p)).map(names), files: await p.locator('.upload-tile').count(), kept: await p.locator('.voice-recovery').count(), local: await p.locator('.message:is(.sending, .uploading)').count() })
      const went = { sent: [['voice', 'shot-1.png', 'shot-2.png']], files: 0, kept: 0, local: 0 }, stayed = { sent: [], files: 2, kept: 1, local: 0 }
      await expect.poll(async () => { const now = JSON.stringify(await stands()); return [went, stayed].some((s) => JSON.stringify(s) === now) || `${after} ms: ${now}` }, { timeout: 15_000 }).toBe(true)
      // And it stays that.
      await p.waitForTimeout(1200)
      const now = JSON.stringify(await stands())
      expect([JSON.stringify(went), JSON.stringify(stayed)]).toContain(now)
      if (process.env['SPEAK_LOG']) fs.appendFileSync(process.env['SPEAK_LOG'], `${after} ${now}\n`)
    } finally { await p.context().close() }
  }
}, 120_000)

test.skipIf(!behaviour)('one from another device: the same numbers in its words and on its pictures, also where a file cannot be shown', async () => {
  const p = await open('phone')
  try {
    const channel = await f.demo.bot.channels.fetch(f.demo.thread.id) as ThreadChannel
    for (const broken of [false, true]) {
      const id = await p.evaluate(async ([channel, files]) => {
        const ids: string[] = []
        for (const [name, type, data] of files) ids.push(((await fetch('/client/uploads', { method: 'POST', headers: { 'content-type': type!, 'x-filename': name! }, body: Uint8Array.from(atob(data!), (c) => c.charCodeAt(0)) }).then((r) => r.json())) as { id: string }).id)
        return ((await fetch(`/client/channels/${channel}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '', attachmentIds: ids, voice: true, marks: [{ at: 1, n: 2 }] }) }).then((r) => r.json())) as { id: string }).id
      }, [f.demo.thread.id, [['voice-message.ogg', 'audio/ogg', broken ? '' : 'c29tZSBzb3VuZA=='], ...pictures.slice(0, 2).map((x) => [path.basename(x), 'image/png', broken ? '' : fs.readFileSync(x, 'base64')])]] as const)
      const row = p.locator(`#m-${id}`)
      const discs = () => row.locator('[data-n]').evaluateAll((all) => all.map((el) => [el.getAttribute('data-n'), getComputedStyle(el, '::after').content, getComputedStyle(el, '::after').width, el.classList.contains('failed')]))
      await expect.poll(discs).toEqual([['1', '"1"', '26px', broken], ['2', '"2"', '26px', broken]])
      expect(await row.locator('.voice-unavailable').count()).toBe(broken ? 1 : 0)
      await channel.send({ content: '-# » **owner:** This one [picture 2] is cut off.', reply: { messageReference: id } })
      await expect.poll(async () => (await row.locator('.voice-transcript').allTextContents())[0]).toBe('This one 2 is cut off.')
      // Side by side they stand within the message, a broken one too.
      expect(await row.evaluate((m) => Math.max(...[...m.querySelectorAll('.media-cell')].map((c) => c.getBoundingClientRect().right)) - m.querySelector('.mosaic')!.getBoundingClientRect().right)).toBeLessThanOrEqual(0.5)
      await shot(p, `other-device-${engine}${broken ? '-broken' : ''}`)
    }
  } finally { await p.context().close() }
})

test.skipIf(!speaks)('the app is ended while one is taken back: its recording is in the box once', async () => {
  for (const after of [0, 4, 10, 20, 40]) {
    const p = await open('desktop', (p) => p.route('**/client/uploads**', () => new Promise(() => {})))
    try {
      await p.locator('.composer > input[type=file]').first().setInputFiles(pictures.slice(0, 1))
      await expect.poll(() => p.locator('.upload-tile.busy').count()).toBe(1)
      await speak(p)
      await p.keyboard.press('Enter')
      const cancel = p.locator('.message').last().getByRole('button', { name: 'Cancel' })
      await cancel.waitFor()
      await p.waitForTimeout(500)
      await p.evaluate((after) => { const b = [...document.querySelectorAll<HTMLElement>('.message button')].findLast((b) => b.textContent === 'Cancel')!; b.click(); setTimeout(() => location.reload(), after) }, after).catch(() => {})
      await p.waitForTimeout(1500)
      await p.locator('.composer textarea').waitFor()
      await expect.poll(() => p.locator('.voice-recovery').count()).toBe(1)
      await p.waitForTimeout(500)
      const held = await p.evaluate(async () => {
        const counts: number[] = []
        for (const { name } of await indexedDB.databases()) {
          const db = await new Promise<IDBDatabase>((done, no) => { const r = indexedDB.open(name!); r.onsuccess = () => done(r.result); r.onerror = no })
          if (db.objectStoreNames.contains('drafts')) counts.push(await new Promise<number>((done) => { const r = db.transaction('drafts').objectStore('drafts').getAllKeys(); r.onsuccess = () => done(r.result.filter((k) => String(k).includes(':held:')).length) }))
          db.close()
        }
        return counts.reduce((a, b) => a + b, 0)
      })
      expect(`${after} ms: ${held}`).toBe(`${after} ms: 1`)
    } finally { await p.context().close() }
  }
}, 120_000)
