// A role mention typed in the app mentions the people who hold the role and can read the channel, as on
// Discord: listed in mention_roles, badged, in the inbox and pushed as a mention. A role that is not
// mentionable needs Mention Everyone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let member: TestDevice
let memberId: string
let general: string
let quiet: string
let builders: string
let staff: string
const pushes: Array<{ userId: string; kind: string; message_id: string | null }> = []

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const guild = t.config.guildId
  const invite = await owner.json(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
  memberId = invite.user.id
  const login = 'robin@example.test'
  await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  member = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await member.pair(invite.code)
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  // Here only the owner may mention everyone, so only a mentionable role can be mentioned by Robin.
  quiet = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'quiet', permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: String(P.MENTION_EVERYONE) }] } })).id
  builders = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Builders', mentionable: true } })).id
  staff = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Staff' } })).id
  await owner.json(`/client/guilds/${guild}/members/${t.config.ownerUserId}/roles`, { method: 'PUT', json: { roles: [builders, staff] } })
  await owner.json(`/client/guilds/${guild}/members/${memberId}/roles`, { method: 'PUT', json: { roles: [staff] } })
  const deliver = t.hub.notifications.deliver.bind(t.hub.notifications)
  t.hub.notifications.deliver = async (userId, where, n) => {
    pushes.push({ userId, kind: n.kind, message_id: n.message_id })
    return deliver(userId, where, n)
  }
})

afterAll(async () => {
  await t?.cleanup()
})

const send = (device: TestDevice, channel: string, content: string) => device.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })
const counts = async (device: TestDevice, channel: string) => {
  await t.hub.search.flush()
  return ((await device.json('/client/state')).mentions[channel] ?? 0) as number
}
const inbox = async (device: TestDevice) => ((await device.json('/client/inbox')).mentions as Array<{ message: { id: string } }>).map((m) => m.message.id)
const pushFor = (id: string, userId: string) => waitFor(() => pushes.find((p) => p.message_id === id && p.userId === userId))

test('a mentionable role mentions the people who hold it: listed, badged, in the inbox and pushed as a mention', async () => {
  const m = await send(member, quiet, `<@&${builders}> the build is red`)
  expect(m.mention_roles).toEqual([builders])
  expect((await pushFor(m.id, t.config.ownerUserId)).kind).toBe('mention')
  expect(await counts(owner, quiet)).toBe(1)
  expect(await inbox(owner)).toContain(m.id)
  // Robin wrote it and does not hold the role: nothing for Robin.
  expect(await counts(member, quiet)).toBe(0)
  const page = await owner.json(`/client/channels/${quiet}/messages`)
  expect(page.messages.find((x: { id: string }) => x.id === m.id).mention_roles).toEqual([builders])
})

test('a role that is not mentionable needs Mention Everyone: without it the text mentions nobody', async () => {
  const before = await counts(owner, quiet)
  const m = await send(member, quiet, `<@&${staff}> anyone there?`)
  expect(m.mention_roles).toEqual([])
  expect((await pushFor(m.id, t.config.ownerUserId)).kind).toBe('message')
  expect(await counts(owner, quiet)).toBe(before)
  expect(await inbox(owner)).not.toContain(m.id)
  // The owner may: Robin holds Staff and is mentioned.
  const loud = await send(owner, quiet, `<@&${staff}> standup in five`)
  expect(loud.mention_roles).toEqual([staff])
  expect((await pushFor(loud.id, memberId)).kind).toBe('mention')
  expect(await counts(member, quiet)).toBe(1)
  expect(await inbox(member)).toContain(loud.id)
  // Where Robin may mention everyone, the same role works for Robin too.
  expect((await send(member, general, `<@&${staff}> here it works`)).mention_roles).toEqual([staff])
})

test('only a real mention counts: not inside code, not a role of nowhere, each role once', async () => {
  expect((await send(member, quiet, `type \`<@&${builders}>\` to ping, or\n\`\`\`\n<@&${builders}>\n\`\`\``)).mention_roles).toEqual([])
  expect((await send(member, quiet, '<@&123456789012345678> who is that')).mention_roles).toEqual([])
  expect((await send(member, quiet, `<@&${t.config.guildId}> is not a role mention`)).mention_roles).toEqual([])
  expect((await send(member, quiet, `<@&${builders}> and again <@&${builders}>`)).mention_roles).toEqual([builders])
})

test('escaped broadcasts and roles stay literal on send and edit, including the Inbox', async () => {
  const content = `Literal \\@here and \\<@&${staff}>`
  const sent = await send(owner, quiet, content)
  expect.soft(sent.mention_everyone).toBe(false)
  expect.soft(sent.mention_roles).toEqual([])
  expect(sent.content).toBe(content)
  expect.soft((await pushFor(sent.id, memberId)).kind).toBe('message')
  await t.hub.search.flush()
  expect.soft(await inbox(member)).not.toContain(sent.id)
  const change = (text: string) => owner.json(`/client/channels/${quiet}/messages/${sent.id}`, { method: 'PATCH', json: { content: text } })
  const broadcast = await change(`Paired \\\\@here \\\\<@&${staff}>`)
  expect(broadcast.mention_everyone).toBe(true)
  expect(broadcast.mention_roles).toEqual([staff])
  const literal = `Literal \\@everyone and \\<@&${staff}> with @every\`code\`one`
  const edited = await change(literal)
  expect(edited.content).toBe(literal)
  expect.soft(edited.mention_everyone).toBe(false)
  expect.soft(edited.mention_roles).toEqual([])
  await t.hub.search.flush()
  expect.soft(await inbox(member)).not.toContain(sent.id)
  const mixed = await change('Literal \\@here but live @everyone')
  expect(mixed.mention_everyone).toBe(true)
})

test('an edit sets the roles again, and the badge follows', async () => {
  const before = await counts(owner, quiet)
  const m = await send(member, quiet, 'the build is green')
  expect(await counts(owner, quiet)).toBe(before)
  const edited = await member.json(`/client/channels/${quiet}/messages/${m.id}`, { method: 'PATCH', json: { content: `<@&${builders}> the build is green` } })
  expect(edited.mention_roles).toEqual([builders])
  expect(await counts(owner, quiet)).toBe(before + 1)
  const plain = await member.json(`/client/channels/${quiet}/messages/${m.id}`, { method: 'PATCH', json: { content: 'the build is green' } })
  expect(plain.mention_roles).toEqual([])
  expect(await counts(owner, quiet)).toBe(before)
})

test('a role mention is dismissed and restored like any other mention, for the person who dismissed it only', async () => {
  // Both hold Staff; the owner may mention it here.
  const guild = t.config.guildId
  const third = await owner.json(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: 'sam' } })
  await t.hub.store.setProfile(third.user.id, { tailscaleLogin: 'sam@example.test' })
  await t.hub.refreshLogins()
  const sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.test' })
  await sam.pair(third.code)
  await owner.json(`/client/guilds/${guild}/members/${third.user.id}/roles`, { method: 'PUT', json: { roles: [staff] } })
  const [mine, theirs] = [await counts(member, quiet), await counts(sam, quiet)]
  const m = await send(owner, quiet, `<@&${staff}> retro at four`)
  expect([await counts(member, quiet), await counts(sam, quiet)]).toEqual([mine + 1, theirs + 1])

  const gone = await member.json('/client/mentions/dismiss', { method: 'POST', json: { message_ids: [m.id] } })
  expect(gone.message_ids).toEqual([m.id])
  expect(gone.mentions[quiet] ?? 0).toBe(mine)
  expect(await counts(member, quiet)).toBe(mine)
  expect(await inbox(member)).not.toContain(m.id)
  // Sam holds the role too and dismissed nothing.
  expect(await counts(sam, quiet)).toBe(theirs + 1)
  expect(await inbox(sam)).toContain(m.id)

  const back = await member.json('/client/mentions/restore', { method: 'POST', json: { message_ids: [m.id] } })
  expect(back.message_ids).toEqual([m.id])
  expect(await counts(member, quiet)).toBe(mine + 1)
  expect(await inbox(member)).toContain(m.id)
  // An edit that takes the role out takes the mention with it, dismissed or not.
  await member.json('/client/mentions/dismiss', { method: 'POST', json: { message_ids: [m.id] } })
  await owner.json(`/client/channels/${quiet}/messages/${m.id}`, { method: 'PATCH', json: { content: 'retro at four' } })
  expect([await counts(member, quiet), await counts(sam, quiet)]).toEqual([mine, theirs])
  await member.json('/client/mentions/restore', { method: 'POST', json: { message_ids: [m.id] } })
  expect(await counts(member, quiet)).toBe(mine)
  expect(await inbox(member)).not.toContain(m.id)
})
