import { afterAll, beforeAll, expect, test } from 'vitest'
import sharp from 'sharp'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

const classic = behaviour && engine === 'chromium'
let f: Fold
beforeAll(async () => {
  if (classic) f = await startFold({ classicScrollbars: true, args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] })
}, 45_000)
afterAll(async () => { await f?.stop() })

// Chromium reports styles for scrollbar parts even when it paints something
// else. Read the actual pixels along a track on a plain dark background.
async function track(p: Page, x: number, y: number, length: number, horizontal = false) {
  const clip = { x, y, width: horizontal ? length : 1, height: horizontal ? 1 : length }
  const pixels = await sharp(await p.screenshot({ clip })).greyscale().raw().toBuffer()
  return [...pixels].map(v => v > 60 ? 'x' : '.').join('')
}

for (const theme of ['dark', 'vocorum']) test.skipIf(!classic)(`channel scrollbar reveals without reflow and drags independently of the divider, ${theme}`, async () => {
  const p = await f.page({ width: 1100, height: 680 }, { theme })
  try {
    await rewriteState(p, s => ({ ...s, threads: [], favourites: [], channels: Array.from({ length: 40 }, (_, i) => ({
      id: i ? String(8100 + i) : f.demo.kimaki.id, name: `Garden ${i}`, type: 0, position: i, guild_id: s.guild!.id,
    })) }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const list = p.locator('.channel-list'), rows = list.locator('button.channel')
    const width = () => rows.first().evaluate(e => e.getBoundingClientRect().width)
    const top = () => list.evaluate(e => e.scrollTop)
    const b = (await list.boundingBox())!, x = b.x + b.width - 5, y = b.y + 32
    const ink = () => track(p, x - 3, y, 6, true)
    await p.mouse.move(650, 40)
    const before = await width()
    expect(await ink()).toBe('......')
    await p.locator('.side-title').first().hover()
    expect(await ink()).toBe('.xxxx.')
    await p.mouse.move(b.x + 60, y)
    expect(await ink()).toBe('.xxxx.')
    expect(await width()).toBe(before)
    await p.mouse.move(650, 40)
    expect(await ink()).toBe('......')

    await p.locator('.composer textarea').first().focus()
    await p.keyboard.press('Shift+F6')
    expect(await list.locator(':focus-visible').count()).toBe(1)
    expect(await ink()).toBe('.xxxx.')
    await p.keyboard.press('F6')
    expect(await ink()).toBe('......')

    await p.mouse.move(x, y)
    await p.mouse.down()
    await p.mouse.move(x + 15, y + 100, { steps: 8 })
    await p.mouse.up()
    await expect.poll(top).toBeGreaterThan(100)
    expect(await width()).toBe(before)
    const dragged = await top()
    await p.mouse.move(b.x + 50, y)
    await p.mouse.wheel(0, 100)
    await expect.poll(top).toBeGreaterThan(dragged)
    await rows.evaluateAll(items => items.slice(2).forEach(e => { e.style.display = 'none' }))
    expect(await list.evaluate(e => e.scrollHeight)).toBe(b.height)
    expect(await ink()).toBe('......')
    expect(await width()).toBe(before)
  } finally { await p.context().close() }
}, 20_000)

test.skipIf(!classic)('classic bars paint only the thumb on each axis, including Settings', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const gutter = await p.evaluate(() => {
      const sample = document.createElement('div')
      sample.className = 'settings-body'
      sample.style.cssText = 'position:fixed;top:100px;left:400px;width:300px;height:200px;overflow:auto;background:var(--bg-2);z-index:1000'
      const content = document.createElement('div')
      content.style.cssText = 'width:900px;height:600px'
      sample.append(content)
      document.body.append(sample)
      sample.scrollTo(300, 200)
      return [sample.offsetWidth - sample.clientWidth, sample.offsetHeight - sample.clientHeight]
    })
    // The one at the side stands in the lane of the list.
    expect(gutter).toEqual([8, 10])
    // The thumb is in the middle: arrow buttons would leave marks at both ends.
    expect(await track(p, 696, 100, 190)).toMatch(/^\.{30,}x{30,}\.{30,}$/)
    expect(await track(p, 400, 295, 290, true)).toMatch(/^\.{30,}x{30,}\.{30,}$/)
  } finally { await p.context().close() }
}, 20_000)
