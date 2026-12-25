import { afterEach, expect, test, vi } from 'vitest'
import { api, ApiError, type HubState, type Message } from '../web/src/api.ts'
import * as cache from '../web/src/message-cache.ts'
import { store } from '../web/src/store.ts'

const row = (id: string, content: string, edit = 0): Message => ({
  id, content, type: 0, channel_id: '8', author: { id: '7', username: 'Writer' }, attachments: [], embeds: [],
  timestamp: new Date(Number(id)).toISOString(), edited_timestamp: edit ? new Date(edit).toISOString() : null,
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('partial HTTP success cannot stand for a complete empty history', async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 206 }))
  vi.stubGlobal('fetch', fetch)
  await expect(api.messages('8')).rejects.toMatchObject({ status: 206 })
  expect(fetch).toHaveBeenCalledOnce()
})

function setup() {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const s = new (store.constructor as new () => typeof store)()
  const thread = { id: '8', parent_id: '5', type: 11, permissions: '68608' }
  s.data.state = { bot: { id: '1' }, me: { id: '2' }, channels: [], guilds: [], threads: [thread],
    history: { instance: 'one', versions: { '8': 1 } } } as unknown as HubState
  const kept = [row('11', 'First'), row('12', 'Retired')]
  s.data.messages['8'] = { list: kept, hasMore: true, loading: false, staleFrom: '12', kept: true }
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
  const get = vi.spyOn(api, 'messages').mockReturnValueOnce(gate.promise)
  vi.spyOn(cache, 'keptPage').mockReturnValue(kept)
  const change = vi.spyOn(cache, 'reconcileKeptPage').mockImplementation(() => {})
  return { s, gate, get, change, thread, kept }
}

test.each(['empty', 'hidden', 'edited', 'arrived'] as const)('only a complete newest read reconciles saved rows: %s', async kind => {
  const { s, gate, get, change, kept } = setup()
  const close = s.show('8')
  const read = s.loadMessages('8', { refresh: true, inPlace: true })
  if (kind !== 'empty') close()
  if (kind === 'edited') s.apply('MESSAGE_UPDATE', row('12', 'Updated live', 500))
  if (kind === 'arrived') s.apply('MESSAGE_CREATE', row('13', 'New arrival'))
  gate.resolve({ messages: kind === 'empty' ? [] : [row('11', 'New words', 200)], hasMore: false })
  await read
  expect(get).toHaveBeenCalledOnce()
  expect(change).toHaveBeenCalledOnce()
  const [owner, id, before, rows, valid] = change.mock.calls[0]!
  expect([owner, id, valid()]).toEqual(['1:2', '8', true])
  expect(before).toEqual(kind === 'edited' ? [kept[0]] : kept)
  expect(rows.map(m => m.content)).toEqual(kind === 'empty' ? [] : ['New words'])
  if (kind === 'edited' || kind === 'arrived') expect(s.data.messages['8']!.list.at(-1)?.content).toBe(kind === 'edited' ? 'Updated live' : 'New arrival')
  s.data.accessVersion = 2
  expect(valid()).toBe(false)
  if (kind === 'empty') close()
})

test.each(['older', 'partial', 'unknown', 'foreign', 'local', 'private', 'pending', 'unreadable', 'unlisted',
  'regrant', 'moved', 'viewer', 'handoff', 'version', 'error', 'rejected', 'stale'] as const)('no absence evidence from %s', async kind => {
  const { s, gate, get, change, thread } = setup()
  if (kind === 'unreadable') thread.permissions = '1024'
  const read = s.loadMessages('8', kind === 'older' ? { older: true } : { refresh: true, inPlace: true })
  if (kind === 'pending') s.data.pendingAccess = new Set(['*'])
  if (kind === 'regrant') s.data.accessVersion = 2
  if (kind === 'viewer') s['accountEpoch']++
  if (kind === 'handoff') s.data.viewerVersion = 2
  if (kind === 'unlisted') s.data.state!.threads = []
  if (kind === 'moved') s.data.state!.threads = [{ ...thread, parent_id: '6' }]
  if (kind === 'version') s.data.state!.history!.versions['8'] = 2
  if (kind === 'stale') s.data.messages['8'] = { list: [row('14', 'Replacement')], hasMore: false, loading: false }
  const messages = kind === 'foreign' ? [{ ...row('11', 'Other'), channel_id: '6' }]
    : kind === 'local' ? [{ ...row('11', 'Pending'), local: true }]
    : kind === 'private' ? [{ ...row('11', 'Private'), private_reply: true }] : []
  if (kind === 'error' || kind === 'rejected') {
    gate.reject(new Error(kind === 'error' ? 'Offline' : '403'))
    await expect(read).rejects.toThrow()
  } else {
    gate.resolve({ messages, hasMore: kind === 'unknown' ? undefined as unknown as boolean : kind === 'partial' })
    await read
  }
  expect(get).toHaveBeenCalledOnce()
  expect(change).not.toHaveBeenCalled()
})

// Two places can ask for a chat as the app starts. Only the one whose question was refused knew of it: the other drew
// the kept page over the refusal, once the device had read it.
test('a refusal keeps the late kept page away from everyone who asked for the chat', async () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const s = new (store.constructor as new () => typeof store)()
  s.data.state = { bot: { id: '1' }, me: { id: '2' }, channels: [], guilds: [], threads: [{ id: '8', parent_id: '5', type: 11, permissions: '68608' }] } as unknown as HubState
  const read = Promise.withResolvers<void>()
  let has = false
  vi.spyOn(cache, 'messagesRead').mockResolvedValue(false)
  vi.spyOn(cache, 'keptRead').mockReturnValue(read.promise)
  vi.spyOn(cache, 'keptPage').mockImplementation(() => (has ? [row('11', 'Kept')] : undefined))
  vi.spyOn(api, 'messages').mockRejectedValue(new ApiError(403, 'Missing Access'))
  s.show('8')
  await Promise.allSettled([s.loadMessages('8'), s.loadMessages('8')])
  has = true
  read.resolve()
  await new Promise((resolve) => setTimeout(resolve))
  expect(s.data.messages['8']?.list ?? []).toEqual([])
})
