import { afterEach, expect, test, vi } from 'vitest'
import { api, type HubState, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

const row = (id: string, content = id) => ({ id, content, channel_id: '8', author: { id: '7' } } as Message)
const page = () => Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function setup() {
  vi.stubGlobal('window', globalThis)
  const s = new (store.constructor as new () => typeof store)()
  s.data.state = { bot: { id: '1' }, me: { id: '2' }, guilds: [], channels: [],
    threads: [{ id: '8', parent_id: '5', type: 11, permissions: '68608' }] } as unknown as HubState
  s.data.messages['8'] = { list: [row('11'), row('12')], staleFrom: '12', hasMore: true, kept: true, loading: false }
  const close = s.show('8')
  const state = Promise.withResolvers<void>()
  vi.spyOn(s, 'loadState').mockReturnValueOnce(state.promise)
  const read = vi.spyOn(api, 'messages')
  const current = () => s.data.messages['8']!
  const refresh = () => s.loadMessages('8', { refresh: true, inPlace: true })
  const earlier = () => s.loadMessages('8', { older: true })
  return { s, state, close, current, read, refresh, earlier }
}

test.each(['short', 'long', 'denied', 'closed', 'state failed'] as const)('resume gets the saved page before earlier history: %s', async kind => {
  const { s, state, close, current, read, refresh, earlier } = setup()
  const first = page(), latest = page(), previous = page()
  read.mockImplementation((_id, before) => before ? previous.promise : latest.promise).mockReturnValueOnce(first.promise)
  const retry = vi.spyOn(s as any, 'retryState').mockImplementation(() => {})
  s.data.online = true
  const initial = refresh()
  const resume = s.resync()
  first.resolve({ messages: [row('11', 'retired')], hasMore: false, privateReplies: [row('15')] })
  await initial
  expect(current().list.map(m => m.content)).toEqual(['11', '12'])
  expect(s.data.privateReplies['8']).toBeUndefined()
  const fill = earlier()
  expect(current().loading).toBe(true)
  expect.soft(read).toHaveBeenCalledOnce()
  if (kind === 'closed') close()
  const idle: boolean[] = []
  const off = s.subscribe(() => { if (current().kept) idle.push(!current().loading) })
  if (kind === 'state failed') state.reject(new Error('offline'))
  else state.resolve()
  await vi.waitFor(() => expect(read.mock.calls.map(c => c[1])).toEqual([undefined, undefined]))
  off()
  // Only visible refreshes start in the handoff batch. A closed chat
  // waits for the visible queue and then starts in a background worker.
  if (kind === 'closed') expect(idle.at(-1)).toBe(false)
  else expect(idle).not.toContain(true)
  if (kind === 'denied') s.data.pendingAccess = new Set(['*'])
  latest.resolve({ messages: [row('11', 'updated')], hasMore: kind === 'long' })
  if (kind === 'long') {
    await vi.waitFor(() => expect(read.mock.calls.map(c => c[1])).toEqual([undefined, undefined, '11']))
    expect(current().list.map(m => m.content)).toEqual(['updated'])
    previous.resolve({ messages: [row('10')], hasMore: false })
  }
  await Promise.all([fill, resume])
  expect(current().loading).toBe(false)
  expect(current().list.map(m => m.content)).toEqual(kind === 'denied' ? ['11', '12'] : kind === 'long' ? ['10', 'updated'] : ['updated'])
  expect(retry).toHaveBeenCalledTimes(kind === 'state failed' ? 1 : 0)
  if (kind !== 'closed') close()
})

test('a normal live page still pages while the connection resumes', async () => {
  const { s, state, close, current, read, earlier } = setup()
  current().kept = undefined
  read.mockResolvedValueOnce({ messages: [row('11')], hasMore: true })
    .mockResolvedValueOnce({ messages: [row('10')], hasMore: false })
  // Its newest messages are asked for beside the state.
  const resume = s.resync()
  await earlier()
  expect(read.mock.calls.map(c => c[1])).toEqual([undefined, '11'])
  expect(current().list.map(m => m.id)).toEqual(['10', '11', '12'])
  state.resolve()
  await resume
  expect(read).toHaveBeenCalledTimes(2)
  expect(current().list.map(m => m.id)).toEqual(['10', '11'])
  close()
})

test('a second greeting inherits the pending replacement when the first state finishes late', async () => {
  const { s, state, close, current, read, refresh, earlier } = setup()
  const first = page(), latest = page()
  const next = Promise.withResolvers<void>()
  vi.mocked(s.loadState).mockReturnValueOnce(next.promise)
  read.mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise)
  const initial = refresh()
  const resume = s.resync()
  first.resolve({ messages: [], hasMore: false })
  await initial
  const fill = earlier()
  const replacement = s.resync()
  state.resolve()
  await resume
  expect(current().loading).toBe(true)
  expect(read).toHaveBeenCalledOnce()
  next.resolve()
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  latest.resolve({ messages: [row('11', 'updated')], hasMore: false })
  await Promise.all([replacement, fill])
  expect(current().loading).toBe(false)
  expect(current().list.map(m => m.content)).toEqual(['updated'])
  expect(read).toHaveBeenCalledTimes(2)
  close()
})

test('a failed earlier read reaches the waiting reader and cannot stall another chat', async () => {
  const { s, state, close, current, read, refresh, earlier } = setup()
  const first = page(), prior = page()
  read.mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ messages: [row('11', 'updated')], hasMore: true })
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce({ messages: [], hasMore: false })
  s.data.messages['9'] = { list: [], hasMore: true, loading: false }
  s.data.online = true
  const initial = refresh()
  const resume = s.resync()
  first.resolve({ messages: [], hasMore: false })
  await initial
  let settled = false
  const fill = earlier().finally(() => { settled = true })
  state.resolve()
  await resume
  expect(settled).toBe(false)
  expect(read.mock.calls.map(([id, before]) => [id, before])).toEqual([['8', undefined], ['8', undefined], ['8', '11'], ['9', undefined]])
  expect(current().list.map(m => m.content)).toEqual(['updated'])
  prior.reject(new Error('Earlier page failed'))
  await expect(fill).rejects.toThrow('Earlier page failed')
  expect(current().loading).toBe(false)
  expect(current().hasMore).toBe(true)
  close()
})

test.each(['state first', 'response first', 'obsolete error', 'third greeting', 'exhausted', 'empty', 'failed', 'earlier failed',
  'closed', 'viewer', 'withdrawn', 'regranted', 'dispatched'] as const)('another greeting during the saved page refresh: %s', async kind => {
  const { s, state, close, current, read, earlier } = setup()
  const second = Promise.withResolvers<void>(), third = Promise.withResolvers<void>()
  vi.mocked(s.loadState).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise)
  const obsolete = page(), replacement = page(), final = page(), previous = page()
  read.mockReturnValueOnce(obsolete.promise).mockReturnValueOnce(replacement.promise)
  if (kind === 'third greeting') read.mockReturnValueOnce(final.promise)
  read.mockReturnValueOnce(previous.promise)
  const cursors = () => read.mock.calls.map(([, before]) => before)
  const initial = s.resync()
  let settled = false
  const fill = earlier().finally(() => { settled = true })
  const result = fill.catch((error: Error) => error.message)
  state.resolve()
  await vi.waitFor(() => expect(cursors()).toEqual([undefined]))
  const idle: boolean[] = []
  const off = s.subscribe(() => { if (current()?.kept) idle.push(!current().loading) })
  s.setOnline(false)
  s.setOnline(true)
  const resume = s.resync()
  if (kind !== 'response first') {
    second.resolve()
    await resume
    expect(cursors()).toEqual([undefined])
  }
  if (kind === 'obsolete error') obsolete.reject(new Error('old connection'))
  else obsolete.resolve({ messages: [row('4', 'retired')], hasMore: false, privateReplies: [row('3')] })
  await initial
  if (kind === 'response first') second.resolve()
  await vi.waitFor(() => expect(cursors()).toEqual([undefined, undefined]))
  expect(settled).toBe(false)
  expect(current().loading).toBe(true)
  expect(current().list.map(m => m.content)).toEqual(['11', '12'])
  expect(s.data.privateReplies['8']).toBeUndefined()
  let latest = replacement
  if (kind === 'third greeting') {
    const again = s.resync()
    third.resolve()
    await again
    replacement.resolve({ messages: [row('5')], hasMore: true })
    await vi.waitFor(() => expect(cursors()).toEqual([undefined, undefined, undefined]))
    expect(current().list.map(m => m.content)).toEqual(['11', '12'])
    expect(settled).toBe(false)
    latest = final
  }
  off()
  expect(idle).not.toContain(true)
  let leave = close
  if (kind === 'closed') { close(); leave = s.show('8') }
  if (kind === 'viewer') s.data.viewerVersion = 1
  if (kind === 'withdrawn' || kind === 'regranted') {
    s.apply('ACCESS_CHANGED', { guild_id: '*' })
    window.clearTimeout(s['accessTimer'])
    if (kind === 'regranted') s.data.pendingAccess = undefined
  }
  const newest = cursors()
  if (kind === 'failed') latest.reject(new Error('current page failed'))
  else latest.resolve({ messages: kind === 'empty' ? [] : [row('8'), row('11', 'current'), row('12')], hasMore: kind !== 'exhausted' })
  await resume
  if (['closed', 'viewer', 'withdrawn', 'regranted', 'exhausted', 'empty', 'failed'].includes(kind)) {
    await result
    expect(cursors()).toEqual(newest)
    expect(current().loading).toBe(false)
    if (kind === 'withdrawn' || kind === 'regranted' || kind === 'viewer') expect(current().list.map(m => m.content)).toEqual(['11', '12'])
  } else {
    await vi.waitFor(() => expect(cursors()).toEqual([...newest, '8']))
    expect(settled).toBe(false)
    expect(current().list.map(m => m.content)).toEqual(['8', 'current', '12'])
    if (kind === 'dispatched') {
      read.mockResolvedValueOnce({ messages: [row('8'), row('11', 'current'), row('12')], hasMore: true })
      const again = s.resync()
      third.resolve()
      await again
    }
    if (kind === 'earlier failed') previous.reject(new Error('older page failed'))
    else previous.resolve({ messages: [row('7')], hasMore: false })
    expect(await result).toBe(kind === 'earlier failed' ? 'older page failed' : undefined)
    expect(cursors()).toEqual([...newest, '8', ...(kind === 'dispatched' ? [undefined] : [])])
    expect(current().list.map(m => m.content)).toEqual(kind === 'dispatched' || kind === 'earlier failed'
      ? ['8', 'current', '12'] : ['7', '8', 'current', '12'])
  }
  expect(settled).toBe(true)
  leave()
})

for (const offline of [true, false]) {
  test.each([
    ['THREAD_DELETE', '9', false], // Another project.
    ['THREAD_DELETE', '7', false], // Another thread of the same project.
    ['CHANNEL_DELETE', '6', false], // Another project in the same category.
    ['THREAD_DELETE', '8', true],
    ['CHANNEL_DELETE', '8', true],
    ['CHANNEL_DELETE', '5', true],
    ['CHANNEL_DELETE', '4', true],
    ['ACCESS_CHANGED', '6', true],
    ['CHANNEL_PERMISSIONS_UPDATE', '6', true],
  ] as const)(`pending earlier and deletion (${offline ? 'offline' : 'queued'}): %s %s`, async (event, id, cancelled) => {
    const { s, state, close, current, read, earlier } = setup()
    const before = s.data.state!
    before.channels = [{ id: '4', type: 4 }, { id: '5', type: 0, parent_id: '4' }, { id: '6', type: 0, parent_id: '4' }]
    before.threads.push({ id: '7', type: 11, parent_id: '5' }, { id: '9', type: 11, parent_id: '6' })
    s.data.online = true
    const next = Promise.withResolvers<void>()
    vi.mocked(s.loadState).mockReturnValueOnce(next.promise)
    const first = page(), latest = page(), previous = page()
    read.mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise).mockReturnValueOnce(previous.promise)
    const cursors = () => read.mock.calls.map(([, cursor]) => cursor)
    const initial = s.resync()
    let settled = 0
    const fill = earlier().then(() => { settled++ })
    state.resolve()
    await vi.waitFor(() => expect(cursors()).toEqual([undefined]))
    s.setOnline(false)
    const release = async () => {
      first.resolve({ messages: [row('4', 'obsolete')], hasMore: false, privateReplies: [row('3')] })
      await initial
      expect(current().list.map(m => m.content)).toEqual(['11', '12'])
      expect(s.data.privateReplies['8']).toBeUndefined()
    }
    if (offline) await release()
    s.setOnline(true)
    const resume = s.resync()
    const access = s.data.accessVersion!
    s.apply(event, { id, guild_id: '3' })
    window.clearTimeout(s['accessTimer'])
    expect(s.data.accessVersion).toBe(access + 1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(settled).toBe(cancelled ? 1 : 0)
    if (!cancelled) expect(current().loading).toBe(true)
    // Even a state response that includes the old grant cannot revive the action.
    s.data.state = before
    s.data.pendingAccess = undefined
    next.resolve()
    // With no wish for older messages left, the newest are asked for again at once: what the first question still brings
    // changes nothing.
    if (!offline && cancelled) await vi.waitFor(() => expect(cursors()).toEqual([undefined, undefined]))
    else if (!offline) await resume
    if (!offline) await release()
    await vi.waitFor(() => expect(cursors()).toEqual([undefined, undefined]))
    latest.resolve({ messages: [row('8'), row('11', 'fresh'), row('12')], hasMore: true })
    await resume
    if (!cancelled) {
      await vi.waitFor(() => expect(cursors()).toEqual([undefined, undefined, '8']))
      expect(settled).toBe(0)
      previous.resolve({ messages: [row('7')], hasMore: false })
    }
    await fill
    expect(settled).toBe(1)
    expect(current().loading).toBe(false)
    expect(current().list.map(m => m.content)).toEqual([...(cancelled ? [] : ['7']), '8', 'fresh', '12'])
    expect(cursors()).toEqual([undefined, undefined, ...(cancelled ? [] : ['8'])])
    close()
  })
}

test.each(['4', '6'])('deleting the original or current category %s retires only its own request', async id => {
  const { s, state, close, current, read, earlier } = setup()
  const snapshot = s.data.state!
  snapshot.channels = [{ id: '5', type: 0, parent_id: '4' }, { id: '3', type: 0 }]
  snapshot.threads.push({ id: '9', parent_id: '3', type: 11, permissions: '68608' })
  const other = s.show('9')
  s.data.messages['9'] = { ...current(), list: [row('20')] }
  read.mockImplementation(async (channel, cursor) => ({
    messages: [{ ...row(cursor ? '14' : '15'), channel_id: channel }], hasMore: !cursor,
  }))
  const resume = s.resync()
  const done: string[] = []
  const first = earlier().then(() => done.push('8'))
  const second = s.loadMessages('9', { older: true }).then(() => done.push('9'))
  snapshot.channels[0]!.parent_id = '6'
  s.apply('CHANNEL_DELETE', { id })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(done).toEqual(['8'])
  expect(current().loading).toBe(false)
  expect(s.data.messages['9']?.loading).toBe(true)
  state.resolve()
  await Promise.all([resume, first, second])
  expect(done).toEqual(['8', '9'])
  expect(read.mock.calls.filter(([, cursor]) => cursor).map(([channel, cursor]) => [channel, cursor])).toEqual([['9', '15']])
  close()
  other()
})

test.each(['thread', 'channel', 'several', 'closed', 'parent', 'permissions', 'error', 'already sent'] as const)(
  'deletion during the current refresh: %s', async kind => {
    const { s, state, close, current, read, earlier } = setup()
    const latest = page(), fresh = page(), previous = page()
    const cursors = () => read.mock.calls.map(([, cursor]) => cursor)
    read.mockImplementation((_, cursor) => cursor ? previous.promise : fresh.promise).mockReturnValueOnce(latest.promise)
    const resume = s.resync()
    let done = 0
    const fill = earlier().then(() => { done++ })
    state.resolve()
    await vi.waitFor(() => expect(cursors()).toEqual([undefined]))
    if (kind === 'already sent') {
      latest.resolve({ messages: [row('10'), row('12')], hasMore: true })
      await resume
      expect(cursors()).toEqual([undefined, '10'])
    }
    const access = s.data.accessVersion!
    s.apply(kind === 'channel' ? 'CHANNEL_DELETE' : 'THREAD_DELETE', { id: '9' })
    expect(s.data.accessVersion).toBe(access + 1)
    if (kind === 'several') s.apply('CHANNEL_DELETE', { id: '6' })
    if (kind === 'parent') s.apply('CHANNEL_DELETE', { id: '5' })
    if (kind === 'permissions') {
      s.apply('CHANNEL_PERMISSIONS_UPDATE', { id: '5' })
      window.clearTimeout(s['accessTimer'])
      s.data.pendingAccess = undefined
    }
    if (kind === 'closed') close()
    const stale = { messages: [row('3', 'retired')], hasMore: true, privateReplies: [row('4')] }
    if (kind === 'already sent') previous.resolve(stale)
    else if (kind === 'error') latest.reject(new Error('offline'))
    else latest.resolve(stale)
    await resume
    if (kind === 'thread' || kind === 'channel' || kind === 'several') {
      expect(cursors()).toEqual([undefined, undefined])
      expect(done).toBe(0)
      expect(current().loading).toBe(true)
      expect(current().list.map(m => m.content)).toEqual(['11', '12'])
      fresh.resolve({ messages: [row('9'), row('11'), row('12')], hasMore: true })
      await vi.waitFor(() => expect(cursors()).toEqual([undefined, undefined, '9']))
      previous.resolve({ messages: [row('7')], hasMore: false })
      await fill
      expect(current().list.map(m => m.content)).toEqual(['7', '9', '11', '12'])
      expect(cursors()).toEqual([undefined, undefined, '9'])
    } else {
      await fill
      expect(cursors()).toEqual(kind === 'already sent' ? [undefined, '10'] : [undefined])
      expect(current().list.map(m => m.content)).toEqual(kind === 'already sent' ? ['10', '12'] : ['11', '12'])
    }
    expect(current().loading).toBe(false)
    expect(done).toBe(1)
    expect(s.data.privateReplies['8']).toBeUndefined()
    if (kind !== 'closed') close()
  })

test('the end of the newest page reads up to what the hub had when it was asked for, not what came since', async () => {
  const { s, close, current, read, refresh } = setup()
  s.data.online = true
  const seen = vi.spyOn(s, 'markSeen').mockImplementation(() => {})
  const newest = page()
  read.mockReturnValueOnce(newest.promise)
  s['newest'].set('8', '14')
  s.reached('8', '12')
  expect(seen).toHaveBeenLastCalledWith('8', '12')
  const asked = refresh()
  // The state names a newer message whose own event has not come yet.
  s['newest'].set('8', '15')
  // 14 was deleted, or carries a Board: it is not in the page and never will be.
  newest.resolve({ messages: [row('11'), row('12'), row('13')], hasMore: true })
  await asked
  expect(current().staleFrom).toBeUndefined()
  s.reached('8', '13')
  expect(seen).toHaveBeenLastCalledWith('8', '14')
  close()
})
