// After a gap the open chat is asked for beside the state (askBeside). What came between the two answers without being in
// the page's own changes is not undone by it, and not taken for read.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, type HubState, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const row = (id: string): Message => ({
  id, content: `Row ${id}`, type: 0, channel_id: '8', author: { id: '7', username: 'Writer' }, attachments: [], embeds: [],
  timestamp: new Date(Number(id)).toISOString(), edited_timestamp: null,
})
const state = (version: number) => ({ bot: { id: '1' }, me: { id: '2' }, channels: [], guilds: [], users: [{ id: '2', username: 'Me' }],
  threads: [{ id: '8', guild_id: '3', parent_id: '5', type: 11, permissions: '68608' }], history: { instance: 'a', versions: { 8: version } } }) as unknown as HubState

beforeEach(() => { vi.stubGlobal('window', { setTimeout, clearTimeout }) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function gap(between: (event: (t: string, d: object) => void) => void) {
  const s = new (store.constructor as new () => typeof store)()
  const inside = s as unknown as { set(patch: object): void; readChanged(previous: HubState, now: HubState): void; first?: boolean }
  const before = state(1)
  Object.assign(s.data, { state: before, online: true, messages: { 8: { list: [row('50')], hasMore: false, loading: false } } })
  inside.first = false
  s.show('8')
  const asked = vi.spyOn(api, 'messages').mockImplementation(async () => ({ messages: [row('50'), row('51')], hasMore: false, privateReplies: [] }))
  vi.spyOn(s, 'last').mockReturnValue('51')
  vi.spyOn(s, 'loadState').mockImplementation(async () => {
    expect(asked).toHaveBeenCalledOnce()
    between((t, d) => s.apply(t, d))
    inside.set({ state: state(2), presencePending: false })
  })
  await s.resync()
  expect(s.data.messages['8']!.list.map((m) => m.id)).toEqual(['50', '51'])
  return { s, asked, inside, before }
}

test('one question, and an import between the two answers is still read', async () => {
  const { asked, inside, before } = await gap(() => {})
  expect(asked).toHaveBeenCalledOnce()
  inside.readChanged(before, state(2))
  expect(asked).toHaveBeenCalledTimes(2)
})

test('a private reply told while the state was read stays', async () => {
  const { s, asked } = await gap((event) => {
    event('PRIVATE_REPLY', row('60'))
    // The hub has it by the second question.
    vi.mocked(api.messages).mockImplementation(async () => ({ messages: [row('50'), row('51')], hasMore: false, privateReplies: [row('60')] }))
  })
  expect(s.data.privateReplies['8']?.map((m) => m.id)).toEqual(['60'])
  expect(asked).toHaveBeenCalledTimes(2)
})
