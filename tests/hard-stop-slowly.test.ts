// The computer comes back slowly after the power was gone: its clock is wrong for the first minute, and nothing outside answers
// yet. The hub is there and takes what he writes, nothing goes out hours too early, and once all is right again it is as if
// nothing had happened.
import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { built, copy, differ, end, plain, start, tell, world, type World } from './hard-stop-kit.ts'

const HOUR = 3_600_000, pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
let w: World

describe.skipIf(!built)('a hub that starts before its computer is ready', () => {
  let was: Awaited<ReturnType<typeof run>>
  beforeAll(async () => {
    w = await world(async (ask, hub, w) => {
      const general = (await ask('GET', '/client/state')).channels.find((c: { name: string }) => c.name === 'general').id as string
      const mate = await hub.twin.createUser({ username: 'mate' })
      await hub.twin.addGuildMember({ userId: mate, guildId: w.home })
      const said = (await hub.twin.simulateUserMessage({ channelId: general, userId: mate, content: 'Who has the key?' })).id
      const at = Date.now() + 2 * HOUR
      await ask('POST', '/client/schedules', { kind: 'reminder', channel_id: general, message_id: said, at, attempt: 'attempt-reminder-0001' })
      await ask('POST', '/client/schedules', { kind: 'message', channel_id: general, content: 'Good morning', at, attempt: 'attempt-schedule-0001' })
      await ask('PUT', `/client/notifications/${general}`, { level: 'nothing', muted_until: at })
      await ask('POST', `/client/guilds/${w.home}/invites`, { username: 'robin' })
      return { general }
    })
    was = await run({})
  }, 120_000)
  afterAll(() => { if (w) fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 5 }) })

  async function run(env: Record<string, string>) {
    const dir = await copy(w), hub = await start(w, dir, { HARD_UP: '5', ...env })
    const say = (content: string) => hub.ask('POST', `/client/channels/${w.ids['general']}/messages`, { content, nonce: content, enforce_nonce: true })
    try {
      await pause(3000)
      await say('One')
      await tell(hub.child, { comes: true })
      await say('Two')
      await pause(1000)
      const { messages } = await hub.ask('GET', `/client/channels/${w.ids['general']}/messages?limit=50`)
      await end(hub)
      return { words: messages.map((m: { content: string }) => m.content), rows: plain(w, dir) }
    } finally {
      await end(hub)
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  }

  test.each([
    ['its clock ten hours ahead', { HARD_CLOCK: String(10 * HOUR) }],
    ['its clock three hours behind', { HARD_CLOCK: String(-3 * HOUR) }],
    ['no network', { HARD_NET: 'off' }],
  ])('%s', async (_, env) => {
    const now = await run(env as Record<string, string>)
    expect(now.words).toEqual(['Who has the key?', 'One', 'Two'])
    expect(differ(was.rows, now.rows)).toEqual([])
  }, 120_000)
})
