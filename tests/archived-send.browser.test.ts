// An archived thread is written in like any other, as on Discord: the message box is there, and what he
// sends opens the thread again. Reading it, or a draft in it, does not.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ args: engine === 'chromium' ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] : [] }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size, app] of [['a phone', 'phone', { touch: true, ios: true }], ['a computer', 'desktop', {}]] as Array<[string, Size, object]>)
  test.skipIf(!behaviour)(`${name}: a message opens an archived thread again`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Finished last week on ${name}` })
    await thread.send('All done.')
    await thread.setArchived(true)
    const archived = async () => (await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread.id } })).archived
    const p = await f.page(size, {}, app)
    try {
      await f.go(p, `#/c/${thread.id}`)
      const banner = p.locator('.locked-banner', { hasText: 'This session is archived.' })
      await banner.waitFor()
      const box = p.locator('.app > .chat .composer textarea')
      await box.fill('One more thing')
      expect(await archived()).toBe(true)
      await box.press(name === 'a phone' ? 'Control+Enter' : 'Enter')
      if (name === 'a phone' && await box.inputValue()) await p.locator('.composer .send').tap()
      await p.locator('.messages .message:not(.sending)', { hasText: 'One more thing' }).waitFor()
      await expect.poll(archived).toBe(false)
      await banner.waitFor({ state: 'detached' })
      expect(await box.isVisible()).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

// The line goes in the middle of the send. It goes again by itself: into the thread as it was when he pressed Send,
// but never into one that was archived after that.
for (const [name, before] of [['before it was sent', true], ['after it was sent', false]] as const)
  test.skipIf(!behaviour || engine !== 'chromium')(`a voice note whose first try is lost, in a thread archived ${name}: ${before ? 'it goes by itself and opens the thread' : 'the thread stays closed'}`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Spoken into, archived ${name}` })
    await thread.send('All done.')
    if (before) await thread.setArchived(true)
    const row = async () => (await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread.id }, include: { messages: true } }))
    const p = await f.page('desktop')
    const line = { good: before }, banner = p.locator('.locked-banner', { hasText: 'This session is archived.' })
    let tries = 0
    try {
      await p.route('**/client/uploads/**', async (r) => {
        if (tries++ && line.good) return r.fallback()
        await r.abort()
      })
      await f.go(p, `#/c/${thread.id}`)
      if (before) await banner.waitFor()
      await p.getByRole('button', { name: 'Record a voice message' }).click()
      await p.locator('.recording-label[aria-busy=false]').waitFor()
      await p.waitForTimeout(700)
      await p.getByRole('button', { name: 'Send voice message' }).click()
      await expect.poll(() => tries).toBeGreaterThan(0)
      if (before) {
        await expect.poll(async () => (await row()).messages.length, { timeout: 30_000 }).toBe(2)
        expect((await row()).archived).toBe(false)
        await p.locator('.message.unsent').waitFor({ state: 'detached' })
      } else {
        await thread.setArchived(true)
        await banner.waitFor()
        line.good = true
        await p.locator('.message.unsent', { hasText: 'Thread access changed' }).waitFor({ timeout: 30_000 })
        expect((await row()).messages.length).toBe(1)
        expect((await row()).archived).toBe(true)
      }
    } finally { await p.context().close() }
  }, 60_000)
