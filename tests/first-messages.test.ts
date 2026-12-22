// What a person asks in Home #general before the hub has an agent, and under which the app promises
// an answer, is given to the first one, so he does not type it again: nothing else, and with when it
// was written. Its bot was already connected while it was being set up and dropped what it
// saw then (a library keeps a message it has seen), so it must reach the bot's handler anew.

import { once } from 'node:events'
import { expect, test } from 'vitest'
import { Client, GatewayIntentBits, type Message } from 'discord.js'
import { initHub } from '../src/config.ts'
import { promise } from '../src/connect-machine.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

test('the first agent of Home #general gets what was promised an answer, in order, once', async () => {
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
    await t.hub.twin.prisma.message.updateMany({ where: { channelId: general }, data: { timestamp: new Date(Date.now() - 50 * 60_000) } })
    // Promised hours before this was set up, on a hub that has been in use: not asked now.
    const at = (ms: number) => new Date(Date.now() - ms)
    const old = await say('Delete the old photos folder') as { id: string }
    expect(promise(t.paths, { id: old.id, timestamp: new Date() })).toBe(true)
    await t.hub.twin.prisma.message.update({ where: { id: old.id }, data: { timestamp: at(2 * 3_600_000) } })
    expect(promise(t.paths, { id: old.id, timestamp: at(2 * 3_600_000) })).toBe(false)
    // Just now, and nothing was promised.
    await say('Lunch at one?')
    for (const [words, ago] of [['Help me with my project', 40 * 60_000], ['Are you there?', 60_000]] as const) {
      const { id } = await say(words) as { id: string }
      await t.hub.twin.prisma.message.update({ where: { id }, data: { timestamp: at(ago) } })
      expect(promise(t.paths, { id, timestamp: at(ago) })).toBe(true)
    }
    await expect.poll(() => heard.filter((m) => !m.author.bot).length).toBe(5)
    heard.length = 0
    const bind = async (machine: string) => {
      initHub(t.paths, { generalAgent: { machine, channelId: general } })
      await t.hub.reload()
    }
    await bind('desk')
    await expect.poll(() => heard.length).toBe(2)
    for (const [i, words, ago] of [[0, 'Help me with my project', 40 * 60_000], [1, 'Are you there?', 60_000]] as const) {
      const [said, note] = heard[i]!.content.split('\n\n')
      expect(said).toBe(words)
      expect(note).toMatch(/^\[written \d{4}-\d\d-\d\d \d\d:\d\d UTC, before an agent was connected\]$/)
      expect(Math.abs(Date.parse(`${note!.slice(9, 25).replace(' ', 'T')}Z`) - at(ago).getTime())).toBeLessThan(120_000)
    }
    // For the agent alone: his own message is as he wrote it.
    expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: heard[0]!.id } })).content).toBe('Help me with my project')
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
