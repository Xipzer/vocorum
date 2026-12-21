// A chat opened around an access check shows its messages. The hub allows or refuses each read when it
// is asked, so a read begun during the check stands; only one begun before the change is thrown away,
// and it is asked again rather than left as "Could not load messages".
import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubState, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const row = (id: string, content: string): Message => ({
  id, content, type: 0, channel_id: '8', author: { id: '7', username: 'Writer' }, attachments: [], embeds: [],
  timestamp: new Date(Number(id)).toISOString(), edited_timestamp: null,
})
type Page = Awaited<ReturnType<typeof api.messages>>

function setup() {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const s = new (store.constructor as new () => typeof store)()
  const thread = { id: '8', guild_id: '3', parent_id: '5', type: 11, permissions: '68608' }
  s.data.state = { bot: { id: '1' }, me: { id: '2' }, channels: [], guilds: [], threads: [thread] } as unknown as HubState
  const reads: Array<ReturnType<typeof Promise.withResolvers<Page>>> = []
  const get = vi.spyOn(api, 'messages').mockImplementation(() => {
    const read = Promise.withResolvers<Page>()
    reads.push(read)
    return read.promise
  })
  // What ACCESS_CHANGED does to the store, without its timer, and what the check's answer does.
  const change = () => { s.data.accessVersion = (s.data.accessVersion ?? 0) + 1; s.data.pendingAccess = new Set(['3']) }
  const land = (patch: object | null = {}) => {
    s.data.state = { ...s.data.state!, threads: patch ? [{ ...thread, ...patch }] : [] } as HubState
    s.data.pendingAccess = undefined
  }
  const page = () => s.data.messages['8']!
  return { s, reads, get, change, land, page }
}
const answer = (content: string): Page => ({ messages: [row('11', content)], hasMore: false })

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each(['still checking', 'landed', 'landed with new permissions'] as const)('a chat opened during the check shows its page: %s', async kind => {
  const { s, reads, get, change, land, page } = setup()
  change()
  const read = s.loadMessages('8')
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  if (kind === 'landed') land()
  if (kind === 'landed with new permissions') land({ permissions: '66560' })
  reads[0]!.resolve(answer('Current'))
  await read
  expect(page()).toMatchObject({ loading: false, list: [{ content: 'Current' }] })
  expect(page().initialFailed).toBeUndefined()
  expect(get).toHaveBeenCalledOnce()
})

test.each(['history taken away', 'thread gone', 'moved', 'second change'] as const)('a page read during the check is not shown: %s', async kind => {
  const { s, reads, change, land, page } = setup()
  change()
  const read = s.loadMessages('8')
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  if (kind === 'history taken away') land({ permissions: '1024' })
  if (kind === 'thread gone') land(null)
  if (kind === 'moved') land({ parent_id: '6' })
  if (kind === 'second change') change()
  reads[0]!.resolve(answer('Withdrawn'))
  await read
  expect(page().list).toEqual([])
  expect(reads).toHaveLength(kind === 'thread gone' ? 1 : 2)
})

test('a first page the change overtook is asked again', async () => {
  const { s, reads, change, page } = setup()
  const read = s.loadMessages('8')
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  change()
  reads[0]!.resolve(answer('Before the change'))
  await read
  await vi.waitFor(() => expect(reads).toHaveLength(2))
  expect(page().list).toEqual([])
  expect(page().initialFailed).toBeUndefined()
  reads[1]!.resolve(answer('After the change'))
  await vi.waitFor(() => expect(page()).toMatchObject({ loading: false, list: [{ content: 'After the change' }] }))
  expect(reads).toHaveLength(2)
})

// Through the event and the check's own answer, as the app runs them.
test.each(['before the check lands', 'after the check lands'] as const)('a saved page whose catch-up the change overtook is caught up, its answer %s', async when => {
  const { s, reads, page } = setup()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  for (const name of ['inbox', 'overview', 'schedules', 'routines', 'bookmarks', 'services', 'requests'] as const) vi.spyOn(api, name).mockRejectedValue(new Error('not here'))
  const state = () => ({ bot: { id: '1' }, me: { id: '2' }, device: { id: '4' }, hub_owner: true, guilds: [], channels: [], read: { '8': '10' }, mentions: {},
    threads: [{ id: '8', guild_id: '3', parent_id: '5', type: 11, permissions: '68608', last_message_id: '10' }] })
  vi.spyOn(api, 'state').mockImplementation(async () => state() as never)
  s.data.state = null as never
  await s.loadState()
  const close = s.show('8')
  s.data.messages['8'] = { list: [row('10', 'Saved')], hasMore: true, loading: false, staleFrom: '10', kept: true }
  const read = s.loadMessages('8', { refresh: true, inPlace: true })
  s.apply('ACCESS_CHANGED', { guild_id: '3' })
  const settled = () => vi.waitFor(() => expect(s.data.pendingAccess).toBeUndefined(), { timeout: 2000 })
  if (when === 'after the check lands') await settled()
  reads[0]!.resolve(answer('Before the change'))
  await read
  expect(page().list.map(m => m.content)).toEqual(['Saved'])
  await settled()
  await vi.waitFor(() => expect(reads).toHaveLength(2))
  reads[1]!.resolve(answer('After the change'))
  await vi.waitFor(() => expect(page()).toMatchObject({ loading: false, staleFrom: undefined, list: [{ content: 'After the change' }] }))
  expect(reads).toHaveLength(2)
  close()
})

test.each(['before', 'after'] as const)('a chat refused while access was away opens when it is given back, heard of %s the refusal', async when => {
  const { s, reads, page } = setup()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  for (const name of ['inbox', 'overview', 'schedules', 'routines', 'bookmarks', 'services', 'requests'] as const) vi.spyOn(api, name).mockRejectedValue(new Error('not here'))
  vi.spyOn(api, 'state').mockImplementation(async () => ({ bot: { id: '1' }, me: { id: '2' }, device: { id: '4' }, hub_owner: true, guilds: [], channels: [], read: {}, mentions: {},
    threads: [{ id: '8', guild_id: '3', parent_id: '5', type: 11, permissions: '68608', last_message_id: '10' }] }) as never)
  s.data.state = null as never
  await s.loadState()
  const close = s.show('8')
  const read = s.loadMessages('8').catch(() => {})
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  if (when === 'before') s.apply('ACCESS_CHANGED', { guild_id: '3' })
  reads[0]!.reject(new Error('403'))
  await read
  if (when === 'after') s.apply('ACCESS_CHANGED', { guild_id: '3' })
  await vi.waitFor(() => expect(reads).toHaveLength(2), { timeout: 2000 })
  reads[1]!.resolve(answer('Given back'))
  await vi.waitFor(() => expect(page()).toMatchObject({ loading: false, list: [{ content: 'Given back' }] }))
  expect(page().initialFailed).toBeUndefined()
  close()
})

test('a hub that refuses the second read ends in the retry line', async () => {
  const { s, reads, change, page } = setup()
  const read = s.loadMessages('8')
  await vi.waitFor(() => expect(reads).toHaveLength(1))
  change()
  reads[0]!.resolve(answer('Before the change'))
  await read
  await vi.waitFor(() => expect(reads).toHaveLength(2))
  reads[1]!.reject(new Error('403'))
  await vi.waitFor(() => expect(page()).toMatchObject({ loading: false, initialFailed: true, list: [] }))
  expect(reads).toHaveLength(2)
})
