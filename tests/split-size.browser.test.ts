import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'

test.skipIf(!behaviour)('a thread resizes from its edge without replacing either draft or squeezing the channel', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const card = p.locator('.thread-card').first()
    await card.click()
    const thread = p.locator('.split-panel')
    const main = p.locator('.app > .chat')
    const parentDraft = main.locator('.composer textarea')
    const threadDraft = thread.locator('.composer textarea')
    await parentDraft.fill('Continue in the channel')
    await threadDraft.fill('Continue in the thread')
    const box = async () => (await thread.boundingBox())!
    const start = await box()
    const drag = async (dx: number) => {
      const b = await box()
      await p.mouse.move(b.x + 1, b.y + 200)
      await p.mouse.down()
      await p.mouse.move(b.x + 1 + dx, b.y + 200, { steps: 5 })
      await p.mouse.up()
    }
    // A 1440px window has just 77px free for expansion before the channel reaches 480px.
    await drag(-50)
    expect(Math.abs((await box()).width - start.width - 50)).toBeLessThan(2)
    await drag(-760)
    expect((await main.boundingBox())!.width).toBeCloseTo(480, 0)
    await drag(550)
    expect((await box()).width).toBe(380)
    const grip = thread.getByRole('separator', { name: 'Resize thread' })
    await grip.press('ArrowLeft')
    const saved = (await box()).width
    expect(saved).toBeGreaterThan(380)
    expect(await parentDraft.inputValue()).toBe('Continue in the channel')
    expect(await threadDraft.inputValue()).toBe('Continue in the thread')
    await p.setViewportSize({ width: 1080, height: 820 })
    expect(await grip.isVisible()).toBe(false)
    await p.setViewportSize({ width: 1440, height: 900 })
    expect((await box()).width).toBe(saved)
    await grip.dblclick()
    expect((await box()).width).toBeCloseTo(start.width, 0)
    expect(await threadDraft.inputValue()).toBe('Continue in the thread')
  } finally { await f.stop() }
}, 30_000)

// Under a finger a chat is never half covered: a thread stands beside its channel or takes its whole place.
for (const [name, width, height, beside] of [['tall', 1032, 1376, false], ['small and wide', 1180, 820, false], ['wide', 1376, 1032, true]] as const)
  test.skipIf(!behaviour)(`an iPad, ${name}: a thread opened from its channel ${beside ? 'stands beside it' : 'has the chat\'s whole room'}`, async () => {
    const f = await startFold()
    try {
      const p = await f.page({ width, height }, {}, { touch: true, ios: true })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const main = p.locator('.app > .chat'), thread = p.locator('.split-panel')
      const alone = (await main.boundingBox())!
      await main.locator('.composer textarea').fill('Continue in the channel')
      await p.locator('.thread-card').first().tap()
      await thread.locator('.composer textarea').waitFor()
      const t = (await thread.boundingBox())!, c = (await main.boundingBox())!
      expect(Math.round(t.x + t.width)).toBe(width)
      if (beside) expect(Math.round(c.x + c.width)).toBeLessThanOrEqual(Math.round(t.x))
      else {
        expect(Math.abs(t.x - alone.x)).toBeLessThanOrEqual(1)
        expect(await thread.locator('.footer').boundingBox()).toEqual(await main.locator('.footer').boundingBox())
      }
      await thread.getByRole('button', { name: 'Close thread', exact: true }).tap()
      await thread.waitFor({ state: 'detached' })
      expect(await main.locator('.composer textarea').inputValue()).toBe('Continue in the channel')
    } finally { await f.stop() }
  }, 60_000)
