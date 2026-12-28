// What is empty round the message box's field is the field's (web/src/message-box.ts), wherever a message box stands: a mouse
// has the whole foot of the chat for it, a finger the box as it is drawn. What says or does something there keeps its press,
// and so do words that are being picked.
import fs from 'node:fs'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { dock, list, mac, samsMac } from './dock-kit.ts'
import { behaviour, engine, startFold, type Fold, type Size } from './fold-kit.ts'
import { kimakiModel } from './kimaki-model-bot.ts'
import { CONTROLS } from './strips-kit.ts'
import { channels, docked, PICTURE, type Walk } from './surfaces-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  process.env['VOCORUM_DOCK'] = '1'
  f = await startFold()
}, 60_000)
afterAll(async () => { delete process.env['VOCORUM_DOCK']; await f?.stop() })

const FOOT = '.chat-foot, .dock-foot'
type Spot = { on: string; x: number; y: number }
/** What is empty in the foot, by the element a press there meets: the first, the middle and the last place of each. */
const empty = (foot: Locator): Promise<Spot[]> => foot.evaluate((foot, controls) => {
  const found: Record<string, Array<[number, number]>> = {}, box = foot.getBoundingClientRect()
  for (let y = Math.ceil(box.top); y < Math.floor(box.bottom); y++) for (let x = Math.ceil(box.left); x < Math.floor(box.right); x += 3) {
    const el = document.elementFromPoint(x, y)
    if (el && foot.contains(el) && !el.closest(controls)) (found[el.classList[0] ?? el.localName] ??= []).push([x, y])
  }
  return Object.entries(found).flatMap(([on, all]) => [0, all.length >> 1, all.length - 1].map((i) => ({ on, x: all[i]![0], y: all[i]![1] })))
}, CONTROLS)
// The ground of the foot. What else has no control under it there is a line that says something, or a file.
const GROUND = ['chat-foot', 'dock-foot', 'footer', 'composer-box', 'composer', 'inline-ways', 'upload-tiles', 'upload-row']
const grounds = async (foot: Locator) => (await empty(foot)).filter((s) => GROUND.includes(s.on))
const blur = (p: Page) => p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
const writes = (field: Locator) => field.evaluate((el) => el === document.activeElement)
/** Presses each place, with no field focused before, and says which brought the caret. */
async function pressed(p: Page, field: Locator, spots: Spot[]) {
  const out: Record<string, boolean[]> = {}
  for (const { on, x, y } of spots) {
    await blur(p)
    await p.mouse.click(x, y)
    ;(out[on] ??= []).push(await writes(field))
  }
  return out
}
const ALL = [true, true, true], NONE = [false, false, false]
/** Pressed anywhere, each writes; and there is at least what every foot has. */
async function allWrite(p: Page, foot: Locator, field: Locator) {
  const all = await pressed(p, field, await grounds(foot))
  expect(Object.keys(all)).toEqual(expect.arrayContaining(['chat-foot', 'composer', 'footer']))
  expect(Object.entries(all).filter(([, writes]) => writes.includes(false))).toEqual([])
}

const open = async (size: Size, hash = `#/c/${f.demo.website.id}`, touch = false) => {
  const p = await f.page(size, {}, { touch, ios: touch, motion: 'reduced' })
  await f.go(p, hash)
  const foot = p.locator('.app > .chat > .chat-foot'), field = foot.locator('textarea')
  await field.waitFor()
  await p.locator('.app > .chat .message').last().waitFor()
  await p.waitForTimeout(400)
  return { p, foot, field }
}

for (const [where, way] of [
  ['a chat', async () => {}],
  ['a chat with a search beside it', async (p) => { await p.keyboard.press('Control+f'); await p.locator('.search-panel').waitFor() }],
] as Array<[string, (p: Page) => Promise<void>]>) test.runIf(behaviour)(`computer: every empty place of the foot writes: ${where}`, async () => {
  const { p, foot, field } = await open('desktop')
  try {
    await way(p)
    await p.waitForTimeout(300)
    await allWrite(p, foot, field)
  } finally { await p.context().close() }
}, 60_000)

test.runIf(behaviour)('computer: every empty place of the foot writes: where a message starts a thread', async () => {
  await kimakiModel(f.demo)
  await f.demo.kimaki.send('The next one starts here.')
  const { p, foot, field } = await open('desktop', `#/c/${f.demo.kimaki.id}`)
  try {
    await p.locator('.new-thread-model .model-pill').waitFor()
    await allWrite(p, foot, field)
  } finally { await p.context().close() }
}, 60_000)

test.runIf(behaviour)('computer: a thread beside its channel: each foot writes in its own box', async () => {
  const { p, foot, field } = await open('desktop', `#/c/${f.demo.kimaki.id}`)
  try {
    await p.locator('.thread-card', { hasText: 'Fix footer on short turns' }).first().click()
    const beside = p.locator('.split-panel .chat-foot'), its = beside.locator('textarea')
    await its.waitFor()
    await p.waitForTimeout(400)
    for (const [one, box, other] of [[foot, field, its], [beside, its, field]] as const) {
      const [spot] = (await grounds(one)).filter((s) => s.on === 'chat-foot').slice(1)
      await blur(p)
      await p.mouse.click(spot!.x, spot!.y)
      expect([await writes(box), await writes(other)]).toEqual([true, false])
    }
  } finally { await p.context().close() }
}, 60_000)

for (const touch of [false, true]) test.runIf(behaviour)(`${touch ? 'phone' : 'computer'}: a docked chat's box writes as a chat's does`, async () => {
  const p = await f.page(touch ? 'phone' : 'desktop', {}, { touch, motion: 'reduced' })
  try {
    const at = { p, f, touch, screen: touch ? 'phone' : 'computer' } as Walk
    await docked(at, { list: list([dock({ label: 'Sam', devices: [mac, samsMac] })]), said: { 'dock-sam': { messages: [{ id: 'm1', device: samsMac.id, mine: false, text: 'Did the keys arrive?', at: Date.now() - 3600_000, copiedFrom: null }], lines: [], more: false } } })
    await channels(at)
    await p.getByRole('button', { name: 'Direct messages' }).first().click()
    await p.locator('.dock-list .channel', { hasText: 'Sam' }).click()
    await p.getByRole('button', { name: 'Start writing' }).click()
    const field = p.getByPlaceholder('Message Sam')
    await field.waitFor()
    await p.waitForTimeout(400)
    const all = await pressed(p, field, await grounds(p.locator('.dock-foot')))
    if (touch) expect(all).toMatchObject({ composer: ALL, 'composer-box': ALL, footer: NONE })
    else expect([Object.keys(all).length > 1, Object.values(all).flat().includes(false)]).toEqual([true, false])
  } finally { await p.context().close() }
}, 60_000)

test.runIf(behaviour)('the caret stays where it stood, and in a box that never had it goes behind the words', async () => {
  const { p, foot, field } = await open('desktop')
  try {
    await field.fill('Hello from the harbour')
    await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5))
    const spots = await grounds(foot), caret = () => field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])
    for (const { x, y } of spots) {
      await p.mouse.click(x, y)
      expect([await writes(field), await caret()]).toEqual([true, [5, 5]])
    }
    await blur(p)
    await p.mouse.click(spots[0]!.x, spots[0]!.y)
    expect([await writes(field), await caret()]).toEqual([true, [5, 5]])
    // In another field as he presses.
    await p.keyboard.press('Control+f')
    await p.locator('.search-panel textarea, .search-panel input').first().focus()
    const [spot] = (await grounds(foot)).filter((s) => s.on === 'footer')
    await p.mouse.click(spot!.x, spot!.y)
    expect([await writes(field), await caret()]).toEqual([true, [5, 5]])
    // The draft of a page he has just opened.
    await expect.poll(() => p.evaluate(() => JSON.stringify(localStorage)), { timeout: 5_000 }).toContain('Hello from the harbour')
  } finally { await p.context().close() }
  const again = await open('desktop')
  try {
    await again.field.fill('')
    await again.field.evaluate((el: HTMLTextAreaElement) => { const fresh = el.cloneNode() as HTMLTextAreaElement; fresh.value = 'Never written in'; el.replaceWith(fresh) })
    const [spot] = (await grounds(again.foot)).filter((s) => s.on === 'footer')
    await again.p.mouse.click(spot!.x, spot!.y)
    expect(await again.field.evaluate((el: HTMLTextAreaElement) => [el === document.activeElement, el.selectionStart])).toEqual([true, 'Never written in'.length])
  } finally { await again.p.context().close() }
}, 60_000)

test.runIf(behaviour)('words being picked stay picked, whether the press ends on the foot or began there, and a drag along it is no press', async () => {
  const { p, foot, field } = await open('desktop')
  try {
    const words = (await p.locator('.app > .chat .message .markdown').last().boundingBox())!
    const spot = (await grounds(foot)).find((s) => s.on === 'footer')!
    const picked = () => p.evaluate(() => getSelection()!.toString().length)
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, wrote = false) => {
      await (wrote ? field.focus() : blur(p))
      await p.evaluate(() => getSelection()!.removeAllRanges())
      await p.mouse.move(from.x, from.y)
      await p.mouse.down()
      await p.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
      await p.mouse.move(to.x, to.y)
      await p.mouse.up()
      return [await picked() > 0, await writes(field)]
    }
    const at = { x: words.x + 4, y: words.y + words.height / 2 }
    expect(await drag(at, spot), 'down to the foot').toEqual([true, false])
    expect(await drag(spot, at), 'up from the foot').toEqual([true, false])
    expect(await drag(spot, at, true), 'up from the foot, the caret in the box').toEqual([true, false])
    expect((await drag(spot, { x: spot.x + 40, y: spot.y }))[1], 'along the foot').toBe(false)
    // With Shift a press is the end of what he picks, and the browser's: WebKit lets go of the words there.
    await p.mouse.click(at.x + 10, at.y, { clickCount: 2 })
    expect(await picked(), 'a word picked by two clicks').toBeGreaterThan(0)
    await p.keyboard.down('Shift')
    await p.mouse.click(spot.x, spot.y)
    await p.keyboard.up('Shift')
    expect([await picked() > 0, await writes(field)], 'with Shift').toEqual([engine !== 'webkit', false])
    // The other button is the menu's.
    await blur(p)
    await p.mouse.click(spot.x, spot.y, { button: 'right' })
    expect(await writes(field), 'the right button').toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.runIf(behaviour)('a file in the box and a line that says something keep their press', async () => {
  const { p, field } = await open('desktop')
  try {
    await p.locator('input[type=file]').first().setInputFiles([{ name: 'harbour.png', mimeType: 'image/png', buffer: fs.readFileSync(PICTURE) }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('one line') }])
    const tile = p.locator('.upload-tile')
    await tile.nth(1).waitFor()
    await p.waitForTimeout(400)
    for (const one of await tile.all()) {
      const r = (await one.boundingBox())!
      await blur(p)
      await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2)
      expect(await writes(field)).toBe(false)
      await p.keyboard.press('Escape')
    }
    // Beside them it is the box again.
    await p.waitForTimeout(300)
    const last = (await tile.last().boundingBox())!, box = (await p.locator('.app > .chat .footer').boundingBox())!
    await blur(p)
    await p.mouse.click(box.x + box.width - 60, last.y + last.height / 2)
    expect(await writes(field)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// WebKit's test build has no microphone.
test.runIf(behaviour && engine === 'chromium')('under a recording a press on the foot does nothing: the field in it is out of sight', async () => {
  const p = await f.page('desktop', {}, { motion: 'reduced' })
  try {
    await p.addInitScript(() => { MediaDevices.prototype.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Record a voice message' }).click()
    await p.locator('.recording-label[aria-busy=false]').waitFor()
    const foot = p.locator('.app > .chat > .chat-foot'), all = await pressed(p, foot.locator('textarea'), await grounds(foot))
    expect([Object.keys(all).length > 1, Object.values(all).flat().includes(true)]).toEqual([true, false])
    expect(await p.locator('.recording-label').count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

for (const [device, size] of [['phone', 'phone'], ['iPad', { width: 1032, height: 1376 }]] as const) test.runIf(behaviour)(`${device}: a finger has the box as it is drawn, and round that nothing`, async () => {
  const { p, foot, field } = await open(size, undefined, true)
  try {
    // By the mouse: Chromium moves a tap near two targets to the one it takes for meant.
    const spots = await grounds(foot)
    expect(await pressed(p, field, spots)).toEqual(device === 'phone' ? { composer: ALL, 'composer-box': ALL, footer: NONE } : { 'chat-foot': NONE, composer: ALL, footer: ALL })
    // The keyboard goes with the caret, so that never leaves the field.
    await field.focus()
    await field.evaluate((el) => el.addEventListener('blur', () => { document.body.dataset['left'] = 'yes' }, { once: true }))
    for (const { x, y } of spots.filter((s) => s.on === 'composer')) await p.mouse.click(x, y)
    expect([await writes(field), await p.evaluate(() => document.body.dataset['left'])]).toEqual([true, undefined])
  } finally { await p.context().close() }
}, 60_000)
