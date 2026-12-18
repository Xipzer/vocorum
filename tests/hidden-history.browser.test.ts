import { expect, test, vi } from 'vitest'
import { store } from '../web/src/store.ts'
import { api, type Message } from '../web/src/api.ts'

test('recent hidden chats are bounded; open chats and unfinished sends survive pressure', () => {
  const page = (id: string, local = false) => ({ list: [{ id, local } as Message], loading: false, hasMore: false })
  const close = store.show('active')
  store.data.messages = { active: page('active'), pending: page('pending', true) }
  for (let i = 0; i < 100; i++) {
    store.data.messages[String(i)] = page(String(i))
    store.show(String(i))()
  }
  expect(Object.keys(store.data.messages).length).toBeLessThanOrEqual(42)
  for (const id of ['active', 'pending', '99']) expect(store.data.messages[id]).toBeDefined()
  close()
})

const messages = (first: number, count: number) => Array.from({ length: count }, (_, i) => ({
  channel_id: '3', id: String(first + i), author: { id: '6' }, content: `Row ${first + i}`,
} as Message))

test.each(['success', 'failure', 'reopened', 'second pane'])('leaving during an older page read: %s', async outcome => {
  const s = new (store.constructor as new () => typeof store)()
  const gate = Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
  const read = vi.spyOn(api, 'messages').mockReturnValueOnce(gate.promise)
  vi.stubGlobal('window', globalThis)
  const close = s.show('3')
  let other = outcome === 'second pane' ? s.show('3') : undefined
  try {
    s.data.messages['3'] = { list: messages(51, 150), loading: false, hasMore: true }
    const loading = s.loadMessages('3', { older: true })
    expect(read).toHaveBeenCalledWith('3', '51', undefined)
    close()
    if (outcome === 'reopened') other = s.show('3')
    s['receiveMessage'](messages(201, 1)[0]!)
    if (outcome === 'failure') {
      gate.reject(new Error('History unavailable'))
      await expect(loading).rejects.toThrow('History unavailable')
    } else {
      gate.resolve({ messages: messages(1, 50), hasMore: false })
      await loading
    }
    const current = () => s.data.messages['3']!
    expect(current().loading).toBe(false)
    if (other) {
      expect(current().list).toHaveLength(201)
      expect(current().hasMore).toBe(false)
      other()
    }
    expect(current().list).toHaveLength(100)
    expect(current().list).toEqual(messages(102, 100))
    expect(current().hasMore).toBe(true)
  } finally {
    read.mockRestore()
    vi.unstubAllGlobals()
  }
})

test('a closed chat keeps an unfinished recording through a burst, then releases its history', () => {
  const s = new (store.constructor as new () => typeof store)()
  const close = s.show('3')
  const note = { ...messages(51, 1)[0]!, local: true, nonce: 'draft-note', local_voice: { url: 'blob:recording' } }
  s.data.messages['3'] = { list: [...messages(1, 50), note, ...messages(52, 99)], loading: false, hasMore: false }
  close()
  for (const row of messages(151, 4)) s['receiveMessage'](row)
  const current = () => s.data.messages['3']!.list
  expect(current()[0]).toBe(note)
  expect(current().slice(1)).toEqual(messages(52, 103))
  s.dropNonce('3', note.nonce)
  expect(current()).toEqual(messages(55, 100))
})
