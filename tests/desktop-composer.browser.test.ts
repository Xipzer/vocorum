// The desktop message box against Discord's (his 1:1 captures of Discord's desktop app): one line,
// a long draft, a file in the box and the + menu. FOLD_SHOTS takes the stills for the pairs
// (fold-kit.ts); without it the checks run.

import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let thread: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  thread = await f.demo.kimaki.threads.create({ name: 'Ideas agent' })
  for (let i = 1; i <= 12; i++) await thread.send(`Note ${i}: the box below is compared with Discord's at one line, with a long draft and with a file.`)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const DRAFT = ['Proposals:', ...Array.from({ length: 30 }, (_, i) => (i % 3 === 2 ? '' : `${Math.floor(i / 3) + 1}) A line of the draft that runs on long enough to show how the box wraps it and grows with it.`)), 'The end of the draft.'].join('\n')

async function open(size: 'desktop' | 'phone' | 'ipad' = 'desktop') {
  const p = size === 'ipad' ? await f.page({ width: 820, height: 1180 }, {}, { touch: true }) : await f.page(size)
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.message', { hasText: 'Note 12:' }).waitFor()
  await p.locator('.composer textarea').waitFor()
  return p
}
// Where the box's parts are, against the box.
const parts = (p: Page) => p.evaluate(() => {
  const r = (s: string) => document.querySelector(s)?.getBoundingClientRect() ?? null
  const box = r('.footer')!, area = document.querySelector<HTMLTextAreaElement>('.composer textarea')!
  const scroller = [...document.querySelectorAll<HTMLElement>('.footer, .footer *')].find((el) => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))
  const sr = scroller?.getBoundingClientRect()
  return {
    box: { top: box.top, height: box.height, right: box.right },
    plus: r('.composer .attach'), emoji: r('.composer .emoji-button'), send: r('.composer .send'),
    scroller: scroller ? { tag: scroller.tagName.toLowerCase(), right: box.right - sr!.right, bar: scroller.offsetWidth - scroller.clientWidth } : null,
    placeholder: area.placeholder, vh: innerHeight,
  }
})

test.skipIf(!stills)('stills: one line, a long draft, a file in the box and the + menu', async () => {
  const p = await open()
  const box = p.locator('.app > .chat .footer')
  await still(p, 'composer-empty', box)
  await p.locator('.composer textarea').fill('asdasd')
  await still(p, 'composer-one-line', box)
  // His three-line draft, the caret at its end.
  await p.locator('.composer textarea').fill('asdasd\nasdsad\nasdasd')
  await p.locator('.composer textarea').focus()
  await still(p, 'composer-three-lines', box)
  await p.locator('.composer textarea').fill(DRAFT)
  await p.locator('.composer textarea').evaluate((el: HTMLTextAreaElement) => { el.setSelectionRange(0, 0); el.scrollTop = 0; el.closest('.composer')!.scrollTop = 0 })
  await still(p, 'composer-long', box)
  const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 40, g: 120, b: 160 } } }).png().toBuffer()
  await p.locator('.composer input[type=file]').setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: png })
  await p.locator('.upload-tile').waitFor()
  await p.locator('.upload-tile:not(.busy)').waitFor({ timeout: 20_000 })
  await still(p, 'composer-long-file', box)
  await p.locator('.composer textarea').fill('asd')
  await still(p, 'composer-file', box)
  await p.getByRole('button', { name: 'Add to message' }).click()
  await p.getByRole('menu').waitFor()
  await still(p, 'composer-plus-menu', box)
  await p.context().close()
}, 120_000)

test.skipIf(!behaviour)('desktop: no Send button; Enter sends; a phone and an iPad keep their Send', async () => {
  const p = await open()
  const input = p.locator('.composer textarea')
  await input.fill('Sent with Enter')
  expect((await parts(p)).send).toBeNull()
  // What stays on the right is the emoji and the voice note, as with an empty box.
  expect(await p.locator('.composer .emoji-button, .composer .mic').count()).toBe(2)
  await input.press('Enter')
  await p.locator('.message', { hasText: 'Sent with Enter' }).waitFor()
  await expect.poll(() => input.inputValue()).toBe('')
  await p.context().close()

  // Touch-first, wide or not: Enter makes a new line there, so Send stays (viewport.ts, DESKTOP).
  for (const size of ['phone', 'ipad'] as const) {
    const touch = await open(size)
    expect(await touch.evaluate(() => document.documentElement.hasAttribute('data-desktop'))).toBe(false)
    await touch.locator('.composer textarea').fill('On a touch screen')
    await touch.locator('.composer .send').waitFor()
    await touch.context().close()
  }
  const wide = await open()
  expect(await wide.evaluate(() => document.documentElement.hasAttribute('data-desktop'))).toBe(true)
  await wide.context().close()
}, 90_000)

test.skipIf(!behaviour)('replacing several short lines with more characters on one line gives the space back to chat', async () => {
  const p = await open()
  try {
    const input = p.locator('.composer textarea')
    const height = async () => (await parts(p)).box.height
    await input.fill('Ready for review')
    const single = await height()
    await input.fill('a\nb\nc\nd\ne\nf')
    expect(await height()).toBeGreaterThan(single)
    await input.selectText()
    await p.keyboard.insertText('Ready for review')
    expect(await input.inputValue()).toBe('Ready for review')
    await expect.poll(height).toBe(single)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('a draft wraps and unwraps as the chat changes width, without another keystroke', async () => {
  const p = await open()
  try {
    const input = p.locator('.composer textarea')
    const original = p.viewportSize()!
    const draft = 'The new timetable is ready for review. '.repeat(8)
    await input.fill(draft)
    const initial = (await parts(p)).box.height
    await p.setViewportSize({ width: 940, height: original.height })
    await expect.poll(async () => (await parts(p)).box.height).toBeGreaterThan(initial)
    expect(await input.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    await p.setViewportSize(original)
    await expect.poll(async () => (await parts(p)).box.height).toBe(initial)
    expect(await input.inputValue()).toBe(draft)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('on a narrow screen, arrowing through suggestions reveals each choice and Escape keeps the draft', async () => {
  const p = await open('phone')
  try {
    const input = p.locator('.composer textarea')
    await input.fill('Keep this :face')
    const list = p.getByRole('listbox', { name: 'Emoji' })
    const choices = list.getByRole('option')
    await choices.first().waitFor()
    expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    for (const key of ['ArrowUp', 'ArrowDown']) {
      await input.press(key)
      const picked = key === 'ArrowUp' ? choices.last() : choices.first()
      await expect.poll(() => picked.evaluate(el => {
        const row = el.getBoundingClientRect(), view = el.parentElement!.getBoundingClientRect()
        return el.getAttribute('aria-selected') === 'true' && row.top >= view.top && row.bottom <= view.bottom
      })).toBe(true)
    }
    await input.press('Escape')
    await list.waitFor({ state: 'detached' })
    expect(await input.inputValue()).toBe('Keep this :face')
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('desktop: a long draft grows the box to half the window; + and the icons stay on its first line; the scrollbar is at the box\'s edge', async () => {
  const p = await open()
  const one = await parts(p)
  const centre = (r: { top: number; height: number } | null) => r && Math.round(r.top + r.height / 2 - one.box.top)
  // One line: Discord's 58px box, + and the icons centred 28px below its top.
  expect(one.box.height).toBe(58)
  expect([centre(one.plus), centre(one.emoji)]).toEqual([29, 29])
  await p.locator('.composer textarea').fill(DRAFT)
  await p.locator('.composer textarea').evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0))
  const tall = await parts(p)
  // As tall as half the window, no more; it grew upward, its bottom where it was.
  expect(tall.box.height).toBe(Math.round(tall.vh / 2))
  expect(tall.box.top + tall.box.height).toBe(one.box.top + one.box.height)
  // + and the icons stay where they were against the box's top: on the first line.
  const at = (r: { top: number; height: number } | null) => r && Math.round(r.top + r.height / 2 - tall.box.top)
  expect([at(tall.plus), at(tall.emoji)]).toEqual([29, 29])
  // One scroller for the whole box, its thin bar 4px in from the box's right edge.
  expect(tall.scroller).toMatchObject({ tag: 'div' })
  expect(tall.scroller!.right).toBeLessThanOrEqual(4)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)("focus lifts the box's rule a few shades of grey, as Discord's, never the accent", async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await open(size)
    const rule = () => p.locator('.footer').evaluate((el, phone) => {
      const s = getComputedStyle(phone ? el.querySelector('.composer-box')! : el)
      const text = phone ? s.boxShadow : s.borderTopColor
      const n = text.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number)
      // color-mix() reads back as color(srgb r g b) with channels from 0 to 1.
      return text.includes('color(') ? n.map((v) => Math.round(v * 255)) : n
    }, size === 'phone')
    const blurred = await rule()
    await p.locator('.footer textarea').first().focus()
    await p.waitForTimeout(400)
    const focused = await rule()
    const lum = (c: number[]) => c[0]! + c[1]! + c[2]!
    // Brighter by a few shades, grey (channels within 8 of each other), and still dark.
    expect(lum(focused) - lum(blurred)).toBeGreaterThan(6)
    expect(lum(focused) - lum(blurred)).toBeLessThan(40)
    expect(Math.max(...focused) - Math.min(...focused)).toBeLessThan(9)
    expect(Math.max(...focused)).toBeLessThan(70)
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)("desktop: the line above the box and its fade end above the box's top rule, so the rule stays whole when the chat is scrolled up", async () => {
  const p = await open('desktop')
  await p.locator('.composer textarea').first().focus()
  const gap = await p.locator('.footer').evaluate((el) => {
    const line = el.querySelector(':scope > .status-line')
    if (!line) return null
    return el.getBoundingClientRect().top - line.getBoundingClientRect().bottom
  })
  // No line in this thread is fine; with one, it ends on or above the box's outer edge.
  if (gap !== null) expect(gap).toBeGreaterThanOrEqual(0)
  await p.context().close()
}, 60_000)

// Measured on Discord's desktop app with three files and a draft in its box (reference
// 2026-12-05 h-03): cards 218px square and 24px apart, the first 11px from the box's left edge and
// 21px under its top; inside, 8px of padding, the picture 200px wide with 8px corners and no dark
// well behind it, the name in 14px; the tools sit on the card's top edge and reach 16px past its right.
test.skipIf(!behaviour)("desktop: files in the box are Discord's cards, to the pixel", async () => {
  const p = await open()
  const picture = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer()
  await p.locator('.composer input[type=file]').first().setInputFiles([
    { name: 'wide.png', mimeType: 'image/png', buffer: await picture(1200, 800, '#243c6e') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes from the run\n') },
    { name: 'tall.png', mimeType: 'image/png', buffer: await picture(400, 900, '#78323c') },
  ])
  await expect.poll(() => p.locator('.upload-tile:not(.busy)').count(), { timeout: 20_000 }).toBe(3)
  await expect.poll(() => p.locator('.upload-tile img').evaluateAll((all) => all.every((i) => (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
  const g = await p.evaluate(() => {
    const r = (e: Element) => { const b = e.getBoundingClientRect(); return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), width: Math.round(b.width), height: Math.round(b.height) } }
    const tiles = [...document.querySelectorAll('.footer .upload-tile')]
    const [wide, tall] = [tiles[0]!.querySelector('img')!, tiles[2]!.querySelector('img')!]
    const bar = tiles[2]!.querySelector('.upload-actions')!
    const corner = bar.getBoundingClientRect()
    return {
      box: r(document.querySelector('.footer')!), tiles: tiles.map(r), wide: r(wide), tall: r(tall), bar: r(bar), name: r(tiles[0]!.querySelector('.upload-tile-name')!),
      radius: getComputedStyle(wide).borderRadius, well: getComputedStyle(tiles[0]!.querySelector('.upload-preview')!).backgroundColor, font: getComputedStyle(tiles[0]!.querySelector('.upload-tile-name')!).fontSize,
      // The tools are not cut off where they pass the card's corner.
      reachable: Boolean(document.elementFromPoint(corner.right - 6, corner.top + 6)?.closest('.upload-actions')),
    }
  })
  const [a, b, c] = g.tiles as [typeof g.box, typeof g.box, typeof g.box]
  expect([a.width, a.height, b.left - a.right, c.left - b.right]).toEqual([218, 218, 24, 24])
  expect([a.left - g.box.left, a.top - g.box.top]).toEqual([11, 21])
  // The wide picture is its own shape, centred in the 174px above the name; the tall one fills that height.
  expect([g.wide.width, g.wide.height, g.wide.left - a.left, g.wide.top - a.top]).toEqual([200, 133, 9, 29])
  expect([g.tall.width, g.tall.height, g.tall.left - c.left, g.tall.top - c.top]).toEqual([200, 174, 9, 9])
  expect([g.radius, g.well, g.font, g.name.left - a.left]).toEqual(['8px', 'rgba(0, 0, 0, 0)', '14px', 9])
  expect([g.bar.top - c.top, g.bar.right - c.right, g.reachable]).toEqual([0, 16, true])
  await p.context().close()
})
