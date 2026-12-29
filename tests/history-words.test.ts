// What the hub reads out of messages (linked sessions, what an agent asks) is told only to people who
// may read those messages: someone who sees a channel but not its history gets the state, not the words.
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let member: TestDevice
type Reply = { links: Array<{ id: string; messageChannelId: string; exchange?: { channelId: string; text: string } }> }
const OPEN = '900000000000000201'
const SHUT = '900000000000000202'
const OTHER = '900000000000000203'

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const channel = async (name: string) => (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name, type: 0 })).id
  const [open, shut] = [await channel('open'), await channel('shut')]
  for (const [id, parentId] of [[OPEN, open], [SHUT, shut], [OTHER, shut]] as const) await t.hub.twin.mirrorChannel({ id, guildId: t.config.guildId, type: 11, name: id, parentId })
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'links-reader@example.test' })
  await t.hub.refreshLogins()
  member = new TestDevice(t.hub, { 'tailscale-user-login': 'links-reader@example.test' })
  await member.pair(invite.code)
  await owner.json(`/client/channels/${shut}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.READ_MESSAGE_HISTORY) } })
  await t.hub.sessions.links.whenReady()
})
afterAll(() => t?.cleanup())

const say = (channelId: string, content: string) => t.hub.twin.simulateUserMessage({ channelId, userId: t.config.botUserId, content })
const events = async (device: TestDevice) => {
  const got: Array<{ t: string; d: any }> = []
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
  socket.on('message', (raw) => got.push(JSON.parse(String(raw))))
  await new Promise((resolve, reject) => socket.once('message', resolve).once('error', reject))
  return { got, close: () => socket.close() }
}
const links = async (device: TestDevice, thread: string) => (await device.json<Reply>(`/client/channels/${thread}/links`)).links

test('no link and no line comes from a channel whose history a person may not read', async () => {
  await say(OPEN, `<#${SHUT}> a question from the open one`)
  await say(SHUT, `<#${OPEN}> an answer from the shut one`)
  await say(OTHER, `<#${OPEN}> only said in the shut one, ||hunter2\nand more||`)
  expect((await links(owner, OPEN)).map((l) => [l.id, l.exchange?.text]).sort()).toEqual([
    [SHUT, expect.stringContaining('an answer from the shut one')],
    [OTHER, expect.stringMatching(/only said in the shut one, Spoiler$/)], // Hidden words stay hidden, over lines too.
  ])
  const seen = JSON.stringify(await links(member, OPEN))
  expect(seen).not.toContain('shut one')
  expect(seen).not.toContain(OTHER)
  expect((await member.fetch(`/client/channels/${SHUT}/links`)).status).toBe(403)
})

test('a thread was last written in when its agent sent a callout or a table; buttons alone are no words', async () => {
  const card = async (...components: unknown[]) => {
    const id = generateSnowflake()
    await t.hub.twin.mirrorMessage({ id, channelId: OTHER, authorId: t.config.botUserId, content: '', timestamp: new Date(), components } as Parameters<typeof t.hub.twin.mirrorMessage>[0])
    return id
  }
  const touched = async () => (await owner.json<Record<string, string | null>>('/client/threads/touched'))[OTHER]
  const said = await card({ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: 'The third lamp is dark.' }] })
  expect(await touched()).toBe(said)
  await card({ type: 1, components: [{ type: 2, style: 1, label: 'Light it', custom_id: 'light' }] })
  expect(await touched()).toBe(said)
})

test('an agent that waits for an answer shows as waiting, without its question', async () => {
  type Session = { id: string; state: string; ask?: { text: string }; context?: number }
  const [ownerHears, memberHears] = [await events(owner), await events(member)]
  await say(SHUT, '-# *main ⋅ 2m 10s ⋅ 71% ⋅ claude-opus-5-5#high*')
  await say(SHUT, `<@${t.config.ownerUserId}> **Question:** which branch?`)
  const session = async (device: TestDevice) => (await device.json<{ sessions: Session[] }>('/client/overview')).sessions.find((s) => s.id === SHUT)
  await waitFor(async () => (await session(owner))?.state === 'waiting')
  expect((await session(owner))!.ask!.text).toContain('which branch')
  expect((await session(member))!.state).toBe('waiting')
  // Nor how much of its context is used, which stands in what the agent wrote.
  expect((await session(owner))!.context).toBe(71)
  expect(await session(member)).not.toHaveProperty('context')
  expect(JSON.stringify(await session(member))).not.toContain('which branch')
  const states = (heard: typeof ownerHears) => JSON.stringify(heard.got.filter((e) => e.t === 'SESSION_STATE' && e.d.id === SHUT))
  await waitFor(() => states(ownerHears).includes('which branch') && states(memberHears).includes('waiting'))
  // The message itself came as it was sent, as on Discord; the state is read from history and comes again later.
  expect(states(memberHears)).not.toContain('which branch')
  expect(states(ownerHears)).toContain('"context":71')
  expect(states(memberHears)).not.toContain('"context"')
  ownerHears.close()
  memberHears.close()
})

test('a pin or a thread on an old message does not bring its words to someone who may not read them', async () => {
  const shut = (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: SHUT } })).parentId!
  const old = await say(shut, 'said before he came')
  await new Promise((resolve) => setTimeout(resolve, 20))
  const [ownerHears, memberHears] = [await events(owner), await events(member)]
  const changes = (heard: typeof ownerHears) => heard.got.filter((e) => e.t === 'MESSAGE_UPDATE').map((e) => e.d.content)
  await owner.fetch(`/client/channels/${shut}/pins/${old.id}`, { method: 'PUT', json: {} })
  await owner.fetch(`/client/channels/${shut}/messages/${old.id}/threads`, { method: 'POST', json: { name: 'from it' } })
  const now = await say(shut, 'said while he is here')
  await owner.fetch(`/client/channels/${shut}/pins/${now.id}`, { method: 'PUT', json: {} })
  await waitFor(() => changes(ownerHears).includes('said while he is here') && changes(memberHears).length > 0)
  expect(changes(ownerHears)).toContain('said before he came')
  expect(new Set(changes(memberHears))).toEqual(new Set(['said while he is here']))
  ownerHears.close()
  memberHears.close()
})
