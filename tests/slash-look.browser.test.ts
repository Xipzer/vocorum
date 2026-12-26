// A picked command on a computer, drawn as Discord's: its strip from rule to rule with an x that takes the command away, a
// chip whose line is the accent while the caret is in it, every letter where the box itself sets it, also in a value of
// several lines. A phone has no x: Backspace at the name is its way out.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { plainText } from '../web/src/command-text.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LONG = 'water the roses beside the pond, then the tulips, and write down how much each bed had. '.repeat(4).trim()
const pick = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const box = p.locator('.composer textarea').first()
  await box.fill('/new-session')
  await p.locator('.slash-item.command').first().waitFor()
  await box.press('Enter')
  await p.locator('.slash-head').waitFor()
  await expect.poll(async () => plainText(await box.inputValue())).toBe('/new-session prompt: ')
  return box
}
const x = (p: Page) => p.getByRole('button', { name: 'Remove command' })

test.skipIf(!behaviour)('a computer: the marked row, the strip, the x', async () => {
  const p = await f.page({ width: 1280, height: 800 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill('/')
    await p.locator('.slash-item.on').waitFor()
    // Discord's tones: the card #242429, the marked row #323237 with corners of 4.
    expect(await p.locator('.palette.commands').evaluate((el) => {
      const on = el.querySelector('.slash-item.on')!
      return [getComputedStyle(el).backgroundColor, getComputedStyle(on).backgroundColor, getComputedStyle(on).borderRadius]
    })).toEqual(['rgb(36, 36, 41)', 'rgba(255, 255, 255, 0.067)', '4px'])
    await pick(p)
    const at = await p.evaluate(() => {
      const r = (s: string) => document.querySelector(s)!.getBoundingClientRect()
      const head = r('.slash-head'), dock = r('.footer'), close = r('.slash-head-x'), name = r('.slash-head-name')
      return { left: head.left - dock.left, right: dock.right - head.right, top: head.top - dock.top, x: head.right - close.right, middle: Math.abs(close.top + close.height / 2 - name.top - name.height / 2) }
    })
    expect(at).toMatchObject({ left: 1, right: 1, top: 1, x: 12 })
    expect(at.middle).toBeLessThan(1)
    await x(p).click()
    await p.locator('.slash-head').waitFor({ state: 'detached' })
    expect(await box.inputValue()).toBe('')
    expect(await box.evaluate((el) => el === document.activeElement), 'the caret stays in the box').toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: the chip’s line follows the caret and its letters stand as the box sets them', async () => {
  const p = await f.page({ width: 1280, height: 800 }, { theme: 'dark' })
  try {
    const box = await pick(p), ink = p.locator('.slash-ink')
    const line = () => ink.evaluate((el) => getComputedStyle(el).filter)
    const inside = await line()
    await p.keyboard.type(LONG)
    // The layer's text on its own, without the chip, breaks and stands the same.
    expect(await p.locator('.slash-backdrop > div').evaluate((el) => {
      const places = (root: Element) => {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange(), out: number[][] = []
        for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = 0; i < n.textContent!.length; i++) {
          range.setStart(n, i); range.setEnd(n, i + 1)
          const r = range.getBoundingClientRect()
          if (/\S/.test(n.textContent![i]!)) out.push([r.left, r.top])
        }
        return out
      }
      const chip = places(el), text = el.textContent!
      const plain = el.cloneNode(false) as HTMLElement
      plain.textContent = text
      el.replaceWith(plain)
      const bare = places(plain)
      plain.replaceWith(el)
      return { rows: new Set(bare.map(([, top]) => top)).size > 1, off: Math.max(...bare.map(([left, top], i) => Math.max(Math.abs(left! - chip[i]![0]!), Math.abs(top! - chip[i]![1]!)))) }
    })).toEqual({ rows: true, off: expect.closeTo(0, 0) })
    await box.press('Control+Home')
    await expect.poll(line).not.toBe(inside)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone has no x', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.composer textarea').first().fill('/new-session')
    await p.locator('.slash-item.command').first().click()
    await p.locator('.slash-head').waitFor()
    expect(await x(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: the note of a run that did not go has the same room on both sides`, async () => {
  const p = await f.page(size)
  try {
    await p.route('**/client/commands', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 400, json: { error: 'Not now' } }) : r.fallback()))
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.composer textarea').first().fill('/new-session')
    await p.locator('.slash-item.command').first().click()
    await p.locator('.slash-head').waitFor()
    await p.keyboard.type('Water the roses')
    if (size === 'phone') await p.getByRole('button', { name: 'Run command' }).click()
    else await p.keyboard.press('Enter')
    const note = p.locator('.slash-head > .error-note')
    await note.waitFor()
    const [left, right] = await note.evaluate((el) => { const n = el.getBoundingClientRect(), h = el.parentElement!.getBoundingClientRect(); return [n.left - h.left, h.right - n.right] })
    expect([left, right]).toEqual([16, 16])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: under the row of a new thread’s model the strip stands clear of it, as the reply bar does', async () => {
  await kimakiModel(f.demo)
  const p = await f.page({ width: 1280, height: 800 }, { theme: 'dark' })
  const strip = (selector: string) => p.evaluate((selector) => {
    const bubble = document.querySelector('.new-thread-model .model-bubble')!.getBoundingClientRect(), el = document.querySelector(selector)!, dock = document.querySelector('.footer')!.getBoundingClientRect(), r = el.getBoundingClientRect()
    return { clear: r.top - bubble.bottom >= 1, corners: getComputedStyle(el).borderRadius, sides: [r.left - dock.left, dock.right - r.right] }
  }, selector)
  const stands = { clear: true, corners: '0px', sides: [1, 1] }
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await expect.poll(() => p.locator('.new-thread-model .model-pill').innerText()).toContain('Claude')
    const box = p.locator('.composer textarea').first()
    await box.fill('/pick-model')
    await p.locator('.slash-item.command').first().waitFor()
    await box.press('Enter')
    await p.locator('.slash-head').waitFor()
    await expect.poll(() => strip('.slash-head')).toEqual(stands)
    await x(p).click()
    await p.locator('.message').last().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reply' }).click()
    await p.locator('.reply-bar').waitFor()
    await expect.poll(() => strip('.reply-bar')).toEqual(stands)
  } finally { await p.context().close() }
}, 60_000)
