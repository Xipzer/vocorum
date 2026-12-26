// While the window is drawn narrower and wider, or the iPad is turned: he reads on where he read, what he typed and what he
// had open is there, and the keyboard stays where it was.
import type { TextChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, long: TextChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  long = await f.demo.kimaki.guild.channels.create({ name: 'long-reading' }) as TextChannel
  for (let i = 0; i < 70; i++) await long.send(`Line ${i}: ${'the boats came in with the tide and the harbour was full again. '.repeat(1 + (i * 7) % 5)}`)
}, 90_000)
afterAll(async () => { await f?.stop() })

type Size = [width: number, height: number]
const between = (from: Size, to: Size, steps: number): Size[] => Array.from({ length: steps }, (_, i) => [0, 1].map((k) => Math.round(from[k]! + ((to[k]! - from[k]!) * (i + 1)) / steps)) as Size)
const DRAGS: Array<{ name: string; kind: 'desktop' | 'tablet'; sizes: Size[] }> = [
  { name: 'a window drawn narrow and wide again', kind: 'desktop', sizes: [...between([1440, 900], [800, 900], 16), ...between([800, 900], [1440, 900], 16)] },
  { name: 'a window drawn low and high again', kind: 'desktop', sizes: [...between([1440, 900], [1440, 520], 10), ...between([1440, 520], [1440, 900], 10)] },
  { name: 'an iPad turned and turned back', kind: 'tablet', sizes: [[820, 1180], [1180, 820], [820, 1180], [1180, 820]] },
]
const opened = (kind: 'desktop' | 'tablet', [width, height]: Size) => f.page({ width, height }, {}, kind === 'tablet' ? { touch: true, ios: true } : {})
/** The message he reads: a computer keeps the head of the list, a touch screen its foot (reading-place.ts). `by`: how far from there. */
const reading = (p: Page, foot = false) => p.evaluate((foot) => {
  const list = document.querySelector('.app > .chat .messages')!, box = list.getBoundingClientRect(), rows = [...list.querySelectorAll('.message')]
  const row = foot ? rows.findLast((m) => m.getBoundingClientRect().bottom <= box.bottom)! : rows.find((m) => m.getBoundingClientRect().top >= box.top)!, r = row.getBoundingClientRect()
  return { id: row.id, by: Math.round(foot ? box.bottom - r.bottom : r.top - box.top), end: Math.round(list.scrollHeight - list.clientHeight - list.scrollTop) }
}, foot)
const standsBy = (p: Page, id: string, foot: boolean) => p.evaluate(([id, foot]) => {
  const box = document.querySelector('.app > .chat .messages')!.getBoundingClientRect(), r = document.getElementById(id)?.getBoundingClientRect()
  return r ? Math.round(foot ? box.bottom - r.bottom : r.top - box.top) : null
}, [id, foot] as const)
const settled = (p: Page) => p.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))

for (const { name, kind, sizes } of DRAGS) {
  test.skipIf(!behaviour)(`he reads on where he read: ${name}`, async () => {
    const first = sizes.at(-1)!, p = await opened(kind, first)
    try {
      await f.go(p, `#/c/${long.id}`)
      await p.locator('.message').nth(20).waitFor()
      const box = p.locator('.app > .chat .composer textarea').first()
      await box.fill('Half a sentence that')
      await box.focus()
      const list = p.locator('.app > .chat .messages')
      await list.hover()
      if (kind === 'desktop') await p.mouse.wheel(0, -1600)
      else await list.evaluate((el) => { el.scrollTop -= 1600 })
      await p.waitForTimeout(400)
      const foot = kind === 'tablet', was = await reading(p, foot), moved: string[] = []
      expect(was.end, 'he reads above the end').toBeGreaterThan(400)
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height })
        await settled(p)
        const now = await standsBy(p, was.id, foot)
        // The one beside it, half seen, keeps its place; its lines more or fewer move this one a little, and it is back with the size, but for a
        // hair: WebKit scrolls by whole pixels, over thirty steps.
        const same = width === first[0] && height === first[1]
        if (now === null || Math.abs(now - was.by) > (same ? 4 : 90)) moved.push(`${width}x${height}: ${was.by} -> ${now}`)
        if (await box.inputValue() !== 'Half a sentence that') moved.push(`${width}x${height}: his words are gone`)
        if (!(await box.evaluate((el) => el === document.activeElement))) moved.push(`${width}x${height}: the keyboard left the box`)
      }
      expect(moved).toEqual([])
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!behaviour)(`the newest message stays in view: ${name}`, async () => {
    const first = sizes.at(-1)!, p = await opened(kind, first)
    try {
      await f.go(p, `#/c/${long.id}`)
      await p.locator('.message').nth(20).waitFor()
      await expect.poll(async () => (await reading(p)).end).toBeLessThanOrEqual(1)
      const off: string[] = []
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height })
        await settled(p)
        const { end } = await reading(p)
        if (end > 1) off.push(`${width}x${height}: ${end} above the end`)
      }
      expect(off).toEqual([])
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour)('what is open stays open, its words and the keyboard with it, while the window changes', async () => {
  const lost: string[] = []
  for (const [kind, sizes] of [['desktop', DRAGS[0]!.sizes.filter((_, i) => i % 3 === 0)], ['tablet', DRAGS[2]!.sizes]] as const) {
    const p = await opened(kind, sizes.at(-1)!)
    const press = (at: ReturnType<Page['locator']>) => (kind === 'tablet' ? at.tap() : at.click())
    const OPEN: Array<[name: string, open: () => Promise<unknown>, box: string]> = [
      ['the member list', () => p.keyboard.press('Escape').then(() => p.locator('.app > .chat .composer textarea').first().fill('/members')).then(() => p.waitForTimeout(400)).then(() => p.keyboard.press('Enter')), '.members-panel'],
      ['the emoji picker', () => press(p.locator('.app > .chat .composer').getByRole('button', { name: 'Emoji' }).first()), '.emoji-picker'],
      ['the quick switcher', () => p.keyboard.press('Control+k'), '.switcher'],
    ]
    for (const [name, open, box] of OPEN) {
      await p.setViewportSize(kind === 'tablet' ? { width: 1180, height: 820 } : { width: 1440, height: 900 })
      await f.go(p, `#/c/${long.id}`)
      await p.locator('.message').nth(5).waitFor()
      await open()
      const it = p.locator(box).first(), field = it.locator('input').first()
      await it.waitFor()
      const typed = await field.isVisible()
      if (typed) { await field.fill('har'); await field.focus() }
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height })
        await settled(p)
        const at = `${name}, ${kind}, ${width}x${height}`
        if (!(await it.isVisible())) { lost.push(`${at}: shut`); break }
        const r = (await it.boundingBox())!
        if (r.x < -1 || r.y < -1 || r.x + r.width > width + 1 || r.y + r.height > height + 1) lost.push(`${at}: outside the window, ${[r.x, r.y, r.width, r.height].map(Math.round)}`)
        if (typed && (await field.inputValue()) !== 'har') lost.push(`${at}: its words are gone`)
        if (typed && !(await field.evaluate((el) => el === document.activeElement))) lost.push(`${at}: the keyboard left it`)
      }
      await p.keyboard.press('Escape')
      await p.waitForTimeout(300)
    }
    await p.context().close()
  }
  expect(lost).toEqual([])
}, 180_000)
