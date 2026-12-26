// A server that holds nobody but its owner has no agent: its channels say so at their start and lead to where one answers.
// And Settings, Members calls the agent of a hub with one computer what the chat calls it.
import { expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { behaviour, startFold } from './fold-kit.ts'

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: a channel of his own new server leads to his agent, until somebody else is in it`, async () => {
    const f = await startFold()
    try {
      const { hub } = f, { paths, config } = hub.options
      const general = (guildId: string) => hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId, name: 'general', type: 0 } })
      const home = await general(config.guildId), garden = await hub.store.addGuild('Garden')
      initHub(paths, { generalAgent: { channelId: home.id, machine: 'workstation' } })
      await hub.reload()
      const here = await general(garden.id)
      const p = await f.page(size)
      await f.go(p, `#/c/${here.id}`)
      const start = p.locator('.channel-start'), line = start.locator('.start-project p')
      await start.waitFor()
      await expect.poll(() => line.allInnerTexts()).toEqual(['No agent is in this server. Yours answers in Home.'])
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/alone-${size}.png` })
      await line.getByRole('button', { name: 'Home' }).click()
      await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${home.id}`)
      await start.waitFor()
      expect(await start.innerText()).not.toContain('No agent is in this server')
      await f.go(p, `#/c/${here.id}`)
      await expect.poll(() => line.count()).toBe(1)
      await hub.twin.addGuildMember({ userId: await hub.twin.createUser({ username: 'sam' }), guildId: garden.id })
      await hub.reload()
      await p.reload()
      await start.waitFor()
      await expect.poll(() => line.count()).toBe(0)
    } finally { await f.stop() }
  }, 90_000)
}
