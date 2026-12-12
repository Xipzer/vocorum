// Give the web store real snapshots of a disposable hub, controlling only when
// they land. Check the result against an independent read for the same viewer.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { api, type HubStateIn, type Message } from '../web/src/api.ts'
import { onIncoming, store } from '../web/src/store.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

beforeEach(() => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] })
  vi.spyOn(api, 'schedules').mockResolvedValue({ schedules: [] })
  vi.spyOn(api, 'routines').mockResolvedValue({ machines: [] })
  vi.spyOn(api, 'bookmarks').mockResolvedValue({ bookmarks: [] })
  vi.spyOn(api, 'services').mockResolvedValue({ available: false, services: [] })
  vi.spyOn(api, 'requests').mockResolvedValue({ requests: [] })
  vi.spyOn(api, 'markRead').mockResolvedValue({})
  vi.spyOn(api, 'state')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function hold(state: HubStateIn) {
  let release!: () => void, fail!: () => void
  vi.mocked(api.state).mockReturnValueOnce(new Promise((resolve, reject) => {
    release = () => resolve(structuredClone(state))
    fail = () => reject(new Error('interrupted'))
  }))
  const landing = store.loadState()
  return { land: () => { release(); return landing }, interrupt: () => { fail(); return landing } }
}

test('an earlier channel update and a late state response cannot restore a channel the member can no longer see', async () => {
  const t = await startTestHub({ extensions: [] })
  const events: string[] = []
  const off = store.onEvent(type => events.push(type))
  try {
    const owner = await pairedDevice(t.hub)
    const guild = `/client/guilds/${t.config.guildId}`
    const invite = await owner.json(`${guild}/invites`, { method: 'POST', json: { username: 'robin' } })
    const login = 'robin@example.test'
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
    await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
    await member.pair(invite.code)
    const read = () => member.json<HubStateIn>('/client/state')
    const { id } = await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'project' } })
    const initial = await read()
    await hold(initial).land()
    expect(store.channel(id)).toBeDefined()
    const old = hold(initial)
    await owner.json(`/client/channels/${id}/settings`, { method: 'PATCH', json: { name: 'renamed' } })
    store.apply('CHANNEL_UPDATE', (await read()).channels.find(c => c.id === id)!)
    await owner.json(`/client/channels/${id}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    await hold(await read()).land()
    const fresh = await read()
    expect(fresh.channels.some(c => c.id === id)).toBe(false)
    expect((await owner.json<HubStateIn>('/client/state')).channels.some(c => c.id === id)).toBe(true)
    expect.soft(store.channel(id)).toBeUndefined()
    await old.land()
    expect(store.channel(id)).toBeUndefined()
    expect(store.data.state?.history).toEqual(fresh.history)
    expect(events).toEqual(['CHANNEL_UPDATE'])
  } finally {
    off()
    await t.cleanup()
  }
})

test('overlapping reads preserve every live mention in either order, even when the last read fails', async () => {
  const t = await startTestHub({ extensions: [] })
  const notices: string[] = []
  const off = onIncoming(m => notices.push(m.id))
  try {
    const device = await pairedDevice(t.hub)
    const read = () => device.json<HubStateIn>('/client/state')
    const before = await read()
    const channelId = before.channels.find(c => c.name === 'general')!.id
    await hold(before).land()
    const first = hold(before), second = hold(before)
    for (const text of ['one', 'two']) await t.hub.twin.simulateUserMessage({ channelId, userId: t.config.botUserId, content: `<@${before.me.id}> ${text}` })
    await t.hub.search.flush()
    const { messages } = await device.json<{ messages: Message[] }>(`/client/channels/${channelId}/messages`)
    const [a, b] = messages.slice(-2) as [Message, Message]
    for (const m of [b, a, b]) store.apply('MESSAGE_CREATE', m)
    const fresh = await read()
    expect(fresh.mentions?.[channelId]).toBe(2)
    const compare = () => {
      expect.soft(store.data.mentions).toEqual(fresh.mentions)
      expect.soft(store.lasts[channelId]).toBe(b.id)
      expect.soft(notices).toEqual([b.id, a.id])
    }
    compare()
    await first.land()
    compare()
    await expect(second.interrupt()).rejects.toThrow('interrupted')
    compare()
  } finally {
    off()
    await t.cleanup()
  }
})
