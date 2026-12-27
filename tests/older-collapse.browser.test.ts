// A long unfolded channel can be folded from the middle, without finding the last thread.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Locator } from 'playwright-core'
import { ownClock } from './clock-kit.ts'
import { rewriteState } from './helpers.ts'
import { MODES, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // One genuine old thread supplies the metadata for the long list below.
  ownClock()
  try {
    vi.setSystemTime(Date.now() - 30 * 3_600_000)
    const t = await f.demo.website.threads.create({ name: 'Release notes' })
    await t.send('Done.')
  } finally { vi.useRealTimers() }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const touch of [false, true]) {
  test.skipIf(!ready)(`${touch ? 'phone' : 'desktop'}: Hide older keeps the replacement under the reader`, async () => {
    const p = await f.page(touch ? 'phone' : 'desktop', { theme: touch ? 'dark' : 'vocorum' }, { touch, ios: touch })
    try {
      await rewriteState(p, state => {
        const channel = state.channels.find(c => c.id === f.demo.website.id)!
        const old = state.threads.find(t => t.name === 'Release notes')!
        const position = 'position' in channel && typeof channel.position === 'number' ? channel.position : 0
        const others = Array.from({ length: 80 }, (_, i) => ({
          ...channel, position: position + (i < 40 ? i - 40 : i - 39),
          id: String(BigInt(channel.id) + BigInt(10000 + i)), name: `neighbour-${i}`,
        }))
        const threads = Array.from({ length: 40 }, (_, i) => ({ ...old, id: String(BigInt(old.id) - BigInt(i + 1)), name: `Older ${i}`, last_message_id: null }))
        return { ...state, channels: [...state.channels, ...others], threads: [...state.threads, ...threads] }
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (touch) await p.locator('.chat-header .menu').first().tap()
      const list = p.locator('.sidebar .channel-list')
      const older = list.getByRole('button', { name: /older threads in #website/ })
      const hide = list.getByRole('button', { name: 'Hide older', exact: true })
      const centre = (el: Locator) => el.evaluate(node => {
        const b = node.getBoundingClientRect()
        return b.y + b.height / 2
      })
      const press = (el: Locator) => touch ? el.tap() : el.click()
      await press(older)
      await hide.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await p.mouse.move(0, 0)
      const before = await centre(hide)
      await press(hide)
      await older.waitFor()
      // Include mutation and resize callbacks, not just the first DOM update.
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      const after = await centre(older)
      expect(Math.abs(after - before)).toBeLessThanOrEqual(1)
      expect(await older.evaluate(el => el === document.activeElement)).toBe(true)
      expect(p.url()).toContain(`#/c/${f.demo.kimaki.id}`)
    } finally { await p.context().close() }
  }, 40_000)
}

for (const size of ['phone', 'tablet', 'desktop'] as const) {
  for (const [mode, app] of size === 'desktop' ? [['a browser', {}] as const] : MODES) {
    test.skipIf(!ready)(`${size} as ${mode}: fold older threads in place while scrolled through them`, async () => {
      for (const theme of stage ? ['dark', 'vocorum'] : ['vocorum']) {
        const touch = size !== 'desktop'
        const p = await f.page(size === 'tablet' ? { width: 1376, height: 1032 } : size, { theme }, { touch, ...app })
        try {
          await rewriteState(p, state => {
            const source = state.threads.find(t => t.name === 'Release notes')!
            const more = Array.from({ length: 42 }, (_, i) => ({ ...source, id: String(BigInt(source.id) - BigInt(i + 1)), name: `Release notes ${i + 1}`, last_message_id: null }))
            return { ...state, threads: [...state.threads, ...more] }
          })
          await f.go(p, `#/c/${f.demo.kimaki.id}`)
          if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
          const list = p.locator('.sidebar .channel-list')
          const older = list.getByRole('button', { name: /older threads in #website/ })
          // With no visible child, the two independent actions share one row.
          const parent = list.locator(`[data-nav="${f.demo.website.id}"]`)
          await older.waitFor()
          const channelBox = (await parent.boundingBox())!
          const olderBox = (await older.boundingBox())!
          expect(olderBox.y + olderBox.height / 2).toBeCloseTo(channelBox.y + channelBox.height / 2, 0)
          expect(olderBox.x).toBeGreaterThanOrEqual(channelBox.x + channelBox.width)
          await (touch ? older.tap() : older.click())
          await list.getByText('Release notes 22', { exact: true }).waitFor()
          await list.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2 })
          await p.mouse.move(0, 0)
          const visible = (button: Locator) => button.evaluate(el => {
            const b = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
          })
          expect(await visible(list.getByRole('button', { name: 'Hide older', exact: true }))).toBe(false)
          if (stage) await list.screenshot({ path: `${shots}/${stage}-${size}-${mode.replace(' ', '-')}-${theme}.png` })
          if (stage === 'before') continue
          const fold = list.getByRole('button', { name: 'Show less in #website' })
          expect(await visible(fold)).toBe(true)
          // Right under the list's edge: no thread that goes by shows over it.
          expect(await list.locator('.unfolded-head').evaluate(el => el.getBoundingClientRect().top - el.closest('.channel-list')!.getBoundingClientRect().top)).toBe(0)
          expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
          await (touch ? fold.tap() : fold.click())
          await older.waitFor()
          expect(await visible(older)).toBe(true)
          expect(await list.getByText('Release notes 22', { exact: true }).count()).toBe(0)
          expect(p.url()).toContain(`#/c/${f.demo.kimaki.id}`)
          // A collapsed short list must not retain a viewport of blank scrolling room.
          await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0)
          await older.click()
          await fold.focus()
          await p.keyboard.press('Enter')
          await older.waitFor()
          expect(await visible(older)).toBe(true)
          expect(await older.evaluate(el => el === document.activeElement)).toBe(true)
        } finally { await p.context().close() }
      }
    }, 60_000)
  }
}
