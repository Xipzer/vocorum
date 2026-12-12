// Run the web store against a disposable hub. A repeat can arrive when the chat has
// never been opened, or after the row has changed. Check more than the bubble count.
import { expect, test, vi } from 'vitest'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'
import type { HubState, Message } from '../web/src/api.ts'
import { onIncoming, store } from '../web/src/store.ts'

test('one mention and one notice per message after replay, as a fresh read counts them for each viewer', async () => {
  const t = await startTestHub({ extensions: [] })
  const incoming: string[] = []
  const off = onIncoming(m => incoming.push(m.id))
  try {
    const owner = await pairedDevice(t.hub)
    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
    const login = 'robin@example.test'
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
    await t.hub.refreshLogins()
    const member = new TestDevice(t.hub, { 'tailscale-user-login': login })
    await member.pair(invite.code)
    const viewers = await Promise.all([owner, member].map(async device => ({ device, before: await device.json<HubState>('/client/state') })))
    const channelId = viewers[0]!.before.channels.find(c => c.name === 'general')!.id
    const path = `/client/channels/${channelId}/messages`
    for (const user of [t.config.ownerUserId, invite.user.id, t.config.ownerUserId]) {
      await t.hub.twin.simulateUserMessage({ channelId, userId: t.config.botUserId, content: `<@${user}> please check` })
    }
    await t.hub.search.flush()
    for (const { device, before } of viewers) {
      const { messages } = await device.json<{ messages: Message[] }>(path)
      const [a, b, c] = messages.slice(-3) as [Message, Message, Message]
      store.data.state = before
      store.data.seen = before.read
      store.data.mentions = before.mentions ?? {}
      // The first viewer hasn't opened the chat. The second has a page in memory.
      store.data.messages = device === owner ? {} : { [channelId]: { list: [], loading: false, hasMore: false } }
      incoming.length = 0
      for (const message of [b, a, b, c, a, c]) store.apply('MESSAGE_CREATE', message)
      const fresh = await device.json<HubState>('/client/state')
      expect(fresh.mentions?.[channelId]).toBe(device === owner ? 2 : 1)
      expect.soft(store.data.mentions).toEqual(fresh.mentions)
      expect.soft(incoming).toEqual([b.id, a.id, c.id])
      expect(store.lasts[channelId]).toBe(c.id)
      if (device === member) expect(store.data.messages[channelId]?.list.map(m => m.id)).toEqual([a.id, b.id, c.id])
    }
  } finally {
    off()
    await t.cleanup()
  }
})

test('a repeated create cannot undo an edit, remove fresh typing or bring back a deleted message', () => {
  const channel_id = 'chat'
  const author = { id: 'writer' }
  const message = { channel_id, author, id: '321', content: 'first' }
  store.data.messages = { [channel_id]: { list: [], hasMore: false, loading: false } }
  store.apply('MESSAGE_CREATE', message)
  store.apply('MESSAGE_UPDATE', { ...message, content: 'edited' })
  store.apply('TYPING_START', { channel_id, user_id: author.id })
  store.apply('MESSAGE_CREATE', message)
  expect.soft(store.data.messages[channel_id]?.list[0]?.content).toBe('edited')
  expect.soft(store.data.typing[channel_id]?.[author.id]).toBeDefined()
  store.apply('MESSAGE_DELETE', { channel_id, id: message.id })
  store.apply('MESSAGE_CREATE', message)
  expect(store.data.messages[channel_id]?.list).toEqual([])
})

test('a repeated create can advance the author’s receipt without starting a second turn', () => {
  const channel_id = 'author-chat'
  const author = { id: 'me' }
  const message = { channel_id, author, id: '322', content: 'first' }
  const receipt = { state: 'accepted', revision: 1, machine: 'demo', at: 1 }
  store.data.state = { me: author, bot: { id: 'bot' }, guild: { id: 'guild' }, channels: [], threads: [] } as unknown as HubState
  store.data.messages = { [channel_id]: { list: [], hasMore: false, loading: false } }
  const removeItem = vi.fn()
  vi.stubGlobal('sessionStorage', { removeItem })
  const events: string[] = []
  const off = store.onEvent(type => events.push(type))
  try {
    store.apply('MESSAGE_CREATE', message)
    store.apply('MESSAGE_UPDATE', { ...message, content: 'edited' })
    store.apply('MESSAGE_CREATE', { ...message, inbox: receipt })
    expect(store.data.messages[channel_id]?.list).toMatchObject([{ content: 'edited', inbox: receipt }])
    expect(removeItem).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['MESSAGE_CREATE', 'MESSAGE_UPDATE'])
  } finally {
    off()
    vi.unstubAllGlobals()
  }
})
