// Whose a post by the shared bot is, by who is in the server.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => { t = await startTestHub() }, 60_000)
afterAll(async () => { await t.cleanup() })

test('a post by the shared bot is the one that posts as it; where none does, of the only one there', async () => {
  const { hub } = t, bot = hub.options.config.botUserId
  const place = async (name: string, machines: string[]) => {
    const { id } = await hub.store.addGuild(name)
    for (const machine of machines) {
      if (!(await hub.store.listBots()).some((b) => b.machine === machine)) await hub.store.addBot(machine)
      await hub.store.setBotGuilds(machine, [...(await hub.store.botGuilds()).get(machine) ?? [], id])
    }
    return id
  }
  const beside = await place('Garden', ['attic', 'iris']), alone = await place('Pond', ['willow']), two = await place('Shop', ['desk', 'shed'])
  // Each got a user of its own; what it had posted before stays the shared bot's.
  for (const [machine, id] of [['iris', '9001'], ['willow', '9002']] as const) await hub.store.setBotUser(machine, machine, () => id)
  await hub.reload()
  expect([beside, alone, two].map((guild) => hub.sessions.machineOfAuthor(bot, guild))).toEqual(['attic', 'willow', null])
  expect([beside, alone, two].map((guild) => hub.sessions.onlyMachineIn(guild, []))).toEqual(['attic', null, null])
})
