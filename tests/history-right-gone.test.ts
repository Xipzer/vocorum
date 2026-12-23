// The right to read a chat's history goes while the chat stays listed: what he had read stays while he is in the chat and
// goes when he leaves it. Opening it again is opening it anew, and that right is about what was sent before.
import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubState, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const READS = '68608', SEES = '1024'
const row = (id: string, content: string, more: Partial<Message> = {}): Message => ({
  id, content, type: 0, channel_id: '8', author: { id: '7', username: 'Writer' }, attachments: [], embeds: [],
  timestamp: new Date(Number(id)).toISOString(), edited_timestamp: null, ...more,
})
type Page = Awaited<ReturnType<typeof api.messages>>
type Inside = { receiveMessage: (m: Message) => void; forgetHistory: (id: string) => void }

function setup() {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const s = new (store.constructor as new () => typeof store)()
  const thread = { id: '8', guild_id: '3', parent_id: '5', type: 11 }
  const may = (permissions: string) => {
    s.data.state = { bot: { id: '1' }, me: { id: '2' }, channels: [], guilds: [], users: [{ id: '2', username: 'Me' }], threads: [{ ...thread, permissions }] } as unknown as HubState
  }
  may(READS)
  s.data.messages = { '8': { list: [row('11', 'Read before'), row('12', 'Read too')], hasMore: false, loading: false } }
  const reads: Array<ReturnType<typeof Promise.withResolvers<Page>>> = []
  vi.spyOn(api, 'messages').mockImplementation(() => { const read = Promise.withResolvers<Page>(); reads.push(read); return read.promise })
  const words = () => s.data.messages['8']?.list.map((m) => m.content) ?? []
  return { s, may, reads, words, inside: s as unknown as Inside }
}
const soon = () => new Promise<void>((done) => queueMicrotask(done))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('it stays while a pane shows the chat, and goes with the last one', async () => {
  const { s, may, words, inside } = setup()
  const one = s.show('8'), two = s.show('8')
  may(SEES)
  inside.forgetHistory('8')
  inside.receiveMessage(row('13', 'Live'))
  expect(words()).toEqual(['Read before', 'Read too', 'Live'])
  one()
  await soon()
  expect(words()).toHaveLength(3)
  two()
  await soon()
  expect(s.data.messages['8']).toBeUndefined()
})

test('a pane drawn anew keeps it', async () => {
  const { s, may, words } = setup()
  const close = s.show('8')
  may(SEES)
  close()
  s.show('8')
  await soon()
  expect(words()).toHaveLength(2)
})

test('a chat he may read keeps its page when he leaves it', async () => {
  const { s, words } = setup()
  s.show('8')()
  await soon()
  expect(words()).toHaveLength(2)
})

test('live messages build no page while he is elsewhere', async () => {
  const { s, may, inside } = setup()
  const close = s.show('8')
  may(SEES)
  close()
  await soon()
  inside.receiveMessage(row('13', 'Live'))
  expect(s.data.messages['8']).toBeUndefined()
})

test.each(['a refresh', 'a first page'] as const)('an answer asked for before does not put it back: %s', async (kind) => {
  const { s, may, reads, words, inside } = setup()
  if (kind === 'a first page') s.data.messages = {}
  const close = s.show('8')
  const read = s.loadMessages('8', { refresh: kind === 'a refresh', inPlace: kind === 'a refresh' }).catch(() => {})
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  close()
  s.data.accessVersion = (s.data.accessVersion ?? 0) + 1
  may(SEES)
  inside.forgetHistory('8')
  inside.receiveMessage(row('13', 'Live'))
  reads[0]!.resolve({ messages: [row('11', 'Read before'), row('12', 'Read too')], hasMore: false })
  await read
  expect(words()).toEqual([])
})

test.each(['nothing of his', 'his unsent message'] as const)('the right given back, the chat loads whole: %s', async (kind) => {
  const { s, may, reads, words } = setup()
  if (kind === 'his unsent message') s.data.messages['8']!.list.push(row('19', 'Mine, waiting', { author: { id: '2', username: 'Me' }, local: true, nonce: '19' }))
  const close = s.show('8')
  may(SEES)
  close()
  await soon()
  expect(words()).toEqual(kind === 'nothing of his' ? [] : ['Mine, waiting'])
  may(READS)
  s.show('8')
  const read = s.loadMessages('8')
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  reads[0]!.resolve({ messages: [row('11', 'Read before'), row('12', 'Read too'), row('13', 'Sent meanwhile')], hasMore: false })
  await read
  expect(words()).toEqual(['Read before', 'Read too', 'Sent meanwhile', ...(kind === 'nothing of his' ? [] : ['Mine, waiting'])])
  expect(s.data.messages['8']).toMatchObject({ hasMore: false, loading: false })
  expect(s.data.messages['8']!.gaps ?? []).toEqual([])
  expect(s.data.messages['8']!.staleFrom).toBeUndefined()
})

test('a bookmark whose removal is refused after the right is gone does not come back with its words', async () => {
  const { s, may } = setup()
  s.data.bookmarks = [{ message: row('11', 'Read before'), channel: { id: '8', name: 'Room' }, saved_at: '2026-01-01T00:00:00.000Z' }] as unknown as typeof s.data.bookmarks
  const refused = Promise.withResolvers<undefined>()
  vi.spyOn(api, 'bookmark').mockReturnValue(refused.promise)
  const read = vi.spyOn(api, 'bookmarks').mockResolvedValue({ bookmarks: [] })
  const removing = s.toggleBookmark('8', '11').catch(() => {})
  may(SEES)
  refused.reject(new Error('refused'))
  await removing
  expect(s.data.bookmarks ?? []).toEqual([])
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
})
