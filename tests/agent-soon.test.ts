// The first key in a chat's box tells the agent there that a message may come, so it loads its project meanwhile (src/agent-soon.ts).
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel } from 'discord.js'
import { expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

test('told once at the first key or press, to its machine alone, by who may write there, and never who it is', async () => {
  const t = await startTestHub({ extensions: [] })
  const bots: Client[] = []
  try {
    const owner = await pairedDevice(t.hub), guest = await memberDevice(t.hub, 'robin')
    const heard: Array<[string, unknown]> = []
    const connect = async (machine: string) => {
      const made = await t.hub.store.addBot(machine), token = `${made.clientId}:${made.secret}`
      await t.hub.reload()
      const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
      bots.push(bot)
      bot.on('raw', (p: { t: string; d: unknown }) => void (p.t === 'SOON' && heard.push([machine, p.d])))
      const ready = once(bot, 'clientReady')
      await bot.login(token)
      await ready
      return { bot, hello: (features: string[]) => fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) }).then((r) => r.json() as Promise<{ features: string[] }>) }
    }
    const one = await connect('fixture-runner'), two = await connect('fixture-peer')
    await two.hello(['live', 'soon'])
    const guild = one.bot.guilds.cache.get(t.config.guildId)!
    const category = (await guild.channels.create({ name: 'Kimaki fixture-runner', type: ChannelType.GuildCategory })) as CategoryChannel
    const project = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
    const thread = await project.threads.create({ name: 'a run' })
    await thread.send('Working on it')
    await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === 'fixture-runner')
    const soon = (id: string, by: TestDevice = owner) => by.fetch(`/client/channels/${id}/soon`, { method: 'POST' }).then((r) => r.status)

    // A Kimaki from before knows nothing of it.
    expect(await soon(thread.id)).toBe(200)
    expect((await one.hello(['live', 'soon'])).features).toContain('soon')
    expect([await soon(thread.id), await soon(thread.id), await soon(project.id), await soon('123456789012345678')]).toEqual([200, 200, 200, 404])
    await waitFor(() => heard.length === 2)
    expect(heard).toEqual([['fixture-runner', { thread: thread.id }], ['fixture-runner', { thread: project.id }]])

    // Six minutes on.
    const clock = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + 6 * 60_000)
    // Who may read there and not write.
    await owner.json(`/client/channels/${project.id}/permissions/${t.config.guildId}`, { method: 'PUT', json: { type: 0, allow: '0', deny: String(P.SEND_MESSAGES | P.SEND_MESSAGES_IN_THREADS) } })
    expect(await soon(thread.id, guest.device)).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(heard.length).toBe(2)
    // The finger on the button to talk is as good a sign.
    expect((await owner.fetch(`/client/threads/${thread.id}/talk-soon`, { method: 'POST' })).status).toBe(200)
    await waitFor(() => heard.length > 2)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(heard.slice(2)).toEqual([['fixture-runner', { thread: thread.id }]])
  } finally {
    vi.restoreAllMocks()
    for (const bot of bots) await bot.destroy()
    await t.cleanup()
  }
})
