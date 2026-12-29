// A server that holds nobody but its owner has no agent: its channels say so at their start and lead to where one answers.
// One press there brings the agent in, with a project of that server.
// And Settings, Members calls the agent of a hub with one computer what the chat calls it.
import { expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { folderKimaki } from './folder-kimaki.ts'
import { behaviour, startFold } from './fold-kit.ts'
import { TestDevice } from './helpers.ts'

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
      // The people of a server that came from Discord are named in it, and none of them has been here: what he writes there still
      // reaches no one, and in a chat with a past its start is far away. So it is said under his message too.
      const userId = await hub.twin.createUser({ username: 'sam' })
      await hub.twin.addGuildMember({ userId, guildId: garden.id })
      await hub.reload()
      await p.reload()
      await start.waitFor()
      await expect.poll(() => line.count()).toBe(1)
      const box = p.locator('.composer textarea'), under = p.locator('.nobody-answers')
      expect(await under.count()).toBe(0)
      await box.fill('Can you help me?')
      await box.press('Enter')
      await expect.poll(async () => (await under.allInnerTexts()).map((words) => words.trim())).toEqual(['No agent is in this server. Yours answers in Home.'])
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/alone-under-${size}.png` })
      // Sam comes: from then on somebody can answer.
      const login = 'sam@example.test'
      await hub.store.setProfile(userId, { tailscaleLogin: login })
      await hub.refreshLogins()
      await new TestDevice(hub, { 'tailscale-user-login': login }).pair(await hub.store.createPairing('sam', { userId }))
      await p.reload()
      await start.waitFor()
      await expect.poll(() => line.count()).toBe(0)
      expect(await under.count()).toBe(0)
    } finally { await f.stop() }
  }, 90_000)
}

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: one press in his own new server brings his agent in, and only the name is asked`, async () => {
    const f = await startFold()
    const maple = await folderKimaki(f.hub, 'maple', '/srv/Projects')
    try {
      const { hub } = f, { paths, config } = hub.options
      const home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, name: 'general', type: 0 } })
      initHub(paths, { generalAgent: { channelId: home.id, machine: 'maple' } })
      // The first server no longer has the name it was made with.
      await hub.store.renameGuild(config.guildId, 'Playground')
      const garden = await hub.store.addGuild('Garden')
      await hub.reload()
      const here = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: garden.id, name: 'general', type: 0 } })
      const p = await f.page(size)
      await f.go(p, `#/c/${here.id}`)
      const start = p.locator('.channel-start .start-project'), under = p.locator('.nobody-answers')
      await expect.poll(() => start.locator('p').allInnerTexts()).toEqual(['No agent is in this server. Yours answers in Playground.'])
      const shot = async (name: string) => { if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/bring-${size}-${name}.png` }) }
      await shot('1-start')
      const box = p.locator('.composer textarea')
      await box.fill('Can you help me?')
      await box.press('Enter')
      await expect.poll(() => under.locator('span').first().innerText()).toBe('No agent is in this server. Yours answers in Playground.')
      await shot('2-under')
      await under.getByRole('button', { name: 'New project' }).click()
      const d = p.getByRole('dialog', { name: 'Create Channel' })
      await d.waitFor()
      expect(await d.getByText('Channel Type').count()).toBe(0)
      await d.getByLabel('Channel Name').fill('Rose Beds')
      await expect.poll(async () => (await d.locator('.channel-agent-head').innerText()).replace(/\s+/g, ' ').trim()).toMatch(/Maple .*Projects\/rose-beds$/)
      await shot('3-dialog')
      // The agent is in the server a moment before the channel is: the dialog stays for its steps.
      maple.pause = 600
      await d.getByRole('button', { name: 'Create Channel' }).click()
      await d.locator('.channel-agent-steps li[data-at="now"]').waitFor()
      await expect.poll(() => d.count(), { timeout: 15_000 }).toBe(0)
      const made = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: garden.id, name: 'rose-beds' } })
      expect(new URL(p.url()).hash).toBe(`#/c/${made.id}`)
      expect(maple.rows.get(made.id)).toEqual({ directory: '/srv/Projects/rose-beds', guild_id: garden.id, made: true })
      expect(await hub.guildsOf('maple')).toEqual([config.guildId, garden.id])
      const heard: string[] = []
      maple.onMessage = (words) => { heard.push(words) }
      await p.locator('.channel-start').waitFor()
      await shot('4-made')
      await box.fill('Plant the roses')
      await box.press('Enter')
      await expect.poll(() => heard).toEqual(['Plant the roses'])
      expect(await under.count() + await start.count()).toBe(0)
      // The channel the server came with is still nobody's: it says so, at its start and under what he wrote. Where the agent has
      // answered in this server already, that channel is named, and until then Home's server.
      await f.go(p, `#/c/${here.id}`)
      const says = async (where: string) => {
        const line = `No agent answers here. Yours answers in ${where}.`
        await expect.poll(() => start.locator('p').allInnerTexts()).toEqual([line])
        await expect.poll(async () => (await under.allInnerTexts()).map((words) => words.trim())).toEqual([line])
      }
      await says('Playground')
      const asked = await hub.twin.prisma.message.findFirstOrThrow({ where: { channelId: made.id, content: 'Plant the roses' } })
      const { id: thread } = await (await maple.call(`/api/v10/channels/${made.id}/messages/${asked.id}/threads`, 'POST', { name: 'Plant the roses' })).json() as { id: string }
      expect((await maple.call(`/api/v10/channels/${thread}/messages`, 'POST', { content: 'They are in the ground.' })).status).toBe(200)
      await says('#rose-beds')
      await shot('5-general')
      await under.getByRole('button', { name: '#rose-beds' }).click()
      await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${made.id}`)
    } finally { await maple.stop(); await f.stop() }
  }, 90_000)
}
