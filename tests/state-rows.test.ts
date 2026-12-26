// Rows of the state that did not change are kept from one answer to the next (src/state-rows.ts). Whatever happens
// between two answers, the next one is to the letter what a hub that kept nothing would say.
import { expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { ClientApi } from '../src/client-api.ts'
import { StateRows } from '../src/state-rows.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

test('a row is the same object while all it is made of is, for the person it was made for, and is forgotten once it is left out', () => {
  const rows = new StateRows(), made: string[] = []
  const answer = (user: string, list: Array<[string, ...unknown[]]>) => {
    const now = rows.answer(user), out = list.map(([id, ...of]) => now.row(id, of, () => (made.push(`${user} ${id}`), { id, of })))
    now.done()
    return out
  }
  const part = {}
  const [a, b] = answer('robin', [['a', part, 1n], ['b', 'text', undefined]])
  const [a2, b2] = answer('robin', [['a', part, 1n], ['b', 'text', undefined]])
  expect([a2 === a, b2 === b]).toEqual([true, true])
  // Another object, more rights, another number of parts: made again.
  expect(answer('robin', [['a', {}, 1n]])[0]).not.toBe(a)
  expect(answer('robin', [['a', part, 3n]])[0]).toEqual({ id: 'a', of: [part, 3n] })
  expect(answer('robin', [['a', part]])[0]).toEqual({ id: 'a', of: [part] })
  // Not shown in the last answers: nothing of it was kept.
  expect(answer('robin', [['b', 'text', undefined]])[0]).not.toBe(b)
  made.length = 0
  expect(answer('sam', [['b', 'text', undefined]])[0]).not.toBe(b)
  expect(made).toEqual(['sam b'])
  // One of many people keeps nothing for good.
  const robins = answer('robin', [['b', 'text', undefined]])[0]
  for (const user of ['1', '2', '3', '4']) answer(user, [])
  expect(answer('robin', [['b', 'text', undefined]])[0]).not.toBe(robins)
})

test('after each change the state of the owner and of a member is what a hub that kept nothing would say', async () => {
  const t = await startTestHub({ extensions: [] })
  try {
    const owner = await pairedDevice(t.hub), guild = `/client/guilds/${t.config.guildId}`, bot = t.config.botUserId
    const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
    const login = 'robin@example.test'
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
    await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
    await member.pair(invite.code)
    const make = async (name: string) => (await owner.json(`${guild}/channels`, { method: 'POST', json: { name } })).id as string
    const room = await make('project'), other = await make('garden')
    const say = async (chat: string, content: string) => (await owner.json(`/client/channels/${chat}/messages`, { method: 'POST', json: { content } })).id as string
    const threads: string[] = []
    for (let i = 0; i < 60; i++) {
      const chat = i % 3 ? room : other
      threads.push((await owner.json(`/client/channels/${chat}/messages/${await say(chat, `Start ${i}`)}/threads`, { method: 'POST', json: { name: `Piece ${i}` } })).id)
    }
    const [one, two, three, four, five] = threads as [string, string, string, string, string]
    const said = await say(one, 'The first word')

    const api = (t.hub as unknown as { api: ClientApi }).api
    const viewer = (userId: string) => ({ userId, device: { id: 'none', userId } }) as unknown as Parameters<ClientApi['state']>[0]
    let kept = 0
    const same = async (what: string) => {
      const bare = new ClientApi(t.hub, api.webDir)
      for (const [who, device] of [['owner', owner], ['member', member]] as const) {
        const v = viewer(who === 'owner' ? t.config.ownerUserId : invite.user.id)
        const now = await api.state(v), anew = await bare.state(v)
        expect(JSON.stringify(now), `${what}, ${who}`).toBe(JSON.stringify(anew))
        // In pieces as well, whose prints are kept with the rows.
        const { checkpoint } = await device.json('/client/state', { headers: { 'x-vocorum-state': 'v3' } })
        const put = (key: string) => (checkpoint.pieces[key] as Array<[string, unknown]>).map(([, rows]) => rows)
        expect(put('threads').flat(), `${what}, ${who}, threads`).toEqual(JSON.parse(JSON.stringify(anew.threads)))
        if (checkpoint.pieces.read) expect(Object.assign({}, ...put('read')), `${what}, ${who}, read`).toEqual(anew.read)
        const after = await api.state(v)
        kept += now.threads.filter((row, i) => row === after.threads[i]).length
      }
    }
    await same('at first')
    expect(kept).toBeGreaterThan(110)

    const patch = (id: string, json: object) => owner.json(`/client/channels/${id}`, { method: 'PATCH', json })
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['a message', () => say(two, 'Something new')],
      ['one edited', () => owner.json(`/client/channels/${one}/messages/${said}`, { method: 'PATCH', json: { content: 'Another first word' } })],
      ['one deleted', () => owner.fetch(`/client/channels/${one}/messages/${said}`, { method: 'DELETE' })],
      ['a name', () => patch(three, { name: 'Another name' })],
      ['closed', () => t.hub.twin.simulateThreadArchive({ channelId: four, archived: true })],
      ['open again', () => t.hub.twin.simulateThreadArchive({ channelId: four, archived: false })],
      ['locked', () => t.hub.twin.simulateThreadLock({ channelId: four, locked: true })],
      ['read', () => t.hub.store.setRead(invite.user.id, [[two, '99999']])],
      ['the agent answers', () => t.hub.twin.simulateUserMessage({ channelId: five, userId: bot, content: 'Done' })],
      ['a line of its role', () => Promise.resolve((t.hub.threadNames as unknown as { roles: Map<string, string> }).roles.set(five, 'Reads the pages'))],
      ['may read, not write', () => owner.json(`/client/channels/${other}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: String(P.VIEW_CHANNEL), deny: String(P.SEND_MESSAGES) } })],
      ['hidden from the member', () => owner.json(`/client/channels/${other}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })],
      ['a thread gone', () => owner.fetch(`/client/channels/${three}`, { method: 'DELETE' })],
      ['a channel gone', () => owner.fetch(`/client/channels/${other}`, { method: 'DELETE' })],
    ]
    for (const [what, step] of steps) {
      const was = JSON.stringify((await api.state(viewer(t.config.ownerUserId))).threads)
      const answer = await step()
      if (answer instanceof Response) expect(answer.status, what).toBeLessThan(300)
      if (!['read', 'hidden from the member', 'may read, not write'].includes(what)) expect(JSON.stringify((await api.state(viewer(t.config.ownerUserId))).threads), `${what} shows`).not.toBe(was)
      await same(what)
    }
  } finally { await t.cleanup() }
}, 60_000)
