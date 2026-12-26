// An iPad's message box, as Discord's there: Send as far in from the box's right edge as + is from
// its left, in portrait and landscape. What stands on the box keeps its size and its place: a file's
// picture is whole beside a long draft, and the jump arrow ends where the box ends.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: Send and + stand as far in from the box's edges`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea')
    await box.fill('Symmetry')
    const at = await box.evaluate((t) => {
      const c = t.closest('.composer')!.getBoundingClientRect(), s = t.closest('.composer-box')!.querySelector('.send')!.getBoundingClientRect(), a = t.closest('.composer-box')!.querySelector('.attach')!.getBoundingClientRect()
      return { plus: a.left + a.width / 2 - c.left, send: c.right - (s.left + s.width / 2), gap: c.right - s.right }
    })
    expect(Math.abs(at.plus - at.send)).toBeLessThanOrEqual(1)
    expect(at.gap).toBeGreaterThanOrEqual(6)
    await p.context().close()
  }, 60_000)

  test.skipIf(!ready)(`iPad ${size.width}x${size.height}: a long draft leaves a file's picture whole`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea')
    await p.locator('.composer input[type=file]').setInputFiles([{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }])
    await p.locator('.upload-row .upload-thumb').waitFor()
    const row = () => p.locator('.footer > .upload-row').evaluate((r) => {
      const b = r.getBoundingClientRect(), t = r.querySelector('.upload-thumb')!.getBoundingClientRect(), c = r.closest('.footer')!.querySelector('.composer')!.getBoundingClientRect()
      return { height: b.height, thumb: t.height, whole: t.bottom <= b.bottom + 0.5, over: c.top - t.bottom }
    })
    const short = await row()
    await box.fill(Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n'))
    await expect.poll(() => box.evaluate((t) => t.closest('.composer')!.getBoundingClientRect().height)).toBeGreaterThan(200)
    expect(await row()).toEqual(short)
    expect(short.whole).toBe(true)
    // So does the + drawer under it: its actions are whole on the screen.
    await p.locator('.composer .attach').tap()
    const actions = p.locator('.attach-sheet .attach-bar')
    await expect.poll(() => actions.evaluate((e) => Math.round(innerHeight - e.getBoundingClientRect().bottom))).toBeGreaterThanOrEqual(8)
    expect(await actions.evaluate((e) => e.getBoundingClientRect().height)).toBeGreaterThanOrEqual(60)
    await p.context().close()
  }, 60_000)

  test.skipIf(!ready)(`iPad ${size.width}x${size.height}: the jump arrow ends where the message box ends`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.messages .message').first().waitFor()
    await p.locator('.messages').evaluate((el) => { const row = el.querySelector('.message')!; for (let i = 0; i < 40; i++) row.before(row.cloneNode(true)) })
    await p.locator('.messages').evaluate((el) => { el.scrollTop = el.scrollHeight / 4; el.dispatchEvent(new Event('scroll')) })
    await p.locator('.present-button').waitFor()
    const right = (q: string) => p.locator(q).first().evaluate((e) => e.getBoundingClientRect().right)
    expect(await right('.present-button')).toBe(await right('.footer'))
    await p.context().close()
  }, 60_000)
}
