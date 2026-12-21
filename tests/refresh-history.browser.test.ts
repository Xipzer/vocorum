import { expect, test, vi } from 'vitest'
import { store } from '../web/src/store.ts'
import { api, type Message } from '../web/src/api.ts'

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
