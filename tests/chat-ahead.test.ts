// A chat read before he opens it (next-chats.ts) leaves nothing behind that he may no longer have: the stretch round his
// last read message goes with the access and the line it was asked on, and a chat that could not be read counts as closed.
// Where that stretch comes with the newest page, nothing asks for it again.
import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubState, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const row = (id: string): Message => ({
  id, content: `Row ${id}`, type: 0, channel_id: '8', author: { id: '7', username: 'Writer' }, attachments: [], embeds: [],
  timestamp: new Date(Number(id)).toISOString(), edited_timestamp: null,
})
type Inside = { ahead: Map<string, unknown>; hidden: Set<string>; readingHistory: Set<unknown>; set: (patch: object) => void }

function setup() {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const s = new (store.constructor as new () => typeof store)()
  s.data.state = { bot: { id: '1' }, me: { id: '2' }, channels: [], guilds: [], users: [{ id: '2', username: 'Me' }],
    threads: [{ id: '8', guild_id: '3', parent_id: '5', type: 11, permissions: '68608' }] } as unknown as HubState
  s.data.online = true
  s.data.seen = { '8': '3' }
  const inside = s as unknown as Inside
  return { s, inside }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each(['another access', 'the line gone', 'the line back'] as const)('the stretch read ahead goes with %s', async (what) => {
  const { s, inside } = setup()
  vi.spyOn(api, 'messages').mockResolvedValue({ messages: [row('50'), row('51')], hasMore: true })
  vi.spyOn(api, 'messagesAfter').mockResolvedValue({ messages: [row('3'), row('4')], hasMore: true })
  await (await s.chatAhead('8'))!.stretch
  expect([...inside.ahead.keys()]).toEqual(['8'])
  if (what === 'another access') inside.set({ accessVersion: (s.data.accessVersion ?? 0) + 1 })
  else s.setOnline(what === 'the line back')
  expect(inside.ahead.size).toBe(0)
  expect(inside.readingHistory.size).toBe(0)
})

test('a hub that gives the stretch with the newest page is asked once, for a chat read ahead and for its opening', async () => {
  const { s, inside } = setup()
  const newest = vi.spyOn(api, 'messages').mockResolvedValue({ messages: [row('50'), row('51')], hasMore: true,
    read: { id: '3', newer: { messages: [row('3'), row('4')], hasMore: true }, older: { messages: [row('1'), row('2')], hasMore: false }, history: { instance: 'a', versions: {} } } })
  const after = vi.spyOn(api, 'messagesAfter')
  vi.spyOn(s, 'last').mockReturnValue('51')
  await (await s.chatAhead('8'))!.stretch
  expect(newest.mock.calls.map((call) => call[5])).toEqual(['3'])
  // Not open, it keeps no more than its end.
  expect(s.data.messages['8']!.list.map((m) => m.id)).toEqual(['50', '51'])
  expect([...inside.ahead.keys()]).toEqual(['8'])
  const close = s.show('8')
  expect(await s.loadJumpWindow('8', '3', () => true, new Set(), () => {}, true)).toBe(true)
  expect(s.data.messages['8']).toMatchObject({ gaps: [{ after: '4', before: '50' }], hasMore: false })
  expect(s.data.messages['8']!.list.map((m) => m.id)).toEqual(['1', '2', '3', '4', '50', '51'])
  expect(newest).toHaveBeenCalledOnce()
  expect(after).not.toHaveBeenCalled()
  expect(inside.readingHistory.size).toBe(0)
  close()
})

test('a chat that could not be read ahead counts as closed, and nothing more is asked for it', async () => {
  const { s, inside } = setup()
  vi.spyOn(api, 'messages').mockRejectedValue(new Error('out of reach'))
  const after = vi.spyOn(api, 'messagesAfter')
  expect(await s.chatAhead('8')).toBeUndefined()
  expect([...inside.hidden]).toEqual(['8'])
  expect(after).not.toHaveBeenCalled()
})
