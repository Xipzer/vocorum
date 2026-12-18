// Locking a thread, as on Discord: only someone with Manage Threads locks or unlocks it. The thread's own
// starter may rename and archive it, but not lock it.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let member: TestDevice
let memberId: string
let general: string

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'owner-laptop')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  memberId = invite.user.id
  await t.hub.store.setProfile(memberId, { tailscaleLogin: 'reader@example.test' })
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await member.pair(invite.code)
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
})
afterAll(async () => { await t?.cleanup() })

test('a moderator locks and unlocks a thread; its starter without Manage Threads may archive it but not lock it', async () => {
  const posted = await member.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'a thread of mine' } })
  const thread = await t.hub.twin.simulateUserThreadFromMessage({ channelId: general, messageId: posted.id, userId: memberId, name: 'mine' })

  expect((await member.fetch(`/client/channels/${thread.id}`, { method: 'PATCH', json: { locked: true } })).status).toBe(403)
  const locked = await owner.json(`/client/channels/${thread.id}`, { method: 'PATCH', json: { locked: true } })
  expect(locked.thread_metadata.locked).toBe(true)
  expect((await member.fetch(`/client/channels/${thread.id}`, { method: 'PATCH', json: { locked: false } })).status).toBe(403)
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread.id } })).locked).toBe(true)

  const unlocked = await owner.json(`/client/channels/${thread.id}`, { method: 'PATCH', json: { locked: false } })
  expect(unlocked.thread_metadata.locked).toBe(false)
  // Archiving stays the starter's as before.
  const archived = await member.json(`/client/channels/${thread.id}`, { method: 'PATCH', json: { archived: true } })
  expect(archived.thread_metadata.archived).toBe(true)
})

// A locked thread takes messages from moderators only, as on Discord: the hub refuses a member's
// send itself (the app's canSend says the same), and Kimaki's bots still post there.
test('in a locked thread a member without Manage Threads cannot send; a moderator and a bot can', async () => {
  const posted = await member.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'another thread of mine' } })
  const thread = await t.hub.twin.simulateUserThreadFromMessage({ channelId: general, messageId: posted.id, userId: memberId, name: 'locked one' })
  expect((await member.fetch(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: 'before the lock' } })).status).toBe(200)
  await owner.json(`/client/channels/${thread.id}`, { method: 'PATCH', json: { locked: true } })

  const refused = await member.fetch(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: 'after the lock' } })
  expect(refused.status).toBe(403)
  expect(await refused.json()).toEqual({ error: 'This thread has been locked. Only moderators can send messages.', reason: 'thread_locked' })
  expect((await t.hub.twin.prisma.message.findMany({ where: { channelId: thread.id, content: 'after the lock' } })).length).toBe(0)

  expect((await owner.fetch(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: 'a moderator still can' } })).status).toBe(200)

  const bot = await t.hub.store.addBot('locked-thread-runner')
  await t.hub.reload()
  const sent = await fetch(`${t.hub.localUrl}/api/v10/channels/${thread.id}/messages`, {
    method: 'POST',
    headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'the agent answers in a locked thread' }),
  })
  expect(sent.status).toBe(200)

  // Unlocked again, the member sends as before.
  await owner.json(`/client/channels/${thread.id}`, { method: 'PATCH', json: { locked: false } })
  expect((await member.fetch(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: 'unlocked' } })).status).toBe(200)
})
