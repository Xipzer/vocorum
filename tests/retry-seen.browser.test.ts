import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

// Retry on what could not be loaded (web/src/NotLoaded.tsx): refused at once, the same note was back after a frame, and
// the press looked as if nothing had come of it.
let f: Fold, chat = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const thread = await f.demo.website.threads.create({ name: 'Nothing comes in' })
  await thread.send('One')
  chat = thread.id
}, 60_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('a Retry that is refused at once shows its ring and the cross, and then it can be pressed again', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    let asked = 0, refuse = true
    await p.route(`**/client/channels/${chat}/messages*`, async (route) => {
      asked++
      await (refuse ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"no"}' }) : route.fallback())
    })
    await f.go(p, `#/c/${chat}`)
    const retry = p.locator('.not-loaded button')
    await retry.waitFor()
    await p.waitForTimeout(800)
    await p.evaluate(() => {
      const w = window as unknown as { marks: string[] }
      w.marks = []
      const look = () => {
        const mark = document.querySelector('.not-loaded button .waits')?.getAttribute('data-mark') ?? 'none'
        if (w.marks.at(-1) !== mark) w.marks.push(mark)
        requestAnimationFrame(look)
      }
      look()
    })
    for (let i = 1; i <= 2; i++) {
      const before = asked
      await retry.tap()
      await expect.poll(() => p.evaluate(() => (window as unknown as { marks: string[] }).marks.join())).toMatch(new RegExp(`^none(,waiting,failed,none){${i}}$`))
      expect(asked).toBeGreaterThan(before)
    }
    // By a key: the focus is on it again.
    await retry.focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => p.evaluate(() => (window as unknown as { marks: string[] }).marks.length)).toBe(10)
    expect(await retry.evaluate((el) => el === document.activeElement)).toBe(true)
    refuse = false
    await retry.tap()
    await p.locator('.app > .chat .message').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)
