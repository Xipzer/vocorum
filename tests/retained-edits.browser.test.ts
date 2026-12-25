import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubState, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const row = (id: string, content: string, edit = 0): Message => ({
  id, content, type: 0, channel_id: '8', author: { id: '7', username: 'Writer' }, attachments: [], embeds: [], timestamp: new Date(Number(id)).toISOString(),
  edited_timestamp: edit ? new Date(edit).toISOString() : null,
})

function thread() {
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const s = new (store.constructor as new () => typeof store)()
  s.data.state = { bot: { id: '1' }, me: { id: '2' }, channels: [], guilds: [],
    threads: [{ id: '8', parent_id: '5', type: 11, permissions: '68608' }] } as unknown as HubState
  s.data.messages['8'] = { list: [row('11', 'First'), row('12', 'Original'), row('13', 'Last')], loading: false, hasMore: false }
  return s
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('removing an entire delayed page does not establish the absence of older history', async () => {
  const s = thread()
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
  vi.spyOn(api, 'messages').mockReturnValueOnce(gate.promise)
  const loading = s.loadMessages('8', { refresh: true, inPlace: true })
  s.apply('MESSAGE_DELETE_BULK', { channel_id: '8', ids: ['12', '13'] })
  gate.resolve({ messages: [row('12', 'Original'), row('13', 'Last')], hasMore: true })
  await loading
  expect(s.data.messages['8']!.list.map(m => m.content)).toEqual(['First'])
})

test.each(['inside', 'omitted', 'before', 'unloaded', 'starter', 'starter removed', 'out of order', 'waiting'] as const)(
  'history keeps the newest known row: %s', async kind => {
    const s = thread()
    const page = s.data.messages['8']!
    const edited = row('12', 'Edited', 200)
    if (kind === 'before') page.list[1] = edited
    if (kind === 'unloaded') page.list.splice(1, 1)
    if (kind === 'waiting') page.staleFrom = '13'
    if (kind.startsWith('starter')) {
      s.data.state!.channels.push({ id: '5', type: 0, permissions: '68608' })
      page.list.unshift({ ...row('9', 'Topic'), channel_id: '5' })
    }
    const snapshot = structuredClone(page.list)
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
    const read = vi.spyOn(api, 'messages').mockReturnValueOnce(gate.promise)
    const loading = s.loadMessages('8', { refresh: true, inPlace: true })
    if (kind === 'inside' || kind === 'waiting') s.apply('MESSAGE_CREATE', row('10', 'Late arrival'))
    else if (kind === 'starter removed') s.apply('MESSAGE_DELETE', { channel_id: '5', id: '9' })
    else if (kind === 'starter') s.apply('MESSAGE_UPDATE', { ...row('9', 'Changed topic', 200), channel_id: '5' })
    else {
      if (kind !== 'before') s.apply('MESSAGE_UPDATE', edited)
      if (kind === 'out of order') s.apply('MESSAGE_UPDATE', row('12', 'Older', 100))
      snapshot.splice(1, kind === 'unloaded' ? 0 : 1, ...(kind === 'omitted' ? [] : [row('12', 'Older', 100)]))
    }
    gate.resolve({ messages: snapshot, hasMore: false })
    await loading
    const arrival = kind === 'inside' || kind === 'waiting'
    expect(s.data.messages['8']!.list.map(m => m.content)).toEqual([
      ...(kind === 'starter' ? ['Changed topic'] : arrival ? ['Late arrival'] : []),
      'First', arrival || kind.startsWith('starter') ? 'Original' : 'Edited', 'Last',
    ])
    expect(read).toHaveBeenCalledOnce()
  },
)

test.each(['deleted', 'edited'] as const)('a live change during a jump: %s', async kind => {
  const s = thread()
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messagesAfter>>>()
  vi.spyOn(api, 'messagesAfter').mockReturnValueOnce(gate.promise)
  vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: [], hasMore: false })
  const load = s.loadJumpWindow('8', '9', () => true, new Set(), () => {})
  if (kind === 'edited') s.apply('MESSAGE_UPDATE', row('10', 'Changed', 100))
  else s.apply('MESSAGE_DELETE', { channel_id: '8', id: '10' })
  // The target comes with what follows it: both sides are asked for at once.
  gate.resolve({ messages: [row('9', 'Target'), row('10', 'Original')], hasMore: false })
  await load
  expect(s.data.messages['8']!.list.find(m => m.id === '10')?.content).toBe(kind === 'edited' ? 'Changed' : undefined)
})

test.each(['pending', 'revoked', 'unlisted', 'unknown', 'regrant', 'viewer', 'moved', 'readable'] as const)(
  'a hidden edit requires continued access: %s', async kind => {
    const s = thread()
    const cache = await import('../web/src/message-cache.ts')
    const old = s.data.messages['8']!.list[1]!
    const now = s.data.state!.threads[0]!
    vi.spyOn(cache, 'keptPage').mockReturnValue([old])
    const edit = vi.spyOn(cache, 'editKeptMessage').mockImplementation(() => {})
    if (kind === 'pending') s.data.pendingAccess = new Set(['*'])
    if (kind === 'revoked') now.permissions = '1024'
    if (kind === 'unlisted') s.data.state!.threads = []
    if (kind === 'unknown') delete now.permissions
    s.apply('MESSAGE_UPDATE', row('12', 'Updated', 100))
    if (['pending', 'revoked', 'unlisted', 'unknown'].includes(kind)) {
      expect(edit).not.toHaveBeenCalled()
      return
    }
    expect(edit).toHaveBeenCalledOnce()
    const [owner, channel, before, after, valid] = edit.mock.calls[0]!
    expect([owner, channel, before, after.content, valid()]).toEqual(['1:2', '8', old, 'Updated', true])
    if (kind === 'viewer') s['accountEpoch']++
    if (kind === 'regrant') s.data.accessVersion = 2
    if (kind === 'moved') s.data.state!.threads = [{ ...now, parent_id: '6' }]
    expect(valid()).toBe(kind === 'readable')
  },
)

test.each(['active', 'hidden', 'reopened', 'regrant', 'pending', 'later page', 'bulk', 'covered absence'] as const)(
  'a delayed history response with intervening message changes: %s', async kind => {
    const s = thread()
    const original = structuredClone(s.data.messages['8']!.list)
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
    const read = vi.spyOn(api, 'messages').mockReturnValueOnce(gate.promise)
    let close = s.show('8')
    const loading = s.loadMessages('8', { refresh: true, inPlace: true })
    if (kind === 'hidden' || kind === 'reopened') close()
    s.apply('MESSAGE_UPDATE', row('12', 'Edit A', 100))
    s.apply('MESSAGE_UPDATE', row('12', 'Edit B', 200))
    s.apply('MESSAGE_CREATE', row('14', 'Arrival'))
    if (kind === 'covered absence') {
      read.mockResolvedValueOnce({ messages: [original[0]!, row('12', 'Edit B', 200), row('14', 'Arrival')], hasMore: false })
      await s.recheckHistoryRow('8', '13', s.viewerGuard())
    } else if (kind === 'bulk') s.apply('MESSAGE_DELETE_BULK', { channel_id: '8', ids: ['13'] })
    else s.apply('MESSAGE_DELETE', { channel_id: '8', id: '13' })
    if (kind === 'reopened') close = s.show('8')
    if (kind === 'later page') original[1] = row('12', 'Edit C', 300)
    if (kind === 'pending' || kind === 'regrant') {
      original[0] = row('11', 'Before access changed')
      s.data.accessVersion = 2
      if (kind === 'pending') s.data.pendingAccess = new Set(['*'])
    }
    gate.resolve({ messages: original, hasMore: false })
    await loading
    expect(s.data.messages['8']!.loading).toBe(false)
    expect(s.data.messages['8']!.list.map(m => m.content)).toEqual(['First', kind === 'later page' ? 'Edit C' : 'Edit B', 'Arrival'])
    expect(read).toHaveBeenCalledTimes(kind === 'covered absence' ? 2 : 1)
    if (kind !== 'hidden') close()
  },
)

test.each(['edited', 'deleted', 'unseen deletion'] as const)('late gap page: %s', async kind => {
  const s = thread()
  const page = s.data.messages['8']!
  page.gaps = [{ after: '11', before: '13' }]
  if (kind === 'unseen deletion') page.list.splice(1, 1)
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messagesAfter>>>()
  const read = vi.spyOn(api, 'messagesAfter').mockReturnValueOnce(gate.promise)
  const filling = s.fillGap('8', '11')
  if (kind === 'edited') s.apply('MESSAGE_UPDATE', row('12', 'Changed', 100))
  else s.apply('MESSAGE_DELETE', { channel_id: '8', id: '12' })
  gate.resolve({ messages: [row('12', 'Original')], hasMore: false })
  await filling
  expect(s.data.messages['8']!.list.map(m => m.content)).toEqual(kind === 'edited' ? ['First', 'Changed', 'Last'] : ['First', 'Last'])
  expect(read).toHaveBeenCalledTimes(1)
})

test.each(['edited and deleted', 'one deleted live meanwhile', 'no answer', 'all on the newest page'] as const)('rows from this device older than the newest page are asked for again: %s', async kind => {
  const s = thread(), whole = kind === 'all on the newest page'
  s.data.messages['8'] = { list: [row('11', 'Asks'), row('12', 'Gone'), row('13', 'Stays')], loading: false, hasMore: true, staleFrom: '13', kept: true }
  vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: whole ? [row('11', 'Answered', 50), row('13', 'Stays')] : [row('40', 'New')], hasMore: true })
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messagesAfter>>>()
  const after = vi.spyOn(api, 'messagesAfter').mockReturnValueOnce(gate.promise)
  await s.loadMessages('8', { refresh: true, inPlace: true })
  if (whole) {
    expect(after).not.toHaveBeenCalled()
    return expect(s.data.messages['8']!.list.map(m => m.content)).toEqual(['Answered', 'Stays'])
  }
  expect(after).toHaveBeenCalledExactlyOnceWith('8', '10', 3)
  if (kind === 'one deleted live meanwhile') s.apply('MESSAGE_DELETE', { channel_id: '8', id: '13' })
  if (kind === 'no answer') gate.reject(new Error('offline'))
  else gate.resolve({ messages: [row('11', 'Answered', 50), row('13', 'Stays'), row('20', 'In the hole')], hasMore: true })
  await vi.waitFor(() => expect(s.data.messages['8']!.list.map(m => m.content)).toEqual(kind === 'no answer' ? ['Asks', 'Gone', 'Stays', 'New'] : kind === 'edited and deleted' ? ['Answered', 'Stays', 'New'] : ['Answered', 'New']))
  // What lies in the hole is still to be loaded.
  if (kind !== 'one deleted live meanwhile') expect(s.data.messages['8']!.gaps).toEqual([{ after: '13', before: '40' }])
})

test.each(['all of it', 'its first half', 'all of it, for a place further up'] as const)('what left the list while the rows from this device are asked for again stays away: %s', async kind => {
  const s = thread()
  s.data.messages['8'] = { list: [row('11', 'One'), row('12', 'Two'), row('13', 'Three'), row('14', 'Four')], loading: false, hasMore: true, staleFrom: '14', kept: true }
  vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: [row('40', 'New')], hasMore: true })
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messagesAfter>>>()
  vi.spyOn(api, 'messagesAfter').mockReturnValueOnce(gate.promise)
  await s.loadMessages('8', { refresh: true, inPlace: true })
  const now = s.data.messages['8']!
  if (kind === 'all of it') s.toPresent('8', undefined)
  else if (kind === 'its first half') s.data.messages['8'] = { ...now, list: now.list.slice(2), hasMore: true }
  else s.data.messages['8'] = { ...now, list: [row('5', 'Far up'), row('40', 'New')], gaps: [{ after: '5', before: '40' }] }
  const { hasMore, gaps } = s.data.messages['8']!
  gate.resolve({ messages: [row('11', 'One'), row('12', 'Two'), row('13', 'Changed', 50), row('14', 'Four')], hasMore: true })
  await new Promise(done => setTimeout(done))
  expect(s.data.messages['8']!.list.map(m => m.content)).toEqual(kind === 'all of it' ? ['New'] : kind === 'its first half' ? ['Changed', 'Four', 'New'] : ['Far up', 'New'])
  // What it left out is asked for as he comes to it: earlier ones, or the hole.
  expect(s.data.messages['8']).toMatchObject({ hasMore })
  expect(s.data.messages['8']!.gaps).toEqual(gaps)
})

test.each(['some of them', 'all of them', 'none'] as const)('older messages came into a chat this device kept whole: the newest page has %s', async kind => {
  const s = thread(), old = Array.from({ length: 60 }, (_, i) => row(String(100 + i), `Old ${i}`)), short = [row('200', 'One'), row('201', 'Two')]
  s.data.messages['8'] = { list: short, loading: false, hasMore: false, staleFrom: '201', kept: true }
  const all = kind === 'none' ? short : kind === 'all of them' ? [...old.slice(-10), ...short] : [...old, ...short]
  vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: all.slice(-50), hasMore: all.length > 50 })
  const after = vi.spyOn(api, 'messagesAfter')
  await s.loadMessages('8', { refresh: true, inPlace: true })
  expect(s.data.messages['8']!.hasMore).toBe(kind === 'some of them')
  expect(s.data.messages['8']!.list.map(m => m.id)).toEqual(all.slice(-50).map(m => m.id))
  expect(after).not.toHaveBeenCalled()
})
