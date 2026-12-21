import { expect, test, vi } from 'vitest'
import { store } from '../web/src/store.ts'
import { api, type HubState, type Message } from '../web/src/api.ts'

test.each(['edited neighbour', 'edited target', 'new reply', 'updated count', 'lost access', 'hidden carrier',
  'empty', 'wrong thread', 'legacy', 'uncovered', 'bounded'] as const)('thread summary with delayed history: %s', async scenario => {
  const s = new (store.constructor as new () => typeof store)()
  const row = (id: string): Message => ({
    id, channel_id: '3', author: { id: `9${id}`, username: `User ${id}` }, content: `Reply ${id}`,
    timestamp: new Date(1700000000000 + Number(id)).toISOString(), attachments: [], type: 0, edited_timestamp: null, embeds: [],
  })
  const previous = row('11'), target = row('12'), next = row('13'), newest = row('14')
  const bounded = scenario === 'bounded'
  const empty = scenario === 'empty'
  const list = empty ? [target] : bounded ? [previous, target, next, newest] : [previous, target]
  const last = list.at(-1)!
  const thread = { id: '3', type: 11, parent_id: '2' }
  s.data.state = { me: { id: '7' }, channels: [], threads: [] } as unknown as HubState
  const card = (m: Message, count: number) => s['upsertChannel']({
    ...thread, message_count: count, last_message_id: m.id, last_author_id: m.author.id,
    last_message: { id: m.id, author_id: m.author.id, content: m.content, attachments: 0 },
  })
  card(last, 81)
  s.data.messages = { '3': { list, hasMore: !empty, loading: false } }
  const held = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
  const read = vi.spyOn(api, 'messages').mockReturnValueOnce(held.promise)
  try {
    let current = true
    const checked = s.recheckHistoryRow('3', target.id, () => current)
    if (scenario === 'edited neighbour') s.replaceMessage({ ...previous, content: 'Later edit' })
    if (scenario === 'edited target') s.replaceMessage({ ...target, content: 'Keep this edit' })
    if (scenario === 'new reply') card(newest, 82)
    if (scenario === 'updated count') card(last, 75)
    if (scenario === 'lost access') current = false
    const messages = empty ? [{ ...row('10'), channel_id: '2' }] : bounded ? [previous, next]
      : scenario === 'uncovered' ? [next] : scenario === 'hidden carrier' ? [{ ...previous, board_carrier: true as const }] : [previous]
    held.resolve({ messages, hasMore: !empty, thread_card: scenario === 'legacy' ? undefined : {
      id: scenario === 'wrong thread' ? '4' : '3', message_count: empty ? 0 : 67,
      last_message_id: empty ? null : bounded ? newest.id : previous.id,
    } })
    await checked
    expect(read).toHaveBeenCalledTimes(1)
    const kept = ['lost access', 'edited target', 'uncovered'].includes(scenario)
    expect(s.data.messages['3']!.list.some(m => m.id === target.id)).toBe(kept)
    if (scenario === 'edited target') expect(s.data.messages['3']!.list.at(-1)?.content).toBe('Keep this edit')
    const unchanged = kept || ['wrong thread', 'legacy', 'updated count'].includes(scenario)
    const tip = unchanged ? target : scenario === 'new reply' || bounded ? newest : empty ? undefined : previous
    const visible = scenario === 'hidden carrier' ? undefined : tip
    expect(s.channel('3')?.message_count).toBe(scenario === 'updated count' ? 75 : unchanged ? 81 : scenario === 'new reply' ? 82 : empty ? 0 : 67)
    expect(s.lasts['3']).toBe(tip?.id)
    expect(s.lastWriter('3')).toBe(visible?.author.id)
    expect(s.preview('3')?.content).toBe(scenario === 'edited neighbour' ? 'Later edit' : visible?.content)
  } finally { read.mockRestore() }
})

test('refused Shift Delete history: an older target needs coverage on both sides, without changing the read position', async () => {
  const s = new (store.constructor as new () => typeof store)()
  const read = vi.spyOn(api, 'messages')
  const close = s.show('3')
  try {
    const list = Array.from({ length: 160 }, (_, i) => ({
      channel_id: '3', id: String(1000 + i), timestamp: new Date(1700000000000 + i).toISOString(),
    } as Message))
    const target = list[70]!
    const page = { list, hasMore: true, loading: false, readAt: 'original', sent: '1159', gaps: [{ after: '1010', before: '1011' }] }
    s.data.messages = { '3': page }
    s.data.seen = { '3': '1085' }
    const check = async (messages: Message[], hasMore: boolean) => {
      read.mockResolvedValueOnce({ messages, hasMore })
      await s.recheckHistoryRow('3', target.id, () => true)
      expect(read).toHaveBeenLastCalledWith('3', list[72]!.id)
    }
    await check(list.slice(20, 70), true) // no later row inside the bounded page
    await check(list.slice(71, 121), true) // no earlier row, despite a full page
    await check(list.slice(22, 72), true) // target still present
    expect(s.data.messages['3']).toBe(page)
    await check([...list.slice(21, 70), list[71]!], true)
    const after = s.data.messages['3']!
    expect(after).toEqual({ ...page, list: list.filter(m => m !== target) })
    expect(after.list[69]).toBe(list[69])
    expect(after.list[70]).toBe(list[71])
    expect(s.data.seen).toEqual({ '3': '1085' })
  } finally {
    read.mockRestore()
    close()
  }
})

test('one live append does not reindex history; late arrivals and repeated ids stay ordered and unique', () => {
  const close = store.show('2')
  let reads = 0
  const row = (id: number, content = 'first') => ({ channel_id: '2', id: String(id), author: { id: '3' }, content } as Message)
  const list = Array.from({ length: 1000 }, (_, i) => ({ ...row(i + 1), get id() { reads++; return String(i + 1) } }))
  store.data.messages = { '2': { list, loading: false, hasMore: true } }
  try {
    store['receiveMessage'](row(1002))
    expect(reads).toBeLessThan(10)
    store['receiveMessage'](row(1001))
    store['receiveMessage'](row(1002, 'second'))
    const next = store.data.messages['2']!.list
    expect(next).toHaveLength(1002)
    expect(next.slice(-2)).toEqual([row(1001), row(1002, 'second')])
  } finally { close() }
})

test('refresh keeps unchanged message identities and replaces edits including nested changes and removals', async () => {
  vi.stubGlobal('window', globalThis)
  const cached = Array.from({ length: 50 }, (_, i) => ({ id: String(i + 1), channel_id: '1', author: { id: '2', username: 'before' }, content: 'hello', pinned: true } as Message))
  const read = vi.spyOn(api, 'messages')
  try {
    store.data.messages = { '1': { list: cached, loading: false, hasMore: true } }
    const refresh = async (messages: Message[]) => {
      read.mockResolvedValueOnce({ messages: structuredClone(messages), hasMore: true })
      await store.loadMessages('1', { refresh: true, inPlace: true })
      return store.data.messages['1']!.list
    }
    const same = await refresh(cached)
    expect(same.filter((m, i) => m === cached[i])).toHaveLength(50)
    expect(same).toBe(cached)
    const changed = structuredClone(cached)
    changed[3]!.author.username = 'after'
    Reflect.deleteProperty(changed[4]!, 'pinned')
    changed.splice(10, 1)
    const updated = await refresh(changed)
    expect(updated).toEqual(changed)
    expect(updated.filter(m => cached.includes(m))).toHaveLength(47)
  } finally {
    read.mockRestore()
    vi.unstubAllGlobals()
  }
})
