import { expect, test } from 'vitest'
import { store } from '../web/src/store.ts'
import type { Message } from '../web/src/api.ts'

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
