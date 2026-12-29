// A chat that was deleted (src/gone-chats.ts): the hub's owner is told of it, with what it stood in. Anyone else hears what is
// said of an id that never was, or he would learn of a chat nobody showed him.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startDemoBot } from './demo-bot.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, demo: Awaited<ReturnType<typeof startDemoBot>>, owner: TestDevice, member: TestDevice
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  const login = 'gone-reader@example.test'
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  member = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await member.pair(invite.code)
})
afterAll(async () => { await demo?.stop(); await t?.cleanup() })

test('the owner is told that it was deleted, when, and what it stood in; another person only that there is none', async () => {
  const thread = await demo.website.threads.create({ name: 'For a week' })
  expect((await owner.fetch(`/client/channels/${thread.id}`)).status).toBe(200)
  await thread.delete()
  await waitFor(async () => Boolean(await t.hub.goneChats.of(thread.id)))
  const told = await owner.fetch(`/client/channels/${thread.id}`)
  expect(told.status).toBe(404)
  expect(await told.json()).toMatchObject({ error: 'Unknown channel', deleted: { type: 11, parent_id: demo.website.id, guild_id: t.config.guildId } })
  const never = await member.fetch(`/client/channels/${String(BigInt(thread.id) + 1n)}`), his = await member.fetch(`/client/channels/${thread.id}`)
  expect([his.status, await his.json()]).toEqual([never.status, await never.json()])
  expect(JSON.stringify(await (await owner.fetch(`/client/channels/${String(BigInt(thread.id) + 1n)}`)).json())).not.toContain('deleted')
})
