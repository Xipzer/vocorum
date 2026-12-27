// A link between two chats is told to every window with the counts of all. The lists behind them are asked for again only
// where one can have moved: of all chats he had opened since the start it was a dozen questions each time.
import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubStateIn } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const me = { id: '31', username: 'Owner' }
const thread = (id: string) => ({ id, guild_id: '12', parent_id: '71', type: 11, name: `thread ${id}`, last_message_id: '901', thread_metadata: { archived: false } })
const given = { input_guild_id: '12', bot: { id: '20' }, me, device: { id: '54', name: 'Phone' }, users: [me], guilds: [{ id: '12', name: 'Home' }], guild: { id: '12', name: 'Home' }, hub_owner: true,
  channels: [{ id: '71', guild_id: '12', type: 0, name: 'general', position: 0, last_message_id: '900' }], threads: ['81', '82', '83'].map(thread),
  private_channels: [], features: [], roles: {}, members: {}, voice_states: [], presence: {}, notifications: { settings: {} }, favourites: [], closed_dms: {}, links: {}, output: {}, read: {}, mentions: {},
} as unknown as HubStateIn

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('a link somewhere asks again for the chat on screen and for those it moved, not for every chat opened before', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.spyOn(api, 'overview').mockResolvedValue({ machines: [], sessions: [] } as never)
  vi.spyOn(api, 'state').mockResolvedValue(given as never)
  const link = (id: string) => ({ id, kind: 'liaison', count: 1, last: '', messageId: '1', messageChannelId: id })
  const now: Record<string, string[]> = { 81: ['82'], 82: ['81'], 83: [] }
  const asked = vi.spyOn(api, 'links').mockImplementation(async (id) => ({ links: now[id]!.map(link) as never }))
  await store.loadState()
  for (const id of ['81', '82', '83']) await store.loadLinks(id)
  const hide = store.show('81', () => {})
  asked.mockClear()

  now['82']!.push('83'); now['83']!.push('82')
  store.apply('SESSION_LINKS', { 81: 1, 82: 2, 83: 1 })
  await vi.waitFor(() => expect(store.data.linked['83']).toHaveLength(1))
  expect(asked.mock.calls.map(([id]) => id).toSorted()).toEqual(['81', '82', '83'])

  asked.mockClear()
  store.apply('SESSION_LINKS', { 81: 1, 82: 2, 83: 1, 99: 4 })
  await vi.waitFor(() => expect(store.data.links['99']).toBe(4))
  expect(asked.mock.calls.map(([id]) => id)).toEqual(['81'])
  hide()
})
