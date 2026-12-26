// A new hub holds one chat: a phone opens on it, where the greeting and the first steps are, not on a list of one row.
// With more in it, it opens on the list, as Discord's.
import { expect, test } from 'vitest'
import { behaviour, startEmptyFold } from './fold-kit.ts'

test.skipIf(!behaviour)('a phone opens a new hub on its only chat, and one with a second channel on the list', async () => {
  const f = await startEmptyFold()
  try {
    const list = async () => {
      const p = await f.page('phone', {}, { ios: true })
      await p.goto(f.origin)
      await p.locator('.channel-start').waitFor()
      await p.waitForTimeout(500)
      const open = await p.locator('.sidebar.open').count()
      if (!open) {
        // Back leads to the list, as from any chat.
        await p.locator('.chat-header').getByRole('button', { name: 'Channels' }).tap()
        await p.locator('.sidebar.open').waitFor()
      }
      await p.context().close()
      return open
    }
    expect(await list()).toBe(0)
    await f.hub.twin.prisma.channel.create({ data: { id: '1200000000000000902', guildId: f.hub.options.config.guildId, type: 0, name: 'ideas' } })
    await f.hub.reload()
    expect(await list()).toBe(1)
  } finally { await f.stop() }
}, 90_000)
