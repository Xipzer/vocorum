import { expect, test, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ data: { messages: {} as Record<string, { list: unknown[] }> }, notify: () => {} }))
vi.mock('../web/src/store.ts', () => ({ store: { data: fixture.data, subscribe: (fn: () => void) => { fixture.notify = fn } } }))

test('a thinking edit inspects only its chat, even with 40 other cached chats', async () => {
  await import('../web/src/reasoning.ts')
  const read = vi.fn(() => '-# thinking · 1s · Reading')
  const page = () => ({ list: [{ id: '1', author: { bot: true }, get content() { return read() } }] })
  fixture.data.messages = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [String(i), page()]))
  fixture.notify()
  expect(read).toHaveBeenCalledTimes(41)
  read.mockClear()
  fixture.data.messages = { ...fixture.data.messages, '0': page() }
  fixture.notify()
  expect(read).toHaveBeenCalledTimes(1)
})
