// A long run says its model at its start; its steps then push that line out of the recent chat. A hub
// that starts meanwhile still tells the lists which model it is, without anyone opening the thread.
import { once } from 'node:events'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let bot: Client<true>

beforeAll(async () => {
  t = await startTestHub()
  hub = t.hub
  const minted = await hub.store.addBot('desktop')
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
})
afterAll(async () => {
  await bot?.destroy()
  await hub?.stop()
  await t?.cleanup()
})

test('after a start of the hub a running thread keeps its model, though its recent steps name none', async () => {
  const general = [...bot.channels.cache.values()].find((c) => 'name' in c && c.name === 'general') as TextChannel
  const run = async (name: string, lines: string[]) => {
    const thread = await general.threads.create({ name })
    for (const line of lines) await thread.send(line)
    for (let i = 0; i < 31; i++) await thread.send(`-# ┣ shell _Step ${i}_`)
    return thread.id
  }
  const using = '-# *using anthropic/claude-opus-5-6 high ⋅ build*'
  const first = await run('First run', [using])
  // Its model was changed by a way that posts no line: the footer of its last run says so.
  const later = await run('Later run', [using, 'Done.', '-# *main ⋅ 2m 30s ⋅ 31% ⋅ claude-opus-5-6#xhigh*', '-# *main ⋅ 3m 1s ⋅ 35% ⋅ claude-opus-5-6#max*'])
  const unnamed = await run('Never said', [])
  await waitFor(() => [first, later, unnamed].every((id) => hub.sessions.summaryOf(id)?.state === 'busy'))

  await bot.destroy()
  await hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0 })
  await hub.start()
  await waitFor(() => hub.sessions.summaryOf(first)?.model && hub.sessions.summaryOf(later)?.model)
  expect(hub.sessions.summaryOf(first)?.model).toMatchObject({ provider: 'anthropic', id: 'claude-opus-5-6', effort: 'high' })
  expect(hub.sessions.summaryOf(later)?.model).toMatchObject({ provider: 'anthropic', id: 'claude-opus-5-6', effort: 'max' })
  expect(hub.sessions.summaryOf(unnamed)?.model).toBeUndefined()
}, 60_000)
