// An archived thread is written in like any other, as on Discord: the message box is there, and what he
// sends opens the thread again. Reading it, or a draft in it, does not.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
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
