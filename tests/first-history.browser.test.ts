import { expect, test, vi } from 'vitest'
import { api, type Message } from '../web/src/api.ts'
import { pageKnown, store } from '../web/src/store.ts'

test('a live arrival cannot complete a failed first page or disappear on a stale retry', async () => {
  vi.stubGlobal('window', globalThis)
  const channel = '731'
  const row = (id: string) => ({ id, channel_id: channel, author: { id: '32' }, content: `Row ${id}` } as Message)
  const read = vi.spyOn(api, 'messages')
  const page = () => store.data.messages[channel]!
  try {
    read.mockRejectedValueOnce(new Error('offline'))
    const first = store.loadMessages(channel, { refresh: true })
    store['receiveMessage'](row('90'))
    await expect(first).rejects.toThrow('offline')
    expect.soft(page().initialFailed).toBe(true)
    expect(page().list.map(m => m.id)).toEqual(['90'])

    // The retry snapshot predates the first live row. Another arrives while waiting.
    read.mockResolvedValueOnce({ messages: [row('80')], hasMore: true })
    const retry = store.loadMessages(channel, { refresh: true, inPlace: true })
    store['receiveMessage'](row('91'))
    await retry
    expect.soft(page().list.map(m => m.id)).toEqual(['80', '90', '91'])
    expect.soft(page().hasMore).toBe(true)
    expect(page().initialFailed).toBeFalsy()
    read.mockResolvedValueOnce({ messages: [row('70')], hasMore: false })
    await store.loadMessages(channel, { older: true })
    expect(page().list.map(m => m.id)).toEqual(['70', '80', '90', '91'])
  } finally {
    delete store.data.messages[channel]
    read.mockRestore()
    vi.unstubAllGlobals()
  }
})

test('a chat known to have no messages is known so while it is asked for again, and not before its first answer', async () => {
  vi.stubGlobal('window', globalThis)
  const channel = '732'
  const read = vi.spyOn(api, 'messages')
  const page = () => store.data.messages[channel]!
  const held = () => { const { promise, resolve } = Promise.withResolvers<{ messages: Message[]; hasMore: boolean }>(); read.mockReturnValueOnce(promise); return resolve }
  try {
    let answer = held()
    const first = store.loadMessages(channel)
    expect(pageKnown(page())).toBe(false)
    answer({ messages: [], hasMore: false })
    await first
    expect(pageKnown(page())).toBe(true)
    answer = held()
    const again = store.loadMessages(channel, { refresh: true, inPlace: true })
    expect(page().loading).toBe(true)
    expect(pageKnown(page())).toBe(true)
    answer({ messages: [], hasMore: false })
    await again
  } finally {
    delete store.data.messages[channel]
    read.mockRestore()
    vi.unstubAllGlobals()
  }
})
