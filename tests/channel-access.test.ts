// One rule for every route that takes a channel id: a channel the person cannot view does
// not exist for them (404), and one they can view without the right for the action is 403.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P, THREAD_TYPES } from '../src/access.ts'
import { HttpError } from '../src/auth.ts'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, member: TestDevice, memberId: string
const login = 'sam@example.test'

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'test-browser')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  memberId = invite.user.id
  await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await member.pair(invite.code)
})
afterAll(() => t?.cleanup())

test('messages, channel settings, overwrites and schedules answer alike for a hidden, an unknown and a read-only channel', async () => {
  const chat = async (name: string) => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id as string
  const deny = (channel: string, bits: bigint) => owner.json(`/client/channels/${channel}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(bits) } })
  const [hidden, readOnly] = [await chat('access-hidden'), await chat('access-read-only')]
  await deny(hidden, P.VIEW_CHANNEL)
  await deny(readOnly, P.SEND_MESSAGES)
  const routes = (id: string): Array<[string, RequestInit & { json?: unknown }]> => [
    [`/client/channels/${id}/messages`, {}],
    [`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'hello' } }],
    [`/client/channels/${id}/settings`, { method: 'PATCH', json: { name: 'renamed' } }],
    [`/client/channels/${id}/permissions/${memberId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: '0' } }],
    ['/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: id, content: 'later', due_at: Date.now() + 60_000 } }],
  ]
  const statuses = async (id: string) => Promise.all(routes(id).map(async ([path, init]) => (await member.fetch(path, init)).status))
  expect(await statuses(hidden)).toEqual([404, 404, 404, 404, 404])
  expect(await statuses('123456789012345678')).toEqual([404, 404, 404, 404, 404])
  expect(await statuses(readOnly)).toEqual([200, 403, 403, 403, 403])

  // The rule itself, as the routes ask it.
  const refusal = async (id: string, perm = 0n) => t.hub.access.viewable(memberId, id, perm).then(() => null, (error: unknown) => (error instanceof HttpError ? error.status : error))
  expect([await refusal(hidden), await refusal(readOnly), await refusal(readOnly, P.SEND_MESSAGES), await refusal(readOnly, P.READ_MESSAGE_HISTORY)]).toEqual([404, null, 403, null])
  expect([...THREAD_TYPES].sort()).toEqual([10, 11, 12])
})
