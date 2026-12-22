// What a person asks in Home #general before the hub has an agent is given to the first one, so he
// does not type it again. Its bot was already connected while it was being set up and dropped what it
// saw then (a library keeps a message it has seen), so it must reach the bot's handler anew.

import { once } from 'node:events'
import { expect, test } from 'vitest'
import { Client, GatewayIntentBits, type Message } from 'discord.js'
import { initHub } from '../src/config.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

test('the first agent of Home #general gets what nobody answered, in order, once', async () => {
  const t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('desk')
  await t.hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  try {
    const owner = await pairedDevice(t.hub)
    const general = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: t.config.guildId, type: 0, name: 'general' } })).id
    const say = (content: string) => owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content } })
    const heard: Message[] = []
    bot.on('messageCreate', (m) => void heard.push(m))
    const ready = once(bot, 'clientReady')
    await bot.login(`${minted.clientId}:${minted.secret}`)
    await ready
    await say('Answered')
    await expect.poll(() => heard.length).toBe(1)
    await heard[0]!.reply('An answer from before')
    // From before this was set up, on a hub that has been in use: not asked now.
    const old = await say('Delete the old photos folder') as { id: string }
    await t.hub.twin.prisma.message.update({ where: { id: old.id }, data: { timestamp: new Date(Date.now() - 2 * 3_600_000) } })
    await say('Help me with my project')
    await say('Are you there?')
    await expect.poll(() => heard.filter((m) => !m.author.bot).length).toBe(4)
    heard.length = 0
    const bind = async (machine: string) => {
      initHub(t.paths, { generalAgent: { machine, channelId: general } })
      await t.hub.reload()
    }
    await bind('desk')
    await expect.poll(() => heard.map((m) => m.content)).toEqual(['Help me with my project', 'Are you there?'])
    // It can answer them: a thread on the message, as on one that has just come.
    expect((await heard[0]!.startThread({ name: 'Project' })).id).toBe(heard[0]!.id)
    // Set up again, or given to another machine: nothing is asked twice.
    await bind('desk')
    await bind('studio')
    await bind('desk')
    await say('After')
    await expect.poll(() => heard.at(-1)?.content).toBe('After')
    expect(heard.filter((m) => !m.author.bot && m.type === 0)).toHaveLength(3)
  } finally {
    await bot.destroy()
    await t.cleanup()
  }
}, 60_000)
