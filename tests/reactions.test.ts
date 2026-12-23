// Who reacted: the client's list of a reaction's users, as Discord's GET .../reactions/{emoji}.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, member: TestDevice, memberId: string, botToken: string
const memberLogin = 'sam@example.test'

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  memberId = invite.user.id
  await t.hub.store.setProfile(memberId, { tailscaleLogin: memberLogin })
  const bot = await t.hub.store.addBot('test-worker')
  botToken = `${bot.clientId}:${bot.secret}`
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': memberLogin })
  await member.pair(invite.code)
})

afterAll(async () => {
  await t?.cleanup()
})

test('two people and a bot react; the list names them in ID order, pages, and is closed to those who cannot see the channel', async () => {
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'reacting' } })).id
  const message = (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'react to this' } })).id
  const emoji = encodeURIComponent('👍')
  const path = `/client/channels/${channel}/messages/${message}/reactions/${emoji}`
  await owner.json(path, { method: 'PUT' })
  await member.json(path, { method: 'PUT' })
  const botPut = await fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${message}/reactions/${emoji}/@me`, { method: 'PUT', headers: { authorization: `Bot ${botToken}` } })
  expect(botPut.status).toBe(204)
  await owner.json(`/client/channels/${channel}/messages/${message}/reactions/${encodeURIComponent('👀')}`, { method: 'PUT' })

  const users: Array<{ id: string; username: string; bot?: boolean }> = await member.json(path)
  expect(users.map((u) => u.id)).toEqual([...users.map((u) => u.id)].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)))
  expect(users.map((u) => `${u.username}${u.bot ? ' (bot)' : ''}`).sort()).toEqual(['owner', 'sam', expect.stringMatching(/\(bot\)$/)].sort())
  expect(await owner.json(`/client/channels/${channel}/messages/${message}/reactions/${encodeURIComponent('👀')}`)).toEqual([expect.objectContaining({ username: 'owner' })])

  const first = await owner.json(`${path}?limit=1`)
  expect(first).toEqual([users[0]])
  expect(await owner.json(`${path}?after=${first[0].id}&limit=100`)).toEqual(users.slice(1))
  expect(await owner.json(`/client/channels/${channel}/messages/${message}/reactions/${encodeURIComponent('🔥')}`)).toEqual([])

  await owner.json(`/client/channels/${channel}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  expect((await member.fetch(path)).status).toBe(404)
  await owner.json(`/client/channels/${channel}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.READ_MESSAGE_HISTORY) } })
  expect((await member.fetch(path)).status).toBe(403)
})

// Discord's removal of other people's reactions: one person's (DELETE .../reactions/{emoji}/{user}),
// an emoji's (here ?everyone=1 on .../reactions/{emoji}, which alone removes one's own), or all
// (DELETE .../reactions). Each needs Manage Messages, except removing one's own.
test('a reaction put on or taken off again when it already is so is not told as news', async () => {
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'reacting-twice' } })).id
  const message = (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'once is enough' } })).id
  const news: string[] = [], stop = t.hub.twin.observeDispatches((event) => { if (event.startsWith('MESSAGE_REACTION')) news.push(event) })
  const emoji = encodeURIComponent('👍'), path = `/client/channels/${channel}/messages/${message}/reactions/${emoji}`
  const bot = (method: string) => fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${message}/reactions/${emoji}/@me`, { method, headers: { authorization: `Bot ${botToken}` } })
  try {
    for (const method of ['PUT', 'DELETE']) {
      for (let n = 0; n < 2; n++) {
        expect((await member.fetch(path, { method })).status).toBe(204)
        expect((await bot(method)).status).toBe(204)
      }
    }
    expect(news).toEqual(['MESSAGE_REACTION_ADD', 'MESSAGE_REACTION_ADD', 'MESSAGE_REACTION_REMOVE', 'MESSAGE_REACTION_REMOVE'])
  } finally { stop() }
})

test('removing other people’s reactions needs Manage Messages: one person’s, an emoji’s, or all', async () => {
  const channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'tidying' } })).id
  const message = (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'tidy these' } })).id
  const base = `/client/channels/${channel}/messages/${message}/reactions`
  const thumbs = `${base}/${encodeURIComponent('👍')}`
  const eyes = `${base}/${encodeURIComponent('👀')}`
  const who = async (path: string) => ((await owner.json(path)) as Array<{ id: string }>).map((u) => u.id).sort()
  await owner.json(thumbs, { method: 'PUT' })
  await member.json(thumbs, { method: 'PUT' })
  await fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${message}/reactions/${encodeURIComponent('👍')}/@me`, { method: 'PUT', headers: { authorization: `Bot ${botToken}` } })
  await owner.json(eyes, { method: 'PUT' })
  expect(await who(thumbs)).toHaveLength(3)

  // Without Manage Messages: only one's own.
  expect((await member.fetch(`${thumbs}/${t.config.ownerUserId}`, { method: 'DELETE' })).status).toBe(403)
  expect((await member.fetch(`${thumbs}?everyone=1`, { method: 'DELETE' })).status).toBe(403)
  expect((await member.fetch(base, { method: 'DELETE' })).status).toBe(403)
  expect(await who(thumbs)).toHaveLength(3)
  expect((await member.fetch(`${thumbs}/${memberId}`, { method: 'DELETE' })).status).toBe(204)
  expect(await who(thumbs)).not.toContain(memberId)

  // One person's: the bot's.
  expect((await owner.fetch(`${thumbs}/${t.config.botUserId}`, { method: 'DELETE' })).status).toBe(204)
  expect(await who(thumbs)).toEqual([t.config.ownerUserId])

  // With Manage Messages, a member removes an emoji's reactions, then all.
  await owner.json(`/client/channels/${channel}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: String(P.MANAGE_MESSAGES), deny: '0' } })
  await member.json(thumbs, { method: 'PUT' })
  expect((await member.fetch(`${thumbs}?everyone=1`, { method: 'DELETE' })).status).toBe(204)
  expect(await who(thumbs)).toEqual([])
  expect(await who(eyes)).toEqual([t.config.ownerUserId])
  await owner.json(thumbs, { method: 'PUT' })
  expect((await member.fetch(base, { method: 'DELETE' })).status).toBe(204)
  expect(await who(thumbs)).toEqual([])
  expect(await who(eyes)).toEqual([])
  const listed = ((await owner.json(`/client/channels/${channel}/messages`)) as { messages: Array<{ id: string; reactions_summary?: unknown[] }> }).messages
  expect(listed.find((m) => m.id === message)?.reactions_summary ?? []).toEqual([])
})
