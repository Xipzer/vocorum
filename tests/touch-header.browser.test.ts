// The chat's header on a phone and an iPad is one and the same, as Discord's (iPhone 5 Dec 008 and 024, iPad 12 Dec,
// upright): the name's line over a second line, "● 3 Online" or the thread's channel, both from one edge; a channel's and
// a thread's names start at one place, a thread's two points higher; the glyph in the name's ink. An iPad showed no
// second line and a grey glyph.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.website.threads.create({ name: 'Header lines' })
  await t.send('First note.')
  thread = t.id
}, 120_000)
afterAll(async () => { await f?.stop() })

const seen = (p: Page) => p.evaluate(() => {
  const head = document.querySelector('.app > .chat > .chat-header')!, all = head.parentElement!.getBoundingClientRect()
  const from = parseFloat(getComputedStyle(head).paddingLeft) + (head.querySelector('.menu')!.getClientRects().length ? 44 + 4 : 0)
  const at = (q: string) => { const r = head.querySelector(q)!.getBoundingClientRect(); return [r.left - all.left - from, (r.top + r.bottom) / 2 - all.top].map((v) => Math.round(v * 2) / 2) }
  const sub = [...head.querySelectorAll<HTMLElement>('.chat-sub')].filter((el) => el.getClientRects().length)
  return {
    glyph: at('.title-icon'), name: at('.title-text'), said: sub.map((el) => el.innerText), line: at(sub[0]!.matches('.sub-online') ? '.sub-online .presence' : '.sub-parent'),
    ink: [...new Set(['.title-icon', '.title-text'].map((q) => getComputedStyle(head.querySelector(q)!).color))].length,
    font: ['.chat-title', '.chat-sub'].map((q) => { const s = getComputedStyle(head.querySelector(q)!); return `${s.fontSize}/${s.lineHeight}` }), foot: head.getBoundingClientRect().bottom - all.top,
  }
})

// Within a point: an iPad's chat begins under a line of its own.
const near = (got: Awaited<ReturnType<typeof seen>>, want: { glyph: number[]; name: number[]; line: number[] }) => {
  for (const part of ['glyph', 'name', 'line'] as const) want[part].forEach((v, i) => expect(Math.abs(got[part][i]! - v), `${part}: ${got[part]} for ${want[part]}`).toBeLessThanOrEqual(1))
}

for (const [name, size] of [['an iPhone', 'phone'], ['an iPad', { width: 1180, height: 820 }]] as const)
  test.skipIf(!behaviour)(`${name}: a channel's and a thread's header stand as Discord's`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.chat-header .sub-online').waitFor()
      const channel = await seen(p)
      near(channel, { glyph: [1, 20], name: [23, 21], line: [6, 40] })
      expect(channel).toMatchObject({ ink: 1, font: ['18px/22px', '13px/16px'], foot: 56 })
      expect(channel.said).toEqual([expect.stringMatching(/^\d+ Online$/)])
      await f.go(p, `#/c/${thread}`)
      await p.locator('.chat-header .sub-parent').waitFor()
      const own = await seen(p)
      near(own, { glyph: [1, 18], name: [23, 19], line: [2, 40] })
      expect(own).toMatchObject({ ink: 1, said: ['website'] })
    } finally { await p.context().close() }
  }, 60_000)

// Xipz, 24 Dec: the Workspace in the bar, beside Talk. The name gives way, never a button.
for (const [size, large] of [[{ width: 320, height: 640 }, false], [{ width: 375, height: 812 }, false], [{ width: 440, height: 956 }, false], [{ width: 375, height: 812 }, true], [{ width: 1024, height: 768 }, false]] as const)
  test.skipIf(!behaviour)(`${size.width}${large ? ', large text' : ''}: Talk, Workspace and Search stand whole at the right, 44 each, and a long name ends in …`, async () => {
    const long = await f.demo.website.threads.create({ name: 'A long name that no phone and no tablet has the room to show whole, however wide it may be held in the hand' })
    await long.send('First note.')
    const p = await f.page(size, { theme: 'dark', ...(large && { chatFont: '24' }) }, { touch: true, ios: true })
    try {
      await p.route('**/client/state', async (r) => { const answer = await r.fetch(); await r.fulfill({ response: answer, json: { ...(await answer.json()), talk: '1' } }) })
      const bar = p.locator('.app > .chat .chat-header')
      const stand = async (names: RegExp[]) => {
        const buttons = bar.locator('.chat-actions button').filter({ visible: true })
        await expect.poll(() => buttons.count()).toBe(names.length)
        const at = []
        for (const [i, name] of names.entries()) {
          expect(await buttons.nth(i).getAttribute('aria-label')).toMatch(name)
          at.push((await buttons.nth(i).evaluate((el) => { const r = el.getBoundingClientRect(), hit = getComputedStyle(el, '::before'); return [r.left, r.right, Math.max(r.width, parseFloat(hit.width) || 0), Math.max(r.height, parseFloat(hit.height) || 0)] })))
        }
        for (const [i, [left, right, wide, high]] of at.entries()) {
          expect([wide! >= 44, high! >= 44], `${names[i]}: ${wide} x ${high}`).toEqual([true, true])
          expect(right!).toBeLessThanOrEqual(size.width)
          if (i) expect(left!).toBeGreaterThanOrEqual(at[i - 1]![1]!)
        }
        return at[0]![0]!
      }
      await f.go(p, `#/c/${long.id}`)
      const from = await stand([/^Talk to/, /^Workspace/, /^Search/])
      const name = await bar.locator('.title-text').evaluate((el) => ({ right: el.getBoundingClientRect().right, wide: el.getBoundingClientRect().width, cut: el.scrollWidth > el.clientWidth, how: getComputedStyle(el).textOverflow }))
      expect(name).toMatchObject({ cut: true, how: 'ellipsis' })
      expect(name.right).toBeLessThanOrEqual(from)
      expect(name.wide).toBeGreaterThan(60)
      // A channel has no Talk, and its Workspace all the same.
      await f.go(p, `#/c/${f.demo.website.id}`)
      await stand([/^Workspace/, /^Search/])
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('an iPhone and an iPad: the start of a channel is Discord\'s', async () => {
  for (const size of ['phone', { width: 1180, height: 820 }] as const) {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.channel-start').waitFor()
      const got = await p.locator('.channel-start').evaluate((el) => {
        const box = (q: string) => { const r = el.querySelector(q)!.getBoundingClientRect(); return { left: r.left - el.parentElement!.closest('.messages')!.getBoundingClientRect().left, top: r.top, bottom: r.bottom, wide: r.width } }
        const css = getComputedStyle(el.querySelector('p')!), icon = box('.start-icon'), title = box('h2'), line = box('p')
        return { icon: [icon.left, icon.wide], rooms: [title.top - icon.bottom, line.top - title.bottom], line: `${css.fontSize}/${css.lineHeight}`, edit: (el.querySelector('.start-edit') as HTMLElement | null)?.innerText.trim() }
      })
      expect(got).toEqual({ icon: [12, 64], rooms: [17, 8], line: '16px/20px', edit: 'Edit channel' })
    } finally { await p.context().close() }
  }
}, 90_000)
